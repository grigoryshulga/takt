package golden_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/domain/publishorder"
)

type goldenFile struct {
	SchemaVersion int `json:"schemaVersion"`
	Canonical     []struct {
		Name      string `json:"name"`
		Input     any    `json:"input"`
		Canonical string `json:"canonical"`
		Digest    string `json:"digest"`
	} `json:"canonical"`
	Hash []struct {
		Name  string `json:"name"`
		Input string `json:"input"`
		Hash  string `json:"hash"`
	} `json:"hash"`
	Keys struct {
		StorageKey []struct {
			WorkspaceID string `json:"workspaceId"`
			Expected    string `json:"expected"`
		} `json:"storageKey"`
		OperationJournalKey []struct {
			WorkspaceID string `json:"workspaceId"`
			Expected    string `json:"expected"`
		} `json:"operationJournalKey"`
		ClassKey []struct {
			Profile struct {
				BaseURL string `json:"baseUrl"`
				System  string `json:"system"`
				Client  string `json:"client"`
			} `json:"profile"`
			Name     string `json:"name"`
			Expected string `json:"expected"`
		} `json:"classKey"`
		SourceJournalKey []struct {
			Profile struct {
				BaseURL string `json:"baseUrl"`
				System  string `json:"system"`
				Client  string `json:"client"`
			} `json:"profile"`
			Object   string `json:"object"`
			Expected string `json:"expected"`
		} `json:"sourceJournalKey"`
		DestinationDigest []struct {
			Profile struct {
				BaseURL string `json:"baseUrl"`
				System  string `json:"system"`
				Client  string `json:"client"`
			} `json:"profile"`
			Expected string `json:"expected"`
		} `json:"destinationDigest"`
		NormalizeLines []struct {
			Name     string   `json:"name"`
			Input    string   `json:"input"`
			Expected []string `json:"expected"`
		} `json:"normalizeLines"`
	} `json:"keys"`
	EnvPolicy struct {
		ResolveSapEnvironment []struct {
			Name     string              `json:"name"`
			Profile  *policy.ProfileInfo `json:"profile"`
			Expected policy.Environment  `json:"expected"`
		} `json:"resolveSapEnvironment"`
		EvaluateEnvPolicy []struct {
			Name     string            `json:"name"`
			Policy   policy.Policy     `json:"policy"`
			Input    policy.EvalInput  `json:"input"`
			Expected policy.Evaluation `json:"expected"`
		} `json:"evaluateEnvPolicy"`
	} `json:"envPolicy"`
	AbapFormat []struct {
		Name     string             `json:"name"`
		Source   string             `json:"source"`
		Options  abap.FormatOptions `json:"options"`
		Expected struct {
			Formatted string `json:"formatted"`
			Changed   bool   `json:"changed"`
		} `json:"expected"`
	} `json:"abapFormat"`
	PublishOrder []struct {
		Name     string              `json:"name"`
		Steps    []publishorder.Step `json:"steps"`
		Expected struct {
			CycleWarnings [][]string `json:"cycleWarnings"`
			Order         []struct {
				OriginalIndex int                 `json:"originalIndex"`
				Target        publishorder.Target `json:"target"`
				Tier          int                 `json:"tier"`
				SubTier       string              `json:"subTier"`
				TierLabel     string              `json:"tierLabel"`
			} `json:"order"`
		} `json:"expected"`
	} `json:"publishOrder"`
}

func loadGolden(t *testing.T) goldenFile {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "canonical-golden.json"))
	if err != nil {
		t.Fatalf("read golden fixture: %v", err)
	}
	var g goldenFile
	if err := json.Unmarshal(raw, &g); err != nil {
		t.Fatalf("unmarshal golden fixture: %v", err)
	}
	return g
}

