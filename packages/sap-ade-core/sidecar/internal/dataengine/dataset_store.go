package dataengine

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

const (
	defaultDatasetTTL              = 2 * time.Hour
	defaultMaxDatasets             = 20
	defaultMaxDatasetTotalBytes    = 256 * 1024 * 1024
	defaultQueryTimeout            = 5 * time.Second
	defaultQueryLimit              = 100
	defaultMaterializeLimit        = 20
	maxQueryLimit                  = 500
	defaultMaterializeMaxRows      = 50000
	maxMaterializeMaxRows          = 50000
	metaTableName                  = "_sap_ade_meta"
	defaultROPoolMax               = 8
	defaultCountCacheMaxPerDataset = 64
	defaultLazySortIndexThreshold  = 5000
	maxColumnLabelsCount           = 100
	maxColumnLabelRunes            = 120
)

var (
	datasetIDRe       = regexp.MustCompile(`^ds_[a-f0-9]{16}$`)
	safeAliasRe       = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	validColumnNameRe = regexp.MustCompile(`^(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	nonIdentRunRe     = regexp.MustCompile(`[^A-Za-z0-9_]+`)
	sqlJoinClauseRe   = regexp.MustCompile(`(?is)\b(?:(INNER|LEFT(?:\s+OUTER)?|RIGHT(?:\s+OUTER)?|FULL(?:\s+OUTER)?|CROSS)\s+)?JOIN\s+(?:"?([A-Za-z_][A-Za-z0-9_]*)"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?(?:\s+(?:AS\s+)?"?([A-Za-z_][A-Za-z0-9_]*)"?)?(?:\s+ON\s+(.+?))?(?:\b(?:INNER|LEFT|RIGHT|FULL|CROSS|JOIN|WHERE|GROUP|HAVING|ORDER|LIMIT|UNION|INTERSECT|EXCEPT)\b|$)`)
	sqlJoinKeyEqRe    = regexp.MustCompile(`(?i)"?([A-Za-z_][A-Za-z0-9_]*)"?\."?((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\."?((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*)"?`)
	forbiddenSQL      = map[string]bool{"INSERT": true, "UPDATE": true, "DELETE": true, "REPLACE": true, "DROP": true, "ALTER": true, "CREATE": true, "ATTACH": true, "DETACH": true, "PRAGMA": true, "VACUUM": true, "REINDEX": true, "BEGIN": true, "COMMIT": true, "ROLLBACK": true, "SAVEPOINT": true, "RELEASE": true, "TRIGGER": true, "LOAD_EXTENSION": true}
)

type (
	DatasetStoreOptions struct {
		StateDir                                       string
		TTL, QueryTimeout                              time.Duration
		MaxDatasets, ROPoolMax, LazySortIndexThreshold int
		MaxTotalBytes                                  int64
		Now                                            func() time.Time
	}
	roPoolEntry struct {
		db       *sql.DB
		dbPath   string
		lastUsed time.Time
		refs     int
		closing  bool
	}
	DatasetStore struct {
		dir                                            string
		ttl, queryTimeout                              time.Duration
		maxDatasets, roPoolMax, lazySortIndexThreshold int
		maxTotalBytes                                  int64
		now                                            func() time.Time
		tempOwned                                      bool
		mu                                             sync.RWMutex
		datasets                                       map[string]*DatasetMetadata
		roPoolMu                                       sync.Mutex
		roPool                                         map[string]*roPoolEntry
		cacheMu                                        sync.Mutex
		countCache                                     map[string]map[string]int
		indexedCols                                    map[string]map[string]bool
	}
	CreateDatasetInput struct {
		WorkspaceID, TableName, Env string
		Columns                     []ColumnSchema
		PrimaryKey                  []string
		Rows                        []map[string]string
		RFCCalls                    int
		ElapsedMs                   int64
		IndexCoverage               *IndexCoverage
		QueryPlan                   *DatasetQueryPlan
	}
	sqlToken struct {
		text             string
		followedByLParen bool
	}
	attachedDataset struct {
		alias, id, path string
		meta            *DatasetMetadata
	}
	inputDatasetInfo struct {
		Alias string
		Meta  *DatasetMetadata
	}
	materializeOptions struct {
		WorkspaceID, TableName, CustomTitle, DerivedKind string
		InputDatasets                                    []inputDatasetInfo
		DerivedFrom                                      []string
		QueryPlan                                        *DatasetQueryPlan
		ColumnLabels, ColumnDescriptions                 map[string]string
		IsJoinQuery, IsCrossJoin                         bool
		MaxRows, ResponseLimit, SampleLimit              int
		StartedAt                                        time.Time
	}
	materializeOutput struct {
		Meta                     *DatasetMetadata
		ColumnNames, Warnings    []string
		ResponseRows, SampleRows []map[string]any
		ResponseTruncated        bool
	}
	colTypeTracker struct{ hasInt, hasFloat, hasText bool }
)

func NewDatasetStore(opts DatasetStoreOptions) *DatasetStore {
	dir, tempOwned := "", false
	if strings.TrimSpace(opts.StateDir) != "" {
		dir = filepath.Join(opts.StateDir, "datasets")
	} else if tmp, err := os.MkdirTemp("", "sap-ade-datasets-*"); err == nil {
		dir, tempOwned = tmp, true
	}
	ds := &DatasetStore{
		dir: dir, ttl: posOr(opts.TTL, defaultDatasetTTL), maxDatasets: posOr(opts.MaxDatasets, defaultMaxDatasets),
		maxTotalBytes: posOr(opts.MaxTotalBytes, int64(defaultMaxDatasetTotalBytes)), queryTimeout: posOr(opts.QueryTimeout, defaultQueryTimeout),
		roPoolMax: posOr(opts.ROPoolMax, defaultROPoolMax), lazySortIndexThreshold: posOr(opts.LazySortIndexThreshold, defaultLazySortIndexThreshold),
		now: defaultNow(opts.Now), tempOwned: tempOwned, datasets: map[string]*DatasetMetadata{}, roPool: map[string]*roPoolEntry{},
		countCache: map[string]map[string]int{}, indexedCols: map[string]map[string]bool{},
	}
	if dir != "" {
		ds.loadExistingFromDisk()
	}
	return ds
}
func (s *DatasetStore) Dir() string { return s.dir }
func detachROEntryLocked(pool map[string]*roPoolEntry, id string) *sql.DB {
	if e := pool[id]; e != nil {
		delete(pool, id)
		e.closing = true
		if e.refs == 0 {
			return e.db
		}
	}
	return nil
}
func (s *DatasetStore) Close() error {
	if s == nil {
		return nil
	}
	var toClose []*sql.DB
	s.roPoolMu.Lock()
	for id := range s.roPool {
		if db := detachROEntryLocked(s.roPool, id); db != nil {
			toClose = append(toClose, db)
		}
	}
	s.roPoolMu.Unlock()
	for _, db := range toClose {
		_ = db.Close()
	}
	s.cacheMu.Lock()
	clear(s.countCache)
	clear(s.indexedCols)
	s.cacheMu.Unlock()
	if s.tempOwned && s.dir != "" {
		return os.RemoveAll(s.dir)
	}
	return nil
}
func (s *DatasetStore) releaseROEntry(e *roPoolEntry) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			var c *sql.DB
			s.roPoolMu.Lock()
			if e.refs--; e.closing && e.refs == 0 {
				c = e.db
			}
			s.roPoolMu.Unlock()
			if c != nil {
				_ = c.Close()
			}
		})
	}
}
func (s *DatasetStore) acquireRODB(ctx context.Context, datasetID, dbPath string) (*sql.DB, func(), error) {
	tryReuse := func() (*sql.DB, func()) {
		if e := s.roPool[datasetID]; e != nil && !e.closing && e.dbPath == dbPath {
			e.refs++
			e.lastUsed = s.now().UTC()
			return e.db, s.releaseROEntry(e)
		}
		return nil, nil
	}
	s.roPoolMu.Lock()
	if db, rel := tryReuse(); db != nil {
		s.roPoolMu.Unlock()
		return db, rel, nil
	}
	s.roPoolMu.Unlock()
	db, err := openReadOnlySQLite(dbPath)
	if err != nil {
		return nil, nil, fmt.Errorf("open dataset db: %w", err)
	}
	initCtx, cancel := context.WithTimeout(ctx, s.queryTimeout)
	_, pragmaErr := db.ExecContext(initCtx, `PRAGMA query_only = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;`)
	cancel()
	if pragmaErr != nil {
		_ = db.Close()
		return nil, nil, fmt.Errorf("configure read-only dataset db: %w", pragmaErr)
	}
	var toClose *sql.DB
	s.roPoolMu.Lock()
	if existing, rel := tryReuse(); existing != nil {
		s.roPoolMu.Unlock()
		_ = db.Close()
		return existing, rel, nil
	}
	entry := &roPoolEntry{db, dbPath, s.now().UTC(), 1, false}
	s.roPool[datasetID] = entry
	if len(s.roPool) > s.roPoolMax {
		var oldestID string
		var oldest *roPoolEntry
		for id, e := range s.roPool {
			if id != datasetID && e != nil && (oldest == nil || e.lastUsed.Before(oldest.lastUsed)) {
				oldestID, oldest = id, e
			}
		}
		toClose = detachROEntryLocked(s.roPool, oldestID)
	}
	s.roPoolMu.Unlock()
	if toClose != nil {
		_ = toClose.Close()
	}
	return entry.db, s.releaseROEntry(entry), nil
}
func (s *DatasetStore) evictRODB(datasetID string) {
	s.roPoolMu.Lock()
	c := detachROEntryLocked(s.roPool, datasetID)
	s.roPoolMu.Unlock()
	if c != nil {
		_ = c.Close()
	}
}
func (s *DatasetStore) evictDatasetRuntime(datasetID string) {
	s.evictRODB(datasetID)
	s.cacheMu.Lock()
	delete(s.countCache, datasetID)
	delete(s.indexedCols, datasetID)
	s.cacheMu.Unlock()
}
func (s *DatasetStore) ROPoolLen() int {
	s.roPoolMu.Lock()
	defer s.roPoolMu.Unlock()
	return len(s.roPool)
}
func (s *DatasetStore) ensureSortIndex(ctx context.Context, datasetID, dbPath, tableName, colName string) {
	upCol := upperTrim(colName)
	if upCol == "" {
		return
	}
	s.cacheMu.Lock()
	already := s.indexedCols[datasetID][upCol]
	s.cacheMu.Unlock()
	if already {
		return
	}
	safeCol := cmp.Or(strings.Trim(nonIdentRunRe.ReplaceAllString(strings.ToLower(colName), "_"), "_"), "col")
	rwDB, err := openSQLite(dbPath)
	if err != nil {
		return
	}
	defer rwDB.Close()
	idxCtx, cancel := context.WithTimeout(ctx, s.queryTimeout)
	defer cancel()
	if _, err := rwDB.ExecContext(idxCtx, fmt.Sprintf(`PRAGMA busy_timeout = 5000; CREATE INDEX IF NOT EXISTS %s ON %s (%s);`, quoteSQLIdent("idx_sort_"+safeCol[:min(len(safeCol), 48)]), quoteSQLIdent(tableName), quoteSQLIdent(colName))); err != nil {
		return
	}
	s.cacheMu.Lock()
	if s.indexedCols[datasetID] == nil {
		s.indexedCols[datasetID] = map[string]bool{}
	}
	s.indexedCols[datasetID][upCol] = true
	s.cacheMu.Unlock()
	s.evictRODB(datasetID)
}
func (s *DatasetStore) loadExistingFromDisk() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	now := s.now().UTC()
	for _, entry := range entries {
		id := strings.TrimSuffix(entry.Name(), ".sqlite")
		if entry.IsDir() || id == entry.Name() || !datasetIDRe.MatchString(id) {
			continue
		}
		path := filepath.Join(s.dir, entry.Name())
		var raw string
		var meta DatasetMetadata
		ok := false
		if db, err := openReadOnlySQLite(path); err == nil {
			ok = db.QueryRow(`SELECT value FROM "`+metaTableName+`" WHERE key = 'metadata'`).Scan(&raw) == nil && json.Unmarshal([]byte(raw), &meta) == nil
			_ = db.Close()
		}
		if !ok || meta.DatasetID != id || isExpired(now, meta.CreatedAt, meta.LastAccessedAt, s.ttl) {
			removeDatasetFiles(path)
			continue
		}
		if fi, err := os.Stat(path); err == nil {
			meta.SizeBytes = fi.Size()
		}
		s.datasets[id] = &meta
	}
	s.mu.Lock()
	s.evictLocked(now)
	s.mu.Unlock()
}
func generateRandomID(prefix string) (string, error) {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", fmt.Errorf("generate %s id: %w", prefix, err)
	}
	return prefix + hex.EncodeToString(buf[:]), nil
}
func MapDDICToSQLiteType(sapType string) string {
	switch upperTrim(sapType) {
	case "INT1", "INT2", "INT4", "INT8":
		return "INTEGER"
	case "DEC", "CURR", "QUAN", "FLTP", "P", "DF16_DEC", "DF34_DEC", "DF16_RAW", "DF34_RAW":
		return "REAL"
	default:
		return "TEXT"
	}
}
func NormalizeSAPValue(raw, sapType string) any {
	sqType := MapDDICToSQLiteType(sapType)
	if sqType == "TEXT" {
		return strings.TrimRight(raw, " ")
	}
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	if strings.HasSuffix(s, "-") {
		s = "-" + strings.TrimSpace(strings.TrimSuffix(s, "-"))
	}
	if sqType == "INTEGER" {
		s = strings.ReplaceAll(s, ",", "")
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			return n
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return int64(f)
		}
		return s
	}
	if strings.Contains(s, ",") {
		switch lc, ld := strings.LastIndex(s, ","), strings.LastIndex(s, "."); {
		case ld == -1 && strings.Count(s, ",") == 1:
			s = strings.Replace(s, ",", ".", 1)
		case ld == -1, lc < ld:
			s = strings.ReplaceAll(s, ",", "")
		default:
			s = strings.Replace(strings.ReplaceAll(s, ".", ""), ",", ".", 1)
		}
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return f
	}
	return s
}

