package dataengine

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
)

const (
	maxRFCRowWidthBytes  = 512
	maxRFCFieldsPerCall  = 100
	maxRFCPageRows       = 500
	defaultFetchRFCLimit = 100
	maxFetchConcurrency  = 2
	maxFetchRowsDevTest  = 50000
	defaultFetchRowsDev  = 1000
	defaultFetchRowsPRD  = 100
	maxFetchRowsPRD      = 500
	maxFetchResponseByte = 8192
	targetFetchBytes     = 7600
	maxSampleRows        = 10
	maxSampleStringChars = 120
)

func checkDeepFields(table string, fields []FieldDef) error {
	var deep []string
	for _, f := range fields {
		if dt := upperTrim(f.DataType); dt == "STRG" || dt == "RSTR" {
			deep = append(deep, fmt.Sprintf("%s (%s)", f.FieldName, dt))
		}
	}
	if len(deep) > 0 {
		return newError(CodeDeepTableUnsupported, "Table %s contains deep field(s) %s unsupported by RFC_READ_TABLE", table, strings.Join(deep, ", "))
	}
	return nil
}
func buildFieldMap(fields []FieldDef) map[string]FieldDef {
	m := make(map[string]FieldDef, len(fields))
	for _, f := range fields {
		m[strings.ToUpper(f.FieldName)] = f
	}
	return m
}
func selectRequestedFields(table string, requested []string, fieldByName map[string]FieldDef) ([]FieldDef, error) {
	selected, seen := make([]FieldDef, 0, len(requested)), make(map[string]bool, len(requested))
	for _, raw := range requested {
		fn := upperTrim(raw)
		if fn == "" || seen[fn] {
			continue
		}
		seen[fn] = true
		def, ok := fieldByName[fn]
		if !ok {
			return nil, newError(CodeInvalidArguments, "Field %s does not exist in DDIC table %s", fn, table)
		}
		if def.Length > maxRFCRowWidthBytes {
			return nil, newError(CodeFieldTooWide, "Requested field %s (%s, length %d) exceeds 512-byte RFC_READ_TABLE limit", def.FieldName, def.DataType, def.Length)
		}
		selected = append(selected, def)
	}
	return selected, nil
}
func planRFCPackets(table string, fields, pkDefs []FieldDef) ([][]string, error) {
	packets, err := planVerticalPackets(table, fields, pkDefs)
	if err != nil {
		return nil, err
	}
	out := make([][]string, len(packets))
	for i, pkt := range packets {
		out[i] = orderFieldsForRFC(pkt)
	}
	return out, nil
}

