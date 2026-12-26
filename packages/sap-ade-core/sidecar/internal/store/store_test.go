package store

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}
type plainKVWrapper struct{ KVStore }
type sampleRecord struct {
	ID, State string
	Seq       int
}
type funcSink struct {
	name string
	fn   func(context.Context, AuditEvent) error
}

func newFakeClock(start time.Time) *fakeClock                      { return &fakeClock{now: start} }
func (c *fakeClock) Now() time.Time                                { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *fakeClock) Advance(d time.Duration)                       { c.mu.Lock(); c.now = c.now.Add(d); c.mu.Unlock() }
func (f funcSink) Name() string                                    { return f.name }
func (f funcSink) Append(ctx context.Context, ev AuditEvent) error { return f.fn(ctx, ev) }

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("err: %v", err)
	}
}
func eq[T comparable](t *testing.T, got, want T) {
	t.Helper()
	if got != want {
		t.Fatalf("got %v, want %v", got, want)
	}
}
func errOf[T any](_ T, err error) error          { return err }
func errOf2[A, B any](_ A, _ B, err error) error { return err }
func catchPanic(fn func()) (r any)               { defer func() { r = recover() }(); fn(); return }
func runConcurrent(t *testing.T, n int, fn func(int) error) {
	t.Helper()
	start, errCh := make(chan struct{}), make(chan error, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(id int) { defer wg.Done(); <-start; errCh <- fn(id) }(i)
	}
	close(start)
	wg.Wait()
	close(errCh)
	for err := range errCh {
		must(t, err)
	}
}
func openTestSQLite(t *testing.T, dir string) *SQLiteStore {
	t.Helper()
	var sq *SQLiteStore
	var err error
	if dir == "" {
		sq, err = OpenMemorySQLiteStore()
	} else {
		sq, err = OpenSQLiteStore(dir)
	}
	must(t, err)
	t.Cleanup(func() { _ = sq.Close() })
	return sq
}
func kvGet(t *testing.T, kv KVStore, k string) (string, bool) {
	t.Helper()
	raw, ok, err := kv.Get(context.Background(), k)
	must(t, err)
	return string(raw), ok
}
func readLines(t *testing.T, kv KVStore, stream string, n int) []string {
	t.Helper()
	lines, err := kv.ReadLines(context.Background(), stream, n)
	must(t, err)
	return lines
}
func sqliteObjs(t *testing.T, db *sql.DB, kind string) []string {
	t.Helper()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%' ORDER BY name`, kind)
	out, err := scanKeyRows(rows, err)
	must(t, err)
	return out
}
func checkMode(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	if runtime.GOOS != "windows" {
		st, err := os.Stat(path)
		must(t, err)
		eq(t, st.Mode().Perm(), want)
	}
}
func checkPragmas(t *testing.T, db *sql.DB, want map[string]string) {
	t.Helper()
	for name, w := range want {
		var got string
		must(t, db.QueryRow(`PRAGMA `+name+`;`).Scan(&got))
		if !strings.EqualFold(got, w) {
			t.Fatalf("PRAGMA %s = %q, want %q", name, got, w)
		}
	}
}
func closeOnce(t *testing.T, ch chan struct{}) func() {
	t.Helper()
	fn := sync.OnceFunc(func() { close(ch) })
	t.Cleanup(fn)
	return fn
}
func awaitCh[T any](t *testing.T, ch <-chan T, label string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatalf("timeout: %s", label)
		var zero T
		return zero
	}
}
func holdWriteTx(t *testing.T, s *SQLiteStore, key string) (func(), <-chan error) {
	t.Helper()
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	unblock := closeOnce(t, release)
	go func() {
		done <- s.RunInTx(context.Background(), func(tx KVTx) error {
			if err := tx.Set(key, json.RawMessage(`"held"`)); err != nil {
				return err
			}
			close(entered)
			<-release
			return nil
		})
	}()
	awaitCh(t, entered, "holder tx")
	return unblock, done
}