func (s *DatasetStore) writeDatasetFile(ctx context.Context, tableName string, schema []ColumnSchema, writeFn func(id string, tx *sql.Tx, stmt *sql.Stmt) (*DatasetMetadata, error)) (*DatasetMetadata, error) {
	return runChecked(func() (*DatasetMetadata, error) {
		if s.dir == "" {
			return nil, fmt.Errorf("dataset store directory is not initialized")
		}
		abortIf(os.MkdirAll(s.dir, 0o700))
		if runtime.GOOS != "windows" {
			_ = os.Chmod(s.dir, 0o700)
		}
		id := must(generateRandomID("ds_"))
		dbPath := filepath.Join(s.dir, id+".sqlite")
		db := must(openSQLite(dbPath))
		var tx *sql.Tx
		var stmt *sql.Stmt
		committed := false
		defer func() {
			if stmt != nil {
				_ = stmt.Close()
			}
			if !committed {
				if tx != nil {
					_ = tx.Rollback()
				}
				_ = db.Close()
				removeDatasetFiles(dbPath)
			}
		}()
		colDefs, colIdents, ph := make([]string, len(schema)), make([]string, len(schema)), make([]string, len(schema))
		for i, c := range schema {
			colDefs[i], colIdents[i], ph[i] = quoteSQLIdent(c.Name)+" "+c.SQLiteType, quoteSQLIdent(c.Name), "?"
		}
		ddl := fmt.Sprintf(`PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY; PRAGMA busy_timeout = 5000; CREATE TABLE %s (%s); CREATE TABLE "`+metaTableName+`" (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);`, quoteSQLIdent(tableName), strings.Join(colDefs, ", "))
		if !strings.EqualFold(tableName, "data") {
			ddl += fmt.Sprintf(` CREATE VIEW "data" AS SELECT * FROM %s;`, quoteSQLIdent(tableName))
		}
		must(db.ExecContext(ctx, ddl))
		tx = must(db.BeginTx(ctx, nil))
		stmt = must(tx.PrepareContext(ctx, fmt.Sprintf(`INSERT INTO %s (%s) VALUES (%s);`, quoteSQLIdent(tableName), strings.Join(colIdents, ", "), strings.Join(ph, ", "))))
		meta, err := writeFn(id, tx, stmt)
		_ = stmt.Close()
		stmt = nil
		abortIf(err)
		metaJSON := must(json.Marshal(meta))
		must(tx.ExecContext(ctx, `INSERT INTO "`+metaTableName+`" (key, value) VALUES ('metadata', ?)`, string(metaJSON)))
		if err := tx.Commit(); err != nil {
			tx = nil
			return nil, fmt.Errorf("commit bulk tx: %w", err)
		}
		committed = true
		if err := db.Close(); err != nil {
			removeDatasetFiles(dbPath)
			return nil, fmt.Errorf("close dataset db: %w", err)
		}
		if runtime.GOOS != "windows" {
			_ = os.Chmod(dbPath, 0o600)
		}
		if fi, err := os.Stat(dbPath); err == nil {
			meta.SizeBytes = fi.Size()
		}
		s.mu.Lock()
		s.datasets[id] = meta
		s.evictLocked(meta.CreatedAt)
		s.mu.Unlock()
		return meta, nil
	})
}

