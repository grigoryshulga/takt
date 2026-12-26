package abapoutline

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
)

func findNode(nodes []Node, kind, name string) (Node, bool) {
	if i := slices.IndexFunc(nodes, func(n Node) bool { return n.Kind == kind && strings.EqualFold(n.Name, name) }); i >= 0 {
		return nodes[i], true
	}
	return Node{}, false
}

func mustNode(t *testing.T, nodes []Node, kind, name string) Node {
	t.Helper()
	n, ok := findNode(nodes, kind, name)
	if !ok {
		b, _ := json.MarshalIndent(nodes, "", "  ")
		t.Fatalf("node kind=%q name=%q not found in:\n%s", kind, name, string(b))
	}
	return n
}

func assertNoDupLines(t *testing.T, ss []SourceSlice) {
	t.Helper()
	seen := map[int]string{}
	for _, s := range ss {
		if s.StartLine < 1 || s.EndLine < s.StartLine {
			t.Fatalf("invalid range %d..%d for %+v", s.StartLine, s.EndLine, s)
		}
		for ln := s.StartLine; ln <= s.EndLine; ln++ {
			if prev, dup := seen[ln]; dup {
				t.Fatalf("duplicate line %d in %q and %q", ln, prev, s.Role)
			}
			seen[ln] = s.Role
		}
	}
}

func buildLargeClassFixture(methods int) string {
	var b strings.Builder
	b.WriteString("CLASS zcl_order_service DEFINITION\n  PUBLIC\n  FINAL\n  CREATE PUBLIC.\n  PUBLIC SECTION.\n    INTERFACES zif_order_api.\n    TYPES:\n      BEGIN OF ty_order_item,\n        vbeln TYPE vbeln_va,\n        posnr TYPE posnr_va,\n        matnr TYPE matnr,\n        kwmeng TYPE kwmeng,\n        netwr TYPE netwr_ap,\n      END OF ty_order_item,\n      tt_order_items TYPE STANDARD TABLE OF ty_order_item WITH DEFAULT KEY.\n    CONSTANTS gc_status_open TYPE char1 VALUE 'O'.\n    CONSTANTS gc_status_done TYPE char1 VALUE 'C'.\n    DATA mv_mode TYPE char1 READ-ONLY.\n    METHODS:\n")
	for i := 1; i <= methods; i++ {
		sep := ","
		if i == methods {
			sep = "."
		}
		fmt.Fprintf(&b, "      step_%03d IMPORTING iv_id TYPE vbeln_va iv_item TYPE ty_order_item RETURNING VALUE(rv_ok) TYPE abap_bool%s\n", i, sep)
	}
	b.WriteString("  PROTECTED SECTION.\n    DATA mv_last_error TYPE string.\n    METHODS log_warning IMPORTING iv_text TYPE string.\n  PRIVATE SECTION.\n    DATA mt_cache TYPE tt_order_items.\n    METHODS reset_cache.\nENDCLASS.\n\nCLASS zcl_order_service IMPLEMENTATION.\n")
	for i := 1; i <= methods; i++ {
		fmt.Fprintf(&b, "  METHOD step_%03d.\n    DATA ls_work TYPE ty_order_item.\n    DATA lv_total TYPE netwr_ap.\n    ls_work = iv_item.\n    ls_work-vbeln = iv_id.\n    IF ls_work-kwmeng > %d.\n      lv_total = ls_work-netwr * ls_work-kwmeng.\n      mv_last_error = ''.\n      rv_ok = abap_true.\n    ELSE.\n      lv_total = 0.\n      rv_ok = abap_false.\n    ENDIF.\n    APPEND ls_work TO mt_cache.\n    ASSERT lv_total >= 0.\n  ENDMETHOD.\n\n", i, i)
	}
	b.WriteString("  METHOD log_warning.\n    mv_last_error = iv_text.\n  ENDMETHOD.\n\n  METHOD reset_cache.\n    CLEAR mt_cache.\n  ENDMETHOD.\n\n  METHOD zif_order_api~process.\n    rv_status = gc_status_done.\n  ENDMETHOD.\nENDCLASS.\n\nCLASS lcl_helper DEFINITION FINAL.\n  PUBLIC SECTION.\n    METHODS compute IMPORTING iv_x TYPE i RETURNING VALUE(rv_y) TYPE i.\nENDCLASS.\n\nCLASS lcl_helper IMPLEMENTATION.\n  METHOD compute.\n    rv_y = iv_x + 1.\n  ENDMETHOD.\nENDCLASS.\n")
	return b.String()
}

