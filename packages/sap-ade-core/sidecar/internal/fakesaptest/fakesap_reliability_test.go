package fakesaptest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/store"
)

func doJSONRequest(t *testing.T, method, url string, headers map[string]string, body any) (int, []byte, error) {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		rdr = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, rdr)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	req.Close = true
	tr := &http.Transport{DisableKeepAlives: true}
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	return resp.StatusCode, data, err
}

func TestMutationBehavior_IndependenceFromHTTPAndCTS(t *testing.T) {
	t.Parallel()
	const (
		pkg     = "ZPKG_DEMO"
		tr      = "DEVK900100"
		otherTR = "DEVK900200"
	)

	t.Run("apply_true_drop_response", func(t *testing.T) {
		t.Parallel()
		b := New()
		t.Cleanup(b.Close)
		etag0 := b.SeedSource("REPORT", "ZREP_DROP", pkg, []string{"REPORT zrep_drop.", "WRITE 'v1'."}, true)
		afterApplied := make(chan struct{}, 1)

		b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_DROP", MutationBehavior{
			Apply:        true,
			DropResponse: true,
			AfterApply: func() {
				snap := b.Snapshot("REPORT", "ZREP_DROP")
				if snap.Source != "REPORT zrep_drop.\nWRITE 'v2'." {
					t.Errorf("AfterApply saw unexpected source: %q", snap.Source)
				}
				afterApplied <- struct{}{}
			},
		})

		_, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_DROP",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_drop.", "WRITE 'v2'."}, "transport": tr},
		)
		if err == nil {
			t.Fatal("expected transport error from dropped response")
		}
		select {
		case <-afterApplied:
		case <-time.After(5 * time.Second):
			t.Fatal("AfterApply was not called")
		}
		snap := b.Snapshot("REPORT", "ZREP_DROP")
		if !snap.Exists || !snap.Active || snap.Source != "REPORT zrep_drop.\nWRITE 'v2'." {
			t.Fatalf("unexpected snapshot after drop: %+v", snap)
		}
		if len(snap.CTS) != 1 || snap.CTS[0].Trkorr != tr {
			t.Fatalf("expected CTS entry in %s, got %+v", tr, snap.CTS)
		}
		if got := b.Counters().SourceWrite; got != 1 {
			t.Fatalf("expected SourceWrite=1 for dropped call, got %d", got)
		}
	})

	t.Run("apply_true_http500_record_cts_false", func(t *testing.T) {
		t.Parallel()
		b := New()
		t.Cleanup(b.Close)
		etag0 := b.SeedSource("REPORT", "ZREP_NOCTS", pkg, []string{"REPORT zrep_nocts.", "WRITE 'v1'."}, true)
		b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_NOCTS", MutationBehavior{
			Apply:          true,
			ResponseStatus: http.StatusInternalServerError,
			RecordCTS:      BoolPtr(false),
		})
		status, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_NOCTS",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_nocts.", "WRITE 'v2'."}, "transport": tr},
		)
		if err != nil || status != http.StatusInternalServerError {
			t.Fatalf("expected HTTP 500, got status=%d err=%v", status, err)
		}
		snap := b.Snapshot("REPORT", "ZREP_NOCTS")
		if snap.Source != "REPORT zrep_nocts.\nWRITE 'v2'." {
			t.Fatalf("expected target source written, got %q", snap.Source)
		}
		if len(snap.CTS) != 0 {
			t.Fatalf("expected empty CTS when RecordCTS=false, got %+v", snap.CTS)
		}
	})

	t.Run("apply_true_override_cts_and_mutate_source", func(t *testing.T) {
		t.Parallel()
		b := New()
		t.Cleanup(b.Close)
		b.SeedTransport(otherTR, "", "OTHERUSER", "D", "K", "Foreign request")
		etag0 := b.SeedSource("REPORT", "ZREP_FOR", pkg, []string{"REPORT zrep_for.", "WRITE 'v1'."}, true)
		b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_FOR", MutationBehavior{
			Apply:         true,
			OverrideCTSTR: otherTR,
			MutateSource:  "REPORT zrep_for.\nWRITE 'mutated'.",
		})
		status, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_FOR",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_for.", "WRITE 'v2'."}, "transport": tr},
		)
		if err != nil || status != http.StatusOK {
			t.Fatalf("expected HTTP 200, got status=%d err=%v", status, err)
		}
		snap := b.Snapshot("REPORT", "ZREP_FOR")
		if snap.Source != "REPORT zrep_for.\nWRITE 'mutated'." {
			t.Fatalf("expected mutated source, got %q", snap.Source)
		}
		if len(snap.CTS) != 1 || snap.CTS[0].Trkorr != otherTR || snap.CTS[0].Owner != "OTHERUSER" {
			t.Fatalf("expected foreign CTS %s, got %+v", otherTR, snap.CTS)
		}
	})

	t.Run("apply_false_http503_and_silent_200", func(t *testing.T) {
		t.Parallel()
		b := New()
		t.Cleanup(b.Close)
		etag0 := b.SeedSource("REPORT", "ZREP_NOOP", pkg, []string{"REPORT zrep_noop.", "WRITE 'v1'."}, true)
		b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_NOOP", MutationBehavior{
			Apply:          false,
			ResponseStatus: http.StatusServiceUnavailable,
		})
		status, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_NOOP",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_noop.", "WRITE 'v2'."}, "transport": tr},
		)
		if err != nil || status != http.StatusServiceUnavailable {
			t.Fatalf("expected HTTP 503, got status=%d err=%v", status, err)
		}
		if snap := b.Snapshot("REPORT", "ZREP_NOOP"); snap.Source != "REPORT zrep_noop.\nWRITE 'v1'." || snap.ETag != etag0 {
			t.Fatalf("expected unchanged state after Apply=false 503, got %+v", snap)
		}

		b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_NOOP", MutationBehavior{
			Apply:          false,
			ResponseStatus: 0,
		})
		status, _, err = doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_NOOP",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_noop.", "WRITE 'v2'."}, "transport": tr},
		)
		if err != nil || status != http.StatusOK {
			t.Fatalf("expected HTTP 200 silent no-op, got status=%d err=%v", status, err)
		}
		if snap := b.Snapshot("REPORT", "ZREP_NOOP"); snap.Source != "REPORT zrep_noop.\nWRITE 'v1'." {
			t.Fatalf("expected unchanged source after silent no-op 200, got %+v", snap)
		}
	})
}

