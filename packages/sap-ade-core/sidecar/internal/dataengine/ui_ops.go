package dataengine

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

const (
	defaultUILimit        = 100
	maxUILimit            = 500
	maxGroupByColumns     = 10
	maxAggregateMetrics   = 10
	defaultExportMaxBytes = 5 * 1024 * 1024
	maxExportMaxBytes     = 25 * 1024 * 1024
)

var exportMimeByFmt = map[string]string{
	"csv": "text/csv;charset=utf-8", "tsv": "text/tab-separated-values;charset=utf-8",
	"json": "application/json;charset=utf-8", "xlsx": xlsxMimeType,
}

func resolveBoundedLimit(raw, defVal, maxVal int) (int, error) {
	if raw <= 0 {
		return defVal, nil
	}
	if raw > maxVal {
		return 0, newError(CodeInvalidArguments, "limit must be between 1 and %d", maxVal)
	}
	return raw, nil
}
func (s *DatasetStore) withROQuery(ctx context.Context, datasetID, dbPath string, timeout time.Duration, fn func(context.Context, *sql.DB) error) error {
	db, releaseDB, err := s.acquireRODB(ctx, datasetID, dbPath)
	if err != nil {
		return err
	}
	defer releaseDB()
	qCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return fn(qCtx, db)
}
func (s *DatasetStore) countFilteredRows(ctx context.Context, db *sql.DB, meta *DatasetMetadata, whereSQL string, whereArgs []any) (int, error) {
	if whereSQL == "" {
		return meta.RowCount, nil
	}
	h := sha256.New()
	_, _ = h.Write([]byte(whereSQL + "\x00"))
	if len(whereArgs) > 0 {
		if b, err := json.Marshal(whereArgs); err == nil {
			_, _ = h.Write(b)
		}
	}
	key := hex.EncodeToString(h.Sum(nil))
	s.cacheMu.Lock()
	cached, ok := s.countCache[meta.DatasetID][key]
	s.cacheMu.Unlock()
	if ok {
		return cached, nil
	}
	var total int
	if err := db.QueryRowContext(ctx, fmt.Sprintf(`SELECT COUNT(*) FROM %s%s`, quoteSQLIdent(meta.TableName), whereSQL), whereArgs...).Scan(&total); err != nil {
		return 0, err
	}
	s.cacheMu.Lock()
	m := s.countCache[meta.DatasetID]
	if m == nil {
		m = make(map[string]int, 8)
		s.countCache[meta.DatasetID] = m
	} else if len(m) >= defaultCountCacheMaxPerDataset {
		clear(m)
	}
	m[key] = total
	s.cacheMu.Unlock()
	return total, nil
}
func (s *DatasetStore) prepareUI(workspaceID, datasetID string, filters []UIFilter, search string) (*DatasetMetadata, string, map[string]ColumnSchema, string, []any, error) {
	meta, dbPath, err := s.GetMetadata(workspaceID, datasetID)
	if err != nil {
		return nil, "", nil, "", nil, err
	}
	colMap := schemaByUpperName(meta.Schema)
	whereSQL, whereArgs, err := buildUIFilterWhere(meta.Schema, colMap, filters, search)
	return meta, dbPath, colMap, whereSQL, whereArgs, err
}

func (s *DatasetStore) PageDataset(ctx context.Context, workspaceID string, req DatasetPageRequest) (*DatasetPageResult, error) {
	return runChecked(func() (*DatasetPageResult, error) {
		started := s.now()
		failIf(req.Offset < 0, CodeInvalidArguments, "offset must be >= 0")
		limit := must(resolveBoundedLimit(req.Limit, defaultUILimit, maxUILimit))
		meta, dbPath, colMap, whereSQL, whereArgs, err := s.prepareUI(workspaceID, req.DatasetID, req.Filters, req.Search)
		abortIf(err)
		orderSQL, sortCol, err := buildUIOrderBy(colMap, req.SortBy, req.SortDir)
		abortIf(err)
		if sortCol != "" && meta.RowCount > s.lazySortIndexThreshold {
			s.ensureSortIndex(ctx, meta.DatasetID, dbPath, meta.TableName, sortCol)
		}
		var totalFiltered int
		var rows []map[string]any
		abortIf(s.withROQuery(ctx, meta.DatasetID, dbPath, s.queryTimeout, func(qCtx context.Context, db *sql.DB) error {
			var qErr error
			if totalFiltered, qErr = s.countFilteredRows(qCtx, db, meta, whereSQL, whereArgs); qErr != nil {
				return fmt.Errorf("count filtered dataset rows: %w", qErr)
			}
			selectCols := make([]string, len(meta.Schema))
			for i, c := range meta.Schema {
				selectCols[i] = quoteSQLIdent(c.Name)
			}
			_, rows, _, qErr = execBoundedSelect(qCtx, db, fmt.Sprintf(`SELECT %s FROM %s%s%s LIMIT ? OFFSET ?`, strings.Join(selectCols, ", "), quoteSQLIdent(meta.TableName), whereSQL, orderSQL), append(slices.Clone(whereArgs), limit, req.Offset), limit)
			return qErr
		}))
		return &DatasetPageResult{meta.DatasetID, meta.TableName, meta.Title, meta.Env, meta.Sources, meta.Schema, rows, req.Offset, limit, meta.RowCount, totalFiltered, s.now().Sub(started).Milliseconds()}, nil
	})
}

