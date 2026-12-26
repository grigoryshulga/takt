package views

import (
	"context"
	"encoding/json"
	"testing"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/store"
)

func TestClassifySapEnvironmentTone(t *testing.T) {
	cases := []struct {
		p    map[string]any
		want string
	}{
		{map[string]any{"env": "PRD"}, "prd"},
		{map[string]any{"tier": "QAS"}, "test"},
		{map[string]any{"defaultEnv": "DEV"}, "dev"},
		{map[string]any{"system": "S4P", "label": "Production"}, "prd"},
		{map[string]any{"system": "S4T"}, "test"},
		{map[string]any{"system": "S4D"}, "dev"},
		{map[string]any{"system": "XYZ"}, "neutral"},
	}
	for _, tc := range cases {
		if got := ClassifySapEnvironmentTone(tc.p); got != tc.want {
			t.Errorf("ClassifySapEnvironmentTone(%v) = %q, want %q", tc.p, got, tc.want)
		}
	}
}

func TestCollectBindingsSummaryThreadScopedAndCollisions(t *testing.T) {
	ctx := context.Background()
	kv := store.NewMemoryStore()
	mustPut := func(k string, v any) {
		b, _ := json.Marshal(v)
		if err := kv.Set(ctx, k, b); err != nil {
			t.Fatal(err)
		}
	}
	mustPut("sap-settings", map[string]any{
		"profiles": map[string]any{
			"dev-1": map[string]any{
				"id": "dev-1", "name": "DEV ERP", "system": "S4D", "client": "100", "baseUrl": "https://sap.example",
				"env": "DEV", "password": "secret-password",
			},
		},
	})
	fp := "fp1"
	tb1 := map[string]any{
		"threadId": "th-1", "profileId": "dev-1", "routeFingerprint": fp, "activeEnv": "DEV",
		"updatedAt": "2026-12-20T10:00:00Z", "originWorkspaceId": "ws-1",
		"contexts": map[string]any{
			"dev-1|" + fp + "|DEV": map[string]any{
				"workspaceId": "ws-1",
				"transports":  []string{"S4DK900001"},
				"baselines":   map[string]any{"CLASS:ZCL_SHARED": map[string]any{"transport": "S4DK900001"}},
			},
		},
	}
	tb2 := map[string]any{
		"threadId": "th-2", "profileId": "dev-1", "routeFingerprint": fp, "activeEnv": "DEV",
		"updatedAt": "2026-12-20T11:00:00Z", "originWorkspaceId": "ws-2",
		"contexts": map[string]any{
			"dev-1|" + fp + "|DEV": map[string]any{
				"workspaceId": "ws-2",
				"transports":  []string{"S4DK900002"},
				"baselines":   map[string]any{"CLASS:ZCL_SHARED": map[string]any{"transport": "S4DK900002"}},
			},
		},
	}
	mustPut(canonical.ThreadBindingKeyPrefix+"th-1", tb1)
	mustPut(canonical.ThreadBindingKeyPrefix+"th-2", tb2)
	mustPut(TransportMetaKey("ws-1"), map[string]any{"S4DK900001": map[string]any{"description": "Feat 1", "status": "D", "objectCount": 3}})

	res, err := CollectBindingsSummary(ctx, CollectBindingsSummaryDeps{
		Storage: kv,
		ListWorkspaces: func(context.Context) ([]Workspace, error) {
			return []Workspace{
				{ID: "ws-1", Path: "/wt/1", Kind: "worktree"},
				{ID: "ws-2", Path: "/wt/2", Kind: "worktree"},
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("CollectBindingsSummary: %v", err)
	}
	s1 := res["/wt/1"]
	if s1.ProfileID != "dev-1" || s1.SystemID != "S4D" || s1.EnvironmentTone != "dev" {
		t.Fatalf("unexpected summary: %+v", s1)
	}
	if len(s1.Transports) != 1 || s1.Transports[0].Description != "Feat 1" || s1.Transports[0].ObjectCount != 3 {
		t.Fatalf("unexpected transports: %+v", s1.Transports)
	}
	if s1.CollisionCount != 1 || len(s1.CollisionTargets) != 1 || s1.CollisionTargets[0] != "CLASS ZCL_SHARED" {
		t.Fatalf("expected collision on CLASS ZCL_SHARED, got %+v", s1)
	}
	raw, _ := json.Marshal(res)
	if string(raw) == "" || contains(string(raw), "secret-password") {
		t.Fatalf("secret leaked in summary")
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
