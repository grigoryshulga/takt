package protocol

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// Compile-time checks that remote adapters satisfy the host port interfaces.
var (
	_ SecretStore         = (*RemoteSecrets)(nil)
	_ WorkspaceProvider   = (*RemoteWorkspace)(nil)
	_ Notifier            = (*RemoteNotifier)(nil)
	_ ScopedPanelNotifier = (*RemoteNotifier)(nil)
	_ HostStorage         = (*RemoteStorage)(nil)
	_ HostSettings        = (*RemoteSettings)(nil)
)

func newPipePair(t *testing.T, hostOpts, coreOpts []ConnOption) (hostConn, coreConn *Conn, cleanup func()) {
	t.Helper()
	h2cR, h2cW := io.Pipe()
	c2hR, c2hW := io.Pipe()

	hostConn = NewConn(c2hR, h2cW, append([]ConnOption{WithIDPrefix("h-")}, hostOpts...)...)
	coreConn = NewConn(h2cR, c2hW, append([]ConnOption{WithIDPrefix("g-")}, coreOpts...)...)

	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_ = hostConn.Serve(ctx)
	}()
	go func() {
		defer wg.Done()
		_ = coreConn.Serve(ctx)
	}()

	cleanup = func() {
		cancel()
		_ = h2cW.Close()
		_ = c2hW.Close()
		_ = h2cR.Close()
		_ = c2hR.Close()
		_ = hostConn.Close()
		_ = coreConn.Close()
		wg.Wait()
	}
	return hostConn, coreConn, cleanup
}

