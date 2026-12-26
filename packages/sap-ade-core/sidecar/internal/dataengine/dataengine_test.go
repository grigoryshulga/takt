package dataengine

import (
	"context"
	"encoding/base64"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/store"
)

type mockTableReader struct {
	mu                        sync.Mutex
	defs                      map[string]*TableDefinition
	dd12Rows, dd17Rows        map[string][]map[string]string
	dd09Rows, tableData       map[string][]map[string]string
	dataHandler               func(ctx context.Context, req TableDataRequest) (*TableDataResult, error)
	dd12Err, dd17Err, dd09Err error
	defCalls                  int
	dataRequests              []TableDataRequest
}

func newMockTableReader() *mockTableReader {
	return &mockTableReader{
		defs: make(map[string]*TableDefinition), dd12Rows: make(map[string][]map[string]string),
		dd17Rows: make(map[string][]map[string]string), dd09Rows: make(map[string][]map[string]string),
		tableData: make(map[string][]map[string]string),
	}
}

func (m *mockTableReader) ReadTableDefinition(_ context.Context, table string) (*TableDefinition, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.defCalls++
	if def, ok := m.defs[strings.ToUpper(table)]; ok {
		return def, nil
	}
	return nil, fmt.Errorf("table %s not found", table)
}

func (m *mockTableReader) ReadTableData(ctx context.Context, req TableDataRequest) (*TableDataResult, error) {
	m.mu.Lock()
	m.dataRequests = append(m.dataRequests, req)
	t, dd12Err, dd17Err, dd09Err, handler := strings.ToUpper(req.Table), m.dd12Err, m.dd17Err, m.dd09Err, m.dataHandler
	m.mu.Unlock()

	metaTable := func(err error, rowsMap map[string][]map[string]string) (*TableDataResult, error) {
		if err != nil {
			return nil, err
		}
		target := ""
		if _, after, ok := strings.Cut(req.Where, "'"); ok {
			if before, _, ok2 := strings.Cut(after, "'"); ok2 {
				target = strings.ToUpper(before)
			}
		}
		m.mu.Lock()
		rows := rowsMap[target]
		m.mu.Unlock()
		return &TableDataResult{Name: t, Fields: req.Fields, Rows: rows}, nil
	}
	switch t {
	case "DD12L":
		return metaTable(dd12Err, m.dd12Rows)
	case "DD17S":
		return metaTable(dd17Err, m.dd17Rows)
	case "DD09L":
		return metaTable(dd09Err, m.dd09Rows)
	}
	if handler != nil {
		return handler(ctx, req)
	}
	m.mu.Lock()
	rows := m.tableData[t]
	m.mu.Unlock()
	out := make([]map[string]string, 0, len(rows))
	for _, r := range rows {
		cp := make(map[string]string, len(req.Fields))
		for _, f := range req.Fields {
			cp[f] = r[f]
		}
		out = append(out, cp)
	}
	return &TableDataResult{Name: t, Fields: req.Fields, Rows: out}, nil
}

func col(name, sapType string, length int, key ...bool) ColumnSchema {
	return ColumnSchema{Name: name, SAPType: sapType, SQLiteType: MapDDICToSQLiteType(sapType), Length: length, Key: len(key) > 0 && key[0]}
}

func mustCreateDS(t *testing.T, s *DatasetStore, ws, table, env string, cols []ColumnSchema, pk []string, rows []map[string]string) *DatasetMetadata {
	t.Helper()
	meta, err := s.CreateDataset(context.Background(), CreateDatasetInput{WorkspaceID: ws, TableName: table, Env: env, Columns: cols, PrimaryKey: pk, Rows: rows})
	if err != nil {
		t.Fatalf("CreateDataset %s: %v", table, err)
	}
	return meta
}

func assertErrCode(t *testing.T, err error, wantCode string) {
	t.Helper()
	var de *Error
	if !errors.As(err, &de) || de.Code != wantCode {
		t.Fatalf("expected error code %s, got %v", wantCode, err)
	}
}

