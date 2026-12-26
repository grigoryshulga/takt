package abap

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func mustFormat(t *testing.T, src string, opts FormatOptions) FormatResult {
	t.Helper()
	res, err := FormatAbap(src, opts)
	if err != nil {
		t.Fatalf("FormatAbap failed: %v\nsource:\n%s", err, src)
	}
	return res
}

func TestFormatAbapCoreIndentsCaseOpaqueAndTemplates(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		in, want  string
		opts      FormatOptions
		wantWarns []string
	}{
		{"nested_class_if_loop", "CLASS zcl_a DEFINITION PUBLIC.\nPUBLIC SECTION.\nMETHODS run.\nENDCLASS.\nCLASS zcl_a IMPLEMENTATION.\nMETHOD run.\nIF lv_x = 1.\nLOOP AT lt INTO ls.\nWRITE ls.\nENDLOOP.\nELSEIF lv_x = 2.\nWRITE 2.\nELSE.\nWRITE 3.\nENDIF.\nENDMETHOD.\nENDCLASS.\n",
			"CLASS zcl_a DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\n\n\n\nCLASS ZCL_A IMPLEMENTATION.\n\n\n  METHOD run.\n    IF lv_x = 1.\n      LOOP AT lt INTO ls.\n        WRITE ls.\n      ENDLOOP.\n    ELSEIF lv_x = 2.\n      WRITE 2.\n    ELSE.\n      WRITE 3.\n    ENDIF.\n  ENDMETHOD.\nENDCLASS.\n",
			FormatOptions{IndentSize: 2}, nil},
		{"col1_and_inline_comments", "IF x = 1.\n* full col1\n  \" standalone\nWRITE 'a'. \" inline\nENDIF.\n",
			"IF x = 1.\n* full col1\n  \" standalone\n  WRITE 'a'. \" inline\nENDIF.\n", FormatOptions{IndentSize: 2}, nil},
		{"pragmas_quotes_backticks", "IF x = 1.\nDATA lv TYPE string VALUE 'a.b' ##NO_TEXT.\nlv = `x.y`.\nENDIF.\n",
			"IF x = 1.\n  DATA lv TYPE string VALUE 'a.b' ##NO_TEXT.\n  lv = `x.y`.\nENDIF.\n", FormatOptions{IndentSize: 2}, nil},
		{"multiline_template_verbatim", "IF x = 1.\nlv = |line1  \n  raw line2  \n{ lv_a }|.\nENDIF.\n",
			"IF x = 1.\n  lv = |line1  \n  raw line2  \n{ lv_a }|.\nENDIF.\n", FormatOptions{IndentSize: 2}, nil},
		{"template_trailing_backslash_and_col1_in_expr", "IF x = 1.\nlv = |a\\\nb { 'x'\n* c\n}|.\nENDIF.\n",
			"IF x = 1.\n  lv = |a\\\nb { 'x'\n* c\n    }|.\nENDIF.\n", FormatOptions{IndentSize: 2}, nil},
		{"unterminated_literal_warning", "IF x = 1.\nWRITE 'unterminated\nWRITE 2.\nENDIF.\n",
			"IF x = 1.\nWRITE 'unterminated\n    WRITE 2.\nENDIF.\n", FormatOptions{IndentSize: 2}, []string{"unterminated-single-quote"}},
		{"chained_begin_end_of", "DATA:\nBEGIN OF ls,\nBEGIN OF sub,\na TYPE i,\nEND OF sub,\nb TYPE i,\nEND OF ls.\n",
			"DATA:\n  BEGIN OF ls,\n    BEGIN OF sub,\n      a TYPE i,\n    END OF sub,\n    b TYPE i,\n  END OF ls.\n", FormatOptions{IndentSize: 2}, nil},
		{"non_chained_struct_pop", "TYPES BEGIN OF ty.\nDATA a TYPE i.\nTYPES END OF ty.\nDATA b TYPE i.\n",
			"TYPES BEGIN OF ty.\n  DATA a TYPE i.\nTYPES END OF ty.\nDATA b TYPE i.\n", FormatOptions{IndentSize: 2}, nil},
		{"case_try_at_blocks", "TRY.\nCASE x.\nWHEN 1.\nLOOP AT lt INTO ls.\nAT FIRST.\nWRITE 1.\nENDAT.\nENDLOOP.\nWHEN OTHERS.\nRETURN.\nENDCASE.\nCATCH cx_root.\nCLEANUP.\nENDTRY.\n",
			"TRY.\n  CASE x.\n    WHEN 1.\n      LOOP AT lt INTO ls.\n        AT FIRST.\n          WRITE 1.\n        ENDAT.\n      ENDLOOP.\n    WHEN OTHERS.\n      RETURN.\n  ENDCASE.\nCATCH cx_root.\nCLEANUP.\nENDTRY.\n", FormatOptions{IndentSize: 2}, nil},
		{"opaque_exec_sql_define_amdp", "IF x = 1.\nEXEC SQL.\n    SELECT a FROM t\nENDEXEC.\nDEFINE mac.\n  raw &1.\nEND-OF-DEFINITION.\nENDIF.\n",
			"IF x = 1.\n  EXEC SQL.\n    SELECT a FROM t\n  ENDEXEC.\n  DEFINE mac.\n  raw &1.\n  END-OF-DEFINITION.\nENDIF.\n", FormatOptions{IndentSize: 2}, nil},
		{"blank_runs_and_4space", "\n\nIF x = 1.\n\n\n\nWRITE 1.\nENDIF.\n\n\n",
			"IF x = 1.\n\n\n    WRITE 1.\nENDIF.\n", FormatOptions{IndentSize: 4}, nil},
		{"keyword_case_upper_cyrillic", "if lv_data = 'привет'.\ndata lv_type type string value |Привет { lv_data }|.\nls-type = lo->select( ). \" комментарий\nendif.\n",
			"IF lv_data = 'привет'.\n  DATA lv_type TYPE string VALUE |Привет { lv_data }|.\n  ls-type = lo->select( ). \" комментарий\nENDIF.\n", FormatOptions{IndentSize: 2, KeywordCase: "upper"}, nil},
		{"keyword_case_lower", "IF LV_X = 1.\nWRITE LV_X.\nENDIF.\n",
			"if LV_X = 1.\n  write LV_X.\nendif.\n", FormatOptions{IndentSize: 2, KeywordCase: "lower"}, nil},
		{"stray_closer_warning", "ENDIF.\nWRITE 1.\n", "ENDIF.\nWRITE 1.\n", FormatOptions{IndentSize: 2}, []string{"unbalanced-block:ENDIF"}},
		{"multiline_call_and_sections", "lo->call( iv_a = 1\niv_b = 2 ).\nlo->run(\nEXPORTING\niv_a = 1\nIMPORTING\nev_b = lv_b ).\n",
			"lo->call( iv_a = 1\n          iv_b = 2 ).\nlo->run(\n  EXPORTING\n    iv_a = 1\n  IMPORTING\n    ev_b = lv_b ).\n", FormatOptions{IndentSize: 2}, nil},
		{"multiline_select_alignment", "SELECT a,\nb\nFROM mara\nINTO TABLE lt\nWHERE matnr = '1'\nAND mtart = 'A'.\n",
			"SELECT a,\n       b\n  FROM mara\n  INTO TABLE lt\n  WHERE matnr = '1'\n    AND mtart = 'A'.\n", FormatOptions{IndentSize: 2}, nil},
		{"methods_signature_chained", "CLASS zcl_m DEFINITION.\nPUBLIC SECTION.\nMETHODS:\nrun\nIMPORTING iv_a TYPE i\niv_b TYPE i OPTIONAL\nRETURNING VALUE(rv) TYPE i,\nstop.\nENDCLASS.\n",
			"CLASS zcl_m DEFINITION.\n  PUBLIC SECTION.\n    METHODS:\n      run\n        IMPORTING iv_a TYPE i\n                  iv_b TYPE i OPTIONAL\n        RETURNING VALUE(rv) TYPE i,\n      stop.\nENDCLASS.\n", FormatOptions{IndentSize: 2}, nil},
		{"class_method_reorder", "CLASS zcl_ord DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS: z_m, a_m.\nENDCLASS.\nCLASS zcl_ord IMPLEMENTATION.\n  \" lead z\n  METHOD z_m.\n    rv = 2.\n  ENDMETHOD.\n  \" lead a\n  METHOD a_m.\n    rv = 1.\n  ENDMETHOD.\nENDCLASS.\n",
			"CLASS zcl_ord DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS: z_m, a_m.\nENDCLASS.\n\n\n\nCLASS ZCL_ORD IMPLEMENTATION.\n\n\n  \" lead a\n  METHOD a_m.\n    rv = 1.\n  ENDMETHOD.\n\n\n  \" lead z\n  METHOD z_m.\n    rv = 2.\n  ENDMETHOD.\nENDCLASS.\n", FormatOptions{IndentSize: 2}, nil},
	}
	for _, tc := range cases {
		res := mustFormat(t, tc.in, tc.opts)
		if res.Formatted != tc.want {
			t.Errorf("%s:\ngot:\n%q\nwant:\n%q", tc.name, res.Formatted, tc.want)
		}
		if tc.wantWarns != nil && !slices.Equal(res.Warnings, tc.wantWarns) {
			t.Errorf("%s warns=%v want=%v", tc.name, res.Warnings, tc.wantWarns)
		}
	}

	// Empty input & invalid options.
	if r := mustFormat(t, "", FormatOptions{}); r.Changed || r.Formatted != "" || r.TotalLines != 0 {
		t.Fatalf("empty=%+v", r)
	}
	for _, tc := range []struct {
		src  string
		opts FormatOptions
	}{
		{"WRITE 1.\n", FormatOptions{IndentSize: 1}},
		{"WRITE 1.\n", FormatOptions{IndentSize: 5}},
		{"WRITE \x00.\n", FormatOptions{IndentSize: 2}},
		{"WRITE 1.\n", FormatOptions{LineRanges: []LineRange{{0, 1}}}},
		{"WRITE 1.\n", FormatOptions{LineRanges: []LineRange{{3, 2}}}},
	} {
		if _, err := FormatAbap(tc.src, tc.opts); err == nil {
			t.Errorf("expected error for opts=%+v", tc.opts)
		}
	}

	// OpensSelectBlock edge cases: loop vs single vs into table vs package size vs aggregate vs subqueries.
	for _, tc := range []struct {
		stmt string
		want bool
	}{
		{"SELECT * FROM mara INTO ls.", true},
		{"SELECT SINGLE * FROM mara INTO ls.", false},
		{"SELECT * FROM mara INTO TABLE lt.", false},
		{"SELECT * FROM mara INTO CORRESPONDING FIELDS OF TABLE lt PACKAGE SIZE 100.", true},
		{"SELECT COUNT( * ) FROM mara INTO lv.", false},
		{"SELECT a FROM mara INTO ls GROUP BY a.", true},
		{"SELECT a FROM mara INTO TABLE lt WHERE id IN ( SELECT id FROM makt ).", false},
	} {
		if got := OpensSelectBlock(lexLine(tc.stmt, &lexState{}, nil).tokens); got != tc.want {
			t.Errorf("OpensSelectBlock(%q)=%v want %v", tc.stmt, got, tc.want)
		}
	}

	// Token equivalence guard rejects semantic drift.
	if err := assertEquivalentReordered("DATA lv TYPE i.\n", "DATA lv TYPE c.\n", "preserve", false); err == nil {
		t.Fatal("guard did not reject semantic drift")
	}

	// No false unbalanced warnings for DEFERRED / LOAD / LOCAL FRIENDS / selector words / ENHANCEMENT-POINT.
	cleanSrc := "CLASS lcl_h DEFINITION DEFERRED.\nCLASS ltc_d DEFINITION LOAD.\nCLASS zcl_d DEFINITION LOCAL FRIENDS lcl_h.\nCLASS zcl_d DEFINITION PUBLIC FINAL.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\nCLASS zcl_d IMPLEMENTATION.\n  METHOD run.\n    class = ls-definition.\n    class = lo->implementation.\n    ENHANCEMENT-POINT zp SPOTS zs.\n  ENDMETHOD.\nENDCLASS.\n"
	if r := mustFormat(t, cleanSrc, FormatOptions{IndentSize: 2}); len(r.Warnings) != 0 {
		t.Fatalf("unexpected warnings: %v", r.Warnings)
	}
}

