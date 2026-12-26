package store

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const (
	sqliteDBFileName         = "state.sqlite"
	defaultSQLiteBusyTimeout = 5 * time.Second
	defaultBusyRetryWindow   = 5 * time.Second
	maxCachedStmts           = 256
	kvSchemaSQL              = `CREATE TABLE IF NOT EXISTS sap_ade_kv (key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;`
	kvGetSQL                 = `SELECT value_json FROM sap_ade_kv WHERE key = ?`
	kvSetSQL                 = `INSERT INTO sap_ade_kv (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
	kvDeleteSQL              = `DELETE FROM sap_ade_kv WHERE key = ?`
	kvKeysSQL                = `SELECT key FROM sap_ade_kv ORDER BY key ASC`
)

var sqliteURIPathEscaper = strings.NewReplacer("%", "%25", "?", "%3F", "#", "%23")

type SQLiteStore struct {
	stateDir, dbPath                                                     string
	db                                                                   *sql.DB
	inMemory, skipFileModes                                              bool
	busyRetryWindow                                                      time.Duration
	onBusyRetry                                                          func(int, error)
	streamMu, stmtMu, publicationSchemaMu, outboxSchemaMu                sync.Mutex
	memStreams                                                           map[string][]string
	stmtCache                                                            map[string]*sql.Stmt
	txQueryState                                                         map[string]bool
	publicationSchemaReady, outboxSchemaReady, fileModesEnforced, closed atomic.Bool
}

var (
	_ KVStore                  = (*SQLiteStore)(nil)
	_ TransactionalKVStore     = (*SQLiteStore)(nil)
	_ ReadTransactionalKVStore = (*SQLiteStore)(nil)
	_ SQLiteProvider           = (*SQLiteStore)(nil)
	_ SQLTxCarrier             = (*sqliteKVTx)(nil)
)

func (s *SQLiteStore) isClosed() bool            { return s == nil || s.db == nil || s.closed.Load() }
func (s *SQLiteStore) SQLiteStore() *SQLiteStore { return s }
func (s *SQLiteStore) closedErr() error          { return fmt.Errorf("sqlite %w", ErrStoreClosed) }

func (s *SQLiteStore) ensureSchema(ctx context.Context, mu *sync.Mutex, ready *atomic.Bool, initFn func(*sql.Tx) error) error {
	if s.isClosed() {
		return s.closedErr()
	}
	if ready.Load() {
		return nil
	}
	mu.Lock()
	defer mu.Unlock()
	if ready.Load() && !s.isClosed() {
		return nil
	}
	if err := s.WithinTx(ctx, initFn); err != nil {
		return err
	}
	ready.Store(true)
	return nil
}

func OpenSQLiteStore(dir string) (*SQLiteStore, error) {
	return openSQLite(dir, defaultSQLiteBusyTimeout, defaultBusyRetryWindow, "NORMAL", false)
}
func OpenFastDiskSQLiteStore(dir string) (*SQLiteStore, error) {
	return openSQLite(dir, defaultSQLiteBusyTimeout, defaultBusyRetryWindow, "OFF", true)
}
func OpenMemorySQLiteStore() (*SQLiteStore, error) {
	return openSQLite("", defaultSQLiteBusyTimeout, defaultBusyRetryWindow, "", false)
}
func openSQLiteStore(dir string, busy, retry time.Duration) (*SQLiteStore, error) {
	return openSQLite(dir, busy, retry, "NORMAL", false)
}

func ensureStateDir(dir string, skipModes bool) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("stateDir must not be empty")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create stateDir: %w", err)
	}
	if !skipModes {
		chmodPaths(0o700, dir)
	}
	return nil
}
func chmodPaths(mode os.FileMode, paths ...string) {
	if runtime.GOOS != "windows" {
		for _, p := range paths {
			if strings.TrimSpace(p) != "" {
				_ = os.Chmod(p, mode)
			}
		}
	}
}
func enforceSQLiteFileModes(dbPath string) {
	if strings.TrimSpace(dbPath) != "" {
		chmodPaths(0o600, dbPath, dbPath+"-wal", dbPath+"-shm")
	}
}

func openSQLite(stateDir string, busyTimeout, busyRetryWindow time.Duration, syncMode string, skipModes bool) (*SQLiteStore, error) {
	inMem := syncMode == ""
	q := url.Values{"_busy_timeout": {strconv.Itoa(int(max(busyTimeout, 0).Milliseconds()))}, "_foreign_keys": {"ON"}, "_txlock": {"immediate"}}
	dbPath, dsn := "", "file::memory:?"+q.Encode()
	if !inMem {
		if err := ensureStateDir(stateDir, skipModes); err != nil {
			return nil, err
		}
		dbPath = filepath.Join(stateDir, sqliteDBFileName)
		abs, _ := filepath.Abs(dbPath)
		slashed, pfx := filepath.ToSlash(cmp.Or(abs, dbPath)), "file:///"
		if strings.HasPrefix(slashed, "//") {
			pfx = "file:"
		} else if strings.HasPrefix(slashed, "/") {
			pfx = "file://"
		}
		q.Set("_journal_mode", "WAL")
		q.Set("_synchronous", syncMode)
		dsn = pfx + sqliteURIPathEscaper.Replace(slashed) + "?" + q.Encode()
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %s: %w", cmp.Or(dbPath, "in-memory"), err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxIdleTime(0)
	db.SetConnMaxLifetime(0)
	if err := retryOnSQLiteBusy(context.Background(), busyRetryWindow, nil, func() error { _, e := db.Exec(kvSchemaSQL); return e }); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("init sap_ade_kv schema: %w", err)
	}
	s := &SQLiteStore{stateDir: stateDir, dbPath: dbPath, db: db, inMemory: inMem, skipFileModes: skipModes, stmtCache: map[string]*sql.Stmt{}, txQueryState: map[string]bool{}, busyRetryWindow: busyRetryWindow}
	if inMem {
		s.memStreams = map[string][]string{}
	}
	if inMem || skipModes {
		s.fileModesEnforced.Store(true)
	} else {
		enforceSQLiteFileModes(dbPath)
	}
	return s, nil
}

func isSQLiteBusyError(err error) bool {
	var se *sqlite.Error
	return errors.As(err, &se) && (se.Code()&0xff == sqlite3.SQLITE_BUSY || se.Code()&0xff == sqlite3.SQLITE_LOCKED)
}
func retryOnSQLiteBusy(ctx context.Context, budget time.Duration, onRetry func(int, error), op func() error) error {
	ctx, start, backoff := normalizeCtx(ctx), time.Now(), 5*time.Millisecond
	for attempt := 1; ; attempt++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err := op()
		if err == nil || !isSQLiteBusyError(err) || budget <= 0 || time.Since(start) >= budget {
			return err
		}
		if onRetry != nil {
			onRetry(attempt, err)
		}
		t := time.NewTimer(min(backoff, budget-time.Since(start)))
		select {
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		case <-t.C:
		}
		backoff = min(backoff*2, 50*time.Millisecond)
	}
}

func (s *SQLiteStore) PrepareCached(ctx context.Context, query string) (*sql.Stmt, error) {
	return s.prepareCached(ctx, query, s.busyRetryWindow, s.onBusyRetry)
}
func (s *SQLiteStore) prepareCached(ctx context.Context, query string, budget time.Duration, hook func(int, error)) (*sql.Stmt, error) {
	if s.isClosed() {
		return nil, s.closedErr()
	}
	if query = strings.TrimSpace(query); query == "" {
		return nil, errors.New("sqlite prepare: query must not be empty")
	}
	if st := s.CachedStmt(query); st != nil {
		return st, nil
	}
	ctx = normalizeCtx(ctx)
	var st *sql.Stmt
	if err := retryOnSQLiteBusy(ctx, budget, hook, func() error { var e error; st, e = s.db.PrepareContext(ctx, query); return e }); err != nil {
		return nil, err
	}
	s.stmtMu.Lock()
	defer s.stmtMu.Unlock()
	if s.isClosed() {
		_ = st.Close()
		return nil, s.closedErr()
	}
	if ex := s.stmtCache[query]; ex != nil {
		_ = st.Close()
		return ex, nil
	}
	s.stmtCache[query] = st
	return st, nil
}
func (s *SQLiteStore) CachedStmt(query string) *sql.Stmt {
	if s.isClosed() {
		return nil
	}
	s.stmtMu.Lock()
	defer s.stmtMu.Unlock()
	return s.stmtCache[strings.TrimSpace(query)]
}
func (s *SQLiteStore) CachedStmtCount() int {
	if s == nil {
		return 0
	}
	s.stmtMu.Lock()
	defer s.stmtMu.Unlock()
	return len(s.stmtCache)
}
func (s *SQLiteStore) lookupOrQueueTxStmt(query string) (string, *sql.Stmt) {
	q := strings.TrimSpace(query)
	if q == "" || s.isClosed() {
		return cmp.Or(q, query), nil
	}
	s.stmtMu.Lock()
	defer s.stmtMu.Unlock()
	if st := s.stmtCache[q]; st != nil {
		return q, st
	}
	if len(s.stmtCache) < maxCachedStmts && !s.isClosed() {
		if _, seen := s.txQueryState[q]; seen {
			s.txQueryState[q] = true
		} else if len(s.txQueryState) < maxCachedStmts*2 {
			s.txQueryState[q] = false
		}
	}
	return q, nil
}
func (s *SQLiteStore) ExecTxCached(ctx context.Context, tx *sql.Tx, query string, args ...any) (sql.Result, error) {
	q, st := s.lookupOrQueueTxStmt(query)
	if st != nil {
		ts := tx.StmtContext(ctx, st)
		defer ts.Close()
		return ts.ExecContext(ctx, args...)
	}
	return tx.ExecContext(ctx, q, args...)
}
func (s *SQLiteStore) QueryTxCached(ctx context.Context, tx *sql.Tx, query string, args ...any) (*sql.Rows, error) {
	q, st := s.lookupOrQueueTxStmt(query)
	if st != nil {
		return tx.StmtContext(ctx, st).QueryContext(ctx, args...)
	}
	return tx.QueryContext(ctx, q, args...)
}
func (s *SQLiteStore) QueryRowTxCached(ctx context.Context, tx *sql.Tx, query string, args ...any) *sql.Row {
	q, st := s.lookupOrQueueTxStmt(query)
	if st != nil {
		return tx.StmtContext(ctx, st).QueryRowContext(ctx, args...)
	}
	return tx.QueryRowContext(ctx, q, args...)
}

func scanRows[T any](rows *sql.Rows, err error, scan func(*sql.Rows) (T, error)) ([]T, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		v, sErr := scan(rows)
		if sErr != nil {
			return nil, sErr
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func scanKVRow(row *sql.Row) (json.RawMessage, bool, error) {
	var raw string
	if err := row.Scan(&raw); errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	} else if err != nil {
		return nil, false, err
	}
	return json.RawMessage(raw), true, nil
}
func execAffected(res sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	n, aErr := res.RowsAffected()
	return aErr == nil && n > 0, aErr
}
func scanKeyRows(rows *sql.Rows, err error) ([]string, error) {
	return scanRows(rows, err, func(r *sql.Rows) (string, error) { var k string; return k, r.Scan(&k) })
}
func (s *SQLiteStore) withStmt(ctx context.Context, query string, fn func(context.Context, *sql.Stmt) error) error {
	ctx = normalizeCtx(ctx)
	stmt, err := s.PrepareCached(ctx, query)
	if err != nil {
		return err
	}
	return retryOnSQLiteBusy(ctx, s.busyRetryWindow, s.onBusyRetry, func() error { return fn(ctx, stmt) })
}
func (s *SQLiteStore) Get(ctx context.Context, key string) (raw json.RawMessage, ok bool, err error) {
	err = s.withStmt(ctx, kvGetSQL, func(c context.Context, st *sql.Stmt) error {
		raw, ok, err = scanKVRow(st.QueryRowContext(c, key))
		return err
	})
	return
}
func (s *SQLiteStore) Set(ctx context.Context, key string, value json.RawMessage) error {
	if key == "" {
		return errEmptyKey
	}
	err := s.withStmt(ctx, kvSetSQL, func(c context.Context, st *sql.Stmt) error {
		_, e := st.ExecContext(c, key, cmp.Or(string(value), "null"), time.Now().UnixMilli())
		return e
	})
	if err == nil && s.fileModesEnforced.CompareAndSwap(false, true) {
		enforceSQLiteFileModes(s.dbPath)
	}
	return err
}
func (s *SQLiteStore) Delete(ctx context.Context, key string) (del bool, err error) {
	err = s.withStmt(ctx, kvDeleteSQL, func(c context.Context, st *sql.Stmt) error {
		del, err = execAffected(st.ExecContext(c, key))
		return err
	})
	return
}
func (s *SQLiteStore) Keys(ctx context.Context) (keys []string, err error) {
	err = s.withStmt(ctx, kvKeysSQL, func(c context.Context, st *sql.Stmt) error { keys, err = scanKeyRows(st.QueryContext(c)); return err })
	return
}

func (s *SQLiteStore) AppendLine(ctx context.Context, stream, line string) error {
	clean, err := SanitizeStreamName(stream)
	if err = cmp.Or(normalizeCtx(ctx).Err(), err); err != nil {
		return err
	}
	san := sanitizeStreamLine(line)
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	if s.inMemory {
		s.memStreams[clean] = append(s.memStreams[clean], san)
		return nil
	}
	if err = os.MkdirAll(s.stateDir, 0o700); err != nil {
		return err
	}
	target := filepath.Join(s.stateDir, clean)
	f, err := os.OpenFile(target, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, wErr := f.WriteString(san + "\n")
	cErr := f.Close()
	if !s.skipFileModes {
		chmodPaths(0o700, s.stateDir)
		chmodPaths(0o600, target)
	}
	return cmp.Or(wErr, cErr)
}

func (s *SQLiteStore) ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error) {
	ctx = normalizeCtx(ctx)
	clean, err := SanitizeStreamName(stream)
	if err = cmp.Or(ctx.Err(), err); err != nil {
		return nil, err
	}
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	if s.inMemory {
		return sliceTail(s.memStreams[clean], maxLines), nil
	}
	f, err := os.Open(filepath.Join(s.stateDir, clean))
	if errors.Is(err, os.ErrNotExist) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	if maxLines > 0 {
		info, sErr := f.Stat()
		if sErr != nil || info.Size() == 0 {
			return []string{}, sErr
		}
		var tail []byte
		buf := make([]byte, 64*1024)
		for off, nl := info.Size(), 0; off > 0 && nl <= maxLines; {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			sz := min(int64(len(buf)), off)
			off -= sz
			n, rErr := f.ReadAt(buf[:sz], off)
			if rErr != nil && !errors.Is(rErr, os.ErrClosed) {
				return nil, rErr
			}
			nl, tail = nl+bytes.Count(buf[:n], []byte{'\n'}), append(append([]byte{}, buf[:n]...), tail...)
		}
		sc = bufio.NewScanner(bytes.NewReader(tail))
	}
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	lines := []string{}
	for sc.Scan() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if line := sc.Text(); line != "" {
			lines = append(lines, line)
		}
	}
	if sc.Err() != nil {
		return nil, sc.Err()
	}
	return sliceTail(lines, maxLines), nil
}

func (s *SQLiteStore) Close() error {
	if s == nil || s.db == nil || !s.closed.CompareAndSwap(false, true) {
		return nil
	}
	s.stmtMu.Lock()
	stmts := s.stmtCache
	s.stmtCache, s.txQueryState = nil, nil
	s.stmtMu.Unlock()
	var errs []error
	for _, st := range stmts {
		if st != nil {
			errs = append(errs, st.Close())
		}
	}
	return errors.Join(append(errs, s.db.Close())...)
}

func (s *SQLiteStore) WithinTx(ctx context.Context, fn func(*sql.Tx) error) error {
	return s.withinTx(ctx, false, fn)
}
func (s *SQLiteStore) WithinReadTx(ctx context.Context, fn func(*sql.Tx) error) error {
	return s.withinTx(ctx, true, fn)
}
func (s *SQLiteStore) RunReadTx(ctx context.Context, fn func(KVTx) error) error {
	return s.runKVTx(ctx, true, fn)
}
func (s *SQLiteStore) RunInTx(ctx context.Context, fn func(KVTx) error) error {
	return s.runKVTx(ctx, false, fn)
}

func (s *SQLiteStore) withinTx(ctx context.Context, readOnly bool, fn func(*sql.Tx) error) error {
	if s.isClosed() {
		return s.closedErr()
	}
	if fn == nil {
		return ErrNilTxFunc
	}
	if ctx = normalizeCtx(ctx); ctx.Err() != nil {
		return ctx.Err()
	}
	var opts *sql.TxOptions
	if readOnly {
		opts = &sql.TxOptions{ReadOnly: true}
	}
	var sqlTx *sql.Tx
	if err := retryOnSQLiteBusy(ctx, s.busyRetryWindow, s.onBusyRetry, func() error { var e error; sqlTx, e = s.db.BeginTx(ctx, opts); return e }); err != nil {
		return err
	}
	finished := false
	defer func() {
		if !finished {
			_ = sqlTx.Rollback()
		}
	}()
	if err := cmp.Or(fn(sqlTx), ctx.Err()); err != nil {
		return err
	}
	if readOnly {
		_ = sqlTx.Rollback()
	} else {
		if err := sqlTx.Commit(); err != nil {
			return err
		}
		if s.fileModesEnforced.CompareAndSwap(false, true) {
			enforceSQLiteFileModes(s.dbPath)
		}
	}
	finished = true
	if !s.isClosed() {
		var toPrep []string
		s.stmtMu.Lock()
		for q, pending := range s.txQueryState {
			if pending {
				s.txQueryState[q], toPrep = false, append(toPrep, q)
			}
		}
		s.stmtMu.Unlock()
		for _, q := range toPrep {
			if s.isClosed() || ctx.Err() != nil || s.CachedStmtCount() >= maxCachedStmts {
				break
			}
			_, _ = s.prepareCached(ctx, q, 0, nil)
		}
	}
	return nil
}

func (s *SQLiteStore) runKVTx(ctx context.Context, readOnly bool, fn func(KVTx) error) error {
	if fn == nil {
		return ErrNilTxFunc
	}
	ctx = normalizeCtx(ctx)
	return s.withinTx(ctx, readOnly, func(sqlTx *sql.Tx) error {
		stx := &sqliteKVTx{ctx: ctx, store: s, tx: sqlTx, readOnly: readOnly}
		defer stx.done.Store(true)
		return fn(stx)
	})
}

type sqliteKVTx struct {
	ctx      context.Context
	store    *SQLiteStore
	tx       *sql.Tx
	readOnly bool
	done     atomic.Bool
}

func (t *sqliteKVTx) SQLTx() *sql.Tx {
	if t == nil || t.done.Load() {
		return nil
	}
	return t.tx
}
func (t *sqliteKVTx) check(write bool) error {
	if t.done.Load() {
		return ErrTxDone
	}
	if write && t.readOnly {
		return ErrReadOnlyTx
	}
	return nil
}
func (t *sqliteKVTx) Get(key string) (json.RawMessage, bool, error) {
	if err := t.check(false); err != nil {
		return nil, false, err
	}
	return scanKVRow(t.store.QueryRowTxCached(t.ctx, t.tx, kvGetSQL, key))
}
func (t *sqliteKVTx) Set(key string, value json.RawMessage) error {
	if err := t.check(true); err != nil {
		return err
	}
	if key == "" {
		return errEmptyKey
	}
	_, err := t.store.ExecTxCached(t.ctx, t.tx, kvSetSQL, key, cmp.Or(string(value), "null"), time.Now().UnixMilli())
	return err
}
func (t *sqliteKVTx) Delete(key string) (bool, error) {
	if err := t.check(true); err != nil {
		return false, err
	}
	return execAffected(t.store.ExecTxCached(t.ctx, t.tx, kvDeleteSQL, key))
}
func (t *sqliteKVTx) Keys() ([]string, error) {
	if err := t.check(false); err != nil {
		return nil, err
	}
	return scanKeyRows(t.store.QueryTxCached(t.ctx, t.tx, kvKeysSQL))
}
