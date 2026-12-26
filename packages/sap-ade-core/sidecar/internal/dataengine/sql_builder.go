package dataengine

import (
	"cmp"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var (
	safeMetricAliasRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	isoDateRe         = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})$`)
	dotDateRe         = regexp.MustCompile(`^(\d{2})\.(\d{2})\.(\d{4})$`)
	sqlCmpOps         = map[string]string{"eq": "=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
)

type sqlPredicateMode struct {
	allowExtended, allowEmptyAliases, betweenUseKeyword bool
	col                                                 ColumnSchema
	sqliteType                                          string
}

func buildSQLPredicate(ident, rawOp string, val any, vals []any, valTo any, mode sqlPredicateMode) (string, []any, error) {
	op := strings.ToLower(strings.TrimSpace(rawOp))
	coerce := func(v any) any {
		if mode.sqliteType != "" {
			return coerceTypedValue(v, mode.sqliteType)
		}
		if v == nil {
			return nil
		}
		if strings.EqualFold(strings.TrimSpace(mode.col.SAPType), "DATS") {
			s := strings.TrimSpace(asString(v))
			if m := isoDateRe.FindStringSubmatch(s); m != nil {
				return m[1] + m[2] + m[3]
			}
			if m := dotDateRe.FindStringSubmatch(s); m != nil {
				return m[3] + m[2] + m[1]
			}
			return s
		}
		return coerceTypedValue(v, mode.col.SQLiteType)
	}
	if sym, ok := sqlCmpOps[op]; ok {
		return ident + " " + sym + " ?", []any{coerce(val)}, nil
	}
	switch op {
	case "neq":
		return fmt.Sprintf("(%s IS NULL OR %s != ?)", ident, ident), []any{coerce(val)}, nil
	case "in", "not_in":
		if len(vals) == 0 {
			return map[bool]string{true: "1 = 0", false: "1 = 1"}[op == "in"], nil, nil
		}
		ph, args := make([]string, len(vals)), make([]any, len(vals))
		for i, v := range vals {
			ph[i], args[i] = "?", coerce(v)
		}
		return fmt.Sprintf(map[bool]string{true: "%s IN (%s)", false: "(%s IS NULL OR %s NOT IN (%s))"}[op == "in"], map[bool][]any{true: {ident, strings.Join(ph, ", ")}, false: {ident, ident, strings.Join(ph, ", ")}}[op == "in"]...), args, nil
	case "is_null", "is_empty", "not_null", "is_not_empty":
		if (op == "is_empty" || op == "is_not_empty") && !mode.allowEmptyAliases {
			return "", nil, newError(CodeInvalidArguments, "Unsupported filter operator %q", rawOp)
		}
		if op == "is_null" || op == "is_empty" {
			return fmt.Sprintf("(%s IS NULL OR %s = '')", ident, ident), nil, nil
		}
		return fmt.Sprintf("(%s IS NOT NULL AND %s != '')", ident, ident), nil, nil
	case "contains", "starts_with", "ends_with":
		if !mode.allowExtended {
			return "", nil, newError(CodeInvalidArguments, "Unsupported having operator %q", rawOp)
		}
		pat := map[bool]string{true: "%"}[op != "starts_with"] + escapeLikePattern(asString(val)) + map[bool]string{true: "%"}[op != "ends_with"]
		return fmt.Sprintf(`LOWER(CAST(%s AS TEXT)) LIKE LOWER(?) ESCAPE '\'`, ident), []any{pat}, nil
	case "between":
		if !mode.allowExtended {
			return "", nil, newError(CodeInvalidArguments, "Unsupported having operator %q", rawOp)
		}
		lo, hi := val, valTo
		if !mode.betweenUseKeyword && lo == nil && hi == nil && len(vals) >= 2 {
			lo, hi = vals[0], vals[1]
		}
		if lo == nil || hi == nil {
			return "", nil, newError(CodeInvalidArguments, "Filter operator 'between' requires both value and valueTo")
		}
		if mode.betweenUseKeyword {
			return fmt.Sprintf("%s BETWEEN ? AND ?", ident), []any{coerce(lo), coerce(hi)}, nil
		}
		return fmt.Sprintf("(%s >= ? AND %s <= ?)", ident, ident), []any{coerce(lo), coerce(hi)}, nil
	default:
		return "", nil, newError(CodeInvalidArguments, "Unsupported filter operator %q", rawOp)
	}
}

