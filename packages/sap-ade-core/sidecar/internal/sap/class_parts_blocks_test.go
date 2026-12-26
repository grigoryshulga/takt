package sap

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestClassPartReadWriteAnd404Semantics(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	defLines := []string{"TYPES ty_x TYPE i."}
	f.sources["CLASS/ZCL_PARTS/part/locals_def"] = defLines
	var gateway404 atomic.Bool
	f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
		if gateway404.Load() && strings.Contains(r.URL.Path, "/part/") {
			writeJSON(w, 404, Object{"title": "Route not found"})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// Existing part
	got := mustCallOK(t, wf, "sap_read_class_part", map[string]any{"name": "ZCL_PARTS", "part": "locals_def"})
	if !boolean(got, "exists") || str(got, "etag") != testETag(defLines) {
		t.Fatalf("unexpected class part read: %#v", got)
	}
	// Absent part returns structured HTTP_404 with exists:false & sapObjectAbsent:true
	abs := mustCallErr(t, wf, "sap_read_class_part", map[string]any{"name": "ZCL_PARTS", "part": "macros"}, "HTTP_404")
	if !boolean(abs, "sapObjectAbsent") || abs["exists"] != false {
		t.Fatalf("expected absent class part error: %#v", abs)
	}
	// Non-absent 404 maps to GATEWAY_404
	gateway404.Store(true)
	mustCallErr(t, wf, "sap_read_class_part", map[string]any{"name": "ZCL_PARTS", "part": "macros"}, "GATEWAY_404")
	gateway404.Store(false)

	// Write existing part & stale ETag rejection
	newDef := []string{"TYPES ty_x TYPE string."}
	mustCallErr(t, wf, "sap_write_class_part", map[string]any{"name": "ZCL_PARTS", "part": "locals_def", "lines": newDef, "transport": testTransport, "expectedEtag": testETag([]string{"stale"})}, "STALE_SOURCE")
	wRes := mustCallOK(t, wf, "sap_write_class_part", map[string]any{"name": "ZCL_PARTS", "part": "locals_def", "lines": newDef, "transport": testTransport, "expectedEtag": testETag(defLines)})
	if !boolean(wRes, "sourceVerified") || str(wRes, "etag") != testETag(newDef) {
		t.Fatalf("unexpected write_class_part: %#v", wRes)
	}
	// Write comment-only absent part -> NO_CODE readback accepted when GET returns absent
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_PARTS/part/testclasses" {
			ls := extractStringSlice(body["lines"])
			f.recordCTS(classPartKeys["testclasses"])
			writeJSON(w, 200, Object{"name": "ZCL_PARTS", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": testETag(ls)})
			return true
		}
		return false
	}
	ccauRes := mustCallOK(t, wf, "sap_write_class_part", map[string]any{"name": "ZCL_PARTS", "part": "testclasses", "lines": []string{"* no test code"}, "transport": testTransport})
	if !strings.Contains(str(ccauRes, "warning"), "activation") {
		t.Fatalf("expected CCAU no-activation warning: %#v", ccauRes)
	}
}

func TestClassBlocksPreviewWriteAndAtomicUpgrade(t *testing.T) {
	t.Parallel()
	oldClass := []string{
		"CLASS zcl_blk DEFINITION PUBLIC CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run.",
		"ENDCLASS.",
		"CLASS zcl_blk IMPLEMENTATION.",
		"  METHOD run.",
		"    WRITE 'v1'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newClass := []string{
		"CLASS zcl_blk DEFINITION PUBLIC CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run.",
		"ENDCLASS.",
		"CLASS zcl_blk IMPLEMENTATION.",
		"  METHOD run.",
		"    WRITE 'v2'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	oldMethod := []string{"METHOD run.", "  WRITE 'v1'.", "ENDMETHOD."}
	newMethod := []string{"METHOD run.", "  WRITE 'v2'.", "ENDMETHOD."}
	oldCCAU := []string{"CLASS ltc_a DEFINITION FOR TESTING.", "ENDCLASS."}
	newCCAU := []string{"CLASS ltc_a DEFINITION FOR TESTING.", "  PRIVATE SECTION.", "    METHODS t FOR TESTING.", "ENDCLASS."}

	f := newFakeSAP()
	f.sources["CLASS/ZCL_BLK"] = oldClass
	f.sources["CLASS/ZCL_BLK/method/RUN"] = oldMethod
	f.sources["CLASS/ZCL_BLK/part/testclasses"] = oldCCAU
	var blocksCalls atomic.Int32
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "OPTIONS" && r.URL.Path == "/api/ide/source/CLASS/ZCL_BLK/blocks" {
			w.Header().Set("Allow", "PUT, OPTIONS")
			w.WriteHeader(200)
			return true
		}
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_BLK/blocks" {
			blocksCalls.Add(1)
			f.mu.Lock()
			f.sources["CLASS/ZCL_BLK"] = newClass
			f.sources["CLASS/ZCL_BLK/method/RUN"] = newMethod
			f.sources["CLASS/ZCL_BLK/part/testclasses"] = newCCAU
			f.ctsEntries = append(f.ctsEntries,
				Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "METH RUN"},
				Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CINC CCAU"},
			)
			f.mu.Unlock()
			writeJSON(w, 200, Object{
				"name": "ZCL_BLK", "status": "CLASS_BLOCKS_WRITTEN", "etag": testETag(newClass),
				"parts":      Object{"testclasses": testETag(newCCAU)},
				"activation": Object{"name": "ZCL_BLK", "status": "ALREADY_ACTIVE", "errors": []any{}},
				"check":      Object{"program": "ZCL_BLK", "subrc": float64(0), "status": "OK", "checkedSource": "REPOSITORY", "errors": []any{}, "warnings": []any{}},
			})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// Preview class blocks
	prev := mustCallOK(t, wf, "sap_preview_class_blocks", map[string]any{
		"name": "ZCL_BLK", "transport": testTransport,
		"methods": []any{Object{"method": "RUN", "lines": newMethod, "expectedEtag": testETag(oldMethod)}},
		"parts":   []any{Object{"part": "testclasses", "lines": newCCAU, "expectedEtag": testETag(oldCCAU)}},
	})
	if !boolean(prev, "changed") || str(prev, "ctsScope") != "granular" {
		t.Fatalf("unexpected blocks preview: %#v", prev)
	}

	// WriteSource with changed MAIN + changed classParts auto-upgrades to atomic /blocks!
	res := mustCallOK(t, wf, "sap_write_source", map[string]any{
		"type": "CLASS", "name": "ZCL_BLK", "source": strings.Join(newClass, "\n"),
		"expectedEtag": testETag(oldClass), "transport": testTransport,
		"classParts": Object{"testclasses": newCCAU},
	})
	if blocksCalls.Load() != 1 || !boolean(res, "atomicBlocks") || !boolean(res, "sourceVerified") {
		t.Fatalf("expected atomic /blocks auto-upgrade: calls=%d res=%#v", blocksCalls.Load(), res)
	}

	// Reject classParts on non-CLASS target fail-closed
	mustCallErr(t, wf, "sap_write_source", map[string]any{
		"type": "REPORT", "name": "Z_REP", "source": "REPORT z_rep.", "expectedEtag": "new",
		"packageName": "$TMP", "classParts": Object{"testclasses": newCCAU},
	}, "INVALID_ARGUMENTS")
}

func TestWriteSourceClassPartsUnchangedMainBridgeAndRollback(t *testing.T) {
	t.Parallel()
	// 1. Unchanged MAIN still writes changed classParts & verifies CINC CTS membership.
	t.Run("unchanged_main_writes_parts", func(t *testing.T) {
		cls := []string{"CLASS zcl_p DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_p IMPLEMENTATION.", "ENDCLASS."}
		ccdef := []string{"TYPES ty_a TYPE i."}
		f := newFakeSAP()
		f.sources["CLASS/ZCL_P"] = cls
		wf, _ := newTestWF(t, f, true)
		res := mustCallOK(t, wf, "sap_write_source", map[string]any{
			"type": "CLASS", "name": "ZCL_P", "source": strings.Join(cls, "\n"),
			"expectedEtag": testETag(cls), "transport": testTransport,
			"classParts": Object{"locals_def": ccdef},
		})
		if !boolean(res, "mutationPerformed") || !boolean(res, "transportVerified") || len(list(res, "writtenClassParts")) != 1 {
			t.Fatalf("expected parts written on unchanged main: %#v", res)
		}
	})

	// 2. Mutual activation deadlock between MAIN and CCAU (blocks unsupported) -> temporary CCAU stub bridge -> MAIN -> final CCAU!
	t.Run("ccau_bridge_recovery_and_rollback", func(t *testing.T) {
		oldMain := []string{"CLASS zcl_br DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS m1.", "ENDCLASS.", "CLASS zcl_br IMPLEMENTATION.", "  METHOD m1.", "  ENDMETHOD.", "ENDCLASS."}
		newMain := []string{"CLASS zcl_br DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS m2.", "ENDCLASS.", "CLASS zcl_br IMPLEMENTATION.", "  METHOD m2.", "  ENDMETHOD.", "ENDCLASS."}
		oldCCAU := []string{"CLASS ltc_t DEFINITION FOR TESTING.", "  PRIVATE SECTION.", "    METHODS t FOR TESTING.", "ENDCLASS.", "CLASS ltc_t IMPLEMENTATION.", "  METHOD t.", "    zcl_br=>m1( ).", "  ENDMETHOD.", "ENDCLASS."}
		newCCAU := []string{"CLASS ltc_t DEFINITION FOR TESTING.", "  PRIVATE SECTION.", "    METHODS t FOR TESTING.", "ENDCLASS.", "CLASS ltc_t IMPLEMENTATION.", "  METHOD t.", "    zcl_br=>m2( ).", "  ENDMETHOD.", "ENDCLASS."}

		for _, failMainDuringBridge := range []bool{false, true} {
			name := condStr(failMainDuringBridge, "rollback_on_main_fail", "bridge_succeeds")
			t.Run(name, func(t *testing.T) {
				f := newFakeSAP()
				f.sources["CLASS/ZCL_BR"] = oldMain
				f.sources["CLASS/ZCL_BR/part/testclasses"] = oldCCAU
				var stubWritten, rolledBack atomic.Bool
				f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
					if r.Method == "OPTIONS" && strings.HasSuffix(r.URL.Path, "/blocks") {
						w.Header().Set("Allow", "GET")
						w.WriteHeader(405)
						return true
					}
					if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_BR" {
						if !stubWritten.Load() {
							writeJSON(w, 409, Object{"title": "Activation failed", "detail": "CCAU testclasses references m1"})
							return true
						}
						if failMainDuringBridge {
							writeJSON(w, 500, Object{"detail": "backend crash during bridge"})
							return true
						}
						f.mu.Lock()
						f.sources["CLASS/ZCL_BR"] = newMain
						f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
						f.mu.Unlock()
						writeJSON(w, 200, Object{"status": "WRITTEN_ACTIVE", "etag": testETag(newMain)})
						return true
					}
					if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_BR/part/testclasses" {
						ls := extractStringSlice(body["lines"])
						if len(ls) == 1 && strings.HasPrefix(ls[0], "* temporary bridge") {
							stubWritten.Store(true)
						} else if strings.Contains(strings.Join(ls, "\n"), "m1( )") && stubWritten.Load() {
							rolledBack.Store(true)
						}
						// Reject final CCAU while oldMain is still active (mutual deadlock before bridge stub)
						if !stubWritten.Load() && strings.Contains(strings.Join(ls, "\n"), "m2( )") {
							writeJSON(w, 409, Object{"title": "Activation failed", "detail": "m2 does not exist"})
							return true
						}
						f.mu.Lock()
						f.sources["CLASS/ZCL_BR/part/testclasses"] = ls
						f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CINC CCAU"})
						f.mu.Unlock()
						writeJSON(w, 200, Object{"name": "ZCL_BR", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": testETag(ls), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
						return true
					}
					return false
				}
				wf, _ := newTestWF(t, f, true)
				args := map[string]any{
					"type": "CLASS", "name": "ZCL_BR", "source": strings.Join(newMain, "\n"),
					"expectedEtag": testETag(oldMain), "transport": testTransport,
					"classParts": Object{"testclasses": newCCAU},
				}
				if failMainDuringBridge {
					errRes := mustCallErr(t, wf, "sap_write_source", args, "HTTP_500")
					if !rolledBack.Load() || !boolean(obj(errRes, "bridgeRollback"), "restored") {
						t.Fatalf("expected CCAU rollback restored=true: %#v", errRes)
					}
				} else {
					res := mustCallOK(t, wf, "sap_write_source", args)
					if !boolean(res, "classPartBridgeUsed") || !stubWritten.Load() {
						t.Fatalf("expected classPartBridgeUsed=true: %#v", res)
					}
				}
			})
		}
	})
}