func (s *DatasetStore) DistinctDataset(ctx context.Context, workspaceID string, req DatasetDistinctRequest) (*DatasetDistinctResult, error) {
	return runChecked(func() (*DatasetDistinctResult, error) {
		started := s.now()
		meta, dbPath, err := s.GetMetadata(workspaceID, req.DatasetID)
		abortIf(err)
		colMap := schemaByUpperName(meta.Schema)
		col, ok := colMap[upperTrim(req.Field)]
		failIf(!ok, CodeInvalidArguments, "Unknown distinct field %q", req.Field)
		limit := must(resolveBoundedLimit(req.Limit, defaultUILimit, maxUILimit))
		var otherFilters []UIFilter
		for _, f := range req.Filters {
			if !strings.EqualFold(strings.TrimSpace(f.Field), col.Name) {
				otherFilters = append(otherFilters, f)
			}
		}
		whereSQL, whereArgs, err := buildUIFilterWhere(meta.Schema, colMap, otherFilters, req.GlobalSearch)
		abortIf(err)
		colIdent := quoteSQLIdent(col.Name)
		if q := strings.TrimSpace(req.Search); q != "" {
			likeClause := fmt.Sprintf(`LOWER(CAST(%s AS TEXT)) LIKE LOWER(?) ESCAPE '\'`, colIdent)
			whereSQL = map[bool]string{true: " WHERE " + likeClause, false: whereSQL + " AND " + likeClause}[whereSQL == ""]
			whereArgs = append(whereArgs, "%"+escapeLikePattern(q)+"%")
		}
		var totalDistinct int
		values, truncated := make([]DatasetDistinctValue, 0, min(limit, 64)), false
		abortIf(s.withROQuery(ctx, meta.DatasetID, dbPath, s.queryTimeout, func(qCtx context.Context, db *sql.DB) error {
			tableIdent := quoteSQLIdent(meta.TableName)
			if err := db.QueryRowContext(qCtx, fmt.Sprintf(`SELECT COUNT(*) FROM (SELECT 1 FROM %s%s GROUP BY %s)`, tableIdent, whereSQL, colIdent), whereArgs...).Scan(&totalDistinct); err != nil {
				return fmt.Errorf("count distinct values: %w", err)
			}
			rows, err := db.QueryContext(qCtx, fmt.Sprintf(`SELECT %s, COUNT(*) AS cnt FROM %s%s GROUP BY %s ORDER BY cnt DESC, %s ASC LIMIT ?`, colIdent, tableIdent, whereSQL, colIdent, colIdent), append(slices.Clone(whereArgs), limit+1)...)
			if err != nil {
				return fmt.Errorf("query distinct values: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				if len(values) >= limit {
					truncated = true
					break
				}
				var rawVal any
				var cnt int
				if err := rows.Scan(&rawVal, &cnt); err != nil {
					return fmt.Errorf("scan distinct value: %w", err)
				}
				values = append(values, DatasetDistinctValue{normalizeSQLiteScanValue(rawVal), cnt})
			}
			return rows.Err()
		}))
		return &DatasetDistinctResult{meta.DatasetID, col.Name, values, totalDistinct, truncated || totalDistinct > len(values), s.now().Sub(started).Milliseconds()}, nil
	})
}

