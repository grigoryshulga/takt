package dataengine

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"strings"
)

const (
	maxComposeSources      = 10
	maxComposeJoins        = 9
	maxComposeWhere        = 50
	maxComposeSelect       = 100
	maxComposeComputed     = 30
	maxComposeGroupBy      = 20
	maxComposeAggregations = 30
	maxComposeHaving       = 20
	maxComposeOrderBy      = 20
	maxComposeLimit        = 50000
)

type (
	ComposeSourceRef struct {
		DatasetID string `json:"datasetId"`
		Alias     string `json:"alias"`
	}
	ComposeJoinOn struct {
		LeftColumn  string `json:"leftColumn"`
		RightColumn string `json:"rightColumn"`
	}
	ComposeJoin struct {
		Type  string          `json:"type"`
		Left  string          `json:"left"`
		Right string          `json:"right"`
		On    []ComposeJoinOn `json:"on,omitempty"`
	}
	ComposeFilter struct {
		Source  string `json:"source,omitempty"`
		Column  string `json:"column"`
		Op      string `json:"op"`
		Value   any    `json:"value,omitempty"`
		Values  []any  `json:"values,omitempty"`
		ValueTo any    `json:"valueTo,omitempty"`
	}
	ComposeSelectItem struct {
		Source string `json:"source,omitempty"`
		Column string `json:"column"`
		Alias  string `json:"alias,omitempty"`
		Label  string `json:"label,omitempty"`
	}
	ComposeComputedColumn struct {
		Alias string `json:"alias"`
		Expr  string `json:"expr"`
		Label string `json:"label,omitempty"`
	}
	ComposeGroupByItem struct {
		Source string `json:"source,omitempty"`
		Column string `json:"column"`
	}
	ComposeAggregation struct {
		Op        string `json:"op"`
		Source    string `json:"source,omitempty"`
		Column    string `json:"column,omitempty"`
		Alias     string `json:"alias,omitempty"`
		Label     string `json:"label,omitempty"`
		Separator string `json:"separator,omitempty"`
	}
	ComposeHaving struct {
		Column string `json:"column"`
		Op     string `json:"op"`
		Value  any    `json:"value,omitempty"`
		Values []any  `json:"values,omitempty"`
	}
	ComposeOrderBy struct {
		Source string `json:"source,omitempty"`
		Column string `json:"column"`
		Dir    string `json:"dir,omitempty"`
	}
	ComposeRequest struct {
		Sources         []ComposeSourceRef
		Joins           []ComposeJoin
		Where           []ComposeFilter
		Select          []ComposeSelectItem
		ComputedColumns []ComposeComputedColumn
		GroupBy         []ComposeGroupByItem
		Aggregations    []ComposeAggregation
		Having          []ComposeHaving
		OrderBy         []ComposeOrderBy
		Limit, MaxRows  int
		Title           string
		Materialize     *bool
		ColumnLabels    map[string]string
	}
	ComposeResult struct {
		DatasetID    string           `json:"datasetId,omitempty"`
		Table        string           `json:"table"`
		Title        string           `json:"title"`
		Env          string           `json:"env"`
		Sources      []DatasetSource  `json:"sources"`
		Columns      []ColumnSchema   `json:"columns"`
		RowCount     int              `json:"rowCount"`
		Truncated    bool             `json:"truncated"`
		ElapsedMs    int64            `json:"elapsedMs"`
		SampleRows   []map[string]any `json:"sampleRows"`
		Rows         []map[string]any `json:"rows"`
		Materialized bool             `json:"materialized"`
		GeneratedSQL string           `json:"generatedSql"`
		Warnings     []string         `json:"warnings"`
	}
)

var planBinaryOps = map[string]string{
	"eq": "=", "neq": "!=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<=",
	"contains": "CONTAINS", "starts_with": "STARTS WITH", "ends_with": "ENDS WITH",
}

