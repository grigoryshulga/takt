package abapoutline

import (
	_ "embed"
	"fmt"
	"sync"
	"unicode"

	"github.com/odvcencio/gotreesitter"
)

//go:embed abap.bin
var abapGrammarBlob []byte

const (
	tokLineComment, tokMultiLineComment, tokDocstringContinuation, tokDoctagText = 0, 1, 2, 3
	tokSQLCaseEnd, tokExecSQLBody, tokMessageType, tokErrorSentinel, tokCount    = 4, 5, 6, 7, 8
)

var (
	abapExternalLexStates = [][]bool{{false, false, false, false, false, false, false, false}, {true, true, true, true, true, true, true, true}, {true, true, false, false, false, false, false, false}, {true, true, true, false, false, false, false, false}, {true, true, false, false, false, false, true, false}, {true, true, false, false, true, false, false, false}, {true, true, false, false, false, true, false, false}}
	langOnce              sync.Once
	abapLang              *gotreesitter.Language
	langErr               error
)

func LoadLanguage() (*gotreesitter.Language, error) {
	langOnce.Do(func() {
		lang, err := gotreesitter.LoadLanguage(abapGrammarBlob)
		if err != nil {
			langErr = fmt.Errorf("abapoutline: load embedded abap grammar: %w", err)
			return
		}
		if len(lang.ExternalSymbols) != tokCount {
			langErr = fmt.Errorf("abapoutline: unexpected external symbol count %d (want %d)", len(lang.ExternalSymbols), tokCount)
			return
		}
		if len(lang.ExternalLexStates) == 0 {
			lang.ExternalLexStates = abapExternalLexStates
		}
		s := &abapScanner{}
		copy(s.syms[:], lang.ExternalSymbols)
		lang.ExternalScanner, abapLang = s, lang
	})
	return abapLang, langErr
}

type abapScanner struct{ syms [tokCount]gotreesitter.Symbol }

func (s *abapScanner) Create() any                      { return nil }
func (s *abapScanner) Destroy(any)                      {}
func (s *abapScanner) Serialize(any, []byte) int        { return 0 }
func (s *abapScanner) Deserialize(any, []byte)          {}
func (s *abapScanner) ExternalScannerIsStateless() bool { return true }

func (s *abapScanner) Scan(_ any, lx *gotreesitter.ExternalLexer, valid []bool) bool {
	if len(valid) < tokCount || valid[tokErrorSentinel] {
		return false
	}
	emit := func(tok int) bool { lx.SetResultSymbol(s.syms[tok]); return true }
	skipWS := func() (n int) {
		for r := lx.Lookahead(); r == ' ' || r == '\v' || r == '\f' || r == '\t'; r, n = lx.Lookahead(), n+1 {
			lx.Advance(true)
		}
		return n
	}
	eol := func(inc bool) bool {
		r := lx.Lookahead()
		if r != '\n' && r != '\r' {
			return false
		}
		if lx.Advance(!inc); r == '\r' && lx.Lookahead() == '\n' {
			lx.Advance(!inc)
		}
		return true
	}
	skipAll := func() {
		for skipWS() > 0 || eol(false) {
		}
	}
	matchWord := func(word string) bool {
		for _, ch := range word {
			if unicode.ToLower(lx.Lookahead()) != ch {
				return false
			}
			lx.Advance(false)
		}
		return true
	}
	switch {
	case valid[tokMessageType]:
		if skipAll(); unicode.IsLetter(lx.Lookahead()) {
			lx.Advance(false)
			lx.MarkEnd()
			return unicode.IsDigit(lx.Lookahead()) && emit(tokMessageType)
		}
	case valid[tokDocstringContinuation]:
		if eol(false); skipWS() >= 0 && lx.Lookahead() == '"' {
			if lx.Advance(false); lx.Lookahead() == '!' {
				lx.Advance(false)
				return emit(tokDocstringContinuation)
			}
		}
		return false
	case valid[tokDoctagText]:
		cap := false
		for !lx.EOF() && lx.Lookahead() != '\r' && lx.Lookahead() != '\n' && lx.Lookahead() != '@' {
			cap = cap || lx.Lookahead() != ' '
			lx.Advance(!cap)
		}
		return cap && emit(tokDoctagText)
	case valid[tokExecSQLBody]:
		has := false
		for !lx.EOF() {
			if unicode.ToLower(lx.Lookahead()) == 'e' {
				if lx.MarkEnd(); matchWord("endexec") {
					return has && emit(tokExecSQLBody)
				}
				has = true
				continue
			}
			has = has || !unicode.IsSpace(lx.Lookahead())
			lx.Advance(false)
		}
		if has {
			lx.MarkEnd()
		}
		return has && emit(tokExecSQLBody)
	}
	if valid[tokLineComment] {
		lines := 0
		for skipAll(); lx.Column() == 0 && lx.Lookahead() == '*'; lines++ {
			for {
				if lx.Advance(false); lx.Lookahead() != ' ' {
					lx.MarkEnd()
				}
				if lx.EOF() || eol(true) {
					break
				}
			}
		}
		if lines > 0 {
			if lines > 1 && valid[tokMultiLineComment] {
				return emit(tokMultiLineComment)
			}
			return emit(tokLineComment)
		}
	}
	if valid[tokSQLCaseEnd] {
		if skipAll(); !matchWord("end") {
			return false
		}
		lx.MarkEnd()
		r := lx.Lookahead()
		return !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '/' || r == '%') && emit(tokSQLCaseEnd)
	}
	return false
}
