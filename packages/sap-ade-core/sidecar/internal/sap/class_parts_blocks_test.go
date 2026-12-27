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

func TestWriteSourceCCAUBridgeAfter409InactiveRollbackETagShift(t *testing.T) {
	t.Parallel()
	oldMain := []string{
		"CLASS zcl_order_service DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS m1.",
		"ENDCLASS.",
		"CLASS zcl_order_service IMPLEMENTATION.",
		"  METHOD m1.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newMain := []string{
		"CLASS zcl_order_service DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS m2.",
		"ENDCLASS.",
		"CLASS zcl_order_service IMPLEMENTATION.",
		"  METHOD m2.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	oldCCAU := []string{
		"CLASS ltc_order_service DEFINITION FOR TESTING.",
		"  PRIVATE SECTION.",
		"    METHODS t FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltc_order_service IMPLEMENTATION.",
		"  METHOD t.",
		"    zcl_order_service=>m1( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newCCAU := []string{
		"CLASS ltc_order_service DEFINITION FOR TESTING.",
		"  PRIVATE SECTION.",
		"    METHODS t FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltc_order_service IMPLEMENTATION.",
		"  METHOD t.",
		"    zcl_order_service=>m2( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}

	const inactiveRollbackETag = `"etag-inactive-rollback-409"`
	f := newFakeSAP()
	f.sources["CLASS/ZCL_ORDER_SERVICE"] = oldMain
	f.sources["CLASS/ZCL_ORDER_SERVICE/part/testclasses"] = oldCCAU

	var rolledBackInactive, stubWritten, finalCCAUWritten atomic.Bool
	var bridgeMainIfMatch string
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "OPTIONS" && strings.HasSuffix(r.URL.Path, "/blocks") {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return true
		}
		if r.Method == "GET" && r.URL.Path == "/api/ide/source/CLASS/ZCL_ORDER_SERVICE" && rolledBackInactive.Load() {
			f.mu.Lock()
			ls := f.sources["CLASS/ZCL_ORDER_SERVICE"]
			f.mu.Unlock()
			et := inactiveRollbackETag
			if strings.Contains(strings.Join(ls, "\n"), "METHODS m2.") {
				et = testETag(ls)
			}
			writeJSON(w, 200, Object{"type": "CLASS", "name": "ZCL_ORDER_SERVICE", "lines": ls, "etag": et})
			return true
		}
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_ORDER_SERVICE" {
			if !stubWritten.Load() {
				// Simulate SAP REST rolling back MAIN as an inactive version with a NEW ETag.
				rolledBackInactive.Store(true)
				writeJSON(w, http.StatusConflict, Object{
					"title":  "SAP rejected the write",
					"detail": "Activation failed in ZCL_ORDER_SERVICE==========CCAU line 117; прежний исходник возвращён неактивной версией и не активирован",
				})
				return true
			}
			bridgeMainIfMatch = r.Header.Get("If-Match")
			if bridgeMainIfMatch != inactiveRollbackETag {
				writeJSON(w, http.StatusPreconditionFailed, Object{"title": "Version conflict", "detail": "stale etag " + bridgeMainIfMatch})
				return true
			}
			f.mu.Lock()
			f.sources["CLASS/ZCL_ORDER_SERVICE"] = newMain
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"status": "WRITTEN_ACTIVE", "etag": testETag(newMain), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
			return true
		}
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_ORDER_SERVICE/part/testclasses" {
			ls := extractStringSlice(body["lines"])
			if len(ls) == 1 && strings.HasPrefix(ls[0], "* temporary bridge") {
				stubWritten.Store(true)
			} else if !stubWritten.Load() && strings.Contains(strings.Join(ls, "\n"), "m2( )") {
				writeJSON(w, http.StatusConflict, Object{"title": "Activation failed", "detail": "m2 does not exist"})
				return true
			} else if strings.Contains(strings.Join(ls, "\n"), "m2( )") {
				finalCCAUWritten.Store(true)
			}
			f.mu.Lock()
			f.sources["CLASS/ZCL_ORDER_SERVICE/part/testclasses"] = ls
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CINC CCAU"})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "ZCL_ORDER_SERVICE", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": testETag(ls), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
			return true
		}
		return false
	}

	wf, _ := newTestWF(t, f, true)
	res := mustCallOK(t, wf, "sap_write_source", map[string]any{
		"type": "CLASS", "name": "ZCL_ORDER_SERVICE", "source": strings.Join(newMain, "\n"),
		"expectedEtag": testETag(oldMain), "transport": testTransport,
		"classParts": Object{"testclasses": newCCAU},
	})
	if !boolean(res, "classPartBridgeUsed") || !stubWritten.Load() || !finalCCAUWritten.Load() {
		t.Fatalf("expected CCAU bridge recovery after 409 inactive rollback ETag shift: stub=%v finalCCAU=%v res=%#v", stubWritten.Load(), finalCCAUWritten.Load(), res)
	}
	if bridgeMainIfMatch != inactiveRollbackETag {
		t.Fatalf("expected bridge MAIN PUT to use fresh rollback ETag %s, got %s", inactiveRollbackETag, bridgeMainIfMatch)
	}
}