func TestMutationAndReadBehavior_DelayWithoutHoldingMutex(t *testing.T) {
	t.Parallel()
	b := New()
	t.Cleanup(b.Close)
	etag0 := b.SeedSource("REPORT", "ZREP_LOCK", "ZPKG_DEMO", []string{"REPORT zrep_lock.", "WRITE 'v1'."}, true)

	mutGate := NewBarrier()
	readGate := NewBarrier()
	t.Cleanup(func() {
		mutGate.Allow()
		readGate.Allow()
	})

	b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_LOCK", MutationBehavior{
		Apply:      true,
		DelayUntil: mutGate.Release,
		OnEnter:    mutGate.SignalEntered,
	})

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		status, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_LOCK",
			map[string]string{"If-Match": etag0},
			map[string]any{"lines": []string{"REPORT zrep_lock.", "WRITE 'v2'."}, "transport": "DEVK900100"},
		)
		if err != nil || status != http.StatusOK {
			t.Errorf("delayed PUT failed: status=%d err=%v", status, err)
		}
	}()

	mutGate.WaitEntered(t, 5*time.Second)

	// While mutation is paused, Snapshot and concurrent GET MUST succeed without deadlock.
	if snap := b.Snapshot("REPORT", "ZREP_LOCK"); snap.Source != "REPORT zrep_lock.\nWRITE 'v1'." {
		t.Fatalf("expected v1 while mutation paused, got %q", snap.Source)
	}
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_LOCK", ReadBehavior{
		OnEnter:    readGate.SignalEntered,
		DelayUntil: readGate.Release,
	})
	readDone := make(chan int, 1)
	go func() {
		status, _, err := doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_LOCK", nil, nil)
		if err != nil {
			t.Errorf("concurrent GET failed: %v", err)
		}
		readDone <- status
	}()
	readGate.WaitEntered(t, 5*time.Second)
	// Even while both a mutation and a read are paused, Snapshot does not block.
	_ = b.Snapshot("REPORT", "ZREP_LOCK")

	readGate.Allow()
	select {
	case status := <-readDone:
		if status != http.StatusOK {
			t.Fatalf("expected GET 200, got %d", status)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("concurrent GET timed out")
	}

	mutGate.Allow()
	wg.Wait()

	if snap := b.Snapshot("REPORT", "ZREP_LOCK"); snap.Source != "REPORT zrep_lock.\nWRITE 'v2'." {
		t.Fatalf("expected v2 after mutation released, got %q", snap.Source)
	}
}