func sampleVBAPReader() *mockTableReader {
	r := newMockTableReader()
	r.defs["VBAP"] = &TableDefinition{
		Name: "VBAP",
		Fields: []FieldDef{
			{1, "MANDT", "CLNT", 3, 0, "", "", "", true}, {2, "VBELN", "CHAR", 10, 0, "", "", "", true},
			{3, "POSNR", "NUMC", 6, 0, "", "", "", true}, {4, "MATNR", "CHAR", 18, 0, "", "", "", false},
			{5, "WERKS", "CHAR", 4, 0, "", "", "", false}, {6, "ARKTX", "CHAR", 40, 0, "", "", "", false},
			{7, "NETWR", "CURR", 15, 2, "", "", "", false}, {8, "KWMENG", "QUAN", 15, 3, "", "", "", false},
			{9, "ERDAT", "DATS", 8, 0, "", "", "", false}, {10, "VGBEL", "CHAR", 10, 0, "", "", "", false},
			{11, "VGPOS", "NUMC", 6, 0, "", "", "", false}, {12, "SEQNO", "INT4", 10, 0, "", "", "", false},
		},
	}
	r.dd12Rows["VBAP"] = []map[string]string{
		{"SQLTAB": "VBAP", "INDEXNAME": "Z01", "AS4LOCAL": "A", "UNIQUEFLAG": "", "DBINDEX": "VBAP~Z01"},
		{"SQLTAB": "VBAP", "INDEXNAME": "Z04", "AS4LOCAL": "A", "UNIQUEFLAG": "", "DBINDEX": ""},
	}
	r.dd17Rows["VBAP"] = []map[string]string{
		{"SQLTAB": "VBAP", "INDEXNAME": "Z01", "POSITION": "0003", "FIELDNAME": "VGPOS"},
		{"SQLTAB": "VBAP", "INDEXNAME": "Z01", "POSITION": "0001", "FIELDNAME": "MANDT"},
		{"SQLTAB": "VBAP", "INDEXNAME": "Z01", "POSITION": "0002", "FIELDNAME": "VGBEL"},
		{"SQLTAB": "VBAP", "INDEXNAME": "Z04", "POSITION": "0001", "FIELDNAME": "MANDT"},
		{"SQLTAB": "VBAP", "INDEXNAME": "Z04", "POSITION": "0002", "FIELDNAME": "WERKS"},
	}
	r.dd09Rows["VBAP"] = []map[string]string{{"TABNAME": "VBAP", "AS4LOCAL": "A", "TABART": "APPL1", "TABKAT": "6"}}
	return r
}

