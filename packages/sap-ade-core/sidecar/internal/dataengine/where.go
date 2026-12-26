package dataengine

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
)

const (
	MaxRFCOptionsLineChars = 72
	MaxRFCWhereChars       = 2048
)

type (
	PredicateKind  int
	whereTokenKind int
	WhereAnalysis  struct {
		Raw               string
		Empty             bool
		FieldKinds        map[string]PredicateKind
		HasORAcrossFields bool
		AntiPatterns      []string
	}
	whereToken struct {
		kind        whereTokenKind
		text, upper string
		start, end  int
	}
	InlineINMatch struct {
		Field, Remaining string
		Values           []string
	}
)

const (
	PredNone PredicateKind = iota
	PredNonIndexable
	PredRange
	PredEquality
)
const (
	tokWord whereTokenKind = iota
	tokString
	tokNumber
	tokOp
	tokLParen
	tokRParen
	tokComma
)

var (
	whereKeywords = map[string]bool{"AND": true, "OR": true, "NOT": true, "IN": true, "BETWEEN": true, "LIKE": true, "IS": true, "NULL": true, "EQ": true, "NE": true, "LT": true, "LE": true, "GT": true, "GE": true}
	whereCmpWords = map[string]bool{"EQ": true, "NE": true, "LT": true, "LE": true, "GT": true, "GE": true, "IN": true, "BETWEEN": true, "LIKE": true, "IS": true}
)

func isDigit(c byte) bool { return c >= '0' && c <= '9' }
func isIdentStart(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_' || c == '/'
}
func quoteSAPLiteral(val string) string { return "'" + strings.ReplaceAll(val, "'", "''") + "'" }
func unquoteSAPLiteral(tok string) string {
	if len(tok) >= 2 && tok[0] == '\'' && tok[len(tok)-1] == '\'' {
		return strings.ReplaceAll(tok[1:len(tok)-1], "''", "'")
	}
	return tok
}

func tokenizeWhere(src string) (tokens []whereToken) {
	for n, i := len(src), 0; i < n; {
		c := src[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			i++
			continue
		}
		start, kind := i, tokWord
		switch {
		case c == '\'':
			kind = tokString
			for i++; i < n; {
				ch := src[i]
				i++
				if ch == '\'' {
					if i >= n || src[i] != '\'' {
						break
					}
					i++
				}
			}
		case c == '(', c == ')', c == ',':
			kind, i = map[byte]whereTokenKind{'(': tokLParen, ')': tokRParen, ',': tokComma}[c], i+1
		case c == '<', c == '>', c == '=', c == '!':
			kind = tokOp
			i += map[bool]int{true: 2, false: 1}[i+1 < n && (src[i:i+2] == "<=" || src[i:i+2] == ">=" || src[i:i+2] == "<>" || src[i:i+2] == "!=")]
		case isDigit(c) || (c == '-' && i+1 < n && isDigit(src[i+1])):
			kind = tokNumber
			for i++; i < n && (isDigit(src[i]) || src[i] == '.'); i++ {
			}
		case isIdentStart(c):
			for i++; i < n && (isIdentStart(src[i]) || isDigit(src[i]) || src[i] == '$' || src[i] == '~'); i++ {
			}
		default:
			i++
			continue
		}
		s := src[start:i]
		tokens = append(tokens, whereToken{kind, s, map[bool]string{true: strings.ToUpper(s), false: s}[kind == tokWord], start, i})
	}
	return
}

func combineORBranches(branches [][]whereToken, out map[string]PredicateKind, addAnti func(string)) bool {
	commonField, sameSingle, combinedKind := "", true, PredEquality
	for _, br := range branches {
		fm := make(map[string]PredicateKind)
		extractWherePredicates(br, fm, addAnti)
		if len(fm) != 1 {
			sameSingle = false
			continue
		}
		for f, k := range fm {
			if commonField == "" {
				commonField = f
			} else if commonField != f {
				sameSingle = false
			}
			combinedKind = min(combinedKind, k)
		}
	}
	if sameSingle && commonField != "" && combinedKind >= PredRange {
		upgradePredicate(out, commonField, combinedKind)
		return false
	}
	addAnti("OR across different fields prevents single-index seek")
	return true
}

