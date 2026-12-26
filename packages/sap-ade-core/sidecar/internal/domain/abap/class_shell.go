package abap

import (
	"errors"
	"fmt"
	"strings"
)

type ClassShellOptions struct{ StripInterfaces []string }

func BuildEmptyObjectShell(objectType, objectName string) (string, bool) {
	name := strings.ToLower(strings.TrimSpace(objectName))
	if name == "" {
		return "", false
	}
	switch strings.ToUpper(strings.TrimSpace(objectType)) {
	case "INTERFACE", "INTF":
		return fmt.Sprintf("INTERFACE %s PUBLIC.\nENDINTERFACE.\n", name), true
	case "CLASS", "CLAS":
		return fmt.Sprintf("CLASS %s DEFINITION PUBLIC.\nENDCLASS.\nCLASS %s IMPLEMENTATION.\nENDCLASS.\n", name, name), true
	}
	return "", false
}

func BuildClassShell(source string, opts ...ClassShellOptions) (string, error) {
	norm := strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n")
	if strings.TrimSpace(norm) == "" {
		return "", errors.New("class source is empty")
	}
	stripSet := map[string]bool{}
	for _, opt := range opts {
		for _, intf := range opt.StripInterfaces {
			if u := strings.ToUpper(strings.TrimSpace(intf)); u != "" {
				stripSet[u] = true
			}
		}
	}
	stmts, err := splitABAP(norm, '.', false, true)
	if err != nil {
		return "", err
	}
	state, inMethod, defName, defNameRaw := 0, false, "", ""
	var defParts, keptMethods []string
	strippedAliases, seenMethods := map[string]bool{}, map[string]bool{}
	dropAlias := func(toks []Token) bool {
		for i := 1; len(toks) >= 4 && toks[0].Kind == "WORD" && i+1 < len(toks); i++ {
			if wordAt(toks, i) == "FOR" {
				if qual, _, _ := readQualifiedToken(toks, i+1); qual != "" {
					if lhs, _, ok := strings.Cut(qual, "~"); ok && stripSet[lhs] {
						strippedAliases[toks[0].Upper] = true
						return true
					}
				}
			}
		}
		return false
	}
	for _, raw := range stmts {
		tokens := lexStatementTokens(raw)
		if len(tokens) == 0 {
			if state == 1 {
				defParts = append(defParts, raw)
			}
			continue
		}
		kind, clsName := classStatementKind(tokens)
		head := wordAt(tokens, 0)
		switch state {
		case 0:
			if kind != "CLASS_DEF" {
				return "", errors.New("expected global CLASS ... DEFINITION header")
			}
			for _, tok := range topOf(tokens) {
				if tok.Kind == "WORD" && tok.Upper != "CLASS" {
					defNameRaw = tok.Raw
					break
				}
			}
			defName, defParts, state = clsName, append(defParts, raw), 1
		case 1:
			switch {
			case kind == "CLASS_DEF" || kind == "CLASS_IMPL" || head == "METHOD" || head == "ENDMETHOD":
				return "", fmt.Errorf("unexpected %s inside CLASS %s DEFINITION", head, defName)
			case head == "ENDCLASS":
				defParts, state = append(defParts, raw), 2
			case len(stripSet) > 0 && (head == "INTERFACES" || head == "ALIASES"):
				dropFn := func(toks []Token) bool { return len(toks) > 0 && toks[0].Kind == "WORD" && stripSet[toks[0].Upper] }
				if head == "ALIASES" {
					dropFn = dropAlias
				}
				if filtered, ok := filterChainedStatement(raw, tokens, dropFn); ok {
					defParts = append(defParts, filtered)
				}
			default:
				defParts = append(defParts, raw)
			}
		case 2:
			if kind != "CLASS_IMPL" || clsName != defName {
				return "", fmt.Errorf("expected CLASS %s IMPLEMENTATION after DEFINITION", defName)
			}
			state = 3
		case 3:
			switch {
			case !inMethod && head == "ENDCLASS":
				state = 4
			case !inMethod && head != "METHOD":
				return "", fmt.Errorf("unexpected %s outside METHOD block in CLASS %s IMPLEMENTATION", head, defName)
			case !inMethod:
				mUpper, mRaw, _ := readQualifiedToken(tokens, 1)
				if mUpper == "" || seenMethods[mUpper] {
					return "", fmt.Errorf("invalid or duplicate METHOD %s in CLASS %s", mUpper, defName)
				}
				seenMethods[mUpper], inMethod = true, true
				if intf, _, hasTilde := strings.Cut(mUpper, "~"); !strippedAliases[mUpper] && !(hasTilde && stripSet[intf]) {
					keptMethods = append(keptMethods, mRaw)
				}
			case head == "ENDMETHOD":
				inMethod = false
			case head == "METHOD" || head == "ENDCLASS" || kind == "CLASS_DEF" || kind == "CLASS_IMPL":
				return "", fmt.Errorf("unclosed METHOD block before %s in CLASS %s", head, defName)
			}
		default:
			return "", fmt.Errorf("unexpected trailing %s after CLASS %s IMPLEMENTATION", head, defName)
		}
	}
	if state != 4 || inMethod {
		return "", errors.New("incomplete ABAP class source: missing DEFINITION/IMPLEMENTATION ENDCLASS or ENDMETHOD")
	}
	var out strings.Builder
	defText := strings.TrimSpace(strings.Join(defParts, ""))
	out.Grow(len(defText) + len(keptMethods)*32 + 64)
	out.WriteString(defText + "\n\nCLASS " + defNameRaw + " IMPLEMENTATION.\n")
	for _, m := range keptMethods {
		out.WriteString("  METHOD " + m + ".\n  ENDMETHOD.\n")
	}
	out.WriteString("ENDCLASS.\n")
	return out.String(), nil
}