func TestDefaultRPCManifest(t *testing.T) {
	t.Parallel()
	manifest := DefaultRPCManifest()
	if len(manifest) != 102 {
		t.Fatalf("DefaultRPCManifest() len = %d, want 102", len(manifest))
	}

	seen := make(map[string]bool, len(manifest))
	var readOnlyCount, operateStatefulCount, operateStandardCount int
	for _, entry := range manifest {
		if seen[entry.Method] {
			t.Fatalf("duplicate method in manifest: %s", entry.Method)
		}
		seen[entry.Method] = true
		switch entry.Access {
		case AccessReadOnly:
			if entry.Stateful {
				t.Errorf("read-only method %s must not be stateful", entry.Method)
			}
			readOnlyCount++
		case AccessOperate:
			if entry.Stateful {
				operateStatefulCount++
			} else {
				operateStandardCount++
			}
		default:
			t.Errorf("unknown access %q for method %s", entry.Access, entry.Method)
		}
	}
	if readOnlyCount != 56 || operateStatefulCount != 4 || operateStandardCount != 42 {
		t.Fatalf("unexpected breakdown: readOnly=%d operateStateful=%d operateStandard=%d",
			readOnlyCount, operateStatefulCount, operateStandardCount)
	}
	for _, m := range []string{"sap.pr.merge", "sap.pr.reconcile", "sap.pr.resumeMerge", "sap.pr.acceptSapState"} {
		if e, ok := LookupRPCManifest(m); !ok || e.Access != AccessOperate || !e.Stateful {
			t.Errorf("expected %s to be operate+stateful, got %+v, %v", m, e, ok)
		}
	}
	for _, removed := range []string{
		"sap.operations.prepare", "sap.operations.confirm", "sap.agent.submitReview", "sap.diff.approve",
		"sap.publish.submit", "sap.source.submit", "sap.publications.history", "sap.hover.decode",
		"sap.descriptions.read", "sap.history.list", "sap.view.openTable",
	} {
		if _, ok := LookupRPCManifest(removed); ok {
			t.Errorf("legacy method %s must be removed from DefaultRPCManifest", removed)
		}
	}

	if e, ok := LookupRPCManifest("sap.context"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.context: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.binding.get"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.binding.get: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.binding.set"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.binding.set: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.binding.assignOwner"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.binding.assignOwner: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.package.info"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.package.info: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.package.change"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.package.change: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.bindTransport"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.bindTransport: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.atc.variants"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.atc.variants: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.atc.check"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.atc.check: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.settingsSetBugReporting"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.settingsSetBugReporting: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.settingsSetPrWritingStyle"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.settingsSetPrWritingStyle: %+v, %v", e, ok)
	}
	if _, ok := LookupRPCManifest("sap.settingsArchitectureGet"); ok {
		t.Errorf("sap.settingsArchitectureGet should be removed from manifest")
	}
	if _, ok := LookupRPCManifest("sap.settingsArchitectureSave"); ok {
		t.Errorf("sap.settingsArchitectureSave should be removed from manifest")
	}
	if _, ok := LookupRPCManifest("sap.policy.status"); ok {
		t.Errorf("sap.policy.status should be removed from manifest")
	}
	if _, ok := LookupRPCManifest("sap.policy.approveRelaxation"); ok {
		t.Errorf("sap.policy.approveRelaxation should be removed from manifest")
	}
	if _, ok := LookupRPCManifest("sap.policy.rejectRelaxation"); ok {
		t.Errorf("sap.policy.rejectRelaxation should be removed from manifest")
	}
	if e, ok := LookupRPCManifest("sap.bugReports.list"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.bugReports.list: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.bugReports.get"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.bugReports.get: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.bugReports.confirm"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.bugReports.confirm: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.bugReports.reject"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.bugReports.reject: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.navigation.outline"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.navigation.outline: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.navigation.resolve"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.navigation.resolve: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.navigation.typeMetadata"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.navigation.typeMetadata: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.locks.status"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.locks.status: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.compare.envs"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.compare.envs: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.sync.exportSnapshot"); !ok || e.Access != AccessReadOnly || e.Stateful {
		t.Errorf("unexpected lookup for sap.sync.exportSnapshot: %+v, %v", e, ok)
	}
	if e, ok := LookupRPCManifest("sap.sync.importSnapshot"); !ok || e.Access != AccessOperate || e.Stateful {
		t.Errorf("unexpected lookup for sap.sync.importSnapshot: %+v, %v", e, ok)
	}
	for _, removed := range []string{
		"sap.taskClose.prepare",
		"sap.taskClose.confirm",
		"sap.taskClose.list",
		"sap.taskClose.get",
		"sap.taskClose.postToJira",
	} {
		if _, ok := LookupRPCManifest(removed); ok {
			t.Errorf("removed/host-owned %s must not be in core manifest", removed)
		}
	}

	// Mutating returned slice must not affect subsequent calls.
	manifest[0].Method = "mutated"
	if DefaultRPCManifest()[0].Method == "mutated" {
		t.Error("DefaultRPCManifest() returned shared backing slice")
	}
}