func TestReadBehavior_AllFailureModes(t *testing.T) {
	t.Parallel()
	b := New()
	t.Cleanup(b.Close)
	b.SeedSource("REPORT", "ZREP_RB", "ZPKG_DEMO", []string{"REPORT zrep_rb.", "WRITE 'target'."}, true)
	b.SeedE071("DEVK900101", "R3TR", "PROG", "ZREP_RB")

	// 1. FIFO QueueReadBehavior overrides sticky SetReadBehavior.
	b.SetReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{ResponseStatus: http.StatusServiceUnavailable})
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{ResponseStatus: http.StatusNotFound})

	status, _, err := doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil)
	if err != nil || status != http.StatusNotFound {
		t.Fatalf("expected queued 404 first, got status=%d err=%v", status, err)
	}
	status, _, err = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil)
	if err != nil || status != http.StatusServiceUnavailable {
		t.Fatalf("expected sticky 503 second, got status=%d err=%v", status, err)
	}
	b.ClearReadBehaviors()

	// 2. DropResponse on read.
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{DropResponse: true})
	if _, _, err := doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil); err == nil {
		t.Fatal("expected error on dropped read")
	}

	// 3. InvalidJSON.
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{InvalidJSON: true})
	status, raw, err := doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil)
	if err != nil || status != http.StatusOK || json.Valid(raw) {
		t.Fatalf("expected invalid JSON HTTP 200, got status=%d valid=%v body=%q err=%v", status, json.Valid(raw), string(raw), err)
	}

	// 4. Unsupported on transport-status.
	b.QueueReadBehavior(http.MethodPost, "/api/ide/objects/transport-status", ReadBehavior{Unsupported: true})
	status, raw, err = doJSONRequest(t, http.MethodPost, b.URL()+"/api/ide/objects/transport-status", nil,
		map[string]any{"objects": []map[string]any{{"type": "REPORT", "name": "ZREP_RB"}}},
	)
	if err != nil || status != http.StatusOK {
		t.Fatalf("transport-status unsupported failed: status=%d err=%v", status, err)
	}
	var occ []map[string]any
	if err := json.Unmarshal(raw, &occ); err != nil || len(occ) != 1 || occ[0]["supported"] != false {
		t.Fatalf("expected supported=false in transport-status, got %s (err=%v)", string(raw), err)
	}

	// 5. EmptyLines + OverrideETag (snapshot unaffected).
	realETag := b.Snapshot("REPORT", "ZREP_RB").ETag
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{
		EmptyLines:   true,
		OverrideETag: `"stale-etag"`,
	})
	status, raw, err = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil)
	if err != nil || status != http.StatusOK {
		t.Fatalf("empty readback failed: status=%d err=%v", status, err)
	}
	var srcResp map[string]any
	if err := json.Unmarshal(raw, &srcResp); err != nil {
		t.Fatalf("unmarshal source resp: %v", err)
	}
	if srcResp["etag"] != `"stale-etag"` {
		t.Fatalf("expected override etag, got %v", srcResp["etag"])
	}
	if lines, ok := srcResp["lines"].([]any); !ok || len(lines) != 0 {
		t.Fatalf("expected empty lines slice, got %v", srcResp["lines"])
	}
	if got := b.Snapshot("REPORT", "ZREP_RB").ETag; got != realETag {
		t.Fatalf("expected snapshot ETag preserved (%s), got %s", realETag, got)
	}

	// 6. OverrideLines leaves snapshot unchanged.
	b.QueueReadBehavior(http.MethodGet, "/api/ide/source/REPORT/ZREP_RB", ReadBehavior{
		OverrideLines: []string{"REPORT zrep_rb.", "WRITE 'other'."},
	})
	status, raw, err = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_RB", nil, nil)
	if err != nil || status != http.StatusOK {
		t.Fatalf("override lines read failed: status=%d err=%v", status, err)
	}
	if err := json.Unmarshal(raw, &srcResp); err != nil {
		t.Fatalf("unmarshal override resp: %v", err)
	}
	if lines, _ := srcResp["lines"].([]any); len(lines) != 2 || lines[1] != "WRITE 'other'." {
		t.Fatalf("expected overridden lines, got %v", lines)
	}
	if got := b.Snapshot("REPORT", "ZREP_RB").Source; got != "REPORT zrep_rb.\nWRITE 'target'." {
		t.Fatalf("expected snapshot source preserved, got %q", got)
	}
}