func TestParseClassInterfaceReportFugrAndBrokenABAP(t *testing.T) {
	t.Parallel()
	// 1. Full class features + local class + sections/neighbors + JSON wire check
	clsSrc := strings.Join([]string{
		"CLASS zcl_demo DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    INTERFACES zif_processor.",
		"    ALIASES run FOR zif_processor~process.",
		"    TYPES:", "      BEGIN OF ty_item,", "        id TYPE i,", "        name TYPE string,", "      END OF ty_item,", "      ty_items TYPE STANDARD TABLE OF ty_item WITH EMPTY KEY.",
		"    CONSTANTS gc_version TYPE i VALUE 1.", "    DATA mv_count TYPE i.", "    CLASS-DATA gv_name TYPE string.",
		"    EVENTS changed EXPORTING VALUE(ev_id) TYPE i.",
		"    METHODS:", "      constructor IMPORTING iv_seed TYPE i,", "      process IMPORTING iv_id TYPE string RETURNING VALUE(rv_ok) TYPE abap_bool.",
		"  PROTECTED SECTION.", "    METHODS validate REDEFINITION.",
		"  PRIVATE SECTION.", "    DATA mv_secret TYPE string.", "    CLASS-METHODS helper IMPORTING iv_x TYPE i.",
		"ENDCLASS.", "",
		"CLASS zcl_demo IMPLEMENTATION.",
		"  METHOD constructor.", "    mv_count = iv_seed.", "  ENDMETHOD.", "",
		"  METHOD process.", "    DATA lv_local TYPE i.", "    lv_local = mv_count.", "    rv_ok = abap_true.", "  ENDMETHOD.", "",
		"  METHOD validate.", "    RETURN.", "  ENDMETHOD.", "",
		"  METHOD zif_processor~process.", "    rv_ok = abap_true.", "  ENDMETHOD.", "",
		"  METHOD helper.", "    gv_name = 'ok'.", "  ENDMETHOD.",
		"ENDCLASS.", "",
		"CLASS lcl_helper DEFINITION FINAL.", "  PUBLIC SECTION.", "    METHODS compute RETURNING VALUE(rv_val) TYPE i.", "ENDCLASS.", "",
		"CLASS lcl_helper IMPLEMENTATION.", "  METHOD compute.", "    rv_val = 42.", "  ENDMETHOD.", "ENDCLASS.",
	}, "\n")
	res := Parse(clsSrc, Options{Filename: "zcl_demo.clas.abap"})
	if res.Engine != EngineName || res.ObjectType != "CLAS" || res.ObjectName != "ZCL_DEMO" || res.ParseMs < 0 {
		t.Fatalf("unexpected meta: %+v", res)
	}
	cls := mustNode(t, res.Nodes, KindClass, "ZCL_DEMO")
	if cls.IsLocal || cls.DefinitionLine != 1 || cls.DefinitionEndLine != 23 || cls.ImplementationLine != 25 || cls.ImplementationEndLine != 47 {
		t.Fatalf("class spans: %+v", cls)
	}
	for _, want := range []struct {
		kind, name, vis string
		l, e            int
	}{
		{KindInterface, "ZIF_PROCESSOR", VisibilityPublic, 0, 0}, {KindAlias, "RUN", VisibilityPublic, 0, 0},
		{KindType, "TY_ITEM", VisibilityPublic, 6, 9}, {KindType, "TY_ITEMS", VisibilityPublic, 0, 0},
		{KindConstant, "GC_VERSION", VisibilityPublic, 0, 0}, {KindAttribute, "MV_COUNT", VisibilityPublic, 0, 0},
		{KindAttribute, "GV_NAME", VisibilityPublic, 0, 0}, {KindAttribute, "MV_SECRET", VisibilityPrivate, 0, 0},
		{KindEvent, "CHANGED", VisibilityPublic, 0, 0}, {KindMethod, "PROCESS", VisibilityPublic, 30, 34},
		{KindMethod, "VALIDATE", VisibilityProtected, 36, 38}, {KindMethod, "ZIF_PROCESSOR~PROCESS", VisibilityPublic, 40, 42},
		{KindMethod, "HELPER", VisibilityPrivate, 44, 46},
	} {
		n := mustNode(t, cls.Children, want.kind, want.name)
		if n.Visibility != want.vis || (want.l > 0 && (n.Line != want.l || n.EndLine != want.e)) {
			t.Errorf("%s.%s = %+v, want vis=%s %d..%d", cls.Name, want.name, n, want.vis, want.l, want.e)
		}
	}
	if proc := mustNode(t, cls.Children, KindMethod, "PROCESS"); proc.DefinitionLine != 17 || proc.ImplementationLine != 30 {
		t.Fatalf("PROCESS spans: %+v", proc)
	}
	if val := mustNode(t, cls.Children, KindMethod, "VALIDATE"); !strings.Contains(strings.ToUpper(val.Signature), "REDEFINITION") {
		t.Fatalf("VALIDATE sig: %+v", val)
	}
	if _, leaked := findNode(cls.Children, KindType, "ID"); leaked {
		t.Fatalf("struct field ID leaked")
	}
	if _, leaked := findNode(cls.Children, KindAttribute, "LV_LOCAL"); leaked {
		t.Fatalf("local var LV_LOCAL leaked")
	}
	lcl := mustNode(t, res.Nodes, KindClass, "LCL_HELPER")
	if !lcl.IsLocal || !mustNode(t, lcl.Children, KindMethod, "COMPUTE").IsLocal {
		t.Fatalf("LCL_HELPER must be local")
	}
	sec, ok := findPreferredSection(res, "ZCL_DEMO", "PROCESS", SectionMethodImpl)
	prev, next := res.Neighbors(sec)
	if !ok || sec.Line != 30 || sec.EndLine != 34 || prev == nil || prev.Name != "CONSTRUCTOR" || next == nil || next.Name != "VALIDATE" {
		t.Fatalf("section/neighbors mismatch: %+v %+v %+v", sec, prev, next)
	}
	if rawJSON, _ := json.Marshal(res); strings.Contains(string(rawJSON), `"sections"`) {
		t.Fatalf("sections leaked into JSON")
	}

	// 2. Interface
	intfRes := Parse("INTERFACE zif_demo PUBLIC.\n  INTERFACES zif_base.\n  TYPES ty_key TYPE string.\n  CONSTANTS gc_tag TYPE c LENGTH 4 VALUE 'DEMO'.\n  DATA mv_flag TYPE abap_bool.\n  EVENTS updated.\n  METHODS run IMPORTING iv_key TYPE ty_key.\nENDINTERFACE.", Options{ObjectType: "INTERFACE", ObjectName: "zif_demo"})
	intf := mustNode(t, intfRes.Nodes, KindInterface, "ZIF_DEMO")
	if intfRes.ObjectType != "INTF" || intf.IsLocal {
		t.Fatalf("intf meta/local: %+v", intfRes)
	}
	for _, w := range [][2]string{{KindInterface, "ZIF_BASE"}, {KindType, "TY_KEY"}, {KindConstant, "GC_TAG"}, {KindAttribute, "MV_FLAG"}, {KindEvent, "UPDATED"}, {KindMethod, "RUN"}} {
		if mustNode(t, intf.Children, w[0], w[1]).Visibility != VisibilityPublic {
			t.Errorf("intf child %v not PUBLIC", w)
		}
	}

	// 3. Report, events, forms, standalone include
	repSrc := "REPORT zrep_demo.\nINCLUDE zrep_demo_top.\nTYPES ty_line TYPE string.\nCONSTANTS gc_limit TYPE i VALUE 10.\nDATA gv_total TYPE i.\nCLASS lcl_worker DEFINITION.\n  PUBLIC SECTION.\n    METHODS execute.\nENDCLASS.\nCLASS lcl_worker IMPLEMENTATION.\n  METHOD execute.\n    gv_total = gv_total + 1.\n  ENDMETHOD.\nENDCLASS.\nINITIALIZATION.\n  gv_total = 0.\nAT SELECTION-SCREEN OUTPUT.\n  PERFORM adjust_screen.\nSTART-OF-SELECTION.\n  PERFORM run_main.\nEND-OF-SELECTION.\n  RETURN.\nTOP-OF-PAGE.\n  WRITE 'Header'.\nFORM adjust_screen.\n  RETURN.\nENDFORM.\nFORM run_main.\n  RETURN.\nENDFORM."
	repRes := Parse(repSrc, Options{ObjectType: "PROG", ObjectName: "ZREP_DEMO"})
	for _, w := range []struct {
		k, n string
		l, e int
	}{
		{KindProgram, "ZREP_DEMO", 0, 0}, {KindInclude, "ZREP_DEMO_TOP", 0, 0}, {KindType, "TY_LINE", 0, 0},
		{KindConstant, "GC_LIMIT", 0, 0}, {KindVariable, "GV_TOTAL", 0, 0}, {KindEvent, "INITIALIZATION", 15, 16},
		{KindEvent, "AT SELECTION-SCREEN OUTPUT", 17, 18}, {KindEvent, "START-OF-SELECTION", 19, 20},
		{KindEvent, "END-OF-SELECTION", 21, 22}, {KindEvent, "TOP-OF-PAGE", 23, 24},
		{KindForm, "ADJUST_SCREEN", 25, 27}, {KindForm, "RUN_MAIN", 28, 30},
	} {
		n := mustNode(t, repRes.Nodes, w.k, w.n)
		if w.l > 0 && (n.Line != w.l || n.EndLine != w.e) {
			t.Errorf("%s span = %d..%d, want %d..%d", w.n, n.Line, n.EndLine, w.l, w.e)
		}
	}
	if !mustNode(t, repRes.Nodes, KindClass, "LCL_WORKER").IsLocal {
		t.Fatalf("LCL_WORKER in PROG must be local")
	}
	if inclRes := Parse("TYPES ty_cfg TYPE string.\nDATA gv_cfg TYPE ty_cfg.\nFORM load_cfg.\n  gv_cfg = 'A'.\nENDFORM.", Options{Filename: "zdemo_top.incl.abap"}); inclRes.ObjectType != "INCL" || inclRes.ObjectName != "ZDEMO_TOP" {
		t.Fatalf("include meta: %+v", inclRes)
	}

	// 4. FUGR + filename normalization
	fugrRes := Parse("FUNCTION-POOL zfg_demo.\nFUNCTION z_calc_total.\n  DATA lv_tmp TYPE i.\nENDFUNCTION.\nCLASS ltc_demo DEFINITION FOR TESTING.\n  PRIVATE SECTION.\n    METHODS test_calc FOR TESTING.\nENDCLASS.\nFORM helper_form.\n  RETURN.\nENDFORM.", Options{ObjectType: "FUGR", ObjectName: "ZFG_DEMO"})
	if fn := mustNode(t, fugrRes.Nodes, KindFunction, "Z_CALC_TOTAL"); fn.Line != 2 || fn.EndLine != 4 || !mustNode(t, fugrRes.Nodes, KindClass, "LTC_DEMO").IsLocal {
		t.Fatalf("fugr parse mismatch: %+v", fugrRes.Nodes)
	}
	for _, tc := range [][3]string{{"zfg_demo.fugr.z_single.abap", "FUNC", "Z_SINGLE"}, {"yfg_demo.fugr.y_single.abap", "FUNC", "Y_SINGLE"}, {"#ns#fg.fugr.#ns#fm.abap", "FUNC", "/NS/FM"}, {"zfg_demo.fugr.lzfg_demotop.abap", "INCL", "LZFG_DEMOTOP"}, {"zfg_demo.fugr.abap", "FUGR", "ZFG_DEMO"}, {"#ns#cl_foo.clas.abap", "CLAS", "/NS/CL_FOO"}} {
		if r := Parse("   ", Options{Filename: tc[0]}); r.ObjectType != tc[1] || r.ObjectName != tc[2] || r.Nodes == nil {
			t.Errorf("filename %q -> (%q, %q), want (%q, %q)", tc[0], r.ObjectType, r.ObjectName, tc[1], tc[2])
		}
	}

	// 5. Broken ABAP recovery + unchained/chained structs & enums
	brokenRes := Parse("CLASS zcl_broken DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS ok_method.\n    METHODS broken_method IMPORTING iv_x TYPE\nENDCLASS.\nCLASS zcl_broken IMPLEMENTATION.\n  METHOD ok_method.\n    DATA lv_a TYPE i.\n    lv_a = 'unclosed string\n  ENDMETHOD.\n  METHOD unfinished.\n    IF lv_a = 1.\n      lv_a = 2.", Options{ObjectType: "CLAS", ObjectName: "ZCL_BROKEN"})
	bcls := mustNode(t, brokenRes.Nodes, KindClass, "ZCL_BROKEN")
	if m := mustNode(t, bcls.Children, KindMethod, "OK_METHOD"); m.ImplementationLine != 7 || m.ImplementationEndLine != 10 {
		t.Fatalf("broken OK_METHOD: %+v", m)
	}
	mustNode(t, bcls.Children, KindMethod, "BROKEN_METHOD")
	mustNode(t, bcls.Children, KindMethod, "UNFINISHED")
	if _, leaked := findNode(bcls.Children, KindAttribute, "LV_A"); leaked {
		t.Fatalf("local LV_A leaked in broken class")
	}
	bi := mustNode(t, Parse("INTERFACE zif_broken PUBLIC.\n  METHODS ok_m.\n  METHODS bad_m IMPORTING iv_x TYPE\n  DATA mv_after TYPE string.\nENDINTERFACE.", Options{ObjectType: "INTF", ObjectName: "ZIF_BROKEN"}).Nodes, KindInterface, "ZIF_BROKEN")
	mustNode(t, bi.Children, KindMethod, "OK_M")

	unchained := Parse("REPORT zrep_u.\nTYPES BEGIN OF ty_a.\n  TYPES f1 TYPE i.\nTYPES END OF ty_a.\nDATA BEGIN OF gs_row.\n  DATA col1 TYPE i.\nDATA END OF gs_row.\nCONSTANTS BEGIN OF gc_cfg.\n  CONSTANTS key TYPE string VALUE 'k'.\nCONSTANTS END OF gc_cfg.", Options{ObjectType: "PROG"})
	if mustNode(t, unchained.Nodes, KindType, "TY_A").EndLine != 4 || mustNode(t, unchained.Nodes, KindVariable, "GS_ROW").EndLine != 7 || mustNode(t, unchained.Nodes, KindConstant, "GC_CFG").EndLine != 10 {
		t.Fatalf("unchained spans wrong: %+v", unchained.Nodes)
	}
	for _, leaked := range [][2]string{{KindType, "F1"}, {KindVariable, "COL1"}, {KindConstant, "KEY"}} {
		if _, ok := findNode(unchained.Nodes, leaked[0], leaked[1]); ok {
			t.Errorf("unchained field %v leaked", leaked)
		}
	}
	enumCls := mustNode(t, Parse("CLASS zcl_e DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    TYPES:\n      BEGIN OF ENUM ty_state,\n        s_init,\n      END OF ENUM ty_state.\n    DATA: mv_a TYPE i, mv_b TYPE string.\n    CONSTANTS: gc_x TYPE i VALUE 1, BEGIN OF gc_s, f1 TYPE i VALUE 1, END OF gc_s.\nENDCLASS.", Options{ObjectType: "CLAS"}).Nodes, KindClass, "ZCL_E")
	mustNode(t, enumCls.Children, KindType, "TY_STATE")
	mustNode(t, enumCls.Children, KindAttribute, "MV_A")
	mustNode(t, enumCls.Children, KindConstant, "GC_S")
	if _, ok := findNode(enumCls.Children, KindType, "S_INIT"); ok {
		t.Fatalf("enum member S_INIT leaked")
	}
	if _, ok := findNode(enumCls.Children, KindConstant, "F1"); ok {
		t.Fatalf("struct constant F1 leaked")
	}
}