func TestSQLiteStore_ModesStreamsAndStmtCache(t *testing.T) {
	t.Parallel()
	ctx, spSub := context.Background(), "dir with spaces #1 %20"
	if runtime.GOOS != "windows" {
		spSub += " ?q=1"
	}
	for _, tc := range []struct {
		name, sub, syncMode string
		checkPerms, fast    bool
	}{{"prod", "", "1", true, false}, {"fast_disk", "", "0", false, true}, {"special_path", spSub, "1", false, false}} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			dir, openFn := filepath.Join(t.TempDir(), tc.sub), OpenSQLiteStore
			if tc.fast {
				openFn = OpenFastDiskSQLiteStore
			}
			s, err := openFn(dir)
			must(t, err)
			for _, kv := range [][2]string{{"k1", `{"v":1}`}, {"k2", `[1,2]`}, {"k1", `{"v":2}`}} {
				must(t, s.Set(ctx, kv[0], json.RawMessage(kv[1])))
			}
			checkPragmas(t, s.db, map[string]string{"journal_mode": "wal", "synchronous": tc.syncMode, "foreign_keys": "1", "busy_timeout": "5000"})
			if tc.checkPerms {
				checkMode(t, dir, 0o700)
				checkMode(t, filepath.Join(dir, sqliteDBFileName), 0o600)
			}
			must(t, errors.Join(s.AppendLine(ctx, "audit.jsonl", `{"a":1}`), s.AppendLine(ctx, "audit.jsonl", `{"a":2}`)))
			eq(t, s.AppendLine(ctx, "../escape.jsonl", "x") != nil && s.AppendLine(ctx, "sub/audit.jsonl", "x") != nil, true)
			must(t, s.Close())

			s2, err := openFn(dir)
			must(t, err)
			t.Cleanup(func() { _ = s2.Close() })
			v, ok := kvGet(t, s2, "k1")
			keys, eK := s2.Keys(ctx)
			d1, e1 := s2.Delete(ctx, "k2")
			d2, e2 := s2.Delete(ctx, "k2")
			must(t, errors.Join(eK, e1, e2))
			eq(t, ok && v == `{"v":2}` && slices.Equal(keys, []string{"k1", "k2"}) && d1 && !d2 && len(readLines(t, s2, "audit.jsonl", 0)) == 2 && slices.Equal(readLines(t, s2, "audit.jsonl", 1), []string{`{"a":2}`}), true)
		})
	}

	t.Run("memory_streams_stmt_cache_and_close_race", func(t *testing.T) {
		t.Parallel()
		sq, err := OpenMemorySQLiteStore()
		must(t, err)
		eq(t, len(readLines(t, sq, "audit.jsonl", 0)) == 0 && sq.AppendLine(ctx, "../escape.jsonl", "x") != nil && sq.AppendLine(ctx, "sub/audit.jsonl", "x") != nil, true)
		for _, l := range []string{"line-1\r\ncontinued", "line-2", "line-3"} {
			must(t, sq.AppendLine(ctx, "audit.jsonl", l))
		}
		tail := readLines(t, sq, "audit.jsonl", 2)
		tail[0] = "mutated"
		eq(t, slices.Equal(readLines(t, sq, "audit.jsonl", 0), []string{"line-1  continued", "line-2", "line-3"}) && slices.Equal(readLines(t, sq, "audit.jsonl", 2), []string{"line-2", "line-3"}), true)

		st1, e1 := sq.PrepareCached(ctx, kvGetSQL)
		st2, e2 := sq.PrepareCached(ctx, "\n  "+kvGetSQL+"\t")
		must(t, errors.Join(e1, e2, sq.Set(ctx, "a", json.RawMessage(`1`))))
		_, _, _ = sq.Get(ctx, "a")
		_, _ = sq.Keys(ctx)
		_, _ = sq.Delete(ctx, "a")
		eq(t, st1 == st2 && sq.CachedStmtCount() == 4, true)

		const customQ, rbQ = `SELECT COUNT(*) FROM sap_ade_kv WHERE key >= ?`, `SELECT key FROM sap_ade_kv WHERE key = ?`
		for run := 1; run <= 3; run++ {
			var n int
			must(t, sq.WithinReadTx(ctx, func(tx *sql.Tx) error { return sq.QueryRowTxCached(ctx, tx, customQ, "a").Scan(&n) }))
			eq(t, n == 0 && (sq.CachedStmt(customQ) != nil) == (run >= 2), true)
		}
		sentinel := errors.New("rb")
		for i := 0; i < 2; i++ {
			eq(t, errors.Is(sq.WithinTx(ctx, func(tx *sql.Tx) error {
				if rows, e := sq.QueryTxCached(ctx, tx, rbQ, "x"); e == nil {
					_ = rows.Close()
				}
				return sentinel
			}), sentinel), true)
		}
		var nilStore *SQLiteStore
		must(t, errors.Join(nilStore.Close(), sq.Close(), sq.Close()))
		eq(t, sq.CachedStmt(rbQ) == nil && sq.CachedStmtCount() == 0, true)
		for _, err := range []error{errOf(sq.PrepareCached(ctx, kvGetSQL)), errOf2(sq.Get(ctx, "a")), sq.Set(ctx, "a", json.RawMessage(`1`)), errOf(sq.Delete(ctx, "a")), errOf(sq.Keys(ctx)), sq.RunInTx(ctx, func(KVTx) error { return nil })} {
			eq(t, errors.Is(err, ErrStoreClosed), true)
		}

		sq2, err := OpenMemorySQLiteStore()
		must(t, errors.Join(err, sq2.EnsurePublicationSchema(ctx)))
		halfway := make(chan struct{}, 8)
		go func() { <-halfway; _ = sq2.Close() }()
		runConcurrent(t, 8, func(id int) error {
			for i := 0; i < 40; i++ {
				if i == 10 {
					halfway <- struct{}{}
				}
				k := fmt.Sprintf("k-%d-%d", id, i%5)
				_ = sq2.Set(ctx, k, json.RawMessage(`{"v":1}`))
				_, _, _ = sq2.Get(ctx, k)
				_ = sq2.RunInTx(ctx, func(tx KVTx) error { _ = tx.Set(k, json.RawMessage(`{"v":2}`)); _, _, e := tx.Get(k); return e })
				_ = sq2.RunReadTx(ctx, func(tx KVTx) error { _, e := tx.Keys(); return e })
				_, _ = sq2.PrepareCached(ctx, `SELECT COUNT(*) FROM pull_requests WHERE profile_id = ?`)
			}
			return nil
		})
		must(t, sq2.Close())
		eq(t, sq2.CachedStmtCount(), 0)
	})
}