func TestSAPCallCounters_AndReset(t *testing.T) {
	t.Parallel()
	b := New()
	t.Cleanup(b.Close)
	b.SeedSource("REPORT", "ZREP_CNT", "ZPKG_DEMO", []string{"REPORT zrep_cnt."}, true)

	_, _, _ = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/source/REPORT/ZREP_CNT", nil, nil)
	_, _, _ = doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_CNT", nil, map[string]any{"lines": []string{"REPORT zrep_cnt."}, "transport": "DEVK900100"})
	_, _, _ = doJSONRequest(t, http.MethodPost, b.URL()+"/api/ide/objects/transport-status", nil, map[string]any{"objects": []map[string]any{{"type": "REPORT", "name": "ZREP_CNT"}}})
	_, _, _ = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/tables/E070/data", nil, nil)
	_, _, _ = doJSONRequest(t, http.MethodGet, b.URL()+"/api/ide/tables/E071/data", nil, nil)
	_, _, _ = doJSONRequest(t, http.MethodPost, b.URL()+"/api/ide/transports", nil, map[string]any{"text": "New TR"})
	_, _, _ = doJSONRequest(t, http.MethodPost, b.URL()+"/api/ide/transports/DEVK900100/tasks", nil, map[string]any{})
	_, _, _ = doJSONRequest(t, http.MethodPost, b.URL()+"/api/ide/activate/REPORT/ZREP_CNT", nil, nil)
	_, _, _ = doJSONRequest(t, http.MethodDelete, b.URL()+"/api/ide/object/REPORT/ZREP_CNT", nil, nil)

	got := b.Counters()
	if got.SourceRead != 1 || got.SourceWrite != 1 || got.CTSRead != 3 ||
		got.CreateTransport != 1 || got.CreateTask != 1 || got.Activate != 1 || got.Delete != 1 {
		t.Fatalf("unexpected counters: %+v", got)
	}

	b.ResetCounters()
	if zero := b.Counters(); zero != (SAPCallCounts{}) {
		t.Fatalf("expected all counters zero after reset, got %+v", zero)
	}
}

func TestBarrier_IdempotentAndContextCancel(t *testing.T) {
	t.Parallel()
	bar := NewBarrier()
	bar.SignalEntered()
	bar.SignalEntered() // idempotent
	bar.WaitEntered(t, 5*time.Second)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := bar.WaitRelease(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}

	bar.Allow()
	bar.Allow() // idempotent
	if err := bar.WaitRelease(context.Background()); err != nil {
		t.Fatalf("expected nil after Allow, got %v", err)
	}
}

