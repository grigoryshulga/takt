package views

import (
	"context"
	"testing"

	"sap-ade-sidecar/internal/store"
)

func TestTransportReaderPagesAndPackages(t *testing.T) {
	ctx := context.Background()
	kv := store.NewMemoryStore()
	prof := Profile{ID: "p1", System: "S4D", Client: "100", BaseURL: "https://sap.example"}
	saved := SavedBinding{
		Profile:    prof,
		Transports: []string{"S4DK900001"},
		Baselines:  map[string]BaselineRecord{"CLASS:ZCL_REPO": {Repository: true, PackageName: "ZPKG_CHILD"}},
	}
	reader := NewTransportReader(TransportReaderDeps{
		Storage: kv,
		LoadBoundContext: func(_ context.Context, wsID, _ string, _ bool) (*BoundContext, error) {
			return &BoundContext{Workspace: Workspace{ID: wsID}, Profile: prof, Saved: saved}, nil
		},
		ReadSap: func(_ context.Context, _ Profile, _ string, args map[string]any) (map[string]any, error) {
			return map[string]any{
				"header":                     map[string]any{"trkorr": args["transport"], "text": "Feature TR", "status": "D"},
				"packageLookupIncomplete":    false,
				"packageHierarchyIncomplete": false,
				"packageParents":             map[string]any{"ZPKG_CHILD": "ZPKG_ROOT"},
				"objects": []any{
					map[string]any{"type": "CLAS", "name": "ZCL_DEMO", "packageName": "ZPKG_CHILD"},
					map[string]any{"type": "TABL", "name": "ZTAB_X", "packageName": "ZPKG_ROOT"},
				},
			}, nil
		},
	})

	flat, err := reader.FlatPage(ctx, "ws-1", FlatPageInput{Number: "S4DK900001"})
	if err != nil || flat.Total != 2 || flat.Text != "Feature TR" {
		t.Fatalf("FlatPage failed: %+v err=%v", flat, err)
	}
	if _, err := reader.FlatPage(ctx, "ws-1", FlatPageInput{Number: "S4DK900001", Offset: 7}); err == nil {
		t.Fatal("expected invalid page offset error")
	}

	tp, err := reader.TransportPackages(ctx, "ws-1", &BoundContext{Profile: prof}, TransportPackagesInput{Number: "S4DK900001"})
	if err != nil || tp.Total != 2 || len(tp.Groups) != 1 || *tp.Groups[0].Name != "ZPKG_ROOT" {
		t.Fatalf("TransportPackages root failed: %+v err=%v", tp, err)
	}
	sum, err := reader.RefreshPackageTransport(ctx, "ws-1", RefreshPackageTransportInput{Number: "S4DK900001"})
	if err != nil || sum.Total != 2 {
		t.Fatalf("RefreshPackageTransport failed: %+v err=%v", sum, err)
	}
	wsPkg, err := reader.WorkspacePackages(ctx, "ws-1", saved, PackagePageInput{})
	if err != nil || wsPkg.Total != 3 || len(wsPkg.Summaries) != 1 {
		t.Fatalf("WorkspacePackages failed: %+v err=%v", wsPkg, err)
	}
}
