package dataengine

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestROPoolLRUConcurrentAndClose(t *testing.T) {
	t.Parallel()
	ctx, store := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir(), ROPoolMax: 2})
	t.Cleanup(func() { _ = store.Close() })

	cols := []ColumnSchema{col("ID", "CHAR", 10, true), col("AMT", "CURR", 13)}
	rows := []map[string]string{{"ID": "001", "AMT": "10.50"}, {"ID": "002", "AMT": "20.25"}}
	ids := make([]string, 3)
	for i := range ids {
		ids[i] = mustCreateDS(t, store, "ws-1", fmt.Sprintf("ZTBL_%d", i), "DEV", cols, []string{"ID"}, rows).DatasetID
	}

	var wg sync.WaitGroup
	errCh := make(chan error, 30)
	for i := range 30 {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			res, err := store.PageDataset(ctx, "ws-1", DatasetPageRequest{DatasetID: id, Limit: 10, SortBy: "AMT", SortDir: "desc"})
			if err != nil {
				errCh <- err
			} else if res.TotalRows != 2 || len(res.Rows) != 2 {
				errCh <- fmt.Errorf("unexpected page: %+v", res)
			}
		}(ids[i%len(ids)])
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent PageDataset: %v", err)
	}
	if store.ROPoolLen() > 2 {
		t.Fatalf("ROPoolLen() = %d, want <= 2", store.ROPoolLen())
	}
	if err := store.Close(); err != nil || store.ROPoolLen() != 0 {
		t.Fatalf("Close() err=%v poolLen=%d", err, store.ROPoolLen())
	}
}

func TestLazySortIndexAndFilteredCountCache(t *testing.T) {
	t.Parallel()
	ctx, store := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	t.Cleanup(func() { _ = store.Close() })

	const totalRows = 5005
	rows := make([]map[string]string, totalRows)
	for i := range totalRows {
		rows[i] = map[string]string{"ID": fmt.Sprintf("%d", i+1), "WERKS": fmt.Sprintf("10%02d", i%10), "MENGE": fmt.Sprintf("%d.5", (totalRows-i)%500)}
	}
	meta := mustCreateDS(t, store, "ws-1", "ZBIG", "DEV", []ColumnSchema{col("ID", "INT4", 10, true), col("WERKS", "CHAR", 4), col("MENGE", "QUAN", 13)}, []string{"ID"}, rows)

	flt := []UIFilter{{Field: "WERKS", Op: "eq", Value: "1001"}}
	page1, err := store.PageDataset(ctx, "ws-1", DatasetPageRequest{DatasetID: meta.DatasetID, Limit: 20, SortBy: "MENGE", SortDir: "desc", Filters: flt})
	if err != nil || page1.TotalFiltered == 0 || len(page1.Rows) != 20 {
		t.Fatalf("page1 failed: %+v err=%v", page1, err)
	}
	db, err := openReadOnlySQLite(filepath.Join(store.Dir(), meta.DatasetID+".sqlite"))
	if err != nil {
		t.Fatalf("openReadOnlySQLite: %v", err)
	}
	defer db.Close()
	var idxName string
	if err := db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_sort_menge'`).Scan(&idxName); err != nil {
		t.Fatalf("expected lazy index idx_sort_menge: %v", err)
	}
	page2, err := store.PageDataset(ctx, "ws-1", DatasetPageRequest{DatasetID: meta.DatasetID, Offset: 20, Limit: 20, SortBy: "MENGE", SortDir: "asc", Filters: flt})
	if err != nil || page2.TotalFiltered != page1.TotalFiltered {
		t.Fatalf("cached TotalFiltered mismatch: %+v err=%v", page2, err)
	}
}