func TestFaultKVStore_AllOperationsRollbackAndBarrier(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	mem := store.NewMemoryStore()
	fkv := NewFaultKVStore(mem)

	injected := errors.New("injected kv failure")

	// NthCall 0 and 1 both trigger on the 1st matching call.
	fkv.AddFault(FaultPoint{Operation: "Set", KeyPrefix: "alpha/", NthCall: 0, Err: injected})
	if err := fkv.Set(ctx, "beta/1", json.RawMessage(`"ok"`)); err != nil {
		t.Fatalf("non-matching prefix failed: %v", err)
	}
	if err := fkv.Set(ctx, "alpha/1", json.RawMessage(`"fail"`)); !errors.Is(err, injected) {
		t.Fatalf("expected injected error on 1st alpha/ Set (NthCall=0), got %v", err)
	}
	if err := fkv.Set(ctx, "alpha/1", json.RawMessage(`"pass"`)); err != nil {
		t.Fatalf("expected 2nd alpha/ Set to succeed, got %v", err)
	}

	// NthCall 2 fires strictly on the 2nd matching Get.
	fkv.AddFault(FaultPoint{Operation: "Get", KeyPrefix: "alpha/", NthCall: 2, Err: injected})
	if _, ok, err := fkv.Get(ctx, "alpha/1"); err != nil || !ok {
		t.Fatalf("expected 1st Get to succeed, got ok=%v err=%v", ok, err)
	}
	if _, _, err := fkv.Get(ctx, "alpha/1"); !errors.Is(err, injected) {
		t.Fatalf("expected 2nd Get to fail, got %v", err)
	}

	// Delete, Keys, AppendLine, ReadLines faults.
	fkv.AddFault(FaultPoint{Operation: "Delete", KeyPrefix: "beta/", NthCall: 1, Err: injected})
	if _, err := fkv.Delete(ctx, "beta/1"); !errors.Is(err, injected) {
		t.Fatalf("expected Delete fault, got %v", err)
	}
	fkv.AddFault(FaultPoint{Operation: "Keys", NthCall: 1, Err: injected})
	if _, err := fkv.Keys(ctx); !errors.Is(err, injected) {
		t.Fatalf("expected Keys fault, got %v", err)
	}
	fkv.AddFault(FaultPoint{Operation: "AppendLine", KeyPrefix: "audit.log", NthCall: 1, Err: injected})
	if err := fkv.AppendLine(ctx, "audit.log", "line1"); !errors.Is(err, injected) {
		t.Fatalf("expected AppendLine fault, got %v", err)
	}
	if err := fkv.AppendLine(ctx, "audit.log", "line2"); err != nil {
		t.Fatalf("expected 2nd AppendLine to succeed, got %v", err)
	}
	fkv.AddFault(FaultPoint{Operation: "ReadLines", KeyPrefix: "audit.log", NthCall: 1, Err: injected})
	if _, err := fkv.ReadLines(ctx, "audit.log", 10); !errors.Is(err, injected) {
		t.Fatalf("expected ReadLines fault, got %v", err)
	}
	if lines, err := fkv.ReadLines(ctx, "audit.log", 10); err != nil || len(lines) != 1 || lines[0] != "line2" {
		t.Fatalf("expected [line2], got %v err=%v", lines, err)
	}

	// RunInTx rollback when inner Set fails.
	fkv.AddFault(FaultPoint{Operation: "Set", KeyPrefix: "tx/fail", NthCall: 1, Err: injected})
	err := fkv.RunInTx(ctx, func(tx store.KVTx) error {
		if err := tx.Set("tx/ok", json.RawMessage(`"temp"`)); err != nil {
			return err
		}
		return tx.Set("tx/fail", json.RawMessage(`"boom"`))
	})
	if !errors.Is(err, injected) {
		t.Fatalf("expected RunInTx to return injected error, got %v", err)
	}
	if _, ok, err := mem.Get(ctx, "tx/ok"); err != nil || ok {
		t.Fatalf("expected tx/ok rolled back, got ok=%v err=%v", ok, err)
	}

	// Barrier synchronization on RunInTx without holding MemoryStore lock.
	txBar := NewBarrier()
	t.Cleanup(txBar.Allow)
	fkv.AddFault(FaultPoint{Operation: "RunInTx", NthCall: 1, Barrier: txBar})
	done := make(chan error, 1)
	go func() {
		done <- fkv.RunInTx(ctx, func(tx store.KVTx) error {
			return tx.Set("tx/gated", json.RawMessage(`"yes"`))
		})
	}()
	txBar.WaitEntered(t, 5*time.Second)
	// Base MemoryStore must stay accessible while RunInTx is paused at Barrier.
	if _, ok, err := mem.Get(ctx, "tx/gated"); err != nil || ok {
		t.Fatalf("expected tx/gated absent before release, got ok=%v err=%v", ok, err)
	}
	txBar.Allow()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("gated RunInTx failed: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("gated RunInTx timed out")
	}
	if val, ok, err := mem.Get(ctx, "tx/gated"); err != nil || !ok || string(val) != `"yes"` {
		t.Fatalf("expected tx/gated persisted after release, got val=%q ok=%v err=%v", string(val), ok, err)
	}
	if fkv.CallCount("RunInTx") != 2 {
		t.Fatalf("expected CallCount(RunInTx)=2, got %d", fkv.CallCount("RunInTx"))
	}
}

