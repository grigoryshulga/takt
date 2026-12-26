package sappr

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/fsm"
	"sap-ade-sidecar/internal/sappr/plan"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

const (
	prKeyPrefix               = "sap-pr-v1-"
	wsIndexKeyPrefix          = "sap-pr-ws-v1-"
	profileSeqKeyPrefix       = "sap-pr-seq-v1-"
	profileIndexKeyPrefix     = "sap-pr-profile-v1-"
	grantKeyPrefix            = "sap-pr-grant-v1-"
	legacyPostAtcKeyPrefix    = "sap-post-atc-v1-"
	prVersionKeyPrefix        = "sap-pr-version-v1-"
	ActivePublicationIndexKey = "sap-pr-active-index-v1"
	ReadModeSQLOnly           = PublicationReadMode("sql_only")
	prBlobsSchemaDDL          = `CREATE TABLE IF NOT EXISTS pr_blobs (sha TEXT PRIMARY KEY NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL) STRICT;`
	legacyKVWhereSQL          = `(key >= 'sap-pr-v1-' AND key < 'sap-pr-v1.') OR (key >= 'sap-pr-version-v1-' AND key < 'sap-pr-version-v1.') OR (key >= 'sap-pr-grant-v1-' AND key < 'sap-pr-grant-v1.') OR (key >= 'sap-pr-seq-v1-' AND key < 'sap-pr-seq-v1.') OR (key >= 'sap-jobs-v1-' AND key < 'sap-jobs-v1.') OR (key >= 'sap-pr-ws-v1-' AND key < 'sap-pr-ws-v1.') OR (key >= 'sap-pr-profile-v1-' AND key < 'sap-pr-profile-v1.') OR key IN ('sap-pr-active-index-v1','sap-jobs-active-v1')`
)

func PRStorageKey(id string) string      { return prKeyPrefix + strings.TrimSpace(id) }
func GrantStorageKey(id string) string   { return grantKeyPrefix + strings.TrimSpace(id) }
func WorkspaceIndexKey(id string) string { return wsIndexKeyPrefix + strings.TrimSpace(id) }
func ProfileIndexKey(p string) string    { return profileIndexKeyPrefix + strings.TrimSpace(p) }
func LegacyPostAtcStorageKey(ws, e string) string {
	return legacyPostAtcKeyPrefix + canonical.Hash(strings.TrimSpace(ws)+"\x00"+strings.TrimSpace(e))
}
func IsLegacyPublicationKVKey(k string) bool {
	return k == ActivePublicationIndexKey || k == jobs.ActiveJobsIndexKey || slices.ContainsFunc([]string{prKeyPrefix, prVersionKeyPrefix, grantKeyPrefix, profileSeqKeyPrefix, wsIndexKeyPrefix, profileIndexKeyPrefix, jobs.JobKeyPrefix()}, func(p string) bool { return strings.HasPrefix(k, p) })
}
func CanonicalObjectType(raw string) string { return plan.CanonicalObjectType(raw) }
func CanonicalObjectKey(t, n string) string { return plan.CanonicalObjectKey(t, n) }

type (
	PublicationReadMode string
	UpgradeReport       struct {
		Ran, SkippedFastPath, MigrationRecorded                                     bool
		MigratedPRs, MigratedGrants, MigratedSequences, MigratedJobs, RetiredKVKeys int
	}
	PublicationStoreOption func(*publicationStoreConfig)
	publicationStoreConfig struct{ blobDir string }
	BlobStore              interface {
		Put(context.Context, []byte) (string, error)
		Get(context.Context, string) ([]byte, error)
		Has(context.Context, string) (bool, error)
		GC(context.Context, map[string]struct{}, time.Duration) (int, error)
	}
	memBlob struct {
		data      []byte
		createdAt time.Time
	}
	MemoryBlobStore struct {
		mu    sync.RWMutex
		blobs map[string]memBlob
		clock func() time.Time
	}
	ActivePREntry struct {
		PrID          string  `json:"prId"`
		Number        int     `json:"number,omitempty"`
		ProfileID     string  `json:"profileId,omitempty"`
		WorkspaceID   string  `json:"workspaceId,omitempty"`
		OwnerThreadID string  `json:"ownerThreadId,omitempty"`
		State         PrState `json:"state"`
		ActiveJobID   string  `json:"activeJobId,omitempty"`
	}
	ActivePublicationJobEntry struct {
		JobID       string `json:"jobId"`
		Kind        string `json:"kind,omitempty"`
		State       string `json:"state,omitempty"`
		PrID        string `json:"prId,omitempty"`
		WorkspaceID string `json:"workspaceId,omitempty"`
		ProfileID   string `json:"profileId,omitempty"`
	}
	ActivePublicationIndex struct {
		Version    int                                  `json:"version"`
		ActivePRs  map[string]ActivePREntry             `json:"activePrs"`
		ActiveJobs map[string]ActivePublicationJobEntry `json:"activeJobs"`
	}
	ActivePRFilter struct {
		ProfileID, WorkspaceID, OwnerThreadID string
		States                                []PrState
	}
	PRVersion struct {
		HeadOID    string `json:"headOid,omitempty"`
		Generation uint64 `json:"generation"`
	}
	PublicationPostAtcRecord struct {
		WorkspaceID  string                    `json:"workspaceId"`
		EntryID      string                    `json:"entryId"`
		ProfileID    string                    `json:"profileId,omitempty"`
		Title        string                    `json:"title,omitempty"`
		Transport    string                    `json:"transport,omitempty"`
		Transports   []string                  `json:"transports,omitempty"`
		Objects      []views.SapPostAtcTarget  `json:"objects,omitempty"`
		SupersededBy string                    `json:"supersededBy,omitempty"`
		Result       *views.SapPrPostAtcResult `json:"result,omitempty"`
	}
	ActiveObjectClaim struct {
		WorkspaceID, PrID, DisplayRef, ObjectType, ObjectName, ObjectKey, CreatedAt string
		PrNumber                                                                    int
		Methods, Paths                                                              []string
		State                                                                       PrState
	}
	IntraWorktreeOverlap struct {
		ObjectType, ObjectName, ObjectKey string
		Methods, Paths                    []string
		PrA, PrB                          *SapPullRequest
	}
	PublicationStore struct {
		kv, txKV                                         store.KVStore
		sq                                               *store.SQLiteStore
		outbox                                           *store.OutboxStore
		blobDir                                          string
		sqliteBacked                                     bool
		cutoverReady, replaceStepsMigrated, blobsReady   atomic.Bool
		cutoverRunMu, cutoverStateMu, schemaMu, outboxMu sync.Mutex
		lastCutoverErr                                   error
		onOutboxEnqueued                                 func()
		clock                                            func() time.Time
	}
	PublicationTx struct {
		ctx            context.Context
		tx             store.KVTx
		store          *PublicationStore
		enqueuedOutbox int
	}
)