func TestPublicationSchema_MigrationsConstraintsAndTxCarrier(t *testing.T) {
	t.Parallel()
	ctx, dir := context.Background(), t.TempDir()
	sq, err := OpenSQLiteStore(dir)
	must(t, err)
	eq(t, slices.Equal(sqliteObjs(t, sq.db, "table"), []string{"sap_ade_kv"}), true)
	must(t, sq.Set(ctx, "pre", json.RawMessage(`{"ok":true}`)))
	runConcurrent(t, 8, func(int) error { return sq.EnsurePublicationSchema(ctx) })

	wantTables := []string{"approval_grants", "jobs", "mutation_receipts", "pr_commits", "pr_profile_sequences", "publication_attempts", "publication_schema_migrations", "pull_requests", "sap_ade_kv"}
	eq(t, slices.Equal(sqliteObjs(t, sq.db, "table"), wantTables), true)
	gotIdx := sqliteObjs(t, sq.db, "index")
	for _, w := range []string{"idx_approval_grants_one_active_per_pr", "idx_approval_grants_pr_history", "idx_jobs_active", "idx_jobs_active_pr", "idx_jobs_pr_history", "idx_jobs_workspace_recent", "idx_mutation_receipts_pr_commit", "idx_mutation_receipts_uncertain", "idx_pr_commits_oid", "idx_publication_attempts_job", "idx_publication_attempts_pr_epoch", "idx_pull_requests_active_owner", "idx_pull_requests_active_profile", "idx_pull_requests_active_ws", "idx_pull_requests_depends_on", "idx_pull_requests_profile_num"} {
		eq(t, slices.Contains(gotIdx, w), true)
	}
	v, ok := kvGet(t, sq, "pre")
	var migCount, migVer int
	var migName, migAt, afterAt string
	must(t, errors.Join(
		sq.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM publication_schema_migrations`).Scan(&migCount),
		sq.db.QueryRowContext(ctx, `SELECT version, name, applied_at FROM publication_schema_migrations WHERE version = 1`).Scan(&migVer, &migName, &migAt),
		sq.Close(),
	))
	eq(t, ok && v == `{"ok":true}` && migCount == 1 && migVer == 1 && migName == publicationSchemaMigrationV1Name && migAt != "", true)

	reopened := openTestSQLite(t, dir)
	must(t, errors.Join(reopened.EnsurePublicationSchema(ctx), reopened.db.QueryRowContext(ctx, `SELECT applied_at FROM publication_schema_migrations WHERE version = 1`).Scan(&afterAt)))
	eq(t, afterAt, migAt)

	s1, s2 := openTestSQLite(t, ""), openTestSQLite(t, "")
	must(t, s1.EnsurePublicationSchema(ctx))
	eq(t, SQLiteStoreFromKV(s1) == s1 && SQLiteStoreFromKV(NewMemoryStore()) == nil && slices.Equal(sqliteObjs(t, s2.db, "table"), []string{"sap_ade_kv"}), true)
	checkPragmas(t, s1.db, map[string]string{"foreign_keys": "1"})
	must(t, errOf(s1.db.ExecContext(ctx, `INSERT INTO pull_requests (pr_id,profile_id,number,workspace_id,base_env,title,state,created_at,updated_at) VALUES ('pr-1','p1',1,'ws1','DEV','PR 1','checkpoint_pending','2026-12-25T10:00:00Z','2026-12-25T10:00:00Z'); INSERT INTO approval_grants (grant_id,pr_id,commit_oid,content_hash,profile_id,approved_at,revoked) VALUES ('g-1','pr-1','oid1','h','p1','2026-12-25T10:00:00Z',0);`)))
	for _, bad := range []string{`INSERT INTO pr_profile_sequences VALUES ('p1','not-int','2026-12-25T10:00:00Z')`, `INSERT INTO pull_requests (pr_id,profile_id,number,workspace_id,base_env,title,state,created_at,updated_at) VALUES ('pr-b','p1',2,'ws1','STAGING','Bad','open','2026-12-25T10:00:00Z','2026-12-25T10:00:00Z')`, `INSERT INTO approval_grants (grant_id,pr_id,commit_oid,content_hash,profile_id,approved_at) VALUES ('g-o','pr-missing','oid1','h','p1','2026-12-25T10:00:00Z')`, `INSERT INTO approval_grants (grant_id,pr_id,commit_oid,content_hash,profile_id,approved_at,revoked) VALUES ('g-2','pr-1','oid1','h','p1','2026-12-25T10:01:00Z',0)`} {
		eq(t, errOf(s1.db.ExecContext(ctx, bad)) != nil, true)
	}
	must(t, errOf(s1.db.ExecContext(ctx, `INSERT INTO publication_attempts (attempt_id,pr_id,pr_number,execution_epoch,commit_oid,mode,outcome_state,started_at,updated_at) VALUES ('att-1','pr-1',1,1,'oid1','initial','checkpoint_pending','2026-12-25T10:00:00Z','2026-12-25T10:00:00Z'); INSERT INTO mutation_receipts (receipt_id,attempt_id,pr_id,commit_oid,step_index,dispatch_state,reconcile_outcome,cts_outcome,updated_at) VALUES ('r-1','att-1','pr-1','oid1',-1,'dispatched','unverified','unknown','2026-12-25T10:00:00Z'); DELETE FROM pull_requests WHERE pr_id = 'pr-1';`)))
	for _, tbl := range []string{"approval_grants", "publication_attempts", "mutation_receipts"} {
		var n int
		must(t, s1.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+tbl).Scan(&n))
		eq(t, n, 0)
	}
	var captured KVTx
	sentinel := errors.New("rb")
	err = RunInTx(ctx, s1, func(tx KVTx) error {
		captured = tx
		sqlTx := SQLTxFromKVTx(tx)
		eq(t, sqlTx != nil, true)
		must(t, errors.Join(tx.Set("k-rb", json.RawMessage(`"v"`)), errOf(sqlTx.ExecContext(ctx, `INSERT INTO pr_profile_sequences VALUES ('prof-rb',42,'2026-12-25T10:00:00Z')`))))
		return sentinel
	})
	_, okRB := kvGet(t, s1, "k-rb")
	var seqN int
	must(t, s1.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pr_profile_sequences`).Scan(&seqN))
	eq(t, errors.Is(err, sentinel) && SQLTxFromKVTx(captured) == nil && !okRB && seqN == 0, true)
}