func (e *Engine) Fetch(ctx context.Context, reader TableReader, env, workspaceID, cacheScope string, req FetchRequest) (*FetchResult, error) {
	return runChecked(func() (*FetchResult, error) {
		started, table, normEnv := e.now(), upperTrim(req.Table), NormalizeEnv(env)
		failIf(table == "", CodeInvalidArguments, "table name is required")
		failIf(normEnv == "UNKNOWN", CodeLandscapeEnvUnknown, "SAP environment is unknown (%q); specify DEV, DEV_DATA, SAND, TEST, or PRD explicitly", env)
		normLabels := must(normalizeColumnLabels(req.ColumnLabels))
		effectiveWhere := strings.TrimSpace(req.Where)
		if req.InFilter != nil {
			inField := upperTrim(req.InFilter.Field)
			failIf(inField == "" || len(req.InFilter.Values) == 0, CodeInvalidArguments, "inFilter requires non-empty field and values")
			rep := inField + " IN ( " + quoteSAPLiteral(req.InFilter.Values[0]) + " )"
			effectiveWhere = map[bool]string{true: rep, false: "( " + effectiveWhere + " ) AND " + rep}[effectiveWhere == ""]
		}
		meta, coverage, err := e.analyzer.Analyze(ctx, reader, cacheScope, table, effectiveWhere, req.RefreshIndexMetadata)
		abortIf(err)
		abortIf(checkDeepFields(table, meta.Definition.Fields))
		fieldByName, warnings := buildFieldMap(meta.Definition.Fields), []string{}
		if coverage != nil {
			warnings = append(warnings, coverage.Warnings...)
		}
		selectedDefs, fieldWarns, err := selectFetchFields(table, meta.Definition.Fields, req.Fields, fieldByName)
		abortIf(err)
		warnings = append(warnings, fieldWarns...)
		if req.InFilter != nil {
			failIf(fieldByName[upperTrim(req.InFilter.Field)].FieldName == "", CodeInvalidArguments, "inFilter.field %s does not exist in DDIC table %s", upperTrim(req.InFilter.Field), table)
		}
		effectiveMaxRows, envWarn, err := resolveEnvFetchPolicy(normEnv, table, effectiveWhere, req.MaxRows, meta, coverage)
		abortIf(err)
		if envWarn != "" {
			warnings = append(warnings, envWarn)
		}
		allPKDefs, nonClientPKDefs := extractPKFields(meta.Definition.Fields, false), extractPKFields(meta.Definition.Fields, true)
		pkNames := make([]string, len(allPKDefs))
		for i, f := range allPKDefs {
			pkNames[i] = f.FieldName
		}
		needKeyset, fetchDefs := effectiveMaxRows > maxRFCPageRows, slices.Clone(selectedDefs)
		if needKeyset {
			for _, pk := range nonClientPKDefs {
				if pk.Length <= maxRFCRowWidthBytes && !slices.ContainsFunc(fetchDefs, func(f FieldDef) bool { return f.FieldName == pk.FieldName }) {
					fetchDefs = append(fetchDefs, pk)
				}
			}
		}
		rfcPackets := must(planRFCPackets(table, fetchDefs, allPKDefs))
		whereChunks := must(planWhereChunks(req.Where, req.InFilter, map[bool]int{true: 1536, false: MaxRFCWhereChars}[needKeyset]))
		collected, totalRFC, truncated, pageWarns, err := fetchPaginatedRows(ctx, reader, table, rfcPackets, whereChunks, allPKDefs, nonClientPKDefs, effectiveMaxRows, posOr(e.maxRFCCalls, defaultFetchRFCLimit))
		abortIf(err)
		warnings = append(warnings, pageWarns...)
		columns := make([]ColumnSchema, len(selectedDefs))
		for i, f := range selectedDefs {
			columns[i] = ColumnSchema{f.FieldName, normLabels[strings.ToUpper(f.FieldName)], strings.TrimSpace(f.Description), f.DataType, MapDDICToSQLiteType(f.DataType), f.Length, f.KeyFlag}
		}
		inFilterSummary, planWhere := "", []string(nil)
		if tw := strings.TrimSpace(req.Where); tw != "" {
			planWhere = append(planWhere, tw)
		}
		if req.InFilter != nil {
			inFilterSummary = fmt.Sprintf("%s IN (%d values)", upperTrim(req.InFilter.Field), len(req.InFilter.Values))
			planWhere = append(planWhere, inFilterSummary)
		}
		elapsedMs := e.now().Sub(started).Milliseconds()
		dsMeta := must(e.DatasetStore.CreateDataset(ctx, CreateDatasetInput{
			workspaceID, table, normEnv, columns, pkNames, collected, totalRFC, elapsedMs, coverage,
			&DatasetQueryPlan{Kind: "fetch", Nodes: []DatasetQueryPlanNode{{Table: table, Env: normEnv, RowCount: len(collected), Where: strings.TrimSpace(req.Where), InFilterSummary: inFilterSummary, IndexCoverage: coverage}}, Where: planWhere},
		}))
		samples := make([]map[string]any, min(len(collected), maxSampleRows))
		for i := range samples {
			rec := make(map[string]any, len(columns))
			for _, c := range columns {
				rec[c.Name] = truncateSampleVal(NormalizeSAPValue(collected[i][c.Name], c.SAPType))
			}
			samples[i] = rec
		}
		res := &FetchResult{dsMeta.DatasetID, table, normEnv, columns, len(collected), truncated, totalRFC, elapsedMs, len(rfcPackets), len(whereChunks), coverage, samples, warnings}
		fitFetchResultBudget(res)
		return res, nil
	})
}