func TestParseCachedIsolationAndConcurrency(t *testing.T) {
	t.Parallel()
	crlf := "* Comment\r\nCLASS zcl_crlf DEFINITION PUBLIC.\r\n  PUBLIC SECTION.\r\n    METHODS ping.\r\nENDCLASS.\r\n"
	first := ParseCached(crlf, Options{ObjectType: "CLAS", ObjectName: "ZCL_CRLF"})
	mustNode(t, mustNode(t, first.Nodes, KindClass, "ZCL_CRLF").Children, KindMethod, "PING")
	first.Nodes[0].Name = "MUTATED"
	mustNode(t, ParseCached(crlf, Options{ObjectType: "CLAS", ObjectName: "ZCL_CRLF"}).Nodes, KindClass, "ZCL_CRLF")

	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if r := ParseCached(fmt.Sprintf("REPORT zrep_%d.\nFORM run_%d.\n  RETURN.\nENDFORM.\n", idx, idx), Options{ObjectType: "PROG"}); len(r.Nodes) == 0 {
				t.Errorf("concurrent parse %d empty", idx)
			}
		}(i)
	}
	wg.Wait()
}

func TestBuildSourceSlicesBatchAndCompact(t *testing.T) {
	t.Parallel()
	largeSrc := buildLargeClassFixture(100)
	opts := Options{Filename: "zcl_order_service.clas.abap"}

	res, err := BuildSourceSlices(largeSrc, opts, SliceOptions{Symbol: "step_050", IncludeContext: true})
	if err != nil || res.ContextNeighbors == nil || *res.ContextNeighbors != DefaultContextNeighbors || res.TotalLines < 1500 || !strings.Contains(res.Source, "* --- lines ") {
		t.Fatalf("step_050 slice failed: err=%v total=%d", err, res.TotalLines)
	}
	assertNoDupLines(t, res.Slices)
	byRole := map[string][]string{}
	for _, s := range res.Slices {
		byRole[s.Role] = append(byRole[s.Role], s.Name)
	}
	if len(byRole[RoleHeader]) == 0 || len(byRole[RoleDeclaration]) == 0 || strings.Join(byRole[RoleDefinition], ",") != "STEP_050" || strings.Join(byRole[RoleTarget], ",") != "STEP_050" || strings.Join(byRole[RoleNeighborPrev], ",") != "STEP_049" || strings.Join(byRole[RoleNeighborNext], ",") != "STEP_051" {
		t.Fatalf("unexpected context roles: %+v", byRole)
	}
	zero, two := 0, 2
	if r0, err := BuildSourceSlices(largeSrc, opts, SliceOptions{Symbol: "STEP_050", IncludeContext: true, ContextNeighbors: &zero}); err != nil || slices.ContainsFunc(r0.Slices, func(s SourceSlice) bool { return s.Role == RoleNeighborPrev || s.Role == RoleNeighborNext }) {
		t.Fatalf("neighbors=0 failed: %v", err)
	}
	r2, err := BuildSourceSlices(largeSrc, opts, SliceOptions{Symbol: "STEP_050", IncludeContext: true, ContextNeighbors: &two})
	if err != nil {
		t.Fatalf("neighbors=2: %v", err)
	}
	assertNoDupLines(t, r2.Slices)
	var prevN, nextN []string
	for _, s := range r2.Slices {
		if s.Role == RoleNeighborPrev {
			prevN = append(prevN, s.Name)
		} else if s.Role == RoleNeighborNext {
			nextN = append(nextN, s.Name)
		}
	}
	if strings.Join(prevN, ",") != "STEP_048,STEP_049" || strings.Join(nextN, ",") != "STEP_051,STEP_052" {
		t.Fatalf("neighbors=2 got prev=%v next=%v", prevN, nextN)
	}

	smallSrc := buildLargeClassFixture(5)
	for _, tc := range [][3]string{
		{"PUBLIC_SECTION", "PUBLIC SECTION.", SectionPublic}, {"PROTECTED_SECTION", "PROTECTED SECTION.", SectionProtected},
		{"PRIVATE_SECTION", "PRIVATE SECTION.", SectionPrivate}, {"TYPES", "BEGIN OF ty_order_item", SectionDeclaration},
		{"ATTRIBUTES", "mv_mode TYPE char1", SectionDeclaration}, {"CONSTANTS", "gc_status_open", SectionDeclaration},
		{"zif_order_api~process", "METHOD zif_order_api~process.", SectionMethodImpl},
		{"lcl_helper~compute", "rv_y = iv_x + 1.", SectionMethodImpl},
		{"LCL_HELPER", "CLASS lcl_helper IMPLEMENTATION.", SectionClassImplementation},
	} {
		got, err := BuildSourceSlices(smallSrc, opts, SliceOptions{Symbol: tc[0]})
		if err != nil || !strings.Contains(got.Source, tc[1]) || !slices.ContainsFunc(got.Slices, func(s SourceSlice) bool { return s.Kind == tc[2] }) {
			t.Errorf("symbol %q failed: err=%v", tc[0], err)
		}
		assertNoDupLines(t, got.Slices)
	}
	if _, err := BuildSourceSlices(smallSrc, opts, SliceOptions{Symbol: "DOES_NOT_EXIST"}); err == nil || !strings.Contains(err.Error(), "available symbols") {
		t.Fatalf("expected hints error, got: %v", err)
	}

	// Bare CR + mixed visibility
	crGot, err := BuildSourceSlices(strings.ReplaceAll(smallSrc, "\n", "\r"), Options{ObjectType: "CLASS", ObjectName: "ZCL_ORDER_SERVICE"}, SliceOptions{Symbol: "reset_cache", IncludeContext: true})
	if err != nil || !strings.Contains(crGot.Source, "CLEAR mt_cache.") || slices.ContainsFunc(crGot.Slices, func(s SourceSlice) bool {
		return s.Role == RoleDeclaration && strings.Contains(s.Source, "gc_status_open") && s.Visibility == VisibilityPrivate
	}) {
		t.Fatalf("bare CR / mixed vis failed: err=%v", err)
	}

	// Report & FM slicing
	repSrc := "REPORT zrep_demo.\nTYPES: BEGIN OF ty_row, id TYPE i, END OF ty_row.\nDATA gt_rows TYPE STANDARD TABLE OF ty_row.\nSTART-OF-SELECTION.\n  PERFORM load_rows.\nFORM load_rows.\n  RETURN.\nENDFORM.\nFORM save_rows.\n  DELETE ADJACENT DUPLICATES FROM gt_rows.\nENDFORM.\nFORM cleanup.\n  CLEAR gt_rows.\nENDFORM."
	repGot, err := BuildSourceSlices(repSrc, Options{Filename: "zrep_demo.prog.abap"}, SliceOptions{Symbol: "SAVE_ROWS", IncludeContext: true})
	if err != nil || !strings.Contains(repGot.Source, "REPORT zrep_demo.") || !strings.Contains(repGot.Source, "FORM load_rows.") || !strings.Contains(repGot.Source, "FORM cleanup.") {
		t.Fatalf("report slice failed: err=%v", err)
	}
	assertNoDupLines(t, repGot.Slices)
	if evGot, err := BuildSourceSlices(repSrc, Options{ObjectType: "REPORT", ObjectName: "ZREP_DEMO"}, SliceOptions{Symbol: "START-OF-SELECTION"}); err != nil || !strings.Contains(evGot.Source, "PERFORM load_rows.") {
		t.Fatalf("event slice failed: %v", err)
	}
	if fmGot, err := BuildSourceSlices("FUNCTION z_calc_price.\n  ev_price = iv_qty * iv_unit.\nENDFUNCTION.", Options{ObjectType: "FUNCTION", ObjectName: "Z_CALC_PRICE"}, SliceOptions{Symbol: "Z_CALC_PRICE", IncludeContext: true}); err != nil || !strings.Contains(fmGot.Source, "ev_price = iv_qty * iv_unit.") {
		t.Fatalf("FM slice failed: %v", err)
	}

	// Batch & Compact helpers
	batch := BuildBatchMethodSlices(buildLargeClassFixture(10), Options{ObjectType: "CLASS", ObjectName: "ZCL_ORDER_SERVICE"}, []string{"STEP_005", "STEP_006", "MISSING_M"}, true, nil)
	if len(batch.Items) != 3 || batch.Items[0].Err != nil || batch.Items[1].Err != nil || batch.Items[2].Err == nil || !strings.Contains(batch.Source, "METHOD step_005.") || !strings.Contains(batch.Source, "METHOD step_006.") {
		t.Fatalf("batch slices mismatch: %+v", batch.Items)
	}
	assertNoDupLines(t, batch.Slices)

	parsed := Parse(buildLargeClassFixture(3), opts)
	if cn, cs := CompactNodes(parsed.Nodes), CompactSections(parsed.Sections); len(cn) == 0 || len(cs) == 0 || cn[0].Name != "ZCL_ORDER_SERVICE" || len(CompactNodes(nil)) != 0 || len(CompactSections(nil)) != 0 {
		t.Fatalf("compact helpers mismatch")
	}
}

func BenchmarkParseLargeClass1800Lines(b *testing.B) {
	src, opts := buildLargeClassFixture(115), Options{Filename: "zcl_order_service.clas.abap", ObjectType: "CLAS", ObjectName: "ZCL_ORDER_SERVICE"}
	if warm := Parse(src, opts); len(warm.Nodes) == 0 || len(warm.Nodes[0].Children) < 115 {
		b.Fatalf("unexpected warmup result")
	}
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if len(Parse(src, opts).Nodes) == 0 {
			b.Fatal("empty result")
		}
	}
}

func BenchmarkParseCachedLargeClass1800Lines(b *testing.B) {
	src, opts := buildLargeClassFixture(115), Options{Filename: "zcl_order_service.clas.abap", ObjectType: "CLAS", ObjectName: "ZCL_ORDER_SERVICE"}
	_ = ParseCached(src, opts)
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if len(ParseCached(src, opts).Nodes) == 0 {
			b.Fatal("empty result")
		}
	}
}