func TestGoldenParityCanonicalAndKeys(t *testing.T) {
	t.Parallel()
	g := loadGolden(t)
	for _, v := range g.Canonical {
		gotCan, err := canonical.CanonicalJSON(v.Input)
		if err != nil {
			t.Fatalf("canonical %s: %v", v.Name, err)
		}
		if gotCan != v.Canonical {
			t.Errorf("canonical %s:\ngot:  %s\nwant: %s", v.Name, gotCan, v.Canonical)
		}
		gotDig, err := canonical.Digest(v.Input)
		if err != nil {
			t.Fatalf("digest %s: %v", v.Name, err)
		}
		if gotDig != v.Digest {
			t.Errorf("digest %s: got %s, want %s", v.Name, gotDig, v.Digest)
		}
	}
	for _, v := range g.Hash {
		if got := canonical.Hash(v.Input); got != v.Hash {
			t.Errorf("hash %s: got %s, want %s", v.Name, got, v.Hash)
		}
	}
	for _, v := range g.Keys.StorageKey {
		if got := canonical.StorageKey(v.WorkspaceID); got != v.Expected {
			t.Errorf("storageKey %q: got %s, want %s", v.WorkspaceID, got, v.Expected)
		}
	}
	for _, v := range g.Keys.OperationJournalKey {
		if got := canonical.OperationJournalKey(v.WorkspaceID); got != v.Expected {
			t.Errorf("operationJournalKey %q: got %s, want %s", v.WorkspaceID, got, v.Expected)
		}
	}
	for _, v := range g.Keys.ClassKey {
		got, err := canonical.ClassKey(v.Profile.BaseURL, v.Profile.System, v.Profile.Client, v.Name)
		if err != nil || got != v.Expected {
			t.Errorf("classKey %s: got %s (%v), want %s", v.Name, got, err, v.Expected)
		}
	}
	for _, v := range g.Keys.SourceJournalKey {
		got, err := canonical.SourceJournalKey(v.Profile.BaseURL, v.Profile.System, v.Profile.Client, v.Object)
		if err != nil || got != v.Expected {
			t.Errorf("sourceJournalKey %s: got %s (%v), want %s", v.Object, got, err, v.Expected)
		}
	}
	for _, v := range g.Keys.DestinationDigest {
		got, err := canonical.DestinationDigest(v.Profile.System, v.Profile.Client, v.Profile.BaseURL)
		if err != nil || got != v.Expected {
			t.Errorf("destinationDigest: got %s (%v), want %s", got, err, v.Expected)
		}
	}
	for _, v := range g.Keys.NormalizeLines {
		got := canonical.NormalizeLines(v.Input)
		if len(got) == 0 && len(v.Expected) == 0 {
			continue
		}
		if !reflect.DeepEqual(got, v.Expected) {
			t.Errorf("normalizeLines %s: got %#v, want %#v", v.Name, got, v.Expected)
		}
	}
}

func TestGoldenParityEnvPolicy(t *testing.T) {
	t.Parallel()
	g := loadGolden(t)
	for _, v := range g.EnvPolicy.ResolveSapEnvironment {
		if got := policy.ResolveSapEnvironment(v.Profile); got != v.Expected {
			t.Errorf("resolveSapEnvironment %s: got %q, want %q", v.Name, got, v.Expected)
		}
	}
	for _, v := range g.EnvPolicy.EvaluateEnvPolicy {
		got := policy.EvaluateEnvPolicy(v.Policy, v.Input)
		if !reflect.DeepEqual(got, v.Expected) {
			t.Errorf("evaluateEnvPolicy %s:\ngot:  %+v\nwant: %+v", v.Name, got, v.Expected)
		}
	}
}

func TestGoldenParityAbapFormat(t *testing.T) {
	t.Parallel()
	g := loadGolden(t)
	for _, v := range g.AbapFormat {
		got, err := abap.FormatAbap(v.Source, v.Options)
		if err != nil {
			t.Fatalf("formatAbap %s: %v", v.Name, err)
		}
		if got.Formatted != v.Expected.Formatted {
			t.Errorf("formatAbap %s formatted mismatch:\ngot:\n%s\nwant:\n%s", v.Name, got.Formatted, v.Expected.Formatted)
		}
		if got.Changed != v.Expected.Changed {
			t.Errorf("formatAbap %s changed: got %v, want %v", v.Name, got.Changed, v.Expected.Changed)
		}
	}
}

func TestGoldenParityPublishOrder(t *testing.T) {
	t.Parallel()
	g := loadGolden(t)
	for _, v := range g.PublishOrder {
		got, err := publishorder.OrderBatch(v.Steps)
		if err != nil {
			t.Fatalf("orderBatch %s: %v", v.Name, err)
		}
		gotWarn := got.CycleWarnings
		if gotWarn == nil {
			gotWarn = [][]string{}
		}
		wantWarn := v.Expected.CycleWarnings
		if wantWarn == nil {
			wantWarn = [][]string{}
		}
		if !reflect.DeepEqual(gotWarn, wantWarn) {
			t.Errorf("orderBatch %s warnings: got %#v, want %#v", v.Name, gotWarn, wantWarn)
		}
		if len(got.Entries) != len(v.Expected.Order) {
			t.Fatalf("orderBatch %s len: got %d, want %d", v.Name, len(got.Entries), len(v.Expected.Order))
		}
		for i, want := range v.Expected.Order {
			e := got.Entries[i]
			if e.Index != want.OriginalIndex || !reflect.DeepEqual(e.Target, want.Target) ||
				e.Tier.Tier != want.Tier || e.Tier.SubTier != want.SubTier || e.Tier.TierLabel != want.TierLabel {
				t.Errorf("orderBatch %s[%d]:\ngot:  idx=%d target=%+v tier=%+v\nwant: idx=%d target=%+v tier={%d %s %s}",
					v.Name, i, e.Index, e.Target, e.Tier, want.OriginalIndex, want.Target, want.Tier, want.SubTier, want.TierLabel)
			}
		}
	}
}
