package dataengine

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func seedDemoDatasets(t *testing.T, dsStore *DatasetStore, wsID string) (string, string, string) {
	t.Helper()
	mov := mustCreateDS(t, dsStore, wsID, "ZDEMO_PLANT_MOV", "TEST",
		[]ColumnSchema{col("DOCNR", "CHAR", 10, true), col("WERKS", "CHAR", 4), col("MATNR", "CHAR", 18), col("BWART", "CHAR", 3), col("ERDAT", "DATS", 8), col("MENGE", "QUAN", 13), col("SEQNO", "INT4", 10), col("NOTE", "CHAR", 40)},
		[]string{"DOCNR"},
		[]map[string]string{
			{"DOCNR": "0000000001", "WERKS": "1000", "MATNR": "000000000000100001", "BWART": "101", "ERDAT": "20261201", "MENGE": "100.50", "SEQNO": "1", "NOTE": "batch-alpha-old"},
			{"DOCNR": "0000000002", "WERKS": "1000", "MATNR": "000000000000100002", "BWART": "261", "ERDAT": "20261202", "MENGE": "25.00-", "SEQNO": "2", "NOTE": "batch-beta-old"},
			{"DOCNR": "0000000003", "WERKS": "2000", "MATNR": "000000000000100001", "BWART": "101", "ERDAT": "20261203", "MENGE": "40.00", "SEQNO": "3", "NOTE": "  trimmed  "},
			{"DOCNR": "0000000004", "WERKS": "3000", "MATNR": "000000000000100003", "BWART": "101", "ERDAT": "20261204", "MENGE": "10.00", "SEQNO": "4", "NOTE": ""},
		})
	plant := mustCreateDS(t, dsStore, wsID, "T001W", "TEST",
		[]ColumnSchema{col("WERKS", "CHAR", 4, true), col("NAME1", "CHAR", 30), col("REGIO", "CHAR", 3)},
		[]string{"WERKS"},
		[]map[string]string{{"WERKS": "1000", "NAME1": "North Hub", "REGIO": "N1"}, {"WERKS": "2000", "NAME1": "South Hub", "REGIO": "S1"}})
	mat := mustCreateDS(t, dsStore, wsID, "MAKT", "TEST",
		[]ColumnSchema{col("MATNR", "CHAR", 18, true), col("MAKTX", "CHAR", 40)},
		[]string{"MATNR"},
		[]map[string]string{
			{"MATNR": "000000000000100001", "MAKTX": "Steel Beam"},
			{"MATNR": "000000000000100002", "MAKTX": "Copper Coil"},
			{"MATNR": "000000000000100003", "MAKTX": "Oak Pallet"},
		})
	return mov.DatasetID, plant.DatasetID, mat.DatasetID
}

