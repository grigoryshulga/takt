package sappr

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/store"
)

type (
	PublicationAttemptMode          string
	PublicationAttemptOutcome       string
	MutationDispatchState           string
	MutationReceiptReconcileOutcome string
)

const (
	AttemptModeInitial                 PublicationAttemptMode          = "initial"
	AttemptModeManualResume            PublicationAttemptMode          = "manual_resume"
	AttemptModeAutoResume              PublicationAttemptMode          = "auto_resume"
	AttemptModeReconcile               PublicationAttemptMode          = "reconcile"
	AttemptModeAcceptSapState          PublicationAttemptMode          = "accept_sap_state"
	AttemptOutcomeInProgress           PublicationAttemptOutcome       = "in_progress"
	AttemptOutcomeMerged               PublicationAttemptOutcome       = "merged"
	AttemptOutcomeCheckpointPending    PublicationAttemptOutcome       = "checkpoint_pending"
	AttemptOutcomeAutoResuming         PublicationAttemptOutcome       = "auto_resuming"
	AttemptOutcomeRevertedToOpen       PublicationAttemptOutcome       = "reverted_to_open"
	AttemptOutcomeNeedsAttention       PublicationAttemptOutcome       = "needs_attention"
	AttemptOutcomeFailed               PublicationAttemptOutcome       = "failed"
	AttemptOutcomeCancelled            PublicationAttemptOutcome       = "cancelled"
	AttemptOutcomeAcceptedPartial      PublicationAttemptOutcome       = "accepted_partial"
	DispatchStatePending               MutationDispatchState           = "pending"
	DispatchStateDispatched            MutationDispatchState           = "dispatched"
	DispatchStateSkippedPriorConfirmed MutationDispatchState           = "skipped_prior_confirmed"
	DispatchStateFailedPreDispatch     MutationDispatchState           = "failed_pre_dispatch"
	DispatchStateCompleted             MutationDispatchState           = "completed"
	DispatchStateUncertain             MutationDispatchState           = "uncertain"
	ReceiptOutcomeUnverified           MutationReceiptReconcileOutcome = "unverified"
	ReceiptOutcomeConfirmedApplied     MutationReceiptReconcileOutcome = "confirmed_applied"
	ReceiptOutcomeConfirmedNotApplied  MutationReceiptReconcileOutcome = "confirmed_not_applied"
	ReceiptOutcomeConflict             MutationReceiptReconcileOutcome = "conflict"
	ReceiptOutcomeUnknown              MutationReceiptReconcileOutcome = "unknown"
	TransportCreateStepIndex                                           = -1
	activePRStatesSQL                                                  = `'open','merging','reconciling','needs_attention','checkpoint_pending'`
	pullRequestsSelectCols                                             = `pr_id, profile_id, number, workspace_id, owner_thread_id, worktree_path, branch, base_env, title, body, state, is_draft, depends_on_pr_id, depends_on_number, requested_transport, resolved_transport, pending_transport_create, transport_create_attempted_at, transport_description, head_commit_oid, review_decision, active_job_id, active_grant_id, execution_epoch, sap_confirmed_at, base_baseline_json, synced_target_files_json, step_base_etags_json, step_expected_after_etags_json, checks_json, comments_json, review_threads_json, recovery_block_json, pending_checkpoint_json, last_merge_job_json, last_reconcile_json, post_atc_json, legacy_plan_ids_json, author_json, merged_by_json, created_at, updated_at, merged_at, closed_at`
	jobsSelectCols                                                     = `job_id, kind, state, workspace_id, owner_thread_id, profile_id, pr_id, pr_number, commit_oid, phase, label, completed_steps, total_steps, pct, step_states_json, resume_attempt, max_resume_attempts, next_retry_at, created_transport, error_code, error_message, phase_stats_json, started_at, updated_at, finished_at`
	grantsSelectCols                                                   = `grant_id, pr_id, commit_oid, content_hash, effective_target_digest, profile_id, approved_by_json, approved_at, expires_at, revoked, revoked_reason`
)

type (
	PublicationAttemptRecord struct {
		AttemptID, PrID, JobID, GrantID, CommitOID, ContentHash, EffectiveTargetDigest string
		PrNumber, ResumeAttempt, MaxResumeAttempts                                     int
		TotalSteps, CompletedSteps, RecordedSteps, RemainingSteps, UnknownSteps        int
		ExecutionEpoch                                                                 uint64
		Mode                                                                           PublicationAttemptMode
		OutcomeState                                                                   PublicationAttemptOutcome
		Phase, RequestedTransport, ResolvedTransport, TransportCreateAttemptedAt       string
		PendingTransportCreate, SynthesizedFromKV                                      bool
		ErrorCode, ErrorMessage, PushReportID, StartedAt, UpdatedAt, FinishedAt        string
		ReconcileReport                                                                *ReconcileReport
		Actor                                                                          SapPrActor
	}
	MutationReceiptRecord struct {
		ReceiptID, AttemptID, PrID, CommitOID, Operation, ObjectKey, ObjectType, ObjectName, Method, Path string
		StepIndex, HTTPCalls                                                                              int
		Verifiable, ReadbackVerified                                                                      bool
		DispatchState                                                                                     MutationDispatchState
		ReconcileOutcome                                                                                  MutationReceiptReconcileOutcome
		ExpectedETag, ActualETag, ErrorCode, ErrorMessage, DispatchedAt, CompletedAt, UpdatedAt           string
		CTS                                                                                               *CTSEvidence
	}
	sqlRowScanner interface{ Scan(...any) error }
	loadedPR      struct {
		pr            SapPullRequest
		activeGrantID string
	}
	jsonEnc struct{ err error }
)

func txExec(ctx context.Context, sq *store.SQLiteStore, sqlTx *sql.Tx, q string, args ...any) (sql.Result, error) {
	if sq != nil {
		return sq.ExecTxCached(ctx, sqlTx, q, args...)
	}
	return sqlTx.ExecContext(ctx, q, args...)
}
func txQuery(ctx context.Context, sq *store.SQLiteStore, sqlTx *sql.Tx, q string, args ...any) (*sql.Rows, error) {
	if sq != nil {
		return sq.QueryTxCached(ctx, sqlTx, q, args...)
	}
	return sqlTx.QueryContext(ctx, q, args...)
}
func txQueryRow(ctx context.Context, sq *store.SQLiteStore, sqlTx *sql.Tx, q string, args ...any) *sql.Row {
	if sq != nil {
		return sq.QueryRowTxCached(ctx, sqlTx, q, args...)
	}
	return sqlTx.QueryRowContext(ctx, q, args...)
}
func (tx *PublicationTx) txCtx() context.Context {
	if tx != nil && tx.ctx != nil {
		return tx.ctx
	}
	return context.Background()
}
func (tx *PublicationTx) sqlTx() *sql.Tx {
	if tx == nil || tx.tx == nil {
		return nil
	}
	return store.SQLTxFromKVTx(tx.tx)
}
func (tx *PublicationTx) sqliteStore() *store.SQLiteStore {
	if tx == nil || tx.store == nil {
		return nil
	}
	return tx.store.sq
}
func (tx *PublicationTx) queryRow(q string, args ...any) (*sql.Row, error) {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return nil, err
	}
	return txQueryRow(tx.txCtx(), tx.sqliteStore(), sqlTx, q, args...), nil
}
func (tx *PublicationTx) exec(q string, args ...any) (sql.Result, error) {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return nil, err
	}
	return txExec(tx.txCtx(), tx.sqliteStore(), sqlTx, q, args...)
}
func (tx *PublicationTx) requireSQL() (*sql.Tx, error) {
	if sqlTx := tx.sqlTx(); sqlTx != nil {
		return sqlTx, nil
	}
	return nil, store.ErrNilStore
}

func queryList[T any](tx *PublicationTx, q string, scan func(sqlRowScanner) (T, error), args ...any) ([]T, error) {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return nil, err
	}
	rows, err := txQuery(tx.txCtx(), tx.sqliteStore(), sqlTx, q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []T{}
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
func queryOne[T any](tx *PublicationTx, q string, scan func(sqlRowScanner) (T, error), args ...any) (T, bool, error) {
	var zero T
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return zero, false, err
	}
	item, err := scan(txQueryRow(tx.txCtx(), tx.sqliteStore(), sqlTx, q, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return zero, false, nil
	}
	return item, err == nil, err
}
func queryOneByTrimmed[T any](tx *PublicationTx, key, q string, scan func(sqlRowScanner) (T, error)) (*T, bool, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, false, err
	}
	if id := strings.TrimSpace(key); id == "" {
		return nil, false, nil
	} else if v, ok, err := queryOne(tx, q, scan, id); err != nil || !ok {
		return nil, false, err
	} else {
		return &v, true, nil
	}
}

func boolToSQLInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
func nullIfEmptyString(s string) any {
	if t := strings.TrimSpace(s); t != "" {
		return t
	}
	return nil
}
func nowRFC3339(ts string) string {
	return cmp.Or(strings.TrimSpace(ts), time.Now().UTC().Format(time.RFC3339Nano))
}
func (e *jsonEnc) raw(v any, emptyLit string, isEmpty bool) string {
	if e.err != nil || isEmpty {
		return emptyLit
	}
	if b, err := json.Marshal(v); err != nil {
		e.err = err
		return emptyLit
	} else if len(b) > 0 && string(b) != "null" {
		return string(b)
	}
	return emptyLit
}
func (e *jsonEnc) strMap(m map[string]string) string { return e.raw(m, "{}", len(m) == 0) }
func (e *jsonEnc) obj(v any) string                  { return e.raw(v, "{}", false) }
func (e *jsonEnc) slice(v any, empty bool) string    { return e.raw(v, "[]", empty) }
func encodeNull[T any](e *jsonEnc, ptr *T) any {
	if e.err != nil || ptr == nil {
		return nil
	}
	b, err := json.Marshal(ptr)
	if err != nil {
		e.err = err
		return nil
	}
	return string(b)
}
func unmarshalInto(raw string, dst any) error {
	if t := strings.TrimSpace(raw); t != "" && t != "null" {
		return json.Unmarshal([]byte(t), dst)
	}
	return nil
}
func decNullPtr[T any](errp *error, ns sql.NullString) *T {
	if *errp != nil || !ns.Valid {
		return nil
	}
	var out T
	if err := json.Unmarshal([]byte(ns.String), &out); err != nil {
		*errp = err
		return nil
	}
	return &out
}
func sortedStringKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }
func publicationAttemptID(prID string, epoch uint64, jobID string) string {
	if jid := strings.TrimSpace(jobID); jid != "" {
		return "att-" + jid
	}
	return fmt.Sprintf("att-%s-e%d", strings.TrimSpace(prID), epoch)
}
func attemptModeFromMergeStartMode(mode MergeStartMode) PublicationAttemptMode {
	return cmp.Or(map[MergeStartMode]PublicationAttemptMode{MergeStartManualResume: AttemptModeManualResume, MergeStartAutoResume: AttemptModeAutoResume}[mode], AttemptModeInitial)
}