func TestUnknownEnvForbidsSilentDevFallback(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ raw, want string }{
		{"DEV", "DEV"}, {"dev", "DEV"}, {"DEV_DATA", "DEV_DATA"}, {"dev_data", "DEV_DATA"},
		{"TEST", "TEST"}, {"QAS", "TEST"}, {"PRD", "PRD"}, {"PROD", "PRD"},
		{"", "UNKNOWN"}, {"   ", "UNKNOWN"}, {"UNKNOWN", "UNKNOWN"}, {"STAGING", "UNKNOWN"}, {"FOO", "UNKNOWN"},
	} {
		if got := NormalizeEnv(tc.raw); got != tc.want {
			t.Errorf("NormalizeEnv(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
	for _, tc := range []struct {
		envs []string
		want string
	}{
		{nil, "UNKNOWN"}, {[]string{"DEV", ""}, "UNKNOWN"}, {[]string{"UNKNOWN", "PRD"}, "PRD"},
		{[]string{"DEV", "DEV_DATA"}, "DEV_DATA"}, {[]string{"DEV_DATA", "TEST"}, "TEST"},
	} {
		var inps []inputDatasetInfo
		for _, e := range tc.envs {
			inps = append(inps, inputDatasetInfo{Meta: &DatasetMetadata{Env: e}})
		}
		if got := deriveDatasetEnv(inps); got != tc.want {
			t.Fatalf("deriveDatasetEnv(%v) = %q, want %q", tc.envs, got, tc.want)
		}
	}
	eng := NewEngine(Options{StateDir: t.TempDir()})
	defer eng.Close()
	for _, env := range []string{"", "UNKNOWN", "STAGING"} {
		_, fErr := eng.Fetch(context.Background(), nil, env, "ws-1", "scope-1", FetchRequest{Table: "MARA"})
		assertErrCode(t, fErr, CodeLandscapeEnvUnknown)
		_, bErr := eng.Benchmark(context.Background(), nil, env, "ws-1", "scope-1", BenchmarkRequest{
			Table: "MARA", Variants: []BenchmarkVariantInput{{Name: "v1", Where: "MATNR = '1'"}, {Name: "v2", Where: "MATNR = '2'"}},
		})
		assertErrCode(t, bErr, CodeLandscapeEnvUnknown)
	}
}

func TestIndexAnalyzerCoverageDBIndexCachingAndFallback(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	kv, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("open kv: %v", err)
	}
	defer kv.Close()

	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	analyzer, reader := NewIndexAnalyzer(kv, 24*time.Hour, func() time.Time { return now }), sampleVBAPReader()

	_, covPK, err := analyzer.Analyze(ctx, reader, "prof1:TEST", "VBAP", "VBELN = '0000100001'", false)
	if err != nil || covPK.Status != CoveragePrimaryKey || !covPK.LargeTable || covPK.SizeCategory != 6 || len(covPK.AllIndexes) != 3 {
		t.Fatalf("unexpected PK coverage: cov=%+v err=%v", covPK, err)
	}
	if covPK.MatchedIndex == nil || covPK.MatchedIndex.Name != "PRIMARY" || strings.Join(covPK.MatchedIndex.MatchedFields, ",") != "VBELN" {
		t.Fatalf("unexpected matchedIndex: %+v", covPK.MatchedIndex)
	}
	for _, idx := range covPK.AllIndexes {
		if idx.Name == "Z01" && (!idx.CreatedInDB || strings.Join(idx.Fields, ",") != "MANDT,VGBEL,VGPOS") {
			t.Fatalf("Z01 mismatch: %+v", idx)
		}
		if idx.Name == "Z04" && idx.CreatedInDB {
			t.Fatalf("Z04 with empty DBINDEX must have createdInDb=false")
		}
	}

	defBefore := reader.defCalls
	for _, tc := range []struct {
		where, wantDBIdx, antiSub string
		wantStatus                IndexCoverageStatus
		minAnti                   int
		refresh                   bool
	}{
		{"VGBEL = '0080000001' AND VGPOS = '000010'", "VBAP~Z01", "", CoverageSecondaryIndex, 0, false},
		{"VBELN = '0000100001'", "VBAP~0", "", CoveragePrimaryKey, 0, true},
		{"WERKS = '1000'", "", "DBINDEX", CoverageFullTableScan, 1, false},
		{"VBELN > '0000100000' AND POSNR = '000010'", "", "", CoveragePartialIndex, 0, false},
		{"MATNR LIKE '%BOLT%' AND WERKS <> '9999'", "", "", CoverageFullTableScan, 2, false},
		{"VBELN = '0000100001' OR VGBEL = '0080000001'", "", "", CoverageFullTableScan, 1, false},
	} {
		_, cov, err := analyzer.Analyze(ctx, reader, "prof1:TEST", "VBAP", tc.where, tc.refresh)
		if err != nil || cov.Status != tc.wantStatus || len(cov.AntiPatterns) < tc.minAnti {
			t.Fatalf("where=%q: status=%q anti=%v err=%v", tc.where, cov.Status, cov.AntiPatterns, err)
		}
		if tc.wantDBIdx != "" && (cov.MatchedIndex == nil || cov.MatchedIndex.DBIndex != tc.wantDBIdx) {
			t.Fatalf("where=%q: matchedIndex=%+v want DBIndex=%q", tc.where, cov.MatchedIndex, tc.wantDBIdx)
		}
		if tc.antiSub != "" && !strings.Contains(strings.Join(cov.AntiPatterns, " "), tc.antiSub) {
			t.Fatalf("where=%q: expected %q in %v", tc.where, tc.antiSub, cov.AntiPatterns)
		}
	}
	if reader.defCalls != defBefore+1 {
		t.Fatalf("cache/refresh mismatch: defCalls=%d want %d", reader.defCalls, defBefore+1)
	}

	fbReader := sampleVBAPReader()
	fbReader.dd12Err, fbReader.dd09Err = errors.New("no DD12L"), errors.New("no DD09L")
	metaFB, covFB, err := analyzer.Analyze(ctx, fbReader, "prof2:PRD", "VBAP", "VBELN = '0000100001'", true)
	if err != nil || !metaFB.TabkatUnknown || covFB.Status != CoveragePrimaryKey || len(covFB.Warnings) == 0 {
		t.Fatalf("fallback failed: meta=%+v cov=%+v err=%v", metaFB, covFB, err)
	}
}

func TestDatasetStoreTypingQueryJoinSecurityAndEviction(t *testing.T) {
	t.Parallel()
	ctx, stateDir, now := context.Background(), t.TempDir(), time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	dsStore := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, TTL: 2 * time.Hour, MaxDatasets: 3, Now: func() time.Time { return now }})
	defer dsStore.Close()

	vbakMeta := mustCreateDS(t, dsStore, "ws-1", "VBAK", "TEST",
		[]ColumnSchema{col("VBELN", "CHAR", 10, true), col("ERDAT", "DATS", 8), col("NETWR", "CURR", 15), col("SEQNO", "INT4", 10)},
		[]string{"VBELN"},
		[]map[string]string{
			{"VBELN": "0000100001", "ERDAT": "20261201", "NETWR": " 1250.50 ", "SEQNO": "10"},
			{"VBELN": "0000100002", "ERDAT": "20261202", "NETWR": "340.25-", "SEQNO": "20-"},
		})
	if runtime.GOOS != "windows" {
		if fi, err := os.Stat(filepath.Join(stateDir, "datasets", vbakMeta.DatasetID+".sqlite")); err != nil || fi.Mode().Perm() != 0o600 {
			t.Fatalf("expected 0600 file perm, got fi=%v err=%v", fi, err)
		}
	}

	qRes, err := dsStore.Query(ctx, "ws-1", QueryRequest{DatasetID: vbakMeta.DatasetID, SQL: `SELECT VBELN, ERDAT, NETWR, SEQNO FROM VBAK ORDER BY VBELN ASC`})
	if err != nil || qRes.RowCount != 2 || qRes.Rows[0]["VBELN"] != "0000100001" || qRes.Rows[0]["ERDAT"] != "20261201" ||
		qRes.Rows[1]["NETWR"] != float64(-340.25) || qRes.Rows[1]["SEQNO"] != int64(-20) {
		t.Fatalf("typing/normalization failed: res=%+v err=%v", qRes, err)
	}

	vbapMeta := mustCreateDS(t, dsStore, "ws-1", "VBAP", "TEST",
		[]ColumnSchema{col("VBELN", "CHAR", 10, true), col("POSNR", "NUMC", 6, true), col("WERKS", "CHAR", 4), col("NETWR", "CURR", 15)},
		[]string{"VBELN", "POSNR"},
		[]map[string]string{
			{"VBELN": "0000100001", "POSNR": "000010", "WERKS": "1000", "NETWR": "700.00"},
			{"VBELN": "0000100001", "POSNR": "000020", "WERKS": "1000", "NETWR": "550.50"},
			{"VBELN": "0000100002", "POSNR": "000010", "WERKS": "2000", "NETWR": "340.25-"},
		})
	joinRes, err := dsStore.Query(ctx, "ws-1", QueryRequest{
		Datasets: []QueryDatasetRef{{Alias: "hdr", DatasetID: vbakMeta.DatasetID}, {Alias: "itm", DatasetID: vbapMeta.DatasetID}},
		SQL:      `WITH summary AS (SELECT h.VBELN, i.WERKS, COUNT(*) AS item_cnt, SUM(i.NETWR) AS total_netwr FROM hdr.VBAK h JOIN itm.VBAP i ON h.VBELN = i.VBELN GROUP BY h.VBELN, i.WERKS) SELECT * FROM summary ORDER BY VBELN ASC`,
	})
	if err != nil || joinRes.RowCount != 2 || joinRes.Rows[0]["total_netwr"] != float64(1250.5) {
		t.Fatalf("JOIN failed: res=%+v err=%v", joinRes, err)
	}
	if _, err := dsStore.Query(ctx, "ws-2", QueryRequest{DatasetID: vbakMeta.DatasetID, SQL: "SELECT * FROM VBAK"}); err == nil {
		t.Fatalf("expected cross-workspace query denied")
	}
	for _, bad := range []string{
		"DELETE FROM VBAK", "DROP TABLE VBAK", "INSERT INTO VBAK VALUES ('1','2',3,4)", "UPDATE VBAK SET VBELN='x'",
		"PRAGMA table_info(VBAK)", "ATTACH DATABASE ':memory:' AS evil", "SELECT * FROM VBAK; DROP TABLE VBAK",
		"WITH x AS (SELECT 1) DELETE FROM VBAK", "SELECT * FROM VBAK /* unclosed",
	} {
		if _, err := dsStore.Query(ctx, "ws-1", QueryRequest{DatasetID: vbakMeta.DatasetID, SQL: bad}); err == nil {
			t.Errorf("expected forbidden SQL %q to fail", bad)
		}
	}

	d3 := mustCreateDS(t, dsStore, "ws-1", "T001", "DEV", []ColumnSchema{col("BUKRS", "CHAR", 4)}, nil, []map[string]string{{"BUKRS": "1000"}})
	now = now.Add(5 * time.Minute)
	_, _, _ = dsStore.GetMetadata("ws-1", vbakMeta.DatasetID)
	now = now.Add(time.Minute)
	_, _, _ = dsStore.GetMetadata("ws-1", d3.DatasetID)
	now = now.Add(time.Minute)
	mustCreateDS(t, dsStore, "ws-1", "T001W", "DEV", []ColumnSchema{col("WERKS", "CHAR", 4)}, nil, []map[string]string{{"WERKS": "1000"}})
	if dsStore.Count() != 3 {
		t.Fatalf("LRU count = %d, want 3", dsStore.Count())
	}
	if _, _, err := dsStore.GetMetadata("ws-1", vbapMeta.DatasetID); err == nil {
		t.Fatalf("expected LRU-evicted vbapMeta")
	}
	reloaded := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, TTL: 2 * time.Hour, Now: func() time.Time { return now }})
	if reloaded.Count() != 3 {
		t.Fatalf("reloaded count = %d, want 3", reloaded.Count())
	}
	now = now.Add(3 * time.Hour)
	if _, _, err := dsStore.GetMetadata("ws-1", vbakMeta.DatasetID); err == nil {
		t.Fatalf("expected expired dataset")
	}
}