func TestSettingsAndAudit(t *testing.T) {
	t.Parallel()
	ctx, dir := context.Background(), t.TempDir()
	st, err := NewSettingsStore(dir)
	must(t, err)
	all, err := st.GetAll(ctx)
	must(t, err)
	for k, w := range map[string]string{"agentMcp": "false", "allowUnprotectedFileSecrets": "false", "executable": `"sap-ade-sidecar"`, "mcpRoleProfile": `"full"`, "mcpSpillThresholdBytes": "8192"} {
		eq(t, string(all[k]), w)
	}
	for k, v := range map[string]any{"agentMcp": true, "mcpRoleProfile": "read-only", "customHostKey": "v1", "mcpSpillThresholdBytes": 16384} {
		must(t, st.Set(ctx, k, v))
	}
	checkMode(t, filepath.Join(dir, settingsFileName), 0o600)
	all2, err := st.GetAll(ctx)
	rawC, okC, eC := st.Get(ctx, "customHostKey")
	must(t, errors.Join(err, eC))
	eq(t, string(all2["agentMcp"]) == "true" && string(all2["mcpRoleProfile"]) == `"read-only"` && string(all2["mcpSpillThresholdBytes"]) == "16384" && okC && string(rawC) == `"v1"`, true)

	creds := diagnostics.Credentials{User: "DEVUSER", Password: "SuperSecretSapPassword!42"}
	basic, jwt := base64.StdEncoding.EncodeToString([]byte(creds.User+":"+creds.Password)), "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue12345"
	ev := SanitizeAuditEvent(AuditEventDraft{Actor: "agent", Kind: "read", ThreadID: "t-1", WorktreeID: "wt-1", Profile: &policy.ProfileInfo{ID: "p-dev", System: "erp-dev-100", Client: "100", Label: "ERP DEV"}, Tool: "sap_read_source", Operation: "sap_read_source", Decision: "allow", Outcome: "error", DurationMs: 42.7, ErrorMessage: fmt.Sprintf("DEVUSER SuperSecretSapPassword!42 Bearer abcdef123456 Basic %s %s password=inlineSecret", basic, jwt), Metadata: map[string]any{"password": "plain", "apiKey": "k-9", "nested": map[string]any{"authorization": "Bearer h", "safeField": "ZCL_DEMO"}}}, SanitizeOptions{Credentials: creds})
	nested := ev.Metadata["nested"].(map[string]any)
	eq(t, ev.SchemaVersion == AuditEventSchemaVersion && ptrVal(ev.Env) == "DEV" && ev.DurationMs == 43 && ev.Metadata["password"] == "[redacted]" && ev.Metadata["apiKey"] == "[redacted]" && nested["authorization"] == "[redacted]" && nested["safeField"] == "ZCL_DEMO", true)
	for _, s := range []string{"SuperSecretSapPassword!42", "abcdef123456", basic, "signaturevalue12345", "inlineSecret"} {
		eq(t, strings.Contains(ev.ErrorMessage, s), false)
	}

	mem, logs, telemetry := NewMemoryStore(), []string{}, []AuditEvent{}
	logger := NewAuditLogger(AuditLoggerOptions{Storage: mem, Stream: DefaultAuditStream, Log: func(m string) { logs = append(logs, m) }, Sinks: []AuditSink{funcSink{"ok", func(_ context.Context, e AuditEvent) error { telemetry = append(telemetry, e); return nil }}, funcSink{"bad", func(context.Context, AuditEvent) error { return errors.New("offline") }}}})
	logger.LinkProposalThread(ctx, "prop-1", "thread-alpha")
	eq(t, logger.ResolveProposalThread(ctx, "prop-1"), "thread-alpha")
	prof := &policy.ProfileInfo{ID: "p-dev", System: "erp-dev-100", Client: "100"}
	logger.Record(ctx, AuditEventDraft{Actor: "agent", Kind: "propose", ThreadID: "thread-alpha", WorktreeID: "wt-1", Profile: prof, Tool: "sap_operation_propose", Operation: "sap_write_source", Target: &AuditTarget{Type: "CLASS", Name: "ZCL_AUDIT"}, ProposalID: "prop-1", Decision: "confirm", Outcome: "pending", DurationMs: 120}, SanitizeOptions{})
	must(t, mem.AppendLine(ctx, DefaultAuditStream, `{"schemaVersion":1,"broken":`))
	logger.Record(ctx, AuditEventDraft{Actor: "user", Kind: "confirm", ThreadID: logger.ResolveProposalThread(ctx, "prop-1"), WorktreeID: "wt-1", Profile: prof, Tool: "sap.operations.confirm", Operation: "sap_write_source", Target: &AuditTarget{Type: "CLASS", Name: "ZCL_AUDIT"}, ProposalID: "prop-1", CTSReceipt: &AuditCTSReceipt{Transport: "DEVK900100", Task: "DEVK900101", Status: "confirmed"}, Decision: "confirm", Outcome: "confirmed", DurationMs: 350}, SanitizeOptions{})
	byT, e1 := logger.Query(ctx, AuditQuery{WorkspaceID: "wt-1", ThreadID: "thread-alpha"})
	byS, e2 := logger.Query(ctx, AuditQuery{Search: "devk900101"})
	must(t, errors.Join(e1, e2))
	eq(t, len(telemetry) == 2 && len(logs) == 2 && byT.Total == 2 && byT.Events[0].Kind == "confirm" && byT.Events[0].CTSReceipt.Task == "DEVK900101" && slices.Equal(byT.Facets.Tools, []string{"sap.operations.confirm", "sap_operation_propose"}) && byS.Total == 1 && ptrVal(byS.Events[0].ProposalID) == "prop-1", true)

	kvOnly := &MemoryStore{kv: memKVMap{}, streams: map[string][]string{}, DisableAppendLine: true}
	fb := NewAuditLogger(AuditLoggerOptions{Storage: kvOnly})
	fb.Record(ctx, AuditEventDraft{Actor: "agent", Kind: "read", WorktreeID: "wt-2", Tool: "sap_search", Decision: "allow", Outcome: "ok"}, SanitizeOptions{})
	fbRes, err := fb.Query(ctx, AuditQuery{WorkspaceID: "wt-2"})
	must(t, err)
	eq(t, fbRes.Total == 1 && ptrVal(fbRes.Events[0].Tool) == "sap_search", true)

	qasMem := NewMemoryStore()
	qasLog := NewAuditLogger(AuditLoggerOptions{Storage: qasMem})
	must(t, qasMem.AppendLine(ctx, DefaultAuditStream, `{"schemaVersion":1,"id":"ev-legacy","timestamp":"2026-01-01T10:00:00Z","actor":"user","kind":"cts","worktreeId":"wt-q","env":"QAS","tool":"sap_create_transport","decision":"confirm","outcome":"confirmed","durationMs":12}`))
	eq(t, ptrVal(qasLog.Record(ctx, AuditEventDraft{ID: "ev-new", Timestamp: "2026-01-02T10:00:00Z", Actor: "agent", Kind: "read", WorktreeID: "wt-q", Env: "qas", Tool: "sap_search", Decision: "allow", Outcome: "ok"}, SanitizeOptions{}).Env), "TEST")
	for _, qEnv := range []string{"TEST", "QAS"} {
		r, err := qasLog.Query(ctx, AuditQuery{WorkspaceID: "wt-q", Env: qEnv})
		must(t, err)
		eq(t, r.Total == 2 && ptrVal(r.Events[0].Env) == "TEST" && ptrVal(r.Events[1].Env) == "TEST", true)
	}

	sq := openTestSQLite(t, dir)
	rLog := NewAuditLogger(AuditLoggerOptions{Storage: sq})
	runConcurrent(t, 8, func(id int) error {
		for i := 0; i < 15; i++ {
			k := fmt.Sprintf("k-%d-%d", id, i)
			_ = sq.Set(ctx, k, json.RawMessage(`{"ok":true}`))
			_, _, _ = sq.Get(ctx, k)
			rLog.Record(ctx, AuditEventDraft{Actor: "agent", Kind: "read", WorktreeID: "wt-race", Tool: "sap_search", Decision: "allow", Outcome: "ok"}, SanitizeOptions{})
			if i%5 == 0 {
				_ = st.Set(ctx, fmt.Sprintf("flag_%d", id), i%2 == 0)
				_, _ = st.GetAll(ctx)
			}
		}
		return nil
	})
	rRes, err := rLog.Query(ctx, AuditQuery{WorkspaceID: "wt-race", Limit: 500})
	must(t, err)
	eq(t, rRes.Total, 8*15)
}