func TestFormatLineRangesAndLegacyBlocks(t *testing.T) {
	t.Parallel()
	// Ranged formatting leaves untouched lines verbatim, aligns under untouched opener, skips reorder, preserves trailing blanks.
	src := "CLASS zcl_r DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS: z_m, a_m.\nENDCLASS.\nCLASS zcl_r IMPLEMENTATION.\nMETHOD z_m.\n  SELECT a\n    FROM mara\nINTO ls.\n  IF x = 1.\nWRITE 1.\n  ENDIF.\nENDMETHOD.\nMETHOD a_m.\nENDMETHOD.\nENDCLASS.\n\n"
	r := mustFormat(t, src, FormatOptions{IndentSize: 2, LineRanges: []LineRange{{9, 9}, {11, 11}}})
	lines := strings.Split(r.Formatted, "\n")
	if lines[5] != "METHOD z_m." || lines[8] != "    INTO ls." || lines[10] != "    WRITE 1." || !strings.HasSuffix(r.Formatted, "ENDCLASS.\n\n") {
		t.Fatalf("ranged mismatch:\n%q", r.Formatted)
	}
	// Legacy col-0 ELSE/WHEN/CATCH/SECTION align to opener.
	legacy := "CLASS zcl_l DEFINITION.\nPUBLIC SECTION.\nMETHODS run.\nPROTECTED SECTION.\nMETHODS h.\nENDCLASS.\nCLASS zcl_l IMPLEMENTATION.\nMETHOD run.\n  TRY.\n    IF a = 1.\n      b = 1.\nELSE.\n      b = 2.\n    ENDIF.\n    CASE b.\n      WHEN 1.\n        RETURN.\nWHEN 2.\n        RETURN.\n    ENDCASE.\nCATCH cx_root.\n  ENDTRY.\nENDMETHOD.\nENDCLASS.\n"
	lr := mustFormat(t, legacy, FormatOptions{IndentSize: 2, LineRanges: []LineRange{{4, 4}, {12, 12}, {18, 18}, {21, 21}}})
	ls := strings.Split(lr.Formatted, "\n")
	if ls[3] != "PROTECTED SECTION." || ls[11] != "    ELSE." || ls[17] != "      WHEN 2." || ls[20] != "  CATCH cx_root." {
		t.Fatalf("legacy ranged mismatch: %q / %q / %q / %q", ls[3], ls[11], ls[17], ls[20])
	}
}