func TestMultiplexedBidirectionalCallsNoDeadlock(t *testing.T) {
	t.Parallel()
	hostConn, coreConn, cleanup := newPipePair(t, nil, nil)
	defer cleanup()

	secrets := NewRemoteSecrets(coreConn)
	workspace := NewRemoteWorkspace(coreConn)

	// Host handlers for reverse callbacks.
	hostConn.HandleRequest("host.secrets.get", func(ctx context.Context, _ string, raw json.RawMessage) (any, error) {
		var p SecretGetParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
		v := "secret-for-" + p.Key
		return SecretGetResult{Value: &v}, nil
	})
	hostConn.HandleRequest("host.workspace.listWorkspaces", func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
		return ListWorkspacesResult{
			Workspaces: []WorkspaceRef{{ID: "ws-1", Name: "main", Path: "/tmp/ws-1"}},
		}, nil
	})

	// Core handler for rpc.call that invokes reverse callbacks concurrently.
	callStarted := make(chan struct{}, 2)
	releaseSlow := make(chan struct{})
	coreConn.HandleRequest("rpc.call", func(ctx context.Context, _ string, raw json.RawMessage) (any, error) {
		var p RpcCallParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
		if p.Method == "sap.slow" {
			callStarted <- struct{}{}
			<-releaseSlow
			return RpcCallResult{OK: true, Data: "slow-done"}, nil
		}
		// Invoke both reverse callbacks in parallel inside this handler.
		var (
			secVal string
			secOK  bool
			wsList ListWorkspacesResult
			err1   error
			err2   error
			wg     sync.WaitGroup
		)
		wg.Add(2)
		go func() {
			defer wg.Done()
			secVal, secOK, err1 = secrets.Get(ctx, "sap-pass")
		}()
		go func() {
			defer wg.Done()
			wsList, err2 = workspace.ListWorkspaces(ctx)
		}()
		wg.Wait()
		if err1 != nil {
			return nil, err1
		}
		if err2 != nil {
			return nil, err2
		}
		return RpcCallResult{
			OK: true,
			Data: map[string]any{
				"secret":         secVal,
				"secretFound":    secOK,
				"workspaceCount": len(wsList.Workspaces),
			},
		}, nil
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Start slow rpc.call in flight first.
	slowDone := make(chan error, 1)
	var slowRes RpcCallResult
	go func() {
		slowDone <- hostConn.Call(ctx, "rpc.call", RpcCallParams{Method: "sap.slow"}, &slowRes)
	}()
	<-callStarted

	// Fire 8 concurrent rpc.calls that each perform two reverse callbacks while slow call is blocked.
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var res RpcCallResult
			if err := hostConn.Call(ctx, "rpc.call", RpcCallParams{Method: "sap.context"}, &res); err != nil {
				errs <- err
				return
			}
			if !res.OK {
				errs <- fmt.Errorf("expected OK=true, got %+v", res)
				return
			}
			m, _ := res.Data.(map[string]any)
			if m["secret"] != "secret-for-sap-pass" || m["workspaceCount"] != float64(1) {
				errs <- fmt.Errorf("unexpected data: %+v", m)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	// Now unblock slow call.
	close(releaseSlow)
	if err := <-slowDone; err != nil {
		t.Fatalf("slow call failed: %v", err)
	}
	if !slowRes.OK || slowRes.Data != "slow-done" {
		t.Fatalf("unexpected slow result: %+v", slowRes)
	}
}

func TestCancelRequestCancelsHandlerAndFreesTrackingMap(t *testing.T) {
	t.Parallel()
	hostConn, coreConn, cleanup := newPipePair(t, nil, nil)
	defer cleanup()

	started := make(chan struct{})
	cancelled := make(chan struct{})

	coreConn.HandleRequest("rpc.call", func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
		close(started)
		<-ctx.Done()
		close(cancelled)
		return nil, ctx.Err()
	})

	// Send an explicit request with id "h-cancel-1" via a cancelled context on hostConn.Call.
	callCtx, cancelCall := context.WithCancel(context.Background())
	callErrCh := make(chan error, 1)
	go func() {
		callErrCh <- hostConn.Call(callCtx, "rpc.call", RpcCallParams{Method: "sap.long"}, nil)
	}()

	<-started
	if got := coreConn.InFlightCount(); got != 1 {
		t.Fatalf("coreConn.InFlightCount() = %d, want 1", got)
	}

	// Cancelling callCtx triggers hostConn to send $/cancelRequest to coreConn.
	cancelCall()

	select {
	case <-cancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for core handler cancellation")
	}

	err := <-callErrCh
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Call() error = %v, want context.Canceled", err)
	}

	// Wait briefly for handler defer to remove from inFlight map.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if coreConn.InFlightCount() == 0 {
			break
		}
		runtime.Gosched()
	}
	if got := coreConn.InFlightCount(); got != 0 {
		t.Fatalf("coreConn.InFlightCount() after cancel = %d, want 0", got)
	}
}

