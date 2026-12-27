package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

func saveSyntheticProfileForScopeTest(t *testing.T, eng *Engine, label, system, client, tier, baseURL, suffix string) string {
	t.Helper()
	userFile, passFile := filepath.Join(eng.stateDir, "user-"+suffix+".txt"), filepath.Join(eng.stateDir, "pass-"+suffix+".txt")
	_ = os.WriteFile(userFile, []byte("TESTUSER\n"), 0o600)
	_ = os.WriteFile(passFile, []byte("test-password\n"), 0o600)
	ctx := context.Background()
	beforeCfg, err := eng.settingsMgr.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{"verify": true, "profile": map[string]any{"label": label, "system": system, "client": client, "baseUrl": baseURL, "tier": tier, "userFile": userFile, "passwordFile": passFile}})
	after := decodeRPCData[SettingsSnapshot](t, eng.CallRPC(ctx, "sap.settingsSaveProfile", payload, &protocol.RpcCaller{Surface: "settings-ui"}))
	for _, p := range after.Profiles {
		if !hasKey(beforeCfg.Profiles, p.ID) {
			return p.ID
		}
	}
	t.Fatalf("expected new profile ID for %s", label)
	return ""
}

func seedProfileContextBaseline(t *testing.T, eng *Engine, wsID, threadID, profileID, objectKey, filePath, etag string) {
	t.Helper()
	ctx := context.Background()
	cfg, err := eng.settingsMgr.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	norm := normalizeLandscapeProfile(cfg.Profiles[profileID])
	routeFP, activeEnv := profileRouteFingerprint(norm), string(norm.PrimaryEnv())
	if err := store.RunInTx(ctx, eng.kv, func(tx store.KVTx) error {
		rec, err := loadThreadBindingFromTx(tx, threadID)
		if err != nil {
			return err
		}
		if rec == nil {
			rec = &ThreadBindingRecord{SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 1, ProfileID: profileID, Source: bindingSourceManual, ActiveEnv: activeEnv, RouteFingerprint: routeFP, OriginWorkspaceID: wsID}
		}
		key := threadContextKey(profileID, routeFP, activeEnv)
		if rec.Contexts == nil {
			rec.Contexts = map[string]ThreadBindingContext{}
		}
		c := rec.Contexts[key]
		c.Profile, c.ActiveEnv, c.RouteFingerprint, c.WorkspaceID = bindingProfileFromRecord(norm), activeEnv, routeFP, wsID
		if c.Transports == nil {
			c.Transports = []string{"D01K900001"}
		}
		if c.Baselines == nil {
			c.Baselines = map[string]BindingBaseline{}
		}
		c.Baselines[objectKey] = BindingBaseline{Etag: etag, SHA: "sha-" + profileID, Hash: "hash-" + profileID, Paths: []string{filePath}}
		rec.Contexts[key] = c
		return saveThreadBindingInTx(tx, *rec)
	}); err != nil {
		t.Fatalf("seedProfileContextBaseline: %v", err)
	}
}

func forceRebindThreadProfile(eng *Engine, wsID, threadID, newProfileID string) error {
	ctx := context.Background()
	cfg, err := eng.settingsMgr.Load(ctx)
	if err != nil {
		return err
	}
	prof, ok := cfg.Profiles[newProfileID]
	if !ok {
		return errors.New("profile not found: " + newProfileID)
	}
	norm := normalizeLandscapeProfile(prof)
	routeFP, activeEnv := profileRouteFingerprint(norm), string(norm.PrimaryEnv())
	return store.RunInTx(ctx, eng.kv, func(tx store.KVTx) error {
		rec, err := loadThreadBindingFromTx(tx, threadID)
		if err != nil {
			return err
		}
		if rec == nil {
			rec = &ThreadBindingRecord{SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 1, OriginWorkspaceID: wsID, Source: bindingSourceManual}
		}
		rec.ProfileID, rec.ActiveEnv, rec.RouteFingerprint, rec.Detached = norm.ID, activeEnv, routeFP, false
		rec.Version++
		rec.UpdatedAt = eng.bindingNow().UTC().Format(time.RFC3339Nano)
		key := threadContextKey(norm.ID, routeFP, activeEnv)
		if rec.Contexts == nil {
			rec.Contexts = map[string]ThreadBindingContext{}
		}
		if !hasKey(rec.Contexts, key) {
			rec.Contexts[key] = newThreadBindingContext(norm, activeEnv, routeFP, wsID)
		}
		return saveThreadBindingInTx(tx, *rec)
	})
}

func makeWriteReportStep(t *testing.T, name, path, etag, source string) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"tool": "sap_write_source", "path": path, "args": map[string]any{"type": "REPORT", "name": name, "expectedEtag": etag, "source": source}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func commitScopeTestPR(t *testing.T, eng *Engine, wsID, wsDir, branch, profileID, ownerThreadID, baseEnv, title, objName, relPath, etag, src string) *sappr.SapPullRequest {
	t.Helper()
	res, err := eng.prMgr.Commit(context.Background(), sappr.CommitRequest{
		WorkspaceID: wsID, WorktreePath: wsDir, Branch: branch, ProfileID: profileID, OwnerThreadID: ownerThreadID,
		CreateNew: true, RequestedTransport: "D01K900001", BaseEnv: baseEnv, Title: title, Message: "commit",
		Files: map[string][]byte{relPath: []byte(src)}, Steps: []json.RawMessage{makeWriteReportStep(t, objName, relPath, etag, src)},
		Author: sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"},
	})
	if err != nil {
		t.Fatalf("prMgr.Commit(%s): %v", title, err)
	}
	return res.PR
}