func AnalyzeWhere(where string) *WhereAnalysis {
	trimmed := strings.TrimSpace(where)
	res, tokens := &WhereAnalysis{Raw: trimmed, Empty: trimmed == "", FieldKinds: map[string]PredicateKind{}}, tokenizeWhere(trimmed)
	if len(tokens) == 0 {
		res.Empty = true
		return res
	}
	seen := map[string]bool{}
	addAnti := func(msg string) {
		if !seen[msg] {
			seen[msg], res.AntiPatterns = true, append(res.AntiPatterns, msg)
		}
	}
	if orBranches := splitTopLevel(tokens, "OR"); len(orBranches) > 1 {
		res.HasORAcrossFields = combineORBranches(orBranches, res.FieldKinds, addAnti)
		return res
	}
	extractWherePredicates(tokens, res.FieldKinds, addAnti)
	return res
}

func splitTopLevel(tokens []whereToken, sepUpper string) (parts [][]whereToken) {
	depth, start := 0, 0
	for i, t := range tokens {
		switch {
		case t.kind == tokLParen:
			depth++
		case t.kind == tokRParen && depth > 0:
			depth--
		case depth == 0 && t.kind == tokWord && t.upper == sepUpper:
			parts, start = append(parts, tokens[start:i]), i+1
		}
	}
	return append(parts, tokens[start:])
}

func stripOuterParens(tokens []whereToken) []whereToken {
	for len(tokens) >= 2 && tokens[0].kind == tokLParen && tokens[len(tokens)-1].kind == tokRParen {
		depth, wraps := 0, true
		for _, tok := range tokens[:len(tokens)-1] {
			if tok.kind == tokLParen {
				depth++
			} else if tok.kind == tokRParen {
				if depth--; depth == 0 {
					wraps = false
					break
				}
			}
		}
		if !wraps {
			break
		}
		tokens = tokens[1 : len(tokens)-1]
	}
	return tokens
}

func mergeBetweenTerms(terms [][]whereToken) (out [][]whereToken) {
	for i := 0; i < len(terms); i++ {
		if i+1 < len(terms) && slices.ContainsFunc(terms[i], func(tok whereToken) bool { return tok.kind == tokWord && tok.upper == "BETWEEN" }) {
			out = append(out, slices.Concat(terms[i], []whereToken{{kind: tokWord, text: "AND", upper: "AND"}}, terms[i+1]))
			i++
		} else {
			out = append(out, terms[i])
		}
	}
	return
}

func extractWherePredicates(tokens []whereToken, out map[string]PredicateKind, addAnti func(string)) {
	if tokens = stripOuterParens(tokens); len(tokens) == 0 {
		return
	}
	if orParts := splitTopLevel(tokens, "OR"); len(orParts) > 1 {
		combineORBranches(orParts, out, addAnti)
		return
	}
	if andTerms := splitTopLevel(tokens, "AND"); len(andTerms) > 1 {
		for _, term := range mergeBetweenTerms(andTerms) {
			extractWherePredicates(term, out, addAnti)
		}
		return
	}
	if tokens[0].kind == tokWord && tokens[0].upper == "NOT" {
		addAnti("Negated predicate (NOT) cannot use an index seek")
		sub := map[string]PredicateKind{}
		extractWherePredicates(tokens[1:], sub, addAnti)
		for f := range sub {
			upgradePredicate(out, f, PredNonIndexable)
		}
		return
	}
	if tokens[0].kind != tokWord || whereKeywords[tokens[0].upper] || len(tokens) < 2 {
		return
	}
	field, idx, negated := normalizeFieldName(tokens[0].upper), 1, false
	if tokens[idx].kind == tokWord && tokens[idx].upper == "NOT" {
		negated, idx = true, idx+1
	}
	if idx >= len(tokens) || (tokens[idx].kind != tokOp && !(tokens[idx].kind == tokWord && whereCmpWords[tokens[idx].upper])) {
		return
	}
	op, rhs := tokens[idx].upper, tokens[idx+1:]
	if negated {
		addAnti(fmt.Sprintf("Negated condition on %s (NOT %s) prevents index seek", field, op))
		upgradePredicate(out, field, PredNonIndexable)
		return
	}
	switch op {
	case "=", "EQ", "IN":
		upgradePredicate(out, field, PredEquality)
	case "<", "LT", "<=", "LE", ">", "GT", ">=", "GE", "BETWEEN":
		upgradePredicate(out, field, PredRange)
	case "<>", "!=", "NE":
		addAnti(fmt.Sprintf("Inequality predicate (%s %s) prevents index seek", field, op))
		upgradePredicate(out, field, PredNonIndexable)
	case "LIKE":
		if len(rhs) > 0 && rhs[0].kind == tokString {
			if pat := unquoteSAPLiteral(rhs[0].text); strings.HasPrefix(pat, "%") || strings.HasPrefix(pat, "_") {
				addAnti(fmt.Sprintf("Leading wildcard in %s LIKE %s prevents index seek", field, rhs[0].text))
				upgradePredicate(out, field, PredNonIndexable)
			} else {
				upgradePredicate(out, field, PredRange)
			}
		} else {
			upgradePredicate(out, field, PredNonIndexable)
		}
	case "IS":
		if len(rhs) > 0 && rhs[0].kind == tokWord && rhs[0].upper == "NOT" {
			addAnti(fmt.Sprintf("IS NOT NULL on %s prevents index seek", field))
			upgradePredicate(out, field, PredNonIndexable)
		} else {
			upgradePredicate(out, field, PredRange)
		}
	}
}