func TestFetchGuardrailsSTRGWideFieldsAndEnvPolicies(t *testing.T) {
	t.Parallel()
	ctx, eng := context.Background(), NewEngine(Options{StateDir: t.TempDir()})
	defer eng.Close()

	strgReader := newMockTableReader()
	strgReader.defs["ZDEEP"] = &TableDefinition{Name: "ZDEEP", Fields: []FieldDef{
		{1, "MANDT", "CLNT", 3, 0, "", "", "", true}, {2, "OBJID", "CHAR", 10, 0, "", "", "", true}, {3, "PAYLOAD", "STRG", 0, 0, "", "", "", false},
	}}
	wideReader := newMockTableReader()
	wideReader.defs["STXL"] = &TableDefinition{Name: "STXL", Fields: []FieldDef{
		{1, "MANDT", "CLNT", 3, 0, "", "", "", true}, {2, "TDNAME", "CHAR", 70, 0, "", "", "", true}, {3, "CLUSTD", "LRAW", 7902, 0, "", "", "", false},
	}}
	wideReader.tableData["STXL"] = []map[string]string{{"MANDT": "100", "TDNAME": "DOC1"}}
	vbapReader := sampleVBAPReader()
	vbapReader.tableData["VBAP"] = []map[string]string{{"VBELN": "0000100001", "POSNR": "000010"}}

	for _, tc := range []struct {
		name, env, scope, wantErr, wantWarn string
		reader                              TableReader
		req                                 FetchRequest
		wantCols                            int
	}{
		{"STRG deny", "DEV", "dev", CodeDeepTableUnsupported, "", strgReader, FetchRequest{Table: "ZDEEP", Fields: []string{"OBJID"}, Where: "OBJID = '1'"}, 0},
		{"LRAW explicit deny", "DEV", "dev", CodeFieldTooWide, "", wideReader, FetchRequest{Table: "STXL", Fields: []string{"TDNAME", "CLUSTD"}, Where: "TDNAME = 'DOC1'"}, 0},
		{"LRAW auto exclude", "DEV", "dev", "", "CLUSTD", wideReader, FetchRequest{Table: "STXL", Where: "TDNAME = 'DOC1'"}, 2},
		{"PRD unindexed", "PRD", "prd", CodeUnindexedScanDenied, "", vbapReader, FetchRequest{Table: "VBAP", Where: "WERKS = '1000'"}, 0},
		{"PRD >500", "PRD", "prd", CodePRDRowLimitExceeded, "", vbapReader, FetchRequest{Table: "VBAP", Where: "VBELN = '0000100001'", MaxRows: 600}, 0},
		{"PRD indexed ok", "PRD", "prd", "", "", vbapReader, FetchRequest{Table: "VBAP", Fields: []string{"VBELN", "POSNR"}, Where: "VBELN = '0000100001'", MaxRows: 100}, 2},
		{"TEST full >100", "TEST", "test", CodeUnindexedScanDenied, "", vbapReader, FetchRequest{Table: "VBAP", Where: "WERKS = '1000'", MaxRows: 200}, 0},
		{"TEST full <=100", "TEST", "test", "", "", vbapReader, FetchRequest{Table: "VBAP", Fields: []string{"VBELN", "POSNR"}, Where: "WERKS = '1000'", MaxRows: 50}, 2},
		{"DEV full cap", "DEV", "dev", "", "capped at maxRows=500", vbapReader, FetchRequest{Table: "VBAP", Fields: []string{"VBELN", "POSNR"}, Where: "WERKS = '1000'", MaxRows: 2000}, 2},
	} {
		res, err := eng.Fetch(ctx, tc.reader, tc.env, "ws-1", tc.scope, tc.req)
		if tc.wantErr != "" {
			assertErrCode(t, err, tc.wantErr)
			continue
		}
		if err != nil || res.RowCount != 1 || (tc.wantCols > 0 && len(res.Columns) != tc.wantCols) {
			t.Fatalf("%s: unexpected res=%+v err=%v", tc.name, res, err)
		}
		if tc.wantWarn != "" && !strings.Contains(strings.Join(res.Warnings, " "), tc.wantWarn) {
			t.Fatalf("%s: expected warning %q in %v", tc.name, tc.wantWarn, res.Warnings)
		}
	}
}

