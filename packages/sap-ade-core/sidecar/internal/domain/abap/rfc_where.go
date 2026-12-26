package abap

import (
	"fmt"
	"strings"
	"unicode"
)

const (
	MaxRFCOptionsLineBytes    = 72
	MaxRFCWhereBytes          = 2048
	ErrCodeWhereUnclosedQuote = "WHERE_UNCLOSED_QUOTE"
	ErrCodeWhereTokenTooLong  = "WHERE_TOKEN_TOO_LONG"
	ErrCodeWhereTooLong       = "WHERE_TOO_LONG"
	ErrCodeInvalidWhere       = "INVALID_WHERE"
)

type RFCWhereError struct {
	Code, Message          string
	TokenBytes, LimitBytes int
}

func (e *RFCWhereError) Error() string { return e.Message }

func PrepareRFCWhere(raw string) (string, []string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil, nil
	}
	if strings.ContainsFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) && r != '\t' && r != '\n' && r != '\r' }) {
		return "", nil, &RFCWhereError{Code: ErrCodeInvalidWhere, Message: "WHERE clause contains disallowed control characters."}
	}
	var words []string
	for i, n := 0, len(trimmed); i < n; {
		c := trimmed[i]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
			i++
			continue
		}
		tok, isComma := "", false
		switch {
		case c == '\'':
			endIdx, ok := skipQuotedLiteral(trimmed, i)
			if !ok {
				return "", nil, &RFCWhereError{Code: ErrCodeWhereUnclosedQuote, Message: "WHERE clause contains an unclosed single-quoted string literal."}
			}
			tok, i = trimmed[i:endIdx+1], endIdx+1
		case i+1 < n && (trimmed[i:i+2] == "<>" || trimmed[i:i+2] == "!=" || trimmed[i:i+2] == "<=" || trimmed[i:i+2] == ">="):
			tok, i = trimmed[i:i+2], i+2
		case strings.IndexByte("=<>(),", c) >= 0:
			tok, isComma, i = trimmed[i:i+1], c == ',', i+1
		default:
			start := i
			for ; i < n && strings.IndexByte(" \t\n\r'=<>(),", trimmed[i]) < 0 && !(trimmed[i] == '!' && i+1 < n && trimmed[i+1] == '='); i++ {
			}
			tok = trimmed[start:i]
		}
		if isComma && len(words) > 0 && len(words[len(words)-1])+1 <= MaxRFCOptionsLineBytes {
			words[len(words)-1] += ","
		} else {
			words = append(words, tok)
		}
	}
	for _, w := range words {
		if len(w) > MaxRFCOptionsLineBytes {
			return "", nil, &RFCWhereError{ErrCodeWhereTokenTooLong, fmt.Sprintf("WHERE clause contains an indivisible token or string literal of %d UTF-8 bytes, exceeding the %d-byte RFC_READ_TABLE OPTIONS line limit. Shorten the literal, use a shorter LIKE '...%%' prefix, or fetch with sap_dataset_fetch and filter locally in SQLite.", len(w), MaxRFCOptionsLineBytes), len(w), MaxRFCOptionsLineBytes}
		}
	}
	prepared := strings.Join(words, " ")
	if len(prepared) > MaxRFCWhereBytes {
		return "", nil, &RFCWhereError{ErrCodeWhereTooLong, fmt.Sprintf("Prepared WHERE clause is %d UTF-8 bytes, exceeding the %d-byte RFC_READ_TABLE limit. Narrow the filter or use sap_dataset_fetch with inFilter / local SQLite filtering.", len(prepared), MaxRFCWhereBytes), len(prepared), MaxRFCWhereBytes}
	}
	var lines []string
	cur := ""
	for _, w := range words {
		if cur != "" && len(cur)+1+len(w) > MaxRFCOptionsLineBytes {
			lines, cur = append(lines, cur), w
		} else if cur == "" {
			cur = w
		} else {
			cur += " " + w
		}
	}
	if cur != "" {
		lines = append(lines, cur)
	}
	return prepared, lines, nil
}