var (
	_ jobs.JobStore = (*PublicationStore)(nil)
	_ BlobStore     = (*PublicationStore)(nil)
)

func WithBlobDir(dir string) PublicationStoreOption {
	return func(c *publicationStoreConfig) { c.blobDir = strings.TrimSpace(dir) }
}
func (v PRVersion) IsZero() bool { return strings.TrimSpace(v.HeadOID) == "" && v.Generation == 0 }
func (v PRVersion) Matches(cur PRVersion) bool {
	return strings.TrimSpace(v.HeadOID) == strings.TrimSpace(cur.HeadOID) && v.Generation == cur.Generation
}
func sha256Hex(data []byte) string { s := sha256.Sum256(data); return hex.EncodeToString(s[:]) }

func dedupeSorted(in []string, upper bool) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		if t := strings.TrimSpace(s); t != "" {
			if upper {
				t = strings.ToUpper(t)
			}
			out = append(out, t)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}
func dedupeSortedStrings(in []string) []string { return dedupeSorted(in, false) }
func normalizeMethods(in []string) []string {
	if out := dedupeSorted(in, true); len(out) > 0 {
		return out
	}
	return nil
}
func methodsOverlap(a, b []string) (bool, []string) {
	na, nb := normalizeMethods(a), normalizeMethods(b)
	if len(na) == 0 {
		return true, nb
	}
	if len(nb) == 0 {
		return true, na
	}
	var shared []string
	for _, m := range na {
		if slices.Contains(nb, m) {
			shared = append(shared, m)
		}
	}
	return len(shared) > 0, shared
}

func blobNotFoundErr(sha, msg string) error {
	return NewDomainError(ErrCodeBlobNotFound, msg, map[string]any{"sha": sha})
}
func verifyBlobBytes(data []byte, sha string) ([]byte, error) {
	if sha256Hex(data) != sha {
		return nil, blobNotFoundErr(sha, fmt.Sprintf("blob %s integrity mismatch", sha))
	}
	return data, nil
}
func ctxErr(ctx context.Context) error {
	if ctx != nil {
		return ctx.Err()
	}
	return nil
}

func NewMemoryBlobStore(clock ...func() time.Time) *MemoryBlobStore {
	clk := time.Now
	if len(clock) > 0 && clock[0] != nil {
		clk = clock[0]
	}
	return &MemoryBlobStore{blobs: map[string]memBlob{}, clock: clk}
}
func (m *MemoryBlobStore) Put(ctx context.Context, data []byte) (string, error) {
	if err := ctxErr(ctx); err != nil {
		return "", err
	}
	sha := sha256Hex(data)
	m.mu.Lock()
	if _, ok := m.blobs[sha]; !ok {
		m.blobs[sha] = memBlob{slices.Clone(data), m.clock()}
	}
	m.mu.Unlock()
	return sha, nil
}
func (m *MemoryBlobStore) Get(ctx context.Context, sha string) ([]byte, error) {
	if err := ctxErr(ctx); err != nil {
		return nil, err
	}
	m.mu.RLock()
	b, ok := m.blobs[sha]
	m.mu.RUnlock()
	if !canonical.IsValidHex64(sha) || !ok {
		return nil, blobNotFoundErr(sha, fmt.Sprintf("blob %s not found", sha))
	}
	return slices.Clone(b.data), nil
}
func (m *MemoryBlobStore) Has(ctx context.Context, sha string) (bool, error) {
	if err := ctxErr(ctx); err != nil {
		return false, err
	}
	m.mu.RLock()
	_, ok := m.blobs[sha]
	m.mu.RUnlock()
	return canonical.IsValidHex64(sha) && ok, nil
}
func (m *MemoryBlobStore) GC(ctx context.Context, refs map[string]struct{}, minAge time.Duration) (int, error) {
	if err := ctxErr(ctx); err != nil {
		return 0, err
	}
	now, del := m.clock(), 0
	m.mu.Lock()
	for sha, b := range m.blobs {
		if _, keep := refs[sha]; !keep && (minAge <= 0 || now.Sub(b.createdAt) >= minAge) {
			delete(m.blobs, sha)
			del++
		}
	}
	m.mu.Unlock()
	return del, nil
}

func NewPublicationStore(kv store.KVStore, opts ...PublicationStoreOption) *PublicationStore {
	if kv == nil {
		return nil
	}
	var cfg publicationStoreConfig
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	ps := &PublicationStore{kv: kv, blobDir: cfg.blobDir, clock: time.Now}
	if sq := store.SQLiteStoreFromKV(kv); sq != nil {
		ps.txKV, ps.sq, ps.sqliteBacked = kv, sq, true
		_, _ = ps.ensureSQLOnlyCutover(context.Background())
	} else if memSQ, err := store.OpenMemorySQLiteStore(); err != nil {
		ps.setCutoverErr(err)
		return ps
	} else if err = ps.ensureTables(context.Background(), memSQ); err != nil {
		_ = memSQ.Close()
		ps.setCutoverErr(err)
		return ps
	} else {
		ps.txKV, ps.sq = memSQ, memSQ
		ps.cutoverReady.Store(true)
		runtime.AddCleanup(ps, func(s *store.SQLiteStore) { _ = s.Close() }, memSQ)
	}
	if ob, err := store.NewOutboxStore(ps.sq); err == nil {
		ps.outbox = ob
	}
	return ps
}