func fetchPaginatedRows(ctx context.Context, reader TableReader, table string, rfcPackets [][]string, whereChunks []string, allPKDefs, nonClientPKDefs []FieldDef, maxRows, maxRFCCalls int) ([]map[string]string, int, bool, []string, error) {
	var rfcCalls atomic.Int64
	sem, seenPK, truncated, budgetHit := make(chan struct{}, maxFetchConcurrency), map[string]bool{}, false, false
	var collected []map[string]string
	var warnings []string
	mergeKeyDefs := allPKDefs
	if len(mergeKeyDefs) == 0 {
		mergeKeyDefs = nonClientPKDefs
	}
	stopKeyset := func(msg string) { truncated, warnings = true, append(warnings, msg) }
	for chunkIdx, baseWhere := range whereChunks {
		if len(collected) >= maxRows || budgetHit {
			truncated = truncated || len(collected) >= maxRows
			break
		}
		curWhere := baseWhere
		for pageNum := 0; len(collected) < maxRows; pageNum++ {
			pageLimit := min(maxRows-len(collected), maxRFCPageRows)
			if int(rfcCalls.Load())+len(rfcPackets) > maxRFCCalls {
				budgetHit = true
				stopKeyset(fmt.Sprintf("Stopped after %d RFC calls (budget cap %d reached); result is truncated.", rfcCalls.Load(), maxRFCCalls))
				break
			}
			pageRows, err := executeVerticalPage(ctx, reader, table, rfcPackets, curWhere, pageLimit, mergeKeyDefs, &rfcCalls, sem)
			if err != nil {
				return nil, 0, false, nil, err
			}
			newInPage := 0
			for _, row := range pageRows {
				if len(mergeKeyDefs) > 0 {
					pkKey := compositePKKey(mergeKeyDefs, row)
					if seenPK[pkKey] {
						continue
					}
					seenPK[pkKey] = true
				}
				collected, newInPage = append(collected, row), newInPage+1
				if len(collected) >= maxRows {
					break
				}
			}
			if len(pageRows) < pageLimit {
				break
			}
			if len(collected) >= maxRows {
				truncated = truncated || len(pageRows) == maxRFCPageRows || chunkIdx+1 < len(whereChunks)
				break
			}
			if len(nonClientPKDefs) == 0 {
				stopKeyset(fmt.Sprintf("Table %s has no non-client primary key for keyset pagination; capped at %d rows.", table, len(collected)))
				break
			}
			if pageNum > 0 && newInPage == 0 {
				stopKeyset("Keyset pagination stopped: next page returned no new unique primary keys.")
				break
			}
			ksCond, ksErr := BuildKeysetCondition(nonClientPKDefs, findMaxPKRow(nonClientPKDefs, pageRows))
			if ksErr != nil {
				stopKeyset(fmt.Sprintf("Keyset pagination stopped: %v.", ksErr))
				break
			}
			nextWhere, combErr := CombineWhereWithKeyset(baseWhere, ksCond)
			if combErr != nil {
				stopKeyset(fmt.Sprintf("Keyset pagination stopped (WHERE limit): %v.", combErr))
				break
			}
			curWhere = nextWhere
		}
	}
	return collected, int(rfcCalls.Load()), truncated, warnings, nil
}

func selectFetchFields(table string, allDefs []FieldDef, requested []string, byName map[string]FieldDef) ([]FieldDef, []string, error) {
	if len(requested) > 0 {
		selected, err := selectRequestedFields(table, requested, byName)
		if err == nil && len(selected) == 0 {
			return nil, nil, newError(CodeInvalidArguments, "fields list resolved to no valid columns")
		}
		return selected, nil, err
	}
	var selected []FieldDef
	var excludedWide []string
	for _, def := range allDefs {
		if def.Length > maxRFCRowWidthBytes {
			excludedWide = append(excludedWide, fmt.Sprintf("%s (%s/%d)", def.FieldName, def.DataType, def.Length))
		} else {
			selected = append(selected, def)
		}
	}
	if len(selected) == 0 {
		return nil, nil, newError(CodeFieldTooWide, "All fields of table %s exceed the 512-byte RFC_READ_TABLE limit", table)
	}
	if len(excludedWide) > 0 {
		return selected, []string{"Excluded field(s) wider than 512 bytes: " + strings.Join(excludedWide, ", ") + "."}, nil
	}
	return selected, nil, nil
}

func resolveEnvFetchPolicy(env, table, effectiveWhere string, requestedMaxRows int, meta *TableMetadata, coverage *IndexCoverage) (int, string, error) {
	isFullScan, emptyWhere := coverage == nil || coverage.Status == CoverageFullTableScan, strings.TrimSpace(effectiveWhere) == ""
	switch env {
	case "PRD":
		if requestedMaxRows > maxFetchRowsPRD {
			return 0, "", newError(CodePRDRowLimitExceeded, "PRD fetch budget exceeded: maxRows=%d > %d", requestedMaxRows, maxFetchRowsPRD)
		}
		eff := posOr(requestedMaxRows, defaultFetchRowsPRD)
		if !isFullScan {
			return eff, "", nil
		}
		if emptyWhere || coverage == nil || coverage.LargeTable || coverage.SizeCategory >= 2 || meta.TabkatUnknown {
			return 0, "", newError(CodeUnindexedScanDenied, "Unindexed full table scan on %s is denied in PRD (TABKAT=%d).", table, meta.SizeCategory)
		}
		return eff, fmt.Sprintf("PRD full table scan allowed only because %s is small (TABKAT=%d) with WHERE.", table, meta.SizeCategory), nil
	case "TEST", "DEV", "DEV_DATA", "SAND":
		if requestedMaxRows > maxFetchRowsDevTest {
			return 0, "", newError(CodeInvalidArguments, "maxRows=%d exceeds maximum allowed %d", requestedMaxRows, maxFetchRowsDevTest)
		}
		eff := posOr(requestedMaxRows, defaultFetchRowsDev)
		if !isFullScan {
			return eff, "", nil
		}
		if env == "TEST" {
			if eff > 100 {
				return 0, "", newError(CodeUnindexedScanDenied, "Unindexed full table scan on %s in TEST blocked for maxRows=%d (> 100).", table, eff)
			}
			return eff, fmt.Sprintf("Full table scan on %s in TEST allowed within safety limit (maxRows=%d <= 100).", table, eff), nil
		}
		if eff > 500 {
			return 500, fmt.Sprintf("Full table scan on %s in %s automatically capped at maxRows=500.", table, env), nil
		}
		return eff, fmt.Sprintf("Full table scan on %s in %s (maxRows=%d).", table, env, eff), nil
	default:
		return 0, "", newError(CodeLandscapeEnvUnknown, "SAP environment is unknown (%q); specify DEV, DEV_DATA, SAND, TEST, or PRD explicitly", env)
	}
}