func (s *DatasetStore) AggregateDataset(ctx context.Context, workspaceID string, req DatasetAggregateRequest) (*DatasetAggregateResult, error) {
	return runChecked(func() (*DatasetAggregateResult, error) {
		started := s.now()
		failIf(len(req.GroupBy) > maxGroupByColumns, CodeInvalidArguments, "groupBy supports at most %d columns", maxGroupByColumns)
		failIf(len(req.Metrics) == 0 || len(req.Metrics) > maxAggregateMetrics, CodeInvalidArguments, "metrics must contain between 1 and %d items", maxAggregateMetrics)
		limit := must(resolveBoundedLimit(req.Limit, defaultUILimit, maxUILimit))
		meta, dbPath, colMap, whereSQL, whereArgs, err := s.prepareUI(workspaceID, req.DatasetID, req.Filters, req.Search)
		abortIf(err)
		var groupCols, groupIdents, selectExprs, outputCols []string
		sortableCols, seenOut, firstMetricIdent := map[string]string{}, map[string]struct{}{}, ""
		for _, rawG := range req.GroupBy {
			col, ok := colMap[upperTrim(rawG)]
			failIf(!ok, CodeInvalidArguments, "Unknown groupBy column %q", rawG)
			if up := strings.ToUpper(col.Name); func() bool { _, dup := seenOut[up]; return !dup }() {
				seenOut[up] = struct{}{}
				ident := quoteSQLIdent(col.Name)
				groupCols, groupIdents, selectExprs, outputCols, sortableCols[up] = append(groupCols, col.Name), append(groupIdents, ident), append(selectExprs, ident), append(outputCols, col.Name), ident
			}
		}
		for _, m := range req.Metrics {
			op, fieldName := strings.ToLower(strings.TrimSpace(m.Op)), upperTrim(m.Field)
			targetSQL, colName, colType := "", "", ""
			if !(op == "count" && (fieldName == "" || fieldName == "*")) {
				col, ok := colMap[fieldName]
				failIf(!ok, CodeInvalidArguments, "Unknown metric field %q for op %q", m.Field, op)
				targetSQL, colName, colType = quoteSQLIdent(col.Name), col.Name, col.SQLiteType
			}
			expr, defAlias, _, _, err := buildAggExpr(op, targetSQL, colName, colType, "", false)
			abortIf(err)
			alias := cmp.Or(strings.TrimSpace(m.Alias), defAlias)
			alias = alias[:min(len(alias), 64)]
			failIf(!safeMetricAliasRe.MatchString(alias), CodeInvalidArguments, "Invalid metric alias %q", alias)
			alias = dedupUpperName(alias, seenOut)
			aliasIdent := quoteSQLIdent(alias)
			firstMetricIdent = cmp.Or(firstMetricIdent, aliasIdent)
			selectExprs, outputCols, sortableCols[strings.ToUpper(alias)] = append(selectExprs, expr+" AS "+aliasIdent), append(outputCols, alias), aliasIdent
		}
		orderSQL := ""
		if sortBy := strings.TrimSpace(req.SortBy); sortBy != "" {
			ident, ok := sortableCols[strings.ToUpper(sortBy)]
			if !ok && firstMetricIdent != "" {
				ident = firstMetricIdent
			}
			if ident != "" {
				dir, dirErr := parseSortDir(req.SortDir, "ASC")
				if !ok && (strings.TrimSpace(req.SortDir) == "" || dirErr != nil) {
					dir, dirErr = "DESC", nil
				}
				abortIf(dirErr)
				orderSQL = " ORDER BY " + ident + " " + dir
			}
		}
		totalGroups, groups, truncated := 1, []map[string]any(nil), false
		abortIf(s.withROQuery(ctx, meta.DatasetID, dbPath, s.queryTimeout, func(qCtx context.Context, db *sql.DB) error {
			tableIdent, groupSQL := quoteSQLIdent(meta.TableName), ""
			if len(groupIdents) > 0 {
				groupSQL = " GROUP BY " + strings.Join(groupIdents, ", ")
				if err := db.QueryRowContext(qCtx, fmt.Sprintf(`SELECT COUNT(*) FROM (SELECT 1 FROM %s%s%s)`, tableIdent, whereSQL, groupSQL), whereArgs...).Scan(&totalGroups); err != nil {
					return fmt.Errorf("count aggregate groups: %w", err)
				}
			}
			var qErr error
			_, groups, truncated, qErr = execBoundedSelect(qCtx, db, fmt.Sprintf(`SELECT %s FROM %s%s%s%s LIMIT ?`, strings.Join(selectExprs, ", "), tableIdent, whereSQL, groupSQL, orderSQL), append(slices.Clone(whereArgs), limit+1), limit)
			return qErr
		}))
		return &DatasetAggregateResult{meta.DatasetID, groupCols, outputCols, groups, totalGroups, truncated || totalGroups > len(groups), s.now().Sub(started).Milliseconds()}, nil
	})
}

