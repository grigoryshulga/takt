package sap

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDDICPreviewWriteDeleteMaintenanceDialogAndStructurePatch(t *testing.T) {
	t.Parallel()
	oldHash := testHash("tabl-v1")
	newHash := testHash("tabl-v2")
	f := newFakeSAP()
	f.ddic["TABL/ZTEST_TAB"] = Object{
		"name": "ZTEST_TAB", "type": "TABL", "packageName": "ZPKG", "hash": oldHash,
		"tables": Object{
			"DD02V": []any{Object{"TABNAME": "ZTEST_TAB", "TABCLASS": "TRANSP"}},
			"DD03P": []any{Object{"FIELDNAME": "MANDT"}, Object{"FIELDNAME": "OLD_COL"}},
		},
	}
	var readbackCalls atomic.Int32
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		switch {
		case r.Method == "PUT" && r.URL.Path == "/api/ide/ddic/TABL/ZTEST_TAB":
			f.mu.Lock()
			f.ddic["TABL/ZTEST_TAB"] = Object{"name": "ZTEST_TAB", "type": "TABL", "packageName": "ZPKG", "hash": strings.ToUpper(newHash), "tables": body["tables"]}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			resp := Object{"name": "ZTEST_TAB", "type": "TABL", "operation": "updated", "packageName": "ZPKG", "request": testTransport, "task": testTask, "activationRc": float64(0), "object": Object{"name": "ZTEST_TAB", "type": "TABL", "hash": newHash}}
			if body["maintenanceDialog"] != nil {
				resp["maintenanceDialog"] = Object{"functionGroup": "ZFG_TAB", "transportObject": "ZTEST_TABS"}
			}
			writeJSON(w, 200, resp)
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/ddic/TABL/ZTEST_TAB":
			// First post-write readback returns stale hash to test retry + case-insensitive ETag match
			if readbackCalls.Add(1) == 3 {
				writeJSON(w, 200, Object{"name": "ZTEST_TAB", "type": "TABL", "packageName": "ZPKG", "hash": oldHash, "tables": Object{"DD02V": []any{Object{"TABCLASS": "TRANSP"}}}})
				return true
			}
			return false
		case r.Method == "DELETE" && r.URL.Path == "/api/ide/ddic/TABL/ZTEST_TAB":
			f.mu.Lock()
			delete(f.ddic, "TABL/ZTEST_TAB")
			f.mu.Unlock()
			writeJSON(w, 200, Object{"type": "TABL", "name": "ZTEST_TAB", "operation": "deleted", "packageName": "ZPKG", "request": testTransport, "task": testTask, "log": []any{}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// Preview reports removed table fields; secondary index modification rejected
	newTables := map[string]any{
		"DD02V": []any{Object{"TABNAME": "ZTEST_TAB", "TABCLASS": "TRANSP"}},
		"DD03P": []any{Object{"FIELDNAME": "MANDT"}},
	}
	prev := mustCallOK(t, wf, "sap_preview_ddic", map[string]any{"type": "TABL", "name": "ZTEST_TAB", "expectedEtag": hashETag(oldHash), "transport": testTransport, "tables": newTables})
	if len(list(prev, "removedTableFields")) != 1 || str(prev, "warning") == "" {
		t.Fatalf("expected removedTableFields warning: %#v", prev)
	}
	idxTables := map[string]any{"DD02V": newTables["DD02V"], "DD03P": newTables["DD03P"], "DD12V": []any{Object{"INDEXNAME": "Z01"}}}
	mustCallErr(t, wf, "sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTEST_TAB", "expectedEtag": hashETag(oldHash), "transport": testTransport, "tables": idxTables}, "INVALID_DDIC_DEFINITION")

	// Write with maintenanceDialog + readback retry + case-insensitive ETag
	wRes := mustCallOK(t, wf, "sap_write_ddic", map[string]any{
		"type": "TABL", "name": "ZTEST_TAB", "expectedEtag": hashETag(oldHash), "transport": testTransport,
		"tables": newTables, "maintenanceDialog": Object{"functionGroup": "ZFG_TAB", "authorizationGroup": "&NC&"},
	})
	if !boolean(wRes, "definitionVerified") || wRes["maintenanceDialog"] == nil || readbackCalls.Load() < 4 {
		t.Fatalf("unexpected write_ddic result: reads=%d res=%#v", readbackCalls.Load(), wRes)
	}

	// Delete DDIC with absence readback
	dRes := mustCallOK(t, wf, "sap_delete_ddic", map[string]any{"type": "TABL", "name": "ZTEST_TAB", "expectedEtag": hashETag(newHash), "transport": testTransport})
	if !boolean(dRes, "deleted") {
		t.Fatalf("unexpected delete_ddic: %#v", dRes)
	}

	// Structure patch (ADD/MODIFY/REMOVE)
	sHash1, sHash2 := testHash("str1"), testHash("str2")
	f.structures["ZTEST_STRUC"] = Object{
		"name": "ZTEST_STRUC", "packageName": "ZPKG", "hash": sHash1, "tableClass": "INTTAB", "inactiveVersion": false,
		"components": []any{Object{"kind": "dataElement", "name": "F1", "type": "MANDT"}},
	}
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "PATCH" && r.URL.Path == "/api/ide/structures/ZTEST_STRUC" {
			after := Object{
				"name": "ZTEST_STRUC", "packageName": "ZPKG", "hash": sHash2, "tableClass": "INTTAB", "inactiveVersion": false,
				"components": []any{Object{"kind": "dataElement", "name": "F1", "type": "MANDT"}, Object{"kind": "builtIn", "name": "F2", "dataType": "CHAR"}},
			}
			f.mu.Lock()
			f.structures["ZTEST_STRUC"] = after
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"structureName": "ZTEST_STRUC", "operation": "updated", "packageName": "ZPKG", "request": testTransport, "task": testTask, "activationRc": float64(0), "activationLog": []any{}, "structure": after, "hash": sHash2})
			return true
		}
		return false
	}
	ops := []any{Object{"op": "ADD", "after": "F1", "component": Object{"kind": "builtIn", "name": "F2", "dataType": "CHAR"}}}
	mustCallOK(t, wf, "sap_preview_structure_patch", map[string]any{"name": "ZTEST_STRUC", "expectedEtag": hashETag(sHash1), "transport": testTransport, "operations": ops})
	pRes := mustCallOK(t, wf, "sap_patch_structure", map[string]any{"name": "ZTEST_STRUC", "expectedEtag": hashETag(sHash1), "transport": testTransport, "operations": ops})
	if str(pRes, "status") != "UPDATED" || str(pRes, "etag") != hashETag(sHash2) {
		t.Fatalf("unexpected patch_structure: %#v", pRes)
	}
}