func TestReliabilityReviewFixes(t *testing.T) {
	t.Parallel()
	b := New()
	t.Cleanup(b.Close)

	// 1. Snapshot("STRU", ...) resolves STRUCTURE entry.
	b.SeedStructure("ZSTR_REV", "ZPKG_DEMO", "Review fixture", "1", []map[string]any{{"name": "FIELD_A", "dataType": "INT4"}})
	snap := b.Snapshot("STRU", "ZSTR_REV")
	if !snap.Exists || snap.ETag == "" || snap.Package != "ZPKG_DEMO" || !snap.Active {
		t.Fatalf("expected STRU snapshot to resolve STRUCTURE entry, got %+v", snap)
	}

	// 2. Lowercase OverrideCTSTR resolves ownTaskForLocked task.
	b.SeedTransport("DEVK900200", "", "TESTUSER", "D", "K", "Foreign request")
	b.SeedTransport("DEVK900201", "DEVK900200", "TESTUSER", "D", "S", "Foreign task")
	etag0 := b.SeedSource("REPORT", "ZREP_CASE", "ZPKG_DEMO", []string{"REPORT zrep_case.", "WRITE 'v1'."}, true)
	b.QueueMutationBehavior(http.MethodPut, "/api/ide/source/REPORT/ZREP_CASE", MutationBehavior{
		Apply:         true,
		OverrideCTSTR: "devk900200",
	})
	status, _, err := doJSONRequest(t, http.MethodPut, b.URL()+"/api/ide/source/REPORT/ZREP_CASE",
		map[string]string{"If-Match": etag0},
		map[string]any{"lines": []string{"REPORT zrep_case.", "WRITE 'v2'."}, "transport": "DEVK900100"},
	)
	if err != nil || status != http.StatusOK {
		t.Fatalf("PUT failed: status=%d err=%v", status, err)
	}
	repSnap := b.Snapshot("REPORT", "ZREP_CASE")
	if len(repSnap.CTS) != 1 || repSnap.CTS[0].Trkorr != "DEVK900200" || repSnap.CTS[0].Task == nil || *repSnap.CTS[0].Task != "DEVK900201" {
		t.Fatalf("expected lowercase OverrideCTSTR resolved to DEVK900200/DEVK900201, got %+v", repSnap.CTS)
	}

	// 3. Lowercase/escaped E070/E071 table reads increment CTSRead.
	b.ResetCounters()
	for _, p := range []string{"/api/ide/tables/e070/data", "/api/ide/tables/e071/data"} {
		st, _, rErr := doJSONRequest(t, http.MethodGet, b.URL()+p, nil, nil)
		if rErr != nil || st != http.StatusOK {
			t.Fatalf("GET %s failed: status=%d err=%v", p, st, rErr)
		}
	}
	if got := b.Counters().CTSRead; got != 2 {
		t.Fatalf("expected CTSRead=2 for lowercase e070/e071 reads, got %d", got)
	}
}

