package engine

import (
	"testing"

	"sap-ade-sidecar/internal/domain/policy"
)

func TestResolveDatagenTarget(t *testing.T) {
	baseLandscape := ProfileRecord{
		ID:         "erp-main",
		Label:      "ERP Landscape",
		DefaultEnv: "DEV",
		Environments: map[string]LandscapeEnvironment{
			"DEV": {
				Env:     "DEV",
				System:  "RD0",
				Client:  "100",
				BaseURL: "https://rd0.example.invalid",
				Enabled: true,
			},
			"DEV_DATA": {
				Env:     "DEV_DATA",
				System:  "RD0",
				Client:  "800",
				BaseURL: "https://rd0.example.invalid",
				Enabled: true,
			},
			"TEST": {
				Env:     "TEST",
				System:  "RT0",
				Client:  "800",
				BaseURL: "https://rt0.example.invalid",
				Enabled: true,
			},
			"SAND": {
				Env:     "SAND",
				System:  "RS0",
				Client:  "800",
				BaseURL: "https://rs0.example.invalid",
				Enabled: true,
			},
			"PRD": {
				Env:     "PRD",
				System:  "RP0",
				Client:  "800",
				BaseURL: "https://rp0.example.invalid",
				Enabled: true,
			},
		},
	}

	t.Run("PRD always fails closed", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, policy.EnvPRD)
		if got.Available || got.StandID != "" || got.Reason != "PRD_FORBIDDEN" {
			t.Fatalf("expected PRD_FORBIDDEN, got %+v", got)
		}
	})

	t.Run("DEV routes to DEV_DATA and never client 100", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, policy.EnvDEV)
		if !got.Available || got.StandID != "rd0-800" || got.TargetEnv != "DEV_DATA" {
			t.Fatalf("expected rd0-800 on DEV_DATA, got %+v", got)
		}
	})

	t.Run("DEV without DEV_DATA fails closed and never falls back to rd0-100", func(t *testing.T) {
		noDevData := ProfileRecord{
			ID:         "erp-dev-only",
			Label:      "ERP DEV",
			DefaultEnv: "DEV",
			Environments: map[string]LandscapeEnvironment{
				"DEV": {
					Env:     "DEV",
					System:  "RD0",
					Client:  "100",
					BaseURL: "https://rd0.example.invalid",
					Enabled: true,
				},
			},
		}
		got := ResolveDatagenTarget(noDevData, policy.EnvDEV)
		if got.Available || got.StandID != "" || got.Reason != "DEV_DATA_NOT_CONFIGURED" {
			t.Fatalf("expected DEV_DATA_NOT_CONFIGURED, got %+v", got)
		}
	})

	t.Run("DEV with disabled DEV_DATA fails closed", func(t *testing.T) {
		disabled := ProfileRecord{
			ID:         "erp-disabled-devdata",
			Label:      "ERP DEV",
			DefaultEnv: "DEV",
			Environments: map[string]LandscapeEnvironment{
				"DEV":      baseLandscape.Environments["DEV"],
				"DEV_DATA": {Env: "DEV_DATA", System: "RD0", Client: "800", BaseURL: "https://rd0.example.invalid", Enabled: false},
			},
		}
		got := ResolveDatagenTarget(disabled, policy.EnvDEV)
		if got.Available || got.StandID != "" || got.Reason != "DEV_DATA_NOT_CONFIGURED" {
			t.Fatalf("expected DEV_DATA_NOT_CONFIGURED for disabled DEV_DATA, got %+v", got)
		}
	})

	t.Run("DEV_DATA resolves directly", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, policy.EnvDevData)
		if !got.Available || got.StandID != "rd0-800" || got.TargetEnv != "DEV_DATA" {
			t.Fatalf("expected rd0-800 on DEV_DATA, got %+v", got)
		}
	})

	t.Run("TEST resolves to rt0-800", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, policy.EnvTEST)
		if !got.Available || got.StandID != "rt0-800" || got.TargetEnv != "TEST" {
			t.Fatalf("expected rt0-800 on TEST, got %+v", got)
		}
	})

	t.Run("SAND resolves to rs0-800 and respects explicit datagenStandId", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, policy.EnvSAND)
		if !got.Available || got.StandID != "rs0-800" || got.TargetEnv != "SAND" {
			t.Fatalf("expected rs0-800 on SAND, got %+v", got)
		}

		custom := ProfileRecord{
			ID:         "erp-sand-custom",
			Label:      "ERP Sandbox",
			DefaultEnv: "SAND",
			Environments: map[string]LandscapeEnvironment{
				"SAND": {
					Env:            "SAND",
					System:         "RS0",
					Client:         "800",
					BaseURL:        "https://rs0.example.invalid",
					Enabled:        true,
					DatagenStandID: "sand-custom-01",
				},
			},
		}
		gotCustom := ResolveDatagenTarget(custom, policy.EnvSAND)
		if !gotCustom.Available || gotCustom.StandID != "sand-custom-01" || gotCustom.TargetEnv != "SAND" {
			t.Fatalf("expected sand-custom-01 on SAND, got %+v", gotCustom)
		}
		pub := custom.ToPublicEnvironments()
		if pub["SAND"].DatagenStandID != "sand-custom-01" {
			t.Fatalf("expected ToPublicEnvironments to preserve DatagenStandID, got %+v", pub["SAND"])
		}
	})

	t.Run("PRD-identified system fails closed even under non-PRD contour or explicit override", func(t *testing.T) {
		for _, sid := range []string{"RP0", "EP0", "S4P", "erp-prd-800"} {
			rec := ProfileRecord{
				ID:         "bad-prd",
				Label:      "Production System",
				DefaultEnv: "TEST",
				Environments: map[string]LandscapeEnvironment{
					"TEST": {
						Env:            "TEST",
						System:         sid,
						Client:         "800",
						BaseURL:        "https://prd.example.invalid",
						Enabled:        true,
						DatagenStandID: "forced-stand",
					},
				},
			}
			got := ResolveDatagenTarget(rec, policy.EnvTEST)
			if got.Available || got.StandID != "" || got.Reason != "PRD_FORBIDDEN" {
				t.Fatalf("system %q: expected PRD_FORBIDDEN, got %+v", sid, got)
			}
		}
	})

	t.Run("empty activeEnv defaults to profile primary env", func(t *testing.T) {
		got := ResolveDatagenTarget(baseLandscape, "")
		if !got.Available || got.StandID != "rd0-800" || got.TargetEnv != "DEV_DATA" {
			t.Fatalf("expected primary DEV to route to rd0-800, got %+v", got)
		}
	})

	t.Run("PRD datagenStandId override fails closed even on non-PRD system", func(t *testing.T) {
		for _, badStand := range []string{"rp0-800", "erp-prd-800", "s4p-800", "prod-main"} {
			rec := ProfileRecord{
				ID:         "sand-bad-override",
				Label:      "Sandbox",
				DefaultEnv: "SAND",
				Environments: map[string]LandscapeEnvironment{
					"SAND": {
						Env:            "SAND",
						System:         "RS0",
						Client:         "800",
						BaseURL:        "https://rs0.example.invalid",
						Enabled:        true,
						DatagenStandID: badStand,
					},
				},
			}
			got := ResolveDatagenTarget(rec, policy.EnvSAND)
			if got.Available || got.StandID != "" || got.Reason != "PRD_FORBIDDEN" {
				t.Fatalf("stand %q: expected PRD_FORBIDDEN, got %+v", badStand, got)
			}
		}
	})

	t.Run("misconfigured DEV_DATA pointing at client 100 fails closed", func(t *testing.T) {
		for _, envEntry := range []LandscapeEnvironment{
			{Env: "DEV_DATA", System: "RD0", Client: "100", BaseURL: "https://rd0.example.invalid", Enabled: true},
			{Env: "DEV_DATA", System: "RD0", Client: "800", BaseURL: "https://rd0.example.invalid", Enabled: true, DatagenStandID: "rd0-100"},
		} {
			rec := ProfileRecord{
				ID:         "dev-client-100",
				Label:      "ERP DEV",
				DefaultEnv: "DEV",
				Environments: map[string]LandscapeEnvironment{
					"DEV":      baseLandscape.Environments["DEV"],
					"DEV_DATA": envEntry,
				},
			}
			got := ResolveDatagenTarget(rec, policy.EnvDEV)
			if got.Available || got.StandID != "" || got.Reason != "DEV_DATA_NOT_CONFIGURED" {
				t.Fatalf("entry %+v: expected DEV_DATA_NOT_CONFIGURED, got %+v", envEntry, got)
			}
		}
	})

	t.Run("shared multi-contour label mentioning PRD does not block DEV or TEST", func(t *testing.T) {
		labeled := baseLandscape
		labeled.Label = "ERP DEV / TEST / PRD"
		devGot := ResolveDatagenTarget(labeled, policy.EnvDEV)
		if !devGot.Available || devGot.StandID != "rd0-800" || devGot.TargetEnv != "DEV_DATA" {
			t.Fatalf("expected rd0-800 on DEV, got %+v", devGot)
		}
		testGot := ResolveDatagenTarget(labeled, policy.EnvTEST)
		if !testGot.Available || testGot.StandID != "rt0-800" || testGot.TargetEnv != "TEST" {
			t.Fatalf("expected rt0-800 on TEST, got %+v", testGot)
		}
		prdGot := ResolveDatagenTarget(labeled, policy.EnvPRD)
		if prdGot.Available || prdGot.Reason != "PRD_FORBIDDEN" {
			t.Fatalf("expected PRD_FORBIDDEN on PRD, got %+v", prdGot)
		}
	})
}