func TestReadOnlySQLEngineFullCompositionCapabilities(t *testing.T) {
	t.Parallel()
	ctx, dsStore := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	defer dsStore.Close()
	movID, plantID, matID := seedDemoDatasets(t, dsStore, "ws-sql")
	refs := []QueryDatasetRef{{Alias: "mov", DatasetID: movID}, {Alias: "plt", DatasetID: plantID}, {Alias: "mat", DatasetID: matID}}

	res, err := dsStore.Query(ctx, "ws-sql", QueryRequest{
		Datasets: refs,
		SQL: `SELECT mov.DOCNR, mov.WERKS, COALESCE(plt.NAME1, 'Unmapped') AS plant_name, mat.MAKTX,
			REPLACE(TRIM(mov.NOTE), 'old', 'new') AS clean_note,
			UPPER(SUBSTR(mat.MAKTX, 1, 5)) || ':' || LOWER(mov.BWART) AS tag,
			CASE WHEN mov.MENGE > 0 THEN 'IN' ELSE 'OUT' END AS direction, mov.MENGE * 2 AS doubled_qty,
			STRFTIME('%Y-%m', DATE(SUBSTR(mov.ERDAT,1,4) || '-' || SUBSTR(mov.ERDAT,5,2) || '-' || SUBSTR(mov.ERDAT,7,2))) AS ym,
			CAST(JULIANDAY('2026-12-10') - JULIANDAY(SUBSTR(mov.ERDAT,1,4) || '-' || SUBSTR(mov.ERDAT,5,2) || '-' || SUBSTR(mov.ERDAT,7,2)) AS INTEGER) AS age_days,
			ROW_NUMBER() OVER (PARTITION BY mov.WERKS ORDER BY mov.SEQNO) AS rn,
			RANK() OVER (ORDER BY mov.WERKS) AS rnk, DENSE_RANK() OVER (ORDER BY mov.WERKS) AS drnk,
			SUM(mov.MENGE) OVER (PARTITION BY mov.WERKS ORDER BY mov.SEQNO) AS running_qty
		FROM mov LEFT OUTER JOIN plt ON mov.WERKS = plt.WERKS INNER JOIN mat ON mov.MATNR = mat.MATNR ORDER BY mov.SEQNO ASC`,
	})
	if err != nil || res.RowCount != 4 || res.Rows[0]["clean_note"] != "batch-alpha-new" ||
		res.Rows[0]["ym"] != "2026-12" || res.Rows[0]["age_days"] != int64(9) ||
		res.Rows[1]["running_qty"] != float64(75.5) || res.Rows[1]["rn"] != int64(2) || res.Rows[1]["direction"] != "OUT" ||
		res.Rows[3]["plant_name"] != "Unmapped" || res.Rows[3]["drnk"] != int64(3) {
		t.Fatalf("complex query failed: res=%+v err=%v", res, err)
	}

	for _, tc := range []struct {
		name string
		req  QueryRequest
		want int
	}{
		{"CROSS JOIN", QueryRequest{Datasets: refs[1:], SQL: `SELECT plt.WERKS, mat.MATNR FROM plt CROSS JOIN mat`}, 6},
		{"NATURAL JOIN", QueryRequest{Datasets: refs[:2], SQL: `SELECT DOCNR, WERKS, NAME1 FROM mov NATURAL JOIN plt ORDER BY DOCNR`}, 3},
		{"self-join", QueryRequest{DatasetID: movID, SQL: `SELECT a.DOCNR AS d1, b.DOCNR AS d2 FROM data a JOIN data b ON a.WERKS = b.WERKS AND a.SEQNO < b.SEQNO`}, 1},
		{"UNION", QueryRequest{Datasets: refs[:2], SQL: `SELECT WERKS FROM mov UNION SELECT WERKS FROM plt`}, 3},
		{"UNION ALL", QueryRequest{Datasets: refs[:2], SQL: `SELECT WERKS FROM mov UNION ALL SELECT WERKS FROM plt`}, 6},
		{"INTERSECT", QueryRequest{Datasets: refs[:2], SQL: `SELECT WERKS FROM mov INTERSECT SELECT WERKS FROM plt`}, 2},
		{"EXCEPT", QueryRequest{Datasets: refs[:2], SQL: `SELECT WERKS FROM mov EXCEPT SELECT WERKS FROM plt`}, 1},
	} {
		r, qErr := dsStore.Query(ctx, "ws-sql", tc.req)
		if qErr != nil || r.RowCount != tc.want {
			t.Fatalf("%s failed: rows=%d err=%v (want %d)", tc.name, r.RowCount, qErr, tc.want)
		}
	}

	recRes, err := dsStore.Query(ctx, "ws-sql", QueryRequest{
		Datasets: refs,
		SQL: `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 4),
			plant_totals AS (
				SELECT m.WERKS, COUNT(*) AS cnt, COUNT(DISTINCT m.MATNR) AS uniq_mat,
					SUM(m.MENGE) AS sum_qty, AVG(m.MENGE) AS avg_qty, MIN(m.MENGE) AS min_qty, MAX(m.MENGE) AS max_qty,
					GROUP_CONCAT(m.DOCNR, ';') AS docs
				FROM mov m WHERE m.SEQNO IN (SELECT n FROM seq) AND EXISTS (SELECT 1 FROM plt p WHERE p.WERKS = m.WERKS)
				GROUP BY m.WERKS HAVING SUM(m.MENGE) > 30
			)
			SELECT pt.*, (SELECT p.NAME1 FROM plt p WHERE p.WERKS = pt.WERKS) AS plant_label
			FROM (SELECT * FROM plant_totals) pt ORDER BY pt.WERKS ASC`,
	})
	if err != nil || recRes.RowCount != 2 || recRes.Rows[0]["WERKS"] != "1000" || recRes.Rows[0]["uniq_mat"] != int64(2) ||
		recRes.Rows[0]["sum_qty"] != float64(75.5) || recRes.Rows[0]["plant_label"] != "North Hub" || !strings.Contains(asString(recRes.Rows[0]["docs"]), ";") {
		t.Fatalf("WITH RECURSIVE failed: res=%+v err=%v", recRes, err)
	}

	for _, sqlStr := range []string{
		"REPLACE INTO ZDEMO_PLANT_MOV VALUES ('9','1','2','3','4',5,6,'7')", "INSERT OR REPLACE INTO ZDEMO_PLANT_MOV (DOCNR) VALUES ('9')",
		"WITH x AS (SELECT 1) REPLACE INTO ZDEMO_PLANT_MOV (DOCNR) VALUES ('9')", "SELECT REPLACE INTO ZDEMO_PLANT_MOV",
		"SELECT load_extension('evil.so')", "ATTACH DATABASE ':memory:' AS x", "DETACH DATABASE mov", "PRAGMA database_list",
		"INSERT INTO data VALUES (1)", "UPDATE data SET WERKS='9999'", "DELETE FROM data", "DROP TABLE data",
		"CREATE TABLE evil (a INT)", "ALTER TABLE data ADD COLUMN x TEXT", "VACUUM", "REINDEX",
		"BEGIN TRANSACTION", "COMMIT", "ROLLBACK", "SAVEPOINT s1", "RELEASE s1", "SELECT 1; SELECT 2", "SELECT 'a\x00b'",
	} {
		if _, bErr := dsStore.Query(ctx, "ws-sql", QueryRequest{DatasetID: movID, SQL: sqlStr}); bErr == nil {
			t.Errorf("expected dangerous SQL blocked: %q", sqlStr)
		}
	}
}