func TestTransactions_AtomicityBackendsBusyAndConservation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("sqlite_wal_isolation_error_and_panic_rollback", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		s1, s2 := openTestSQLite(t, dir), openTestSQLite(t, dir)
		for _, kv := range [][2]string{{"pr/1", `{"id":"pr-1","state":"open","seq":1}`}, {"grant/1", `{"id":"grant-1","state":"active","seq":1}`}, {"job/1", `{"id":"job-1","state":"queued","seq":1}`}} {
			must(t, s1.Set(ctx, kv[0], json.RawMessage(kv[1])))
		}
		txMid, proceed, txDone := make(chan struct{}), make(chan struct{}), make(chan error, 1)
		release := closeOnce(t, proceed)
		go func() {
			txDone <- RunInTx(ctx, s1, func(tx KVTx) error {
				var pr, inside sampleRecord
				if ok, err := GetJSON(tx, "pr/1", &pr); err != nil || !ok || pr.State != "open" {
					return fmt.Errorf("init pr/1: %v %+v %v", ok, pr, err)
				}
				pr.State, pr.Seq = "merging", 2
				_ = SetJSON(tx, "pr/1", pr)
				_ = SetJSON(tx, "grant/1", sampleRecord{"grant-1", "consumed", 2})
				del, eD := tx.Delete("job/1")
				_ = SetJSON(tx, "job/2", sampleRecord{"job-2", "running", 2})
				okIn, eIn := GetJSON(tx, "pr/1", &inside)
				jk, eJ := KeysWithPrefix(tx, "job/")
				if err := errors.Join(eD, eIn, eJ); err != nil || !del || !okIn || inside.State != "merging" || !slices.Equal(jk, []string{"job/2"}) {
					return fmt.Errorf("in-tx mismatch: %v %v %v %v", err, del, inside, jk)
				}
				close(txMid)
				<-proceed
				return nil
			})
		}()
		awaitCh(t, txMid, "s1 midpoint")
		r0, o0 := kvGet(t, s2, "pr/1")
		_, oJ1 := kvGet(t, s2, "job/1")
		_, oJ2 := kvGet(t, s2, "job/2")
		eq(t, o0 && strings.Contains(r0, `"open"`) && oJ1 && !oJ2, true)
		release()
		must(t, awaitCh(t, txDone, "s1 commit"))
		for _, st := range []*SQLiteStore{s1, s2} {
			r1, o1 := kvGet(t, st, "pr/1")
			_, j1 := kvGet(t, st, "job/1")
			r2, j2 := kvGet(t, st, "job/2")
			eq(t, o1 && strings.Contains(r1, `"merging"`) && !j1 && j2 && strings.Contains(r2, `"running"`), true)
		}
		must(t, s1.Set(ctx, "outside", json.RawMessage(`"ok"`)))
		v, ok := kvGet(t, s2, "outside")
		eq(t, ok && v == `"ok"`, true)

		sentinel := errors.New("abort")
		eq(t, errors.Is(RunInTx(ctx, s1, func(tx KVTx) error {
			_ = tx.Set("outside", json.RawMessage(`"bad"`))
			_, _ = tx.Delete("grant/1")
			_ = tx.Set("leak/err", json.RawMessage(`"x"`))
			return sentinel
		}), sentinel), true)
		eq(t, catchPanic(func() {
			_ = RunInTx(ctx, s1, func(tx KVTx) error {
				_ = tx.Set("outside", json.RawMessage(`"panic"`))
				_, _ = tx.Delete("grant/1")
				_ = tx.Set("leak/panic", json.RawMessage(`"x"`))
				panic("sqlite-tx-boom")
			})
		}), any("sqlite-tx-boom"))
		for _, st := range []*SQLiteStore{s1, s2} {
			v1, _ := kvGet(t, st, "outside")
			_, g1 := kvGet(t, st, "grant/1")
			_, l1 := kvGet(t, st, "leak/err")
			_, l2 := kvGet(t, st, "leak/panic")
			eq(t, v1 == `"ok"` && g1 && !l1 && !l2, true)
		}
		must(t, RunInTx(ctx, s1, func(tx KVTx) error { return tx.Set("outside", json.RawMessage(`"v3"`)) }))
		v, _ = kvGet(t, s2, "outside")
		eq(t, v, `"v3"`)
	})

	t.Run("backends_cancel_helpers_guards_and_read_only", func(t *testing.T) {
		t.Parallel()
		eq(t, errors.Is(RunInTx(ctx, nil, func(KVTx) error { return nil }), ErrNilStore) && errors.Is(RunInTx(ctx, NewMemoryStore(), nil), ErrNilTxFunc), true)
		for _, tc := range []struct {
			name string
			make func(*testing.T) KVStore
		}{{"sqlite", func(t *testing.T) KVStore { return openTestSQLite(t, t.TempDir()) }}, {"memory", func(*testing.T) KVStore { return NewMemoryStore() }}, {"fallback", func(*testing.T) KVStore { return &plainKVWrapper{NewMemoryStore()} }}} {
			kv := tc.make(t)
			if tc.name == "fallback" {
				_, isTx := kv.(TransactionalKVStore)
				eq(t, isTx, false)
			}
			must(t, kv.Set(ctx, "k/orig", json.RawMessage(`"v0"`)))
			preCtx, preCancel := context.WithCancel(ctx)
			preCancel()
			called := false
			eq(t, errors.Is(RunInTx(preCtx, kv, func(KVTx) error { called = true; return nil }), context.Canceled) && !called, true)

			midCtx, midCancel := context.WithCancel(ctx)
			err := RunInTx(midCtx, kv, func(tx KVTx) error {
				_ = tx.Set("k/orig", json.RawMessage(`"v1"`))
				_ = tx.Set("k/new", json.RawMessage(`"temp"`))
				midCancel()
				return nil
			})
			v, _ := kvGet(t, kv, "k/orig")
			_, leakedNew := kvGet(t, kv, "k/new")
			eq(t, errors.Is(err, context.Canceled) && v == `"v0"` && !leakedNew, true)

			var leaked KVTx
			must(t, RunInTx(nil, kv, func(tx KVTx) error {
				leaked = tx
				_ = SetJSON(tx, "pub/pr/1", sampleRecord{"1", "open", 1})
				_ = SetJSON(tx, "pub/pr/2", sampleRecord{"2", "draft", 2})
				_ = SetJSON(tx, "pub/job/1", sampleRecord{"j1", "queued", 1})
				keys, eK := KeysWithPrefix(tx, "pub/pr/")
				var r sampleRecord
				okHit, eH := GetJSON(tx, "pub/pr/2", &r)
				okMiss, eM := GetJSON(tx, "pub/pr/missing", &r)
				must(t, errors.Join(eK, eH, eM))
				eq(t, slices.Equal(keys, []string{"pub/pr/1", "pub/pr/2"}) && okHit && r.State == "draft" && !okMiss, true)
				return nil
			}))
			for _, opErr := range []error{errOf2(leaked.Get("pub/pr/1")), leaked.Set("pub/pr/1", json.RawMessage(`"x"`)), errOf(leaked.Delete("pub/pr/1")), errOf(leaked.Keys())} {
				eq(t, errors.Is(opErr, ErrTxDone), true)
			}
			rec := catchPanic(func() {
				_ = RunInTx(ctx, kv, func(tx KVTx) error {
					_ = SetJSON(tx, "pub/pr/1", sampleRecord{"1", "corrupt", 99})
					_ = SetJSON(tx, "pub/pr/panic", sampleRecord{"p", "temp", 1})
					panic("backend-panic")
				})
			})
			raw, ok := kvGet(t, kv, "pub/pr/1")
			_, pOk := kvGet(t, kv, "pub/pr/panic")
			eq(t, rec == "backend-panic" && ok && strings.Contains(raw, `"open"`) && !pOk, true)
		}
		sq := openTestSQLite(t, "")
		must(t, sq.Set(ctx, "k1", json.RawMessage(`"v1"`)))
		var leaked KVTx
		must(t, RunReadTx(ctx, sq, []string{"k1"}, func(tx KVTx) error {
			leaked = tx
			raw, ok, err := tx.Get("k1")
			must(t, err)
			eq(t, SQLTxFromKVTx(tx) != nil && ok && string(raw) == `"v1"` && errors.Is(tx.Set("k2", json.RawMessage(`"v2"`)), ErrReadOnlyTx) && errors.Is(errOf(tx.Delete("k1")), ErrReadOnlyTx), true)
			return nil
		}))
		eq(t, errors.Is(errOf2(leaked.Get("k1")), ErrTxDone), true)
	})

	t.Run("busy_retry_and_conservation", func(t *testing.T) {
		t.Parallel()
		withPair := func(busy2, retry2 time.Duration, fn func(s1, s2 *SQLiteStore, unblock func(), s1Done <-chan error)) {
			dir := t.TempDir()
			s1, e1 := openSQLiteStore(dir, 5*time.Second, 5*time.Second)
			s2, e2 := openSQLiteStore(dir, busy2, retry2)
			must(t, errors.Join(e1, e2))
			t.Cleanup(func() { _ = s1.Close(); _ = s2.Close() })
			unblock, s1Done := holdWriteTx(t, s1, "from-s1")
			fn(s1, s2, unblock, s1Done)
		}
		for _, standalone := range []bool{false, true} {
			withPair(15*time.Millisecond, 5*time.Second, func(s1, s2 *SQLiteStore, unblock func(), s1Done <-chan error) {
				busySeen := make(chan struct{})
				var once sync.Once
				s2.onBusyRetry = func(_ int, err error) {
					if isSQLiteBusyError(err) {
						once.Do(func() { close(busySeen) })
					}
				}
				s2Done, sawS1 := make(chan error, 1), false
				go func() {
					if standalone {
						s2Done <- s2.Set(ctx, "from-s2", json.RawMessage(`"ok"`))
						return
					}
					s2Done <- s2.RunInTx(ctx, func(tx KVTx) error {
						if v, ok, err := tx.Get("from-s1"); err != nil {
							return err
						} else if ok && string(v) == `"held"` {
							sawS1 = true
						}
						return tx.Set("from-s2", json.RawMessage(`"ok"`))
					})
				}()
				awaitCh(t, busySeen, "SQLITE_BUSY")
				unblock()
				must(t, errors.Join(awaitCh(t, s1Done, "s1"), awaitCh(t, s2Done, "s2")))
				v, _ := kvGet(t, s1, "from-s2")
				eq(t, (standalone || sawS1) && v == `"ok"`, true)
			})
		}
		withPair(15*time.Millisecond, 5*time.Second, func(_, s2 *SQLiteStore, unblock func(), s1Done <-chan error) {
			cctx, cancel := context.WithCancel(ctx)
			defer cancel()
			s2.onBusyRetry = func(int, error) { cancel() }
			called := false
			err := s2.RunInTx(cctx, func(KVTx) error { called = true; return nil })
			unblock()
			must(t, awaitCh(t, s1Done, "s1"))
			eq(t, errors.Is(err, context.Canceled) && !called, true)
		})
		withPair(10*time.Millisecond, 25*time.Millisecond, func(_, s2 *SQLiteStore, unblock func(), s1Done <-chan error) {
			err := s2.RunInTx(ctx, func(tx KVTx) error { return tx.Set("never", json.RawMessage(`"x"`)) })
			unblock()
			must(t, awaitCh(t, s1Done, "s1"))
			eq(t, isSQLiteBusyError(err), true)
		})

		// Multi-connection concurrency conservation (4 accounts x 100 = 400).
		dir := t.TempDir()
		s1, s2 := openTestSQLite(t, dir), openTestSQLite(t, dir)
		must(t, RunInTx(ctx, s1, func(tx KVTx) error {
			for i := 0; i < 4; i++ {
				must(t, SetJSON(tx, fmt.Sprintf("acct/%d", i), 100))
			}
			return nil
		}))
		stores := []*SQLiteStore{s1, s2}
		runConcurrent(t, 8, func(id int) error {
			st := stores[id%2]
			for step := 0; step < 15; step++ {
				fk, tk := fmt.Sprintf("acct/%d", (id+step)%4), fmt.Sprintf("acct/%d", (id+step+1)%4)
				switch step % 5 {
				case 0:
					_ = RunInTx(ctx, st, func(tx KVTx) error {
						var a int
						_, _ = GetJSON(tx, fk, &a)
						_ = SetJSON(tx, fk, a-10)
						return errors.New("abort")
					})
				case 1:
					_ = catchPanic(func() {
						_ = RunInTx(ctx, st, func(tx KVTx) error { var a int; _, _ = GetJSON(tx, fk, &a); _ = SetJSON(tx, fk, a-7); panic("abort") })
					})
				default:
					if err := RunInTx(ctx, st, func(tx KVTx) error {
						var a, b int
						okA, eA := GetJSON(tx, fk, &a)
						okB, eB := GetJSON(tx, tk, &b)
						if err := errors.Join(eA, eB); err != nil || !okA || !okB {
							return fmt.Errorf("read %s/%s: %v", fk, tk, err)
						}
						return errors.Join(SetJSON(tx, fk, a-1), SetJSON(tx, tk, b+1))
					}); err != nil {
						return err
					}
				}
				if err := errors.Join(errOf(st.Keys(ctx)), st.Set(ctx, fmt.Sprintf("meta/%d", id), json.RawMessage(fmt.Sprintf(`%d`, step)))); err != nil {
					return err
				}
			}
			return nil
		})
		total := 0
		must(t, RunInTx(ctx, s1, func(tx KVTx) error {
			for i := 0; i < 4; i++ {
				var bal int
				ok, err := GetJSON(tx, fmt.Sprintf("acct/%d", i), &bal)
				must(t, err)
				eq(t, ok, true)
				total += bal
			}
			return nil
		}))
		eq(t, total, 400)
	})
}
