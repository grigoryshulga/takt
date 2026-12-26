package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"sap-ade-sidecar/internal/domain/diagnostics"
)

func openOutbox(t *testing.T, sq *SQLiteStore, opts ...OutboxStoreOptions) *OutboxStore {
	t.Helper()
	o, err := NewOutboxStore(sq, opts...)
	must(t, err)
	return o
}
func mustWorker(t *testing.T, o *OutboxStore, opts OutboxWorkerOptions) *OutboxWorker {
	t.Helper()
	w, err := NewOutboxWorker(o, opts)
	must(t, err)
	return w
}
func mustEnq(t *testing.T, o *OutboxStore, rec OutboxRecord) bool {
	t.Helper()
	ok, err := o.Enqueue(context.Background(), rec)
	must(t, err)
	return ok
}
func mustLease(t *testing.T, o *OutboxStore, at time.Time, owner string, ttl time.Duration, lim int) []OutboxRecord {
	t.Helper()
	b, err := o.LeaseBatch(context.Background(), at, owner, ttl, lim)
	must(t, err)
	return b
}
func mustStats(t *testing.T, o *OutboxStore) OutboxStats {
	t.Helper()
	st, err := o.Stats(context.Background())
	must(t, err)
	return st
}

func TestOutboxStore_SchemaAtomicityIdempotencyLeaseAndDeadLetter(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("schema_constraints_reopen_and_tx_atomicity", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		sq, err := OpenSQLiteStore(dir)
		must(t, err)
		eq(t, slices.Equal(sqliteObjs(t, sq.db, "table"), []string{"sap_ade_kv"}), true)
		must(t, sq.Set(ctx, "keep", json.RawMessage(`{"kept":true}`)))
		runConcurrent(t, 8, func(int) error { return sq.EnsureOutboxSchema(ctx) })
		idx := sqliteObjs(t, sq.db, "index")
		v, ok := kvGet(t, sq, "keep")
		eq(t, slices.Equal(sqliteObjs(t, sq.db, "table"), []string{"publication_outbox", "sap_ade_kv"}) && slices.Contains(idx, "idx_publication_outbox_active") && slices.Contains(idx, "idx_publication_outbox_pr") && ok && v == `{"kept":true}`, true)
		const ts = `'2026-12-25T10:00:00.000000000Z'`
		for _, vals := range []string{`'b1','k1','audit_event','pending','not-int',5,` + ts + `,` + ts + `,` + ts, `'b2','k2','audit_event','unknown',0,5,` + ts + `,` + ts + `,` + ts, `'b3','k3','bogus','pending',0,5,` + ts + `,` + ts + `,` + ts, `'b4','k4','audit_event','pending',0,0,` + ts + `,` + ts + `,` + ts} {
			eq(t, errOf(sq.db.ExecContext(ctx, `INSERT INTO publication_outbox (outbox_id,idempotency_key,kind,state,attempts,max_attempts,next_attempt_at,created_at,updated_at) VALUES (`+vals+`)`)) != nil, true)
		}
		must(t, sq.Close())
		reopened := openTestSQLite(t, dir)
		obx, err := reopened.OutboxStore()
		must(t, errors.Join(err, obx.EnsureOutboxSchema(ctx)))

		sentinel := errors.New("abort")
		eq(t, errors.Is(reopened.WithinTx(ctx, func(tx *sql.Tx) error {
			_, _ = tx.ExecContext(ctx, `INSERT INTO sap_ade_kv VALUES ('biz-rb','"v1"',1)`)
			ins, e := obx.EnqueueTx(ctx, tx, OutboxRecord{IdempotencyKey: "k-rb", Kind: OutboxKindAuditEvent, PRID: "pr-1"})
			must(t, e)
			eq(t, ins, true)
			return sentinel
		}), sentinel), true)
		eq(t, catchPanic(func() {
			_ = reopened.WithinTx(ctx, func(tx *sql.Tx) error {
				_, _ = tx.ExecContext(ctx, `INSERT INTO sap_ade_kv VALUES ('biz-p','"v1"',1)`)
				_, _ = obx.EnqueueTx(ctx, tx, OutboxRecord{IdempotencyKey: "k-p", Kind: OutboxKindUIEvent})
				panic("crash")
			})
		}) != nil, true)
		_, f1 := kvGet(t, reopened, "biz-rb")
		_, f2 := kvGet(t, reopened, "biz-p")
		eq(t, mustStats(t, obx).Total == 0 && !f1 && !f2, true)

		must(t, RunInTx(ctx, reopened, func(tx KVTx) error {
			must(t, tx.Set("biz-ok", json.RawMessage(`{"state":"merged"}`)))
			ins, e := obx.EnqueueTx(ctx, SQLTxFromKVTx(tx), OutboxRecord{OutboxID: "obx-commit-1", IdempotencyKey: "k-ok", Kind: OutboxKindPushOutcomeReport, PRID: "pr-1", PayloadJSON: json.RawMessage(`{ "outcome" : "completed" }`)})
			must(t, e)
			eq(t, ins, true)
			return nil
		}))
		raw, ok := kvGet(t, reopened, "biz-ok")
		rec, found, err := obx.Get(ctx, "obx-commit-1")
		must(t, err)
		eq(t, ok && found && raw == `{"state":"merged"}` && rec.State == OutboxStatePending && rec.MaxAttempts == DefaultOutboxMaxAttempts && string(rec.PayloadJSON) == `{"outcome":"completed"}`, true)
	})

	t.Run("idempotency_ordering_lease_redaction_and_dead_letter", func(t *testing.T) {
		t.Parallel()
		base := time.Date(2026, 12, 25, 11, 0, 0, 0, time.UTC)
		obx := openOutbox(t, openTestSQLite(t, ""), OutboxStoreOptions{Now: newFakeClock(base).Now})
		kinds := []OutboxKind{OutboxKindAuditEvent, OutboxKindPushOutcomeReport, OutboxKindUIEvent, OutboxKindTriggerPostATC, OutboxKindTriggerChildRecheck}
		offsets := []time.Duration{500 * time.Millisecond, 120 * time.Millisecond, 0, 100 * time.Millisecond, 5 * time.Millisecond}
		for i, k := range kinds {
			key := fmt.Sprintf("k-%s-%d", k, i)
			eq(t, mustEnq(t, obx, OutboxRecord{OutboxID: fmt.Sprintf("obx-%d", i), IdempotencyKey: key, Kind: k, PRID: "pr-42", CreatedAt: base, NextAttemptAt: base.Add(offsets[i])}) && !mustEnq(t, obx, OutboxRecord{OutboxID: fmt.Sprintf("dup-%d", i), IdempotencyKey: key, Kind: k}), true)
		}
		wantOrder := []string{"obx-2", "obx-4", "obx-3", "obx-1", "obx-0"}
		pending, err := obx.ListPending(ctx, 10)
		must(t, err)
		eq(t, len(pending), 5)
		for i, w := range wantOrder {
			eq(t, pending[i].OutboxID, w)
		}
		leased := mustLease(t, obx, base.Add(100*time.Millisecond), "w-a", 30*time.Second, 10)
		nonSteal := mustLease(t, obx, base.Add(29*time.Second), "w-b", 30*time.Second, 10)
		recov := mustLease(t, obx, base.Add(30*time.Second+100*time.Millisecond), "w-b", 30*time.Second, 10)
		eq(t, len(leased) == 3 && leased[0].OutboxID == "obx-2" && leased[2].OutboxID == "obx-3" && len(nonSteal) == 2 && len(recov) == 3 && recov[0].LeaseOwner == "w-b", true)
		eq(t, errors.Is(obx.MarkDelivered(ctx, "obx-2", "w-a", base.Add(31*time.Second)), ErrOutboxLeaseLost) && errors.Is(obx.MarkAttemptFailed(ctx, "obx-2", "w-a", "late", base.Add(31*time.Second), time.Second), ErrOutboxLeaseLost), true)
		deliverAt := base.Add(32 * time.Second)
		must(t, obx.MarkDelivered(ctx, "obx-2", "w-b", deliverAt))
		rec, ok, err := obx.Get(ctx, "obx-2")
		must(t, err)
		eq(t, ok && rec.State == OutboxStateDelivered && rec.DeliveredAt.Equal(deliverAt) && rec.LeaseOwner == "" && rec.LeaseUntil.IsZero() && !mustEnq(t, obx, OutboxRecord{IdempotencyKey: rec.IdempotencyKey, Kind: rec.Kind}) && errors.Is(obx.MarkDelivered(ctx, "obx-2", "w-b", base.Add(33*time.Second)), ErrOutboxLeaseLost) && errors.Is(obx.MarkDelivered(ctx, "obx-missing", "w-b", base.Add(33*time.Second)), ErrOutboxNotFound), true)

		t0 := time.Date(2026, 12, 25, 13, 0, 0, 0, time.UTC)
		ro := openOutbox(t, openTestSQLite(t, ""), OutboxStoreOptions{Now: func() time.Time { return t0 }, SanitizeOpts: SanitizeOptions{Credentials: diagnostics.Credentials{User: "DEV_USER", Password: "SapSecretPassword99!"}, ExtraSecrets: []string{"extra-top-secret-val"}}})
		mustEnq(t, ro, OutboxRecord{OutboxID: "obx-r", IdempotencyKey: "k-r", Kind: OutboxKindPushOutcomeReport, PRID: "pr-99", MaxAttempts: 3, CreatedAt: t0, NextAttemptAt: t0})
		mustLease(t, ro, t0, "w1", 30*time.Second, 5)
		dirty := "gateway 502 via https://devuser:urlPass123@sap.example.invalid/api https://url_only_token_999@sap.example.invalid/hook Authorization: Bearer tok_super_secret_12345 Proxy-Authorization: Bearer proxy_tok_secret_999 Proxy-Authorization: Basic cHJveHl1c2VyOnByb3h5cGFzcw== Basic dXNlcjpwYXNzMTIz jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c password=SapSecretPassword99! api_key=my_api_key_secret X-Api-Key: header_secret_777 extra-top-secret-val\n" + strings.Repeat("x", 600)
		must(t, ro.MarkAttemptFailed(ctx, "obx-r", "w1", dirty, t0.Add(time.Second), 5*time.Second))
		r1, _, err := ro.Get(ctx, "obx-r")
		must(t, err)
		eq(t, r1.State == OutboxStatePending && r1.Attempts == 1 && r1.NextAttemptAt.Equal(t0.Add(6*time.Second)) && utf8.RuneCountInString(r1.LastError) <= MaxOutboxErrorLength && strings.Contains(r1.LastError, "gateway 502") && strings.Contains(r1.LastError, "[redacted]") && len(mustLease(t, ro, t0.Add(5999*time.Millisecond), "w1", 30*time.Second, 5)) == 0, true)
		for _, s := range []string{"urlPass123", "url_only_token_999", "tok_super_secret_12345", "proxy_tok_secret_999", "cHJveHl1c2VyOnByb3h5cGFzcw==", "dXNlcjpwYXNzMTIz", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", "SapSecretPassword99!", "my_api_key_secret", "header_secret_777", "extra-top-secret-val", "\n"} {
			eq(t, strings.Contains(r1.LastError, s), false)
		}
		for _, s := range []struct {
			at, failAt, delay time.Duration
			msg               string
		}{{6 * time.Second, 7 * time.Second, 10 * time.Second, "transient"}, {17 * time.Second, 18 * time.Second, 20 * time.Second, "permanent 422"}} {
			eq(t, len(mustLease(t, ro, t0.Add(s.at), "w1", 30*time.Second, 5)), 1)
			must(t, ro.MarkAttemptFailed(ctx, "obx-r", "w1", s.msg, t0.Add(s.failAt), s.delay))
		}
		r3, ok3, e3 := ro.GetByIdempotencyKey(ctx, "k-r")
		dl, e4 := ro.ListDeadLetter(ctx, 10)
		must(t, errors.Join(e3, e4))
		eq(t, ok3 && r3.State == OutboxStateDeadLetter && r3.Attempts == 3 && r3.LastError == "permanent 422" && len(mustLease(t, ro, t0.Add(24*time.Hour), "w1", 30*time.Second, 5)) == 0 && mustStats(t, ro) == (OutboxStats{DeadLetter: 1, Total: 1}) && len(dl) == 1 && dl[0].OutboxID == "obx-r", true)
	})
}

