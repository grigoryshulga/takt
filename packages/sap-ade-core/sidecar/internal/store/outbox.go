package store

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	DefaultOutboxMaxAttempts    = 5
	DefaultOutboxLeaseBatchSize = 32
	MaxOutboxLeaseBatchSize     = 500
	DefaultOutboxListLimit      = 100
	MaxOutboxListLimit          = 500
	MaxOutboxErrorLength        = 500
	MaxOutboxPayloadBytes       = 256 * 1024
	outboxTimestampLayout       = "2006-01-02T15:04:05.000000000Z"
	outboxCols                  = `outbox_id, idempotency_key, kind, pr_id, payload_json, state, attempts, max_attempts, next_attempt_at, lease_owner, lease_until, last_error, created_at, updated_at, delivered_at`
	outboxSchemaDDL             = `CREATE TABLE IF NOT EXISTS publication_outbox (outbox_id TEXT PRIMARY KEY NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('audit_event','push_outcome_report','ui_event','trigger_post_atc','trigger_child_recheck')), pr_id TEXT NOT NULL DEFAULT '', payload_json TEXT NOT NULL DEFAULT '{}', state TEXT NOT NULL CHECK (state IN ('pending','in_flight','delivered','dead_letter')), attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1), next_attempt_at TEXT NOT NULL, lease_owner TEXT NOT NULL DEFAULT '', lease_until TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, delivered_at TEXT NOT NULL DEFAULT '') STRICT; CREATE INDEX IF NOT EXISTS idx_publication_outbox_active ON publication_outbox (state, next_attempt_at ASC, lease_until ASC, created_at ASC, outbox_id ASC) WHERE state IN ('pending','in_flight'); CREATE INDEX IF NOT EXISTS idx_publication_outbox_pr ON publication_outbox (pr_id, created_at DESC) WHERE pr_id <> '';`
)

var (
	ErrOutboxNilTx           = errors.New("outbox sql transaction is nil")
	ErrOutboxNotFound        = errors.New("outbox record not found")
	ErrOutboxLeaseLost       = errors.New("outbox lease lost")
	ErrOutboxHandlerMissing  = errors.New("outbox worker requires a handler or dispatcher")
	outboxURLUserinfoPattern = regexp.MustCompile(`(?i)([a-z][a-z0-9+.-]*://)([^/\s@]+)@`)
	outboxHeaderSecretRegex  = regexp.MustCompile(`(?i)((?:x-api-key|x-csrf-token|set-cookie|proxy-authorization)\s*[:=]\s*)(?:(?:bearer|basic|token|digest)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)`)
)

type (
	OutboxKind  string
	OutboxState string
)

const (
	OutboxKindAuditEvent          OutboxKind  = "audit_event"
	OutboxKindPushOutcomeReport   OutboxKind  = "push_outcome_report"
	OutboxKindUIEvent             OutboxKind  = "ui_event"
	OutboxKindTriggerPostATC      OutboxKind  = "trigger_post_atc"
	OutboxKindTriggerChildRecheck OutboxKind  = "trigger_child_recheck"
	OutboxStatePending            OutboxState = "pending"
	OutboxStateInFlight           OutboxState = "in_flight"
	OutboxStateDelivered          OutboxState = "delivered"
	OutboxStateDeadLetter         OutboxState = "dead_letter"
)

func IsValidOutboxKind(k OutboxKind) bool {
	return k == OutboxKindAuditEvent || k == OutboxKindPushOutcomeReport || k == OutboxKindUIEvent || k == OutboxKindTriggerPostATC || k == OutboxKindTriggerChildRecheck
}