func TestDiffsNamesAndClassMethods(t *testing.T) {
	t.Parallel()
	// UnifiedDiff, BoundedLineDiff (insert/del/truncate/large new file), UnifiedDiffWithFallback.
	if d := UnifiedDiff("a\nb\nc\n", "a\nB\nc\n", "z.abap", DiffBudget{}); !strings.Contains(d, "-b\n+B\n") {
		t.Fatalf("UnifiedDiff=%q", d)
	}
	if _, trunc := BoundedLineDiff([]string{"a", "b", "c"}, []string{"x", "y", "z"}, DiffBudget{MaxDepth: 1}); !trunc {
		t.Fatal("expected truncation")
	}
	var big []string
	for i := 1; i <= 900; i++ {
		big = append(big, fmt.Sprintf("line %03d", i))
	}
	bigDiff, trunc := BoundedUnifiedDiff("", strings.Join(big, "\n")+"\n", "zcl_big.clas.abap", DiffBudget{})
	if trunc || !regexp.MustCompile(`(?m)^@@ -0,0 \+1,900 @@$`).MatchString(bigDiff) {
		t.Fatalf("big new file diff trunc=%v head=%q", trunc, bigDiff[:min(len(bigDiff), 120)])
	}
	fb := UnifiedDiffWithFallback("a\nb\nc\nd\n", "a\nx\ny\nd\n", "z.abap", DiffBudget{MaxDepth: 1})
	if !strings.Contains(fb, "--- a/z.abap") || !strings.Contains(fb, "-b") || !strings.Contains(fb, "+x") {
		t.Fatalf("fallback diff=%q", fb)
	}

	// Names & namespaces.
	if AbapFileName("/DMO/ZCL_ORDER") != "#dmo#zcl_order" || NamespacePrefix("/DMO/ZCL_ORDER") != "/DMO/" || NamespacePrefix("ZCL_ORDER") != "" ||
		!CustomerName.MatchString("/DMO/CL_T") || CustomerName.MatchString("CL_STD") ||
		!MethodName.MatchString("/DMO/IF_A~RUN") || !SourceObject.MatchString("CLASS:ZCL_T") || !ReadableSourceObject.MatchString("CLASS:CL_STD") {
		t.Fatal("names helpers mismatch")
	}
	if n, err := NormalizeCustomerNamespaces([]string{" /dmo/ ", "/ABC/", "/DMO/"}); err != nil || !slices.Equal(n, []string{"/ABC/", "/DMO/"}) {
		t.Fatalf("NormalizeCustomerNamespaces=%v %v", n, err)
	}
	if _, err := NormalizeCustomerNamespaces([]string{"BAD"}); err == nil {
		t.Fatal("bad namespace accepted")
	}
	unv := &NamespaceProfile{Verification: "pending", AllowedNamespaces: []string{"/DMO/"}}
	ver := &NamespaceProfile{Verification: "verified", AllowedNamespaces: []string{"/dmo/"}}
	if IsCustomerWriteName("/DMO/CL_T", unv) || !IsCustomerWriteName("ZCL_T", unv) || !IsCustomerWriteName("/DMO/CL_T", ver) || IsCustomerWriteName("/OTH/CL_T", ver) {
		t.Fatal("IsCustomerWriteName mismatch")
	}
	if VerifyNamespaceSupport("ZCL_T", nil) != nil ||
		VerifyNamespaceSupport("/DMO/PKG", []ToolSchema{{Name: "sap_create_package", HasSuperPkg: true, PkgPattern: `^/[A-Z0-9_]+/[A-Z0-9_]+$`}}) != nil ||
		VerifyNamespaceSupport("/DMO/PKG", []ToolSchema{{Name: "sap_create_package"}}) == nil {
		t.Fatal("VerifyNamespaceSupport mismatch")
	}

	// ClassMethods, MethodPayload, DecomposeClassMainChanges, SectionPayload, LineArray.
	if !LineArray([]string{"a"}) || LineArray([]string{"a\nb"}) || LineArray([]string{"a\x00"}) || LineArray(nil) {
		t.Fatal("LineArray mismatch")
	}
	baseMain := "CLASS zcl_d DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\nCLASS zcl_d IMPLEMENTATION.\n  METHOD run.\n    WRITE 'METHOD fake.'.\n    lv_a = 1.\n  ENDMETHOD.\n  METHOD if_d~exec.\n    lv_b = 2.\n  ENDMETHOD.\nENDCLASS.\n"
	propMain := strings.Replace(baseMain, "lv_a = 1.", "lv_a = 42.", 1)
	bSnap, pSnap := BuildClassSnapshot(map[string]string{"zcl_d.clas.abap": baseMain}, "zcl_d.clas"), BuildClassSnapshot(map[string]string{"zcl_d.clas.abap": propMain}, "zcl_d.clas")
	if !IsClassMainSource(bSnap.Main) {
		t.Fatal("IsClassMainSource=false")
	}
	if ch, ok := DetectChangedClassMethods(bSnap.Main, pSnap.Main); !ok || !slices.Equal(ch, []string{"RUN"}) {
		t.Fatalf("DetectChangedClassMethods=%v %v", ch, ok)
	}
	pb, _ := ClassMethods(bSnap.Main)
	pp, _ := ClassMethods(pSnap.Main)
	if pay, err := MethodPayload([]string{"METHOD run.", "  WRITE 'METHOD fake.'.", "  lv_a = 1.", "ENDMETHOD."}, pb.Methods["RUN"], pp.Methods["RUN"], "RUN"); err != nil || !slices.Equal(pay, []string{"METHOD run.", "  WRITE 'METHOD fake.'.", "  lv_a = 42.", "ENDMETHOD."}) {
		t.Fatalf("MethodPayload=%v err=%v", pay, err)
	}
	for _, bad := range [][]string{{"METHOD a. ENDMETHOD."}, {"METHOD a.", "WRITE x."}, {"ENDMETHOD."}} {
		if _, err := ClassMethods(bad); err == nil {
			t.Errorf("ClassMethods(%v) expected error", bad)
		}
	}
	if dec, reason, ok := DecomposeClassMainChanges(bSnap.Main, pSnap.Main); !ok || reason != "" || !slices.Equal(dec.MethodOrder, []string{"RUN"}) {
		t.Fatalf("Decompose=%+v %q %v", dec, reason, ok)
	}
	if sp, err := SectionPayload([]string{"  PUBLIC SECTION.", "    METHODS run."}, []string{"  PUBLIC SECTION.", "    METHODS run."}, []string{"  PUBLIC SECTION.", "    METHODS run2."}); err != nil || len(sp) != 2 {
		t.Fatalf("SectionPayload=%v err=%v", sp, err)
	}
}