func (s *DatasetStore) CreateDataset(ctx context.Context, in CreateDatasetInput) (*DatasetMetadata, error) {
	tableName := upperTrim(in.TableName)
	if tableName == "" {
		return nil, newError(CodeInvalidArguments, "tableName is required")
	}
	if len(in.Columns) == 0 {
		return nil, newError(CodeInvalidArguments, "at least one column is required")
	}
	return s.writeDatasetFile(ctx, tableName, in.Columns, func(id string, tx *sql.Tx, stmt *sql.Stmt) (*DatasetMetadata, error) {
		colSet, vals := make(map[string]bool, len(in.Columns)), make([]any, len(in.Columns))
		for _, c := range in.Columns {
			colSet[c.Name] = true
		}
		for _, row := range in.Rows {
			for i, c := range in.Columns {
				vals[i] = NormalizeSAPValue(row[c.Name], c.SAPType)
			}
			if _, err := stmt.ExecContext(ctx, vals...); err != nil {
				return nil, fmt.Errorf("bulk insert row: %w", err)
			}
		}
		var pkPresent []string
		for _, pk := range in.PrimaryKey {
			if colSet[pk] {
				pkPresent = append(pkPresent, quoteSQLIdent(pk))
			}
		}
		if len(pkPresent) > 0 {
			if _, err := tx.ExecContext(ctx, fmt.Sprintf(`CREATE INDEX IF NOT EXISTS "idx_sap_pk" ON %s (%s);`, quoteSQLIdent(tableName), strings.Join(pkPresent, ", "))); err != nil {
				return nil, fmt.Errorf("create pk index: %w", err)
			}
		}
		now := s.now().UTC()
		var qp *DatasetQueryPlan
		if in.QueryPlan != nil {
			cp := *in.QueryPlan
			if len(cp.Nodes) > 0 {
				cp.Nodes = slices.Clone(cp.Nodes)
				if cp.Kind == "fetch" && len(cp.Nodes) == 1 && cp.Nodes[0].DatasetID == "" {
					cp.Nodes[0].DatasetID = id
				}
			}
			qp = &cp
		}
		return &DatasetMetadata{id, strings.TrimSpace(in.WorkspaceID), tableName, "", NormalizeEnv(in.Env), in.Columns, in.PrimaryKey, len(in.Rows), in.RFCCalls, in.ElapsedMs, in.IndexCoverage, nil, qp, nil, "", now, now, 0}, nil
	})
}