func TestFaultKVStore_SQLiteTxFaultInjection(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := t.TempDir()

	sq, err := store.OpenSQLiteStore(dir)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })

	observer, err := store.OpenSQLiteStore(dir)
	if err != nil {
		t.Fatalf("open observer sqlite: %v", err)
	}
	t.Cleanup(func() { _ = observer.Close() })

	fkv := NewFaultKVStore(sq)

	if err := sq.Set(ctx, "pr/1", json.RawMessage(`"open"`)); err != nil {
		t.Fatalf("seed pr/1: %v", err)
	}
	if err := sq.Set(ctx, "grant/1", json.RawMessage(`"active"`)); err != nil {
		t.Fatalf("seed grant/1: %v", err)
	}

	injected := errors.New("injected sqlite tx write fault")

	// 1. Mid-tx Set failure rolls back earlier SQLite writes in the same transaction.
	fkv.AddFault(FaultPoint{Operation: "Set", KeyPrefix: "grant/", NthCall: 1, Err: injected})
	err = store.RunInTx(ctx, fkv, func(tx store.KVTx) error {
		if err := tx.Set("pr/1", json.RawMessage(`"merging"`)); err != nil {
			return err
		}
		return tx.Set("grant/1", json.RawMessage(`"consumed"`))
	})
	if !errors.Is(err, injected) {
		t.Fatalf("expected injected mid-tx error, got %v", err)
	}
	for name, st := range map[string]*store.SQLiteStore{"sq": sq, "observer": observer} {
		if v, ok, err := st.Get(ctx, "pr/1"); err != nil || !ok || string(v) != `"open"` {
			t.Fatalf("%s pr/1 not rolled back on mid-tx fault: ok=%v val=%s err=%v", name, ok, string(v), err)
		}
		if v, ok, err := st.Get(ctx, "grant/1"); err != nil || !ok || string(v) != `"active"` {
			t.Fatalf("%s grant/1 unexpected after mid-tx fault: ok=%v val=%s err=%v", name, ok, string(v), err)
		}
	}

	// 2. Commit-stage fault rolls back all completed in-tx writes in SQLite.
	commitErr := errors.New("injected commit fault")
	fkv.AddFault(FaultPoint{Operation: "Commit", NthCall: 1, Err: commitErr})
	err = store.RunInTx(ctx, fkv, func(tx store.KVTx) error {
		if err := tx.Set("pr/1", json.RawMessage(`"merged"`)); err != nil {
			return err
		}
		if err := tx.Set("grant/1", json.RawMessage(`"consumed"`)); err != nil {
			return err
		}
		return tx.Set("job/1", json.RawMessage(`"done"`))
	})
	if !errors.Is(err, commitErr) {
		t.Fatalf("expected commit fault error, got %v", err)
	}
	if v, ok, err := observer.Get(ctx, "pr/1"); err != nil || !ok || string(v) != `"open"` {
		t.Fatalf("observer pr/1 not rolled back on Commit fault: ok=%v val=%s err=%v", ok, string(v), err)
	}
	if _, ok, err := observer.Get(ctx, "job/1"); err != nil || ok {
		t.Fatalf("observer job/1 leaked on Commit fault: ok=%v err=%v", ok, err)
	}

	// 3. Injected panic inside SQLite transaction rolls back partial writes and propagates panic.
	fkv.AddFault(FaultPoint{Operation: "Set", KeyPrefix: "job/", NthCall: 1, Panic: "injected-kv-panic"})
	var recovered any
	func() {
		defer func() { recovered = recover() }()
		_ = store.RunInTx(ctx, fkv, func(tx store.KVTx) error {
			if err := tx.Set("pr/1", json.RawMessage(`"panicked"`)); err != nil {
				return err
			}
			return tx.Set("job/1", json.RawMessage(`"never"`))
		})
	}()
	if recovered != "injected-kv-panic" {
		t.Fatalf("expected panic %q, got %#v", "injected-kv-panic", recovered)
	}
	if v, ok, err := observer.Get(ctx, "pr/1"); err != nil || !ok || string(v) != `"open"` {
		t.Fatalf("observer pr/1 not rolled back on Panic fault: ok=%v val=%s err=%v", ok, string(v), err)
	}
	if _, ok, err := observer.Get(ctx, "job/1"); err != nil || ok {
		t.Fatalf("observer job/1 leaked on Panic fault: ok=%v err=%v", ok, err)
	}

	// 4. Subsequent clean multi-key transaction commits atomically, and leaked tx returns ErrTxDone without firing faults.
	fkv.ClearFaults()
	var leaked store.KVTx
	if err := store.RunInTx(ctx, fkv, func(tx store.KVTx) error {
		leaked = tx
		if err := tx.Set("pr/1", json.RawMessage(`"merged"`)); err != nil {
			return err
		}
		if err := tx.Set("grant/1", json.RawMessage(`"consumed"`)); err != nil {
			return err
		}
		return tx.Set("job/1", json.RawMessage(`"done"`))
	}); err != nil {
		t.Fatalf("clean RunInTx failed after faults: %v", err)
	}
	setCallsBefore := fkv.CallCount("Set")
	if err := leaked.Set("pr/1", json.RawMessage(`"stale"`)); !errors.Is(err, store.ErrTxDone) {
		t.Fatalf("leaked faultKVTx.Set expected ErrTxDone, got %v", err)
	}
	if got := fkv.CallCount("Set"); got != setCallsBefore {
		t.Fatalf("leaked faultKVTx.Set mutated CallCount: before=%d after=%d", setCallsBefore, got)
	}
	if v, ok, err := observer.Get(ctx, "pr/1"); err != nil || !ok || string(v) != `"merged"` {
		t.Fatalf("expected pr/1=merged, got ok=%v val=%s err=%v", ok, string(v), err)
	}
	if v, ok, err := observer.Get(ctx, "job/1"); err != nil || !ok || string(v) != `"done"` {
		t.Fatalf("expected job/1=done, got ok=%v val=%s err=%v", ok, string(v), err)
	}
}