func TestFetchVerticalSplitFieldOrderingINChunkingKeysetAnd8KiBBudget(t *testing.T) {
	t.Parallel()
	ctx, eng := context.Background(), NewEngine(Options{StateDir: t.TempDir()})
	defer eng.Close()

	wideReader := newMockTableReader()
	wideReader.defs["ZWIDE"] = &TableDefinition{Name: "ZWIDE", Fields: []FieldDef{
		{1, "MANDT", "CLNT", 3, 0, "", "", "", true}, {2, "DOCID", "CHAR", 10, 0, "", "", "", true},
		{3, "TEXT1", "CHAR", 200, 0, "", "", "", false}, {4, "CODE1", "CHAR", 20, 0, "", "", "", false},
		{5, "TEXT2", "CHAR", 200, 0, "", "", "", false}, {6, "TEXT3", "CHAR", 200, 0, "", "", "", false},
	}}
	wideReader.dd09Rows["ZWIDE"] = []map[string]string{{"TABNAME": "ZWIDE", "AS4LOCAL": "A", "TABKAT": "2"}}
	wideReader.tableData["ZWIDE"] = []map[string]string{{
		"MANDT": "100", "DOCID": "0000000001", "TEXT1": strings.Repeat("A", 180), "CODE1": "C01",
		"TEXT2": strings.Repeat("B", 180), "TEXT3": strings.Repeat("C", 180),
	}}
	splitRes, err := eng.Fetch(ctx, wideReader, "TEST", "ws-1", "test", FetchRequest{
		Table: "ZWIDE", Fields: []string{"DOCID", "TEXT1", "CODE1", "TEXT2", "TEXT3"}, Where: "DOCID = '0000000001'",
	})
	if err != nil || splitRes.VerticalChunks < 2 || splitRes.Columns[1].Name != "TEXT1" || splitRes.Columns[2].Name != "CODE1" {
		t.Fatalf("vertical split failed: res=%+v err=%v", splitRes, err)
	}
	dataReqs := 0
	for _, req := range wideReader.dataRequests {
		if req.Table != "ZWIDE" {
			continue
		}
		dataReqs++
		if !strings.HasPrefix(req.Fields[len(req.Fields)-1], "TEXT") {
			t.Errorf("widest CHAR not last: %v", req.Fields)
		}
		if !strings.Contains(strings.Join(req.Fields, ","), "DOCID") {
			t.Errorf("packet missing PK DOCID: %v", req.Fields)
		}
	}
	if dataReqs != splitRes.VerticalChunks {
		t.Fatalf("expected %d ZWIDE RFC calls, got %d", splitRes.VerticalChunks, dataReqs)
	}
	mergedQ, err := eng.Query(ctx, "ws-1", QueryRequest{DatasetID: splitRes.DatasetID, SQL: "SELECT DOCID, CODE1, LENGTH(TEXT1) AS l1, LENGTH(TEXT2) AS l2, LENGTH(TEXT3) AS l3 FROM ZWIDE"})
	if err != nil || mergedQ.RowCount != 1 || mergedQ.Rows[0]["l3"] != int64(180) {
		t.Fatalf("vertical merge failed: res=%+v err=%v", mergedQ, err)
	}

	inReader := sampleVBAPReader()
	quotedIn := make([]string, 220)
	for i := range quotedIn {
		quotedIn[i] = fmt.Sprintf("'000010%04d'", i)
	}
	inReader.dataHandler = func(_ context.Context, req TableDataRequest) (*TableDataResult, error) {
		if len(req.Where) > MaxRFCWhereChars {
			return nil, fmt.Errorf("WHERE exceeded 2048: %d", len(req.Where))
		}
		lines, lErr := FormatOptionsLines(req.Where)
		if lErr != nil {
			return nil, lErr
		}
		for _, ln := range lines {
			if len(ln) > MaxRFCOptionsLineChars {
				return nil, fmt.Errorf("OPTIONS line > 72: %d", len(ln))
			}
		}
		return &TableDataResult{Name: "VBAP", Fields: req.Fields, Rows: []map[string]string{{"VBELN": fmt.Sprintf("CHUNK_%d", len(req.Where)), "POSNR": "000010"}}}, nil
	}
	inRes, err := eng.Fetch(ctx, inReader, "TEST", "ws-1", "test", FetchRequest{
		Table: "VBAP", Fields: []string{"VBELN", "POSNR"}, Where: "VBELN IN (" + strings.Join(quotedIn, ", ") + ")", MaxRows: 500,
	})
	if err != nil || inRes.InChunks < 2 {
		t.Fatalf("inline IN chunking failed: res=%+v err=%v", inRes, err)
	}

	allData := make([]map[string]string, 1200)
	for i := range allData {
		allData[i] = map[string]string{"MANDT": "100", "VBELN": fmt.Sprintf("%010d", i/10+1), "POSNR": fmt.Sprintf("%06d", (i%10+1)*10), "ARKTX": strings.Repeat("Long description text ", 5)}
	}
	ksReader := sampleVBAPReader()
	ksReader.dataHandler = func(_ context.Context, req TableDataRequest) (*TableDataResult, error) {
		var out []map[string]string
		var minV, minP string
		if strings.Contains(req.Where, "POSNR >") {
			if _, after, ok := strings.Cut(req.Where, "VBELN = '"); ok {
				minV, _, _ = strings.Cut(after, "'")
			}
			if _, after, ok := strings.Cut(req.Where, "POSNR > '"); ok {
				minP, _, _ = strings.Cut(after, "'")
			}
		}
		for _, r := range allData {
			if minV != "" && (r["VBELN"] < minV || (r["VBELN"] == minV && r["POSNR"] <= minP)) {
				continue
			}
			if out = append(out, r); len(out) >= req.MaxRows {
				break
			}
		}
		return &TableDataResult{Name: "VBAP", Fields: req.Fields, Rows: out}, nil
	}
	ksRes, err := eng.Fetch(ctx, ksReader, "TEST", "ws-1", "test", FetchRequest{
		Table: "VBAP", Fields: []string{"VBELN", "POSNR", "ARKTX"}, Where: "VBELN >= '0000000001'", MaxRows: 1200,
	})
	if err != nil || ksRes.RowCount != 1200 || ksRes.RFCCalls != 3 {
		t.Fatalf("keyset pagination failed: res=%+v err=%v", ksRes, err)
	}
	if rawJSON, err := json.Marshal(ksRes); err != nil || len(rawJSON) > maxFetchResponseByte {
		t.Fatalf("FetchResult JSON size=%d err=%v (limit %d)", len(rawJSON), err, maxFetchResponseByte)
	}
}