func (s *DatasetStore) GetMetadata(workspaceID, datasetID string) (*DatasetMetadata, string, error) {
	datasetID, workspaceID = strings.TrimSpace(datasetID), strings.TrimSpace(workspaceID)
	if !datasetIDRe.MatchString(datasetID) {
		return nil, "", newError(CodeDatasetNotFound, "Dataset %q not found or invalid datasetId.", datasetID)
	}
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	meta := s.datasets[datasetID]
	if meta == nil {
		return nil, "", newError(CodeDatasetNotFound, "Dataset %q not found or has expired.", datasetID)
	}
	dbPath := filepath.Join(s.dir, datasetID+".sqlite")
	if isExpired(now, meta.CreatedAt, meta.LastAccessedAt, s.ttl) {
		delete(s.datasets, datasetID)
		s.evictDatasetRuntime(datasetID)
		removeDatasetFiles(dbPath)
		return nil, "", newError(CodeDatasetNotFound, "Dataset %q has expired.", datasetID)
	}
	if meta.WorkspaceID != workspaceID {
		return nil, "", newError(CodeDatasetNotFound, "Dataset %q is not available in the current worktree.", datasetID)
	}
	if _, err := os.Stat(dbPath); err != nil {
		delete(s.datasets, datasetID)
		s.evictDatasetRuntime(datasetID)
		return nil, "", newError(CodeDatasetNotFound, "Dataset %q backing file is missing.", datasetID)
	}
	meta.LastAccessedAt = now
	cp := *meta
	return &cp, dbPath, nil
}
func (s *DatasetStore) Count() int { s.mu.RLock(); defer s.mu.RUnlock(); return len(s.datasets) }
func isExpired(now, createdAt, lastAccessedAt time.Time, ttl time.Duration) bool {
	return now.Sub(lastAccessedAt) >= ttl || now.Sub(createdAt) >= ttl
}
func (s *DatasetStore) evictLocked(now time.Time) {
	var list []*DatasetMetadata
	var totalBytes int64
	drop := func(id string) {
		delete(s.datasets, id)
		s.evictDatasetRuntime(id)
		removeDatasetFiles(filepath.Join(s.dir, id+".sqlite"))
	}
	for id, m := range s.datasets {
		if isExpired(now, m.CreatedAt, m.LastAccessedAt, s.ttl) {
			drop(id)
			continue
		}
		totalBytes, list = totalBytes+m.SizeBytes, append(list, m)
	}
	if len(list) <= s.maxDatasets && (s.maxTotalBytes <= 0 || totalBytes <= s.maxTotalBytes) {
		return
	}
	sort.Slice(list, func(i, j int) bool {
		if !list[i].LastAccessedAt.Equal(list[j].LastAccessedAt) {
			return list[i].LastAccessedAt.Before(list[j].LastAccessedAt)
		}
		return list[i].CreatedAt.Before(list[j].CreatedAt)
	})
	for _, m := range list {
		if len(s.datasets) <= s.maxDatasets && (s.maxTotalBytes <= 0 || totalBytes <= s.maxTotalBytes) {
			break
		}
		drop(m.DatasetID)
		totalBytes -= m.SizeBytes
	}
}