func TestQueryMaterializeLineageReloadSanitizationAndChaining(t *testing.T) {
	t.Parallel()
	ctx, stateDir, now := context.Background(), t.TempDir(), time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	dsStore := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, Now: func() time.Time { return now }})
	defer dsStore.Close()

	manyRows := make([]map[string]string, 35)
	for i := range manyRows {
		manyRows[i] = map[string]string{"DOCNR": fmt.Sprintf("%010d", i+1), "WERKS": "1000", "MENGE": fmt.Sprintf("%.2f", float64(i+1)*1.5), "SEQNO": fmt.Sprintf("%d", i+1)}
	}
	movMeta := mustCreateDS(t, dsStore, "ws-mat", "ZDEMO_PLANT_MOV", "TEST",
		[]ColumnSchema{col("DOCNR", "CHAR", 10, true), col("WERKS", "CHAR", 4), col("MENGE", "QUAN", 13), col("SEQNO", "INT4", 10)},
		[]string{"DOCNR"}, manyRows)
	plantMeta := mustCreateDS(t, dsStore, "ws-mat", "T001W", "DEV",
		[]ColumnSchema{col("WERKS", "CHAR", 4, true), col("NAME1", "CHAR", 30)},
		[]string{"WERKS"}, []map[string]string{{"WERKS": "1000", "NAME1": "Plant North"}})

	qRes, err := dsStore.Query(ctx, "ws-mat", QueryRequest{
		Datasets: []QueryDatasetRef{{Alias: "mov", DatasetID: movMeta.DatasetID}, {Alias: "plt", DatasetID: plantMeta.DatasetID}},
		SQL:      `SELECT mov.DOCNR, mov.WERKS, plt.WERKS, plt.NAME1, mov.MENGE, mov.SEQNO, mov.SEQNO + 100 FROM mov JOIN plt ON mov.WERKS = plt.WERKS ORDER BY mov.SEQNO`, Materialize: true,
	})
	if err != nil || !qRes.Materialized || qRes.DatasetID == "" || qRes.RowCount != 35 || len(qRes.Rows) != 20 || !qRes.Truncated ||
		len(qRes.SampleRows) != 10 || qRes.Title != "ZDEMO_PLANT_MOV ⋈ T001W" || qRes.Env != "TEST" || len(qRes.Sources) != 2 ||
		qRes.Columns[1] != "WERKS" || qRes.Columns[2] != "WERKS_2" || !validColumnNameRe.MatchString(qRes.Columns[6]) ||
		qRes.Schema[0].SAPType != "CHAR" || qRes.Schema[4].SAPType != "QUAN" || qRes.Schema[5].SAPType != "INT4" || qRes.Schema[6].SQLiteType != "INTEGER" {
		t.Fatalf("materialize failed: res=%+v err=%v", qRes, err)
	}

	page, err := dsStore.PageDataset(ctx, "ws-mat", DatasetPageRequest{DatasetID: qRes.DatasetID, Offset: 20, Limit: 20, SortBy: "SEQNO", SortDir: "asc"})
	if err != nil || page.TotalRows != 35 || len(page.Rows) != 15 || page.Title != "ZDEMO_PLANT_MOV ⋈ T001W" || len(page.Sources) != 2 {
		t.Fatalf("PageDataset materialized failed: %+v err=%v", page, err)
	}

	reloaded := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, Now: func() time.Time { return now.Add(5 * time.Minute) }})
	metaReloaded, _, err := reloaded.GetMetadata("ws-mat", qRes.DatasetID)
	if err != nil || metaReloaded.Title != "ZDEMO_PLANT_MOV ⋈ T001W" || metaReloaded.DerivedKind != "query" || len(metaReloaded.Sources) != 2 || len(metaReloaded.DerivedFrom) != 2 {
		t.Fatalf("reloaded metadata lost lineage: %+v err=%v", metaReloaded, err)
	}

	longCol := "plant_name_long_alias_exceeding_thirty_chars_check"
	chained, err := reloaded.Compose(ctx, "ws-mat", ComposeRequest{
		Sources: []ComposeSourceRef{{DatasetID: qRes.DatasetID, Alias: "prev"}, {DatasetID: plantMeta.DatasetID, Alias: "p2"}},
		Joins:   []ComposeJoin{{Type: "inner", Left: "prev", Right: "p2", On: []ComposeJoinOn{{LeftColumn: "WERKS", RightColumn: "WERKS"}}}},
		Select:  []ComposeSelectItem{{Source: "prev", Column: "DOCNR"}, {Source: "p2", Column: "NAME1", Alias: longCol}},
		Limit:   10,
	})
	if err != nil || len(chained.Sources) != 2 || chained.Title != "ZDEMO_PLANT_MOV ⋈ T001W" {
		t.Fatalf("chained Compose failed: %+v err=%v", chained, err)
	}
	if lp, err := reloaded.PageDataset(ctx, "ws-mat", DatasetPageRequest{DatasetID: chained.DatasetID, SortBy: longCol, SortDir: "asc", Filters: []UIFilter{{Field: longCol, Op: "contains", Value: "North"}}}); err != nil || lp.TotalFiltered != 10 {
		t.Fatalf("PageDataset >30-char col failed: %+v err=%v", lp, err)
	}
	if la, err := reloaded.AggregateDataset(ctx, "ws-mat", DatasetAggregateRequest{
		DatasetID: chained.DatasetID, GroupBy: []string{longCol}, SortBy: "total_rows_count_exceeding_thirty_chars_alias", SortDir: "desc",
		Metrics: []AggregateMetric{{Op: "count", Alias: "total_rows_count_exceeding_thirty_chars_alias"}},
	}); err != nil || la.TotalGroups != 1 {
		t.Fatalf("AggregateDataset >30-char col failed: %+v err=%v", la, err)
	}
}

