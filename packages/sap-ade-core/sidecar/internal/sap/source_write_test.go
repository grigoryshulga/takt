package sap

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWriteSourcePreviewPreflightAndCreation(t *testing.T) {
	t.Parallel()
	oldLines := []string{"REPORT z_rep.", "WRITE 'old'."}
	newSrc := "REPORT z_rep.\nWRITE 'new'."
	f := newFakeSAP()
	f.sources["REPORT/Z_REP"] = oldLines

	// Writes disabled rejects pre-write
	roWF, _ := newTestWF(t, f, false)
	e := mustCallErr(t, roWF, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": newSrc, "expectedEtag": testETag(oldLines), "transport": testTransport}, "WRITES_DISABLED")
	if e["mutationMayHaveOccurred"] != false {
		t.Fatalf("expected preWriteRejected=false: %#v", e)
	}

	wf, _ := newTestWF(t, f, true, "/CUST/")
	// Standard name rejected; allowed namespace accepted
	mustCallErr(t, wf, "sap_preview_write", map[string]any{"type": "REPORT", "name": "RSABAPPROGRAM", "source": "REPORT rsabapprogram.", "expectedEtag": "new", "packageName": "$TMP"}, "INVALID_TARGET")
	mustCallErr(t, wf, "sap_preview_write", map[string]any{"type": "REPORT", "name": "/OTHER/ZREP", "source": "REPORT x.", "expectedEtag": "new", "packageName": "$TMP"}, "INVALID_TARGET")

	// Preview & Write existing REPORT
	prev := mustCallOK(t, wf, "sap_preview_write", map[string]any{"type": "REPORT", "name": "Z_REP", "source": newSrc, "expectedEtag": testETag(oldLines), "transport": testTransport})
	if !boolean(prev, "changed") || !strings.Contains(str(prev, "diff"), "+WRITE 'new'.") {
		t.Fatalf("unexpected preview: %#v", prev)
	}
	res := mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": newSrc, "expectedEtag": testETag(oldLines), "transport": testTransport})
	if !boolean(res, "sourceVerified") || !boolean(res, "transportVerified") {
		t.Fatalf("unexpected write result: %#v", res)
	}
	// Unchanged no-op
	unch := mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": newSrc, "expectedEtag": str(res, "etag"), "transport": testTransport})
	if str(unch, "status") != "UNCHANGED" || boolean(unch, "mutationPerformed") {
		t.Fatalf("expected UNCHANGED: %#v", unch)
	}
	// Stale ETag
	stale := mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": "REPORT z_rep.\nWRITE 'v3'.", "expectedEtag": testETag(oldLines), "transport": testTransport}, "STALE_SOURCE")
	if stale["mutationMayHaveOccurred"] != false {
		t.Fatalf("stale must be pre-write rejected: %#v", stale)
	}

	// Preflight guards: locked, syntax error with concrete diagnostics, unsupported CTS, 412 pre-write
	f.locked = true
	mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": "REPORT z_rep.\nWRITE 'x'.", "expectedEtag": str(res, "etag"), "transport": testTransport}, "OBJECT_LOCKED")
	f.locked = false
	f.syntaxRes = Object{"subrc": float64(4), "status": "ERROR", "checkedSource": "BUFFER", "errors": []any{Object{"line": float64(2), "message": "Field LV_FOO is unknown"}}}
	synErr := mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "Z_REP", "source": "REPORT z_rep.\nWRITE lv_foo.", "expectedEtag": str(res, "etag"), "transport": testTransport}, "SYNTAX_CHECK_FAILED")
	if !strings.Contains(str(synErr, "message"), "LV_FOO") {
		t.Fatalf("expected concrete ABAP diagnostic in error message: %#v", synErr)
	}
	f.syntaxRes = nil

	// Local $TMP REPORT creation in allowed namespace
	f.pkg = "$TMP"
	f.ctsEntries = nil
	mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "REPORT", "name": "/CUST/ZNEW", "source": "REPORT /cust/znew.", "expectedEtag": "new", "packageName": "$TMP"})

	// New INTERFACE constraints: bad name & $TMP rejected; two-step empty shell creation succeeds
	f.pkg = "ZPKG"
	mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "INTERFACE", "name": "Z_BAD_INTF", "source": "INTERFACE z_bad_intf PUBLIC.\nENDINTERFACE.", "expectedEtag": "new", "packageName": "ZPKG", "transport": testTransport}, "INVALID_TARGET")
	mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "INTERFACE", "name": "ZIF_NEW", "source": "INTERFACE zif_new PUBLIC.\nENDINTERFACE.", "expectedEtag": "new", "packageName": "$TMP"}, "LOCAL_PACKAGE_UNSUPPORTED")
	intfRes := mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "INTERFACE", "name": "ZIF_NEW", "source": "INTERFACE zif_new PUBLIC.\n  METHODS ping.\nENDINTERFACE.", "expectedEtag": "new", "packageName": "ZPKG", "transport": testTransport})
	if intfRes["shellWrite"] == nil || !boolean(intfRes, "sourceVerified") {
		t.Fatalf("expected two-step interface creation: %#v", intfRes)
	}
}