func (s *PublicationStore) ensureTables(ctx context.Context, sq *store.SQLiteStore) error {
	if err := sq.EnsurePublicationSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureReplaceStepsColumn(ctx, sq); err != nil {
		return err
	}
	if !s.blobsReady.Load() {
		s.schemaMu.Lock()
		if !s.blobsReady.Load() {
			if err := sq.WithinTx(ctx, func(tx *sql.Tx) error { _, e := tx.ExecContext(ctx, prBlobsSchemaDDL); return e }); err != nil {
				s.schemaMu.Unlock()
				return err
			}
			s.blobsReady.Store(true)
		}
		s.schemaMu.Unlock()
	}
	return sq.EnsureOutboxSchema(ctx)
}

func (s *PublicationStore) diskBlobPath(sha string) string {
	if s == nil || s.blobDir == "" || !canonical.IsValidHex64(sha) {
		return ""
	}
	return filepath.Join(s.blobDir, "pr-blobs", sha[:2], sha)
}
func readDiskBlob(p, sha string) ([]byte, error) {
	data, err := os.ReadFile(p)
	if os.IsNotExist(err) {
		return nil, blobNotFoundErr(sha, fmt.Sprintf("blob %s not found", sha))
	}
	if err != nil {
		return nil, err
	}
	return verifyBlobBytes(data, sha)
}
func getBlobInTx(ctx context.Context, sqlTx *sql.Tx, sha string) ([]byte, error) {
	if !canonical.IsValidHex64(sha) {
		return nil, blobNotFoundErr(sha, fmt.Sprintf("invalid blob digest %q", sha))
	}
	var data []byte
	if err := sqlTx.QueryRowContext(ctx, `SELECT content FROM pr_blobs WHERE sha = ?`, sha).Scan(&data); errors.Is(err, sql.ErrNoRows) {
		return nil, blobNotFoundErr(sha, fmt.Sprintf("blob %s not found", sha))
	} else if err != nil {
		return nil, err
	}
	return verifyBlobBytes(data, sha)
}
func (s *PublicationStore) blobPrep(ctx context.Context) (context.Context, error) {
	if s == nil || s.sq == nil {
		return nil, store.ErrNilStore
	}
	if ctx = cmp.Or(ctx, context.Background()); ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return ctx, s.ensureTables(ctx, s.sq)
}
func (s *PublicationStore) Put(ctx context.Context, content []byte) (string, error) {
	ctx, err := s.blobPrep(ctx)
	if err != nil {
		return "", err
	}
	sha, data := sha256Hex(content), content
	if data == nil {
		data = []byte{}
	}
	if p := s.diskBlobPath(sha); p != "" {
		if _, stErr := os.Stat(p); os.IsNotExist(stErr) {
			if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
				return "", err
			}
			f, err := os.CreateTemp(filepath.Dir(p), sha+".*.tmp")
			if err != nil {
				return "", err
			}
			tmp := f.Name()
			_, wErr := f.Write(data)
			cErr := f.Close()
			if err := cmp.Or(wErr, cErr); err != nil {
				_ = os.Remove(tmp)
				return "", err
			}
			if err := os.Chmod(tmp, 0o600); err != nil {
				_ = os.Remove(tmp)
				return "", err
			}
			if err := os.Rename(tmp, p); err != nil {
				_ = os.Remove(tmp)
				return "", err
			}
		}
	}
	return sha, s.sq.WithinTx(ctx, func(tx *sql.Tx) error {
		_, e := tx.ExecContext(ctx, `INSERT OR IGNORE INTO pr_blobs (sha, content, created_at) VALUES (?, ?, ?)`, sha, data, s.clock().UTC().Format(time.RFC3339Nano))
		return e
	})
}
func (s *PublicationStore) Get(ctx context.Context, sha string) ([]byte, error) {
	ctx, err := s.blobPrep(ctx)
	if err != nil {
		return nil, err
	}
	if p := s.diskBlobPath(sha); p != "" {
		return readDiskBlob(p, sha)
	}
	var data []byte
	if err := s.sq.WithinReadTx(ctx, func(tx *sql.Tx) error { var e error; data, e = getBlobInTx(ctx, tx, sha); return e }); err != nil {
		return nil, err
	}
	return data, nil
}
func (tx *PublicationTx) GetBlob(sha string) ([]byte, error) {
	if tx == nil || tx.sqlTx() == nil {
		return nil, store.ErrNilStore
	}
	if tx.store != nil {
		if p := tx.store.diskBlobPath(sha); p != "" {
			return readDiskBlob(p, sha)
		}
	}
	return getBlobInTx(tx.txCtx(), tx.sqlTx(), sha)
}
func (s *PublicationStore) Has(ctx context.Context, sha string) (bool, error) {
	ctx, err := s.blobPrep(ctx)
	if err != nil || !canonical.IsValidHex64(sha) {
		return false, err
	}
	if p := s.diskBlobPath(sha); p != "" {
		_, err := os.Stat(p)
		return err == nil, nil
	}
	var exists int
	err = s.sq.WithinReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pr_blobs WHERE sha = ?)`, sha).Scan(&exists)
	})
	return exists == 1, err
}
func (s *PublicationStore) GC(ctx context.Context, refs map[string]struct{}, minAge time.Duration) (int, error) {
	ctx, err := s.blobPrep(ctx)
	if err != nil {
		return 0, err
	}
	now, del := s.clock().UTC(), 0
	if err := s.sq.WithinTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT sha, created_at FROM pr_blobs`)
		if err != nil {
			return err
		}
		var doomed []string
		for rows.Next() {
			var sha, createdAt string
			if err := rows.Scan(&sha, &createdAt); err != nil {
				_ = rows.Close()
				return err
			}
			if _, keep := refs[sha]; !keep {
				if ts, e := time.Parse(time.RFC3339Nano, createdAt); minAge <= 0 || e != nil || now.Sub(ts) >= minAge {
					doomed = append(doomed, sha)
				}
			}
		}
		if err = cmp.Or(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, sha := range doomed {
			if p := s.diskBlobPath(sha); p != "" {
				_ = os.Remove(p)
			}
			if res, e := tx.ExecContext(ctx, `DELETE FROM pr_blobs WHERE sha = ?`, sha); e == nil {
				if n, _ := res.RowsAffected(); n > 0 {
					del++
				}
			}
		}
		return nil
	}); err != nil {
		return 0, err
	}
	return del, nil
}