func (s *DatasetStore) Compose(ctx context.Context, workspaceID string, req ComposeRequest) (*ComposeResult, error) {
	return runChecked(func() (*ComposeResult, error) {
		started := s.now()
		failIf(len(req.Sources) < 1 || len(req.Sources) > maxComposeSources, CodeInvalidArguments, "sources must contain between 1 and %d items", maxComposeSources)
		for _, c := range [8]struct {
			name   string
			n, max int
		}{
			{"joins", len(req.Joins), maxComposeJoins}, {"where", len(req.Where), maxComposeWhere},
			{"select", len(req.Select), maxComposeSelect}, {"computedColumns", len(req.ComputedColumns), maxComposeComputed},
			{"groupBy", len(req.GroupBy), maxComposeGroupBy}, {"aggregations", len(req.Aggregations), maxComposeAggregations},
			{"having", len(req.Having), maxComposeHaving}, {"orderBy", len(req.OrderBy), maxComposeOrderBy},
		} {
			failIf(c.n > c.max, CodeInvalidArguments, "%s supports at most %d items", c.name, c.max)
		}
		failIf(req.Limit < 0 || req.Limit > maxComposeLimit, CodeInvalidArguments, "limit must be between 1 and %d", maxComposeLimit)
		normColumnLabels := must(normalizeColumnLabels(req.ColumnLabels))
		materialize, maxRows := req.Materialize == nil || *req.Materialize, req.MaxRows
		if maxRows == 0 {
			maxRows = defaultMaterializeMaxRows
		}
		failIf(maxRows < 1 || maxRows > maxMaterializeMaxRows, CodeInvalidArguments, "maxRows must be between 1 and %d", maxMaterializeMaxRows)
		refs := make([]QueryDatasetRef, len(req.Sources))
		for i, sr := range req.Sources {
			refs[i] = QueryDatasetRef{sr.Alias, sr.DatasetID}
		}
		queryCtx, cancel, db, inputDatasets, usedIDs, err := s.openCoordinatorForSources(ctx, workspaceID, "", refs)
		abortIf(err)
		defer cancel()
		defer db.Close()

		type composeSrc struct {
			alias  string
			meta   *DatasetMetadata
			colMap map[string]ColumnSchema
		}
		sources, byAlias := make([]composeSrc, len(inputDatasets)), make(map[string]composeSrc, len(inputDatasets))
		for i, inp := range inputDatasets {
			rs := composeSrc{inp.Alias, inp.Meta, schemaByUpperName(inp.Meta.Schema)}
			sources[i], byAlias[strings.ToLower(inp.Alias)] = rs, rs
		}
		resolveCol := func(rawSource, rawCol string) (string, ColumnSchema) {
			srcName, colName := strings.TrimSpace(rawSource), strings.TrimSpace(rawCol)
			if srcName == "" && strings.Contains(colName, ".") {
				srcName, colName, _ = strings.Cut(colName, ".")
				srcName, colName = strings.TrimSpace(srcName), strings.TrimSpace(colName)
			}
			failIf(colName == "", CodeInvalidArguments, "Column name must not be empty")
			upCol := strings.ToUpper(colName)
			if srcName != "" {
				rs, ok := byAlias[strings.ToLower(srcName)]
				failIf(!ok, CodeInvalidArguments, "Unknown source alias %q", srcName)
				col, ok := rs.colMap[upCol]
				failIf(!ok, CodeInvalidArguments, "Unknown column %q in source %q (%s)", colName, rs.alias, rs.meta.TableName)
				return rs.alias, col
			}
			var mAlias string
			var mCol ColumnSchema
			var matches []string
			for _, rs := range sources {
				if col, ok := rs.colMap[upCol]; ok {
					mAlias, mCol, matches = rs.alias, col, append(matches, rs.alias)
				}
			}
			failIf(len(matches) == 0, CodeInvalidArguments, "Unknown column %q in any source", colName)
			failIf(len(matches) > 1, CodeInvalidArguments, "Ambiguous column %q in sources %s; specify source alias", colName, strings.Join(matches, ", "))
			return mAlias, mCol
		}

		failIf(len(sources) > 1 && len(req.Joins) == 0, CodeInvalidArguments, "Multiple sources require explicit joins[]")
		joined, joinClauses, planJoins, hasCrossJoin, crossEst := map[string]bool{strings.ToLower(sources[0].alias): true}, []string(nil), []DatasetQueryPlanJoin(nil), false, int64(sources[0].meta.RowCount)
		for i, j := range req.Joins {
			jType, lk, rk := strings.ToLower(strings.TrimSpace(j.Type)), strings.ToLower(strings.TrimSpace(j.Left)), strings.ToLower(strings.TrimSpace(j.Right))
			ls, okL := byAlias[lk]
			rs, okR := byAlias[rk]
			failIf(!okL, CodeInvalidArguments, "joins[%d]: unknown left source %q", i, j.Left)
			failIf(!okR, CodeInvalidArguments, "joins[%d]: unknown right source %q", i, j.Right)
			failIf(!joined[lk], CodeInvalidArguments, "joins[%d]: left source %q must already be joined", i, ls.alias)
			failIf(joined[rk], CodeInvalidArguments, "joins[%d]: right source %q is already joined", i, rs.alias)
			switch jType {
			case "inner", "left":
				failIf(len(j.On) == 0, CodeInvalidArguments, "joins[%d]: %s join requires on[]", i, strings.ToUpper(jType))
				onParts, keys := make([]string, len(j.On)), make([]DatasetQueryPlanJoinKey, len(j.On))
				for oi, p := range j.On {
					lc, ok := ls.colMap[upperTrim(p.LeftColumn)]
					failIf(!ok, CodeInvalidArguments, "joins[%d].on[%d]: unknown leftColumn %q", i, oi, p.LeftColumn)
					rc, ok := rs.colMap[upperTrim(p.RightColumn)]
					failIf(!ok, CodeInvalidArguments, "joins[%d].on[%d]: unknown rightColumn %q", i, oi, p.RightColumn)
					onParts[oi], keys[oi] = quoteSQLIdent(ls.alias)+"."+quoteSQLIdent(lc.Name)+" = "+quoteSQLIdent(rs.alias)+"."+quoteSQLIdent(rc.Name), DatasetQueryPlanJoinKey{lc.Name, rc.Name}
				}
				joinClauses = append(joinClauses, fmt.Sprintf(`%s JOIN %s."data" AS %s ON %s`, strings.ToUpper(jType), quoteSQLIdent(rs.alias), quoteSQLIdent(rs.alias), strings.Join(onParts, " AND ")))
				planJoins = append(planJoins, DatasetQueryPlanJoin{jType, ls.alias, rs.alias, keys})
			case "cross":
				failIf(len(j.On) > 0, CodeInvalidArguments, "joins[%d]: CROSS JOIN must not specify on[]", i)
				hasCrossJoin = true
				prod := safeMulInt64(int64(ls.meta.RowCount), int64(rs.meta.RowCount))
				crossEst = safeMulInt64(crossEst, int64(rs.meta.RowCount))
				failIf(len(req.Where) == 0 && !(req.Limit > 0 && req.Limit <= maxRows) && max(prod, crossEst) > int64(maxRows), CodeCartesianExplosion, "Cartesian explosion prevented: CROSS JOIN %s x %s ~= %d rows > maxRows=%d.", ls.alias, rs.alias, max(prod, crossEst), maxRows)
				joinClauses = append(joinClauses, fmt.Sprintf(`CROSS JOIN %s."data" AS %s`, quoteSQLIdent(rs.alias), quoteSQLIdent(rs.alias)))
				planJoins = append(planJoins, DatasetQueryPlanJoin{Type: "cross", LeftAlias: ls.alias, RightAlias: rs.alias})
			default:
				failIf(true, CodeInvalidArguments, "joins[%d]: unsupported join type %q", i, j.Type)
			}
			joined[rk] = true
		}
		for _, rs := range sources {
			failIf(!joined[strings.ToLower(rs.alias)], CodeInvalidArguments, "Source %q is not connected by any join", rs.alias)
		}

		var selectParts, planGroupBy, planAggs, groupIdents []string
		var selectArgs []any
		outMeta, outLabels, outDescs, seenAliases, seenGroup := map[string]struct{ name, sqType string }{}, map[string]string{}, map[string]string{}, map[string]struct{}{}, map[string]bool{}
		maps.Copy(outLabels, normColumnLabels)
		registerOutput := func(alias, sqType, expLabel, inhLabel, inhDesc string) string {
			final := dedupUpperName(alias, seenAliases)
			up := strings.ToUpper(final)
			outMeta[up] = struct{ name, sqType string }{final, sqType}
			if inhDesc != "" {
				outDescs[up] = inhDesc
			}
			if expLabel != "" {
				outLabels[up] = expLabel
			} else if _, exists := outLabels[up]; !exists && inhLabel != "" {
				outLabels[up] = inhLabel
			}
			return final
		}
		addSelectCol := func(srcAlias string, col ColumnSchema, alias, expLabel string) {
			selectParts = append(selectParts, fmt.Sprintf("%s.%s AS %s", quoteSQLIdent(srcAlias), quoteSQLIdent(col.Name), quoteSQLIdent(registerOutput(alias, col.SQLiteType, expLabel, col.Label, col.Description))))
		}

		type groupItem struct {
			alias string
			col   ColumnSchema
		}
		groupItems := make([]groupItem, 0, len(req.GroupBy))
		for _, g := range req.GroupBy {
			srcAlias, col := resolveCol(g.Source, g.Column)
			if key := strings.ToLower(srcAlias) + "." + strings.ToUpper(col.Name); !seenGroup[key] {
				seenGroup[key], groupItems = true, append(groupItems, groupItem{srcAlias, col})
				groupIdents, planGroupBy = append(groupIdents, quoteSQLIdent(srcAlias)+"."+quoteSQLIdent(col.Name)), append(planGroupBy, srcAlias+"."+col.Name)
			}
		}

		if len(req.Select)+len(req.ComputedColumns)+len(req.GroupBy)+len(req.Aggregations) == 0 {
			colCounts := map[string]int{}
			for _, rs := range sources {
				for _, col := range rs.meta.Schema {
					colCounts[strings.ToUpper(col.Name)]++
				}
			}
			for _, rs := range sources {
				for _, col := range rs.meta.Schema {
					addSelectCol(rs.alias, col, map[bool]string{true: rs.alias + "_" + col.Name, false: col.Name}[colCounts[strings.ToUpper(col.Name)] > 1], "")
				}
			}
		} else {
			if len(req.Select) > 0 {
				for _, sel := range req.Select {
					srcAlias, col := resolveCol(sel.Source, sel.Column)
					selLabel := must(validateSingleLabel(sel.Label, "select"))
					outName := strings.TrimSpace(sel.Alias)
					failIf(outName != "" && !safeAliasRe.MatchString(outName), CodeInvalidArguments, "Invalid select alias %q", sel.Alias)
					addSelectCol(srcAlias, col, cmp.Or(outName, col.Name), selLabel)
				}
			} else {
				for _, g := range groupItems {
					addSelectCol(g.alias, g.col, g.col.Name, "")
				}
			}
			for _, comp := range req.ComputedColumns {
				alias := strings.TrimSpace(comp.Alias)
				failIf(!safeAliasRe.MatchString(alias), CodeInvalidArguments, "Invalid computedColumn alias %q", comp.Alias)
				compLabel := must(validateSingleLabel(comp.Label, "computedColumn"))
				expr, _, err := validateSQL(comp.Expr, true)
				abortIf(err)
				selectParts = append(selectParts, expr+" AS "+quoteSQLIdent(registerOutput(alias, "", compLabel, "", "")))
			}
			for _, agg := range req.Aggregations {
				op, aggLabel := strings.ToLower(strings.TrimSpace(agg.Op)), must(validateSingleLabel(agg.Label, "aggregation"))
				targetSQL, colName, colType, planTarget := "", "", "", ""
				if !(op == "count" && (strings.TrimSpace(agg.Column) == "" || strings.TrimSpace(agg.Column) == "*")) {
					srcAlias, col := resolveCol(agg.Source, agg.Column)
					targetSQL, planTarget, colName, colType = quoteSQLIdent(srcAlias)+"."+quoteSQLIdent(col.Name), srcAlias+"."+col.Name, col.Name, col.SQLiteType
				}
				expr, defAlias, hintType, aggArgs, err := buildAggExpr(op, targetSQL, colName, colType, agg.Separator, true)
				abortIf(err)
				selectArgs = append(selectArgs, aggArgs...)
				planExpr := map[bool]string{true: fmt.Sprintf("GROUP_CONCAT(%s)", planTarget), false: strings.Replace(expr, targetSQL, planTarget, 1)}[op == "group_concat"]
				alias := cmp.Or(strings.TrimSpace(agg.Alias), defAlias)
				failIf(!safeAliasRe.MatchString(alias), CodeInvalidArguments, "Invalid aggregation alias %q", alias)
				out := registerOutput(alias, hintType, aggLabel, "", "")
				planAggs, selectParts = append(planAggs, planExpr+" AS "+out), append(selectParts, expr+" AS "+quoteSQLIdent(out))
			}
		}
		failIf(len(selectParts) == 0, CodeInvalidArguments, "Compose query produced no output columns")

		var whereClauses, planWhere, havingClauses, planHaving, orderParts, planOrderBy []string
		var whereArgs, havingArgs []any
		for _, f := range req.Where {
			srcAlias, col := resolveCol(f.Source, f.Column)
			clause, fArgs, err := buildSQLPredicate(quoteSQLIdent(srcAlias)+"."+quoteSQLIdent(col.Name), f.Op, f.Value, f.Values, f.ValueTo, sqlPredicateMode{allowExtended: true, betweenUseKeyword: true, sqliteType: col.SQLiteType})
			abortIf(err)
			whereClauses, whereArgs, planWhere = append(whereClauses, clause), append(whereArgs, fArgs...), append(planWhere, formatPlanPredicate(srcAlias+"."+col.Name, f.Op, f.Value, f.Values, f.ValueTo))
		}
		if len(req.Having) > 0 {
			failIf(len(groupIdents) == 0 && len(req.Aggregations) == 0, CodeInvalidArguments, "having requires groupBy or aggregations")
			for _, h := range req.Having {
				om, ok := outMeta[upperTrim(h.Column)]
				failIf(!ok, CodeInvalidArguments, "Unknown having column/alias %q", h.Column)
				clause, hArgs, err := buildSQLPredicate(quoteSQLIdent(om.name), h.Op, h.Value, h.Values, nil, sqlPredicateMode{sqliteType: cmp.Or(om.sqType, "AUTO")})
				abortIf(err)
				havingClauses, havingArgs, planHaving = append(havingClauses, clause), append(havingArgs, hArgs...), append(planHaving, formatPlanPredicate(om.name, h.Op, h.Value, h.Values, nil))
			}
		}
		for _, ob := range req.OrderBy {
			dir, err := parseSortDir(ob.Dir, "ASC")
			failIf(err != nil, CodeInvalidArguments, "orderBy.dir must be 'asc' or 'desc'")
			ident, planIdent := "", ""
			if strings.TrimSpace(ob.Source) == "" {
				if om, ok := outMeta[upperTrim(ob.Column)]; ok {
					ident, planIdent = quoteSQLIdent(om.name), om.name
				}
			}
			if ident == "" {
				srcAlias, col := resolveCol(ob.Source, ob.Column)
				ident, planIdent = quoteSQLIdent(srcAlias)+"."+quoteSQLIdent(col.Name), srcAlias+"."+col.Name
			}
			orderParts, planOrderBy = append(orderParts, ident+" "+dir), append(planOrderBy, planIdent+" "+dir)
		}

		var sb strings.Builder
		fmt.Fprintf(&sb, `SELECT %s FROM %s."data" AS %s`, strings.Join(selectParts, ", "), quoteSQLIdent(sources[0].alias), quoteSQLIdent(sources[0].alias))
		for _, jc := range joinClauses {
			sb.WriteString(" " + jc)
		}
		for _, cl := range [4]struct {
			kw, sep string
			parts   []string
		}{{" WHERE ", " AND ", whereClauses}, {" GROUP BY ", ", ", groupIdents}, {" HAVING ", " AND ", havingClauses}, {" ORDER BY ", ", ", orderParts}} {
			if len(cl.parts) > 0 {
				sb.WriteString(cl.kw + strings.Join(cl.parts, cl.sep))
			}
		}
		if req.Limit > 0 {
			fmt.Fprintf(&sb, " LIMIT %d", req.Limit)
		}
		generatedSQL := sb.String()
		must(ValidateReadOnlySQL(generatedSQL))
		allArgs := append(append(append(make([]any, 0, len(selectArgs)+len(whereArgs)+len(havingArgs)), selectArgs...), whereArgs...), havingArgs...)

		if materialize {
			respLimit := defaultMaterializeLimit
			if req.Limit > 0 && req.Limit < respLimit {
				respLimit = req.Limit
			}
			mat := must(s.materializeSelect(queryCtx, db, generatedSQL, allArgs, materializeOptions{
				workspaceID, "COMPOSE_RESULT", req.Title, "compose", inputDatasets, usedIDs,
				&DatasetQueryPlan{"compose", buildQueryPlanNodesFromInputs(inputDatasets), planJoins, planWhere, planGroupBy, planAggs, planHaving, planOrderBy, generatedSQL},
				outLabels, outDescs, len(req.Joins) > 0, hasCrossJoin, maxRows, respLimit, maxSampleRows, started,
			}))
			return &ComposeResult{mat.Meta.DatasetID, mat.Meta.TableName, mat.Meta.Title, mat.Meta.Env, mat.Meta.Sources, mat.Meta.Schema, mat.Meta.RowCount, mat.ResponseTruncated, s.now().Sub(started).Milliseconds(), mat.SampleRows, mat.ResponseRows, true, generatedSQL, mat.Warnings}, nil
		}
		respLimit := defaultQueryLimit
		if req.Limit > 0 {
			respLimit = min(req.Limit, maxQueryLimit)
		}
		cols, rows, truncated, err := execBoundedSelect(queryCtx, db, generatedSQL, allArgs, respLimit)
		if err != nil {
			return nil, s.wrapQueryErr(queryCtx, err)
		}
		trackers := make([]colTypeTracker, len(cols))
		for _, r := range rows {
			for i, name := range cols {
				trackers[i].observe(r[name])
			}
		}
		lineage := flattenDatasetSources(inputDatasets)
		return &ComposeResult{"", "COMPOSE_RESULT", resolveDatasetTitle(req.Title, lineage, "COMPOSE_RESULT"), deriveDatasetEnv(inputDatasets), lineage, buildInferredSchema(cols, nil, nil, trackers, nil, buildSourceColumnHints(inputDatasets), true, outDescs, outLabels), len(rows), truncated, s.now().Sub(started).Milliseconds(), buildSampleRows(cols, rows, maxSampleRows), rows, false, generatedSQL, []string{}}, nil
	})
}

func formatPlanPredicate(target, op string, value any, values []any, valueTo any) string {
	low := strings.ToLower(strings.TrimSpace(op))
	if sym, ok := planBinaryOps[low]; ok {
		return fmt.Sprintf("%s %s %v", target, sym, value)
	}
	switch low {
	case "in", "not_in":
		return fmt.Sprintf("%s %s (%d values)", target, strings.ReplaceAll(strings.ToUpper(low), "_", " "), len(values))
	case "between":
		return fmt.Sprintf("%s BETWEEN %v AND %v", target, value, valueTo)
	case "is_null", "is_empty":
		return target + " IS EMPTY"
	case "not_null", "is_not_empty":
		return target + " IS NOT EMPTY"
	default:
		return fmt.Sprintf("%s %s %v", target, op, value)
	}
}
func safeMulInt64(a, b int64) int64 {
	const maxVal = int64(1<<62 - 1)
	if a <= 0 || b <= 0 {
		return 0
	}
	if a > maxVal/b {
		return maxVal
	}
	return a * b
}
