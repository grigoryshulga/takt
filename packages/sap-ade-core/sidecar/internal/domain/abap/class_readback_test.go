package abap

import (
	"slices"
	"strings"
	"testing"
)

func TestAlignClassSourceForCompareMatrix(t *testing.T) {
	t.Parallel()
	// 1. Issue #72 wrappers, blank lines, trailing WS, lowercase headers/sections/methods.
	local72 := "class zcl_demo_child definition\n  public\n  inheriting from zcl_demo_base\n  final\n  create public.\n\n  public section.\n    methods run redefinition.  \n\n  protected section.\n    methods validate redefinition.\n\nendclass.\n\nclass zcl_demo_child implementation.\n\n  method run.\n    rv_ok = abap_true.\n  endmethod.\n\n  method validate.\n    rv_valid = abap_true.\n  endmethod.\n\nendclass.\n\n\n"
	sap72 := "CLASS ZCL_DEMO_CHILD DEFINITION\n  PUBLIC\n  INHERITING FROM ZCL_DEMO_BASE\n  FINAL\n  CREATE PUBLIC.\n  PUBLIC SECTION.\n    methods run redefinition.\n  PROTECTED SECTION.\n    methods validate redefinition.\nENDCLASS.\nCLASS ZCL_DEMO_CHILD IMPLEMENTATION.\n  METHOD run.\n    rv_ok = abap_true.\n  ENDMETHOD.\n  METHOD validate.\n    rv_valid = abap_true.\n  ENDMETHOD.\nENDCLASS.\n"
	if got := AlignClassSourceForCompare(sap72, local72); got != local72 {
		t.Fatalf("issue #72 align mismatch:\ngot:  %q\nwant: %q", got, local72)
	}

	// 2. Definition-only class, collapsed header + TMDIR reorder + preamble/epilogue, comment gaps, single-line class.
	for _, tc := range []struct{ name, sap, local string }{
		{"def_only", "CLASS ZCL_DEF DEFINITION PUBLIC ABSTRACT.\n  PUBLIC SECTION.\n    methods execute abstract.\nENDCLASS.\n",
			"class zcl_def definition public abstract.\n  public section.\n    methods execute abstract.\n\n  endclass.\n"},
		{"comment_gaps", "CLASS ZCL_COMM DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS: m1, m2.\nENDCLASS.\nCLASS ZCL_COMM IMPLEMENTATION.\n  \" pre\n  METHOD m1.\n    rv = 1.\n  ENDMETHOD.\n  \" tr1\n  \" ld2\n  METHOD m2.\n    rv = 2.\n  ENDMETHOD.\n  \" epi\nENDCLASS.\n",
			"CLASS zcl_comm DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS: m1, m2.\nENDCLASS.\n\nCLASS zcl_comm IMPLEMENTATION.\n  \" pre\n\n  METHOD m1.\n    rv = 1.\n  ENDMETHOD.\n  \" tr1\n\n  \" ld2\n  METHOD m2.\n    rv = 2.\n  ENDMETHOD.\n\n  \" epi\n\nENDCLASS.\n"},
		{"collapsed_reordered", "CLASS ZCL_COL DEFINITION PUBLIC FINAL CREATE PUBLIC.\n  PUBLIC SECTION.\n    methods: z_first, a_second.\nENDCLASS.\nCLASS ZCL_COL IMPLEMENTATION.\n  \" pre\n  METHOD a_second.\n    rv = 2.\n  ENDMETHOD.\n  METHOD z_first.\n    rv = 1.\n  ENDMETHOD.\n  \" epi\nENDCLASS.\n",
			"class zcl_col definition\n  public\n  final\n  create public.\n  public section.\n    methods: z_first, a_second.\nendclass.\n\nclass zcl_col implementation.\n  \" pre\n\n  method z_first.\n    rv = 1.\n  endmethod.\n\n  method a_second.\n    rv = 2.\n  endmethod.\n\n  \" epi\nendclass.\n"},
		{"single_line", "CLASS ZCL_ONE DEFINITION PUBLIC. ENDCLASS.\nCLASS ZCL_ONE IMPLEMENTATION. ENDCLASS.\n",
			"class zcl_one definition public. endclass.\nclass zcl_one implementation. endclass.\n"},
	} {
		if got := AlignClassSourceForCompare(tc.sap, tc.local); got != tc.local {
			t.Errorf("%s align mismatch:\ngot:  %q\nwant: %q", tc.name, got, tc.local)
		}
	}

	// 3. Real differences must stay visible: multiline template trailing WS, comment text, wrapper inline comment.
	tplLocal := "CLASS zcl_tpl DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS run RETURNING VALUE(rv) TYPE string.\nENDCLASS.\nCLASS zcl_tpl IMPLEMENTATION.\n  METHOD run.\n    rv = |hello   \nworld|.\n  ENDMETHOD.\nENDCLASS.\n"
	if AlignClassSourceForCompare(strings.Replace(tplLocal, "|hello   ", "|hello", 1), tplLocal) == tplLocal ||
		AlignClassSourceForCompare(tplLocal, tplLocal) != tplLocal {
		t.Fatal("multiline template trailing WS invariant failed")
	}
	icLocal := "class zcl_ic definition public.\n  public section. \" pub-a\n    methods run.\nendclass.\nclass zcl_ic implementation.\n  method run. \" run-a\n  endmethod.\nendclass.\n"
	if AlignClassSourceForCompare(strings.Replace(icLocal, "pub-a", "pub-b", 1), icLocal) == icLocal {
		t.Fatal("wrapper inline comment diff hidden")
	}
	// Differing-length diff preserves matching trailing WS on matching lines.
	wsLocal := "CLASS zcl_ws DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\nCLASS zcl_ws IMPLEMENTATION.\n  METHOD run.\n    rv = 1.   \n    rv = 2.\n  ENDMETHOD.\nENDCLASS.\n"
	if aligned := AlignClassSourceForCompare(strings.Replace(wsLocal, "    rv = 2.\n", "", 1), wsLocal); !strings.Contains(aligned, "    rv = 1.   \n") {
		t.Fatalf("stripped matching trailing WS: %q", aligned)
	}
}

