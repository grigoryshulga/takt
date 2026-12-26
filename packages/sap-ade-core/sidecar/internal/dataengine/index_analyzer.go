package dataengine

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/store"
)

const (
	defaultIndexCacheTTL = 24 * time.Hour
	indexCacheKeyPrefix  = "dataengine:index_meta:v1:"
)

var knownLargeTables = map[string]bool{"BSEG": true, "MSEG": true, "VBAP": true, "VBAK": true, "LIKP": true, "LIPS": true, "BKPF": true, "CDPOS": true, "EKPO": true, "MKPF": true, "EKKO": true, "ACDOCA": true, "VBRK": true, "VBRP": true, "COEP": true, "MATDOC": true}

func IsKnownLargeTable(table string) bool { return knownLargeTables[upperTrim(table)] }

type (
	IndexAnalyzer struct {
		kv    store.KVStore
		ttl   time.Duration
		now   func() time.Time
		mu    sync.RWMutex
		memKV map[string]*TableMetadata
	}
	indexCandidate struct {
		idx                             IndexInfo
		matched, missingLeading         []string
		firstNonClient                  PredicateKind
		stoppedByRange                  bool
		allNonClient, matchedCount, eqs int
	}
)

func NewIndexAnalyzer(kv store.KVStore, ttl time.Duration, now func() time.Time) *IndexAnalyzer {
	return &IndexAnalyzer{kv: kv, ttl: posOr(ttl, defaultIndexCacheTTL), now: defaultNow(now), memKV: map[string]*TableMetadata{}}
}

func (a *IndexAnalyzer) loadCached(ctx context.Context, key string) (*TableMetadata, bool) {
	now := a.now().UTC()
	if a.kv != nil {
		if raw, ok, err := a.kv.Get(ctx, key); err == nil && ok && len(raw) > 0 {
			var meta TableMetadata
			if json.Unmarshal(raw, &meta) == nil && meta.Definition != nil && now.Sub(meta.CachedAt) < a.ttl {
				return &meta, true
			}
		}
		return nil, false
	}
	a.mu.RLock()
	meta := a.memKV[key]
	a.mu.RUnlock()
	return meta, meta != nil && meta.Definition != nil && now.Sub(meta.CachedAt) < a.ttl
}

func (a *IndexAnalyzer) LoadMetadata(ctx context.Context, reader TableReader, cacheScope, table string, refresh bool) (*TableMetadata, []string, error) {
	table = upperTrim(table)
	if table == "" {
		return nil, nil, newError(CodeInvalidArguments, "table name is required")
	}
	key := indexCacheKeyPrefix + cmp.Or(strings.TrimSpace(cacheScope), "default") + ":" + table
	if !refresh {
		if cached, ok := a.loadCached(ctx, key); ok {
			return cached, nil, nil
		}
	}
	def, err := reader.ReadTableDefinition(ctx, table)
	if err != nil || def == nil {
		return nil, nil, cmp.Or(err, fmt.Errorf("empty table definition for %s", table))
	}
	def.Name = cmp.Or(def.Name, table)
	indexes := make([]IndexInfo, 0, 8)
	if pkDefs := extractPKFields(def.Fields, false); len(pkDefs) > 0 {
		pkNames := make([]string, len(pkDefs))
		for i, f := range pkDefs {
			pkNames[i] = f.FieldName
		}
		indexes = append(indexes, IndexInfo{"PRIMARY", table + "~0", true, true, true, pkNames})
	}
	var warnings []string
	degraded, quotedTable := false, quoteSAPLiteral(table)
	readMeta := func(tbl string, fields []string, where string, maxRows int, warnFmt string) (*TableDataResult, error) {
		res, rErr := reader.ReadTableData(ctx, TableDataRequest{tbl, where, fields, maxRows})
		if rErr != nil {
			degraded, warnings = true, append(warnings, fmt.Sprintf(warnFmt, rErr))
		}
		return res, rErr
	}
	dd12Res, dd12Err := readMeta("DD12L", []string{"SQLTAB", "INDEXNAME", "AS4LOCAL", "UNIQUEFLAG", "DBINDEX"}, fmt.Sprintf("SQLTAB = %s AND AS4LOCAL = 'A'", quotedTable), 100, "DD12L index header metadata unavailable (%v); analyzed primary key only.")
	var dd17Res *TableDataResult
	var dd17Err error
	if dd12Err == nil && dd12Res != nil && len(dd12Res.Rows) > 0 {
		dd17Res, dd17Err = readMeta("DD17S", []string{"SQLTAB", "INDEXNAME", "POSITION", "FIELDNAME"}, fmt.Sprintf("SQLTAB = %s AND AS4LOCAL = 'A'", quotedTable), 500, "DD17S index field metadata unavailable (%v); analyzed primary key only.")
	}
	if dd12Err == nil && dd17Err == nil && dd12Res != nil {
		type posField struct {
			pos  int
			name string
		}
		fieldsByIndex, secByName, secNames := map[string][]posField{}, map[string]map[string]string{}, []string(nil)
		if dd17Res != nil {
			for _, row := range dd17Res.Rows {
				if idxName, fn := upperTrim(row["INDEXNAME"]), upperTrim(row["FIELDNAME"]); idxName != "" && fn != "" {
					pos, _ := strconv.Atoi(strings.TrimSpace(row["POSITION"]))
					fieldsByIndex[idxName] = append(fieldsByIndex[idxName], posField{pos, fn})
				}
			}
		}
		for _, row := range dd12Res.Rows {
			if idxName := upperTrim(row["INDEXNAME"]); idxName != "" && idxName != "PRIMARY" && idxName != "0" && secByName[idxName] == nil {
				secByName[idxName], secNames = row, append(secNames, idxName)
			}
		}
		slices.Sort(secNames)
		for _, idxName := range secNames {
			row, pfs := secByName[idxName], fieldsByIndex[idxName]
			slices.SortFunc(pfs, func(a, b posField) int { return cmp.Compare(a.pos, b.pos) })
			fnames := make([]string, len(pfs))
			for i, pf := range pfs {
				fnames[i] = pf.name
			}
			dbIdx := strings.TrimSpace(row["DBINDEX"])
			indexes = append(indexes, IndexInfo{idxName, dbIdx, false, strings.EqualFold(strings.TrimSpace(row["UNIQUEFLAG"]), "X"), dbIdx != "", fnames})
		}
	}
	tabkat, tabart, tabkatUnknown := 0, "", false
	dd09Res, dd09Err := readMeta("DD09L", []string{"TABNAME", "AS4LOCAL", "TABART", "TABKAT"}, fmt.Sprintf("TABNAME = %s AND AS4LOCAL = 'A'", quotedTable), 10, "DD09L size category unavailable (%v); assuming conservative fail-safe size.")
	if dd09Err != nil || dd09Res == nil || len(dd09Res.Rows) == 0 {
		tabkatUnknown = true
	} else {
		tabart = strings.TrimSpace(dd09Res.Rows[0]["TABART"])
		if rawKat := strings.TrimSpace(dd09Res.Rows[0]["TABKAT"]); rawKat == "" {
			tabkatUnknown = true
		} else if parsed, err := strconv.Atoi(rawKat); err == nil && parsed >= 0 {
			tabkat = parsed
		}
	}
	meta := &TableMetadata{table, def, indexes, tabkat, tabkatUnknown, tabart, a.now().UTC()}
	if !degraded {
		if a.kv != nil {
			if raw, err := json.Marshal(meta); err == nil {
				_ = a.kv.Set(ctx, key, raw)
			}
		} else {
			a.mu.Lock()
			a.memKV[key] = meta
			a.mu.Unlock()
		}
	}
	return meta, warnings, nil
}

