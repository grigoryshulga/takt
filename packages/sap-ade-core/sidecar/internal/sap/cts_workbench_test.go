package sap

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestWorkbenchTransportsTasksDescriptionAndPackages(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	f.packages["ZSUB"] = Object{"DEVCLASS": "ZSUB", "PARENTCL": "ZPKG", "PDEVCLASS": "ZDEV"}
	f.tadir["CLAS/ZCL_A"] = "ZSUB"
	f.trObjects[testTransport] = []any{
		Object{"type": "CLAS", "name": "ZCL_A"},
		Object{"type": "FUNC", "name": "Z_FM_A"},
	}
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/ide/transports":
			f.mu.Lock()
			f.transports["RD0K900099"] = Object{"trkorr": "RD0K900099", "status": "D", "strkorr": "", "user": testUser, "text": str(body, "text")}
			f.mu.Unlock()
			writeJSON(w, 200, Object{"trkorr": "RD0K900099", "status": "D", "strkorr": "", "user": testUser})
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/transports/RD0K900099/tasks":
			f.mu.Lock()
			f.e070Rows = append(f.e070Rows, Object{"TRKORR": "RD0K900100", "TRFUNCTION": "S", "TRSTATUS": "D", "STRKORR": "RD0K900099", "AS4USER": testUser})
			f.mu.Unlock()
			writeJSON(w, 200, Object{"requestId": "RD0K900099", "taskId": "RD0K900100", "created": true})
			return true
		case r.Method == "PATCH" && strings.HasPrefix(r.URL.Path, "/api/ide/transports/"):
			tr := strings.TrimPrefix(r.URL.Path, "/api/ide/transports/")
			f.mu.Lock()
			h := cloneObject(f.transports[tr])
			h["text"] = str(body, "text")
			f.transports[tr] = h
			f.mu.Unlock()
			writeJSON(w, 200, h)
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/transports/"+testTransport+"/objects":
			f.recordCTS(nil)
			writeJSON(w, 200, Object{"recorded": true})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, true)

	// List transports (@me expansion) + GetTransport headerOnly + withPackages hierarchy
	if rawList, isErr, err := InvokeToolInMemory(context.Background(), wf, "sap_list_transports", map[string]any{"user": "@me"}); err != nil || isErr || len(rawList.([]any)) < 1 {
		t.Fatalf("sap_list_transports failed: %#v isErr=%v err=%v", rawList, isErr, err)
	}
	hdr := mustCallOK(t, wf, "sap_get_transport", map[string]any{"transport": testTransport, "headerOnly": true})
	if hdr["objects"] != nil || str(obj(hdr, "header"), "trkorr") != testTransport {
		t.Fatalf("unexpected headerOnly: %#v", hdr)
	}
	gt := mustCallOK(t, wf, "sap_get_transport", map[string]any{"transport": testTransport, "withPackages": true})
	if parents := obj(gt, "packageParents"); str(parents, "ZSUB") != "ZPKG" {
		t.Fatalf("expected packageParents ZSUB->ZPKG: %#v", gt)
	}

	// WorkbenchTasks returns parent header metadata
	wt := mustCallOK(t, wf, "sap_workbench_tasks", map[string]any{"transport": testTransport})
	if str(wt, "owner") != testUser || str(wt, "type") != "K" || str(wt, "status") != "D" || len(list(wt, "tasks")) != 1 {
		t.Fatalf("unexpected workbench tasks: %#v", wt)
	}

	// CreateTransport + CreateTransportTask (new + idempotent existing reuse)
	cr := mustCallOK(t, wf, "sap_create_transport", map[string]any{"text": "Feature X"})
	if str(obj(cr, "header"), "trkorr") != "RD0K900099" {
		t.Fatalf("unexpected create_transport: %#v", cr)
	}
	f.e070Rows = append(f.e070Rows, Object{"TRKORR": "RD0K900099", "TRFUNCTION": "K", "TRSTATUS": "D", "STRKORR": "", "AS4USER": testUser})
	ct1 := mustCallOK(t, wf, "sap_create_transport_task", map[string]any{"transport": "RD0K900099"})
	if !boolean(ct1, "created") || str(ct1, "task") != "RD0K900100" {
		t.Fatalf("expected new task created: %#v", ct1)
	}
	ct2 := mustCallOK(t, wf, "sap_create_transport_task", map[string]any{"transport": "RD0K900099"})
	if boolean(ct2, "created") || str(ct2, "task") != "RD0K900100" {
		t.Fatalf("expected existing task reused: %#v", ct2)
	}

	// UpdateTransportDescription with updateTasks=true + released/non-owner guards
	upd := mustCallOK(t, wf, "sap_update_transport_description", map[string]any{"transport": testTransport, "text": "Renamed TR", "updateTasks": true})
	if !boolean(upd, "descriptionVerified") || len(list(upd, "updatedTasks")) != 1 {
		t.Fatalf("unexpected update_transport_description: %#v", upd)
	}
	f.transports["RD0K900888"] = Object{"trkorr": "RD0K900888", "status": "R", "strkorr": "", "user": testUser}
	mustCallErr(t, wf, "sap_update_transport_description", map[string]any{"transport": "RD0K900888", "text": "X"}, "TRANSPORT_NOT_MODIFIABLE")
	f.transports["RD0K900777"] = Object{"trkorr": "RD0K900777", "status": "D", "strkorr": "", "user": "OTHERUSER"}
	mustCallErr(t, wf, "sap_update_transport_description", map[string]any{"transport": "RD0K900777", "text": "X"}, "TRANSPORT_NOT_OWNED")

	// RecordObject
	rec := mustCallOK(t, wf, "sap_record_object", map[string]any{"type": "REPORT", "name": "Z_REC", "transport": testTransport})
	if !boolean(rec, "recorded") {
		t.Fatalf("unexpected record_object: %#v", rec)
	}
}