func TestMSAGAndENHOLifecycleAndConstraints(t *testing.T) {
	t.Parallel()
	// MSAGTablesMatch normalization invariant
	if !MSAGTablesMatch("ZMSG",
		map[string]any{"T100A": []any{Object{"ARBGB": "ZMSG", "MASTERLANG": "E", "STEXT": "Desc"}}, "T100": []any{Object{"MSGNR": "001", "TEXT": "Hi", "SPRSL": "E", "ARBGB": "ZMSG"}}},
		map[string]any{"T100A": []any{Object{"STEXT": "Desc  "}}, "T100": []any{Object{"MSGNR": "1", "TEXT": "Hi "}}},
	) {
		t.Fatal("expected MSAGTablesMatch true for canonically equivalent tables")
	}

	f := newFakeSAP()
	hENHO := testHash("enho-v1")
	f.pkg = ""
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "POST" && r.URL.Path == "/api/ide/ddic/ENHO/Z_ENH_1" {
			f.mu.Lock()
			f.pkg = "ZPKG"
			f.ddic["ENHO/Z_ENH_1"] = Object{"name": "Z_ENH_1", "type": "ENHO", "packageName": "ZPKG", "hash": hENHO, "inactiveVersion": true, "tables": body["tables"]}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			// Code 50 inactive save
			writeJSON(w, 200, Object{"name": "Z_ENH_1", "type": "ENHO", "operation": "created", "packageName": "ZPKG", "request": testTransport, "task": testTask, "activationRc": float64(50), "hash": hENHO, "warnings": []string{"Saved inactive"}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// ENHO HOOK_IMPL rejected before write
	mustCallErr(t, wf, "sap_write_ddic", map[string]any{
		"type": "ENHO", "name": "Z_ENH_1", "expectedEtag": "new", "packageName": "ZPKG", "transport": testTransport,
		"tables": Object{"ENHO": []any{Object{"TOOL": "HOOK_IMPL", "SPOT_NAME": "SPOT1"}}},
	}, "INVALID_DDIC_DEFINITION")

	// ENHO BADI_IMPL create with activationRc=50 succeeds with inactiveVersionWarning
	enhoRes := mustCallOK(t, wf, "sap_write_ddic", map[string]any{
		"type": "ENHO", "name": "Z_ENH_1", "expectedEtag": "new", "packageName": "ZPKG", "transport": testTransport,
		"tables": Object{
			"ENHO":               []any{Object{"TOOL": "BADI_IMPL", "SPOT_NAME": "ZSPOT"}},
			"ENH_BADI_IMPL_DATA": []any{Object{"IMPL_NAME": "Z_IMPL1", "BADI_NAME": "ZBADI", "IMPL_CLASS": "ZCL_IMPL", "ACTIVE": "X"}},
		},
	})
	if str(enhoRes, "state") != "INACTIVE" || !boolean(enhoRes, "inactiveVersionWarning") {
		t.Fatalf("expected ENHO inactive save warning: %#v", enhoRes)
	}
	// Changing SPOT_NAME on existing ENHO rejected
	mustCallErr(t, wf, "sap_write_ddic", map[string]any{
		"type": "ENHO", "name": "Z_ENH_1", "expectedEtag": hashETag(hENHO), "transport": testTransport,
		"tables": Object{
			"ENHO":               []any{Object{"TOOL": "BADI_IMPL", "SPOT_NAME": "ZOTHER"}},
			"ENH_BADI_IMPL_DATA": []any{Object{"IMPL_NAME": "Z_IMPL1", "BADI_NAME": "ZBADI", "IMPL_CLASS": "ZCL_IMPL", "ACTIVE": "X"}},
		},
	}, "INVALID_DDIC_DEFINITION")
}

func TestClassFunctionObjectPackageAndBridgeLifecycles(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	clsSrc := []string{"CLASS zcl_lc DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS m1.", "ENDCLASS.", "CLASS zcl_lc IMPLEMENTATION.", "  METHOD m1.", "  ENDMETHOD.", "ENDCLASS."}
	m1Body := []string{"METHOD m1.", "  WRITE 'm1'.", "ENDMETHOD."}
	f.sources["CLASS/ZCL_LC"] = clsSrc
	f.sources["CLASS/ZCL_LC/method/M1"] = m1Body
	f.overviews["ZCL_LC"] = Object{
		"name": "ZCL_LC", "objectType": "CLAS", "description": "Old",
		"methods":    []any{Object{"name": "M1", "exposure": "PUBLIC", "kind": "METHOD", "description": "OldM"}},
		"parameters": []any{Object{"method": "M1", "name": "IV_X", "description": "OldP"}},
	}
	f.packages["ZPKG2"] = Object{"DEVCLASS": "ZPKG2", "PARENTCL": "", "PDEVCLASS": "ZDEV"}
	f.funcGroups["ZFG_LC"] = Object{"functionGroup": "ZFG_LC", "shortText": "FG", "packageName": "ZPKG"}
	f.newModReq["ZFG_LC"] = Object{"functionGroup": "ZFG_LC", "failure": "", "holders": []any{}}
	f.missing = []any{Object{"name": "Z_MCP_NEW", "purpose": "new"}}

	clsAfterCreate := testETag([]string{"after-create"})
	clsAfterDel := testETag([]string{"after-del"})
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		p := r.URL.Path
		switch {
		case r.Method == "POST" && p == "/api/ide/class/ZCL_LC/texts":
			f.mu.Lock()
			f.overviews["ZCL_LC"] = Object{
				"name": "ZCL_LC", "objectType": "CLAS", "description": "NewDesc",
				"methods":    []any{Object{"name": "M1", "exposure": "PUBLIC", "kind": "METHOD", "description": "NewM"}},
				"parameters": []any{Object{"method": "M1", "name": "IV_X", "description": "NewP"}},
			}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_LC", "objectType": "CLAS"})
			return true
		case r.Method == "POST" && p == "/api/ide/classes/ZCL_LC/components":
			f.mu.Lock()
			f.sources["CLASS/ZCL_LC"] = []string{"after-create"}
			ov := f.overviews["ZCL_LC"]
			ov["methods"] = append(list(ov, "methods"), Object{"name": "M2", "exposure": "PUBLIC", "kind": "METHOD"})
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "METH M2"})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_LC=>M2", "status": "METHOD_CREATED", "etag": clsAfterCreate, "sourceVerified": true})
			return true
		case r.Method == "PUT" && p == "/api/ide/classes/ZCL_LC/components/M1/visibility":
			f.mu.Lock()
			f.overviews["ZCL_LC"]["methods"].([]any)[0].(Object)["exposure"] = "PRIVATE"
			f.ctsEntries = append(f.ctsEntries,
				Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CPUB"},
				Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CPRI"},
			)
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_LC=>M1", "status": "VISIBILITY_CHANGED", "etag": clsAfterCreate, "sourceVerified": true})
			return true
		case r.Method == "DELETE" && p == "/api/ide/classes/ZCL_LC/components/M2":
			f.mu.Lock()
			f.sources["CLASS/ZCL_LC"] = []string{"after-del"}
			f.overviews["ZCL_LC"]["methods"] = []any{f.overviews["ZCL_LC"]["methods"].([]any)[0]}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "METH M2"})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_LC=>M2", "status": "METHOD_DELETED", "etag": clsAfterDel, "sourceVerified": true})
			return true
		case r.Method == "POST" && p == "/api/ide/function-groups":
			fg := str(body, "functionGroup")
			f.mu.Lock()
			f.funcGroups[fg] = Object{"functionGroup": fg, "shortText": str(body, "shortText"), "packageName": str(body, "packageName")}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "FUGR"})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"functionGroup": fg, "packageName": str(body, "packageName"), "request": testTransport, "registrationCompleted": false})
			return true
		case r.Method == "POST" && p == "/api/ide/function-modules":
			fm := str(body, "functionName")
			f.mu.Lock()
			f.funcInactive[fm] = []string{"FUNCTION " + strings.ToLower(fm) + ".", "ENDFUNCTION."}
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "FUNC " + fm})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": fm, "status": "CREATED_INACTIVE", "etag": ""})
			return true
		case r.Method == "PUT" && p == "/api/ide/object/CLAS/ZCL_LC/package":
			f.mu.Lock()
			f.pkg = "ZPKG2"
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"type": "CLAS", "name": "ZCL_LC", "oldPackage": "ZPKG", "newPackage": "ZPKG2", "transport": testTransport})
			return true
		case r.Method == "DELETE" && p == "/api/ide/object/CLASS/ZCL_LC":
			f.mu.Lock()
			delete(f.sources, "CLASS/ZCL_LC")
			f.pkg = ""
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_LC", "status": "OBJECT_DELETED"})
			return true
		case r.Method == "POST" && p == "/api/ide/packages":
			f.mu.Lock()
			f.packages["ZNEWPKG"] = Object{"DEVCLASS": "ZNEWPKG", "PARENTCL": "ZPKG", "PDEVCLASS": "ZDEV"}
			f.mu.Unlock()
			writeJSON(w, 200, Object{"packageName": "ZNEWPKG", "status": "PACKAGE_CREATED"})
			return true
		case r.Method == "POST" && p == "/api/ide/bridge/install":
			f.mu.Lock()
			f.installed = append(f.installed, "Z_MCP_NEW")
			f.missing = []any{}
			f.mu.Unlock()
			writeJSON(w, 200, Object{"group": "ZMCP_BRIDGE", "installed": f.installed, "missing": []any{}, "capabilities": f.capabilities, "created": []string{"Z_MCP_NEW"}, "groupCreated": false})
			return true
		}
		return false
	}

	wf, _ := newTestWF(t, f, true)

	// Class texts, component create, visibility move, component delete
	mustCallOK(t, wf, "sap_write_class_texts", map[string]any{
		"name": "ZCL_LC", "transport": testTransport, "confirmation": "CONFIRM TEXTS ZCL_LC", "description": "NewDesc",
		"components": []any{Object{"kind": "METHOD", "name": "M1", "description": "NewM"}},
		"parameters": []any{Object{"method": "M1", "name": "IV_X", "description": "NewP"}},
	})
	mustCallOK(t, wf, "sap_create_class_component", map[string]any{
		"name": "ZCL_LC", "kind": "METHOD", "component": "M2", "visibility": "PUBLIC", "transport": testTransport, "expectedEtag": testETag(clsSrc),
	})
	mustCallOK(t, wf, "sap_move_method_visibility", map[string]any{
		"name": "ZCL_LC", "method": "M1", "visibility": "PRIVATE", "transport": testTransport, "expectedEtag": clsAfterCreate,
	})
	mustCallOK(t, wf, "sap_delete_class_component", map[string]any{
		"name": "ZCL_LC", "component": "M2", "transport": testTransport, "expectedEtag": clsAfterCreate,
	})

	// Function group & function module create + read + pre-check
	mustCallOK(t, wf, "sap_read_function_group", map[string]any{"functionGroup": "ZFG_LC"})
	mustCallOK(t, wf, "sap_check_new_fm_request", map[string]any{"functionGroup": "ZFG_LC"})
	mustCallOK(t, wf, "sap_create_function_group", map[string]any{"functionGroup": "ZFG_NEW", "shortText": "New FG", "packageName": "ZPKG", "transport": testTransport})
	// Hack: make fakeSAP report group ZFG_LC for Z_FM_NEW readback
	orig := f.onReq
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "GET" && r.URL.Path == "/api/ide/source/FUNCTION/Z_FM_NEW" {
			f.mu.Lock()
			ls := f.funcInactive["Z_FM_NEW"]
			f.mu.Unlock()
			if ls == nil {
				writeAbsent(w, "missing", "FUNCTION_NOT_FOUND")
				return true
			}
			writeJSON(w, 200, Object{"name": "Z_FM_NEW", "type": "FUNCTION", "group": "ZFG_LC", "lines": ls, "etag": testETag(ls), "function": Object{"state": "INACTIVE", "inactive": true}})
			return true
		}
		return orig(w, r, body)
	}
	mustCallOK(t, wf, "sap_create_function_module", map[string]any{
		"functionName": "Z_FM_NEW", "functionGroup": "ZFG_LC", "shortText": "FM", "transport": testTransport,
		"importing": []any{Object{"name": "IV_A", "type": "STRING"}},
	})

	// Move object package + Delete object + Create package + Install bridge
	mv := mustCallOK(t, wf, "sap_move_object_package", map[string]any{"type": "CLAS", "name": "ZCL_LC", "packageName": "ZPKG2", "transport": testTransport})
	if str(mv, "newPackage") != "ZPKG2" || !boolean(mv, "transportVerified") {
		t.Fatalf("unexpected move: %#v", mv)
	}
	del := mustCallOK(t, wf, "sap_delete_object", map[string]any{"type": "CLASS", "name": "ZCL_LC", "transport": testTransport})
	if !boolean(del, "deleted") {
		t.Fatalf("unexpected delete_object: %#v", del)
	}
	pkg := mustCallOK(t, wf, "sap_create_package", map[string]any{"packageName": "ZNEWPKG", "description": "New pkg", "superPackage": "ZPKG", "transport": testTransport, "transportLayer": "ZDEV"})
	if str(pkg, "status") != "PACKAGE_CREATED" {
		t.Fatalf("unexpected create_package: %#v", pkg)
	}
	br := mustCallOK(t, wf, "sap_install_bridge", map[string]any{"transport": testTransport, "confirmation": "CONFIRM INSTALL BRIDGE"})
	if str(br, "status") != "INSTALLED" {
		t.Fatalf("unexpected install_bridge: %#v", br)
	}
}