type OutboxRecord struct {
	OutboxID       string          `json:"outboxId"`
	IdempotencyKey string          `json:"idempotencyKey"`
	Kind           OutboxKind      `json:"kind"`
	PRID           string          `json:"prId,omitempty"`
	PayloadJSON    json.RawMessage `json:"payloadJson"`
	State          OutboxState     `json:"state"`
	Attempts       int             `json:"attempts"`
	MaxAttempts    int             `json:"maxAttempts"`
	NextAttemptAt  time.Time       `json:"nextAttemptAt"`
	LeaseOwner     string          `json:"leaseOwner,omitempty"`
	LeaseUntil     time.Time       `json:"leaseUntil,omitempty"`
	LastError      string          `json:"lastError,omitempty"`
	CreatedAt      time.Time       `json:"createdAt"`
	UpdatedAt      time.Time       `json:"updatedAt"`
	DeliveredAt    time.Time       `json:"deliveredAt,omitempty"`
}
type OutboxStats struct {
	Pending    int64 `json:"pending"`
	InFlight   int64 `json:"inFlight"`
	Delivered  int64 `json:"delivered"`
	DeadLetter int64 `json:"deadLetter"`
	Total      int64 `json:"total"`
}
type OutboxStoreOptions struct {
	Now          func() time.Time
	SanitizeOpts SanitizeOptions
}
type OutboxStore struct {
	sq           *SQLiteStore
	now          func() time.Time
	sanitizeOpts SanitizeOptions
}