func TestClassReadbackEquivalentPositiveAndNegative(t *testing.T) {
	t.Parallel()
	// Positive: issue #72 + TMDIR reorder + synthesized boilerplate, namespaced methods, def-only, single-line.
	exp72 := []string{"class zcl_i72 definition", "  public", "  final.", "", "  public section.", "    methods run redefinition.   ", "    methods check.", "endclass.", "", "class zcl_i72 implementation.", "  method run.", "    rv = 'Hello'.", "  endmethod.", "  method check.", "    ok = abap_true.", "  endmethod.", "endclass."}
	act72 := []string{"CLASS ZCL_I72 DEFINITION PUBLIC FINAL.", "  PUBLIC SECTION.", "    METHODS run REDEFINITION.", "    METHODS check.", "  PRIVATE SECTION.", `*"* private components of class ZCL_I72`, `*"* do not include other source files here!!!`, "ENDCLASS.", "CLASS ZCL_I72 IMPLEMENTATION.", "  METHOD CHECK.", "    ok = abap_true.", "  ENDMETHOD.", "  METHOD RUN.", "    rv = 'Hello'.", "  ENDMETHOD.", "ENDCLASS."}
	if !ClassReadbackEquivalent("zcl_i72", exp72, act72) {
		t.Fatal("issue #72 + TMDIR + boilerplate failed")
	}
	if ClassReadbackEquivalent("zcl_i72", exp72, slices.Insert(slices.Clone(act72), 10, "    DATA x TYPE i.")) {
		t.Fatal("injected statement must not match")
	}
	expNS := []string{"class /ns/cl_d definition public.", "  public section.", "    interfaces /ns/if_d.", "    methods z_last.", "endclass.", "class /ns/cl_d implementation.", "  \" pre", "", "  method z_last.", "    write 'z'.", "  endmethod.", "", "  \" iface", "  method /ns/if_d~run.", "    write 'r'.", "  endmethod.", "", "  \" epi", "endclass."}
	actNS := []string{"CLASS /NS/CL_D DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    INTERFACES /NS/IF_D.", "    METHODS Z_LAST.", "  PROTECTED SECTION.", `*"* protected components of class /NS/CL_D`, `*"* do not include other source files here!!!`, "ENDCLASS.", "CLASS /NS/CL_D IMPLEMENTATION.", "  \" pre", "  \" iface", "  METHOD /NS/IF_D~RUN.", "    WRITE 'r'.", "  ENDMETHOD.", "  METHOD Z_LAST.", "    WRITE 'z'.", "  ENDMETHOD.", "  \" epi", "ENDCLASS."}
	if !ClassReadbackEquivalent("/NS/CL_D", expNS, actNS) ||
		!ClassReadbackEquivalent("ZCL_ONE", []string{"class zcl_one definition public. endclass.", "class zcl_one implementation. endclass."}, []string{"CLASS ZCL_ONE DEFINITION PUBLIC. ENDCLASS.", "CLASS ZCL_ONE IMPLEMENTATION. ENDCLASS."}) ||
		!ClassReadbackEquivalent("ZCL_ABS", []string{"class zcl_abs definition public abstract.", "  public section.", "    methods run abstract.", "endclass."}, []string{"CLASS ZCL_ABS DEFINITION PUBLIC ABSTRACT.", "  PUBLIC SECTION.", "    METHODS RUN ABSTRACT.", "ENDCLASS."}) {
		t.Fatal("positive readback cases failed")
	}

	// Negative security invariants: 1-char diff, literal/template/comment case, extra section/decl/method, missing impl.
	base := []string{"CLASS zcl_sec DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS run RETURNING VALUE(rv) TYPE string.", "ENDCLASS.", "CLASS zcl_sec IMPLEMENTATION.", `  " m-comment`, "  METHOD run.", `    DATA a TYPE string VALUE 'hello'. " inline`, "    DATA b TYPE string VALUE `Abc`.", "    rv = |Hello { a }|.", "  ENDMETHOD.", "ENDCLASS."}
	rep := func(old, nw string) []string {
		out := make([]string, len(base))
		for i, l := range base {
			out[i] = strings.Replace(l, old, nw, 1)
		}
		return out
	}
	for _, neg := range [][]string{
		rep("METHODS run", "METHODS rum"), rep("rv = |Hello { a }|.", "rv = b."),
		rep("'hello'", "'HELLO'"), rep("`Abc`", "`abc`"), rep("|Hello { a }|", "|HELLO { a }|"),
		rep(`" m-comment`, `" m-Comment`), rep(`" inline`, `" INLINE`),
		slices.DeleteFunc(slices.Clone(base), func(l string) bool { return strings.Contains(l, `" m-comment`) }),
		slices.Insert(slices.Clone(base), 3, "  PRIVATE SECTION.", "* added"),
		slices.Insert(slices.Clone(base), 3, "  PRIVATE SECTION.", "    DATA mv_x TYPE i."),
		slices.Insert(slices.Clone(base), 7, `    " unexpected comment`),
		{"CLASS zcl_sec DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS run RETURNING VALUE(rv) TYPE string.", "ENDCLASS.", "CLASS zcl_sec IMPLEMENTATION.", "ENDCLASS."},
		slices.Insert(slices.Clone(base), len(base)-1, "  METHOD extra.", "  ENDMETHOD."),
		base[:4],
	} {
		if ClassReadbackEquivalent("ZCL_SEC", base, neg) {
			t.Errorf("negative security invariant violated: %v", neg)
		}
	}

	// Strict multiline template & opaque EXEC SQL / DEFINE / AMDP / non-public local class checks.
	for _, tc := range []struct {
		name     string
		exp, act []string
	}{
		{"ZCL_TPL", []string{"CLASS zcl_tpl DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_tpl IMPLEMENTATION.", "  METHOD run.", "    rv = |line1", "", "line3|.", "  ENDMETHOD.", "ENDCLASS."},
			[]string{"CLASS zcl_tpl DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_tpl IMPLEMENTATION.", "  METHOD run.", "    rv = |line1", "line3|.", "  ENDMETHOD.", "ENDCLASS."}},
		{"ZCL_SQL", []string{"CLASS zcl_sql DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_sql IMPLEMENTATION.", "  METHOD run.", "    EXEC SQL.", "      SELECT colName FROM MyTable", "", "    ENDEXEC.", "  ENDMETHOD.", "ENDCLASS."},
			[]string{"CLASS zcl_sql DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_sql IMPLEMENTATION.", "  METHOD run.", "    EXEC SQL.", "      SELECT COLNAME FROM MYTABLE", "", "    ENDEXEC.", "  ENDMETHOD.", "ENDCLASS."}},
		{"ZCL_SQL2", []string{"CLASS zcl_sql2 DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_sql2 IMPLEMENTATION.", "  METHOD run.", "    EXEC SQL. SELECT colName FROM MyTable", "    ENDEXEC.", "  ENDMETHOD.", "ENDCLASS."},
			[]string{"CLASS zcl_sql2 DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_sql2 IMPLEMENTATION.", "  METHOD run.", "    EXEC SQL. SELECT COLNAME FROM MYTABLE", "    ENDEXEC.", "  ENDMETHOD.", "ENDCLASS."}},
		{"ZCL_MAC", []string{"CLASS zcl_mac DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_mac IMPLEMENTATION.", "  METHOD run.", "    DEFINE m.", "      rv = 'a'.", "    END-OF-DEFINITION.", "  ENDMETHOD.", "ENDCLASS."},
			[]string{"CLASS zcl_mac DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_mac IMPLEMENTATION.", "  METHOD run.", "    DEFINE m.", "      RV = 'a'.", "    END-OF-DEFINITION.", "  ENDMETHOD.", "ENDCLASS."}},
		{"ZCL_AMDP", []string{"CLASS zcl_amdp DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_amdp IMPLEMENTATION.", "  METHOD run BY DATABASE PROCEDURE FOR HDB LANGUAGE SQLSCRIPT.", "    et = SELECT colName FROM dummy;", "  ENDMETHOD.", "ENDCLASS."},
			[]string{"CLASS zcl_amdp DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_amdp IMPLEMENTATION.", "  METHOD run BY DATABASE PROCEDURE FOR HDB LANGUAGE SQLSCRIPT.", "    et = SELECT COLNAME FROM dummy;", "  ENDMETHOD.", "ENDCLASS."}},
		{"ZCL_HOST", []string{"CLASS zcl_host DEFINITION PUBLIC.", "ENDCLASS.", "CLASS lcl_h DEFINITION.", "  PUBLIC SECTION.", "    METHODS h.", "ENDCLASS."},
			[]string{"CLASS zcl_host DEFINITION PUBLIC.", "ENDCLASS.", "CLASS lcl_h DEFINITION.", "  PUBLIC SECTION.", "    METHODS h.", "  PRIVATE SECTION.", "ENDCLASS."}},
	} {
		if ClassReadbackEquivalent(tc.name, tc.exp, tc.act) {
			t.Errorf("strict opaque/template/local check failed for %s", tc.name)
		}
	}
}
