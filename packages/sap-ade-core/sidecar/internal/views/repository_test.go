package views

import (
	"context"
	"strings"
	"testing"
)

func TestRepositoryReaderAndWhereUsedNormalization(t *testing.T) {
	ctx := context.Background()
	prof := Profile{ID: "p1", System: "S4D", Client: "100", BaseURL: "https://sap.example"}
	r := NewRepositoryReader(RepositoryReaderDeps{
		LoadContext: func(_ context.Context, wsID string) (*BoundContext, error) {
			return &BoundContext{Workspace: Workspace{ID: wsID}, Profile: prof}, nil
		},
		ReadSap: func(_ context.Context, _ Profile, tool string, args map[string]any) (map[string]any, error) {
			switch tool {
			case "sap_repository_children":
				return map[string]any{"limitReached": false, "objects": []any{
					map[string]any{"name": "ZCL_B", "type": "CLAS", "devclass": "ZPKG"},
					map[string]any{"name": "ZSUB", "type": "DEVC", "devclass": "ZPKG"},
				}}, nil
			case "sap_search_objects":
				return map[string]any{"limitReached": false, "objects": []any{
					map[string]any{"name": "ZOBJ_" + strVal(args, "type"), "type": firstNonEmptyStr(strVal(args, "type"), "CLAS"), "devclass": "ZPKG"},
				}}, nil
			case "sap_read_source":
				return map[string]any{"type": "CLASS", "name": "ZCL_BIG", "lines": []any{strings.Repeat("A", 30000), strings.Repeat("B", 30000)}}, nil
			}
			return nil, nil
		},
	})

	page, err := r.Children(ctx, RepositoryChildrenInput{WorkspaceID: "ws-1", Parent: &RepositoryParent{Type: "DEVC", Name: "ZPKG"}})
	if err != nil || len(page.Entries) != 2 || page.Entries[0].Type != "DEVC" {
		t.Fatalf("Children ordering failed: %+v err=%v", page, err)
	}
	ddicRaw, err := r.Search(ctx, RepositorySearchInput{WorkspaceID: "ws-1", Query: "ZOBJ*", TypeGroup: "DDIC"})
	if err != nil || len(ddicRaw.(*DdicSearchResult).Items) != len(repoDdicTypes) {
		t.Fatalf("DDIC search failed: %+v err=%v", ddicRaw, err)
	}
	src, err := r.Source(ctx, RepositorySourceInput{WorkspaceID: "ws-1", ObjectType: "CLAS", ObjectName: "ZCL_BIG"})
	if err != nil || !src.Truncated {
		t.Fatalf("expected truncated source preview, got %+v err=%v", src, err)
	}
	wu := NormalizeWhereUsedHits(map[string]any{"hits": []any{map[string]any{"objectType": "PROG", "objectName": "", "include": "ZCL_DEMO======================CP"}}})
	hit := wu["hits"].([]any)[0].(map[string]any)
	if hit["objectName"] == "" {
		t.Fatalf("expected normalized objectName, got %+v", hit)
	}
}