func ValidateReadOnlySQL(sqlText string) (string, error) {
	cleaned, _, err := validateSQL(sqlText, false)
	return cleaned, err
}
func validateSQL(sqlText string, isExpr bool) (string, []sqlToken, error) {
	if strings.ContainsRune(sqlText, 0) {
		return "", nil, newError(CodeInvalidSQL, "SQL must not contain NUL bytes")
	}
	trimmed := strings.TrimSpace(sqlText)
	if trimmed == "" {
		return "", nil, newError(map[bool]string{true: CodeInvalidArguments, false: CodeInvalidSQL}[isExpr], "%s", map[bool]string{true: "computedColumn expr must not be empty", false: "SQL query must not be empty"}[isExpr])
	}
	if isExpr && strings.ContainsRune(trimmed, ';') {
		return "", nil, newError(CodeInvalidSQL, "computedColumn expr must not contain semicolons")
	}
	tokens, multiStmt, unbalanced, err := scanSQLForValidation(trimmed)
	if err != nil {
		return "", nil, err
	}
	if multiStmt {
		return "", nil, newError(CodeInvalidSQL, "Only a single SQL statement is allowed (multiple statements rejected)")
	}
	if isExpr && unbalanced {
		return "", nil, newError(CodeInvalidSQL, "computedColumn expr has unbalanced parentheses")
	}
	for idx, tok := range tokens {
		if up := strings.ToUpper(tok.text); forbiddenSQL[up] && !(up == "REPLACE" && (isExpr || idx > 0) && tok.followedByLParen) {
			return "", nil, newError(CodeInvalidSQL, "SQL keyword %q is forbidden", up)
		}
	}
	if isExpr {
		return trimmed, tokens, nil
	}
	if len(tokens) == 0 {
		return "", nil, newError(CodeInvalidSQL, "SQL query must not be empty")
	}
	first := strings.ToUpper(tokens[0].text)
	if first != "SELECT" && first != "WITH" {
		return "", nil, newError(CodeInvalidSQL, "Only read-only SELECT or WITH ... SELECT queries are allowed (got %q)", first)
	}
	if first == "WITH" && !slices.ContainsFunc(tokens[1:], func(t sqlToken) bool { return strings.EqualFold(t.text, "SELECT") }) {
		return "", nil, newError(CodeInvalidSQL, "WITH query must contain a SELECT clause")
	}
	return strings.TrimSpace(strings.TrimSuffix(strings.TrimRight(trimmed, " \t\r\n"), ";")), tokens, nil
}
func skipSQLTrivia(src string, i int) (int, error) {
	for n := len(src); i < n; {
		switch c := src[i]; {
		case c == ' ' || c == '\t' || c == '\r' || c == '\n':
			i++
		case c == '-' && i+1 < n && src[i+1] == '-':
			for i += 2; i < n && src[i] != '\n'; i++ {
			}
		case c == '/' && i+1 < n && src[i+1] == '*':
			end := strings.Index(src[i+2:], "*/")
			if end < 0 {
				return i, newError(CodeInvalidSQL, "Unterminated SQL block comment")
			}
			i += end + 4
		default:
			return i, nil
		}
	}
	return i, nil
}
func scanSQLForValidation(src string) (words []sqlToken, multiStmt, unbalancedParen bool, err error) {
	isSQLIdentStart := func(c byte) bool { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_' }
	for n, i, seenSemi, depth := len(src), 0, false, 0; i < n; {
		if i, err = skipSQLTrivia(src, i); err != nil {
			return nil, false, false, err
		}
		if i >= n {
			return words, false, unbalancedParen || depth != 0, nil
		}
		if seenSemi {
			return words, true, depth != 0, nil
		}
		switch c := src[i]; c {
		case ';':
			seenSemi, i = true, i+1
		case '\'', '"':
			closed := false
			for i++; i < n; i++ {
				if src[i] == c {
					if i+1 < n && src[i+1] == c {
						i++
						continue
					}
					i, closed = i+1, true
					break
				}
			}
			if !closed {
				return nil, false, false, newError(CodeInvalidSQL, "Unterminated SQL quoted literal or identifier")
			}
		case '`', '[':
			end := strings.IndexByte(src[i+1:], map[byte]byte{'`': '`', '[': ']'}[c])
			if end < 0 {
				return nil, false, false, newError(CodeInvalidSQL, "Unterminated SQL identifier")
			}
			i += end + 2
		case '(':
			depth, i = depth+1, i+1
		case ')':
			if depth--; depth < 0 {
				unbalancedParen = true
			}
			i++
		default:
			if isSQLIdentStart(c) {
				start := i
				for i++; i < n && (isSQLIdentStart(src[i]) || isDigit(src[i])); i++ {
				}
				nextIdx, _ := skipSQLTrivia(src, i)
				words = append(words, sqlToken{src[start:i], nextIdx < n && src[nextIdx] == '('})
			} else {
				i++
			}
		}
	}
	return words, false, unbalancedParen, nil
}
func (s *DatasetStore) wrapQueryErr(queryCtx context.Context, err error) error {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(queryCtx.Err(), context.DeadlineExceeded) {
		return newError(CodeQueryTimeout, "Dataset SQL query timed out after %s", s.queryTimeout)
	}
	return newError(CodeInvalidSQL, "Dataset SQL query failed: %v", err)
}

func (s *DatasetStore) resolveAttachedDataset(workspaceID, rawAlias, rawDatasetID string, seenAliases map[string]bool) (attachedDataset, error) {
	return runChecked(func() (attachedDataset, error) {
		alias := strings.TrimSpace(rawAlias)
		failIf(!safeAliasRe.MatchString(alias), CodeInvalidArguments, "Invalid dataset alias %q", rawAlias)
		low := strings.ToLower(alias)
		failIf(low == "main" || low == "temp", CodeInvalidArguments, "Dataset alias %q is reserved", alias)
		failIf(seenAliases[low], CodeInvalidArguments, "Duplicate dataset alias %q", alias)
		seenAliases[low] = true
		meta, p, err := s.GetMetadata(workspaceID, rawDatasetID)
		abortIf(err)
		failIf(!isPathInsideDir(s.dir, p), CodeDatasetNotFound, "Dataset path verification failed")
		return attachedDataset{alias, strings.TrimSpace(rawDatasetID), p, meta}, nil
	})
}
func openAttachedCoordinatorDB(ctx context.Context, primaryPath, primaryTable string, attaches []attachedDataset) (*sql.DB, error) {
	dsn := "file::memory:?mode=memory&cache=private"
	if primaryPath != "" {
		dsn = sqliteReadOnlyURI(primaryPath)
	}
	db, err := openSQLite(dsn)
	if err != nil {
		return nil, fmt.Errorf("open read-only dataset db: %w", err)
	}
	for _, att := range attaches {
		if _, err := db.ExecContext(ctx, fmt.Sprintf(`ATTACH DATABASE %s AS %s;`, quoteSQLString(sqliteReadOnlyURI(att.path)), quoteSQLIdent(att.alias))); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("attach dataset %s as %s: %w", att.id, att.alias, err)
		}
		if !strings.EqualFold(att.alias, "data") && (primaryTable == "" || !strings.EqualFold(att.alias, primaryTable)) {
			if _, err := db.ExecContext(ctx, fmt.Sprintf(`CREATE TEMP VIEW IF NOT EXISTS %s AS SELECT * FROM %s."data";`, quoteSQLIdent(att.alias), quoteSQLIdent(att.alias))); err != nil {
				_ = db.Close()
				return nil, fmt.Errorf("create temp view for alias %s: %w", att.alias, err)
			}
		}
	}
	if _, err := db.ExecContext(ctx, `PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("configure query pragmas: %w", err)
	}
	return db, nil
}
func (s *DatasetStore) openCoordinatorForSources(ctx context.Context, workspaceID, primaryID string, refs []QueryDatasetRef) (context.Context, context.CancelFunc, *sql.DB, []inputDatasetInfo, []string, error) {
	var primaryPath, primaryTable string
	var attaches []attachedDataset
	var inputs []inputDatasetInfo
	var usedIDs []string
	seenIDs, seenAliases := map[string]bool{}, map[string]bool{}
	addID := func(id string) {
		if !seenIDs[id] {
			seenIDs[id], usedIDs = true, append(usedIDs, id)
		}
	}
	if primaryID != "" {
		meta, p, err := s.GetMetadata(workspaceID, primaryID)
		if err != nil {
			return nil, nil, nil, nil, nil, err
		}
		primaryTable, primaryPath = meta.TableName, p
		addID(primaryID)
		inputs = append(inputs, inputDatasetInfo{Meta: meta})
	}
	for _, ref := range refs {
		att, err := s.resolveAttachedDataset(workspaceID, ref.Alias, ref.DatasetID, seenAliases)
		if err != nil {
			return nil, nil, nil, nil, nil, err
		}
		addID(att.id)
		attaches, inputs = append(attaches, att), append(inputs, inputDatasetInfo{att.alias, att.meta})
	}
	queryCtx, cancel := context.WithTimeout(ctx, s.queryTimeout)
	db, err := openAttachedCoordinatorDB(queryCtx, primaryPath, primaryTable, attaches)
	if err != nil {
		cancel()
		return nil, nil, nil, nil, nil, err
	}
	return queryCtx, cancel, db, inputs, usedIDs, nil
}

func (s *DatasetStore) Query(ctx context.Context, workspaceID string, req QueryRequest) (*QueryResult, error) {
	return runChecked(func() (*QueryResult, error) {
		started := s.now()
		cleanedSQL, tokens, err := validateSQL(req.SQL, false)
		abortIf(err)
		normLabels := must(normalizeColumnLabels(req.ColumnLabels))
		limit := must(resolveBoundedLimit(req.Limit, map[bool]int{true: defaultMaterializeLimit, false: defaultQueryLimit}[req.Materialize], maxQueryLimit))
		maxRows := req.MaxRows
		if req.Materialize && maxRows == 0 {
			maxRows = defaultMaterializeMaxRows
		}
		failIf((req.Materialize && maxRows < 1) || maxRows < 0 || maxRows > maxMaterializeMaxRows, CodeInvalidArguments, "maxRows must be between 1 and %d", maxMaterializeMaxRows)
		primaryID := strings.TrimSpace(req.DatasetID)
		failIf(primaryID == "" && len(req.Datasets) == 0, CodeInvalidArguments, "Either datasetId or datasets[] is required")
		queryCtx, cancel, db, inputDatasets, usedIDs, err := s.openCoordinatorForSources(ctx, workspaceID, primaryID, req.Datasets)
		abortIf(err)
		defer cancel()
		defer db.Close()
		if !req.Materialize {
			cols, rows, truncated, err := execBoundedSelect(queryCtx, db, cleanedSQL, nil, limit)
			if err != nil {
				return nil, s.wrapQueryErr(queryCtx, err)
			}
			return &QueryResult{DatasetIDs: usedIDs, Columns: cols, Rows: rows, RowCount: len(rows), Truncated: truncated, ElapsedMs: s.now().Sub(started).Milliseconds()}, nil
		}
		var hasJoin, hasCross, hasUnion, hasOnOrUsing bool
		for _, tok := range tokens {
			switch strings.ToUpper(tok.text) {
			case "JOIN":
				hasJoin = true
			case "CROSS":
				hasCross = true
			case "UNION", "INTERSECT", "EXCEPT":
				hasUnion = true
			case "ON", "USING", "NATURAL":
				hasOnOrUsing = true
			}
		}
		isJoinQuery := hasJoin || hasCross || (len(inputDatasets) > 1 && !hasUnion)
		planNodes := buildQueryPlanNodesFromInputs(inputDatasets)
		mat := must(s.materializeSelect(queryCtx, db, cleanedSQL, nil, materializeOptions{
			workspaceID, "QUERY_RESULT", req.Title, "query", inputDatasets, usedIDs,
			&DatasetQueryPlan{Kind: "query", Nodes: planNodes, Joins: parseSQLJoinEdges(cleanedSQL, planNodes), GeneratedSQL: cleanedSQL},
			normLabels, nil, isJoinQuery, hasCross || (isJoinQuery && !hasOnOrUsing), maxRows, limit, maxSampleRows, started,
		}))
		return &QueryResult{usedIDs, mat.ColumnNames, mat.ResponseRows, mat.Meta.RowCount, mat.ResponseTruncated, s.now().Sub(started).Milliseconds(), mat.Meta.DatasetID, mat.Meta.TableName, mat.Meta.Title, mat.Meta.Env, mat.Meta.Schema, mat.Meta.Sources, mat.SampleRows, true, mat.Warnings}, nil
	})
}

func (t *colTypeTracker) observe(v any) {
	switch v.(type) {
	case nil:
	case int64:
		t.hasInt = true
	case float64:
		t.hasFloat = true
	default:
		t.hasText = true
	}
}

func (s *DatasetStore) materializeSelect(queryCtx context.Context, sourceDB *sql.DB, querySQL string, queryArgs []any, opts materializeOptions) (*materializeOutput, error) {
	rows, err := sourceDB.QueryContext(queryCtx, querySQL, queryArgs...)
	if err != nil {
		return nil, s.wrapQueryErr(queryCtx, err)
	}
	defer rows.Close()
	rawCols, err := rows.Columns()
	if err != nil {
		return nil, fmt.Errorf("read query columns: %w", err)
	}
	if len(rawCols) == 0 {
		return nil, newError(CodeInvalidSQL, "Query returned no columns to materialize")
	}
	colTypes, _ := rows.ColumnTypes()
	sanitizedCols, autoLabels, renameWarnings := sanitizeAndDeduplicateColumns(rawCols)
	sourceColHints := buildSourceColumnHints(opts.InputDatasets)
	const peekCap = 512
	trackers, sampleLimit, totalCount := make([]colTypeTracker, len(sanitizedCols)), posOr(opts.SampleLimit, maxSampleRows), 0
	scanDest, scanPtrs := makeScanBuffers(len(sanitizedCols))
	peekRows, responseRows, sampleRows := make([][]any, 0, min(peekCap, max(opts.MaxRows, 1))), make([]map[string]any, 0, min(opts.ResponseLimit, 64)), make([]map[string]any, 0, sampleLimit)
	wrapOr := func(err error, msg string) error {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(queryCtx.Err(), context.DeadlineExceeded) {
			return s.wrapQueryErr(queryCtx, err)
		}
		return fmt.Errorf("%s: %w", msg, err)
	}
	scanRow := func() ([]any, error) {
		if totalCount >= opts.MaxRows {
			return nil, buildMaterializeLimitError(opts)
		}
		if err := rows.Scan(scanPtrs...); err != nil {
			return nil, wrapOr(err, "scan materialized query row")
		}
		vals := make([]any, len(sanitizedCols))
		for i := range sanitizedCols {
			vals[i] = normalizeSQLiteScanValue(scanDest[i])
			trackers[i].observe(vals[i])
		}
		if len(responseRows) < opts.ResponseLimit {
			rec := make(map[string]any, len(sanitizedCols))
			for i, col := range sanitizedCols {
				rec[col] = vals[i]
			}
			responseRows = append(responseRows, rec)
		}
		if len(sampleRows) < sampleLimit {
			rec := make(map[string]any, len(sanitizedCols))
			for i, col := range sanitizedCols {
				rec[col] = truncateSampleVal(vals[i])
			}
			sampleRows = append(sampleRows, rec)
		}
		totalCount++
		return vals, nil
	}
	for len(peekRows) < peekCap && rows.Next() {
		vals, err := scanRow()
		if err != nil {
			return nil, err
		}
		peekRows = append(peekRows, vals)
	}
	if err := rows.Err(); err != nil {
		return nil, s.wrapQueryErr(queryCtx, err)
	}
	tableName := cmp.Or(upperTrim(opts.TableName), "QUERY_RESULT")
	meta, err := s.writeDatasetFile(queryCtx, tableName, buildInferredSchema(sanitizedCols, rawCols, autoLabels, trackers, colTypes, sourceColHints, false, nil, nil), func(id string, _ *sql.Tx, stmt *sql.Stmt) (*DatasetMetadata, error) {
		for _, vals := range peekRows {
			if _, err := stmt.ExecContext(queryCtx, vals...); err != nil {
				return nil, wrapOr(err, "insert materialized row")
			}
		}
		for rows.Next() {
			vals, err := scanRow()
			if err != nil {
				return nil, err
			}
			if _, err := stmt.ExecContext(queryCtx, vals...); err != nil {
				return nil, wrapOr(err, "insert materialized row")
			}
		}
		if err := rows.Err(); err != nil {
			return nil, s.wrapQueryErr(queryCtx, err)
		}
		sources, now := flattenDatasetSources(opts.InputDatasets), s.now().UTC()
		return &DatasetMetadata{id, strings.TrimSpace(opts.WorkspaceID), tableName, resolveDatasetTitle(opts.CustomTitle, sources, tableName), deriveDatasetEnv(opts.InputDatasets), buildInferredSchema(sanitizedCols, rawCols, autoLabels, trackers, colTypes, sourceColHints, true, opts.ColumnDescriptions, opts.ColumnLabels), []string{}, totalCount, 0, max(int64(0), s.now().Sub(opts.StartedAt).Milliseconds()), nil, sources, opts.QueryPlan, slices.Clone(opts.DerivedFrom), opts.DerivedKind, now, now, 0}, nil
	})
	if err != nil {
		return nil, err
	}
	return &materializeOutput{meta, sanitizedCols, append([]string{}, renameWarnings...), responseRows, sampleRows, totalCount > len(responseRows)}, nil
}

func buildInferredSchema(cols, rawCols, autoLabels []string, trackers []colTypeTracker, colTypes []*sql.ColumnType, hints map[string]ColumnSchema, includeMeta bool, descs, labels map[string]string) []ColumnSchema {
	schema := make([]ColumnSchema, len(cols))
	for i, name := range cols {
		dbType := ""
		if i < len(colTypes) && colTypes[i] != nil {
			dbType = colTypes[i].DatabaseTypeName()
		}
		upName := strings.ToUpper(name)
		hint, hasHint := hints[upName]
		sqType := inferColumnSQLiteType(trackers[i], dbType, hint, hasHint)
		cs := ColumnSchema{Name: name, SQLiteType: sqType}
		if hasHint && hint.SQLiteType == sqType {
			cs.SAPType, cs.Length = hint.SAPType, hint.Length
		}
		if includeMeta {
			cs.Description = cmp.Or(strings.TrimSpace(descs[upName]), map[bool]string{true: strings.TrimSpace(hint.Description)}[hasHint])
			rawLabel := ""
			if i < len(rawCols) {
				rawLabel = strings.TrimSpace(labels[upperTrim(rawCols[i])])
			}
			autoLabel := ""
			if i < len(autoLabels) {
				autoLabel = autoLabels[i]
			}
			cs.Label = cmp.Or(strings.TrimSpace(labels[upName]), rawLabel, autoLabel, map[bool]string{true: strings.TrimSpace(hint.Label)}[hasHint])
		}
		schema[i] = cs
	}
	return schema
}
func buildMaterializeLimitError(opts materializeOptions) error {
	maxSourceRows, totalSourceRows, srcDiag := 0, 0, []string(nil)
	for _, inp := range opts.InputDatasets {
		if inp.Meta == nil {
			continue
		}
		maxSourceRows, totalSourceRows = max(maxSourceRows, inp.Meta.RowCount), totalSourceRows+inp.Meta.RowCount
		label := map[bool]string{true: fmt.Sprintf("%s (%s)", inp.Alias, inp.Meta.TableName), false: inp.Meta.TableName}[inp.Alias != ""]
		srcDiag = append(srcDiag, fmt.Sprintf("%s=%d rows", label, inp.Meta.RowCount))
	}
	if opts.IsCrossJoin || (opts.IsJoinQuery && maxSourceRows > 0 && opts.MaxRows > max(maxSourceRows*10, totalSourceRows*5)) {
		return newError(CodeCartesianExplosion, "Cartesian explosion detected while materializing JOIN (exceeded maxRows=%d; inputs: %s). Add an explicit ON join condition, tighten WHERE filters, or aggregate with GROUP BY.", opts.MaxRows, strings.Join(srcDiag, ", "))
	}
	return newError(CodeMaterializeRowLimitExceeded, "Materialized result exceeded maxRows=%d rows. Add a WHERE filter, GROUP BY aggregation, or LIMIT clause to bound the result size.", opts.MaxRows)
}
func sanitizeAndDeduplicateColumns(rawCols []string) ([]string, []string, []string) {
	out, autoLabels, seen, warnings := make([]string, len(rawCols)), make([]string, len(rawCols)), make(map[string]struct{}, len(rawCols)), []string(nil)
	for i, raw := range rawCols {
		trimmed := strings.TrimSpace(raw)
		candidate := trimmed
		if !validColumnNameRe.MatchString(candidate) {
			cleaned := strings.ToLower(strings.Trim(nonIdentRunRe.ReplaceAllString(trimmed, "_"), "_"))
			if cleaned == "" {
				cleaned = fmt.Sprintf("col_%d", i+1)
			} else if isDigit(cleaned[0]) {
				cleaned = "col_" + cleaned
			}
			candidate = cleaned[:min(len(cleaned), 60)]
			if trimmed != "" && trimmed != candidate {
				autoLabels[i] = truncateUTF8(trimmed, maxColumnLabelRunes)
			}
		}
		_, dup := seen[strings.ToUpper(candidate)]
		out[i] = dedupUpperName(candidate, seen)
		if dup {
			warnings = append(warnings, fmt.Sprintf("Renamed duplicate column %q to %q.", raw, out[i]))
		}
	}
	return out, autoLabels, warnings
}
func normalizeColumnLabels(raw map[string]string) (map[string]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) > maxColumnLabelsCount {
		return nil, newError(CodeInvalidArguments, "columnLabels supports at most %d entries", maxColumnLabelsCount)
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if key, val := upperTrim(k), strings.TrimSpace(v); key != "" && val != "" {
			if utf8.RuneCountInString(val) > maxColumnLabelRunes {
				return nil, newError(CodeInvalidArguments, "columnLabels[%q] exceeds maximum length of %d characters", k, maxColumnLabelRunes)
			}
			out[key] = val
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}
func validateSingleLabel(label, contextName string) (string, error) {
	val := strings.TrimSpace(label)
	if val != "" && utf8.RuneCountInString(val) > maxColumnLabelRunes {
		return "", newError(CodeInvalidArguments, "%s label exceeds maximum length of %d characters", contextName, maxColumnLabelRunes)
	}
	return val, nil
}
func buildQueryPlanNodesFromInputs(inputs []inputDatasetInfo) []DatasetQueryPlanNode {
	nodes := make([]DatasetQueryPlanNode, 0, len(inputs))
	for _, inp := range inputs {
		if inp.Meta == nil {
			continue
		}
		node := DatasetQueryPlanNode{Alias: strings.TrimSpace(inp.Alias), Table: inp.Meta.TableName, Env: inp.Meta.Env, DatasetID: inp.Meta.DatasetID, RowCount: inp.Meta.RowCount, IndexCoverage: inp.Meta.IndexCoverage}
		if qp := inp.Meta.QueryPlan; qp != nil {
			if qp.Kind == "fetch" && len(qp.Nodes) == 1 {
				node.Where, node.InFilterSummary, node.IndexCoverage = qp.Nodes[0].Where, qp.Nodes[0].InFilterSummary, cmp.Or(node.IndexCoverage, qp.Nodes[0].IndexCoverage)
			} else {
				node.SubPlan = qp
			}
		}
		nodes = append(nodes, node)
	}
	return nodes
}
func parseSQLJoinEdges(cleanedSQL string, nodes []DatasetQueryPlanNode) (joins []DatasetQueryPlanJoin) {
	if len(nodes) < 2 {
		return nil
	}
	known := make(map[string]string, len(nodes)*2)
	for _, n := range nodes {
		a := cmp.Or(n.Alias, n.Table)
		if n.Alias != "" {
			known[strings.ToLower(n.Alias)] = a
		}
		if low := strings.ToLower(n.Table); low != "" && known[low] == "" {
			known[low] = a
		}
	}
	for rem := cleanedSQL; len(rem) > 0; {
		loc := sqlJoinClauseRe.FindStringSubmatchIndex(rem)
		if loc == nil {
			break
		}
		sub := func(i int) string {
			if loc[i*2] < 0 {
				return ""
			}
			return strings.TrimSpace(rem[loc[i*2]:loc[i*2+1]])
		}
		rawType, jType, rightAlias := strings.ToUpper(sub(1)), "inner", ""
		for _, k := range []string{"LEFT", "RIGHT", "FULL", "CROSS"} {
			if strings.HasPrefix(rawType, k) {
				jType = strings.ToLower(k)
				break
			}
		}
		for _, c := range []string{sub(4), sub(2), sub(3)} {
			if a := known[strings.ToLower(c)]; a != "" {
				rightAlias = a
				break
			}
		}
		if rightAlias != "" && jType == "cross" {
			if leftAlias := cmp.Or(nodes[0].Alias, nodes[0].Table); leftAlias != "" && !strings.EqualFold(leftAlias, rightAlias) {
				joins = append(joins, DatasetQueryPlanJoin{Type: "cross", LeftAlias: leftAlias, RightAlias: rightAlias})
			}
		} else if rightAlias != "" && sub(5) != "" {
			leftAlias, keys := "", []DatasetQueryPlanJoinKey(nil)
			for _, m := range sqlJoinKeyEqRe.FindAllStringSubmatch(sub(5), -1) {
				a1, c1, a2, c2 := known[strings.ToLower(m[1])], m[2], known[strings.ToLower(m[3])], m[4]
				if a1 == "" || a2 == "" {
					continue
				}
				if strings.EqualFold(a1, rightAlias) && !strings.EqualFold(a2, rightAlias) {
					a1, c1, a2, c2 = a2, c2, a1, c1
				}
				if strings.EqualFold(a2, rightAlias) && !strings.EqualFold(a1, rightAlias) {
					leftAlias = cmp.Or(leftAlias, a1)
					if strings.EqualFold(leftAlias, a1) {
						keys = append(keys, DatasetQueryPlanJoinKey{c1, c2})
					}
				}
			}
			if leftAlias != "" && len(keys) > 0 {
				joins = append(joins, DatasetQueryPlanJoin{jType, leftAlias, rightAlias, keys})
			}
		}
		nextOff := loc[7]
		if nextOff <= loc[0] {
			nextOff = loc[0] + 4
		}
		if nextOff <= 0 || nextOff >= len(rem) {
			break
		}
		rem = rem[nextOff:]
	}
	return
}
func buildSourceColumnHints(inputs []inputDatasetInfo) map[string]ColumnSchema {
	hints, ambiguous := map[string]ColumnSchema{}, map[string]bool{}
	for _, inp := range inputs {
		if inp.Meta == nil {
			continue
		}
		for _, col := range inp.Meta.Schema {
			key := strings.ToUpper(col.Name)
			if ambiguous[key] {
				continue
			}
			prev, exists := hints[key]
			if !exists {
				hints[key] = col
				continue
			}
			if prev.SAPType != col.SAPType || prev.SQLiteType != col.SQLiteType || prev.Length != col.Length {
				ambiguous[key] = true
				delete(hints, key)
				continue
			}
			prev.Description, prev.Label = cmp.Or(prev.Description, col.Description), cmp.Or(prev.Label, col.Label)
			hints[key] = prev
		}
	}
	return hints
}
func inferColumnSQLiteType(tr colTypeTracker, dbType string, hint ColumnSchema, hasHint bool) string {
	up := upperTrim(dbType)
	switch {
	case tr.hasText:
		return "TEXT"
	case tr.hasFloat:
		return "REAL"
	case tr.hasInt, strings.Contains(up, "INT"):
		return "INTEGER"
	case strings.Contains(up, "REAL"), strings.Contains(up, "FLOA"), strings.Contains(up, "DOUB"), strings.Contains(up, "DEC"), strings.Contains(up, "NUM"):
		return "REAL"
	case strings.Contains(up, "CHAR"), strings.Contains(up, "TEXT"), strings.Contains(up, "CLOB"):
		return "TEXT"
	case hasHint && (hint.SQLiteType == "INTEGER" || hint.SQLiteType == "REAL" || hint.SQLiteType == "TEXT"):
		return hint.SQLiteType
	default:
		return "TEXT"
	}
}
func flattenDatasetSources(inputs []inputDatasetInfo) []DatasetSource {
	out, seen := []DatasetSource{}, map[string]bool{}
	add := func(src DatasetSource) {
		if tbl := upperTrim(src.Table); tbl != "" {
			env, dsID := NormalizeEnv(src.Env), strings.TrimSpace(src.DatasetID)
			if key := tbl + "|" + env + "|" + dsID; !seen[key] {
				seen[key], out = true, append(out, DatasetSource{tbl, env, dsID, strings.TrimSpace(src.Alias)})
			}
		}
	}
	for _, inp := range inputs {
		if inp.Meta == nil {
			continue
		}
		if len(inp.Meta.Sources) > 0 {
			for _, nested := range inp.Meta.Sources {
				add(nested)
			}
		} else {
			add(DatasetSource{inp.Meta.TableName, inp.Meta.Env, inp.Meta.DatasetID, inp.Alias})
		}
	}
	return out
}
func resolveDatasetTitle(customTitle string, sources []DatasetSource, fallback string) string {
	if t := strings.TrimSpace(customTitle); t != "" {
		return t
	}
	var tables []string
	seen := map[string]bool{}
	for _, src := range sources {
		if tbl := upperTrim(src.Table); tbl != "" && !seen[tbl] {
			seen[tbl], tables = true, append(tables, tbl)
		}
	}
	if len(tables) > 0 {
		return strings.Join(tables, " ⋈ ")
	}
	return cmp.Or(strings.TrimSpace(fallback), "QUERY_RESULT")
}
func deriveDatasetEnv(inputs []inputDatasetInfo) string {
	ranks, best, bestRank := map[string]int{"PRD": 5, "UNKNOWN": 4, "TEST": 3, "DEV_DATA": 2, "SAND": 1, "DEV": 1}, "UNKNOWN", 0
	for _, inp := range inputs {
		if inp.Meta != nil {
			e := NormalizeEnv(inp.Meta.Env)
			if r := cmp.Or(ranks[e], 4); r > bestRank {
				best, bestRank = e, r
			}
		}
	}
	return best
}
func openSQLite(dsn string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dsn)
	if err == nil {
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	}
	return db, err
}
func openReadOnlySQLite(dbPath string) (*sql.DB, error) { return openSQLite(sqliteReadOnlyURI(dbPath)) }
func sqliteReadOnlyURI(absPath string) string {
	return (&url.URL{Scheme: "file", Path: filepath.ToSlash(absPath), RawQuery: "mode=ro"}).String()
}
func makeScanBuffers(n int) ([]any, []any) {
	dest, ptrs := make([]any, n), make([]any, n)
	for i := range dest {
		ptrs[i] = &dest[i]
	}
	return dest, ptrs
}
func execBoundedSelect(ctx context.Context, db *sql.DB, query string, args []any, limit int) ([]string, []map[string]any, bool, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, nil, false, err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return nil, nil, false, err
	}
	if columns == nil {
		columns = []string{}
	}
	rowsOut, truncated := make([]map[string]any, 0, min(limit, 64)), false
	scanDest, scanPtrs := makeScanBuffers(len(columns))
	for rows.Next() {
		if len(rowsOut) >= limit {
			truncated = true
			break
		}
		if err := rows.Scan(scanPtrs...); err != nil {
			return nil, nil, false, err
		}
		rec := make(map[string]any, len(columns))
		for i, col := range columns {
			rec[col] = normalizeSQLiteScanValue(scanDest[i])
		}
		rowsOut = append(rowsOut, rec)
	}
	return columns, rowsOut, truncated, rows.Err()
}
func normalizeSQLiteScanValue(v any) any {
	switch x := v.(type) {
	case nil:
		return nil
	case []byte:
		return string(x)
	case int64, float64, string, bool:
		return x
	default:
		return fmt.Sprint(x)
	}
}
func quoteSQLIdent(ident string) string { return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"` }
func quoteSQLString(val string) string  { return `'` + strings.ReplaceAll(val, `'`, `''`) + `'` }
func isPathInsideDir(dir, target string) bool {
	absDir, err1 := filepath.Abs(dir)
	absTarget, err2 := filepath.Abs(target)
	if err1 != nil || err2 != nil {
		return false
	}
	rel, err := filepath.Rel(absDir, absTarget)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}
func removeDatasetFiles(dbPath string) {
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		_ = os.Remove(dbPath + suffix)
	}
}