func coerceTypedValue(v any, sqliteType string) any {
	if v == nil {
		return nil
	}
	if sqliteType != "INTEGER" && sqliteType != "REAL" && sqliteType != "AUTO" {
		return asString(v)
	}
	toNum := func(f float64) any {
		if sqliteType == "INTEGER" {
			return int64(f)
		}
		return f
	}
	switch x := v.(type) {
	case int:
		return toNum(float64(x))
	case int64:
		if sqliteType == "REAL" {
			return float64(x)
		}
		return x
	case float64:
		return toNum(x)
	case json.Number:
		if sqliteType != "REAL" {
			if n, err := x.Int64(); err == nil {
				return n
			}
		}
		if f, err := x.Float64(); err == nil {
			return toNum(f)
		}
	case string:
		t := strings.TrimSpace(x)
		if sqliteType != "REAL" {
			if n, err := strconv.ParseInt(t, 10, 64); err == nil {
				return n
			}
		}
		if sqliteType != "INTEGER" {
			if f, err := strconv.ParseFloat(t, 64); err == nil {
				return f
			}
		}
		return x
	}
	return asString(v)
}

func escapeLikePattern(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
func parseSortDir(raw, defaultDir string) (string, error) {
	switch s := strings.TrimSpace(raw); {
	case s == "":
		return defaultDir, nil
	case strings.EqualFold(s, "asc"):
		return "ASC", nil
	case strings.EqualFold(s, "desc"):
		return "DESC", nil
	default:
		return "", newError(CodeInvalidArguments, "sortDir must be 'asc' or 'desc'")
	}
}
func schemaByUpperName(schema []ColumnSchema) map[string]ColumnSchema {
	m := make(map[string]ColumnSchema, len(schema))
	for _, c := range schema {
		m[strings.ToUpper(c.Name)] = c
	}
	return m
}
func buildSafeMetricAlias(op, colName string) string {
	clean := cmp.Or(strings.Trim(nonIdentRunRe.ReplaceAllString(strings.ToLower(colName), "_"), "_"), "col")
	alias := op + "_" + clean
	return alias[:min(len(alias), 60)]
}
func dedupUpperName(name string, seen map[string]struct{}) string {
	base := name
	if len(base) > 60 && !strings.HasPrefix(base, "/") {
		base = base[:60]
	}
	for out, suffix := name, 2; ; suffix++ {
		if _, dup := seen[strings.ToUpper(out)]; !dup {
			seen[strings.ToUpper(out)] = struct{}{}
			return out
		}
		out = fmt.Sprintf("%s_%d", base, suffix)
	}
}
func buildAggExpr(op, targetSQL, colName, colSQLiteType, sep string, allowGroupConcat bool) (string, string, string, []any, error) {
	switch op {
	case "count":
		if targetSQL == "" {
			return "COUNT(*)", "count", "INTEGER", nil, nil
		}
		return "COUNT(" + targetSQL + ")", buildSafeMetricAlias("count", colName), "INTEGER", nil, nil
	case "count_distinct":
		return "COUNT(DISTINCT " + targetSQL + ")", buildSafeMetricAlias("count_distinct", colName), "INTEGER", nil, nil
	case "sum", "avg", "min", "max":
		return strings.ToUpper(op) + "(" + targetSQL + ")", buildSafeMetricAlias(op, colName), map[bool]string{true: "REAL", false: colSQLiteType}[op == "avg"], nil, nil
	case "group_concat":
		if !allowGroupConcat {
			return "", "", "", nil, newError(CodeInvalidArguments, "Unsupported aggregate metric op %q", op)
		}
		return fmt.Sprintf("GROUP_CONCAT(%s, ?)", targetSQL), "group_concat_" + strings.ToLower(colName), "TEXT", []any{cmp.Or(sep, ",")}, nil
	default:
		return "", "", "", nil, newError(CodeInvalidArguments, "Unsupported aggregation op %q", op)
	}
}
func truncateSampleVal(v any) any {
	if str, ok := v.(string); ok && len(str) > maxSampleStringChars {
		return truncateUTF8(str, maxSampleStringChars) + "..."
	}
	return v
}
func buildSampleRows(cols []string, rows []map[string]any, limit int) []map[string]any {
	out := make([]map[string]any, min(len(rows), limit))
	for i := range out {
		rec := make(map[string]any, len(cols))
		for _, c := range cols {
			rec[c] = truncateSampleVal(rows[i][c])
		}
		out[i] = rec
	}
	return out
}