func TestDatasetComposeAllModesAndExpressions(t *testing.T) {
	t.Parallel()
	ctx, dsStore := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	defer dsStore.Close()
	movID, plantID, matID := seedDemoDatasets(t, dsStore, "ws-comp")

	res1, err := dsStore.Compose(ctx, "ws-comp", ComposeRequest{
		Sources: []ComposeSourceRef{{DatasetID: movID, Alias: "mov"}, {DatasetID: plantID, Alias: "plt"}, {DatasetID: matID, Alias: "mat"}},
		Joins: []ComposeJoin{
			{Type: "left", Left: "mov", Right: "plt", On: []ComposeJoinOn{{LeftColumn: "WERKS", RightColumn: "WERKS"}}},
			{Type: "inner", Left: "mov", Right: "mat", On: []ComposeJoinOn{{LeftColumn: "MATNR", RightColumn: "MATNR"}}},
		},
		Where: []ComposeFilter{
			{Source: "mov", Column: "SEQNO", Op: "between", Value: 1, ValueTo: 3},
			{Source: "mov", Column: "BWART", Op: "in", Values: []any{"101", "261"}},
			{Source: "mov", Column: "WERKS", Op: "not_in", Values: []any{"9999"}},
			{Source: "plt", Column: "NAME1", Op: "ends_with", Value: "Hub"},
			{Source: "mat", Column: "MAKTX", Op: "not_null"},
		},
		Select: []ComposeSelectItem{
			{Source: "mov", Column: "DOCNR"}, {Source: "mov", Column: "WERKS"},
			{Source: "plt", Column: "NAME1", Alias: "plant_name"}, {Source: "mat", Column: "MAKTX"}, {Source: "mov", Column: "MENGE"},
		},
		ComputedColumns: []ComposeComputedColumn{
			{Alias: "flow_dir", Expr: "CASE WHEN mov.MENGE >= 0 THEN 'IN' ELSE 'OUT' END"},
			{Alias: "clean_note", Expr: "REPLACE(TRIM(mov.NOTE), 'old', 'v2')"},
			{Alias: "plant_rank", Expr: "ROW_NUMBER() OVER (PARTITION BY mov.WERKS ORDER BY mov.SEQNO)"},
		},
		OrderBy: []ComposeOrderBy{{Column: "DOCNR", Dir: "asc"}}, Title: "Movement & Plant Summary",
	})
	if err != nil || !res1.Materialized || res1.DatasetID == "" || res1.Title != "Movement & Plant Summary" || res1.RowCount != 3 ||
		res1.Rows[0]["clean_note"] != "batch-alpha-v2" || res1.Rows[1]["flow_dir"] != "OUT" || res1.Rows[1]["plant_rank"] != int64(2) ||
		!strings.Contains(res1.GeneratedSQL, "LEFT JOIN") || !strings.Contains(res1.GeneratedSQL, "BETWEEN ? AND ?") {
		t.Fatalf("Compose join+computed failed: %+v err=%v", res1, err)
	}

	matFalse := false
	res2, err := dsStore.Compose(ctx, "ws-comp", ComposeRequest{
		Sources: []ComposeSourceRef{{DatasetID: movID, Alias: "mov"}, {DatasetID: plantID, Alias: "plt"}},
		Joins:   []ComposeJoin{{Type: "inner", Left: "mov", Right: "plt", On: []ComposeJoinOn{{LeftColumn: "WERKS", RightColumn: "WERKS"}}}},
		GroupBy: []ComposeGroupByItem{{Column: "mov.WERKS"}, {Source: "plt", Column: "NAME1"}},
		Aggregations: []ComposeAggregation{
			{Op: "count", Alias: "doc_cnt"}, {Op: "count_distinct", Source: "mov", Column: "MATNR", Alias: "mat_cnt"},
			{Op: "sum", Source: "mov", Column: "MENGE", Alias: "total_qty"}, {Op: "avg", Source: "mov", Column: "MENGE", Alias: "avg_qty"},
			{Op: "min", Source: "mov", Column: "MENGE", Alias: "min_qty"}, {Op: "max", Source: "mov", Column: "MENGE", Alias: "max_qty"},
			{Op: "group_concat", Source: "mov", Column: "DOCNR", Alias: "doc_list", Separator: "|"},
		},
		Having: []ComposeHaving{{Column: "total_qty", Op: "gt", Value: 50}}, OrderBy: []ComposeOrderBy{{Column: "total_qty", Dir: "desc"}}, Materialize: &matFalse,
	})
	if err != nil || res2.Materialized || res2.DatasetID != "" || res2.RowCount != 1 || res2.Rows[0]["WERKS"] != "1000" ||
		res2.Rows[0]["doc_cnt"] != int64(2) || res2.Rows[0]["mat_cnt"] != int64(2) || res2.Rows[0]["total_qty"] != float64(75.5) ||
		!strings.Contains(asString(res2.Rows[0]["doc_list"]), "|") {
		t.Fatalf("Compose aggregate+having failed: %+v err=%v", res2, err)
	}

	for _, badExpr := range []string{"1; DROP TABLE mov", "1) UNION SELECT 1 --", "PRAGMA table_info(mov)", "REPLACE INTO mov VALUES (1)", "load_extension('bad')", "1\x00+1"} {
		if _, cErr := dsStore.Compose(ctx, "ws-comp", ComposeRequest{Sources: []ComposeSourceRef{{DatasetID: movID, Alias: "mov"}}, ComputedColumns: []ComposeComputedColumn{{Alias: "x", Expr: badExpr}}}); cErr == nil {
			t.Errorf("expected bad computedColumn rejected: %q", badExpr)
		}
	}
	for _, badJoin := range []ComposeJoin{
		{Type: "inner", Left: "mov", Right: "plt"},
		{Type: "cross", Left: "mov", Right: "plt", On: []ComposeJoinOn{{LeftColumn: "WERKS", RightColumn: "WERKS"}}},
	} {
		if _, err := dsStore.Compose(ctx, "ws-comp", ComposeRequest{Sources: []ComposeSourceRef{{DatasetID: movID, Alias: "mov"}, {DatasetID: plantID, Alias: "plt"}}, Joins: []ComposeJoin{badJoin}}); err == nil {
			t.Errorf("expected invalid join rejected: %+v", badJoin)
		}
	}
}