func upgradePredicate(m map[string]PredicateKind, field string, kind PredicateKind) {
	if kind > m[field] {
		m[field] = kind
	}
}
func normalizeFieldName(name string) string {
	if idx := strings.LastIndex(name, "~"); idx >= 0 && idx+1 < len(name) {
		return name[idx+1:]
	}
	return name
}

func ParseInlineIN(where string) *InlineINMatch {
	trimmed := strings.TrimSpace(where)
	tokens := tokenizeWhere(trimmed)
	if len(tokens) == 0 || len(splitTopLevel(tokens, "OR")) > 1 {
		return nil
	}
	andTerms := mergeBetweenTerms(splitTopLevel(tokens, "AND"))
	for idx, term := range andTerms {
		s := stripOuterParens(term)
		if len(s) < 5 || s[0].kind != tokWord || whereKeywords[s[0].upper] || s[1].kind != tokWord || s[1].upper != "IN" || s[2].kind != tokLParen || s[len(s)-1].kind != tokRParen {
			continue
		}
		values, valid, expectVal := make([]string, 0, len(s)/2), true, true
		for _, tok := range s[3 : len(s)-1] {
			if expectVal && (tok.kind == tokString || tok.kind == tokNumber) {
				values = append(values, map[bool]string{true: unquoteSAPLiteral(tok.text), false: tok.text}[tok.kind == tokString])
			} else if expectVal || tok.kind != tokComma {
				valid = false
				break
			}
			expectVal = !expectVal
		}
		if !valid || expectVal || len(values) == 0 {
			continue
		}
		var rem []string
		for j, other := range andTerms {
			if j != idx && len(other) > 0 {
				if seg := strings.TrimSpace(trimmed[other[0].start:other[len(other)-1].end]); seg != "" {
					rem = append(rem, seg)
				}
			}
		}
		return &InlineINMatch{normalizeFieldName(s[0].upper), strings.Join(rem, " AND "), values}
	}
	return nil
}

func FormatOptionsLines(where string) ([]string, error) {
	_, lines, err := abap.PrepareRFCWhere(where)
	if err == nil {
		return lines, nil
	}
	var we *abap.RFCWhereError
	if errors.As(err, &we) && (we.Code == abap.ErrCodeWhereTokenTooLong || we.Code == abap.ErrCodeWhereTooLong) {
		return nil, newError(CodeWhereTooLong, "%s", we.Message)
	}
	return nil, newError(CodeInvalidArguments, "%s", err.Error())
}
func ValidateWhereOptions(where string) error { _, err := FormatOptionsLines(where); return err }