func TestWriteSourceReadbackNormalizationRetryAndSecurityInvariants(t *testing.T) {
	t.Parallel()
	// Class readback normalization: synthesized empty sections & method order accepted; real diff rejected; method target never relaxed.
	expClass := []string{
		"CLASS zcl_rb DEFINITION PUBLIC CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run.",
		"ENDCLASS.",
		"CLASS zcl_rb IMPLEMENTATION.",
		"  METHOD run.",
		"    WRITE 'ok'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	sapClassWithBoilerplate := []string{
		"CLASS zcl_rb DEFINITION PUBLIC CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run.",
		"  PROTECTED SECTION.",
		"  PRIVATE SECTION.",
		"ENDCLASS.",
		"CLASS zcl_rb IMPLEMENTATION.",
		"  METHOD run.",
		"    WRITE 'ok'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	if ok, norm := sourceReadbackMatches(Target{Type: "CLASS", Name: "ZCL_RB"}, expClass, sapClassWithBoilerplate); !ok || !norm {
		t.Fatal("expected normalized class readback match for synthesized empty sections")
	}
	tampered := append([]string{}, sapClassWithBoilerplate...)
	tampered[8] = "    WRITE 'tampered'."
	if ok, _ := sourceReadbackMatches(Target{Type: "CLASS", Name: "ZCL_RB"}, expClass, tampered); ok {
		t.Fatal("tampered class implementation must NOT match readback")
	}
	if ok, _ := sourceReadbackMatches(Target{Type: "CLASS", Name: "ZCL_RB", Method: "RUN"}, []string{"METHOD run.", "  WRITE 'ok'.", "ENDMETHOD."}, []string{"METHOD run.", "  WRITE 'ok'.  ", "ENDMETHOD."}); ok {
		t.Fatal("narrow method readback must NOT be relaxed")
	}

	// Interface normalized readback + readback lag retry
	f := newFakeSAP()
	var getReads atomic.Int32
	f.sources["INTERFACE/ZIF_RB"] = []string{"INTERFACE zif_rb PUBLIC.", "  METHODS m1.", "ENDINTERFACE."}
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.Method == "PUT" && r.URL.Path == "/api/ide/source/INTERFACE/ZIF_RB" {
			f.mu.Lock()
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"status": "WRITTEN_ACTIVE", "etag": testETag([]string{"x"})})
			return true
		}
		if r.Method == "GET" && r.URL.Path == "/api/ide/source/INTERFACE/ZIF_RB" {
			n := getReads.Add(1)
			if n == 1 || n == 2 { // preflight + 1st lagged readback return old
				writeJSON(w, 200, Object{"type": "INTERFACE", "name": "ZIF_RB", "lines": []string{"INTERFACE zif_rb PUBLIC.", "  METHODS m1.", "ENDINTERFACE."}, "etag": testETag([]string{"INTERFACE zif_rb PUBLIC.", "  METHODS m1.", "ENDINTERFACE."})})
				return true
			}
			// 2nd readback returns normalized formatting (uppercase keyword + trailing space)
			ls := []string{"interface ZIF_RB public.  ", "  METHODS m2.", "endinterface."}
			writeJSON(w, 200, Object{"type": "INTERFACE", "name": "ZIF_RB", "lines": ls, "etag": testETag(ls)})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)
	et := testETag([]string{"INTERFACE zif_rb PUBLIC.", "  METHODS m1.", "ENDINTERFACE."})
	res := mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "INTERFACE", "name": "ZIF_RB", "source": "INTERFACE zif_rb PUBLIC.\n  METHODS m2.\nENDINTERFACE.", "expectedEtag": et, "transport": testTransport})
	if !boolean(res, "normalizedReadback") || getReads.Load() < 3 {
		t.Fatalf("expected readback retry + normalizedReadback=true, reads=%d res=%#v", getReads.Load(), res)
	}
}