func TestExtendedUIFiltersDATSAndDistinct(t *testing.T) {
	t.Parallel()
	ctx, store := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	t.Cleanup(func() { _ = store.Close() })

	meta := mustCreateDS(t, store, "ws-1", "MARA", "TEST",
		[]ColumnSchema{col("MATNR", "CHAR", 18, true), col("WERKS", "CHAR", 4), col("ERSDA", "DATS", 8), col("NOTE", "CHAR", 40)},
		[]string{"MATNR"},
		[]map[string]string{
			{"MATNR": "0001", "WERKS": "1000", "ERSDA": "20260110", "NOTE": "alpha_end"},
			{"MATNR": "0002", "WERKS": "1000", "ERSDA": "20260215", "NOTE": "beta_end"},
			{"MATNR": "0003", "WERKS": "2000", "ERSDA": "20260320", "NOTE": ""},
			{"MATNR": "0004", "WERKS": "3000", "ERSDA": "20260425", "NOTE": "gamma_mid"},
		})

	for _, tc := range []struct {
		name      string
		filters   []UIFilter
		wantCount int
		wantFirst string
	}{
		{"between DATS ISO", []UIFilter{{Field: "ERSDA", Op: "between", Value: "2026-02-01", ValueTo: "2026-03-31"}}, 2, ""},
		{"not_in+ends_with+is_not_empty", []UIFilter{{Field: "WERKS", Op: "not_in", Values: []any{"3000"}}, {Field: "NOTE", Op: "ends_with", Value: "_end"}, {Field: "NOTE", Op: "is_not_empty"}}, 2, ""},
		{"is_empty", []UIFilter{{Field: "NOTE", Op: "is_empty"}}, 1, "0003"},
	} {
		res, err := store.PageDataset(ctx, "ws-1", DatasetPageRequest{DatasetID: meta.DatasetID, Filters: tc.filters})
		if err != nil || res.TotalFiltered != tc.wantCount || (tc.wantFirst != "" && res.Rows[0]["MATNR"] != tc.wantFirst) {
			t.Fatalf("%s: res=%+v err=%v", tc.name, res, err)
		}
	}

	dist, err := store.DistinctDataset(ctx, "ws-1", DatasetDistinctRequest{
		DatasetID: meta.DatasetID, Field: "WERKS",
		Filters: []UIFilter{{Field: "WERKS", Op: "eq", Value: "1000"}, {Field: "NOTE", Op: "is_not_empty"}},
	})
	if err != nil || dist.TotalDistinct != 2 || len(dist.Values) != 2 || dist.Values[0].Value != "1000" || dist.Values[0].Count != 2 {
		t.Fatalf("DistinctDataset failed: %+v err=%v", dist, err)
	}
	distSearch, err := store.DistinctDataset(ctx, "ws-1", DatasetDistinctRequest{DatasetID: meta.DatasetID, Field: "WERKS", Search: "30"})
	if err != nil || distSearch.TotalDistinct != 1 || distSearch.Values[0].Value != "3000" {
		t.Fatalf("DistinctDataset search failed: %+v err=%v", distSearch, err)
	}
}

func TestAggregateDatasetSoftSortFallbackAndLongAlias(t *testing.T) {
	t.Parallel()
	ctx, store := context.Background(), NewDatasetStore(DatasetStoreOptions{StateDir: t.TempDir()})
	t.Cleanup(func() { _ = store.Close() })

	longCol := "/BIC/VERY_LONG_TECHNICAL_COLUMN_NAME_EXCEEDING_FIFTY_CHARACTERS_1"
	meta := mustCreateDS(t, store, "ws-1", "ZAGG", "DEV",
		[]ColumnSchema{col("WERKS", "CHAR", 4), col(longCol, "CURR", 13)}, nil,
		[]map[string]string{{"WERKS": "1000", longCol: "100"}, {"WERKS": "1000", longCol: "50"}, {"WERKS": "2000", longCol: "300"}})

	res, err := store.AggregateDataset(ctx, "ws-1", DatasetAggregateRequest{
		DatasetID: meta.DatasetID, GroupBy: []string{"WERKS"}, SortBy: "stale_removed_column", SortDir: "desc",
		Metrics: []AggregateMetric{{Op: "count_distinct", Field: longCol}, {Op: "sum", Field: longCol}},
	})
	if err != nil || len(res.Groups) != 2 {
		t.Fatalf("AggregateDataset fallback failed: %+v err=%v", res, err)
	}
	for _, c := range res.Columns {
		if len(c) > 64 {
			t.Fatalf("alias %q exceeds 64 chars (%d)", c, len(c))
		}
	}
}