func (a *IndexAnalyzer) Analyze(ctx context.Context, reader TableReader, cacheScope, table, where string, refresh bool) (*TableMetadata, *IndexCoverage, error) {
	meta, metaWarnings, err := a.LoadMetadata(ctx, reader, cacheScope, table, refresh)
	if err != nil {
		return nil, nil, err
	}
	cov := AnalyzeCoverage(meta, where)
	if len(metaWarnings) > 0 {
		cov.Warnings = append(metaWarnings, cov.Warnings...)
	}
	return meta, cov, nil
}

func nonClientIndexFields(fields []string, fieldTypes map[string]string) []string {
	out := make([]string, 0, len(fields))
	for i, fn := range fields {
		if up := strings.ToUpper(fn); i > 0 || !isClientField(up, fieldTypes[up]) {
			out = append(out, up)
		}
	}
	return out
}

func AnalyzeCoverage(meta *TableMetadata, where string) *IndexCoverage {
	if meta == nil {
		return &IndexCoverage{Status: CoverageFullTableScan, AllIndexes: []IndexInfo{}, Warnings: []string{"Table metadata unavailable."}, AntiPatterns: []string{}, Recommendations: []string{}}
	}
	largeTable, fieldTypes := IsKnownLargeTable(meta.Table) || meta.SizeCategory >= 4, map[string]string{}
	if meta.Definition != nil {
		for _, f := range meta.Definition.Fields {
			fieldTypes[strings.ToUpper(f.FieldName)] = strings.ToUpper(f.DataType)
		}
	}
	cov, parsed := &IndexCoverage{Status: CoverageFullTableScan, AllIndexes: slices.Clone(meta.Indexes), SizeCategory: meta.SizeCategory, LargeTable: largeTable, Warnings: []string{}, AntiPatterns: []string{}, Recommendations: []string{}}, AnalyzeWhere(where)
	cov.AntiPatterns = append(cov.AntiPatterns, parsed.AntiPatterns...)
	if parsed.Empty {
		if largeTable {
			cov.AntiPatterns = append(cov.AntiPatterns, fmt.Sprintf("Empty WHERE clause on large table %s (TABKAT=%d)", meta.Table, meta.SizeCategory))
		}
		cov.Warnings = append(cov.Warnings, fmt.Sprintf("Empty WHERE clause causes a full table scan on %s.", meta.Table))
		addIndexRecommendations(cov, meta, fieldTypes)
		return cov
	}
	var bestActive *indexCandidate
	for _, idx := range cov.AllIndexes {
		c := evalIndexCandidate(idx, fieldTypes, parsed)
		if !idx.CreatedInDB {
			if c.matchedCount > 0 {
				msg := fmt.Sprintf("Index %s matches WHERE field(s) [%s] in DDIC, but DBINDEX is empty (not created in DB) — cannot be used", idx.Name, strings.Join(c.matched, ", "))
				cov.AntiPatterns, cov.Warnings = append(cov.AntiPatterns, msg), append(cov.Warnings, msg+".")
			}
			continue
		}
		if c.matchedCount > 0 && (bestActive == nil || isBetterCandidate(c, *bestActive)) {
			cp := c
			bestActive = &cp
		}
	}
	if bestActive == nil {
		cov.Warnings = append(cov.Warnings, fmt.Sprintf("WHERE clause does not cover the leading field(s) of any active DB index on %s (full table scan).", meta.Table))
		addIndexRecommendations(cov, meta, fieldTypes)
		return cov
	}
	missing := bestActive.missingLeading
	if missing == nil {
		missing = []string{}
	}
	cov.MatchedIndex = &IndexMatch{bestActive.idx.Name, bestActive.idx.DBIndex, bestActive.idx.Primary, bestActive.idx.Unique, bestActive.idx.Fields, bestActive.matched, missing}
	switch {
	case bestActive.firstNonClient == PredRange:
		cov.Status, cov.Warnings = CoveragePartialIndex, append(cov.Warnings, fmt.Sprintf("Index %s is matched via a range predicate on leading field %s (partial index scan).", bestActive.idx.Name, bestActive.matched[0]))
	case bestActive.idx.Primary:
		cov.Status = CoveragePrimaryKey
	default:
		cov.Status = CoverageSecondaryIndex
	}
	if bestActive.stoppedByRange && len(bestActive.matched) < bestActive.allNonClient {
		cov.Recommendations = append(cov.Recommendations, fmt.Sprintf("Range condition on %s stops prefix matching on index %s; use equality on earlier columns for tighter selectivity.", bestActive.matched[len(bestActive.matched)-1], bestActive.idx.Name))
	}
	if len(cov.AntiPatterns) > 0 {
		cov.Warnings = append(cov.Warnings, "WHERE clause contains query anti-patterns that may degrade selectivity.")
	}
	return cov
}