func normalizeWhereWhitespace(src string) string {
	var sb strings.Builder
	sb.Grow(len(src))
	inQuote, prevSpace := false, false
	for i := 0; i < len(src); i++ {
		c := src[i]
		if c == '\'' {
			inQuote = !inQuote
		} else if !inQuote && (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
			if !prevSpace {
				sb.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		sb.WriteByte(c)
		prevSpace = false
	}
	return strings.TrimSpace(sb.String())
}

func BuildINWhereChunks(baseWhere, field string, values []string, maxWhereChars int) ([]string, error) {
	return runChecked(func() ([]string, error) {
		field = upperTrim(field)
		failIf(field == "", CodeInvalidArguments, "inFilter.field must not be empty")
		failIf(len(values) == 0, CodeInvalidArguments, "inFilter.values must contain at least one value")
		if maxWhereChars <= 0 || maxWhereChars > MaxRFCWhereChars {
			maxWhereChars = MaxRFCWhereChars
		}
		if baseWhere = normalizeWhereWhitespace(strings.TrimSpace(baseWhere)); baseWhere != "" {
			abortIf(ValidateWhereOptions(baseWhere))
		}
		seen, quoted := make(map[string]bool, len(values)), make([]string, 0, len(values))
		for _, v := range values {
			if seen[v] {
				continue
			}
			seen[v] = true
			q := quoteSAPLiteral(v)
			failIf(len(q)+1 > MaxRFCOptionsLineChars, CodeWhereTooLong, "IN filter value for %s exceeds the 72-character RFC_READ_TABLE token limit", field)
			quoted = append(quoted, q)
		}
		formatBatch := func(batch []string) string {
			inExpr := map[bool]string{true: field + " IN ( " + strings.Join(batch, ", ") + " )", false: field + " = " + batch[0]}[len(batch) > 1]
			return map[bool]string{true: inExpr, false: "( " + baseWhere + " ) AND " + inExpr}[baseWhere == ""]
		}
		var chunks, cur []string
		for _, q := range quoted {
			if cand := append(cur, q); len(formatBatch(cand)) <= maxWhereChars {
				cur = cand
				continue
			}
			if len(cur) > 0 {
				chunks = append(chunks, formatBatch(cur))
			}
			cur = []string{q}
			failIf(len(formatBatch(cur)) > maxWhereChars, CodeWhereTooLong, "Combined base WHERE and single IN value exceeds %d characters", maxWhereChars)
		}
		if len(cur) > 0 {
			chunks = append(chunks, formatBatch(cur))
		}
		for _, ch := range chunks {
			abortIf(ValidateWhereOptions(ch))
		}
		return chunks, nil
	})
}

func BuildKeysetCondition(pkFields []FieldDef, lastRow map[string]string) (string, error) {
	if len(pkFields) == 0 {
		return "", newError(CodeInvalidArguments, "primary key fields are required for keyset pagination")
	}
	vals := make([]string, len(pkFields))
	for i, f := range pkFields {
		if vals[i] = quoteSAPLiteral(strings.TrimRight(lastRow[f.FieldName], " ")); len(vals[i]) > MaxRFCOptionsLineChars {
			return "", newError(CodeWhereTooLong, "primary key value for %s exceeds 72-character RFC_READ_TABLE token limit", f.FieldName)
		}
	}
	if len(pkFields) == 1 {
		return pkFields[0].FieldName + " > " + vals[0], nil
	}
	branches := make([]string, len(pkFields))
	branches[0] = pkFields[0].FieldName + " > " + vals[0]
	for i := 1; i < len(pkFields); i++ {
		parts := make([]string, i+1)
		for j := range i {
			parts[j] = pkFields[j].FieldName + " = " + vals[j]
		}
		parts[i] = pkFields[i].FieldName + " > " + vals[i]
		branches[i] = "( " + strings.Join(parts, " AND ") + " )"
	}
	return "( " + strings.Join(branches, " OR ") + " )", nil
}

func CombineWhereWithKeyset(baseWhere, keysetCond string) (string, error) {
	base, ks := normalizeWhereWhitespace(strings.TrimSpace(baseWhere)), normalizeWhereWhitespace(strings.TrimSpace(keysetCond))
	if ks == "" {
		return base, ValidateWhereOptions(base)
	}
	if base != "" {
		ks = "( " + base + " ) AND " + ks
	}
	return ks, ValidateWhereOptions(ks)
}