func (s *PublicationStore) Outbox() *store.OutboxStore {
	if s == nil {
		return nil
	}
	return s.outbox
}
func (s *PublicationStore) SetOnOutboxEnqueued(fn func()) {
	if s != nil {
		s.outboxMu.Lock()
		s.onOutboxEnqueued = fn
		s.outboxMu.Unlock()
	}
}
func (tx *PublicationTx) EnqueueOutboxEffects(effects []fsm.OutboxEffect) (int, error) {
	if tx == nil || tx.store == nil || tx.store.outbox == nil || tx.sqlTx() == nil || len(effects) == 0 {
		return 0, nil
	}
	inserted := 0
	for _, eff := range effects {
		kind := store.OutboxKind(eff.Kind)
		if !store.IsValidOutboxKind(kind) {
			return inserted, fmt.Errorf("outbox invariant violation (I-02): unsupported effect kind %q", eff.Kind)
		}
		payload, err := json.Marshal(eff)
		if err != nil {
			return inserted, err
		}
		if ok, err := tx.store.outbox.EnqueueTx(tx.txCtx(), tx.sqlTx(), store.OutboxRecord{IdempotencyKey: eff.IdempotencyKey, Kind: kind, PRID: eff.PRID, PayloadJSON: payload, CreatedAt: eff.CreatedAt, NextAttemptAt: eff.CreatedAt}); err != nil {
			return inserted, err
		} else if ok {
			inserted, tx.enqueuedOutbox = inserted+1, tx.enqueuedOutbox+1
		}
	}
	return inserted, nil
}

func (s *PublicationStore) ReadMode() PublicationReadMode { return ReadModeSQLOnly }
func (s *PublicationStore) LastCutoverError() error {
	if s == nil {
		return nil
	}
	s.cutoverStateMu.Lock()
	defer s.cutoverStateMu.Unlock()
	return s.lastCutoverErr
}
func (s *PublicationStore) setCutoverErr(err error) {
	if s != nil {
		s.cutoverStateMu.Lock()
		s.lastCutoverErr = err
		s.cutoverStateMu.Unlock()
	}
}
func (s *PublicationStore) ensureSQLOnlyCutover(ctx context.Context) (*UpgradeReport, error) {
	if s == nil || s.txKV == nil {
		return nil, store.ErrNilStore
	}
	ctx = cmp.Or(ctx, context.Background())
	if !s.sqliteBacked || s.sq == nil {
		return &UpgradeReport{SkippedFastPath: true, MigrationRecorded: true}, nil
	}
	s.cutoverRunMu.Lock()
	defer s.cutoverRunMu.Unlock()
	if err := s.ensureTables(ctx, s.sq); err != nil {
		s.setCutoverErr(err)
		return nil, err
	}
	check := func(sqlTx *sql.Tx) (bool, bool, error) {
		var v2, leg int
		err := txQueryRow(ctx, s.sq, sqlTx, `SELECT EXISTS(SELECT 1 FROM publication_schema_migrations WHERE version = ?), EXISTS(SELECT 1 FROM sap_ade_kv WHERE `+legacyKVWhereSQL+`)`, store.PublicationCutoverMigrationVersion).Scan(&v2, &leg)
		return v2 == 1, leg == 1, err
	}
	var v2, leg bool
	if err := s.sq.RunReadTx(ctx, func(kvTx store.KVTx) error { var e error; v2, leg, e = check(store.SQLTxFromKVTx(kvTx)); return e }); err != nil {
		s.setCutoverErr(err)
		return nil, err
	}
	if v2 && !leg {
		s.cutoverReady.Store(true)
		s.setCutoverErr(nil)
		return &UpgradeReport{SkippedFastPath: true, MigrationRecorded: true}, nil
	}
	var rep *UpgradeReport
	if err := s.runInTxRaw(ctx, func(tx *PublicationTx) error {
		sqlTx := tx.sqlTx()
		if iv2, ileg, err := check(sqlTx); err != nil {
			return err
		} else if iv2 && !ileg {
			rep = &UpgradeReport{SkippedFastPath: true, MigrationRecorded: true}
			return nil
		} else {
			rep = &UpgradeReport{Ran: true, MigrationRecorded: true}
			if ileg {
				if err := tx.migrateLegacyKVOnce(sqlTx, rep); err != nil {
					return err
				}
			}
			now := nowRFC3339("")
			for _, m := range []struct {
				v int
				n string
			}{{store.PublicationBackfillMigrationVersion, store.PublicationBackfillMigrationName}, {store.PublicationCutoverMigrationVersion, store.PublicationCutoverMigrationName}} {
				if _, err := tx.exec(`INSERT OR IGNORE INTO publication_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`, m.v, m.n, now); err != nil {
					return err
				}
			}
			return nil
		}
	}); err != nil {
		s.setCutoverErr(err)
		return nil, err
	}
	s.cutoverReady.Store(true)
	s.setCutoverErr(nil)
	return rep, nil
}