func TestCancelRequestReturnsCode32800Directly(t *testing.T) {
	t.Parallel()
	// Test raw wire $/cancelRequest -> response with error code -32800.
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()

	coreConn := NewConn(inR, outW)
	started := make(chan struct{})
	coreConn.HandleRequest("rpc.call", func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serveDone := make(chan error, 1)
	go func() { serveDone <- coreConn.Serve(ctx) }()

	// Write request + wait for handler start + write $/cancelRequest.
	_, _ = io.WriteString(inW, `{"jsonrpc":"2.0","id":"h-42","method":"rpc.call","params":{"method":"sap.wait"}}`+"\n")
	<-started
	_, _ = io.WriteString(inW, `{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":"h-42"}}`+"\n")

	dec := json.NewDecoder(outR)
	var resp wireMessage
	if err := dec.Decode(&resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.Error == nil || resp.Error.Code != CodeRequestCancelled {
		t.Fatalf("expected error code %d, got %+v", CodeRequestCancelled, resp.Error)
	}
	if string(resp.ID) != `"h-42"` {
		t.Fatalf("expected id \"h-42\", got %s", string(resp.ID))
	}

	_ = inW.Close()
	_ = outR.Close()
	<-serveDone
}

func TestPushNotificationsInOrderWithConcurrentResponses(t *testing.T) {
	t.Parallel()
	hostConn, coreConn, cleanup := newPipePair(t, nil, nil)
	defer cleanup()

	notifier := NewRemoteNotifier(coreConn)

	var (
		mu       sync.Mutex
		received []string
		done     = make(chan struct{})
	)
	record := func(tag string) {
		mu.Lock()
		received = append(received, tag)
		if len(received) == 3 {
			close(done)
		}
		mu.Unlock()
	}

	hostConn.HandleNotification("ui.event", func(_ context.Context, _ string, raw json.RawMessage) {
		var p UIEventParams
		if err := json.Unmarshal(raw, &p); err == nil {
			record("ui.event:" + p.Topic)
		}
	})
	hostConn.HandleNotification("editor.openSapView", func(_ context.Context, _ string, raw json.RawMessage) {
		var p OpenSapViewParams
		if err := json.Unmarshal(raw, &p); err == nil {
			record("editor.openSapView:" + p.ViewKind)
		}
	})
	hostConn.HandleNotification("host.log", func(_ context.Context, _ string, raw json.RawMessage) {
		var p HostLogParams
		if err := json.Unmarshal(raw, &p); err == nil {
			record("host.log:" + p.Message)
		}
	})

	coreConn.HandleRequest("rpc.call", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		return RpcCallResult{OK: true, Data: "pong"}, nil
	})

	// Send notifications while concurrently performing RPC calls.
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_ = notifier.UIEvent("sap.binding.changed", map[string]any{"ws": "1"})
		_ = notifier.OpenSapView(OpenSapViewParams{WorkspaceId: "1", ViewKind: "diff", SnapshotPath: ".sap-ade-diffs/a.json"})
		_ = notifier.Log("info", "hello-log", nil)
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for i := 0; i < 10; i++ {
		var res RpcCallResult
		if err := hostConn.Call(ctx, "rpc.call", RpcCallParams{Method: "sap.context"}, &res); err != nil {
			t.Fatalf("rpc.call %d failed: %v", i, err)
		}
		if !res.OK || res.Data != "pong" {
			t.Fatalf("unexpected response %+v", res)
		}
	}
	wg.Wait()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for push notifications")
	}

	mu.Lock()
	defer mu.Unlock()
	want := []string{
		"ui.event:sap.binding.changed",
		"editor.openSapView:diff",
		"host.log:hello-log",
	}
	if len(received) != len(want) {
		t.Fatalf("received %v, want %v", received, want)
	}
	for i := range want {
		if received[i] != want[i] {
			t.Fatalf("notification[%d] = %q, want %q (all: %v)", i, received[i], want[i], received)
		}
	}
}