func TestBenchmarkPRDForbiddenStatsWinnerAndRerun(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	var clockMu sync.Mutex
	fakeNow := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	eng := NewEngine(Options{StateDir: t.TempDir(), Now: func() time.Time { clockMu.Lock(); defer clockMu.Unlock(); return fakeNow }})
	defer eng.Close()

	reader := sampleVBAPReader()
	reader.dataHandler = func(_ context.Context, req TableDataRequest) (*TableDataResult, error) {
		clockMu.Lock()
		if strings.Contains(req.Where, "WERKS") {
			fakeNow = fakeNow.Add(8 * time.Millisecond)
		} else {
			fakeNow = fakeNow.Add(1 * time.Millisecond)
		}
		clockMu.Unlock()
		return &TableDataResult{Name: "VBAP", Fields: req.Fields, Rows: []map[string]string{{"VBELN": "0000100001", "POSNR": "000010"}}}, nil
	}

	_, err := eng.Benchmark(ctx, reader, "PRD", "ws-1", "prd", BenchmarkRequest{
		Table: "VBAP", Variants: []BenchmarkVariantInput{{Name: "u", Where: "WERKS = '1000'"}, {Name: "p", Where: "VBELN = '0000100001'"}},
	})
	assertErrCode(t, err, CodeBenchmarkPRDForbidden)

	bmRes, err := eng.Benchmark(ctx, reader, "TEST", "ws-1", "test", BenchmarkRequest{
		Table: "VBAP", MaxRows: 50, Runs: 3,
		Variants: []BenchmarkVariantInput{
			{Name: "full_scan", Where: "WERKS = '1000'", Fields: []string{"VBELN", "POSNR"}},
			{Name: "pk_lookup", Where: "VBELN = '0000100001'", Fields: []string{"VBELN", "POSNR"}},
		},
	})
	if err != nil || !benchmarkIDRe.MatchString(bmRes.BenchmarkID) || bmRes.Winner != "pk_lookup" ||
		bmRes.Variants[0].P50Ms != 8.0 || bmRes.Variants[1].P50Ms != 1.0 || bmRes.Variants[1].Speedup != 8.0 ||
		bmRes.Variants[0].RFCCalls != 3 || bmRes.Variants[1].RFCCalls != 3 {
		t.Fatalf("unexpected benchmark result: %+v err=%v", bmRes, err)
	}
}