func TestOutboxWorker_DrainRunConcurrencyAndGuards(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("backoff_dispatcher_drain_run_and_cancel_in_flight", func(t *testing.T) {
		t.Parallel()
		for _, tc := range [][2]int{{1, 2}, {2, 4}, {3, 8}, {4, 10}, {100, 10}} {
			eq(t, ComputeOutboxBackoff(tc[0], 2*time.Second, 10*time.Second), time.Duration(tc[1])*time.Second)
		}
		clk := newFakeClock(time.Date(2026, 12, 25, 14, 0, 0, 0, time.UTC))
		obx := openOutbox(t, openTestSQLite(t, ""), OutboxStoreOptions{Now: clk.Now})
		var auditN, fbN, panicN, failN, errN int
		w := mustWorker(t, obx, OutboxWorkerOptions{
			Owner: "det-w", Now: clk.Now, LeaseTTL: 30 * time.Second, BatchSize: 10, BaseBackoff: 2 * time.Second, MaxBackoff: 5 * time.Second,
			Dispatcher: &OutboxDispatcher{Handlers: map[OutboxKind]OutboxHandler{
				OutboxKindAuditEvent: func(context.Context, OutboxRecord) error { auditN++; return nil },
				OutboxKindUIEvent: func(context.Context, OutboxRecord) error {
					if panicN++; panicN == 1 {
						panic("ui boom")
					}
					return nil
				},
				OutboxKindPushOutcomeReport: func(context.Context, OutboxRecord) error { failN++; return fmt.Errorf("503 #%d", failN) },
			}, Fallback: func(context.Context, OutboxRecord) error { fbN++; return nil }},
			OnError: func(OutboxRecord, error) { errN++ },
		})
		for i, k := range []OutboxKind{OutboxKindAuditEvent, OutboxKindTriggerPostATC, OutboxKindUIEvent, OutboxKindPushOutcomeReport} {
			mustEnq(t, obx, OutboxRecord{OutboxID: fmt.Sprintf("d-%d", i), IdempotencyKey: fmt.Sprintf("kd-%d", i), Kind: k, MaxAttempts: 3})
		}
		for _, s := range []struct {
			adv  time.Duration
			want OutboxDrainResult
		}{{0, OutboxDrainResult{Leased: 4, Delivered: 2, Failed: 2}}, {time.Second, OutboxDrainResult{}}, {time.Second, OutboxDrainResult{Leased: 2, Delivered: 1, Failed: 1}}, {3 * time.Second, OutboxDrainResult{}}, {time.Second, OutboxDrainResult{Leased: 1, Failed: 1}}} {
			clk.Advance(s.adv)
			res, err := w.DrainOnce(ctx)
			must(t, err)
			eq(t, res, s.want)
		}
		eq(t, mustStats(t, obx) == (OutboxStats{Delivered: 3, DeadLetter: 1, Total: 4}) && auditN == 1 && fbN == 1 && errN == 4, true)

		obx2, deliveredCh := openOutbox(t, openTestSQLite(t, ""), OutboxStoreOptions{Now: clk.Now}), make(chan string, 4)
		rw := mustWorker(t, obx2, OutboxWorkerOptions{Owner: "run-w", Now: clk.Now, PollInterval: time.Hour, Handler: func(_ context.Context, r OutboxRecord) error { deliveredCh <- r.OutboxID; return nil }})
		runCtx, cancel := context.WithCancel(ctx)
		runDone := make(chan error, 1)
		go func() { runDone <- rw.Run(runCtx) }()
		for i := 1; i <= 3; i++ {
			mustEnq(t, obx2, OutboxRecord{OutboxID: fmt.Sprintf("r-%d", i), IdempotencyKey: fmt.Sprintf("kr-%d", i), Kind: OutboxKindAuditEvent})
			rw.Notify()
		}
		for i := 0; i < 3; i++ {
			awaitCh(t, deliveredCh, "delivery")
		}
		cancel()
		must(t, awaitCh(t, runDone, "Run cancel"))

		mustEnq(t, obx2, OutboxRecord{OutboxID: "cancel-1", IdempotencyKey: "kc-1", Kind: OutboxKindUIEvent, MaxAttempts: 1})
		started, drainDone := make(chan struct{}), make(chan error, 1)
		hCtx, hCancel := context.WithCancel(ctx)
		wCancel := mustWorker(t, obx2, OutboxWorkerOptions{Owner: "cancel-w", Now: clk.Now, LeaseTTL: 15 * time.Second, Handler: func(c context.Context, _ OutboxRecord) error { close(started); <-c.Done(); return c.Err() }})
		go func() { drainDone <- errOf(wCancel.DrainOnce(hCtx)) }()
		awaitCh(t, started, "handler start")
		hCancel()
		eq(t, errors.Is(awaitCh(t, drainDone, "DrainOnce"), context.Canceled), true)
		rec, _, _ := obx2.Get(ctx, "cancel-1")
		clk.Advance(15 * time.Second)
		resRec, err := mustWorker(t, obx2, OutboxWorkerOptions{Owner: "rec-w", Now: clk.Now, Handler: func(context.Context, OutboxRecord) error { return nil }}).DrainOnce(ctx)
		must(t, err)
		eq(t, rec.State == OutboxStateInFlight && rec.Attempts == 0 && resRec.Delivered == 1, true)
	})

	t.Run("concurrent_multi_worker_and_guards", func(t *testing.T) {
		t.Parallel()
		dir, t0 := t.TempDir(), time.Date(2026, 12, 25, 16, 0, 0, 0, time.UTC)
		sq1, sq2, fixedNow := openTestSQLite(t, dir), openTestSQLite(t, dir), func() time.Time { return t0 }
		obx1, obx2 := openOutbox(t, sq1, OutboxStoreOptions{Now: fixedNow}), openOutbox(t, sq2, OutboxStoreOptions{Now: fixedNow})
		const total = 48
		must(t, sq1.WithinTx(ctx, func(tx *sql.Tx) error {
			for i := 0; i < total; i++ {
				ins, err := obx1.EnqueueTx(ctx, tx, OutboxRecord{OutboxID: fmt.Sprintf("c-%03d", i), IdempotencyKey: fmt.Sprintf("kc-%03d", i), Kind: OutboxKindAuditEvent, CreatedAt: t0, NextAttemptAt: t0})
				must(t, err)
				eq(t, ins, true)
			}
			return nil
		}))
		var mu sync.Mutex
		counts, stores := map[string]int{}, []*OutboxStore{obx1, obx2}
		var delivered atomic.Int64
		runConcurrent(t, 8, func(id int) error {
			w := mustWorker(t, stores[id%2], OutboxWorkerOptions{Owner: fmt.Sprintf("cw-%02d", id), Now: fixedNow, LeaseTTL: time.Minute, BatchSize: 5, Handler: func(_ context.Context, r OutboxRecord) error {
				mu.Lock()
				counts[r.OutboxID]++
				mu.Unlock()
				delivered.Add(1)
				return nil
			}})
			for {
				res, err := w.DrainOnce(ctx)
				if err != nil || res.Leased == 0 {
					return err
				}
			}
		})
		eq(t, delivered.Load() == total && len(counts) == total && mustStats(t, obx1) == (OutboxStats{Delivered: total, Total: total}), true)
		for _, n := range counts {
			eq(t, n, 1)
		}

		noop := func(context.Context, OutboxRecord) error { return nil }
		sq, err := OpenMemorySQLiteStore()
		must(t, err)
		obx := openOutbox(t, sq)
		eq(t, errors.Is(errOf(NewOutboxStore(nil)), ErrNilStore) && errors.Is(errOf(NewOutboxWorker(nil, OutboxWorkerOptions{Handler: noop})), ErrNilStore) && errors.Is(errOf(NewOutboxWorker(obx, OutboxWorkerOptions{})), ErrOutboxHandlerMissing) && errOf(NewOutboxWorker(obx, OutboxWorkerOptions{Handler: noop, Dispatcher: &OutboxDispatcher{}})) != nil && errors.Is(errOf(obx.EnqueueTx(ctx, nil, OutboxRecord{IdempotencyKey: "k", Kind: OutboxKindAuditEvent})), ErrOutboxNilTx) && errOf(obx.LeaseBatch(ctx, time.Now(), "", time.Second, 5)) != nil && errOf(obx.LeaseBatch(ctx, time.Now(), "w", 0, 5)) != nil, true)
		for _, rec := range []OutboxRecord{{Kind: OutboxKindAuditEvent}, {IdempotencyKey: "k", Kind: "bad"}, {IdempotencyKey: "k", Kind: OutboxKindAuditEvent, PayloadJSON: json.RawMessage(`{broken`)}, {IdempotencyKey: "k", Kind: OutboxKindAuditEvent, State: OutboxStateDelivered}, {IdempotencyKey: "k", Kind: OutboxKindAuditEvent, MaxAttempts: -1}} {
			eq(t, errOf(obx.Enqueue(ctx, rec)) != nil, true)
		}
		must(t, sq.Close())
		for _, err := range []error{sq.EnsureOutboxSchema(ctx), errOf(obx.Enqueue(ctx, OutboxRecord{IdempotencyKey: "k", Kind: OutboxKindAuditEvent})), errOf(obx.LeaseBatch(ctx, time.Now(), "w", time.Second, 5)), obx.MarkDelivered(ctx, "id", "w", time.Now()), obx.MarkAttemptFailed(ctx, "id", "w", "err", time.Now(), time.Second), errOf(obx.Stats(ctx)), errOf(obx.ListPending(ctx, 10)), errOf(obx.ListDeadLetter(ctx, 10))} {
			eq(t, errors.Is(err, ErrStoreClosed), true)
		}
	})
}