func evalIndexCandidate(idx IndexInfo, fieldTypes map[string]string, parsed *WhereAnalysis) indexCandidate {
	nonClient := nonClientIndexFields(idx.Fields, fieldTypes)
	c := indexCandidate{idx: idx, allNonClient: len(nonClient)}
	if parsed.HasORAcrossFields {
		c.missingLeading = nonClient
		return c
	}
	for i, fn := range nonClient {
		switch kind := parsed.FieldKinds[fn]; kind {
		case PredEquality, PredRange:
			if i == 0 {
				c.firstNonClient = kind
			}
			c.matched, c.matchedCount = append(c.matched, fn), c.matchedCount+1
			if kind == PredEquality {
				c.eqs++
			} else {
				c.stoppedByRange = true
				return c
			}
		default:
			c.missingLeading = append(c.missingLeading, fn)
			return c
		}
	}
	return c
}

func isBetterCandidate(a, b indexCandidate) bool {
	bi := func(v bool) int { return map[bool]int{true: 1}[v] }
	score := func(c indexCandidate) [6]int {
		return [6]int{bi(c.firstNonClient == PredEquality), bi(c.matchedCount == c.allNonClient && c.allNonClient > 0 && c.idx.Unique), c.eqs, c.matchedCount, bi(c.idx.Primary), bi(c.idx.Unique)}
	}
	sa, sb := score(a), score(b)
	for i := range sa {
		if sa[i] != sb[i] {
			return sa[i] > sb[i]
		}
	}
	return a.idx.Name < b.idx.Name
}

func isClientField(fieldName, sapType string) bool {
	up := upperTrim(fieldName)
	return strings.EqualFold(sapType, "CLNT") || up == "MANDT" || up == "CLIENT"
}

func addIndexRecommendations(cov *IndexCoverage, meta *TableMetadata, fieldTypes map[string]string) {
	for _, idx := range meta.Indexes {
		if !idx.CreatedInDB {
			continue
		}
		leading := nonClientIndexFields(idx.Fields, fieldTypes)
		if len(leading) == 0 {
			continue
		}
		leading = leading[:min(len(leading), 3)]
		if idx.Primary {
			cov.Recommendations = append(cov.Recommendations, "Filter on primary key leading field(s): "+strings.Join(leading, ", "))
		} else {
			cov.Recommendations = append(cov.Recommendations, fmt.Sprintf("Or filter on active index %s (%s) leading field(s): %s", idx.Name, idx.DBIndex, strings.Join(leading, ", ")))
		}
		if len(cov.Recommendations) >= 4 {
			break
		}
	}
}