func TestWriteSourceCCAUBridgeAllowedForAdditionalSkipReasons(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		reason string
		want   bool
	}{
		{"", false},
		{"no_part_changes", false},
		{"outside_changed", true},
		{"section_alignment_mismatch", true},
		{"method_alignment_mismatch", true},
		{"section_removed", true},
		{"parse_failed", true},
		{"section_read_failed", true},
		{"method_read_failed", true},
		{"section_block_invalid", true},
		{"method_block_invalid", true},
		{"part_block_invalid", true},
		{"method_set_changed", true},
		{"blocks_endpoint_unsupported", true},
		{"local_package", true},
	} {
		if got := isAutoBridgeAllowedSkipReason(tc.reason); got != tc.want {
			t.Fatalf("isAutoBridgeAllowedSkipReason(%q) = %v, want %v", tc.reason, got, tc.want)
		}
	}

	oldCCAU := []string{"CLASS ltc_sk DEFINITION FOR TESTING.", "  PRIVATE SECTION.", "    METHODS t FOR TESTING.", "ENDCLASS.", "CLASS ltc_sk IMPLEMENTATION.", "  METHOD t.", "    zcl_sk=>run( ).", "  ENDMETHOD.", "ENDCLASS."}
	newCCAU := []string{"CLASS ltc_sk DEFINITION FOR TESTING.", "  PRIVATE SECTION.", "    METHODS t FOR TESTING.", "ENDCLASS.", "CLASS ltc_sk IMPLEMENTATION.", "  METHOD t.", "    zcl_sk=>run( iv_x = 1 ).", "  ENDMETHOD.", "ENDCLASS."}

	cases := []struct {
		name            string
		oldMain         []string
		newMain         []string
		mismatchSection bool
	}{
		{
			name: "outside_changed",
			oldMain: []string{
				"* header v1",
				"CLASS zcl_sk DEFINITION PUBLIC.",
				"  PUBLIC SECTION.",
				"    CLASS-METHODS run.",
				"ENDCLASS.",
				"CLASS zcl_sk IMPLEMENTATION.",
				"  METHOD run.",
				"  ENDMETHOD.",
				"ENDCLASS.",
			},
			newMain: []string{
				"* header v2",
				"CLASS zcl_sk DEFINITION PUBLIC.",
				"  PUBLIC SECTION.",
				"    CLASS-METHODS run IMPORTING iv_x TYPE i.",
				"ENDCLASS.",
				"CLASS zcl_sk IMPLEMENTATION.",
				"  METHOD run.",
				"  ENDMETHOD.",
				"ENDCLASS.",
			},
		},
		{
			name: "section_alignment_mismatch",
			oldMain: []string{
				"CLASS zcl_sk DEFINITION PUBLIC.",
				"  PUBLIC SECTION.",
				"    CLASS-METHODS run.",
				"ENDCLASS.",
				"CLASS zcl_sk IMPLEMENTATION.",
				"  METHOD run.",
				"  ENDMETHOD.",
				"ENDCLASS.",
			},
			newMain: []string{
				"CLASS zcl_sk DEFINITION PUBLIC.",
				"  PUBLIC SECTION.",
				"    CLASS-METHODS run IMPORTING iv_x TYPE i.",
				"ENDCLASS.",
				"CLASS zcl_sk IMPLEMENTATION.",
				"  METHOD run.",
				"  ENDMETHOD.",
				"ENDCLASS.",
			},
			mismatchSection: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeSAP()
			f.sources["CLASS/ZCL_SK"] = tc.oldMain
			f.sources["CLASS/ZCL_SK/part/testclasses"] = oldCCAU
			if tc.mismatchSection {
				f.sources["CLASS/ZCL_SK/section/public"] = []string{"  PUBLIC SECTION.", "    CLASS-METHODS different_sig."}
			}
			var stubWritten atomic.Bool
			f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
				if r.Method == "OPTIONS" && strings.HasSuffix(r.URL.Path, "/blocks") {
					w.Header().Set("Allow", "PUT, OPTIONS")
					w.WriteHeader(200)
					return true
				}
				if r.Method == "GET" && r.URL.Path == "/api/ide/source/CLASS/ZCL_SK/section/public" && tc.mismatchSection {
					ls := f.sources["CLASS/ZCL_SK/section/public"]
					writeJSON(w, 200, Object{"type": "CLASS", "name": "ZCL_SK", "section": "PUBLIC", "lines": ls, "etag": testETag(ls)})
					return true
				}
				if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_SK" {
					if !stubWritten.Load() {
						writeJSON(w, http.StatusConflict, Object{"title": "SAP rejected the write", "detail": "ZCL_SK==========CCAU line 117: signature mismatch"})
						return true
					}
					f.mu.Lock()
					f.sources["CLASS/ZCL_SK"] = tc.newMain
					f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
					f.mu.Unlock()
					writeJSON(w, 200, Object{"status": "WRITTEN_ACTIVE", "etag": testETag(tc.newMain), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
					return true
				}
				if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_SK/part/testclasses" {
					ls := extractStringSlice(body["lines"])
					if len(ls) == 1 && strings.HasPrefix(ls[0], "* temporary bridge") {
						stubWritten.Store(true)
					} else if !stubWritten.Load() && strings.Contains(strings.Join(ls, "\n"), "iv_x = 1") {
						writeJSON(w, http.StatusConflict, Object{"title": "Activation failed", "detail": "iv_x does not exist"})
						return true
					}
					f.mu.Lock()
					f.sources["CLASS/ZCL_SK/part/testclasses"] = ls
					f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": "CINC CCAU"})
					f.mu.Unlock()
					writeJSON(w, 200, Object{"name": "ZCL_SK", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": testETag(ls), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
					return true
				}
				return false
			}
			wf, _ := newTestWF(t, f, true)
			res := mustCallOK(t, wf, "sap_write_source", map[string]any{
				"type": "CLASS", "name": "ZCL_SK", "source": strings.Join(tc.newMain, "\n"),
				"expectedEtag": testETag(tc.oldMain), "transport": testTransport,
				"classParts": Object{"testclasses": newCCAU},
			})
			if !boolean(res, "classPartBridgeUsed") || !stubWritten.Load() {
				t.Fatalf("expected CCAU bridge for skipReason=%s: res=%#v", tc.name, res)
			}
		})
	}
}