func TestLargeFrameAbove64KiBAndOversizedFrameRejection(t *testing.T) {
	t.Parallel()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()

	// Use 256 KiB limit so we test both > 64 KiB valid frame and > 256 KiB oversized rejection.
	const limit = 256 * 1024
	coreConn := NewConn(inR, outW, WithMaxFrameSize(limit))
	coreConn.HandleRequest("echo", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		return map[string]any{"len": len(raw)}, nil
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serveDone := make(chan error, 1)
	go func() { serveDone <- coreConn.Serve(ctx) }()

	dec := json.NewDecoder(outR)

	// 1. Send a 100 KiB valid frame (exceeds default bufio.Scanner 64 KiB limit).
	bigPayload := strings.Repeat("A", 100*1024)
	validFrame := fmt.Sprintf(`{"jsonrpc":"2.0","id":"h-big","method":"echo","params":{"data":%q}}`+"\n", bigPayload)
	if _, err := io.WriteString(inW, validFrame); err != nil {
		t.Fatalf("write valid big frame: %v", err)
	}
	var bigResp wireMessage
	if err := dec.Decode(&bigResp); err != nil {
		t.Fatalf("decode big response: %v", err)
	}
	if bigResp.Error != nil {
		t.Fatalf("unexpected error on 100 KiB frame: %+v", bigResp.Error)
	}
	if string(bigResp.ID) != `"h-big"` {
		t.Fatalf("unexpected id %s", string(bigResp.ID))
	}

	// 2. Send a 300 KiB oversized frame -> expect -32600 without crashing stream.
	tooBig := strings.Repeat("B", 300*1024)
	overFrame := fmt.Sprintf(`{"jsonrpc":"2.0","id":"h-over","method":"echo","params":{"data":%q}}`+"\n", tooBig)
	if _, err := io.WriteString(inW, overFrame); err != nil {
		t.Fatalf("write oversized frame: %v", err)
	}
	var overResp wireMessage
	if err := dec.Decode(&overResp); err != nil {
		t.Fatalf("decode oversized response: %v", err)
	}
	if overResp.Error == nil || overResp.Error.Code != CodeInvalidRequest {
		t.Fatalf("expected error code %d, got %+v", CodeInvalidRequest, overResp.Error)
	}

	// 3. Stream must remain healthy for subsequent valid requests.
	if _, err := io.WriteString(inW, `{"jsonrpc":"2.0","id":"h-after","method":"echo","params":{}}`+"\n"); err != nil {
		t.Fatalf("write after oversized: %v", err)
	}
	var afterResp wireMessage
	if err := dec.Decode(&afterResp); err != nil {
		t.Fatalf("decode after response: %v", err)
	}
	if afterResp.Error != nil || string(afterResp.ID) != `"h-after"` {
		t.Fatalf("unexpected after response: %+v", afterResp)
	}

	_ = inW.Close()
	_ = outR.Close()
	<-serveDone
}

type notifyWriter struct {
	mu      sync.Mutex
	buf     bytes.Buffer
	once    sync.Once
	written chan struct{}
}

func (w *notifyWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	n, err := w.buf.Write(p)
	w.mu.Unlock()
	if n > 0 {
		w.once.Do(func() { close(w.written) })
	}
	return n, err
}

func TestGracefulCloseAndEOFCleanup(t *testing.T) {
	t.Parallel()
	inR, inW := io.Pipe()
	outWriter := &notifyWriter{written: make(chan struct{})}
	conn := NewConn(inR, outWriter)

	ctx := context.Background()
	serveDone := make(chan error, 1)
	go func() { serveDone <- conn.Serve(ctx) }()

	// Start an outgoing Call that will never be answered; closing EOF should wake it with ErrConnClosed.
	callErrCh := make(chan error, 1)
	go func() {
		callErrCh <- conn.Call(context.Background(), "host.secrets.get", SecretGetParams{Key: "k"}, nil)
	}()

	select {
	case <-outWriter.written:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for outgoing Call frame write")
	}
	_ = inW.Close()

	if err := <-serveDone; err != nil {
		t.Fatalf("Serve() after EOF returned %v, want nil", err)
	}
	if err := <-callErrCh; !errors.Is(err, ErrConnClosed) {
		t.Fatalf("Call() after EOF returned %v, want ErrConnClosed", err)
	}
}

func TestRemoteNotifierScopedOpenPanelAndExplicitStatusBarVisible(t *testing.T) {
	t.Parallel()
	hostConn, coreConn, stop := newPipePair(t, nil, nil)
	defer stop()

	notifier := NewRemoteNotifier(coreConn)
	var _ ScopedPanelNotifier = notifier

	openCh := make(chan json.RawMessage, 4)
	statusCh := make(chan json.RawMessage, 4)

	hostConn.HandleNotification("ui.openPanel", func(_ context.Context, _ string, raw json.RawMessage) {
		openCh <- append(json.RawMessage(nil), raw...)
	})
	hostConn.HandleNotification("ui.statusBar", func(_ context.Context, _ string, raw json.RawMessage) {
		statusCh <- append(json.RawMessage(nil), raw...)
	})

	if err := notifier.UIOpenPanel("sap"); err != nil {
		t.Fatalf("UIOpenPanel failed: %v", err)
	}
	if err := notifier.UIOpenPanelScoped(UIOpenPanelParams{
		Panel:       "operations",
		WorkspaceId: "ws-42",
		ThreadId:    "th-7",
	}); err != nil {
		t.Fatalf("UIOpenPanelScoped failed: %v", err)
	}
	if err := notifier.UIStatusBar([]StatusBarItemUpdate{
		{ID: "sap-target", Text: "DEV/100", Visible: true, Tone: "success"},
		{ID: "sap-approvals", Visible: false, Tone: "warning"},
	}); err != nil {
		t.Fatalf("UIStatusBar failed: %v", err)
	}

	rawOpen1 := <-openCh
	if strings.Contains(string(rawOpen1), "workspaceId") || strings.Contains(string(rawOpen1), "threadId") {
		t.Fatalf("plain UIOpenPanel must omit workspaceId/threadId, got %s", string(rawOpen1))
	}
	var p1 UIOpenPanelParams
	if err := json.Unmarshal(rawOpen1, &p1); err != nil || p1.Panel != "sap" {
		t.Fatalf("unexpected plain openPanel: %s (%v)", string(rawOpen1), err)
	}

	rawOpen2 := <-openCh
	var p2 UIOpenPanelParams
	if err := json.Unmarshal(rawOpen2, &p2); err != nil {
		t.Fatalf("unmarshal scoped openPanel: %v", err)
	}
	if p2.Panel != "operations" || p2.WorkspaceId != "ws-42" || p2.ThreadId != "th-7" {
		t.Fatalf("unexpected scoped openPanel: %+v", p2)
	}

	rawStatus := <-statusCh
	if !strings.Contains(string(rawStatus), `"visible":true`) || !strings.Contains(string(rawStatus), `"visible":false`) {
		t.Fatalf("expected explicit visible booleans on wire, got: %s", string(rawStatus))
	}
}

func TestRpcCallResultMarshalJSONNullData(t *testing.T) {
	t.Parallel()
	okNull, err := json.Marshal(RpcCallResult{OK: true, Data: nil})
	if err != nil {
		t.Fatalf("marshal ok null: %v", err)
	}
	if string(okNull) != `{"ok":true,"data":null}` {
		t.Fatalf("expected explicit null data on success, got %s", string(okNull))
	}

	errRes, err := json.Marshal(RpcCallResult{OK: false, Code: "rpc_error", Error: "failed"})
	if err != nil {
		t.Fatalf("marshal error result: %v", err)
	}
	if strings.Contains(string(errRes), `"data"`) {
		t.Fatalf("expected error result to omit nil data, got %s", string(errRes))
	}
}