func TestDescriptionsLabelsCyrillicAliasesQueryPlanAndExport(t *testing.T) {
	t.Parallel()
	ctx, reader := context.Background(), newMockTableReader()
	reader.defs["MARA"] = &TableDefinition{Name: "MARA", Fields: []FieldDef{
		{1, "MANDT", "CLNT", 3, 0, "Mandant", "", "", true}, {2, "MATNR", "CHAR", 18, 0, "Номер материала", "", "", true}, {3, "MTART", "CHAR", 4, 0, "Вид материала", "", "", false},
	}}
	reader.defs["MARC"] = &TableDefinition{Name: "MARC", Fields: []FieldDef{
		{1, "MANDT", "CLNT", 3, 0, "Mandant", "", "", true}, {2, "MATNR", "CHAR", 18, 0, "Номер материала", "", "", true},
		{3, "WERKS", "CHAR", 4, 0, "Завод", "", "", true}, {4, "MENGE", "QUAN", 13, 0, "Количество", "", "", false},
	}}
	reader.tableData["MARA"] = []map[string]string{{"MANDT": "100", "MATNR": "M001", "MTART": "FERT"}, {"MANDT": "100", "MATNR": "M002", "MTART": "HALB"}}
	reader.tableData["MARC"] = []map[string]string{{"MANDT": "100", "MATNR": "M001", "WERKS": "1000", "MENGE": "12.5"}, {"MANDT": "100", "MATNR": "M002", "WERKS": "2000", "MENGE": "7.5"}}

	eng := NewEngine(Options{StateDir: t.TempDir(), Now: func() time.Time { return time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC) }})
	t.Cleanup(func() { _ = eng.Close() })

	maraRes, err := eng.Fetch(ctx, reader, "DEV", "ws-1", "dev-scope", FetchRequest{
		Table: "MARA", Fields: []string{"MATNR", "MTART"}, Where: "MTART = 'FERT'", ColumnLabels: map[string]string{"MTART": "Тип ОЗМ"},
	})
	if err != nil || maraRes.Columns[0].Description != "Номер материала" || maraRes.Columns[1].Label != "Тип ОЗМ" || maraRes.Columns[1].Description != "Вид материала" {
		t.Fatalf("Fetch MARA failed: %+v err=%v", maraRes, err)
	}
	maraMeta, err := eng.GetDatasetMeta("ws-1", maraRes.DatasetID)
	if err != nil || maraMeta.QueryPlan == nil || maraMeta.QueryPlan.Kind != "fetch" || len(maraMeta.QueryPlan.Nodes) != 1 ||
		maraMeta.QueryPlan.Nodes[0].Where != "MTART = 'FERT'" || maraMeta.QueryPlan.Nodes[0].DatasetID != maraRes.DatasetID {
		t.Fatalf("MARA QueryPlan mismatch: %+v err=%v", maraMeta, err)
	}

	ddRes, err := eng.Fetch(ctx, reader, "DEV_DATA", "ws-1", "dev-data-scope", FetchRequest{Table: "MARA", Fields: []string{"MATNR", "MTART"}, Where: "MTART = 'FERT'"})
	if err != nil || ddRes.Env != "DEV_DATA" || ddRes.RowCount == 0 {
		t.Fatalf("Fetch DEV_DATA failed: %+v err=%v", ddRes, err)
	}
	ddMeta, err := eng.GetDatasetMeta("ws-1", ddRes.DatasetID)
	if err != nil || ddMeta.Env != "DEV_DATA" || ddMeta.QueryPlan == nil || len(ddMeta.QueryPlan.Nodes) != 1 || ddMeta.QueryPlan.Nodes[0].Env != "DEV_DATA" {
		t.Fatalf("DEV_DATA meta/plan mismatch: %+v err=%v", ddMeta, err)
	}

	marcRes, err := eng.Fetch(ctx, reader, "DEV", "ws-1", "dev-scope", FetchRequest{Table: "MARC", Fields: []string{"MATNR", "WERKS", "MENGE"}, Where: "WERKS = '1000'"})
	if err != nil {
		t.Fatalf("Fetch MARC: %v", err)
	}
	compRes, err := eng.Compose(ctx, "ws-1", ComposeRequest{
		Sources: []ComposeSourceRef{{DatasetID: maraRes.DatasetID, Alias: "m"}, {DatasetID: marcRes.DatasetID, Alias: "c"}},
		Joins:   []ComposeJoin{{Type: "inner", Left: "m", Right: "c", On: []ComposeJoinOn{{LeftColumn: "MATNR", RightColumn: "MATNR"}}}},
		Select:  []ComposeSelectItem{{Source: "m", Column: "MATNR", Alias: "mat_code"}, {Source: "c", Column: "WERKS", Label: "Площадка"}, {Source: "c", Column: "MENGE"}},
	})
	if err != nil {
		t.Fatalf("Compose: %v", err)
	}
	compMeta, err := eng.GetDatasetMeta("ws-1", compRes.DatasetID)
	if err != nil || compMeta.QueryPlan == nil || compMeta.QueryPlan.Kind != "compose" || len(compMeta.QueryPlan.Nodes) != 2 || len(compMeta.QueryPlan.Joins) != 1 ||
		compMeta.QueryPlan.Joins[0].Type != "inner" || compMeta.QueryPlan.Joins[0].LeftAlias != "m" || compMeta.QueryPlan.Joins[0].RightAlias != "c" ||
		compMeta.Schema[0].Description != "Номер материала" || compMeta.Schema[1].Label != "Площадка" || compMeta.Schema[1].Description != "Завод" {
		t.Fatalf("Compose meta/plan mismatch: %+v err=%v", compMeta, err)
	}

	qRes, err := eng.Query(ctx, "ws-1", QueryRequest{
		Datasets:    []QueryDatasetRef{{Alias: "m", DatasetID: maraRes.DatasetID}, {Alias: "c", DatasetID: marcRes.DatasetID}},
		SQL:         `SELECT m.MATNR, c.WERKS, SUM(c.MENGE) AS "Сумма заказа" FROM m INNER JOIN c ON m.MATNR = c.MATNR GROUP BY m.MATNR, c.WERKS`,
		Materialize: true,
	})
	if err != nil {
		t.Fatalf("Query materialized: %v", err)
	}
	qMeta, err := eng.GetDatasetMeta("ws-1", qRes.DatasetID)
	if err != nil || len(qMeta.Schema) != 3 || qMeta.Schema[2].Name != "col_3" || qMeta.Schema[2].Label != "Сумма заказа" ||
		qMeta.Schema[0].Description != "Номер материала" || qMeta.QueryPlan == nil || qMeta.QueryPlan.Kind != "query" ||
		len(qMeta.QueryPlan.Nodes) != 2 || len(qMeta.QueryPlan.Joins) != 1 || qMeta.QueryPlan.Joins[0].LeftAlias != "m" || qMeta.QueryPlan.Joins[0].RightAlias != "c" {
		t.Fatalf("Query meta/plan mismatch: %+v err=%v", qMeta, err)
	}

	csvExp, err := eng.ExportDataset(ctx, "ws-1", DatasetExportRequest{DatasetID: qRes.DatasetID, Format: "csv", Columns: []string{"col_3", "MATNR"}, UseLabels: true})
	if err != nil {
		t.Fatalf("Export CSV: %v", err)
	}
	csvRaw, _ := base64.StdEncoding.DecodeString(csvExp.ContentBase64)
	if strings.Split(string(csvRaw), "\n")[0] != "Сумма заказа,Номер материала" {
		t.Fatalf("CSV header mismatch: %q", string(csvRaw))
	}

	jsonExp, err := eng.ExportDataset(ctx, "ws-1", DatasetExportRequest{DatasetID: qRes.DatasetID, Format: "json", Columns: []string{"col_3"}, UseLabels: true})
	if err != nil {
		t.Fatalf("Export JSON: %v", err)
	}
	jsonRaw, _ := base64.StdEncoding.DecodeString(jsonExp.ContentBase64)
	var jsonRows []map[string]any
	if err := json.Unmarshal(jsonRaw, &jsonRows); err != nil || len(jsonRows) == 0 || jsonRows[0]["Сумма заказа"] == nil {
		t.Fatalf("JSON export mismatch: %+v err=%v", jsonRows, err)
	}

	xlsxExp, err := eng.ExportDataset(ctx, "ws-1", DatasetExportRequest{DatasetID: qRes.DatasetID, Format: "xlsx", Columns: []string{"col_3", "MATNR"}, UseLabels: true})
	if err != nil {
		t.Fatalf("Export XLSX: %v", err)
	}
	xlsxRaw, _ := base64.StdEncoding.DecodeString(xlsxExp.ContentBase64)
	zr, err := zip.NewReader(bytes.NewReader(xlsxRaw), int64(len(xlsxRaw)))
	if err != nil {
		t.Fatalf("open xlsx zip: %v", err)
	}
	var sheetXML string
	for _, f := range zr.File {
		if f.Name == "xl/worksheets/sheet1.xml" {
			rc, _ := f.Open()
			b, _ := io.ReadAll(rc)
			_ = rc.Close()
			sheetXML = string(b)
		}
	}
	if !strings.Contains(sheetXML, "Сумма заказа") || !strings.Contains(sheetXML, "Номер материала") {
		t.Fatalf("XLSX labeled headers missing: %s", sheetXML)
	}
}

func TestNormalizeColumnLabelsValidation(t *testing.T) {
	t.Parallel()
	if _, err := normalizeColumnLabels(map[string]string{"MATNR": strings.Repeat("Я", 121)}); err == nil {
		t.Fatal("expected error for label > 120 UTF-8 runes")
	}
	tooMany := make(map[string]string, 101)
	for i := range 101 {
		tooMany[fmt.Sprintf("C%d", i)] = "ok"
	}
	if _, err := normalizeColumnLabels(tooMany); err == nil {
		t.Fatal("expected error for > 100 columnLabels")
	}
}