func (s *DatasetStore) ExportDataset(ctx context.Context, workspaceID string, req DatasetExportRequest) (*DatasetExportResult, error) {
	return runChecked(func() (*DatasetExportResult, error) {
		started, format := s.now(), strings.ToLower(strings.TrimSpace(req.Format))
		mimeType, ok := exportMimeByFmt[format]
		failIf(!ok, CodeInvalidArguments, "Unsupported export format %q (expected csv, tsv, json, or xlsx)", req.Format)
		maxBytes := posOr(req.MaxBytes, defaultExportMaxBytes)
		failIf(maxBytes > maxExportMaxBytes, CodeInvalidArguments, "maxBytes (%d) exceeds maximum allowed %d bytes (25 MiB)", maxBytes, maxExportMaxBytes)
		meta, dbPath, colMap, whereSQL, whereArgs, err := s.prepareUI(workspaceID, req.DatasetID, req.Filters, req.Search)
		abortIf(err)
		orderSQL, _, err := buildUIOrderBy(colMap, req.SortBy, req.SortDir)
		abortIf(err)
		exportSchema := meta.Schema
		if len(req.Columns) > 0 {
			selected, seenCols := make([]ColumnSchema, 0, len(req.Columns)), map[string]bool{}
			for _, rawCol := range req.Columns {
				if key := upperTrim(rawCol); key != "" {
					col, exists := colMap[key]
					failIf(!exists, CodeInvalidArguments, "Unknown export column %q", rawCol)
					if !seenCols[key] {
						seenCols[key], selected = true, append(selected, col)
					}
				}
			}
			failIf(len(selected) == 0, CodeInvalidArguments, "columns list resolved to no valid columns")
			exportSchema = selected
		}
		colNames, headerNames, selectCols := make([]string, len(exportSchema)), make([]string, len(exportSchema)), make([]string, len(exportSchema))
		for i, c := range exportSchema {
			colNames[i], selectCols[i], headerNames[i] = c.Name, quoteSQLIdent(c.Name), c.Name
			if req.UseLabels {
				headerNames[i] = cmp.Or(strings.TrimSpace(c.Label), strings.TrimSpace(c.Description), c.Name)
			}
		}
		var rawBytes []byte
		var rowCount, totalFiltered int
		var truncated bool
		abortIf(s.withROQuery(ctx, meta.DatasetID, dbPath, max(s.queryTimeout, 15*time.Second), func(qCtx context.Context, db *sql.DB) error {
			var qErr error
			if totalFiltered, qErr = s.countFilteredRows(qCtx, db, meta, whereSQL, whereArgs); qErr != nil {
				return fmt.Errorf("count filtered rows for export: %w", qErr)
			}
			rows, qErr := db.QueryContext(qCtx, fmt.Sprintf(`SELECT %s FROM %s%s%s`, strings.Join(selectCols, ", "), quoteSQLIdent(meta.TableName), whereSQL, orderSQL), whereArgs...)
			if qErr != nil {
				return fmt.Errorf("query dataset rows for export: %w", qErr)
			}
			defer rows.Close()
			rawBytes, rowCount, truncated, qErr = serializeExportRows(format, meta, exportSchema, colNames, headerNames, req.UseLabels, rows, maxBytes)
			return qErr
		}))
		safeTable := cmp.Or(strings.TrimLeft(strings.ToLower(strings.NewReplacer("/", "_", "\\", "_", " ", "_").Replace(meta.TableName)), "_"), "dataset")
		return &DatasetExportResult{meta.DatasetID, format, fmt.Sprintf("%s_%s.%s", safeTable, meta.DatasetID, format), mimeType, base64.StdEncoding.EncodeToString(rawBytes), len(rawBytes), rowCount, totalFiltered, truncated, s.now().Sub(started).Milliseconds()}, nil
	})
}