func TestFunctionDraftActivateRevertAndEditorBuffer(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	actLines := []string{"FUNCTION z_my_fm.", "  WRITE 'v1'.", "ENDFUNCTION."}
	inactLines := []string{"FUNCTION z_my_fm.", "  WRITE 'v2'.", "ENDFUNCTION."}
	f.funcActive["Z_MY_FM"] = actLines
	bufHash := testHash("buf")
	f.editorBuf["Z_MY_FM"] = Object{"functionName": "Z_MY_FM", "exists": true, "lines": []string{"* buf"}, "contentHash": bufHash}
	f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/ide/revert/FUNCTION/Z_MY_FM":
			f.mu.Lock()
			delete(f.funcInactive, "Z_MY_FM")
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "Z_MY_FM", "status": "REVERTED"})
			return true
		case r.Method == "DELETE" && r.URL.Path == "/api/ide/function-modules/Z_MY_FM/editor-buffer":
			f.mu.Lock()
			f.editorBuf["Z_MY_FM"] = Object{"functionName": "Z_MY_FM", "exists": false, "contentHash": ""}
			f.mu.Unlock()
			writeJSON(w, 200, Object{"functionName": "Z_MY_FM", "exists": false, "deleted": true, "contentHash": ""})
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/activate/FUNCTION/Z_MY_FM":
			f.mu.Lock()
			f.funcActive["Z_MY_FM"] = f.funcInactive["Z_MY_FM"]
			delete(f.funcInactive, "Z_MY_FM")
			f.mu.Unlock()
			writeJSON(w, 200, Object{"name": "Z_MY_FM", "status": "ACTIVATED", "errors": []any{}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// Write FUNCTION inactive draft
	wRes := mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "FUNCTION", "name": "Z_MY_FM", "source": strings.Join(inactLines, "\n"), "expectedEtag": testETag(actLines), "transport": testTransport})
	if str(wRes, "state") != "INACTIVE" || str(wRes, "readbackActiveEtag") != testETag(actLines) {
		t.Fatalf("unexpected function write: %#v", wRes)
	}
	// Revert draft
	rev := mustCallOK(t, wf, "sap_revert_source", map[string]any{"type": "FUNCTION", "name": "Z_MY_FM", "expectedEtag": testETag(inactLines)})
	if !boolean(rev, "reverted") || str(rev, "etag") != testETag(actLines) {
		t.Fatalf("unexpected revert: %#v", rev)
	}
	// Write again & Activate
	mustCallOK(t, wf, "sap_write_source", map[string]any{"type": "FUNCTION", "name": "Z_MY_FM", "source": strings.Join(inactLines, "\n"), "expectedEtag": testETag(actLines), "transport": testTransport})
	act := mustCallOK(t, wf, "sap_activate", map[string]any{"type": "FUNCTION", "name": "Z_MY_FM", "expectedEtag": testETag(inactLines), "transport": testTransport})
	if !boolean(act, "activated") || !boolean(act, "sourceVerified") || str(act, "etag") != testETag(inactLines) {
		t.Fatalf("unexpected activate: %#v", act)
	}
	// Editor buffer read & delete
	eb := mustCallOK(t, wf, "sap_read_editor_buffer", map[string]any{"name": "Z_MY_FM"})
	if !boolean(eb, "exists") || str(eb, "etag") != hashETag(bufHash) {
		t.Fatalf("unexpected editor buffer: %#v", eb)
	}
	del := mustCallOK(t, wf, "sap_delete_editor_buffer", map[string]any{"name": "Z_MY_FM", "expectedEtag": hashETag(bufHash)})
	if !boolean(del, "deleted") {
		t.Fatalf("unexpected editor buffer delete: %#v", del)
	}
}

func TestCrossObjectDiagnosticsAndCCAUObjectStatus(t *testing.T) {
	t.Parallel()
	interrupted, warn, deps := DetectCrossObjectCheckDiagnostic(Object{
		"status": "ERROR",
		"errors": []any{Object{"message": "Interface ZIF_DEP_A is not active; type ZCL_DEP_B does not exist"}},
	})
	if !interrupted || len(deps) != 2 || !strings.Contains(warn, "ZIF_DEP_A") {
		t.Fatalf("unexpected cross-object diag: ok=%v deps=%v warn=%q", interrupted, deps, warn)
	}
	if ok, _, _ := DetectCrossObjectCheckDiagnostic(Object{"status": "OK"}); ok {
		t.Fatal("OK status must not trigger cross-object diagnostic")
	}

	f := newFakeSAP()
	f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
		if r.Method == "POST" && r.URL.Path == "/api/ide/objects/transport-status" {
			writeJSON(w, 200, []any{Object{"type": "CLASS", "name": "ZCL_CCAU", "packageName": "ZPKG", "supported": true, "entries": []any{}, "inactiveParts": []any{"CCAU"}}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, false)
	st, err := wf.ObjectStatus(context.Background(), Target{Type: "CLASS", Name: "ZCL_CCAU"})
	if err != nil || st.TestClassesActive == nil || *st.TestClassesActive || st.TestClassesStatus == nil || *st.TestClassesStatus != "INACTIVE" {
		t.Fatalf("expected CCAU INACTIVE status, got %+v err=%v", st, err)
	}
}