func (s *SQLiteStore) EnsureOutboxSchema(ctx context.Context) error {
	return s.ensureSchema(ctx, &s.outboxSchemaMu, &s.outboxSchemaReady, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, outboxSchemaDDL); return err })
}
func NewOutboxStore(sq *SQLiteStore, opts ...OutboxStoreOptions) (*OutboxStore, error) {
	if sq == nil {
		return nil, ErrNilStore
	}
	if err := sq.EnsureOutboxSchema(context.Background()); err != nil {
		return nil, err
	}
	o := &OutboxStore{sq: sq, now: time.Now}
	if len(opts) > 0 {
		if opts[0].Now != nil {
			o.now = opts[0].Now
		}
		o.sanitizeOpts = opts[0].SanitizeOpts
	}
	return o, nil
}
func (s *SQLiteStore) OutboxStore(opts ...OutboxStoreOptions) (*OutboxStore, error) {
	return NewOutboxStore(s, opts...)
}
func (o *OutboxStore) EnsureOutboxSchema(ctx context.Context) error {
	if o == nil || o.sq == nil {
		return ErrNilStore
	}
	return o.sq.EnsureOutboxSchema(ctx)
}
func (o *OutboxStore) prep(ctx context.Context) (context.Context, error) {
	if o == nil || o.sq == nil {
		return nil, ErrNilStore
	}
	if o.sq.isClosed() {
		return nil, o.sq.closedErr()
	}
	ctx = normalizeCtx(ctx)
	return ctx, ctx.Err()
}
func (o *OutboxStore) tx(ctx context.Context, readOnly bool, fn func(context.Context, *sql.Tx) error) error {
	if o == nil || o.sq == nil {
		return ErrNilStore
	}
	ctx = normalizeCtx(ctx)
	return o.sq.withinTx(ctx, readOnly, func(tx *sql.Tx) error { return fn(ctx, tx) })
}
func (o *OutboxStore) resolveNow(t time.Time) time.Time {
	if t.IsZero() {
		t = o.now()
	}
	return t.UTC()
}
func (o *OutboxStore) EnqueueTx(ctx context.Context, tx *sql.Tx, rec OutboxRecord) (bool, error) {
	ctx, err := o.prep(ctx)
	if err != nil {
		return false, err
	}
	if tx == nil {
		return false, ErrOutboxNilTx
	}
	norm, err := o.normalizeEnqueue(rec)
	if err != nil {
		return false, err
	}
	created := norm.CreatedAt.Format(outboxTimestampLayout)
	res, err := tx.ExecContext(ctx, `INSERT INTO publication_outbox (`+outboxCols+`) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, '', '', '', ?, ?, '') ON CONFLICT(idempotency_key) DO NOTHING`,
		norm.OutboxID, norm.IdempotencyKey, string(norm.Kind), norm.PRID, string(norm.PayloadJSON), norm.MaxAttempts, norm.NextAttemptAt.Format(outboxTimestampLayout), created, created)
	if err != nil {
		return false, fmt.Errorf("enqueue outbox record: %w", err)
	}
	return execAffected(res, nil)
}
func (o *OutboxStore) Enqueue(ctx context.Context, rec OutboxRecord) (ok bool, err error) {
	err = o.tx(ctx, false, func(c context.Context, tx *sql.Tx) error { ok, err = o.EnqueueTx(c, tx, rec); return err })
	return
}
func (o *OutboxStore) LeaseBatch(ctx context.Context, now time.Time, owner string, leaseTTL time.Duration, limit int) (leased []OutboxRecord, err error) {
	if owner, err = validateOutboxToken("owner", owner, 256, false); err != nil {
		return nil, err
	}
	if leaseTTL <= 0 {
		return nil, errors.New("outbox leaseTTL must be > 0")
	}
	nowUTC := o.resolveNow(now)
	nowStr, untilStr := nowUTC.Format(outboxTimestampLayout), nowUTC.Add(leaseTTL).Format(outboxTimestampLayout)
	err = o.tx(ctx, false, func(c context.Context, tx *sql.Tx) error {
		rows, qErr := tx.QueryContext(c, `UPDATE publication_outbox SET state = 'in_flight', lease_owner = ?, lease_until = ?, updated_at = ? WHERE outbox_id IN (SELECT outbox_id FROM publication_outbox WHERE (state = 'pending' AND next_attempt_at <= ?) OR (state = 'in_flight' AND lease_until <> '' AND lease_until <= ?) ORDER BY next_attempt_at ASC, created_at ASC, outbox_id ASC LIMIT ?) RETURNING `+outboxCols,
			owner, untilStr, nowStr, nowStr, nowStr, clampPositive(limit, DefaultOutboxLeaseBatchSize, MaxOutboxLeaseBatchSize))
		if leased, qErr = scanRows(rows, qErr, scanOutboxRecord); qErr == nil {
			slices.SortFunc(leased, func(a, b OutboxRecord) int {
				return cmp.Or(a.NextAttemptAt.Compare(b.NextAttemptAt), a.CreatedAt.Compare(b.CreatedAt), cmp.Compare(a.OutboxID, b.OutboxID))
			})
		}
		return qErr
	})
	return leased, err
}
func (o *OutboxStore) updateLeased(ctx context.Context, outboxID, owner, sqlQuery string, args ...any) error {
	id, e1 := validateOutboxToken("outboxID", outboxID, 256, false)
	own, e2 := validateOutboxToken("owner", owner, 256, false)
	if err := cmp.Or(e1, e2); err != nil {
		return err
	}
	return o.tx(ctx, false, func(c context.Context, tx *sql.Tx) error {
		if ok, err := execAffected(tx.ExecContext(c, sqlQuery, append(args, id, own)...)); err != nil || ok {
			return err
		}
		var st, cur string
		if qErr := tx.QueryRowContext(c, `SELECT state, lease_owner FROM publication_outbox WHERE outbox_id = ?`, id).Scan(&st, &cur); errors.Is(qErr, sql.ErrNoRows) {
			return fmt.Errorf("%w: %s", ErrOutboxNotFound, id)
		} else if qErr != nil {
			return qErr
		}
		return fmt.Errorf("%w: outbox %s is %s owned by %q (caller %q)", ErrOutboxLeaseLost, id, st, cur, own)
	})
}
func (o *OutboxStore) MarkDelivered(ctx context.Context, outboxID, owner string, now time.Time) error {
	nowStr := o.resolveNow(now).Format(outboxTimestampLayout)
	return o.updateLeased(ctx, outboxID, owner, `UPDATE publication_outbox SET state = 'delivered', lease_owner = '', lease_until = '', last_error = '', delivered_at = ?, updated_at = ? WHERE outbox_id = ? AND state = 'in_flight' AND lease_owner = ?`, nowStr, nowStr)
}
func (o *OutboxStore) MarkAttemptFailed(ctx context.Context, outboxID, owner, errMsg string, now time.Time, nextDelay time.Duration) error {
	nowUTC := o.resolveNow(now)
	return o.updateLeased(ctx, outboxID, owner, `UPDATE publication_outbox SET state = CASE WHEN attempts + 1 >= max_attempts THEN 'dead_letter' ELSE 'pending' END, attempts = attempts + 1, next_attempt_at = CASE WHEN attempts + 1 >= max_attempts THEN next_attempt_at ELSE ? END, lease_owner = '', lease_until = '', last_error = ?, updated_at = ? WHERE outbox_id = ? AND state = 'in_flight' AND lease_owner = ?`,
		nowUTC.Add(max(nextDelay, 0)).Format(outboxTimestampLayout), SanitizeOutboxError(errMsg, o.sanitizeOpts), nowUTC.Format(outboxTimestampLayout))
}
func (o *OutboxStore) Get(ctx context.Context, id string) (*OutboxRecord, bool, error) {
	return o.getBy(ctx, "outbox_id", "outboxID", id, 256)
}
func (o *OutboxStore) GetByIdempotencyKey(ctx context.Context, key string) (*OutboxRecord, bool, error) {
	return o.getBy(ctx, "idempotency_key", "idempotencyKey", key, 512)
}
func (o *OutboxStore) getBy(ctx context.Context, col, field, val string, maxLen int) (*OutboxRecord, bool, error) {
	norm, err := validateOutboxToken(field, val, maxLen, false)
	if err != nil {
		return nil, false, err
	}
	var rec OutboxRecord
	var found bool
	err = o.tx(ctx, true, func(c context.Context, tx *sql.Tx) error {
		var sErr error
		if rec, sErr = scanOutboxRecord(tx.QueryRowContext(c, `SELECT `+outboxCols+` FROM publication_outbox WHERE `+col+` = ?`, norm)); errors.Is(sErr, sql.ErrNoRows) {
			return nil
		}
		found = sErr == nil
		return sErr
	})
	if err != nil || !found {
		return nil, false, err
	}
	return &rec, true, nil
}
func (o *OutboxStore) Stats(ctx context.Context) (st OutboxStats, err error) {
	err = o.tx(ctx, true, func(c context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(c, `SELECT COUNT(CASE WHEN state='pending' THEN 1 END), COUNT(CASE WHEN state='in_flight' THEN 1 END), COUNT(CASE WHEN state='delivered' THEN 1 END), COUNT(CASE WHEN state='dead_letter' THEN 1 END), COUNT(*) FROM publication_outbox`).
			Scan(&st.Pending, &st.InFlight, &st.Delivered, &st.DeadLetter, &st.Total)
	})
	return
}
func (o *OutboxStore) ListPending(ctx context.Context, limit int) ([]OutboxRecord, error) {
	return o.listByState(ctx, OutboxStatePending, `ORDER BY next_attempt_at ASC, created_at ASC, outbox_id ASC`, limit)
}
func (o *OutboxStore) ListDeadLetter(ctx context.Context, limit int) ([]OutboxRecord, error) {
	return o.listByState(ctx, OutboxStateDeadLetter, `ORDER BY updated_at DESC, outbox_id ASC`, limit)
}
func (o *OutboxStore) listByState(ctx context.Context, state OutboxState, orderClause string, limit int) (out []OutboxRecord, err error) {
	err = o.tx(ctx, true, func(c context.Context, tx *sql.Tx) error {
		rows, qErr := tx.QueryContext(c, `SELECT `+outboxCols+` FROM publication_outbox WHERE state = ? `+orderClause+` LIMIT ?`, string(state), clampPositive(limit, DefaultOutboxListLimit, MaxOutboxListLimit))
		out, qErr = scanRows(rows, qErr, scanOutboxRecord)
		return qErr
	})
	return out, err
}
func SanitizeOutboxError(errMsg string, opts SanitizeOptions) string {
	if t := strings.TrimSpace(errMsg); t != "" {
		t = outboxHeaderSecretRegex.ReplaceAllString(RedactAuditText(outboxURLUserinfoPattern.ReplaceAllString(t, "${1}[redacted]@"), opts.Credentials, opts.ExtraSecrets), "${1}[redacted]")
		return clampAuditText(strings.TrimSpace(sanitizeStreamLine(t)), MaxOutboxErrorLength)
	}
	return ""
}
func (o *OutboxStore) normalizeEnqueue(rec OutboxRecord) (OutboxRecord, error) {
	idemKey, e1 := validateOutboxToken("idempotencyKey", rec.IdempotencyKey, 512, false)
	outboxID, e2 := validateOutboxToken("outboxID", rec.OutboxID, 256, true)
	prID, e3 := validateOutboxToken("prID", rec.PRID, 256, true)
	if err := cmp.Or(e1, e2, e3); err != nil {
		return OutboxRecord{}, err
	}
	kind := OutboxKind(strings.TrimSpace(string(rec.Kind)))
	if !IsValidOutboxKind(kind) || (rec.State != "" && rec.State != OutboxStatePending) || rec.Attempts < 0 || rec.MaxAttempts < 0 {
		return OutboxRecord{}, errors.New("invalid outbox record kind, state, or attempt bounds")
	}
	payload := json.RawMessage(`{}`)
	if trimmed := bytes.TrimSpace(rec.PayloadJSON); len(trimmed) > 0 {
		var buf bytes.Buffer
		if !json.Valid(trimmed) || json.Compact(&buf, trimmed) != nil || buf.Len() > MaxOutboxPayloadBytes {
			return OutboxRecord{}, errors.New("invalid or oversized outbox payloadJson")
		}
		payload = bytes.Clone(buf.Bytes())
	}
	createdAt := o.resolveNow(rec.CreatedAt)
	nextAt := createdAt
	if !rec.NextAttemptAt.IsZero() {
		nextAt = rec.NextAttemptAt.UTC()
	}
	return OutboxRecord{cmp.Or(outboxID, uuid.NewString()), idemKey, kind, prID, payload, OutboxStatePending, 0, cmp.Or(rec.MaxAttempts, DefaultOutboxMaxAttempts), nextAt, "", time.Time{}, "", createdAt, createdAt, time.Time{}}, nil
}
func validateOutboxToken(field, raw string, maxLen int, allowEmpty bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		if allowEmpty {
			return "", nil
		}
		return "", fmt.Errorf("outbox %s must not be empty", field)
	}
	if utf8.RuneCountInString(trimmed) > maxLen || strings.ContainsFunc(trimmed, func(r rune) bool { return unicode.Is(unicode.Cc, r) }) {
		return "", fmt.Errorf("outbox %s invalid length or control chars", field)
	}
	return trimmed, nil
}
func clampPositive(val, def, ceiling int) int {
	if val <= 0 {
		return def
	}
	return min(val, ceiling)
}
func scanOutboxRecord[S interface{ Scan(...any) error }](s S) (OutboxRecord, error) {
	var rec OutboxRecord
	var kind, payload, state string
	var ts [5]string
	if err := s.Scan(&rec.OutboxID, &rec.IdempotencyKey, &kind, &rec.PRID, &payload, &state, &rec.Attempts, &rec.MaxAttempts, &ts[0], &rec.LeaseOwner, &ts[1], &rec.LastError, &ts[2], &ts[3], &ts[4]); err != nil {
		return OutboxRecord{}, err
	}
	rec.Kind, rec.PayloadJSON, rec.State = OutboxKind(kind), json.RawMessage(payload), OutboxState(state)
	dst := [5]*time.Time{&rec.NextAttemptAt, &rec.LeaseUntil, &rec.CreatedAt, &rec.UpdatedAt, &rec.DeliveredAt}
	opt := [5]bool{false, true, false, false, true}
	for i, raw := range ts {
		if raw == "" {
			if !opt[i] {
				return OutboxRecord{}, errors.New("outbox timestamp is empty")
			}
			continue
		}
		p, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return OutboxRecord{}, err
		}
		*dst[i] = p.UTC()
	}
	return rec, nil
}