func TestGranularCTSScenariosAndParentHeaderMembership(t *testing.T) {
	t.Parallel()
	const otherTR, otherTask = "RD0K900050", "RD0K900051"
	mA := []string{"METHOD m_a.", "  WRITE 'a'.", "ENDMETHOD."}
	mANew := "METHOD m_a.\n  WRITE 'a2'.\nENDMETHOD."

	newCTSFixture := func(entries []any, partAware bool) *fakeSAP {
		f := newFakeSAP()
		f.sources["CLASS/ZCL_CTS/method/M_A"] = mA
		f.ctsEntries = entries
		f.transports[otherTR] = Object{"trkorr": otherTR, "status": "D", "strkorr": "", "user": "ALICE"}
		f.transports[otherTask] = Object{"trkorr": otherTask, "status": "D", "strkorr": otherTR, "user": "ALICE"}
		if !partAware {
			f.capabilities = Object{}
		}
		return f
	}

	// Scenario A: disjoint foreign sibling method allowed when server confirms part-aware routing
	fA := newCTSFixture([]any{Object{"trkorr": otherTR, "task": otherTask, "owner": "ALICE", "modifiable": true, "part": "METH M_B"}}, true)
	wfA, _ := newTestWF(t, fA, true)
	prevA := mustCallOK(t, wfA, "sap_preview_write", map[string]any{"type": "CLASS", "name": "ZCL_CTS", "method": "M_A", "source": mANew, "expectedEtag": testETag(mA), "transport": testTransport})
	if str(prevA, "ctsScope") != "granular" || len(list(prevA, "foreignDisjointParts")) != 1 {
		t.Fatalf("expected granular scope with foreignDisjointParts: %#v", prevA)
	}

	// Overlapping method or whole-class holder conflicts
	for _, tc := range []struct {
		name string
		part any
	}{
		{"same_method_conflict", "METH M_A"},
		{"whole_class_conflict", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newCTSFixture([]any{Object{"trkorr": otherTR, "task": otherTask, "owner": "ALICE", "modifiable": true, "part": tc.part}}, true)
			wf, _ := newTestWF(t, f, true)
			mustCallErr(t, wf, "sap_write_source", map[string]any{"type": "CLASS", "name": "ZCL_CTS", "method": "M_A", "source": mANew, "expectedEtag": testETag(mA), "transport": testTransport}, "TRANSPORT_CONFLICT")
		})
	}

	// Released foreign holder & REPT entry are ignored
	fRel := newCTSFixture([]any{
		Object{"trkorr": otherTR, "task": otherTask, "owner": "ALICE", "modifiable": false, "part": "METH M_A"},
		Object{"trkorr": otherTR, "task": otherTask, "owner": "ALICE", "modifiable": true, "part": "REPT ZCL_CTS"},
	}, true)
	wfRel, _ := newTestWF(t, fRel, true)
	mustCallOK(t, wfRel, "sap_write_source", map[string]any{"type": "CLASS", "name": "ZCL_CTS", "method": "M_A", "source": mANew, "expectedEtag": testETag(mA), "transport": testTransport})

	// Parent-header-only occupancy (task=="") satisfies membership for parent request, NOT when explicit task selected, and NOT when parent released
	wfH, _ := newTestWF(t, newFakeSAP(), true)
	occHeaderOnly := Object{"supported": true, "packageName": "ZPKG", "entries": []any{
		Object{"trkorr": testTransport, "task": "", "owner": testUser, "modifiable": true, "part": "R3TR PROG Z_REP"},
	}}
	if !wfH.hasMembership(occHeaderOnly, testTransport, "", []string{testTask}, func(p any) bool { return ctsPartCoversTarget(Target{Type: "REPORT", Name: "Z_REP"}, p) }) {
		t.Fatal("expected parent-header-only membership match")
	}
	if wfH.hasMembership(occHeaderOnly, testTransport, testTask, []string{testTask}, func(p any) bool { return true }) {
		t.Fatal("explicit task must not match parent-header-only occupancy")
	}
	// verifyMembership rejects released parent even with header occupancy
	fRelParent := newFakeSAP()
	fRelParent.e070Rows = []Object{{"TRKORR": testTransport, "TRFUNCTION": "K", "TRSTATUS": "R", "STRKORR": "", "AS4USER": testUser}}
	wfRP, _ := newTestWF(t, fRelParent, true)
	if ok, err := wfRP.verifyMembership(context.Background(), selectedTransport{number: testTransport, parent: testTransport}, occHeaderOnly, Target{Type: "REPORT", Name: "Z_REP"}); err == nil || ok {
		t.Fatalf("expected released parent rejection, got ok=%v err=%v", ok, err)
	}
}