func serializeExportRows(format string, meta *DatasetMetadata, exportSchema []ColumnSchema, colNames, headerNames []string, useLabels bool, rows *sql.Rows, maxBytes int) ([]byte, int, bool, error) {
	if format == "xlsx" {
		return exportRowsToXLSX(cmp.Or(strings.TrimSpace(meta.Title), meta.TableName), exportSchema, headerNames, rows, maxBytes)
	}
	var buf, lineBuf bytes.Buffer
	rowCount, truncated := 0, false
	scanDest, scanPtrs := makeScanBuffers(len(colNames))
	tsvRepl := strings.NewReplacer("\t", " ", "\r", " ", "\n", " ")
	writeRec := func(rec []string) []byte {
		lineBuf.Reset()
		if format == "csv" {
			w := csv.NewWriter(&lineBuf)
			_ = w.Write(rec)
			w.Flush()
		} else {
			for i, c := range rec {
				if i > 0 {
					lineBuf.WriteByte('\t')
				}
				lineBuf.WriteString(tsvRepl.Replace(c))
			}
			lineBuf.WriteByte('\n')
		}
		return lineBuf.Bytes()
	}
	var jsonKeys []string
	if format == "json" {
		jsonKeys = slices.Clone(colNames)
		if useLabels {
			seenKey := make(map[string]int, len(headerNames))
			for i, h := range headerNames {
				if seenKey[h]++; seenKey[h] > 1 {
					jsonKeys[i] = fmt.Sprintf("%s (%s)", h, colNames[i])
				} else {
					jsonKeys[i] = h
				}
			}
		}
		if maxBytes < 2 {
			return nil, 0, true, nil
		}
		buf.WriteByte('[')
	} else if hdr := writeRec(headerNames); len(hdr) <= maxBytes {
		buf.Write(hdr)
	} else {
		truncated = true
	}
	rec := make([]string, len(colNames))
	for !truncated && rows.Next() {
		if err := rows.Scan(scanPtrs...); err != nil {
			return nil, 0, false, fmt.Errorf("scan export row: %w", err)
		}
		var chunk []byte
		if format == "json" {
			obj := make(map[string]any, len(jsonKeys))
			for i, key := range jsonKeys {
				obj[key] = normalizeSQLiteScanValue(scanDest[i])
			}
			b, err := json.Marshal(obj)
			if err != nil {
				return nil, 0, false, fmt.Errorf("marshal export json row: %w", err)
			}
			if buf.Len()+len(b)+map[bool]int{true: 2, false: 1}[rowCount > 0] > maxBytes {
				truncated = true
				break
			}
			if rowCount > 0 {
				buf.WriteByte(',')
			}
			chunk = b
		} else {
			for i := range colNames {
				rec[i] = asString(normalizeSQLiteScanValue(scanDest[i]))
			}
			if chunk = writeRec(rec); buf.Len()+len(chunk) > maxBytes {
				truncated = true
				break
			}
		}
		buf.Write(chunk)
		rowCount++
	}
	if format == "json" {
		buf.WriteByte(']')
	}
	return buf.Bytes(), rowCount, truncated, rows.Err()
}

func buildUIFilterWhere(schema []ColumnSchema, colMap map[string]ColumnSchema, filters []UIFilter, search string) (string, []any, error) {
	var clauses []string
	var args []any
	for _, f := range filters {
		col, ok := colMap[upperTrim(f.Field)]
		if !ok {
			return "", nil, newError(CodeInvalidArguments, "Unknown filter field %q", f.Field)
		}
		clause, fArgs, err := buildSQLPredicate(quoteSQLIdent(col.Name), f.Op, f.Value, f.Values, f.ValueTo, sqlPredicateMode{allowExtended: true, allowEmptyAliases: true, col: col})
		if err != nil {
			return "", nil, err
		}
		clauses, args = append(clauses, clause), append(args, fArgs...)
	}
	if q := strings.TrimSpace(search); q != "" && len(schema) > 0 {
		pat, orParts := "%"+escapeLikePattern(q)+"%", make([]string, len(schema))
		for i, col := range schema {
			orParts[i], args = fmt.Sprintf(`LOWER(CAST(%s AS TEXT)) LIKE LOWER(?) ESCAPE '\'`, quoteSQLIdent(col.Name)), append(args, pat)
		}
		clauses = append(clauses, "("+strings.Join(orParts, " OR ")+")")
	}
	if len(clauses) == 0 {
		return "", nil, nil
	}
	return " WHERE " + strings.Join(clauses, " AND "), args, nil
}
func buildUIOrderBy(colMap map[string]ColumnSchema, sortBy, sortDir string) (string, string, error) {
	trimmed := strings.TrimSpace(sortBy)
	if trimmed == "" {
		return "", "", nil
	}
	col, ok := colMap[strings.ToUpper(trimmed)]
	if !ok {
		return "", "", newError(CodeInvalidArguments, "Unknown sortBy column %q", sortBy)
	}
	dir, err := parseSortDir(sortDir, "ASC")
	if err != nil {
		return "", "", err
	}
	return " ORDER BY " + quoteSQLIdent(col.Name) + " " + dir, col.Name, nil
}
