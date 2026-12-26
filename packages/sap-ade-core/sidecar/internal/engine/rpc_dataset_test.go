package engine

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/dataengine"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
)

func decodeDatasetRPCData(t *testing.T, data any, dst any) {
	t.Helper()
	b, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal rpc data: %v", err)
	}
	if err := json.Unmarshal(b, dst); err != nil {
		t.Fatalf("unmarshal rpc data: %v", err)
	}
}

func TestDatasetDirectRPCsAndAuditDiscipline(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. All 5 sap.dataset.* methods must be registered in DefaultRPCManifest as read-only non-stateful.
	for _, method := range []string{
		"sap.dataset.meta",
		"sap.dataset.page",
		"sap.dataset.aggregate",
		"sap.dataset.distinct",
		"sap.dataset.export",
	} {
		entry, ok := protocol.LookupRPCManifest(method)
		if !ok {
			t.Fatalf("%s must be registered in DefaultRPCManifest", method)
		}
		if entry.Access != protocol.AccessReadOnly || entry.Stateful {
			t.Fatalf("%s manifest entry = %+v, want read-only non-stateful", method, entry)
		}
	}

	ws := protocol.WorkspaceRef{ID: "ws-ds", Name: "wt", Path: t.TempDir(), Branch: "main", HostId: "local"}
	wsProv := &ctxReadWorkspaceStub{
		workspaces: []protocol.WorkspaceRef{ws},
		focused:    &protocol.FocusedContext{WorkspaceId: ws.ID, HostId: "local"},
	}
	eng, err := New(Options{
		StateDir:  t.TempDir(),
		Workspace: wsProv,
		KVStore:   openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("engine.New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })

	// 2. Seed a local dataset with DDIC descriptions, labels, DATS column, and QueryPlan.
	meta, err := eng.dataEngine.Datasets().CreateDataset(ctx, dataengine.CreateDatasetInput{
		WorkspaceID: ws.ID,
		TableName:   "MARA",
		Env:         "TEST",
		Columns: []dataengine.ColumnSchema{
			{Name: "MATNR", Label: "Материал", Description: "Номер материала", SAPType: "CHAR", SQLiteType: "TEXT", Length: 18, Key: true},
			{Name: "WERKS", Description: "Завод", SAPType: "CHAR", SQLiteType: "TEXT", Length: 4},
			{Name: "ERSDA", Description: "Дата создания", SAPType: "DATS", SQLiteType: "TEXT", Length: 8},
			{Name: "MENGE", Label: "Количество", SAPType: "QUAN", SQLiteType: "REAL", Length: 13},
		},
		PrimaryKey: []string{"MATNR"},
		Rows: []map[string]string{
			{"MATNR": "M001", "WERKS": "1000", "ERSDA": "20260115", "MENGE": "10"},
			{"MATNR": "M002", "WERKS": "1000", "ERSDA": "20260220", "MENGE": "25"},
			{"MATNR": "M003", "WERKS": "2000", "ERSDA": "20260325", "MENGE": "5"},
		},
		QueryPlan: &dataengine.DatasetQueryPlan{
			Kind: "fetch",
			Nodes: []dataengine.DatasetQueryPlanNode{
				{Table: "MARA", Env: "TEST", RowCount: 3, Where: "ERSDA >= '20260101'"},
			},
			Where: []string{"ERSDA >= '20260101'"},
		},
	})
	if err != nil {
		t.Fatalf("CreateDataset: %v", err)
	}

	// 3. sap.dataset.meta
	metaRes := callEngineRPC(t, eng, "sap.dataset.meta", map[string]any{
		"workspaceId": ws.ID,
		"datasetId":   meta.DatasetID,
	})
	if !metaRes.OK {
		t.Fatalf("sap.dataset.meta failed: %s", metaRes.Error)
	}
	var gotMeta dataengine.DatasetMetadata
	decodeDatasetRPCData(t, metaRes.Data, &gotMeta)
	if gotMeta.QueryPlan == nil || gotMeta.QueryPlan.Kind != "fetch" || len(gotMeta.QueryPlan.Nodes) != 1 {
		t.Fatalf("unexpected QueryPlan from sap.dataset.meta: %+v", gotMeta.QueryPlan)
	}
	if gotMeta.Schema[0].Label != "Материал" || gotMeta.Schema[1].Description != "Завод" {
		t.Fatalf("unexpected schema labels/descriptions: %+v", gotMeta.Schema)
	}

	// 4. sap.dataset.page with DATS between + sorting
	pageRes := callEngineRPC(t, eng, "sap.dataset.page", map[string]any{
		"workspaceId": ws.ID,
		"datasetId":   meta.DatasetID,
		"sortBy":      "MENGE",
		"sortDir":     "desc",
		"filters": []map[string]any{
			{"field": "ERSDA", "op": "between", "value": "2026-01-01", "valueTo": "2026-02-28"},
		},
	})
	if !pageRes.OK {
		t.Fatalf("sap.dataset.page failed: %s", pageRes.Error)
	}
	var gotPage dataengine.DatasetPageResult
	decodeDatasetRPCData(t, pageRes.Data, &gotPage)
	if gotPage.TotalFiltered != 2 || len(gotPage.Rows) != 2 || gotPage.Rows[0]["MATNR"] != "M002" {
		t.Fatalf("unexpected page result: %+v", gotPage)
	}

	// 5. sap.dataset.distinct
	distRes := callEngineRPC(t, eng, "sap.dataset.distinct", map[string]any{
		"workspaceId": ws.ID,
		"datasetId":   meta.DatasetID,
		"field":       "WERKS",
		"filters": []map[string]any{
			{"field": "WERKS", "op": "eq", "value": "2000"},
		},
	})
	if !distRes.OK {
		t.Fatalf("sap.dataset.distinct failed: %s", distRes.Error)
	}
	var gotDist dataengine.DatasetDistinctResult
	decodeDatasetRPCData(t, distRes.Data, &gotDist)
	if gotDist.TotalDistinct != 2 || gotDist.Values[0].Value != "1000" || gotDist.Values[0].Count != 2 {
		t.Fatalf("unexpected distinct result: %+v", gotDist)
	}

	// 6. sap.dataset.aggregate with stale sortBy fallback
	aggRes := callEngineRPC(t, eng, "sap.dataset.aggregate", map[string]any{
		"workspaceId": ws.ID,
		"datasetId":   meta.DatasetID,
		"groupBy":     []string{"WERKS"},
		"metrics":     []map[string]any{{"op": "sum", "field": "MENGE", "alias": "total_qty"}},
		"sortBy":      "non_existent_metric",
	})
	if !aggRes.OK {
		t.Fatalf("sap.dataset.aggregate failed: %s", aggRes.Error)
	}
	var gotAgg dataengine.DatasetAggregateResult
	decodeDatasetRPCData(t, aggRes.Data, &gotAgg)
	if len(gotAgg.Groups) != 2 {
		t.Fatalf("unexpected aggregate groups: %+v", gotAgg.Groups)
	}

	// 7. Verify ZERO audit log entries were recorded for meta/page/distinct/aggregate.
	auditBefore, err := eng.audit.Query(ctx, store.AuditQuery{WorkspaceID: ws.ID, Limit: 50})
	if err != nil {
		t.Fatalf("audit.Query before export: %v", err)
	}
	for _, ev := range auditBefore.Events {
		if ev.Operation != nil && strings.HasPrefix(*ev.Operation, "sap.dataset.") {
			t.Fatalf("unexpected audit event before export: %+v", ev)
		}
	}

	// 8. sap.dataset.export with columns + useLabels=true MUST record audit event.
	expRes := callEngineRPC(t, eng, "sap.dataset.export", map[string]any{
		"workspaceId": ws.ID,
		"datasetId":   meta.DatasetID,
		"format":      "csv",
		"columns":     []string{"MATNR", "WERKS"},
		"useLabels":   true,
	})
	if !expRes.OK {
		t.Fatalf("sap.dataset.export failed: %s", expRes.Error)
	}
	var gotExp dataengine.DatasetExportResult
	decodeDatasetRPCData(t, expRes.Data, &gotExp)
	rawCSV, _ := base64.StdEncoding.DecodeString(gotExp.ContentBase64)
	header := strings.Split(string(rawCSV), "\n")[0]
	if header != "Материал,Завод" {
		t.Fatalf("export CSV header = %q, want 'Материал,Завод'", header)
	}

	auditAfter, err := eng.audit.Query(ctx, store.AuditQuery{WorkspaceID: ws.ID, Operation: "sap.dataset.export", Limit: 10})
	if err != nil {
		t.Fatalf("audit.Query after export: %v", err)
	}
	if len(auditAfter.Events) != 1 || auditAfter.Events[0].Outcome != "ok" {
		t.Fatalf("expected exactly 1 OK audit event for sap.dataset.export, got %+v", auditAfter.Events)
	}
}
