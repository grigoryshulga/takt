package views

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"sap-ade-sidecar/internal/sap"
)

func TestListTransportsForProfileFiltersTasksAndValidatesStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"transports": []any{
				map[string]any{"trkorr": "S4DK900001", "text": "Parent TR"},
				map[string]any{"trkorr": "S4DK900002", "strkorr": "S4DK900001", "text": "Task"},
			},
		})
	}))
	defer srv.Close()
	pool := sap.NewClientPool()
	defer pool.Close()

	prof := Profile{BaseURL: srv.URL, System: "S4D", Client: "100", User: "DEVUSER", Password: "secret"}
	res, err := ListTransportsForProfile(context.Background(), pool, prof, "D")
	if err != nil || len(res.Transports) != 1 || res.Transports[0].Number != "S4DK900001" {
		t.Fatalf("unexpected transports: %+v err=%v", res, err)
	}
	if _, err := ListTransportsForProfile(context.Background(), pool, prof, "X"); err == nil {
		t.Fatal("expected invalid status error")
	}
}