func extractPKFields(fields []FieldDef, excludeClient bool) (pks []FieldDef) {
	for _, f := range fields {
		if f.KeyFlag && (!excludeClient || !isClientField(f.FieldName, f.DataType)) {
			pks = append(pks, f)
		}
	}
	slices.SortFunc(pks, func(a, b FieldDef) int { return cmp.Compare(a.Position, b.Position) })
	return
}
func RowWidthBytes(fields []FieldDef) int {
	if len(fields) == 0 {
		return 0
	}
	sum := len(fields) - 1
	for _, f := range fields {
		sum += max(f.Length, 1)
	}
	return sum
}
func planVerticalPackets(table string, fields, pkFields []FieldDef) ([][]FieldDef, error) {
	if len(fields) <= maxRFCFieldsPerCall && RowWidthBytes(fields) <= maxRFCRowWidthBytes {
		return [][]FieldDef{fields}, nil
	}
	if len(pkFields) == 0 {
		return nil, newError(CodeFieldTooWide, "Selected fields of %s exceed 512 bytes (%d), and table has no PK for vertical splitting", table, RowWidthBytes(fields))
	}
	pkSet := make(map[string]bool, len(pkFields))
	for _, pk := range pkFields {
		if pk.Length > maxRFCRowWidthBytes {
			return nil, newError(CodeFieldTooWide, "Primary key field %s of %s exceeds 512 bytes", pk.FieldName, table)
		}
		pkSet[pk.FieldName] = true
	}
	if len(pkFields) >= maxRFCFieldsPerCall || RowWidthBytes(pkFields) > maxRFCRowWidthBytes {
		return nil, newError(CodeFieldTooWide, "Primary key of %s alone exceeds 512-byte RFC_READ_TABLE buffer (%d bytes)", table, RowWidthBytes(pkFields))
	}
	var packets [][]FieldDef
	cur := slices.Clone(pkFields)
	for _, f := range fields {
		if pkSet[f.FieldName] {
			continue
		}
		if cand := append(cur, f); len(cand) <= maxRFCFieldsPerCall && RowWidthBytes(cand) <= maxRFCRowWidthBytes {
			cur = cand
			continue
		}
		if len(cur) > len(pkFields) {
			packets = append(packets, cur)
		}
		if cur = append(slices.Clone(pkFields), f); len(cur) > maxRFCFieldsPerCall || RowWidthBytes(cur) > maxRFCRowWidthBytes {
			return nil, newError(CodeFieldTooWide, "Field %s (%d bytes) + PK (%d bytes) exceeds 512-byte RFC_READ_TABLE limit", f.FieldName, f.Length, RowWidthBytes(pkFields))
		}
	}
	return append(packets, cur), nil
}
func orderFieldsForRFC(fields []FieldDef) []string {
	bestIdx, bestScore := -1, -1
	if len(fields) > 1 {
		for i, f := range fields {
			if slices.Contains([]string{"CHAR", "LANG", "LCHR", "SSTR"}, upperTrim(f.DataType)) {
				if score := f.Length*2 + map[bool]int{true: 1}[!f.KeyFlag]; score > bestScore {
					bestScore, bestIdx = score, i
				}
			}
		}
	}
	out := make([]string, 0, len(fields))
	for i, f := range fields {
		if i != bestIdx {
			out = append(out, f.FieldName)
		}
	}
	if bestIdx >= 0 {
		out = append(out, fields[bestIdx].FieldName)
	}
	return out
}
func planWhereChunks(rawWhere string, inFilter *InFilter, maxWhereChars int) ([]string, error) {
	trimmed := strings.TrimSpace(rawWhere)
	if inFilter != nil {
		return BuildINWhereChunks(trimmed, inFilter.Field, inFilter.Values, maxWhereChars)
	}
	if trimmed == "" {
		return []string{""}, nil
	}
	if inline := ParseInlineIN(trimmed); inline != nil {
		return BuildINWhereChunks(inline.Remaining, inline.Field, inline.Values, maxWhereChars)
	}
	norm := normalizeWhereWhitespace(trimmed)
	return []string{norm}, ValidateWhereOptions(norm)
}
func executeVerticalPage(ctx context.Context, reader TableReader, table string, rfcPackets [][]string, where string, pageLimit int, mergePK []FieldDef, rfcCalls *atomic.Int64, sem chan struct{}) ([]map[string]string, error) {
	rfcCalls.Add(1)
	firstRes, err := reader.ReadTableData(ctx, TableDataRequest{table, where, rfcPackets[0], pageLimit})
	if err != nil || firstRes == nil || len(firstRes.Rows) == 0 {
		return nil, err
	}
	if len(rfcPackets) == 1 {
		return firstRes.Rows, nil
	}
	merged, byPK := make([]map[string]string, len(firstRes.Rows)), make(map[string]map[string]string, len(firstRes.Rows))
	for i, r := range firstRes.Rows {
		cp := maps.Clone(r)
		merged[i], byPK[compositePKKey(mergePK, cp)] = cp, cp
	}
	type pktResult struct {
		rows []map[string]string
		err  error
	}
	results, wg := make([]pktResult, len(rfcPackets)-1), sync.WaitGroup{}
	for idx := 1; idx < len(rfcPackets); idx++ {
		wg.Add(1)
		go func(pktIdx int) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[pktIdx-1] = pktResult{err: ctx.Err()}
				return
			}
			rfcCalls.Add(1)
			res, rErr := reader.ReadTableData(ctx, TableDataRequest{table, where, rfcPackets[pktIdx], pageLimit})
			if rErr != nil {
				results[pktIdx-1] = pktResult{err: rErr}
			} else if res != nil {
				results[pktIdx-1] = pktResult{rows: res.Rows}
			}
		}(idx)
	}
	wg.Wait()
	for _, pr := range results {
		if pr.err != nil {
			return nil, pr.err
		}
		for _, r := range pr.rows {
			if target := byPK[compositePKKey(mergePK, r)]; target != nil {
				maps.Copy(target, r)
			}
		}
	}
	return merged, nil
}
func compositePKKey(pkFields []FieldDef, row map[string]string) string {
	var sb strings.Builder
	for i, f := range pkFields {
		if i > 0 {
			sb.WriteByte('\x1f')
		}
		sb.WriteString(strings.TrimRight(row[f.FieldName], " "))
	}
	return sb.String()
}
func findMaxPKRow(pkFields []FieldDef, rows []map[string]string) map[string]string {
	best := rows[0]
	for _, r := range rows[1:] {
		for _, f := range pkFields {
			if va, vb := strings.TrimRight(r[f.FieldName], " "), strings.TrimRight(best[f.FieldName], " "); va != vb {
				if va > vb {
					best = r
				}
				break
			}
		}
	}
	return best
}
func truncateUTF8(s string, maxChars int) string {
	if maxChars <= 0 {
		return ""
	}
	count := 0
	for idx := range s {
		if count == maxChars {
			return s[:idx]
		}
		count++
	}
	return s
}
func fitFetchResultBudget(res *FetchResult) {
	if res == nil {
		return
	}
	byteLen := func() int { b, _ := json.Marshal(res); return len(b) }
	if byteLen() <= targetFetchBytes {
		return
	}
	for _, capRows := range []int{5, 3, 1, 0} {
		if len(res.SampleRows) > capRows {
			res.SampleRows = res.SampleRows[:capRows]
			if byteLen() <= targetFetchBytes {
				return
			}
		}
	}
	if byteLen() > maxFetchResponseByte {
		res.Warnings = res.Warnings[:min(len(res.Warnings), 3)]
		if cov := res.IndexCoverage; cov != nil {
			cov.Warnings, cov.Recommendations = cov.Warnings[:min(len(cov.Warnings), 3)], cov.Recommendations[:min(len(cov.Recommendations), 3)]
			if byteLen() > maxFetchResponseByte {
				cov.AllIndexes = cov.AllIndexes[:min(len(cov.AllIndexes), 10)]
			}
		}
	}
}