func TestLocalFormatAndGitChangedOnly(t *testing.T) {
	t.Parallel()
	for _, g := range []string{"src/report.abap", "src/sub/a$b.prog.abap"} {
		if !ValidRelativePath(g, 1024) {
			t.Fatalf("valid path rejected: %q", g)
		}
	}
	for _, b := range []string{"", "/etc/passwd", "../x", "src/../x", `a\b`, "a//b", "src/CON", "src/NUL.txt", "src/COM1", "src/LPT9", "src/COM¹", "file.", "file "} {
		if ValidRelativePath(b, 1024) {
			t.Fatalf("invalid path accepted: %q", b)
		}
	}

	root := t.TempDir()
	srcDir := filepath.Join(root, "src")
	if err := os.MkdirAll(srcDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rep := filepath.Join(srcDir, "zrep.prog.abap")
	if err := os.WriteFile(rep, []byte("\uFEFFIF lv_x = 1.\nWRITE lv_x.\nENDIF.\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	chk, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zrep.prog.abap"}, IncludeDiff: true}, FormatLocalHooks{})
	if err != nil || chk.ChangedCount != 1 || chk.WrittenCount != 0 || !strings.Contains(chk.Files[0].Diff, "+  WRITE lv_x.") {
		t.Fatalf("check=%+v err=%v", chk, err)
	}
	wr, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zrep.prog.abap"}, Write: true}, FormatLocalHooks{})
	if err != nil || wr.WrittenCount != 1 {
		t.Fatalf("write=%+v err=%v", wr, err)
	}
	if b, _ := os.ReadFile(rep); string(b) != "\uFEFFIF lv_x = 1.\n  WRITE lv_x.\nENDIF.\n" {
		t.Fatalf("BOM write=%q", b)
	}
	if runtime.GOOS != "windows" {
		if st, _ := os.Stat(rep); st.Mode().Perm() != 0o640 {
			t.Fatalf("mode=%o", st.Mode().Perm())
		}
	}
	_ = os.Symlink(rep, filepath.Join(srcDir, "link.abap"))
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/link.abap"}}, FormatLocalHooks{}); err == nil {
		t.Fatal("symlink accepted")
	}
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{".git/f.abap"}}, FormatLocalHooks{Locale: "ru"}); err == nil || !strings.Contains(err.Error(), "служебные") {
		t.Fatalf("ru hidden err=%v", err)
	}
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{".sap-ade-diffs/f.abap"}}, FormatLocalHooks{Locale: "en"}); err == nil || !strings.Contains(err.Error(), "Do not format") {
		t.Fatalf("en hidden err=%v", err)
	}
	// Concurrent modification -> ErrFileChanged.
	cf := filepath.Join(srcDir, "zconf.abap")
	_ = os.WriteFile(cf, []byte("IF x = 1.\nWRITE x.\nENDIF.\n"), 0o644)
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zconf.abap"}, Write: true}, FormatLocalHooks{
		VerifyScope: func(context.Context) error { return os.WriteFile(cf, []byte("IF x = 1.\nWRITE y.\nENDIF.\n"), 0o644) },
	}); !errors.Is(err, ErrFileChanged) {
		t.Fatalf("expected ErrFileChanged, got %v", err)
	}
	// Validation errors: changedOnly+lineRanges, lineRanges with 2 paths, changedOnly outside git.
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zrep.prog.abap"}, ChangedOnly: true, LineRanges: []LineRange{{1, 1}}}, FormatLocalHooks{}); err == nil {
		t.Fatal("changedOnly+lineRanges accepted")
	}
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zrep.prog.abap", "src/zconf.abap"}, LineRanges: []LineRange{{1, 1}}}, FormatLocalHooks{}); err == nil {
		t.Fatal("multi-path lineRanges accepted")
	}
	if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{"src/zrep.prog.abap"}, ChangedOnly: true}, FormatLocalHooks{}); err == nil {
		t.Fatal("changedOnly outside git accepted")
	}

	// Git changedOnly on modified, unchanged, and untracked files.
	gitDir := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", gitDir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init")
	git("config", "user.email", "dev@example.com")
	git("config", "user.name", "Dev")
	_ = os.WriteFile(filepath.Join(gitDir, "zmod.abap"), []byte("IF a = 1.\nWRITE 1.\nENDIF.\nIF b = 2.\nWRITE 2.\nENDIF.\n"), 0o644)
	_ = os.WriteFile(filepath.Join(gitDir, "zclean.abap"), []byte("IF c = 1.\nWRITE 3.\nENDIF.\n"), 0o644)
	git("add", ".")
	git("commit", "-m", "init")
	_ = os.WriteFile(filepath.Join(gitDir, "zmod.abap"), []byte("IF a = 1.\nWRITE 1.\nENDIF.\nIF b = 2.\nWRITE 99.\nENDIF.\n"), 0o644)
	_ = os.WriteFile(filepath.Join(gitDir, "znew.abap"), []byte("IF n = 1.\nWRITE 4.\nENDIF.\n"), 0o644)
	gres, err := FormatLocalAbapFiles(context.Background(), gitDir, FormatLocalInput{Paths: []string{"zmod.abap", "zclean.abap", "znew.abap"}, Write: true, ChangedOnly: true}, FormatLocalHooks{})
	if err != nil || gres.WrittenCount != 2 {
		t.Fatalf("git changedOnly=%+v err=%v", gres, err)
	}
	if b, _ := os.ReadFile(filepath.Join(gitDir, "zmod.abap")); string(b) != "IF a = 1.\nWRITE 1.\nENDIF.\nIF b = 2.\n  WRITE 99.\nENDIF.\n" {
		t.Fatalf("zmod changedOnly=%q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(gitDir, "zclean.abap")); string(b) != "IF c = 1.\nWRITE 3.\nENDIF.\n" {
		t.Fatalf("zclean touched=%q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(gitDir, "znew.abap")); string(b) != "IF n = 1.\n  WRITE 4.\nENDIF.\n" {
		t.Fatalf("znew=%q", b)
	}
}