func TestUIOpsPageAggregateAndExport(t *testing.T) {
	t.Parallel()
	ctx, eng := context.Background(), NewEngine(Options{StateDir: t.TempDir()})
	defer eng.Close()

	meta := mustCreateDS(t, eng.Datasets(), "ws-1", "VBAP", "TEST",
		[]ColumnSchema{col("VBELN", "CHAR", 10, true), col("POSNR", "NUMC", 6, true), col("WERKS", "CHAR", 4), col("ARKTX", "CHAR", 40), col("NETWR", "CURR", 15)},
		[]string{"VBELN", "POSNR"},
		[]map[string]string{
			{"VBELN": "0000100001", "POSNR": "000010", "WERKS": "1000", "ARKTX": "Steel Bolt", "NETWR": "100.50"},
			{"VBELN": "0000100001", "POSNR": "000020", "WERKS": "1000", "ARKTX": "Steel Nut", "NETWR": "50.00"},
			{"VBELN": "0000100002", "POSNR": "000010", "WERKS": "2000", "ARKTX": "Copper Wire", "NETWR": "250.00"},
			{"VBELN": "0000100003", "POSNR": "000010", "WERKS": "2000", "ARKTX": "", "NETWR": "10.00-"},
		})

	page, err := eng.PageDataset(ctx, "ws-1", DatasetPageRequest{
		DatasetID: meta.DatasetID, SortBy: "NETWR", SortDir: "desc", Limit: 1,
		Filters: []UIFilter{{Field: "NETWR", Op: "gte", Value: 50}, {Field: "ARKTX", Op: "contains", Value: "steel"}},
	})
	if err != nil || page.TotalRows != 4 || page.TotalFiltered != 2 || len(page.Rows) != 1 || page.Rows[0]["ARKTX"] != "Steel Bolt" {
		t.Fatalf("unexpected page: %+v err=%v", page, err)
	}
	nullPage, err := eng.PageDataset(ctx, "ws-1", DatasetPageRequest{DatasetID: meta.DatasetID, Filters: []UIFilter{{Field: "ARKTX", Op: "is_null"}}})
	if err != nil || nullPage.TotalFiltered != 1 || nullPage.Rows[0]["VBELN"] != "0000100003" {
		t.Fatalf("is_null failed: %+v err=%v", nullPage, err)
	}

	agg, err := eng.AggregateDataset(ctx, "ws-1", DatasetAggregateRequest{
		DatasetID: meta.DatasetID, GroupBy: []string{"WERKS"}, SortBy: "net_sum", SortDir: "desc", Limit: 10,
		Metrics: []AggregateMetric{
			{Op: "count", Alias: "rows_cnt"}, {Field: "VBELN", Op: "count_distinct", Alias: "orders_cnt"},
			{Field: "NETWR", Op: "sum", Alias: "net_sum"}, {Field: "NETWR", Op: "min", Alias: "net_min"}, {Field: "NETWR", Op: "max", Alias: "net_max"},
		},
	})
	if err != nil || agg.TotalGroups != 2 || agg.Groups[0]["WERKS"] != "2000" || agg.Groups[0]["net_sum"] != float64(240) {
		t.Fatalf("unexpected aggregate: %+v err=%v", agg, err)
	}

	for _, format := range []string{"csv", "tsv", "json"} {
		exp, err := eng.ExportDataset(ctx, "ws-1", DatasetExportRequest{DatasetID: meta.DatasetID, Format: format, SortBy: "VBELN", SortDir: "asc"})
		if err != nil {
			t.Fatalf("ExportDataset(%s): %v", format, err)
		}
		raw, err := base64.StdEncoding.DecodeString(exp.ContentBase64)
		if err != nil || exp.RowCount != 4 || exp.Truncated || len(raw) != exp.ByteSize {
			t.Fatalf("unexpected export(%s): %+v err=%v", format, exp, err)
		}
		if format == "csv" {
			if recs, err := csv.NewReader(strings.NewReader(string(raw))).ReadAll(); err != nil || len(recs) != 5 {
				t.Fatalf("invalid CSV: rows=%d err=%v", len(recs), err)
			}
		} else if format == "json" {
			var arr []map[string]any
			if err := json.Unmarshal(raw, &arr); err != nil || len(arr) != 4 {
				t.Fatalf("invalid JSON: len=%d err=%v", len(arr), err)
			}
		}
	}

	truncExp, err := eng.ExportDataset(ctx, "ws-1", DatasetExportRequest{DatasetID: meta.DatasetID, Format: "json", MaxBytes: 140})
	if err != nil || !truncExp.Truncated || truncExp.ByteSize > 140 || truncExp.RowCount >= 4 {
		t.Fatalf("unexpected truncated JSON: %+v err=%v", truncExp, err)
	}
	rawTrunc, _ := base64.StdEncoding.DecodeString(truncExp.ContentBase64)
	var validArr []map[string]any
	if err := json.Unmarshal(rawTrunc, &validArr); err != nil {
		t.Fatalf("truncated JSON invalid: %v (%s)", err, string(rawTrunc))
	}
}

func TestFormatOptionsLinesDelegatesToRFCWhere(t *testing.T) {
	t.Parallel()
	lines, err := FormatOptionsLines("VBELN IN('0000000001','0000000002','0000000003')AND NETWR>=100")
	if err != nil || len(lines) == 0 {
		t.Fatalf("FormatOptionsLines failed: lines=%v err=%v", lines, err)
	}
	for i, ln := range lines {
		if len(ln) > MaxRFCOptionsLineChars {
			t.Errorf("line[%d] len %d > 72: %q", i, len(ln), ln)
		}
	}
	secret := strings.Repeat("Д", 36)
	_, err = FormatOptionsLines("ARKTX = '" + secret + "'")
	assertErrCode(t, err, CodeWhereTooLong)
	if strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "Д") {
		t.Errorf("FormatOptionsLines leaked literal: %q", err.Error())
	}
}