func TestWriteSourceCCAUBridgeRejectedBothPartsBroken(t *testing.T) {
	t.Parallel()
	oldMain := []string{
		"CLASS zcl_dbl DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS m1.",
		"ENDCLASS.",
		"CLASS zcl_dbl IMPLEMENTATION.",
		"  METHOD m1.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newMain := []string{
		"CLASS zcl_dbl DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS m2.",
		"ENDCLASS.",
		"CLASS zcl_dbl IMPLEMENTATION.",
		"  METHOD m2.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	oldCCAU := []string{
		"CLASS ltc_dbl DEFINITION FOR TESTING.",
		"  PRIVATE SECTION.",
		"    METHODS t FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltc_dbl IMPLEMENTATION.",
		"  METHOD t.",
		"    zcl_dbl=>m1( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newCCAU := []string{
		"CLASS ltc_dbl DEFINITION FOR TESTING.",
		"  PRIVATE SECTION.",
		"    METHODS t FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltc_dbl IMPLEMENTATION.",
		"  METHOD t.",
		"    zcl_dbl=>m2( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}

	f := newFakeSAP()
	f.sources["CLASS/ZCL_DBL"] = oldMain
	f.sources["CLASS/ZCL_DBL/part/testclasses"] = oldCCAU
	var bridgeStubAttempted atomic.Bool
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "OPTIONS" && strings.HasSuffix(r.URL.Path, "/blocks") {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return true
		}
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_DBL" {
			writeJSON(w, http.StatusConflict, Object{"title": "Activation failed", "detail": "ZCL_DBL==========CCAU references m1"})
			return true
		}
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/CLASS/ZCL_DBL/part/testclasses" {
			ls := extractStringSlice(body["lines"])
			if len(ls) == 1 && strings.HasPrefix(ls[0], "* temporary bridge") {
				bridgeStubAttempted.Store(true)
				writeJSON(w, http.StatusConflict, Object{"title": "Activation failed", "detail": "MAIN has interface signature mismatch"})
				return true
			}
			writeJSON(w, http.StatusConflict, Object{"title": "Activation failed", "detail": "m2 does not exist"})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	errRes := mustCallErr(t, wf, "sap_write_source", map[string]any{
		"type": "CLASS", "name": "ZCL_DBL", "source": strings.Join(newMain, "\n"),
		"expectedEtag": testETag(oldMain), "transport": testTransport,
		"classParts": Object{"testclasses": newCCAU},
	}, "HTTP_409")
	if !bridgeStubAttempted.Load() {
		t.Fatal("expected bridge_clear_testclasses stub PUT to be attempted")
	}
	if !boolean(errRes, "classPartDeadlock") || !boolean(errRes, "bridgeAttempted") || !strings.Contains(str(errRes, "bridgeError"), "MAIN has interface signature mismatch") {
		t.Fatalf("expected deadlock and bridge details, got %#v", errRes)
	}
	msg := str(errRes, "message")
	for _, want := range []string{"CCAU", "bridge", "MAIN", "SE24", "MAIN has interface signature mismatch"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("expected error message to contain %q, got: %s", want, msg)
		}
	}
}