func waitForMergeJob(t *testing.T, eng *Engine, jobID string) *sappr.SapPrMergeJob {
	t.Helper()
	waitCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	job, err := eng.jobRunner.Wait(waitCtx, jobID)
	if err != nil {
		t.Fatalf("Wait job %s: %v", jobID, err)
	}
	return &sappr.SapPrMergeJob{JobID: job.ID, State: job.State, ErrorCode: job.ErrorCode, ErrorMessage: job.ErrorMessage}
}

func newCountingSAPServer(t *testing.T, label, etagPrefix string, onRead, onWrite func()) (*httptest.Server, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var reads, writes atomic.Int32
	var mu sync.Mutex
	sources := map[string][]string{"ZREP_THR": {"REPORT zrep_thr."}, "ZREP_ONE": {"REPORT zrep_one."}, "ZREP_TWO": {"REPORT zrep_two."}}
	etags := map[string]string{"ZREP_THR": `"` + etagPrefix + `-1"`, "ZREP_ONE": `"` + etagPrefix + `-1"`, "ZREP_TWO": `"` + etagPrefix + `-1"`}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/system/systems":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"id": "D01", "client": "100", "label": label}, {"id": "D02", "client": "200", "label": label + " 2"}, {"id": "T01", "client": "100", "label": "TEST"}, {"id": "P01", "client": "100", "label": "PRD"}})
		case strings.HasPrefix(r.URL.Path, "/api/ide/locks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "REPORT", "name": strings.ToUpper(filepath.Base(r.URL.Path)), "locked": false, "owner": nil, "own": false})
		case r.Method == http.MethodPost && r.URL.Path == "/api/ide/objects/transport-status":
			var req []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			out := make([]map[string]any, len(req))
			for i, it := range req {
				out[i] = map[string]any{"type": it["type"], "name": it["name"], "packageName": "ZPKG", "supported": true, "entries": []any{}}
			}
			_ = json.NewEncoder(w).Encode(out)
		case strings.HasPrefix(r.URL.Path, "/api/ide/status/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "REPORT", "name": strings.ToUpper(filepath.Base(r.URL.Path)), "packageName": "ZPKG", "supported": true, "entries": []any{}})
		case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/source"):
			reads.Add(1)
			parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
			name := strings.ToUpper(parts[len(parts)-2])
			mu.Lock()
			lines, et := append([]string(nil), sources[name]...), etags[name]
			mu.Unlock()
			if onRead != nil {
				onRead()
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "REPORT", "name": name, "etag": et, "lines": lines})
		case r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/source"):
			writes.Add(1)
			var body struct {
				Source string   `json:"source"`
				Lines  []string `json:"lines"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
			name, lines, newETag := strings.ToUpper(parts[len(parts)-2]), body.Lines, `"`+etagPrefix+`-2"`
			if len(lines) == 0 && body.Source != "" {
				lines = sappr.SplitTextLines(body.Source)
			}
			mu.Lock()
			sources[name], etags[name] = lines, newETag
			mu.Unlock()
			if onWrite != nil {
				onWrite()
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "REPORT", "name": name, "etag": newETag, "lines": lines})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &reads, &writes
}

func wrapFakeSAPWithCounters(t *testing.T, upstream *httptest.Server, onTransportStatus func(), onWrite func(r *http.Request)) (*httptest.Server, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var reads, writes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		isSource := strings.Contains(r.URL.Path, "/source")
		if isSource && r.Method == http.MethodGet {
			reads.Add(1)
		} else if isSource && r.Method == http.MethodPut {
			writes.Add(1)
			upstream.Config.Handler.ServeHTTP(w, r)
			if onWrite != nil {
				onWrite(r)
			}
			return
		}
		upstream.Config.Handler.ServeHTTP(w, r)
		if r.Method == http.MethodPost && r.URL.Path == "/api/ide/objects/transport-status" && onTransportStatus != nil {
			onTransportStatus()
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &reads, &writes
}

func TestPRScope_RegularPRNeverWritesThroughProfileB(t *testing.T) {
	t.Parallel()
	sapA, _, writesA := newCountingSAPServer(t, "DEV-A", "etag-a", nil, nil)
	sapB, readsB, writesB := newCountingSAPServer(t, "DEV-B", "etag-b", nil, nil)
	eng, _, wsID, wsDir, profileA := setupThreadScopedPREngine(t, sapA)
	profileB := saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapB.URL, "b")
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-a", profileA)
	pr := commitScopeTestPR(t, eng, wsID, wsDir, "feat/scope-a", profileA, "th-a", sappr.BaseEnvDEV, "PR A", "ZREP_THR", "src/zrep_thr.prog.abap", `"etag-a-1"`, "REPORT zrep_thr.\nWRITE 'a'.\n")
	if err := forceRebindThreadProfile(eng, wsID, "th-a", profileB); err != nil {
		t.Fatal(err)
	}

	backend := &engineMergeBackend{engine: eng}
	if _, err := backend.ResolveExecutionScope(ctx, pr); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMismatchedBinding) || !sappr.IsCode(err, sappr.ErrCodeScopeMismatch) {
		t.Fatalf("expected mismatched_binding/%s, got %v", sappr.ErrCodeScopeMismatch, err)
	}
	if _, err := backend.ExecuteStep(ctx, nil, pr, sappr.ExtractMergeSteps(pr)[0], "D01K900001", `"etag-a-1"`, true); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMismatchedBinding) {
		t.Fatalf("expected ExecuteStep mismatch error, got %v", err)
	}
	payload, _ := json.Marshal(map[string]any{"prId": pr.ID})
	rpcRes := eng.CallRPC(ctx, "sap.pr.merge", payload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-a"})
	if !rpcRes.OK {
		t.Fatalf("sap.pr.merge RPC failed: %s", rpcRes.Error)
	}
	if job := waitForMergeJob(t, eng, rpcRes.Data.(map[string]any)["jobId"].(string)); job.ErrorCode != sappr.ErrCodeScopeMismatch || writesA.Load() != 0 || writesB.Load() != 0 || readsB.Load() != 0 {
		t.Fatalf("unexpected merge outcome: job=%+v wA=%d wB=%d rB=%d", job, writesA.Load(), writesB.Load(), readsB.Load())
	}
}

func TestPRScope_SwitchingActiveUIThreadDoesNotChangeDestination(t *testing.T) {
	t.Parallel()
	fakeA := fakesaptest.New()
	t.Cleanup(fakeA.Close)
	etagA := fakeA.SeedSource("REPORT", "ZREP_THR", "ZPKG", []string{"REPORT zrep_thr."}, true)
	fakeA.SeedTransport("D01K900001", "", "TESTUSER", "D", "K", "PR A transport")
	fakeA.SeedTransport("D01K900002", "D01K900001", "TESTUSER", "D", "S", "PR A task")
	sapB, readsB, writesB := newCountingSAPServer(t, "DEV-B", "etag-b", nil, nil)
	eng, _, wsID, wsDir, profileA := setupThreadScopedPREngine(t, fakeA.Server())
	profileB := saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapB.URL, "b")
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-owner-a", profileA)
	bindThreadProfile(t, eng, wsID, "th-ui-b", profileB)
	pr := commitScopeTestPR(t, eng, wsID, wsDir, "feat/ui-switch", profileA, "th-owner-a", sappr.BaseEnvDEV, "PR A", "ZREP_THR", "src/zrep_thr.prog.abap", etagA, "REPORT zrep_thr.\nWRITE 'from-a'.\n")
	payload, _ := json.Marshal(map[string]any{"prId": pr.ID})
	focusCtx := withCallerFocus(ctx, &protocol.RpcCaller{Surface: "panel", WorkspaceId: wsID, ThreadId: "th-ui-b"})
	rpcRes := eng.CallRPC(focusCtx, "sap.pr.merge", payload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-ui-b"})
	if !rpcRes.OK {
		t.Fatalf("sap.pr.merge: %s", rpcRes.Error)
	}
	if job := waitForMergeJob(t, eng, rpcRes.Data.(map[string]any)["jobId"].(string)); job.State != "succeeded" || readsB.Load() != 0 || writesB.Load() != 0 {
		t.Fatalf("unexpected merge via ui-b: job=%+v rB=%d wB=%d", job, readsB.Load(), writesB.Load())
	}

	legacyPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/legacy-no-focus", profileA, "", sappr.BaseEnvDEV, "Legacy PR", "ZREP_THR", "src/zrep_thr.prog.abap", etagA, "REPORT zrep_thr.\nWRITE 'legacy'.\n")
	ambientCtx := withCallerFocus(ctx, &protocol.RpcCaller{Surface: "panel", WorkspaceId: wsID, ThreadId: "th-owner-a"})
	if got := effectivePROwnerThreadID(ambientCtx, legacyPR); got != "" {
		t.Fatalf("must ignore ambient focus, got %q", got)
	}
	if _, err := eng.resolvePRThreadContext(ambientCtx, legacyPR, true); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMissingBinding) || !sappr.IsCode(err, ErrCodeThreadRequired) {
		t.Fatalf("expected missing_binding/%s, got %v", ErrCodeThreadRequired, err)
	}
}

func TestPRScope_BindingChangeAfterPreflightStopsNextWrite(t *testing.T) {
	t.Parallel()
	var switchOnce sync.Once
	var eng *Engine
	var wsID, profileB string
	fakeA := fakesaptest.New()
	t.Cleanup(fakeA.Close)
	etagA := fakeA.SeedSource("REPORT", "ZREP_ONE", "ZPKG", []string{"REPORT zrep_one."}, true)
	fakeA.SeedTransport("D01K900001", "", "TESTUSER", "D", "K", "PR transport")
	fakeA.SeedTransport("D01K900002", "D01K900001", "TESTUSER", "D", "S", "PR task")

	rebindErrCh := make(chan error, 1)
	proxyA, _, writesA := wrapFakeSAPWithCounters(t, fakeA.Server(), func() {
		switchOnce.Do(func() {
			if err := forceRebindThreadProfile(eng, wsID, "th-preflight", profileB); err != nil {
				rebindErrCh <- err
			}
		})
	}, nil)
	sapB, _, writesB := newCountingSAPServer(t, "DEV-B", "etag-b", nil, nil)
	var wsDir, profileA string
	eng, _, wsID, wsDir, profileA = setupThreadScopedPREngine(t, proxyA)
	profileB = saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapB.URL, "b")
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-preflight", profileA)
	pr := commitScopeTestPR(t, eng, wsID, wsDir, "feat/preflight-switch", profileA, "th-preflight", sappr.BaseEnvDEV, "PR rebind after preflight", "ZREP_ONE", "src/zrep_one.prog.abap", etagA, "REPORT zrep_one.\nWRITE 'changed'.\n")
	payload, _ := json.Marshal(map[string]any{"prId": pr.ID})
	rpcRes := eng.CallRPC(ctx, "sap.pr.merge", payload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-preflight"})
	if !rpcRes.OK {
		t.Fatalf("sap.pr.merge: %s", rpcRes.Error)
	}
	job := waitForMergeJob(t, eng, rpcRes.Data.(map[string]any)["jobId"].(string))
	select {
	case rErr := <-rebindErrCh:
		t.Fatal(rErr)
	default:
	}
	if job.ErrorCode != sappr.ErrCodeScopeMismatch || writesA.Load() != 0 || writesB.Load() != 0 {
		t.Fatalf("expected scope mismatch & 0 writes: job=%+v wA=%d wB=%d", job, writesA.Load(), writesB.Load())
	}
}

func TestPRScope_BindingChangeAfterSAPWritePreservesForeignBaseline(t *testing.T) {
	t.Parallel()
	var switchOnce sync.Once
	var eng *Engine
	var wsID, profileB string
	fakeA := fakesaptest.New()
	t.Cleanup(fakeA.Close)
	etagA := fakeA.SeedSource("REPORT", "ZREP_THR", "ZPKG", []string{"REPORT zrep_thr."}, true)
	fakeA.SeedTransport("D01K900001", "", "TESTUSER", "D", "K", "PR write transport")
	fakeA.SeedTransport("D01K900002", "D01K900001", "TESTUSER", "D", "S", "PR write task")

	rebindErrCh := make(chan error, 1)
	proxyA, _, writesA := wrapFakeSAPWithCounters(t, fakeA.Server(), nil, func(_ *http.Request) {
		switchOnce.Do(func() {
			if err := forceRebindThreadProfile(eng, wsID, "th-write", profileB); err != nil {
				rebindErrCh <- err
			}
		})
	})
	sapB, _, writesB := newCountingSAPServer(t, "DEV-B", "etag-b", nil, nil)
	var wsDir, profileA string
	eng, _, wsID, wsDir, profileA = setupThreadScopedPREngine(t, proxyA)
	profileB = saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapB.URL, "b")
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-write", profileA)
	seedProfileContextBaseline(t, eng, wsID, "th-write", profileA, "REPORT:ZREP_THR", "src/zrep_thr.prog.abap", `"etag-a-orig"`)
	seedProfileContextBaseline(t, eng, wsID, "th-write", profileB, "REPORT:ZREP_THR", "src/zrep_thr.prog.abap", `"etag-b-orig"`)
	pr := commitScopeTestPR(t, eng, wsID, wsDir, "feat/post-write-switch", profileA, "th-write", sappr.BaseEnvDEV, "PR rebind after write", "ZREP_THR", "src/zrep_thr.prog.abap", etagA, "REPORT zrep_thr.\nWRITE 'updated'.\n")

	payload, _ := json.Marshal(map[string]any{"prId": pr.ID})
	rpcRes := eng.CallRPC(ctx, "sap.pr.merge", payload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-write"})
	if !rpcRes.OK {
		t.Fatalf("sap.pr.merge: %s", rpcRes.Error)
	}
	job := waitForMergeJob(t, eng, rpcRes.Data.(map[string]any)["jobId"].(string))
	select {
	case rErr := <-rebindErrCh:
		t.Fatal(rErr)
	default:
	}
	if job.State != "succeeded" || writesA.Load() != 1 || writesB.Load() != 0 {
		t.Fatalf("expected 1 write to A, 0 to B: job=%+v wA=%d wB=%d", job, writesA.Load(), writesB.Load())
	}

	rec, err := eng.loadThreadBinding(ctx, "th-write")
	if err != nil || rec == nil || rec.ProfileID != profileB {
		t.Fatalf("unexpected thread binding: rec=%+v err=%v", rec, err)
	}
	cfg, _ := eng.settingsMgr.Load(ctx)
	fpA, fpB := profileRouteFingerprint(normalizeLandscapeProfile(cfg.Profiles[profileA])), profileRouteFingerprint(normalizeLandscapeProfile(cfg.Profiles[profileB]))
	if rec.Contexts[threadContextKey(profileB, fpB, "DEV")].Baselines["REPORT:ZREP_THR"].Etag != `"etag-b-orig"` ||
		rec.Contexts[threadContextKey(profileA, fpA, "DEV")].Baselines["REPORT:ZREP_THR"].Etag != `"etag-a-orig"` {
		t.Fatalf("baseline was mutated across binding switch")
	}

	writeRes := []sappr.StepWriteResult{{ObjectKey: "REPORT:ZREP_THR", Path: "src/zrep_thr.prog.abap", ActualETag: `"etag-a-2"`}}
	if directErr := eng.updateBindingBaselineETags(ctx, sappr.PRExecutionScope{WorkspaceID: wsID, OwnerThreadID: "th-write", ProfileID: profileA, RouteFingerprint: fpA, System: "D01", Client: "100"}, writeRes); !sappr.IsScopeErrorKind(directErr, sappr.ScopeErrorMismatchedBinding) || !sappr.IsCode(directErr, sappr.ErrCodeScopeMismatch) {
		t.Fatalf("expected profile mismatch error, got %v", directErr)
	}
	if routeErr := eng.updateBindingBaselineETags(ctx, sappr.PRExecutionScope{WorkspaceID: wsID, OwnerThreadID: "th-write", ProfileID: profileB, RouteFingerprint: "fp-stale-route", System: "D02", Client: "200"}, writeRes); !sappr.IsScopeErrorKind(routeErr, sappr.ScopeErrorMismatchedBinding) || !sappr.IsCode(routeErr, ErrCodeProfileRouteChanged) {
		t.Fatalf("expected route mismatch error, got %v", routeErr)
	}
	if rec.Contexts[threadContextKey(profileB, fpB, "DEV")].Baselines["REPORT:ZREP_THR"].Etag != `"etag-b-orig"` {
		t.Fatalf("profile B baseline mutated on route mismatch")
	}
}

func TestPRScope_LegacyNoCallerNoAutoPublishAndTestPrdProtected(t *testing.T) {
	t.Parallel()
	sapDEV, _, writesDEV := newCountingSAPServer(t, "DEV-1", "etag-d", nil, nil)
	sapTEST, _, writesTEST := newCountingSAPServer(t, "TEST-1", "etag-t", nil, nil)
	sapPRD, _, writesPRD := newCountingSAPServer(t, "PRD-1", "etag-p", nil, nil)
	eng, _, wsID, wsDir, profileDEV := setupThreadScopedPREngine(t, sapDEV)
	profileTEST := saveSyntheticProfileForScopeTest(t, eng, "TEST 1", "T01", "100", "TEST", sapTEST.URL, "tst")
	profilePRD := saveSyntheticProfileForScopeTest(t, eng, "PRD 1", "P01", "100", "PRD", sapPRD.URL, "prd")
	ctx := context.Background()

	legacyPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/legacy-startup", profileDEV, "", sappr.BaseEnvDEV, "Legacy PR", "ZREP_THR", "src/zrep_thr.prog.abap", `"etag-d-1"`, "REPORT zrep_thr.\nWRITE 'legacy-startup'.\n")
	if _, _, err := eng.prMgr.TransitionState(ctx, legacyPR.ID, sappr.StateMerging, sappr.TransitionOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := eng.prMgr.IssueApprovalGrant(ctx, legacyPR.ID, sappr.SapPrActor{Kind: "user", ID: "u1"}, time.Hour); err != nil {
		t.Fatal(err)
	}
	if recovered, err := eng.mergeRunner.RecoverOnStartup(ctx); err != nil || recovered != 1 {
		t.Fatalf("RecoverOnStartup: n=%d err=%v", recovered, err)
	}
	activeJobs, _ := eng.jobRunner.ListActive(ctx)
	for _, aj := range activeJobs {
		if aj.PrID == legacyPR.ID {
			_ = waitForMergeJob(t, eng, aj.ID)
		}
	}
	if afterLegacy, _ := eng.prMgr.Get(ctx, legacyPR.ID); afterLegacy.State != sappr.StateNeedsAttention || afterLegacy.LastReconcile == nil || afterLegacy.LastReconcile.ConflictReason != ErrCodeThreadRequired || writesDEV.Load() != 0 {
		t.Fatalf("legacy PR without caller must stop in needs_attention/THREAD_REQUIRED with 0 writes: %+v wDEV=%d", afterLegacy, writesDEV.Load())
	}

	for _, tc := range []struct {
		name, threadID, profileID, baseEnv string
		writes                             *atomic.Int32
	}{
		{"test_profile", "th-test", profileTEST, sappr.BaseEnvTEST, writesTEST},
		{"prd_profile", "th-prd", profilePRD, sappr.BaseEnvPRD, writesPRD},
		{"dev_profile_with_prd_base_env", "th-dev-prd", profileDEV, sappr.BaseEnvPRD, writesDEV},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bindThreadProfile(t, eng, wsID, tc.threadID, tc.profileID)
			pr := commitScopeTestPR(t, eng, wsID, wsDir, "feat/"+tc.name, tc.profileID, tc.threadID, tc.baseEnv, tc.name, "ZREP_THR", "src/zrep_thr.prog.abap", `"etag-t-1"`, "REPORT zrep_thr.\nWRITE 'blocked'.\n")
			backend := &engineMergeBackend{engine: eng}
			var pde *policy.PolicyDeniedError
			if _, err := backend.ExecuteStep(ctx, nil, pr, sappr.ExtractMergeSteps(pr)[0], "D01K900001", `"etag-t-1"`, true); !errors.As(err, &pde) || pde.SAPCode != policy.CodeLandscapeWriteForbidden {
				t.Fatalf("expected ExecuteStep LANDSCAPE_WRITE_FORBIDDEN, got %v", err)
			}
			pde = nil
			if _, err := backend.CreateTransport(ctx, nil, pr, "blocked"); !errors.As(err, &pde) || pde.SAPCode != policy.CodeLandscapeWriteForbidden {
				t.Fatalf("expected CreateTransport LANDSCAPE_WRITE_FORBIDDEN, got %v", err)
			}
			if tc.writes.Load() != 0 {
				t.Fatalf("expected 0 writes for %s, got %d", tc.name, tc.writes.Load())
			}
		})
	}
}

func TestPRScope_DistinguishesMissingAndMismatchedAndRouteChange(t *testing.T) {
	t.Parallel()
	sapA, _, _ := newCountingSAPServer(t, "DEV-A", "etag-a", nil, nil)
	sapOther, _, _ := newCountingSAPServer(t, "DEV-OTHER", "etag-o", nil, nil)
	eng, _, wsID, wsDir, profileA := setupThreadScopedPREngine(t, sapA)
	profileB := saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapOther.URL, "b")
	ctx, backend := context.Background(), &engineMergeBackend{engine: eng}

	if _, err := backend.ResolveExecutionScope(ctx, &sappr.SapPullRequest{ID: "pr-missing-tid", WorkspaceID: wsID, ProfileID: profileA}); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMissingBinding) || !sappr.IsCode(err, ErrCodeThreadRequired) {
		t.Fatalf("expected missing_binding/%s, got %v", ErrCodeThreadRequired, err)
	}
	if _, err := backend.ResolveExecutionScope(ctx, &sappr.SapPullRequest{ID: "pr-unbound", WorkspaceID: wsID, ProfileID: profileA, OwnerThreadID: "th-never"}); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMissingBinding) || !sappr.IsCode(err, ErrCodeProfileNotFound) {
		t.Fatalf("expected missing_binding/%s, got %v", ErrCodeProfileNotFound, err)
	}
	bindThreadProfile(t, eng, wsID, "th-mismatch", profileB)
	var se *sappr.PRScopeError
	if _, err := backend.ResolveExecutionScope(ctx, &sappr.SapPullRequest{ID: "pr-mismatch", WorkspaceID: wsID, ProfileID: profileA, OwnerThreadID: "th-mismatch"}); !errors.As(err, &se) || se.Kind != sappr.ScopeErrorMismatchedBinding || se.Field != "profile" || !sappr.IsCode(err, sappr.ErrCodeScopeMismatch) {
		t.Fatalf("expected mismatched_binding(profile), got %+v (%v)", se, err)
	}

	bindThreadProfile(t, eng, wsID, "th-route", profileA)
	rec, _ := eng.loadThreadBinding(ctx, "th-route")
	rec.RouteFingerprint = "fp-different-route"
	rawRec, _ := json.Marshal(rec)
	_ = eng.kv.Set(ctx, canonical.ThreadBindingKey("th-route"), rawRec)
	if _, err := backend.ResolveExecutionScope(ctx, &sappr.SapPullRequest{ID: "pr-route", WorkspaceID: wsID, WorktreePath: wsDir, ProfileID: profileA, OwnerThreadID: "th-route"}); !sappr.IsScopeErrorKind(err, sappr.ScopeErrorMismatchedBinding) || !sappr.IsCode(err, ErrCodeProfileRouteChanged) {
		t.Fatalf("expected route changed error, got %v", err)
	}

	// Legacy empty RouteFingerprint allows updateBindingBaselineETags.
	bindThreadProfile(t, eng, wsID, "th-legacy-fp", profileA)
	seedProfileContextBaseline(t, eng, wsID, "th-legacy-fp", profileA, "REPORT:ZREP_THR", "src/zrep_thr.prog.abap", `"etag-a-1"`)
	legRec, _ := eng.loadThreadBinding(ctx, "th-legacy-fp")
	legRec.RouteFingerprint = ""
	rawLeg, _ := json.Marshal(legRec)
	_ = eng.kv.Set(ctx, canonical.ThreadBindingKey("th-legacy-fp"), rawLeg)
	legScope, _, err := backend.engine.resolvePRScopeContext(ctx, &sappr.SapPullRequest{ID: "pr-legacy-fp", WorkspaceID: wsID, ProfileID: profileA, OwnerThreadID: "th-legacy-fp"}, false)
	if err != nil || eng.updateBindingBaselineETags(ctx, legScope, []sappr.StepWriteResult{{ObjectKey: "REPORT:ZREP_THR", Path: "src/zrep_thr.prog.abap", ActualETag: `"etag-a-2"`}}) != nil {
		t.Fatalf("legacy empty fp should pass updateBindingBaselineETags: err=%v", err)
	}

	// ResumeMerge on needs_attention PR with mismatched binding keeps state & issues no grant.
	bindThreadProfile(t, eng, wsID, "th-resume-mismatch", profileA)
	naPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/resume-mismatch", profileA, "th-resume-mismatch", sappr.BaseEnvDEV, "Needs attention resume", "ZREP_THR", "src/zrep_thr.prog.abap", `"etag-a-1"`, "REPORT zrep_thr.\nWRITE 'r'.\n")
	_, _, _ = eng.prMgr.TransitionState(ctx, naPR.ID, sappr.StateNeedsAttention, sappr.TransitionOptions{})
	_ = forceRebindThreadProfile(eng, wsID, "th-resume-mismatch", profileB)
	if _, _, rErr := eng.mergeRunner.ResumeMerge(ctx, sappr.MergeStartRequest{PrID: naPR.ID, ExpectedHeadSha: naPR.HeadCommitOID, ApprovedBy: sappr.SapPrActor{Kind: "user", ID: "u1"}}); !sappr.IsScopeErrorKind(rErr, sappr.ScopeErrorMismatchedBinding) || !sappr.IsCode(rErr, sappr.ErrCodeScopeMismatch) {
		t.Fatalf("expected ResumeMerge mismatch, got %v", rErr)
	}
	if afterNA, _ := eng.prMgr.Get(ctx, naPR.ID); afterNA.State != sappr.StateNeedsAttention || (afterNA.ApprovalGrant != nil && !afterNA.ApprovalGrant.Revoked) {
		t.Fatalf("ResumeMerge mutated state/grant: %+v", afterNA)
	}

	// rpcPrSyncBaseline rejects mid-flight binding switch before mutating StepBaseETags.
	var syncSwitchOnce sync.Once
	var syncEng *Engine
	var syncWSID, syncWSDir, syncProfileA, syncProfileB string
	syncRebindErrCh := make(chan error, 1)
	fakeSync := fakesaptest.New()
	t.Cleanup(fakeSync.Close)
	etagSync := fakeSync.SeedSource("REPORT", "ZREP_SYNC", "ZPKG", []string{"REPORT zrep_sync."}, true)
	fakeSync.SeedTransport("D01K900001", "", "TESTUSER", "D", "K", "Sync transport")
	proxySync, _, _ := wrapFakeSAPWithCounters(t, fakeSync.Server(), func() {
		syncSwitchOnce.Do(func() {
			if err := forceRebindThreadProfile(syncEng, syncWSID, "th-sync-switch", syncProfileB); err != nil {
				syncRebindErrCh <- err
			}
		})
	}, nil)
	syncEng, _, syncWSID, syncWSDir, syncProfileA = setupThreadScopedPREngine(t, proxySync)
	syncProfileB = saveSyntheticProfileForScopeTest(t, syncEng, "DEV B", "D02", "200", "DEV", sapOther.URL, "sync-b")
	bindThreadProfile(t, syncEng, syncWSID, "th-sync-switch", syncProfileA)
	syncPR := commitScopeTestPR(t, syncEng, syncWSID, syncWSDir, "feat/sync-switch", syncProfileA, "th-sync-switch", sappr.BaseEnvDEV, "SyncBaseline rebind", "ZREP_SYNC", "src/zrep_sync.prog.abap", etagSync, "REPORT zrep_sync.\nWRITE 's'.\n")
	syncPayload, _ := json.Marshal(map[string]any{"prId": syncPR.ID})
	syncRes := syncEng.CallRPC(ctx, "sap.pr.syncBaseline", syncPayload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: syncWSID, ThreadId: "th-sync-switch"})
	select {
	case rErr := <-syncRebindErrCh:
		t.Fatal(rErr)
	default:
	}
	if afterSync, _ := syncEng.prMgr.Get(ctx, syncPR.ID); syncRes.OK || syncRes.Code != sappr.ErrCodeScopeMismatch || afterSync.UpdatedAt != syncPR.UpdatedAt {
		t.Fatalf("syncBaseline must fail with %s without mutation: res=%+v", sappr.ErrCodeScopeMismatch, syncRes)
	}
}

func TestPRScope_RpcPrRecheckLegacyCallerThread(t *testing.T) {
	t.Parallel()
	fakeA := fakesaptest.New()
	t.Cleanup(fakeA.Close)
	etagA := fakeA.SeedSource("REPORT", "ZREP_THR", "ZPKG", []string{"REPORT zrep_thr."}, true)
	fakeA.SeedTransport("D01K900001", "", "TESTUSER", "D", "K", "Recheck transport")
	proxyA, readsA, _ := wrapFakeSAPWithCounters(t, fakeA.Server(), nil, nil)
	sapB, readsB, _ := newCountingSAPServer(t, "DEV-B", "etag-b", nil, nil)
	eng, _, wsID, wsDir, profileA := setupThreadScopedPREngine(t, proxyA)
	profileB := saveSyntheticProfileForScopeTest(t, eng, "DEV B", "D02", "200", "DEV", sapB.URL, "recheck-b")
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-legacy-recheck", profileA)
	bindThreadProfile(t, eng, wsID, "th-wrong-recheck", profileB)
	bindThreadProfile(t, eng, wsID, "th-owner-recheck", profileA)
	legacyPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/legacy-recheck", profileA, "", sappr.BaseEnvDEV, "Legacy recheck", "ZREP_THR", "src/zrep_thr.prog.abap", etagA, "REPORT zrep_thr.\nWRITE 'recheck'.\n")

	runRecheck := func(callCtx context.Context, prID, callerThreadID string) string {
		t.Helper()
		payload, _ := json.Marshal(map[string]any{"prId": prID, "checks": []string{sappr.CheckKindPreflightEtag}})
		res := eng.CallRPC(callCtx, "sap.pr.recheck", payload, &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: callerThreadID})
		if !res.OK {
			t.Fatalf("sap.pr.recheck: %s", res.Error)
		}
		_ = waitForMergeJob(t, eng, res.Data.(map[string]any)["jobId"].(string))
		after, _ := eng.prMgr.Get(ctx, prID)
		for _, c := range after.Checks {
			if c.Kind == sappr.CheckKindPreflightEtag {
				return c.Status
			}
		}
		t.Fatalf("missing preflight_etag check")
		return ""
	}

	if st := runRecheck(ctx, legacyPR.ID, "th-legacy-recheck"); st != sappr.CheckStatusSuccess {
		t.Fatalf("expected legacy recheck success, got %q", st)
	}
	if after, _ := eng.prMgr.Get(ctx, legacyPR.ID); after.OwnerThreadID != "" {
		t.Fatalf("legacy OwnerThreadID must stay empty, got %q", after.OwnerThreadID)
	}
	readsBefore := readsA.Load()
	ambientCtx := withCallerFocus(ctx, &protocol.RpcCaller{Surface: "panel", WorkspaceId: wsID, ThreadId: "th-legacy-recheck"})
	if st := runRecheck(ambientCtx, legacyPR.ID, ""); st != sappr.CheckStatusSkipped || readsA.Load() != readsBefore {
		t.Fatalf("expected skipped without SAP reads: st=%q reads=%d->%d", st, readsBefore, readsA.Load())
	}
	if st := runRecheck(ctx, legacyPR.ID, "th-wrong-recheck"); st != sappr.CheckStatusSkipped || readsB.Load() != 0 {
		t.Fatalf("expected skipped on wrong profile: st=%q readsB=%d", st, readsB.Load())
	}
	ownedPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/owned-recheck", profileA, "th-owner-recheck", sappr.BaseEnvDEV, "Owned recheck", "ZREP_THR", "src/zrep_thr.prog.abap", etagA, "REPORT zrep_thr.\nWRITE 'recheck'.\n")
	if st := runRecheck(ctx, ownedPR.ID, "th-wrong-recheck"); st != sappr.CheckStatusSuccess || readsB.Load() != 0 {
		t.Fatalf("owned PR must use OwnerThreadID: st=%q readsB=%d", st, readsB.Load())
	}
}

func TestPRScope_CrossThreadHumanVsAgent(t *testing.T) {
	t.Parallel()
	fakeA := fakesaptest.New()
	t.Cleanup(fakeA.Close)
	etagA := fakeA.SeedSource("REPORT", "ZREP_CROSS", "ZPKG", []string{"REPORT zrep_cross."}, true)
	fakeA.SeedTransport("D01K900010", "", "TESTUSER", "D", "K", "Cross-thread transport")
	proxyA, _, _ := wrapFakeSAPWithCounters(t, fakeA.Server(), nil, nil)
	eng, _, wsID, wsDir, profileA := setupThreadScopedPREngine(t, proxyA)
	ctx := context.Background()

	bindThreadProfile(t, eng, wsID, "th-owner", profileA)
	openPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/cross-open", profileA, "th-owner", sappr.BaseEnvDEV, "Cross-thread open PR", "ZREP_CROSS", "src/zrep_cross.prog.abap", etagA, "REPORT zrep_cross.\nWRITE 'cross'.\n")

	humanOther := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-other-unbound"}
	agentOther := &protocol.RpcCaller{Surface: "agent", ContributionId: "sap", WorkspaceId: wsID, ThreadId: "th-other-agent"}

	// 1. sap.pr.recheck: human in another thread succeeds; agent in another thread gets SAP_PR_SCOPE_MISMATCH.
	recheckPayload, _ := json.Marshal(map[string]any{"prId": openPR.ID, "checks": []string{sappr.CheckKindPreflightEtag}})
	if res := eng.CallRPC(ctx, "sap.pr.recheck", recheckPayload, humanOther); !res.OK {
		t.Fatalf("human cross-thread sap.pr.recheck must succeed, got code=%s err=%s", res.Code, res.Error)
	} else if jobID, _ := res.Data.(map[string]any)["jobId"].(string); jobID != "" {
		_ = waitForMergeJob(t, eng, jobID)
	}
	if res := eng.CallRPC(ctx, "sap.pr.recheck", recheckPayload, agentOther); res.OK || res.Code != sappr.ErrCodeScopeMismatch {
		t.Fatalf("agent cross-thread sap.pr.recheck must fail with %s, got ok=%v code=%s err=%s", sappr.ErrCodeScopeMismatch, res.OK, res.Code, res.Error)
	}

	// 2. sap.pr.comment & sap.pr.submitReview: human in another (unbound) thread succeeds; agent in another thread gets SAP_PR_SCOPE_MISMATCH.
	commentPayload, _ := json.Marshal(map[string]any{"prId": openPR.ID, "body": "Human cross-thread comment"})
	if res := eng.CallRPC(ctx, "sap.pr.comment", commentPayload, humanOther); !res.OK {
		t.Fatalf("human cross-thread sap.pr.comment must succeed, got code=%s err=%s", res.Code, res.Error)
	}
	if res := eng.CallRPC(ctx, "sap.pr.comment", commentPayload, agentOther); res.OK || res.Code != sappr.ErrCodeScopeMismatch {
		t.Fatalf("agent cross-thread sap.pr.comment must fail with %s, got ok=%v code=%s err=%s", sappr.ErrCodeScopeMismatch, res.OK, res.Code, res.Error)
	}
	reviewPayload, _ := json.Marshal(map[string]any{"prId": openPR.ID, "verdict": "comment", "body": "LGTM from another thread"})
	if res := eng.CallRPC(ctx, "sap.pr.submitReview", reviewPayload, humanOther); !res.OK {
		t.Fatalf("human cross-thread sap.pr.submitReview must succeed, got code=%s err=%s", res.Code, res.Error)
	}

	// 3. sap.pr.postAtcRerun on merged PR: human in another thread succeeds; agent in another thread gets SAP_PR_SCOPE_MISMATCH.
	mergedPR := commitScopeTestPR(t, eng, wsID, wsDir, "feat/cross-merged", profileA, "th-owner", sappr.BaseEnvDEV, "Cross-thread merged PR", "ZREP_CROSS", "src/zrep_cross.prog.abap", etagA, "REPORT zrep_cross.\nWRITE 'merged'.\n")
	if _, _, err := eng.prMgr.TransitionState(ctx, mergedPR.ID, sappr.StateMerged, sappr.TransitionOptions{}); err != nil {
		t.Fatalf("transition merged PR: %v", err)
	}
	postAtcPayload, _ := json.Marshal(map[string]any{"prId": mergedPR.ID})
	if res := eng.CallRPC(ctx, "sap.pr.postAtcRerun", postAtcPayload, humanOther); !res.OK {
		t.Fatalf("human cross-thread sap.pr.postAtcRerun must succeed, got code=%s err=%s", res.Code, res.Error)
	}
	if res := eng.CallRPC(ctx, "sap.pr.postAtcRerun", postAtcPayload, agentOther); res.OK || res.Code != sappr.ErrCodeScopeMismatch {
		t.Fatalf("agent cross-thread sap.pr.postAtcRerun must fail with %s, got ok=%v code=%s err=%s", sappr.ErrCodeScopeMismatch, res.OK, res.Code, res.Error)
	}
}