func (tx *PublicationTx) migrateLegacyKVOnce(sqlTx *sql.Tx, rep *UpgradeReport) error {
	ctx, jobPrefix := tx.txCtx(), jobs.JobKeyPrefix()
	keys, err := tx.queryStrings(`SELECT key FROM sap_ade_kv WHERE ` + legacyKVWhereSQL + ` ORDER BY key ASC`)
	if err != nil {
		return err
	}
	verByPR, rawByKind := map[string]uint64{}, map[string][]struct {
		k string
		v []byte
	}{}
	for _, k := range keys {
		raw, ok, err := tx.tx.Get(k)
		if err != nil {
			return err
		} else if !ok {
			continue
		}
		for _, pfx := range []string{prVersionKeyPrefix, prKeyPrefix, grantKeyPrefix, profileSeqKeyPrefix, jobPrefix} {
			if strings.HasPrefix(k, pfx) {
				if pfx == prVersionKeyPrefix {
					var v PRVersion
					if err := json.Unmarshal(raw, &v); err != nil {
						return err
					}
					verByPR[strings.TrimSpace(strings.TrimPrefix(k, pfx))] = v.Generation
				} else {
					rawByKind[pfx] = append(rawByKind[pfx], struct {
						k string
						v []byte
					}{k, raw})
				}
				break
			}
		}
	}
	migratedPRs, grantsByPR, seqNext := map[string]*SapPullRequest{}, map[string]*MergeApprovalGrant{}, map[string]int{}
	for _, e := range rawByKind[prKeyPrefix] {
		var pr SapPullRequest
		if err := json.Unmarshal(e.v, &pr); err != nil {
			return err
		}
		id, normEnv, envErr := strings.TrimSpace(pr.ID), "", error(nil)
		if normEnv, envErr = NormalizeBaseEnv(pr.BaseEnv); id == "" || pr.Number < 1 || !pr.State.IsValid() || envErr != nil {
			return fmt.Errorf("upgrade invalid pr %q", e.k)
		}
		pr.BaseEnv = normEnv
		kvGen, exGen := int64(verByPR[id]), int64(0)
		if qErr := sqlTx.QueryRowContext(ctx, `SELECT generation FROM pull_requests WHERE pr_id = ?`, id).Scan(&exGen); qErr == nil && exGen > kvGen {
			continue
		} else if qErr != nil && !errors.Is(qErr, sql.ErrNoRows) {
			return qErr
		}
		if err := tx.writePR(sqlTx, &pr); err != nil {
			return err
		}
		if kvGen > 0 {
			if _, err := sqlTx.ExecContext(ctx, `UPDATE pull_requests SET generation = ? WHERE pr_id = ? AND generation < ?`, kvGen, id, kvGen); err != nil {
				return err
			}
		}
		cp := pr
		migratedPRs[id], rep.MigratedPRs = &cp, rep.MigratedPRs+1
	}
	for _, e := range rawByKind[grantKeyPrefix] {
		var g MergeApprovalGrant
		if err := json.Unmarshal(e.v, &g); err != nil {
			return err
		}
		if g.PrID = firstNonEmpty(g.PrID, strings.TrimPrefix(e.k, grantKeyPrefix)); strings.TrimSpace(g.ID) == "" || g.PrID == "" {
			return fmt.Errorf("upgrade invalid grant %q", e.k)
		}
		var exists int
		if err := sqlTx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pull_requests WHERE pr_id = ?)`, g.PrID).Scan(&exists); err != nil || exists == 0 {
			if err != nil {
				return err
			}
			continue
		}
		if strings.TrimSpace(g.ProfileID) == "" && migratedPRs[g.PrID] != nil {
			g.ProfileID = strings.TrimSpace(migratedPRs[g.PrID].ProfileID)
		}
		cp := g
		grantsByPR[g.PrID] = &cp
	}
	for _, id := range sortedStringKeys(migratedPRs) {
		if grantsByPR[id] == nil && migratedPRs[id].ApprovalGrant != nil && strings.TrimSpace(migratedPRs[id].ApprovalGrant.ID) != "" {
			g := *migratedPRs[id].ApprovalGrant
			g.PrID, g.ProfileID = firstNonEmpty(g.PrID, id), firstNonEmpty(g.ProfileID, migratedPRs[id].ProfileID)
			grantsByPR[id] = &g
		}
	}
	for _, id := range sortedStringKeys(grantsByPR) {
		if err := tx.writeGrant(sqlTx, grantsByPR[id]); err != nil {
			return err
		}
		rep.MigratedGrants++
	}
	for _, e := range rawByKind[profileSeqKeyPrefix] {
		var rec struct{ Next int }
		if err := json.Unmarshal(e.v, &rec); err != nil {
			return err
		}
		if p := strings.TrimSpace(strings.TrimPrefix(e.k, profileSeqKeyPrefix)); p != "" {
			seqNext[p] = max(seqNext[p], rec.Next)
		}
	}
	if pairs, err := queryList(tx, `SELECT profile_id, MAX(number) FROM pull_requests GROUP BY profile_id`, func(sc sqlRowScanner) (struct {
		p string
		n int
	}, error) {
		var r struct {
			p string
			n int
		}
		return r, sc.Scan(&r.p, &r.n)
	}); err != nil {
		return err
	} else {
		for _, r := range pairs {
			seqNext[r.p] = max(seqNext[r.p], r.n+1)
		}
	}
	now := nowRFC3339("")
	for _, p := range sortedStringKeys(seqNext) {
		if _, err := sqlTx.ExecContext(ctx, `INSERT INTO pr_profile_sequences (profile_id, next_number, updated_at) VALUES (?, ?, ?) ON CONFLICT(profile_id) DO UPDATE SET next_number = MAX(pr_profile_sequences.next_number, excluded.next_number), updated_at = excluded.updated_at`, p, max(seqNext[p], 1), now); err != nil {
			return err
		}
		rep.MigratedSequences++
	}
	for _, e := range rawByKind[jobPrefix] {
		var j jobs.BackgroundJob
		if err := json.Unmarshal(e.v, &j); err != nil {
			return err
		}
		if strings.TrimSpace(j.ID) == "" {
			return fmt.Errorf("upgrade invalid job %q", e.k)
		}
		if err := tx.writeJob(sqlTx, j); err != nil {
			return err
		}
		rep.MigratedJobs++
	}
	for _, k := range keys {
		if del, err := tx.tx.Delete(k); err != nil {
			return err
		} else if del {
			rep.RetiredKVKeys++
		}
	}
	return nil
}

func (s *PublicationStore) KV() store.KVStore {
	if s == nil {
		return nil
	}
	return s.kv
}
func (s *PublicationStore) ensureCutoverIfNeeded(ctx context.Context) (context.Context, error) {
	if s == nil || s.txKV == nil || s.sq == nil {
		return nil, store.ErrNilStore
	}
	ctx = cmp.Or(ctx, context.Background())
	if s.sqliteBacked && !s.cutoverReady.Load() {
		if _, err := s.ensureSQLOnlyCutover(ctx); err != nil {
			return nil, err
		}
	}
	return ctx, nil
}
func (s *PublicationStore) runInTxRaw(ctx context.Context, fn func(*PublicationTx) error) error {
	if s == nil || s.txKV == nil || s.sq == nil {
		return store.ErrNilStore
	}
	if fn == nil {
		return store.ErrNilTxFunc
	}
	ctx = cmp.Or(ctx, context.Background())
	if err := s.ensureTables(ctx, s.sq); err != nil {
		return err
	}
	enq := 0
	err := store.RunInTx(ctx, s.txKV, func(kvTx store.KVTx) error {
		ptx := &PublicationTx{ctx: ctx, tx: kvTx, store: s}
		if e := fn(ptx); e != nil {
			return e
		}
		enq = ptx.enqueuedOutbox
		return nil
	})
	if err == nil && enq > 0 {
		s.outboxMu.Lock()
		cb := s.onOutboxEnqueued
		s.outboxMu.Unlock()
		if cb != nil {
			cb()
		}
	}
	return err
}
func (s *PublicationStore) RunInTx(ctx context.Context, fn func(*PublicationTx) error) error {
	ctx, err := s.ensureCutoverIfNeeded(ctx)
	if err != nil {
		return err
	}
	return s.runInTxRaw(ctx, fn)
}
func (s *PublicationStore) runRead(ctx context.Context, keys []string, fn func(*PublicationTx) error) error {
	ctx, err := s.ensureCutoverIfNeeded(ctx)
	if err != nil {
		return err
	}
	if err := s.ensureReplaceStepsColumn(ctx, s.sq); err != nil {
		return err
	}
	return store.RunReadTx(ctx, s.txKV, keys, func(kvTx store.KVTx) error { return fn(&PublicationTx{ctx: ctx, tx: kvTx, store: s}) })
}
func readVal[T any](s *PublicationStore, ctx context.Context, keys []string, fn func(*PublicationTx) (T, error)) (out T, err error) {
	if s != nil && s.txKV != nil {
		err = s.runRead(ctx, keys, func(tx *PublicationTx) error { out, err = fn(tx); return err })
	}
	return
}
func readOpt[T any](s *PublicationStore, ctx context.Context, keys []string, fn func(*PublicationTx) (T, bool, error)) (out T, ok bool, err error) {
	if s != nil && s.txKV != nil {
		err = s.runRead(ctx, keys, func(tx *PublicationTx) error { out, ok, err = fn(tx); return err })
	}
	return
}

func (tx *PublicationTx) KVTx() store.KVTx {
	if tx == nil {
		return nil
	}
	return tx.tx
}

func (tx *PublicationTx) casUpdatePR(prID string, expected PRVersion, now string, apply func(*SapPullRequest) (bool, bool)) (*SapPullRequest, bool, bool, error) {
	pr, ok, err := tx.GetPR(prID)
	if err != nil || !ok || pr == nil {
		return nil, false, false, cmp.Or(err, errPRNotFound(prID))
	}
	if expected.IsZero() {
		return pr, false, false, nil
	}
	if cur, _, err := tx.GetPRVersion(pr.ID); err != nil || !expected.Matches(cur) {
		return pr, false, false, err
	}
	applied, changed := apply(pr)
	if !applied || !changed {
		return pr, applied, false, nil
	}
	assignTrimmed(&pr.UpdatedAt, now)
	return pr, true, true, tx.SavePR(pr)
}
func (tx *PublicationTx) UpdatePRChecksCAS(prID string, expected PRVersion, now string, checks ...SapPrCheck) (*SapPullRequest, bool, error) {
	pr, ok, _, err := tx.casUpdatePR(prID, expected, now, func(p *SapPullRequest) (bool, bool) {
		if !AreChecksCurrentForPR(p, checks) {
			return false, false
		}
		if next, ch := ApplyChecksForPR(p.Checks, checks...); ch {
			p.Checks = next
			return true, true
		}
		return true, false
	})
	return pr, ok, err
}
func (tx *PublicationTx) updatePRPostAtcCAS(prID string, expected PRVersion, now string, res *SapPrPostAtcResult) (*SapPullRequest, bool, bool, error) {
	return tx.casUpdatePR(prID, expected, now, func(p *SapPullRequest) (bool, bool) {
		if !IsPostAtcResultCurrentForPR(p, res) {
			return false, false
		}
		next := ClonePostAtcResult(res)
		if PostAtcResultsEqual(p.PostAtc, next) {
			return true, false
		}
		p.PostAtc = next
		return true, true
	})
}
func (tx *PublicationTx) LoadActiveGrant(pr *SapPullRequest) (*MergeApprovalGrant, error) {
	if pr == nil || strings.TrimSpace(pr.ID) == "" {
		if pr == nil {
			return nil, nil
		}
		return pr.ApprovalGrant, nil
	}
	if g, ok, err := tx.GetGrant(pr.ID); err != nil || !ok || g == nil {
		return pr.ApprovalGrant, err
	} else {
		return g, nil
	}
}
func (tx *PublicationTx) RevokeGrantIfMatch(pr *SapPullRequest, reason, onlyGrantID string) error {
	if pr == nil {
		return nil
	}
	g, err := tx.LoadActiveGrant(pr)
	if err != nil || g == nil || (strings.TrimSpace(onlyGrantID) != "" && g.ID != strings.TrimSpace(onlyGrantID)) {
		return err
	}
	if !g.Revoked {
		g.Revoked, g.RevokedReason = true, firstNonEmpty(reason, "revoked")
	}
	pr.ApprovalGrant = g
	return tx.SaveGrant(g)
}

func (s *PublicationStore) legacyKVRun(ctx context.Context, fn func(store.KVTx) error) error {
	if s.sqliteBacked {
		return s.RunInTx(ctx, func(tx *PublicationTx) error { return fn(tx.tx) })
	}
	return store.RunInTx(ctx, s.kv, fn)
}
func (tx *PublicationTx) GetLegacyPostAtc(ws, id string) (*PublicationPostAtcRecord, bool, error) {
	if tx == nil || tx.store == nil {
		return nil, false, store.ErrNilStore
	} else if strings.TrimSpace(ws) == "" || strings.TrimSpace(id) == "" {
		return nil, false, nil
	} else if !tx.store.sqliteBacked {
		return tx.store.GetLegacyPostAtc(tx.txCtx(), ws, id)
	}
	var rec PublicationPostAtcRecord
	if ok, err := store.GetJSON(tx.tx, LegacyPostAtcStorageKey(ws, id), &rec); err != nil || !ok {
		return nil, ok, err
	}
	return &rec, true, nil
}
func (tx *PublicationTx) SaveLegacyPostAtc(rec PublicationPostAtcRecord) error {
	if tx == nil || tx.store == nil {
		return store.ErrNilStore
	} else if strings.TrimSpace(rec.WorkspaceID) == "" || strings.TrimSpace(rec.EntryID) == "" {
		return nil
	} else if !tx.store.sqliteBacked {
		return tx.store.SaveLegacyPostAtc(tx.txCtx(), rec)
	}
	return store.SetJSON(tx.tx, LegacyPostAtcStorageKey(rec.WorkspaceID, rec.EntryID), rec)
}
func (tx *PublicationTx) DeleteLegacyPostAtc(ws, id string) (bool, error) {
	if tx == nil || tx.store == nil {
		return false, store.ErrNilStore
	} else if strings.TrimSpace(ws) == "" || strings.TrimSpace(id) == "" {
		return false, nil
	} else if !tx.store.sqliteBacked {
		return tx.store.kv.Delete(tx.txCtx(), LegacyPostAtcStorageKey(ws, id))
	}
	return tx.tx.Delete(LegacyPostAtcStorageKey(ws, id))
}
func (s *PublicationStore) GetLegacyPostAtc(ctx context.Context, ws, id string) (*PublicationPostAtcRecord, bool, error) {
	if s == nil || s.kv == nil || strings.TrimSpace(ws) == "" || strings.TrimSpace(id) == "" {
		return nil, false, nil
	}
	if raw, ok, err := s.kv.Get(ctx, LegacyPostAtcStorageKey(ws, id)); err != nil || !ok || len(raw) == 0 {
		return nil, false, err
	} else {
		var rec PublicationPostAtcRecord
		return &rec, true, json.Unmarshal(raw, &rec)
	}
}
func (s *PublicationStore) SaveLegacyPostAtc(ctx context.Context, rec PublicationPostAtcRecord) error {
	if s == nil || s.kv == nil || strings.TrimSpace(rec.WorkspaceID) == "" || strings.TrimSpace(rec.EntryID) == "" {
		return nil
	}
	return s.legacyKVRun(ctx, func(tx store.KVTx) error {
		return store.SetJSON(tx, LegacyPostAtcStorageKey(rec.WorkspaceID, rec.EntryID), rec)
	})
}
func (s *PublicationStore) DeleteLegacyPostAtc(ctx context.Context, ws, id string) (bool, error) {
	if s == nil || s.kv == nil || strings.TrimSpace(ws) == "" || strings.TrimSpace(id) == "" {
		return false, nil
	}
	var del bool
	if err := s.legacyKVRun(ctx, func(tx store.KVTx) error { var e error; del, e = tx.Delete(LegacyPostAtcStorageKey(ws, id)); return e }); err != nil {
		return false, err
	}
	return del, nil
}

func (s *PublicationStore) GetPR(ctx context.Context, id string) (*SapPullRequest, bool, error) {
	return readOpt(s, ctx, []string{PRStorageKey(id)}, func(tx *PublicationTx) (*SapPullRequest, bool, error) { return tx.GetPR(id) })
}
func (s *PublicationStore) GetByNumber(ctx context.Context, p string, n int) (*SapPullRequest, bool, error) {
	return readOpt(s, ctx, []string{ProfileIndexKey(p)}, func(tx *PublicationTx) (*SapPullRequest, bool, error) { return tx.GetByNumber(p, n) })
}
func (s *PublicationStore) GetGrant(ctx context.Context, id string) (*MergeApprovalGrant, bool, error) {
	return readOpt(s, ctx, []string{GrantStorageKey(id)}, func(tx *PublicationTx) (*MergeApprovalGrant, bool, error) { return tx.GetGrant(id) })
}
func (s *PublicationStore) LoadActiveGrant(ctx context.Context, pr *SapPullRequest) (*MergeApprovalGrant, error) {
	if pr == nil || strings.TrimSpace(pr.ID) == "" || s == nil || s.txKV == nil {
		if pr == nil {
			return nil, nil
		}
		return pr.ApprovalGrant, nil
	}
	return readVal(s, ctx, []string{GrantStorageKey(pr.ID)}, func(tx *PublicationTx) (*MergeApprovalGrant, error) { return tx.LoadActiveGrant(pr) })
}
func (s *PublicationStore) GetProfilePRMap(ctx context.Context, p string) (map[string]*SapPullRequest, error) {
	if p = strings.TrimSpace(p); p != "" && s != nil && s.txKV != nil {
		return readVal(s, ctx, []string{ProfileIndexKey(p)}, func(tx *PublicationTx) (map[string]*SapPullRequest, error) { return tx.GetProfilePRMap(p) })
	}
	return map[string]*SapPullRequest{}, nil
}
func (s *PublicationStore) ListAllPRs(ctx context.Context) ([]*SapPullRequest, error) {
	return readVal(s, ctx, nil, (*PublicationTx).ListAllPRs)
}
func (s *PublicationStore) CollectReferencedBlobs(ctx context.Context) (map[string]struct{}, error) {
	if s == nil || s.txKV == nil {
		return map[string]struct{}{}, nil
	}
	return readVal(s, ctx, nil, (*PublicationTx).CollectReferencedBlobs)
}
func (s *PublicationStore) GetPRVersion(ctx context.Context, id string) (PRVersion, bool, error) {
	return readOpt(s, ctx, []string{PRStorageKey(id)}, func(tx *PublicationTx) (PRVersion, bool, error) { return tx.GetPRVersion(id) })
}
func (s *PublicationStore) GetActivePublicationIndex(ctx context.Context) (*ActivePublicationIndex, error) {
	if s == nil || s.txKV == nil {
		return &ActivePublicationIndex{1, map[string]ActivePREntry{}, map[string]ActivePublicationJobEntry{}}, nil
	}
	return readVal(s, ctx, nil, (*PublicationTx).GetActivePublicationIndex)
}
func (s *PublicationStore) RebuildActivePublicationIndex(ctx context.Context) (*ActivePublicationIndex, error) {
	return s.GetActivePublicationIndex(ctx)
}
func (s *PublicationStore) ListActivePRsFiltered(ctx context.Context, f ActivePRFilter) ([]*SapPullRequest, error) {
	return readVal(s, ctx, nil, func(tx *PublicationTx) ([]*SapPullRequest, error) { return tx.ListActivePRsFiltered(f) })
}
func (s *PublicationStore) ListActivePRsByStates(ctx context.Context, states ...PrState) ([]*SapPullRequest, error) {
	if len(states) == 0 {
		return nil, nil
	}
	return s.ListActivePRsFiltered(ctx, ActivePRFilter{States: states})
}
func (s *PublicationStore) ListActiveObjectClaims(ctx context.Context, ws string) ([]ActiveObjectClaim, error) {
	return readVal(s, ctx, []string{WorkspaceIndexKey(ws)}, func(tx *PublicationTx) ([]ActiveObjectClaim, error) { return tx.ListActiveObjectClaims(ws) })
}
func (s *PublicationStore) DetectIntraWorktreeOverlaps(ctx context.Context, ws string) ([]IntraWorktreeOverlap, error) {
	return readVal(s, ctx, []string{WorkspaceIndexKey(ws)}, func(tx *PublicationTx) ([]IntraWorktreeOverlap, error) { return tx.DetectIntraWorktreeOverlaps(ws) })
}
func (s *PublicationStore) SavePR(ctx context.Context, pr *SapPullRequest) error {
	return s.RunInTx(ctx, func(tx *PublicationTx) error { return tx.SavePR(pr) })
}
func (s *PublicationStore) UpdatePRChecksCAS(ctx context.Context, prID string, exp PRVersion, now string, checks ...SapPrCheck) (*SapPullRequest, bool, error) {
	var pr *SapPullRequest
	var ok bool
	if err := s.RunInTx(ctx, func(tx *PublicationTx) error {
		var e error
		pr, ok, e = tx.UpdatePRChecksCAS(prID, exp, now, checks...)
		return e
	}); err != nil {
		return nil, false, err
	}
	return pr, ok, nil
}
func (s *PublicationStore) GetJob(ctx context.Context, id string) (*jobs.BackgroundJob, bool, error) {
	return readOpt(s, ctx, []string{jobs.JobStorageKey(id)}, func(tx *PublicationTx) (*jobs.BackgroundJob, bool, error) { return tx.GetJob(id) })
}
func (s *PublicationStore) ListJobs(ctx context.Context) ([]jobs.BackgroundJob, error) {
	return readVal(s, ctx, nil, (*PublicationTx).ListJobs)
}
func (s *PublicationStore) ListActiveJobIDs(ctx context.Context) ([]string, error) {
	return readVal(s, ctx, nil, (*PublicationTx).GetActiveJobIDs)
}
func (s *PublicationStore) ListActiveJobs(ctx context.Context) ([]jobs.BackgroundJob, error) {
	return readVal(s, ctx, nil, (*PublicationTx).ListActiveJobs)
}
func (s *PublicationStore) jobTx(ctx context.Context, txFn func(*PublicationTx) error, kvFn func(*jobs.KVJobStore) error) error {
	if err := s.RunInTx(ctx, txFn); err != nil {
		return err
	}
	if !s.sqliteBacked && s.kv != nil && kvFn != nil {
		return kvFn(jobs.NewKVJobStore(s.kv))
	}
	return nil
}
func (s *PublicationStore) SaveJob(ctx context.Context, j jobs.BackgroundJob) error {
	return s.jobTx(ctx, func(tx *PublicationTx) error { return tx.SaveJob(j) }, func(ks *jobs.KVJobStore) error { return ks.SaveJob(ctx, j) })
}
func (s *PublicationStore) SaveJobsAndActiveIndex(ctx context.Context, list []jobs.BackgroundJob, ids []string) error {
	return s.jobTx(ctx, func(tx *PublicationTx) error { return tx.SaveJobsAndActiveIndex(list, ids) }, func(ks *jobs.KVJobStore) error { return ks.SaveJobsAndActiveIndex(ctx, list, ids) })
}
func (s *PublicationStore) MarkOrphanedJobs(ctx context.Context, live map[string]struct{}, reason, now string) ([]jobs.BackgroundJob, error) {
	if s == nil || s.txKV == nil {
		return nil, nil
	}
	var marked []jobs.BackgroundJob
	if err := s.jobTx(ctx, func(tx *PublicationTx) error {
		var e error
		marked, e = tx.MarkOrphanedJobs(live, reason, now)
		return e
	}, func(ks *jobs.KVJobStore) error { _, e := ks.MarkOrphanedJobs(ctx, live, reason, now); return e }); err != nil {
		return nil, err
	}
	return marked, nil
}