func TestExportXLSXStructureTypesEscapingAndMaxBytes(t *testing.T) {
	t.Parallel()
	ctx, dsStore := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	defer dsStore.Close()

	meta := mustCreateDS(t, dsStore, "ws-xlsx", "ZDEMO_PLANT_MOV", "TEST",
		[]ColumnSchema{col("DOCNR", "CHAR", 10, true), col("QTY_INT", "INT4", 10), col("AMOUNT", "CURR", 15), col("REMARK", "CHAR", 40)},
		[]string{"DOCNR"},
		[]map[string]string{
			{"DOCNR": "0000100001", "QTY_INT": "42", "AMOUNT": "123.45", "REMARK": `A & B <tag> "quoted"`},
			{"DOCNR": "0000100002", "QTY_INT": "", "AMOUNT": "99.50-", "REMARK": "Line2"},
		})
	exp, err := dsStore.ExportDataset(ctx, "ws-xlsx", DatasetExportRequest{DatasetID: meta.DatasetID, Format: "xlsx", SortBy: "DOCNR", SortDir: "asc"})
	if err != nil || exp.Format != "xlsx" || exp.MimeType != xlsxMimeType || !strings.HasSuffix(exp.Filename, ".xlsx") || exp.RowCount != 2 || exp.Truncated {
		t.Fatalf("xlsx export failed: %+v err=%v", exp, err)
	}
	raw, err := base64.StdEncoding.DecodeString(exp.ContentBase64)
	if err != nil {
		t.Fatalf("base64 decode: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatalf("zip open: %v", err)
	}
	entries := make(map[string]string, len(zr.File))
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		_ = rc.Close()
		entries[f.Name] = string(b)
		for dec := xml.NewDecoder(bytes.NewReader(b)); ; {
			if _, tokErr := dec.Token(); errors.Is(tokErr, io.EOF) {
				break
			} else if tokErr != nil {
				t.Fatalf("malformed XML in %s: %v", f.Name, tokErr)
			}
		}
	}
	for _, req := range []string{"[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"} {
		if _, ok := entries[req]; !ok {
			t.Fatalf("missing OOXML entry %q", req)
		}
	}
	sheet := entries["xl/worksheets/sheet1.xml"]
	for _, sub := range []string{`r="A1" s="1" t="inlineStr"`, "DOCNR", `<c r="B2"><v>42</v></c>`, `<c r="C2"><v>123.45</v></c>`, `A &amp; B &lt;tag&gt; &#34;quoted&#34;`} {
		if !strings.Contains(sheet, sub) {
			t.Fatalf("sheet1.xml missing %q: %s", sub, sheet)
		}
	}

	bigRows := make([]map[string]string, 400)
	for i := range bigRows {
		bigRows[i] = map[string]string{"DOCNR": fmt.Sprintf("%010d", i+1), "QTY_INT": fmt.Sprintf("%d", i), "AMOUNT": fmt.Sprintf("%.2f", float64(i)*3.14), "REMARK": fmt.Sprintf("Unique-payload-row-%04d-%s", i, strings.Repeat("Z", 40))}
	}
	bigMeta := mustCreateDS(t, dsStore, "ws-xlsx", "ZDEMO_BIG", "DEV", meta.Schema, nil, bigRows)
	truncExp, err := dsStore.ExportDataset(ctx, "ws-xlsx", DatasetExportRequest{DatasetID: bigMeta.DatasetID, Format: "xlsx", MaxBytes: 3500})
	if err != nil || !truncExp.Truncated || truncExp.ByteSize > 3500 || truncExp.RowCount >= 400 || truncExp.RowCount == 0 {
		t.Fatalf("truncated xlsx failed: %+v err=%v", truncExp, err)
	}
}