func (s *PublicationStore) ensureReplaceStepsColumn(ctx context.Context, sq *store.SQLiteStore) error {
	if s == nil || sq == nil || s.replaceStepsMigrated.Load() {
		return nil
	}
	s.schemaMu.Lock()
	defer s.schemaMu.Unlock()
	if s.replaceStepsMigrated.Load() {
		return nil
	}
	if err := sq.WithinTx(ctx, func(sqlTx *sql.Tx) error {
		var has int
		if err := sqlTx.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info('pr_commits') WHERE lower(name) = 'replace_steps'`).Scan(&has); err != nil || has > 0 {
			return err
		}
		_, err := sqlTx.ExecContext(ctx, `ALTER TABLE pr_commits ADD COLUMN replace_steps INTEGER NOT NULL DEFAULT 0 CHECK (replace_steps IN (0, 1))`)
		return err
	}); err != nil {
		return err
	}
	s.replaceStepsMigrated.Store(true)
	return nil
}

func scanSQLPRRow(sc sqlRowScanner) (*loadedPR, error) {
	var (
		out                                                                         loadedPR
		stateStr, baseBL, syncedTF, stepBase, stepExp                               string
		checks, comments, threads, legacyPlans, author                              string
		isDraft, pendingTR                                                          int
		dependsOn, activeGrant, recBlock, pendCp, lastMerge, lastRec, atc, mergedBy sql.NullString
		execEpoch                                                                   int64
	)
	if err := sc.Scan(
		&out.pr.ID, &out.pr.ProfileID, &out.pr.Number, &out.pr.WorkspaceID, &out.pr.OwnerThreadID, &out.pr.WorktreePath, &out.pr.Branch,
		&out.pr.BaseEnv, &out.pr.Title, &out.pr.Body, &stateStr, &isDraft, &dependsOn, &out.pr.DependsOnNumber,
		&out.pr.RequestedTransport, &out.pr.ResolvedTransport, &pendingTR, &out.pr.TransportCreateAttemptedAt, &out.pr.TransportDescription,
		&out.pr.HeadCommitOID, &out.pr.ReviewDecision, &out.pr.ActiveJobID, &activeGrant, &execEpoch, &out.pr.SapConfirmedAt,
		&baseBL, &syncedTF, &stepBase, &stepExp, &checks, &comments, &threads,
		&recBlock, &pendCp, &lastMerge, &lastRec, &atc, &legacyPlans, &author, &mergedBy,
		&out.pr.CreatedAt, &out.pr.UpdatedAt, &out.pr.MergedAt, &out.pr.ClosedAt,
	); err != nil {
		return nil, err
	}
	out.pr.State, out.pr.IsDraft, out.pr.PendingTransportCreate = PrState(stateStr), isDraft == 1, pendingTR == 1
	out.pr.DependsOn, out.activeGrantID, out.pr.ExecutionEpoch = dependsOn.String, activeGrant.String, uint64(max(execEpoch, 0))
	for _, f := range []struct {
		r string
		d any
	}{{baseBL, &out.pr.BaseBaseline}, {syncedTF, &out.pr.SyncedTargetFiles}, {stepBase, &out.pr.StepBaseETags}, {stepExp, &out.pr.StepExpectedAfterETags}, {checks, &out.pr.Checks}, {comments, &out.pr.Comments}, {threads, &out.pr.ReviewThreads}, {legacyPlans, &out.pr.LegacyPlanIDs}, {author, &out.pr.Author}} {
		if err := unmarshalInto(f.r, f.d); err != nil {
			return nil, fmt.Errorf("sql decode pr %q: %w", out.pr.ID, err)
		}
	}
	var err error
	out.pr.RecoveryBlock, out.pr.PendingCheckpoint, out.pr.LastMergeJob, out.pr.LastReconcile, out.pr.PostAtc, out.pr.MergedBy = decNullPtr[RecoveryBlock](&err, recBlock), decNullPtr[PendingCheckpoint](&err, pendCp), decNullPtr[SapPrMergeJob](&err, lastMerge), decNullPtr[ReconcileReport](&err, lastRec), decNullPtr[SapPrPostAtcResult](&err, atc), decNullPtr[SapPrActor](&err, mergedBy)
	return &out, err
}

func scanSQLJobRow(sc sqlRowScanner) (jobs.BackgroundJob, error) {
	var j jobs.BackgroundJob
	var prID sql.NullString
	var stepStates, phaseStats string
	if err := sc.Scan(&j.ID, &j.Kind, &j.State, &j.WorkspaceID, &j.OwnerThreadID, &j.ProfileID, &prID, &j.PrNumber, &j.CommitOID, &j.Phase, &j.Label, &j.CompletedSteps, &j.TotalSteps, &j.Pct, &stepStates, &j.ResumeAttempt, &j.MaxResumeAttempts, &j.NextRetryAt, &j.CreatedTRKORR, &j.ErrorCode, &j.ErrorMessage, &phaseStats, &j.StartedAt, &j.UpdatedAt, &j.FinishedAt); err != nil {
		return jobs.BackgroundJob{}, err
	}
	j.PrID = prID.String
	return j, cmp.Or(unmarshalInto(stepStates, &j.StepStates), unmarshalInto(phaseStats, &j.PhaseStats))
}
func scanSQLGrantRow(sc sqlRowScanner) (MergeApprovalGrant, error) {
	var g MergeApprovalGrant
	var approvedBy string
	var revoked int
	if err := sc.Scan(&g.ID, &g.PrID, &g.CommitOID, &g.ContentHash, &g.EffectiveTargetDigest, &g.ProfileID, &approvedBy, &g.ApprovedAt, &g.ExpiresAt, &revoked, &g.RevokedReason); err != nil {
		return MergeApprovalGrant{}, err
	}
	g.Revoked = revoked == 1
	return g, unmarshalInto(approvedBy, &g.ApprovedBy)
}

func queryByIDs[T any](tx *PublicationTx, ids []string, singleSQL, multiPfx, multiSuf string, scan func(sqlRowScanner) (T, error)) ([]T, error) {
	if len(ids) == 1 {
		return queryList(tx, singleSQL, scan, ids[0])
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	return queryList(tx, multiPfx+strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")+multiSuf, scan, args...)
}

func (tx *PublicationTx) hydratePRs(byID map[string]*loadedPR) error {
	if len(byID) == 0 {
		return nil
	}
	ids := sortedStringKeys(byID)
	type commitRow struct {
		prID string
		c    SapPrCommit
	}
	const cCols = `pr_id, seq, oid, parent_oid, content_hash, title, body, message, author_json, before_files_json, after_files_json, touched_objects_json, steps_json, replace_steps, additions, deletions, changed_files, created_at`
	cList, err := queryByIDs(tx, ids, `SELECT `+cCols+` FROM pr_commits WHERE pr_id = ? ORDER BY seq ASC`, `SELECT `+cCols+` FROM pr_commits WHERE pr_id IN (`, `) ORDER BY pr_id ASC, seq ASC`, func(sc sqlRowScanner) (commitRow, error) {
		var r commitRow
		var author, before, after, touched, steps string
		var seq, repl int
		if err := sc.Scan(&r.prID, &seq, &r.c.OID, &r.c.ParentOID, &r.c.ContentHash, &r.c.Title, &r.c.Body, &r.c.Message, &author, &before, &after, &touched, &steps, &repl, &r.c.Additions, &r.c.Deletions, &r.c.ChangedFiles, &r.c.CreatedAt); err != nil {
			return r, err
		}
		r.c.ReplaceSteps = repl == 1
		return r, cmp.Or(unmarshalInto(author, &r.c.Author), unmarshalInto(before, &r.c.BeforeFiles), unmarshalInto(after, &r.c.AfterFiles), unmarshalInto(touched, &r.c.TouchedObjects), unmarshalInto(steps, &r.c.Steps))
	})
	if err != nil {
		return err
	}
	for _, r := range cList {
		if lp := byID[r.prID]; lp != nil {
			lp.pr.Commits = append(lp.pr.Commits, r.c)
		}
	}
	const gOrd = `revoked ASC, CASE WHEN revoked_reason = 'superseded' THEN 1 ELSE 0 END ASC, approved_at DESC, rowid DESC`
	grants, err := queryByIDs(tx, ids, `SELECT `+grantsSelectCols+` FROM approval_grants WHERE pr_id = ? ORDER BY `+gOrd+` LIMIT 1`, `SELECT `+grantsSelectCols+` FROM approval_grants WHERE pr_id IN (`, `) ORDER BY pr_id ASC, `+gOrd, scanSQLGrantRow)
	if err != nil {
		return err
	}
	best := make(map[string]*MergeApprovalGrant, len(byID))
	for _, g := range grants {
		if lp := byID[g.PrID]; lp != nil && ((lp.activeGrantID != "" && g.ID == lp.activeGrantID) || best[g.PrID] == nil) {
			cp := g
			best[g.PrID] = &cp
		}
	}
	for id, g := range best {
		byID[id].pr.ApprovalGrant = g
	}
	return nil
}

func (tx *PublicationTx) loadPRSingle(q string, args ...any) (*SapPullRequest, bool, error) {
	lp, ok, err := queryOne(tx, q, scanSQLPRRow, args...)
	if err != nil || !ok {
		return nil, false, err
	}
	return &lp.pr, true, tx.hydratePRs(map[string]*loadedPR{lp.pr.ID: lp})
}
func (tx *PublicationTx) GetPR(prID string) (*SapPullRequest, bool, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, false, err
	} else if id := strings.TrimSpace(prID); id != "" {
		return tx.loadPRSingle(`SELECT `+pullRequestsSelectCols+` FROM pull_requests WHERE pr_id = ?`, id)
	}
	return nil, false, nil
}
func (tx *PublicationTx) GetByNumber(profID string, num int) (*SapPullRequest, bool, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, false, err
	} else if p := strings.TrimSpace(profID); p != "" && num > 0 {
		return tx.loadPRSingle(`SELECT `+pullRequestsSelectCols+` FROM pull_requests WHERE profile_id = ? AND number = ? LIMIT 1`, p, num)
	}
	return nil, false, nil
}
func (tx *PublicationTx) loadPRsByQuery(q string, args ...any) ([]*SapPullRequest, error) {
	ordered, err := queryList(tx, q, scanSQLPRRow, args...)
	if err != nil {
		return nil, err
	}
	byID, out := make(map[string]*loadedPR, len(ordered)), make([]*SapPullRequest, len(ordered))
	for i, lp := range ordered {
		byID[lp.pr.ID], out[i] = lp, &lp.pr
	}
	return out, tx.hydratePRs(byID)
}
func (tx *PublicationTx) ListAllPRs() ([]*SapPullRequest, error) {
	return tx.loadPRsByQuery(`SELECT ` + pullRequestsSelectCols + ` FROM pull_requests ORDER BY pr_id ASC`)
}
func (tx *PublicationTx) queryStrings(q string, args ...any) ([]string, error) {
	return queryList(tx, q, func(sc sqlRowScanner) (string, error) { var v string; return v, sc.Scan(&v) }, args...)
}
func (tx *PublicationTx) GetProfilePRMap(profID string) (map[string]*SapPullRequest, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, err
	}
	out := map[string]*SapPullRequest{}
	if p := strings.TrimSpace(profID); p != "" {
		list, err := tx.loadPRsByQuery(`SELECT `+pullRequestsSelectCols+` FROM pull_requests WHERE profile_id = ? ORDER BY pr_id ASC`, p)
		for _, pr := range list {
			out[pr.ID] = pr
		}
		return out, err
	}
	return out, nil
}
func (tx *PublicationTx) ListActivePRsFiltered(f ActivePRFilter) ([]*SapPullRequest, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, err
	}
	var wanted []string
	for _, st := range f.States {
		if st.IsActive() {
			wanted = append(wanted, string(st))
		}
	}
	slices.Sort(wanted)
	wanted = slices.Compact(wanted)
	if len(f.States) > 0 && len(wanted) == 0 {
		return []*SapPullRequest{}, nil
	}
	clauses, args := []string{"state IN (" + activePRStatesSQL + ")"}, []any(nil)
	if len(wanted) > 0 {
		clauses = append(clauses, "state IN ("+strings.TrimSuffix(strings.Repeat("?,", len(wanted)), ",")+")")
		for _, st := range wanted {
			args = append(args, st)
		}
	}
	for _, kv := range []struct{ col, val string }{{"profile_id = ?", f.ProfileID}, {"workspace_id = ?", f.WorkspaceID}} {
		if v := strings.TrimSpace(kv.val); v != "" {
			clauses, args = append(clauses, kv.col), append(args, v)
		}
	}
	if o := strings.TrimSpace(f.OwnerThreadID); o != "" {
		clauses, args = append(clauses, "owner_thread_id <> ''", "owner_thread_id = ?"), append(args, o)
	}
	return tx.loadPRsByQuery(`SELECT `+pullRequestsSelectCols+` FROM pull_requests WHERE `+strings.Join(clauses, " AND ")+` ORDER BY number ASC, pr_id ASC`, args...)
}
func (tx *PublicationTx) GetActivePublicationIndex() (*ActivePublicationIndex, error) {
	prs, err := queryList(tx, `SELECT pr_id, number, profile_id, workspace_id, owner_thread_id, state, active_job_id FROM pull_requests WHERE state IN (`+activePRStatesSQL+`) ORDER BY pr_id ASC`, func(sc sqlRowScanner) (ActivePREntry, error) {
		var e ActivePREntry
		var st string
		err := sc.Scan(&e.PrID, &e.Number, &e.ProfileID, &e.WorkspaceID, &e.OwnerThreadID, &st, &e.ActiveJobID)
		e.State = PrState(st)
		return e, err
	})
	if err != nil {
		return nil, err
	}
	jList, err := queryList(tx, `SELECT job_id, kind, state, pr_id, workspace_id, profile_id FROM jobs WHERE state IN ('queued','running') ORDER BY job_id ASC`, func(sc sqlRowScanner) (ActivePublicationJobEntry, error) {
		var e ActivePublicationJobEntry
		var prID sql.NullString
		err := sc.Scan(&e.JobID, &e.Kind, &e.State, &prID, &e.WorkspaceID, &e.ProfileID)
		e.PrID = strings.TrimSpace(prID.String)
		return e, err
	})
	if err != nil {
		return nil, err
	}
	idx := &ActivePublicationIndex{1, make(map[string]ActivePREntry, len(prs)), make(map[string]ActivePublicationJobEntry, len(jList))}
	for _, e := range prs {
		idx.ActivePRs[strings.TrimSpace(e.PrID)] = e
	}
	for _, e := range jList {
		idx.ActiveJobs[strings.TrimSpace(e.JobID)] = e
	}
	return idx, nil
}
func (tx *PublicationTx) GetPRVersion(prID string) (PRVersion, bool, error) {
	v, ok, err := queryOneByTrimmed(tx, prID, `SELECT head_commit_oid, generation FROM pull_requests WHERE pr_id = ?`, func(sc sqlRowScanner) (PRVersion, error) {
		var h string
		var g int64
		err := sc.Scan(&h, &g)
		return PRVersion{strings.TrimSpace(h), uint64(max(g, 0))}, err
	})
	if err != nil || !ok {
		return PRVersion{}, false, err
	}
	return *v, true, nil
}
func (tx *PublicationTx) GetGrant(prID string) (*MergeApprovalGrant, bool, error) {
	return queryOneByTrimmed(tx, prID, `SELECT `+grantsSelectCols+` FROM approval_grants WHERE pr_id = ? ORDER BY revoked ASC, CASE WHEN revoked_reason = 'superseded' THEN 1 ELSE 0 END ASC, approved_at DESC, rowid DESC LIMIT 1`, scanSQLGrantRow)
}
func (tx *PublicationTx) GetJob(jobID string) (*jobs.BackgroundJob, bool, error) {
	return queryOneByTrimmed(tx, jobID, `SELECT `+jobsSelectCols+` FROM jobs WHERE job_id = ?`, scanSQLJobRow)
}
func (tx *PublicationTx) ListJobs() ([]jobs.BackgroundJob, error) {
	return queryList(tx, `SELECT `+jobsSelectCols+` FROM jobs ORDER BY job_id ASC`, scanSQLJobRow)
}
func (tx *PublicationTx) GetActiveJobIDs() ([]string, error) {
	return tx.queryStrings(`SELECT job_id FROM jobs WHERE state IN ('queued','running') ORDER BY job_id ASC`)
}
func (tx *PublicationTx) ListActiveJobs() ([]jobs.BackgroundJob, error) {
	return queryList(tx, `SELECT `+jobsSelectCols+` FROM jobs WHERE state IN ('queued','running') ORDER BY job_id ASC`, scanSQLJobRow)
}
func (tx *PublicationTx) FindActivePRPublicationJob(prID string, ignore map[string]struct{}) (*jobs.BackgroundJob, error) {
	if _, err := tx.requireSQL(); err != nil {
		return nil, err
	} else if id := strings.TrimSpace(prID); id != "" {
		list, err := queryList(tx, `SELECT `+jobsSelectCols+` FROM jobs WHERE pr_id = ? AND kind IN (?,?) AND state IN ('queued','running') ORDER BY job_id ASC`, scanSQLJobRow, id, jobs.KindPrMerge, jobs.KindPrReconcile)
		if err != nil {
			return nil, err
		}
		for i := range list {
			if _, ig := ignore[strings.TrimSpace(list[i].ID)]; !ig {
				j := list[i]
				return &j, nil
			}
		}
	}
	return nil, nil
}
func (tx *PublicationTx) CollectReferencedBlobs() (map[string]struct{}, error) {
	refs := map[string]struct{}{}
	for _, q := range []string{
		`SELECT base_baseline_json, synced_target_files_json FROM pull_requests WHERE base_baseline_json <> '{}' OR synced_target_files_json <> '{}'`,
		`SELECT before_files_json, after_files_json FROM pr_commits WHERE before_files_json <> '{}' OR after_files_json <> '{}'`,
	} {
		pairs, err := queryList(tx, q, func(sc sqlRowScanner) ([2]string, error) { var p [2]string; return p, sc.Scan(&p[0], &p[1]) })
		if err != nil {
			return nil, err
		}
		for _, p := range pairs {
			for _, raw := range p {
				if t := strings.TrimSpace(raw); t != "" && t != "{}" && t != "null" {
					var m map[string]string
					if err := json.Unmarshal([]byte(t), &m); err != nil {
						return nil, err
					}
					for _, sha := range m {
						if canonical.IsValidHex64(sha) {
							refs[sha] = struct{}{}
						}
					}
				}
			}
		}
	}
	return refs, nil
}
func (tx *PublicationTx) loadActiveWorkspacePRs(wsID, order string) ([]*SapPullRequest, error) {
	if _, err := tx.requireSQL(); err != nil || strings.TrimSpace(wsID) == "" {
		return nil, err
	}
	return tx.loadPRsByQuery(`SELECT `+pullRequestsSelectCols+` FROM pull_requests WHERE workspace_id = ? AND state IN (`+activePRStatesSQL+`) ORDER BY `+order, strings.TrimSpace(wsID))
}
func (tx *PublicationTx) ListActiveObjectClaims(wsID string) ([]ActiveObjectClaim, error) {
	prs, err := tx.loadActiveWorkspacePRs(wsID, `pr_id ASC`)
	if err != nil {
		return nil, err
	}
	w, out := strings.TrimSpace(wsID), []ActiveObjectClaim(nil)
	for _, pr := range prs {
		if head := pr.HeadCommit(); head != nil {
			createdAt, ref := firstNonEmpty(pr.CreatedAt, head.CreatedAt), fmt.Sprintf("PR#%d", pr.Number)
			for _, o := range head.TouchedObjects {
				if ct, n := CanonicalObjectType(o.ObjectType), strings.ToUpper(strings.TrimSpace(o.ObjectName)); ct != "" && n != "" {
					out = append(out, ActiveObjectClaim{w, pr.ID, ref, ct, n, ct + ":" + n, createdAt, pr.Number, normalizeMethods(o.Methods), dedupeSortedStrings(o.Paths), pr.State})
				}
			}
		}
	}
	return out, nil
}
func (tx *PublicationTx) DetectIntraWorktreeOverlaps(wsID string) ([]IntraWorktreeOverlap, error) {
	activePRs, err := tx.loadActiveWorkspacePRs(wsID, `number ASC, pr_id ASC`)
	if err != nil || len(activePRs) < 2 {
		return nil, err
	}
	prsByID, profs := make(map[string]*SapPullRequest, len(activePRs)), map[string]struct{}{}
	for _, pr := range activePRs {
		prsByID[pr.ID] = pr
		if p := strings.TrimSpace(pr.ProfileID); p != "" {
			profs[p] = struct{}{}
		}
	}
	for _, p := range sortedStringKeys(profs) {
		pm, err := tx.GetProfilePRMap(p)
		if err != nil {
			return nil, err
		}
		for id, pr := range pm {
			if prsByID[id] == nil {
				prsByID[id] = pr
			}
		}
	}
	type objEnt struct {
		t, n, k string
		m, p    []string
	}
	prObjs := make(map[string]map[string]objEnt, len(activePRs))
	for _, pr := range activePRs {
		m := map[string]objEnt{}
		if head := pr.HeadCommit(); head != nil {
			for _, o := range head.TouchedObjects {
				if k := CanonicalObjectKey(o.ObjectType, o.ObjectName); k != "" {
					if ex, ok := m[k]; ok {
						if len(ex.m) == 0 || len(o.Methods) == 0 {
							ex.m = nil
						} else {
							ex.m = normalizeMethods(append(ex.m, o.Methods...))
						}
						ex.p = dedupeSortedStrings(append(ex.p, o.Paths...))
						m[k] = ex
					} else {
						m[k] = objEnt{CanonicalObjectType(o.ObjectType), strings.ToUpper(strings.TrimSpace(o.ObjectName)), k, normalizeMethods(o.Methods), dedupeSortedStrings(o.Paths)}
					}
				}
			}
		}
		prObjs[pr.ID] = m
	}
	var overlaps []IntraWorktreeOverlap
	for i := 0; i < len(activePRs); i++ {
		for j := i + 1; j < len(activePRs); j++ {
			prA, prB := activePRs[i], activePRs[j]
			if AreRelatedInStack(prsByID, prA.ID, prB.ID) {
				continue
			}
			for _, k := range sortedStringKeys(prObjs[prA.ID]) {
				if eB, ok := prObjs[prB.ID][k]; ok {
					eA := prObjs[prA.ID][k]
					if hit, shared := methodsOverlap(eA.m, eB.m); hit {
						overlaps = append(overlaps, IntraWorktreeOverlap{eA.t, eA.n, k, shared, dedupeSortedStrings(append(slices.Clone(eA.p), eB.p...)), prA, prB})
					}
				}
			}
		}
	}
	return overlaps, nil
}

func (tx *PublicationTx) SavePR(pr *SapPullRequest) error {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return err
	} else if pr == nil || strings.TrimSpace(pr.ID) == "" {
		return errors.New("pull request id is required")
	}
	return tx.writePR(sqlTx, pr)
}
func (tx *PublicationTx) SavePRWithVersion(pr *SapPullRequest) (PRVersion, error) {
	if err := tx.SavePR(pr); err != nil {
		return PRVersion{}, err
	}
	id := strings.TrimSpace(pr.ID)
	row, err := tx.queryRow(`SELECT generation FROM pull_requests WHERE pr_id = ?`, id)
	if err != nil {
		return PRVersion{}, err
	}
	var prevGen int64
	if err := row.Scan(&prevGen); err != nil {
		return PRVersion{}, err
	}
	_, err = tx.exec(`UPDATE pull_requests SET generation = ? WHERE pr_id = ?`, prevGen+1, id)
	return PRVersion{strings.TrimSpace(pr.HeadCommitOID), uint64(prevGen + 1)}, err
}
func (tx *PublicationTx) NextPRNumber(profID string) (int, error) {
	p, seq := strings.TrimSpace(profID), 1
	row, err := tx.queryRow(`SELECT next_number FROM pr_profile_sequences WHERE profile_id = ?`, p)
	if err != nil {
		return 0, err
	}
	var stored int
	if err := row.Scan(&stored); err == nil && stored > 0 {
		seq = stored
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	} else {
		row2, _ := tx.queryRow(`SELECT COALESCE(MAX(number), 0) FROM pull_requests WHERE profile_id = ?`, p)
		var maxNum int
		if err := row2.Scan(&maxNum); err != nil {
			return 0, err
		}
		seq = max(seq, maxNum+1)
	}
	_, err = tx.exec(`INSERT INTO pr_profile_sequences (profile_id, next_number, updated_at) VALUES (?, ?, ?) ON CONFLICT(profile_id) DO UPDATE SET next_number = excluded.next_number, updated_at = excluded.updated_at`, p, seq+1, nowRFC3339(""))
	return seq, err
}
func (tx *PublicationTx) SaveGrant(g *MergeApprovalGrant) error {
	if sqlTx, err := tx.requireSQL(); err != nil {
		return err
	} else if g == nil || strings.TrimSpace(g.PrID) == "" {
		return errors.New("merge approval grant prId is required")
	} else {
		return tx.writeGrant(sqlTx, g)
	}
}
func (tx *PublicationTx) SaveJob(j jobs.BackgroundJob) error {
	return tx.SaveJobsAndActiveIndex([]jobs.BackgroundJob{j}, nil)
}
func (tx *PublicationTx) SaveJobsAndActiveIndex(list []jobs.BackgroundJob, _ []string) error {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return err
	}
	for _, j := range list {
		if err := tx.writeJob(sqlTx, j); err != nil {
			return err
		}
	}
	return nil
}

func (tx *PublicationTx) writePR(sqlTx *sql.Tx, pr *SapPullRequest) error {
	ctx, sq, prID := tx.txCtx(), tx.sqliteStore(), strings.TrimSpace(pr.ID)
	if prID == "" {
		return errors.New("sql write pull_requests: pr_id is required")
	}
	var activeGrantID any
	if pr.ApprovalGrant != nil {
		if !pr.ApprovalGrant.Revoked && strings.TrimSpace(pr.ApprovalGrant.ID) != "" {
			activeGrantID = strings.TrimSpace(pr.ApprovalGrant.ID)
		}
	} else if gid, ok, err := queryOne(tx, `SELECT grant_id FROM approval_grants WHERE pr_id = ? AND revoked = 0 LIMIT 1`, func(sc sqlRowScanner) (string, error) { var s string; return s, sc.Scan(&s) }, prID); err != nil {
		return err
	} else if ok && strings.TrimSpace(gid) != "" {
		activeGrantID = strings.TrimSpace(gid)
	}
	recActive, recReason := 0, ""
	if pr.RecoveryBlock != nil {
		recActive, recReason = boolToSQLInt(pr.RecoveryBlock.Active), string(pr.RecoveryBlock.Reason)
	}
	var e jsonEnc
	baseBL, syncedTF, stepBase, stepExp := e.strMap(pr.BaseBaseline), e.strMap(pr.SyncedTargetFiles), e.strMap(pr.StepBaseETags), e.strMap(pr.StepExpectedAfterETags)
	checks, comments, threads, legacyPlans, author := e.slice(pr.Checks, len(pr.Checks) == 0), e.slice(pr.Comments, len(pr.Comments) == 0), e.slice(pr.ReviewThreads, len(pr.ReviewThreads) == 0), e.slice(pr.LegacyPlanIDs, len(pr.LegacyPlanIDs) == 0), e.obj(pr.Author)
	recBlock, pendCp, lastMerge, lastRec, postAtc, mergedBy := encodeNull(&e, pr.RecoveryBlock), encodeNull(&e, pr.PendingCheckpoint), encodeNull(&e, pr.LastMergeJob), encodeNull(&e, pr.LastReconcile), encodeNull(&e, pr.PostAtc), encodeNull(&e, pr.MergedBy)
	if e.err != nil {
		return e.err
	}
	const q = `INSERT INTO pull_requests (pr_id, profile_id, number, workspace_id, owner_thread_id, worktree_path, branch, base_env, title, body, state, is_draft, depends_on_pr_id, depends_on_number, requested_transport, resolved_transport, pending_transport_create, transport_create_attempted_at, transport_description, head_commit_oid, review_decision, active_job_id, active_grant_id, generation, execution_epoch, recovery_active, recovery_reason, sap_confirmed_at, base_baseline_json, synced_target_files_json, step_base_etags_json, step_expected_after_etags_json, checks_json, comments_json, review_threads_json, recovery_block_json, pending_checkpoint_json, last_merge_job_json, last_reconcile_json, post_atc_json, legacy_plan_ids_json, author_json, merged_by_json, created_at, updated_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(pr_id) DO UPDATE SET profile_id=excluded.profile_id, number=excluded.number, workspace_id=excluded.workspace_id, owner_thread_id=excluded.owner_thread_id, worktree_path=excluded.worktree_path, branch=excluded.branch, base_env=excluded.base_env, title=excluded.title, body=excluded.body, state=excluded.state, is_draft=excluded.is_draft, depends_on_pr_id=excluded.depends_on_pr_id, depends_on_number=excluded.depends_on_number, requested_transport=excluded.requested_transport, resolved_transport=excluded.resolved_transport, pending_transport_create=excluded.pending_transport_create, transport_create_attempted_at=excluded.transport_create_attempted_at, transport_description=excluded.transport_description, head_commit_oid=excluded.head_commit_oid, review_decision=excluded.review_decision, active_job_id=excluded.active_job_id, active_grant_id=excluded.active_grant_id, execution_epoch=excluded.execution_epoch, recovery_active=excluded.recovery_active, recovery_reason=excluded.recovery_reason, sap_confirmed_at=excluded.sap_confirmed_at, base_baseline_json=excluded.base_baseline_json, synced_target_files_json=excluded.synced_target_files_json, step_base_etags_json=excluded.step_base_etags_json, step_expected_after_etags_json=excluded.step_expected_after_etags_json, checks_json=excluded.checks_json, comments_json=excluded.comments_json, review_threads_json=excluded.review_threads_json, recovery_block_json=excluded.recovery_block_json, pending_checkpoint_json=excluded.pending_checkpoint_json, last_merge_job_json=excluded.last_merge_job_json, last_reconcile_json=excluded.last_reconcile_json, post_atc_json=excluded.post_atc_json, legacy_plan_ids_json=excluded.legacy_plan_ids_json, author_json=excluded.author_json, merged_by_json=excluded.merged_by_json, created_at=excluded.created_at, updated_at=excluded.updated_at, merged_at=excluded.merged_at, closed_at=excluded.closed_at`
	if _, err := txExec(ctx, sq, sqlTx, q, prID, strings.TrimSpace(pr.ProfileID), pr.Number, strings.TrimSpace(pr.WorkspaceID), strings.TrimSpace(pr.OwnerThreadID), pr.WorktreePath, pr.Branch, firstNonEmpty(strings.ToUpper(strings.TrimSpace(pr.BaseEnv)), BaseEnvDEV), pr.Title, pr.Body, string(pr.State), boolToSQLInt(pr.IsDraft), nullIfEmptyString(pr.DependsOn), pr.DependsOnNumber, pr.RequestedTransport, pr.ResolvedTransport, boolToSQLInt(pr.PendingTransportCreate), pr.TransportCreateAttemptedAt, pr.TransportDescription, pr.HeadCommitOID, pr.ReviewDecision, pr.ActiveJobID, activeGrantID, int64(pr.ExecutionEpoch), recActive, recReason, pr.SapConfirmedAt, baseBL, syncedTF, stepBase, stepExp, checks, comments, threads, recBlock, pendCp, lastMerge, lastRec, postAtc, legacyPlans, author, mergedBy, pr.CreatedAt, pr.UpdatedAt, pr.MergedAt, pr.ClosedAt); err != nil {
		return fmt.Errorf("sql write pull_requests %q: %w", prID, err)
	}
	return tx.writePRCommits(sqlTx, prID, pr.Commits)
}

func (tx *PublicationTx) writePRCommits(sqlTx *sql.Tx, prID string, commits []SapPrCommit) error {
	ctx, sq := tx.txCtx(), tx.sqliteStore()
	type cKey struct {
		seq, repl int
		oid, hash string
	}
	existing, err := queryList(tx, `SELECT seq, oid, content_hash, replace_steps FROM pr_commits WHERE pr_id = ? ORDER BY seq ASC`, func(sc sqlRowScanner) (cKey, error) {
		var k cKey
		return k, sc.Scan(&k.seq, &k.oid, &k.hash, &k.repl)
	}, prID)
	if err != nil {
		return err
	}
	prefixOK := len(existing) <= len(commits)
	for i := 0; prefixOK && i < len(existing); i++ {
		c := commits[i]
		prefixOK = existing[i].seq == i+1 && existing[i].oid == c.OID && existing[i].hash == c.ContentHash && existing[i].repl == boolToSQLInt(c.ReplaceSteps)
	}
	if prefixOK && len(existing) == len(commits) {
		return nil
	}
	startIdx := 0
	if prefixOK {
		startIdx = len(existing)
	} else if len(existing) > 0 {
		if _, err := txExec(ctx, sq, sqlTx, `DELETE FROM pr_commits WHERE pr_id = ?`, prID); err != nil {
			return err
		}
	}
	const ins = `INSERT INTO pr_commits (pr_id, seq, oid, parent_oid, content_hash, title, body, message, author_json, before_files_json, after_files_json, touched_objects_json, steps_json, replace_steps, additions, deletions, changed_files, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
	for i := startIdx; i < len(commits); i++ {
		c := commits[i]
		var e jsonEnc
		a, b, af, t, s := e.obj(c.Author), e.strMap(c.BeforeFiles), e.strMap(c.AfterFiles), e.slice(c.TouchedObjects, len(c.TouchedObjects) == 0), e.slice(c.Steps, len(c.Steps) == 0)
		if e.err != nil {
			return e.err
		}
		if _, err := txExec(ctx, sq, sqlTx, ins, prID, i+1, c.OID, c.ParentOID, c.ContentHash, c.Title, c.Body, c.Message, a, b, af, t, s, boolToSQLInt(c.ReplaceSteps), c.Additions, c.Deletions, c.ChangedFiles, c.CreatedAt); err != nil {
			return err
		}
	}
	return nil
}

func (tx *PublicationTx) writeGrant(sqlTx *sql.Tx, g *MergeApprovalGrant) error {
	ctx, sq, prID, gid := tx.txCtx(), tx.sqliteStore(), strings.TrimSpace(g.PrID), strings.TrimSpace(g.ID)
	if gid == "" {
		return errors.New("sql write approval_grants: grant_id is required")
	}
	now, revokedAt := nowRFC3339(""), ""
	if !g.Revoked {
		if _, err := txExec(ctx, sq, sqlTx, `UPDATE approval_grants SET revoked = 1, revoked_reason = CASE WHEN revoked_reason = '' THEN 'superseded' ELSE revoked_reason END, revoked_at = CASE WHEN revoked_at = '' THEN ? ELSE revoked_at END WHERE pr_id = ? AND revoked = 0 AND grant_id <> ?`, now, prID, gid); err != nil {
			return err
		}
	} else {
		revokedAt = now
	}
	var e jsonEnc
	approvedBy := e.obj(g.ApprovedBy)
	if e.err != nil {
		return e.err
	}
	const q = `INSERT INTO approval_grants (grant_id, pr_id, commit_oid, content_hash, effective_target_digest, profile_id, approved_by_json, approved_at, expires_at, revoked, revoked_reason, revoked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(grant_id) DO UPDATE SET pr_id=excluded.pr_id, commit_oid=excluded.commit_oid, content_hash=excluded.content_hash, effective_target_digest=excluded.effective_target_digest, profile_id=excluded.profile_id, approved_by_json=excluded.approved_by_json, approved_at=excluded.approved_at, expires_at=excluded.expires_at, revoked=excluded.revoked, revoked_reason=excluded.revoked_reason, revoked_at=CASE WHEN excluded.revoked=0 THEN '' WHEN approval_grants.revoked_at<>'' THEN approval_grants.revoked_at ELSE excluded.revoked_at END`
	if _, err := txExec(ctx, sq, sqlTx, q, gid, prID, g.CommitOID, g.ContentHash, g.EffectiveTargetDigest, strings.TrimSpace(g.ProfileID), approvedBy, g.ApprovedAt, g.ExpiresAt, boolToSQLInt(g.Revoked), g.RevokedReason, revokedAt); err != nil {
		return err
	}
	if !g.Revoked {
		_, err := txExec(ctx, sq, sqlTx, `UPDATE pull_requests SET active_grant_id = ? WHERE pr_id = ?`, gid, prID)
		return err
	}
	_, err := txExec(ctx, sq, sqlTx, `UPDATE pull_requests SET active_grant_id = NULL WHERE pr_id = ? AND active_grant_id = ?`, prID, gid)
	return err
}

func (tx *PublicationTx) writeJob(sqlTx *sql.Tx, job jobs.BackgroundJob) error {
	jobID := strings.TrimSpace(job.ID)
	if jobID == "" {
		return errors.New("sql write jobs: job_id is required")
	}
	var e jsonEnc
	ss, ps := e.slice(job.StepStates, len(job.StepStates) == 0), e.slice(job.PhaseStats, len(job.PhaseStats) == 0)
	if e.err != nil {
		return e.err
	}
	const q = `INSERT INTO jobs (job_id, kind, state, workspace_id, owner_thread_id, profile_id, pr_id, pr_number, commit_oid, phase, label, completed_steps, total_steps, pct, step_states_json, resume_attempt, max_resume_attempts, next_retry_at, created_transport, error_code, error_message, phase_stats_json, row_version, started_at, updated_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(job_id) DO UPDATE SET kind=excluded.kind, state=excluded.state, workspace_id=excluded.workspace_id, owner_thread_id=excluded.owner_thread_id, profile_id=excluded.profile_id, pr_id=excluded.pr_id, pr_number=excluded.pr_number, commit_oid=excluded.commit_oid, phase=excluded.phase, label=excluded.label, completed_steps=excluded.completed_steps, total_steps=excluded.total_steps, pct=excluded.pct, step_states_json=excluded.step_states_json, resume_attempt=excluded.resume_attempt, max_resume_attempts=excluded.max_resume_attempts, next_retry_at=excluded.next_retry_at, created_transport=excluded.created_transport, error_code=excluded.error_code, error_message=excluded.error_message, phase_stats_json=excluded.phase_stats_json, row_version=jobs.row_version+1, started_at=excluded.started_at, updated_at=excluded.updated_at, finished_at=excluded.finished_at`
	_, err := txExec(tx.txCtx(), tx.sqliteStore(), sqlTx, q, jobID, job.Kind, job.State, strings.TrimSpace(job.WorkspaceID), strings.TrimSpace(job.OwnerThreadID), strings.TrimSpace(job.ProfileID), nullIfEmptyString(job.PrID), job.PrNumber, job.CommitOID, job.Phase, job.Label, job.CompletedSteps, job.TotalSteps, job.Pct, ss, job.ResumeAttempt, job.MaxResumeAttempts, job.NextRetryAt, job.CreatedTRKORR, job.ErrorCode, job.ErrorMessage, ps, job.StartedAt, job.UpdatedAt, job.FinishedAt)
	return err
}

func (tx *PublicationTx) hasRecordedMutationReceipts(prID string) (bool, error) {
	return txHasAnyRow(tx, prID,
		`SELECT COUNT(*) FROM mutation_receipts WHERE pr_id = ? AND (dispatch_state IN ('dispatched','completed','uncertain','skipped_prior_confirmed') OR reconcile_outcome IN ('confirmed_applied','unknown','conflict'))`,
		`SELECT COUNT(*) FROM publication_attempts WHERE pr_id = ? AND (completed_steps > 0 OR recorded_steps > 0 OR unknown_steps > 0 OR pending_transport_create = 1 OR transport_create_attempted_at <> '' OR outcome_state IN ('in_progress','merged','checkpoint_pending','auto_resuming','needs_attention','accepted_partial'))`,
	)
}
func (tx *PublicationTx) listPRPublicationJobs(prID string) ([]jobs.BackgroundJob, error) {
	if id := strings.TrimSpace(prID); id != "" && tx.sqlTx() != nil {
		return queryList(tx, `SELECT `+jobsSelectCols+` FROM jobs WHERE pr_id = ? AND kind IN (?,?) ORDER BY started_at DESC`, scanSQLJobRow, id, jobs.KindPrMerge, jobs.KindPrReconcile)
	}
	return nil, nil
}

func (tx *PublicationTx) UpsertPublicationAttempt(rec PublicationAttemptRecord) error {
	sqlTx := tx.sqlTx()
	if sqlTx == nil {
		return nil
	}
	prID := strings.TrimSpace(rec.PrID)
	if prID == "" {
		return errors.New("sql write publication_attempts: pr_id is required")
	}
	aid, now := firstNonEmpty(rec.AttemptID, publicationAttemptID(prID, rec.ExecutionEpoch, rec.JobID)), nowRFC3339(rec.UpdatedAt)
	var e jsonEnc
	recJSON, actorJSON := encodeNull(&e, rec.ReconcileReport), e.obj(rec.Actor)
	if e.err != nil {
		return e.err
	}
	const q = `INSERT INTO publication_attempts (attempt_id, pr_id, pr_number, execution_epoch, job_id, grant_id, commit_oid, content_hash, effective_target_digest, mode, outcome_state, phase, requested_transport, resolved_transport, pending_transport_create, transport_create_attempted_at, resume_attempt, max_resume_attempts, total_steps, completed_steps, recorded_steps, remaining_steps, unknown_steps, error_code, error_message, push_report_id, reconcile_report_json, actor_json, synthesized_from_kv, row_version, started_at, updated_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET pr_number=excluded.pr_number, execution_epoch=excluded.execution_epoch, job_id=CASE WHEN excluded.job_id<>'' THEN excluded.job_id ELSE publication_attempts.job_id END, grant_id=CASE WHEN excluded.grant_id<>'' THEN excluded.grant_id ELSE publication_attempts.grant_id END, commit_oid=CASE WHEN excluded.commit_oid<>'' THEN excluded.commit_oid ELSE publication_attempts.commit_oid END, content_hash=CASE WHEN excluded.content_hash<>'' THEN excluded.content_hash ELSE publication_attempts.content_hash END, effective_target_digest=CASE WHEN excluded.effective_target_digest<>'' THEN excluded.effective_target_digest ELSE publication_attempts.effective_target_digest END, outcome_state=excluded.outcome_state, phase=CASE WHEN excluded.phase<>'' THEN excluded.phase ELSE publication_attempts.phase END, requested_transport=CASE WHEN excluded.requested_transport<>'' THEN excluded.requested_transport ELSE publication_attempts.requested_transport END, resolved_transport=CASE WHEN excluded.resolved_transport<>'' THEN excluded.resolved_transport ELSE publication_attempts.resolved_transport END, pending_transport_create=excluded.pending_transport_create, transport_create_attempted_at=excluded.transport_create_attempted_at, resume_attempt=CASE WHEN excluded.resume_attempt>0 THEN excluded.resume_attempt ELSE publication_attempts.resume_attempt END, max_resume_attempts=CASE WHEN excluded.max_resume_attempts>0 THEN excluded.max_resume_attempts ELSE publication_attempts.max_resume_attempts END, total_steps=CASE WHEN excluded.total_steps>0 THEN excluded.total_steps ELSE publication_attempts.total_steps END, completed_steps=MAX(excluded.completed_steps, publication_attempts.completed_steps), recorded_steps=excluded.recorded_steps, remaining_steps=excluded.remaining_steps, unknown_steps=excluded.unknown_steps, error_code=CASE WHEN excluded.error_code<>'' THEN excluded.error_code ELSE publication_attempts.error_code END, error_message=CASE WHEN excluded.error_message<>'' THEN excluded.error_message ELSE publication_attempts.error_message END, push_report_id=CASE WHEN excluded.push_report_id<>'' THEN excluded.push_report_id ELSE publication_attempts.push_report_id END, reconcile_report_json=COALESCE(excluded.reconcile_report_json, publication_attempts.reconcile_report_json), actor_json=CASE WHEN excluded.actor_json<>'{}' THEN excluded.actor_json ELSE publication_attempts.actor_json END, row_version=publication_attempts.row_version+1, updated_at=excluded.updated_at, finished_at=CASE WHEN excluded.finished_at<>'' THEN excluded.finished_at ELSE publication_attempts.finished_at END`
	_, err := txExec(tx.txCtx(), tx.sqliteStore(), sqlTx, q, aid, prID, rec.PrNumber, int64(rec.ExecutionEpoch), strings.TrimSpace(rec.JobID), strings.TrimSpace(rec.GrantID), rec.CommitOID, rec.ContentHash, rec.EffectiveTargetDigest, string(cmp.Or(rec.Mode, AttemptModeInitial)), string(cmp.Or(rec.OutcomeState, AttemptOutcomeInProgress)), rec.Phase, rec.RequestedTransport, rec.ResolvedTransport, boolToSQLInt(rec.PendingTransportCreate), rec.TransportCreateAttemptedAt, rec.ResumeAttempt, rec.MaxResumeAttempts, rec.TotalSteps, rec.CompletedSteps, rec.RecordedSteps, rec.RemainingSteps, rec.UnknownSteps, rec.ErrorCode, rec.ErrorMessage, rec.PushReportID, recJSON, actorJSON, boolToSQLInt(rec.SynthesizedFromKV), firstNonEmpty(rec.StartedAt, now), now, rec.FinishedAt)
	return err
}
func (tx *PublicationTx) MarkPublicationAttemptOutcome(attemptID string, outcome PublicationAttemptOutcome, phase, errCode, errMsg, pushReportID, now string) error {
	if tx.sqlTx() != nil && strings.TrimSpace(attemptID) != "" {
		ts, fin := nowRFC3339(now), ""
		if outcome != AttemptOutcomeInProgress {
			fin = ts
		}
		_, err := tx.exec(`UPDATE publication_attempts SET outcome_state=?, phase=CASE WHEN ?<>'' THEN ? ELSE phase END, error_code=CASE WHEN ?<>'' THEN ? ELSE error_code END, error_message=CASE WHEN ?<>'' THEN ? ELSE error_message END, push_report_id=CASE WHEN ?<>'' THEN ? ELSE push_report_id END, row_version=row_version+1, updated_at=?, finished_at=CASE WHEN ?<>'' THEN ? ELSE finished_at END WHERE attempt_id=?`, string(outcome), phase, phase, errCode, errCode, errMsg, errMsg, pushReportID, pushReportID, ts, fin, fin, strings.TrimSpace(attemptID))
		return err
	}
	return nil
}
func (tx *PublicationTx) UpdatePublicationAttemptPushReport(attemptID, pushReportID, now string) error {
	if tx.sqlTx() != nil && strings.TrimSpace(attemptID) != "" && strings.TrimSpace(pushReportID) != "" {
		_, err := tx.exec(`UPDATE publication_attempts SET push_report_id=?, row_version=row_version+1, updated_at=? WHERE attempt_id=?`, strings.TrimSpace(pushReportID), nowRFC3339(now), strings.TrimSpace(attemptID))
		return err
	}
	return nil
}
func (tx *PublicationTx) UpsertMutationReceipt(rec MutationReceiptRecord) error {
	sqlTx := tx.sqlTx()
	if sqlTx == nil {
		return nil
	}
	prID, aid := strings.TrimSpace(rec.PrID), strings.TrimSpace(rec.AttemptID)
	if prID == "" || aid == "" {
		return errors.New("sql write mutation_receipts: pr_id and attempt_id are required")
	}
	ctsOut, ctsTR, ctsTask, ctsPkg, ctsReason := string(CTSUnknown), "", "", "", ""
	if rec.CTS != nil {
		n := rec.CTS.Normalized()
		ctsOut, ctsTR, ctsTask, ctsPkg, ctsReason = string(n.Outcome), strings.TrimSpace(n.Transport), strings.TrimSpace(n.Task), strings.TrimSpace(n.Package), strings.TrimSpace(n.Reason)
	}
	const q = `INSERT INTO mutation_receipts (receipt_id, attempt_id, pr_id, commit_oid, step_index, operation, object_key, object_type, object_name, method, path, verifiable, dispatch_state, reconcile_outcome, expected_etag, actual_etag, cts_outcome, cts_transport, cts_task, cts_package, cts_reason, readback_verified, http_calls, error_code, error_message, row_version, dispatched_at, completed_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(attempt_id, step_index) DO UPDATE SET commit_oid=CASE WHEN excluded.commit_oid<>'' THEN excluded.commit_oid ELSE mutation_receipts.commit_oid END, operation=CASE WHEN excluded.operation<>'' THEN excluded.operation ELSE mutation_receipts.operation END, object_key=CASE WHEN excluded.object_key<>'' THEN excluded.object_key ELSE mutation_receipts.object_key END, object_type=CASE WHEN excluded.object_type<>'' THEN excluded.object_type ELSE mutation_receipts.object_type END, object_name=CASE WHEN excluded.object_name<>'' THEN excluded.object_name ELSE mutation_receipts.object_name END, method=CASE WHEN excluded.method<>'' THEN excluded.method ELSE mutation_receipts.method END, path=CASE WHEN excluded.path<>'' THEN excluded.path ELSE mutation_receipts.path END, verifiable=excluded.verifiable, dispatch_state=excluded.dispatch_state, reconcile_outcome=CASE WHEN excluded.reconcile_outcome<>'unverified' THEN excluded.reconcile_outcome ELSE mutation_receipts.reconcile_outcome END, expected_etag=CASE WHEN excluded.expected_etag<>'' THEN excluded.expected_etag ELSE mutation_receipts.expected_etag END, actual_etag=CASE WHEN excluded.actual_etag<>'' THEN excluded.actual_etag ELSE mutation_receipts.actual_etag END, cts_outcome=CASE WHEN excluded.cts_outcome<>'unknown' THEN excluded.cts_outcome ELSE mutation_receipts.cts_outcome END, cts_transport=CASE WHEN excluded.cts_transport<>'' THEN excluded.cts_transport ELSE mutation_receipts.cts_transport END, cts_task=CASE WHEN excluded.cts_task<>'' THEN excluded.cts_task ELSE mutation_receipts.cts_task END, cts_package=CASE WHEN excluded.cts_package<>'' THEN excluded.cts_package ELSE mutation_receipts.cts_package END, cts_reason=CASE WHEN excluded.cts_reason<>'' THEN excluded.cts_reason ELSE mutation_receipts.cts_reason END, readback_verified=MAX(excluded.readback_verified, mutation_receipts.readback_verified), http_calls=MAX(excluded.http_calls, mutation_receipts.http_calls), error_code=CASE WHEN excluded.error_code<>'' THEN excluded.error_code ELSE mutation_receipts.error_code END, error_message=CASE WHEN excluded.error_message<>'' THEN excluded.error_message ELSE mutation_receipts.error_message END, row_version=mutation_receipts.row_version+1, dispatched_at=CASE WHEN mutation_receipts.dispatched_at<>'' THEN mutation_receipts.dispatched_at ELSE excluded.dispatched_at END, completed_at=CASE WHEN excluded.completed_at<>'' THEN excluded.completed_at ELSE mutation_receipts.completed_at END, updated_at=excluded.updated_at`
	_, err := txExec(tx.txCtx(), tx.sqliteStore(), sqlTx, q, firstNonEmpty(rec.ReceiptID, fmt.Sprintf("%s:step:%d", aid, rec.StepIndex)), aid, prID, rec.CommitOID, rec.StepIndex, rec.Operation, rec.ObjectKey, rec.ObjectType, rec.ObjectName, rec.Method, rec.Path, boolToSQLInt(rec.Verifiable), string(cmp.Or(rec.DispatchState, DispatchStatePending)), string(cmp.Or(rec.ReconcileOutcome, ReceiptOutcomeUnverified)), rec.ExpectedETag, rec.ActualETag, ctsOut, ctsTR, ctsTask, ctsPkg, ctsReason, boolToSQLInt(rec.ReadbackVerified), rec.HTTPCalls, rec.ErrorCode, rec.ErrorMessage, rec.DispatchedAt, rec.CompletedAt, nowRFC3339(rec.UpdatedAt))
	return err
}

func buildAttemptRecordFromPR(pr *SapPullRequest, attemptID, jobID string, mode PublicationAttemptMode, outcome PublicationAttemptOutcome, grant *MergeApprovalGrant, actor SapPrActor, now string) PublicationAttemptRecord {
	var cHash, grantID, digest string
	if h := pr.HeadCommit(); h != nil {
		cHash = h.ContentHash
	}
	if g := cmp.Or(grant, pr.ApprovalGrant); g != nil {
		grantID, digest = strings.TrimSpace(g.ID), strings.TrimSpace(g.EffectiveTargetDigest)
	}
	rec := PublicationAttemptRecord{
		AttemptID: attemptID, PrID: pr.ID, PrNumber: pr.Number, ExecutionEpoch: pr.ExecutionEpoch,
		JobID: firstNonEmpty(jobID, pr.ActiveJobID, jobIDOf(pr.LastMergeJob)), GrantID: grantID, CommitOID: pr.HeadCommitOID,
		ContentHash: cHash, EffectiveTargetDigest: digest, Mode: mode, OutcomeState: outcome,
		RequestedTransport: pr.RequestedTransport, ResolvedTransport: pr.ResolvedTransport,
		PendingTransportCreate: pr.PendingTransportCreate, TransportCreateAttemptedAt: pr.TransportCreateAttemptedAt,
		Actor: actor, StartedAt: now, UpdatedAt: now,
	}
	if mj := pr.LastMergeJob; mj != nil {
		rec.Phase, rec.ResumeAttempt, rec.MaxResumeAttempts, rec.TotalSteps, rec.CompletedSteps, rec.ErrorCode, rec.ErrorMessage, rec.PushReportID, rec.StartedAt = mj.Phase, mj.ResumeAttempt, mj.MaxResumeAttempts, mj.TotalSteps, mj.CompletedSteps, mj.ErrorCode, mj.ErrorMessage, mj.PushReportID, firstNonEmpty(mj.StartedAt, now)
		if outcome != AttemptOutcomeInProgress {
			rec.FinishedAt = strings.TrimSpace(mj.FinishedAt)
		}
	}
	if lr := pr.LastReconcile; lr != nil {
		rec.RecordedSteps, rec.RemainingSteps, rec.UnknownSteps, rec.ReconcileReport, rec.ErrorCode = lr.RecordedSteps, lr.RemainingSteps, lr.UnknownSteps, lr, firstNonEmpty(rec.ErrorCode, lr.ConflictReason)
	}
	if outcome != AttemptOutcomeInProgress && rec.FinishedAt == "" {
		rec.FinishedAt = now
	}
	return rec
}
func receiptFromMergeStep(attemptID string, pr *SapPullRequest, step MergeStep, expectedETag string, ds MutationDispatchState, ro MutationReceiptReconcileOutcome, res *StepWriteResult, cts *CTSEvidence, errCode, errMsg, now string) MutationReceiptRecord {
	id := IdentityOf(step)
	rec := MutationReceiptRecord{
		AttemptID: attemptID, PrID: pr.ID, CommitOID: pr.HeadCommitOID, StepIndex: step.Index, Operation: id.Operation,
		ObjectKey: step.ObjectKey, ObjectType: step.ObjectType, ObjectName: step.ObjectName, Method: id.Method, Path: normalizePRPath(step.Path),
		Verifiable: !IsUnverifiableMutation(id.Operation), DispatchState: ds, ReconcileOutcome: ro, ExpectedETag: strings.TrimSpace(expectedETag),
		CTS: cts, ErrorCode: strings.TrimSpace(errCode), ErrorMessage: strings.TrimSpace(errMsg), UpdatedAt: now,
	}
	if ds == DispatchStateDispatched {
		rec.DispatchedAt = now
	} else if ds == DispatchStateCompleted || ds == DispatchStateFailedPreDispatch || ds == DispatchStateSkippedPriorConfirmed {
		rec.CompletedAt = now
	}
	if res != nil {
		rec.ActualETag, rec.ReadbackVerified, rec.HTTPCalls = strings.TrimSpace(res.ActualETag), res.NormalizedReadback || len(res.ReadbackLines) > 0, res.HTTPCalls
		if res.CTS != nil {
			cp := res.CTS.Normalized()
			rec.CTS = &cp
		}
	}
	return rec
}
func dualWriteTransitionAttemptAndReceipts(tx *PublicationTx, pr *SapPullRequest, targetState PrState, opts TransitionOptions, now string) error {
	if tx == nil || tx.sqlTx() == nil || pr == nil {
		return nil
	}
	aid, jobID, epoch := strings.TrimSpace(opts.AttemptID), "", pr.ExecutionEpoch
	switch {
	case opts.AttemptMode == AttemptModeAcceptSapState:
		aid = firstNonEmpty(aid, "att-accept-"+uuid.NewString())
	case opts.AttemptMode != "":
		jobID = strings.TrimSpace(pr.ActiveJobID)
		aid = firstNonEmpty(aid, publicationAttemptID(pr.ID, pr.ExecutionEpoch, jobID))
	case opts.Guard != nil && strings.TrimSpace(opts.Guard.JobID) != "":
		jobID, aid = strings.TrimSpace(opts.Guard.JobID), firstNonEmpty(aid, publicationAttemptID(pr.ID, opts.Guard.Epoch, strings.TrimSpace(opts.Guard.JobID)))
		if !opts.AcquireExecutionEpoch {
			epoch = opts.Guard.Epoch
		}
	case aid != "", opts.AttemptOutcome != "", len(opts.ReceiptUpdates) > 0:
		jobID = jobIDOf(pr.LastMergeJob)
		aid = firstNonEmpty(aid, publicationAttemptID(pr.ID, pr.ExecutionEpoch, jobID))
	default:
		return nil
	}
	outcome := cmp.Or(opts.AttemptOutcome, map[PrState]PublicationAttemptOutcome{StateMerged: AttemptOutcomeMerged, StateCheckpointPending: AttemptOutcomeCheckpointPending, StateOpen: AttemptOutcomeRevertedToOpen, StateNeedsAttention: AttemptOutcomeNeedsAttention, StateMerging: AttemptOutcomeInProgress, StateReconciling: AttemptOutcomeInProgress}[targetState], AttemptOutcomeFailed)
	actor := opts.AttemptActor
	if actor.ID == "" && actor.Name == "" && opts.MergedBy != nil {
		actor = *opts.MergedBy
	}
	rec := buildAttemptRecordFromPR(pr, aid, jobID, cmp.Or(opts.AttemptMode, AttemptModeInitial), outcome, opts.IssueGrant, actor, now)
	rec.ExecutionEpoch = epoch
	if err := tx.UpsertPublicationAttempt(rec); err != nil {
		return err
	}
	receipts := opts.ReceiptUpdates
	if len(receipts) == 0 && opts.Reconcile != nil && len(opts.Reconcile.StepStatuses) > 0 {
		roMap := map[ReconcileOutcome]MutationReceiptReconcileOutcome{ReconcileConfirmedApplied: ReceiptOutcomeConfirmedApplied, ReconcileConfirmedNotApplied: ReceiptOutcomeConfirmedNotApplied, ReconcileConflict: ReceiptOutcomeConflict, ReconcileUnknown: ReceiptOutcomeUnknown}
		for _, st := range opts.Reconcile.StepStatuses {
			var op, method, idKey, idPath string
			if st.Identity != nil {
				op, method, idKey, idPath = strings.TrimSpace(st.Identity.Operation), strings.TrimSpace(st.Identity.Method), st.Identity.ObjectKey, st.Identity.Path
			}
			objType, objName, hasC := strings.Cut(firstNonEmpty(st.ObjectKey, idKey), ":")
			if !hasC {
				objName, objType = objType, ""
			}
			eff, ds, compAt := st.EffectiveOutcome(), DispatchStateUncertain, ""
			if eff == ReconcileConfirmedApplied {
				ds, compAt = DispatchStateCompleted, now
			} else if eff == ReconcileConfirmedNotApplied {
				ds = DispatchStatePending
			}
			var ctsPtr *CTSEvidence
			if st.CTS != nil {
				cp := st.CTS.Normalized()
				ctsPtr = &cp
			}
			receipts = append(receipts, MutationReceiptRecord{AttemptID: aid, PrID: pr.ID, CommitOID: pr.HeadCommitOID, StepIndex: st.StepIndex, Operation: op, ObjectKey: firstNonEmpty(st.ObjectKey, idKey), ObjectType: strings.TrimSpace(objType), ObjectName: strings.TrimSpace(objName), Method: method, Path: normalizePRPath(firstNonEmpty(st.Path, idPath)), Verifiable: !IsUnverifiableMutation(op), DispatchState: ds, ReconcileOutcome: cmp.Or(roMap[eff], ReceiptOutcomeUnverified), ActualETag: strings.TrimSpace(st.ActualETag), CTS: ctsPtr, ReadbackVerified: eff == ReconcileConfirmedApplied, ErrorMessage: strings.TrimSpace(st.Reason), CompletedAt: compAt, UpdatedAt: now})
		}
	}
	for _, item := range receipts {
		item.AttemptID, item.PrID, item.CommitOID, item.UpdatedAt = firstNonEmpty(item.AttemptID, aid), firstNonEmpty(item.PrID, pr.ID), firstNonEmpty(item.CommitOID, pr.HeadCommitOID), firstNonEmpty(item.UpdatedAt, now)
		if err := tx.UpsertMutationReceipt(item); err != nil {
			return err
		}
	}
	return nil
}

func (tx *PublicationTx) failOrphans(sqlTx *sql.Tx, cands []jobs.BackgroundJob, live map[string]struct{}, reason, now string) ([]jobs.BackgroundJob, map[string]jobs.BackgroundJob, error) {
	marked, byID := []jobs.BackgroundJob{}, map[string]jobs.BackgroundJob{}
	for _, j := range cands {
		id := strings.TrimSpace(j.ID)
		if _, isLive := live[id]; id == "" || jobs.IsTerminalState(j.State) || isLive || byID[id].ID != "" {
			continue
		}
		j.State, j.Phase, j.ErrorCode, j.ErrorMessage, j.UpdatedAt, j.FinishedAt = jobs.StateFailed, firstNonEmpty(j.Phase, "failed"), "JOB_ORPHANED", reason, now, now
		if err := tx.writeJob(sqlTx, j); err != nil {
			return nil, nil, err
		}
		marked, byID[id] = append(marked, j), j
	}
	return marked, byID, nil
}
func (tx *PublicationTx) MarkOrphanedJobs(live map[string]struct{}, reason, now string) ([]jobs.BackgroundJob, error) {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return nil, err
	}
	active, err := tx.ListActiveJobs()
	if err != nil {
		return nil, err
	}
	marked, byID, err := tx.failOrphans(sqlTx, active, live, firstNonEmpty(reason, "sidecar restarted while job was in progress"), now)
	if err != nil {
		return nil, err
	}
	repairs := map[string]struct{}{}
	for _, o := range marked {
		if o.PrID != "" && (o.Kind == jobs.KindPrMerge || o.Kind == jobs.KindPrReconcile) {
			repairs[o.PrID] = struct{}{}
		}
	}
	stale, err := queryList(tx, `SELECT pr_id, active_job_id FROM pull_requests WHERE state IN ('open','needs_attention','checkpoint_pending') AND active_job_id <> ''`, func(sc sqlRowScanner) ([2]string, error) { var p [2]string; return p, sc.Scan(&p[0], &p[1]) })
	if err != nil {
		return nil, err
	}
	for _, p := range stale {
		if _, isLive := live[strings.TrimSpace(p[1])]; !isLive {
			repairs[strings.TrimSpace(p[0])] = struct{}{}
		}
	}
	for _, prID := range sortedStringKeys(repairs) {
		pr, ok, err := tx.GetPR(prID)
		if err != nil || !ok || pr == nil || pr.State == StateMerging || pr.State == StateReconciling {
			if err != nil {
				return nil, err
			}
			continue
		}
		changed := false
		if sid := strings.TrimSpace(pr.ActiveJobID); sid != "" {
			if _, isLive := live[sid]; !isLive {
				if job, ex, err := tx.GetJob(sid); err != nil {
					return nil, err
				} else if !ex || job == nil || jobs.IsTerminalState(job.State) {
					pr.ActiveJobID, changed = "", true
					if ex && job != nil && pr.LastMergeJob != nil && pr.LastMergeJob.JobID == sid && !jobs.IsTerminalState(pr.LastMergeJob.State) {
						syncMergeJobSummaryFromTerminalJob(pr, *job, nil, now)
					}
				}
			}
		}
		if pr.LastMergeJob != nil && !jobs.IsTerminalState(pr.LastMergeJob.State) {
			if o, ok := byID[strings.TrimSpace(pr.LastMergeJob.JobID)]; ok {
				syncMergeJobSummaryFromTerminalJob(pr, o, nil, now)
				changed = true
			}
		}
		if changed {
			pr.UpdatedAt = now
			if err := tx.writePR(sqlTx, pr); err != nil {
				return nil, err
			}
		}
	}
	return marked, nil
}
func (tx *PublicationTx) MarkPROrphanedJobs(prID, prActiveJobID string, live map[string]struct{}, reason, now string) ([]jobs.BackgroundJob, []string, error) {
	sqlTx, err := tx.requireSQL()
	if err != nil {
		return nil, nil, err
	}
	var cands []jobs.BackgroundJob
	if p := strings.TrimSpace(prID); p != "" {
		if cands, err = queryList(tx, `SELECT `+jobsSelectCols+` FROM jobs WHERE pr_id = ? AND kind IN (?,?) AND state IN ('queued','running') ORDER BY job_id ASC`, scanSQLJobRow, p, jobs.KindPrMerge, jobs.KindPrReconcile); err != nil {
			return nil, nil, err
		}
	}
	if aid := strings.TrimSpace(prActiveJobID); aid != "" {
		if j, ok, err := tx.GetJob(aid); err != nil {
			return nil, nil, err
		} else if ok && j != nil {
			cands = append(cands, *j)
		}
	}
	slices.SortFunc(cands, func(a, b jobs.BackgroundJob) int { return cmp.Compare(a.ID, b.ID) })
	marked, _, err := tx.failOrphans(sqlTx, cands, live, firstNonEmpty(reason, "sidecar_restarted_during_merge"), now)
	if err != nil {
		return nil, nil, err
	}
	rem, err := tx.GetActiveJobIDs()
	if err != nil {
		return nil, nil, err
	}
	return marked, dedupeSortedStrings(append(rem, slices.Collect(maps.Keys(live))...)), nil
}
