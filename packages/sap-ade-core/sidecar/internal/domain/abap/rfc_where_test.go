package abap

import (
	"errors"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestPrepareRFCWhere_ValidAndErrors(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{"", "   \t\r\n  "} {
		if p, ls, err := PrepareRFCWhere(raw); err != nil || p != "" || len(ls) != 0 {
			t.Fatalf("empty(%q)=(%q,%v,%v)", raw, p, ls, err)
		}
	}
	lit72 := "'" + strings.Repeat("A", 70) + "'"
	for _, tc := range []struct {
		raw, want string
		minLines  int
	}{
		{"VALUE = 'A&B'", "VALUE = 'A&B'", 1},
		{"NAME1\t=\n'O''CONNOR  &  CO'", "NAME1 = 'O''CONNOR  &  CO'", 1},
		{"/NS/VBELN IN('0000000001','0000000002','0000000003','0000000004','0000000005')AND NETWR>=100 AND ERDAT<>'00000000' AND MATNR!='X' AND POSNR<=99",
			"/NS/VBELN IN ( '0000000001', '0000000002', '0000000003', '0000000004', '0000000005' ) AND NETWR >= 100 AND ERDAT <> '00000000' AND MATNR != 'X' AND POSNR <= 99", 2},
		{"TXT IN(" + lit72 + ",'B')", "TXT IN ( " + lit72 + " , 'B' )", 1},
	} {
		p, ls, err := PrepareRFCWhere(tc.raw)
		if err != nil || p != tc.want || len(ls) < tc.minLines {
			t.Fatalf("PrepareRFCWhere(%q)=(%q,%d,%v) want (%q,>=%d)", tc.raw, p, len(ls), err, tc.want, tc.minLines)
		}
		for _, ln := range ls {
			if len(ln) > MaxRFCOptionsLineBytes {
				t.Errorf("line len %d > 72: %q", len(ln), ln)
			}
		}
	}

	cyr := strings.Repeat("Ж", 36) // 38 runes, 74 UTF-8 bytes
	if utf8.RuneCountInString("'"+cyr+"'") >= MaxRFCOptionsLineBytes {
		t.Fatal("bad cyrillic setup")
	}
	longWhere := strings.Repeat("MATNR = 'SENSITIVE_PART_TOKEN' OR ", 120) + "MATNR = 'X'"
	for _, tc := range []struct {
		raw, code, leak string
		tokB, limB      int
	}{
		{"ARKTX = '" + cyr + "'", ErrCodeWhereTokenTooLong, cyr, 74, 72},
		{"MATNR = 'TOP_SECRET_VALUE_999", ErrCodeWhereUnclosedQuote, "TOP_SECRET_VALUE_999", 0, 0},
		{longWhere, ErrCodeWhereTooLong, "SENSITIVE_PART_TOKEN", 0, MaxRFCWhereBytes},
		{"MATNR = 'A'\x00AND WERKS = '1000'", ErrCodeInvalidWhere, "", 0, 0},
	} {
		_, _, err := PrepareRFCWhere(tc.raw)
		var we *RFCWhereError
		if !errors.As(err, &we) || we.Code != tc.code || (tc.tokB > 0 && we.TokenBytes != tc.tokB) || (tc.limB > 0 && we.LimitBytes != tc.limB) || (tc.leak != "" && strings.Contains(we.Message, tc.leak)) {
			t.Errorf("err=%v want code=%s tok=%d lim=%d noLeak=%q", err, tc.code, tc.tokB, tc.limB, tc.leak)
		}
	}
}