func TestSafeguardsTimeoutRowLimitAndCartesianExplosionWithCleanup(t *testing.T) {
	t.Parallel()
	ctx, stateDir := context.Background(), t.TempDir()
	dsStore := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, QueryTimeout: 5 * time.Second})
	defer dsStore.Close()

	makeRows := func(prefix string, n int) []map[string]string {
		out := make([]map[string]string, n)
		for i := range n {
			out[i] = map[string]string{"ID": fmt.Sprintf("%s%03d", prefix, i), "GRP": "G1"}
		}
		return out
	}
	cols := []ColumnSchema{col("ID", "CHAR", 10, true), col("GRP", "CHAR", 4)}
	dsA := mustCreateDS(t, dsStore, "ws-safe", "ZDEMO_A", "DEV", cols, nil, makeRows("A", 60))
	dsB := mustCreateDS(t, dsStore, "ws-safe", "ZDEMO_B", "DEV", cols, nil, makeRows("B", 60))

	assertTwoFiles := func(label string) {
		t.Helper()
		entries, _ := os.ReadDir(filepath.Join(stateDir, "datasets"))
		n := 0
		for _, e := range entries {
			if strings.HasSuffix(e.Name(), ".sqlite") {
				n++
			}
		}
		if n != 2 {
			t.Fatalf("%s: expected 2 sqlite files, got %d", label, n)
		}
	}
	assertTwoFiles("initial")

	for _, tc := range []struct {
		name, code string
		run        func() error
	}{
		{"query maxRows", CodeMaterializeRowLimitExceeded, func() error {
			_, err := dsStore.Query(ctx, "ws-safe", QueryRequest{DatasetID: dsA.DatasetID, SQL: "SELECT * FROM data", Materialize: true, MaxRows: 25})
			return err
		}},
		{"compose preflight cross", CodeCartesianExplosion, func() error {
			_, err := dsStore.Compose(ctx, "ws-safe", ComposeRequest{
				Sources: []ComposeSourceRef{{DatasetID: dsA.DatasetID, Alias: "a"}, {DatasetID: dsB.DatasetID, Alias: "b"}},
				Joins:   []ComposeJoin{{Type: "cross", Left: "a", Right: "b"}}, MaxRows: 1000,
			})
			return err
		}},
		{"compose runtime inner explosion", CodeCartesianExplosion, func() error {
			_, err := dsStore.Compose(ctx, "ws-safe", ComposeRequest{
				Sources: []ComposeSourceRef{{DatasetID: dsA.DatasetID, Alias: "a"}, {DatasetID: dsB.DatasetID, Alias: "b"}},
				Joins:   []ComposeJoin{{Type: "inner", Left: "a", Right: "b", On: []ComposeJoinOn{{LeftColumn: "GRP", RightColumn: "GRP"}}}}, MaxRows: 1000,
			})
			return err
		}},
		{"query runtime cross", CodeCartesianExplosion, func() error {
			_, err := dsStore.Query(ctx, "ws-safe", QueryRequest{
				Datasets: []QueryDatasetRef{{Alias: "a", DatasetID: dsA.DatasetID}, {Alias: "b", DatasetID: dsB.DatasetID}},
				SQL:      "SELECT a.ID AS aid, b.ID AS bid FROM a CROSS JOIN b", Materialize: true, MaxRows: 200,
			})
			return err
		}},
	} {
		assertErrCode(t, tc.run(), tc.code)
		assertTwoFiles(tc.name)
	}

	shortStore := NewDatasetStore(DatasetStoreOptions{StateDir: stateDir, QueryTimeout: 80 * time.Millisecond})
	heavySQL := `WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 10000000) SELECT COUNT(*) FROM cnt`
	for _, mat := range []bool{false, true} {
		_, err := shortStore.Query(ctx, "ws-safe", QueryRequest{DatasetID: dsA.DatasetID, SQL: heavySQL, Materialize: mat, MaxRows: 1000})
		assertErrCode(t, err, CodeQueryTimeout)
	}
	assertTwoFiles("timeout")
}