func SourceReferencesInterfaceStaticMember(source string, interfaces []string) bool {
	want := map[string]bool{}
	for _, name := range interfaces {
		if u := strings.ToUpper(strings.TrimSpace(name)); u != "" {
			want[u] = true
		}
	}
	if len(want) == 0 || strings.TrimSpace(source) == "" {
		return false
	}
	tokens := lexStatementTokens(source)
	for i := 0; i+1 < len(tokens); i++ {
		if tokens[i].Kind == "WORD" && want[tokens[i].Upper] && tokens[i+1].Kind == "SELECTOR" && tokens[i+1].Raw == "=>" {
			return true
		}
	}
	return false
}

func lexStatementTokens(raw string) []Token {
	state, tokens := &lexState{}, []Token(nil)
	for _, line := range strings.Split(raw, "\n") {
		if blob := lexLine(line, state, nil); blob.kind == "code" {
			for _, tok := range blob.tokens {
				if tok.Kind != "INLINE_COMMENT" {
					tokens = append(tokens, tok)
				}
			}
		}
	}
	return tokens
}

func skipQuotedLiteral(src string, start int) (int, bool) {
	for i, q := start+1, src[start]; i < len(src); i++ {
		if src[i] == q {
			if i+1 < len(src) && src[i+1] == q {
				i++
			} else {
				return i, true
			}
		}
	}
	return len(src), false
}

func skipABAPTemplate(src string, start int) (int, bool) {
	for i, depth := start+1, 0; i < len(src); i++ {
		switch ch := src[i]; {
		case depth == 0 && ch == '\\':
			i++
		case depth == 0 && ch == '|':
			return i, true
		case depth == 0 && ch == '{':
			depth = 1
		case depth > 0 && (ch == '\'' || ch == '`'):
			i, _ = skipQuotedLiteral(src, i)
		case depth > 0 && ch == '|':
			endIdx, ok := skipABAPTemplate(src, i)
			if !ok {
				return len(src), false
			}
			i = endIdx
		case depth > 0 && ch == '{':
			depth++
		case depth > 0 && ch == '}':
			depth--
		}
	}
	return len(src), false
}

func skipABAPComment(src string, i int) int {
	if nl := strings.IndexByte(src[i:], '\n'); nl >= 0 {
		return i + nl
	}
	return len(src)
}

func splitABAP(src string, sep byte, trackParen, strict bool) ([]string, error) {
	var parts []string
	start, parenDepth, lineStart := 0, 0, !trackParen
	for i := 0; i < len(src); i++ {
		switch ch := src[i]; {
		case ch == '\n':
			lineStart = true
		case (lineStart && ch == '*') || ch == '"':
			i, lineStart = skipABAPComment(src, i), true
		case ch == '\'' || ch == '`':
			lineStart = false
			endIdx, ok := skipQuotedLiteral(src, i)
			if strict && !ok {
				return nil, errors.New("unterminated ABAP string literal")
			}
			i = endIdx
		case ch == '|':
			lineStart = false
			endIdx, ok := skipABAPTemplate(src, i)
			if strict && !ok {
				return nil, errors.New("unterminated ABAP string template")
			}
			i = endIdx
		default:
			lineStart = false
			if ch == '(' && trackParen {
				parenDepth++
			} else if ch == ')' && trackParen && parenDepth > 0 {
				parenDepth--
			} else if ch == sep && parenDepth == 0 {
				parts, start = append(parts, src[start:cond(strict, i+1, i)]), i+1
			}
		}
	}
	if !strict {
		return append(parts, src[start:]), nil
	}
	if start < len(src) && len(lexStatementTokens(src[start:])) > 0 {
		return nil, errors.New("incomplete ABAP statement missing terminating period")
	}
	return parts, nil
}

func filterChainedStatement(raw string, tokens []Token, drop func([]Token) bool) (string, bool) {
	if len(tokens) < 2 {
		return raw, true
	}
	if tokens[1].Kind != "COLON" {
		return cond(drop(tokens[1:]), "", raw), !drop(tokens[1:])
	}
	colonIdx, lineStart := -1, true
	for i := 0; i < len(raw); i++ {
		if raw[i] == '\n' {
			lineStart = true
		} else if (lineStart && raw[i] == '*') || raw[i] == '"' {
			i, lineStart = skipABAPComment(raw, i), true
		} else if lineStart = false; raw[i] == ':' {
			colonIdx = i
			break
		}
	}
	if colonIdx < 0 {
		return raw, true
	}
	items, _ := splitABAP(strings.TrimSuffix(strings.TrimSpace(raw[colonIdx+1:]), "."), ',', true, false)
	var kept []string
	for _, item := range items {
		if !drop(lexStatementTokens(item)) {
			kept = append(kept, strings.TrimSpace(item))
		}
	}
	if len(kept) == 0 {
		return "", false
	}
	return raw[:colonIdx+1] + " " + strings.Join(kept, ", ") + ".", true
}
