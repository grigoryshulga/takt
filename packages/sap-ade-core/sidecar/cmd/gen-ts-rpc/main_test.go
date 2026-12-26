package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/protocol"
)

func repoRootForTest(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatalf("resolve repo root: %v", err)
	}
	return root
}

func TestManifestMatchesProtocolDefaultRPCManifest(t *testing.T) {
	t.Parallel()

	got, err := extractManifest(repoRootForTest(t))
	if err != nil {
		t.Fatalf("extractManifest: %v", err)
	}
	want := protocol.DefaultRPCManifest()
	if len(got.Methods) != len(want) {
		t.Fatalf("manifest methods = %d, want %d", len(got.Methods), len(want))
	}
	if got.Counts.Total != len(want) || got.Counts.ReadOnly+got.Counts.Operate != len(want) ||
		got.Counts.OperateStateful+got.Counts.OperateStandard != got.Counts.Operate {
		t.Fatalf("inconsistent manifest counts: %+v", got.Counts)
	}
	for i, w := range want {
		g := got.Methods[i]
		if g.Method != w.Method || g.Access != w.Access || g.Stateful != w.Stateful {
			t.Fatalf("method[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func TestGeneratedArtifactsUpToDateAndDeterministic(t *testing.T) {
	t.Parallel()

	root := repoRootForTest(t)
	ts1, json1, err := generateArtifacts(root, defaultStructSpecs, defaultEnumSpecs)
	if err != nil {
		t.Fatalf("generateArtifacts (1): %v", err)
	}
	ts2, json2, err := generateArtifacts(root, defaultStructSpecs, defaultEnumSpecs)
	if err != nil {
		t.Fatalf("generateArtifacts (2): %v", err)
	}
	if !bytes.Equal(ts1, ts2) || !bytes.Equal(json1, json2) {
		t.Fatal("generateArtifacts output is not deterministic across runs")
	}
	if !bytes.HasPrefix(ts1, []byte(generatedHeader)) {
		t.Fatalf("generated TS missing header %q", generatedHeader)
	}
	var parsed rpcManifestJSON
	if err := json.Unmarshal(json1, &parsed); err != nil {
		t.Fatalf("unmarshal generated manifest JSON: %v", err)
	}
	if parsed.SchemaVersion != 1 || parsed.Counts.Total != len(protocol.DefaultRPCManifest()) {
		t.Fatalf("unexpected manifest JSON header: %+v", parsed.Counts)
	}

	diskTS, err := os.ReadFile(filepath.Join(root, tsOutRelPath))
	if err != nil {
		t.Fatalf("read %s: %v", tsOutRelPath, err)
	}
	if !tsArtifactsEqual(diskTS, ts1) {
		t.Fatalf("%s is out of date; run `pnpm --filter @sap-ade/core run contracts:generate`:\n%s", tsOutRelPath, conciseDiff(tsOutRelPath, ts1, diskTS))
	}
	diskJSON, err := os.ReadFile(filepath.Join(root, jsonOutRelPath))
	if err != nil {
		t.Fatalf("read %s: %v", jsonOutRelPath, err)
	}
	if !bytes.Equal(diskJSON, json1) {
		t.Fatalf("%s is out of date; run `pnpm --filter @sap-ade/core run contracts:generate`:\n%s", jsonOutRelPath, conciseDiff(jsonOutRelPath, json1, diskJSON))
	}
}

func writeSyntheticFixture(t *testing.T, root string) ([]structSpec, []enumSpec) {
	t.Helper()
	write := func(rel, content string) {
		abs := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(manifestRelPath, `package protocol
const (
	AccessReadOnly = "read-only"
	AccessOperate  = "operate"
	readOnlyMethods = "sap.b sap.a"
	operateStatefulMethods = "sap.merge"
	operateStandardMethods = "sap.update"
)
`)
	write("sidecar/internal/demo/types.go", `package demo
import (
	"encoding/json"
	"time"
)
type Status string
const (
	StatusOpen   Status = "open"
	StatusClosed Status = "closed"
)
type Base struct {
	TargetEnv string `+"`json:\"targetEnv,omitempty\"`"+`
	Shadowed  string `+"`json:\"shadowed\"`"+`
}
type Child struct {
	Code string `+"`json:\"code\"`"+`
}
type Payload struct {
	Base
	Shadowed  int             `+"`json:\"shadowed\"`"+`
	ID        string          `+"`json:\"id\"`"+`
	Seq       int64           `+"`json:\"seq,string\"`"+`
	CreatedAt time.Time       `+"`json:\"createdAt\"`"+`
	Raw       json.RawMessage `+"`json:\"raw,omitempty\"`"+`
	Bytes     []byte          `+"`json:\"bytes\"`"+`
	Status    Status          `+"`json:\"status\"`"+`
	Child     *Child          `+"`json:\"child\"`"+`
	OptChild  *Child          `+"`json:\"optChild,omitempty\"`"+`
	Tags      []string        `+"`json:\"tags,omitempty\"`"+`
	Meta      map[string]any  `+"`json:\"meta,omitempty\"`"+`
	Inline    struct {
		OK bool `+"`json:\"ok\"`"+`
	} `+"`json:\"inline\"`"+`
	Secret          string `+"`json:\"-\"`"+`
	unexportedField int
}
type WireV2 struct {
	ID    string `+"`json:\"id\"`"+`
	Extra string `+"`json:\"extra\"`"+`
	Drop  string `+"`json:\"drop\"`"+`
}
`)
	structs := []structSpec{
		{GoFile: "sidecar/internal/demo/types.go", GoStruct: "Child", TSName: "DemoChild"},
		{
			GoSources: []goSource{
				{GoFile: "sidecar/internal/demo/types.go", GoStruct: "Payload"},
				{GoFile: "sidecar/internal/demo/types.go", GoStruct: "WireV2", ExcludeFields: []string{"drop"}},
			},
			TSName:    "DemoPayload",
			TSAliases: []string{"DemoPayloadAlias"},
		},
	}
	enums := []enumSpec{
		{GoFile: "sidecar/internal/demo/types.go", GoType: "Status", TSName: "DemoStatus"},
	}
	return structs, enums
}

func TestSyntheticStructAndEnumGeneration(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	structs, enums := writeSyntheticFixture(t, root)
	tsBytes, jsonBytes, err := generateArtifacts(root, structs, enums)
	if err != nil {
		t.Fatalf("generateArtifacts: %v", err)
	}
	ts := string(tsBytes)
	for _, want := range []string{
		"export type RpcReadOnlyMethod = 'sap.a' | 'sap.b'",
		"export type RpcOperateStatefulMethod = 'sap.merge'",
		"export type RpcOperateStandardMethod = 'sap.update'",
		"export type DemoStatus = 'open' | 'closed'",
		"export interface DemoChild {",
		"readonly code: string",
		"export interface DemoPayload {",
		"readonly id: string",
		"readonly shadowed?: number",
		"readonly seq?: string",
		"readonly createdAt?: string",
		"readonly raw?: unknown",
		"readonly bytes?: string",
		"readonly status?: DemoStatus",
		"readonly child?: DemoChild | null",
		"readonly optChild?: DemoChild",
		"readonly tags?: readonly string[]",
		"readonly meta?: Record<string, unknown>",
		"readonly inline?: { readonly ok: boolean }",
		"readonly targetEnv?: string",
		"readonly extra?: string",
		"export type DemoPayloadAlias = DemoPayload",
	} {
		if !strings.Contains(ts, want) {
			t.Errorf("generated TS missing %q\n--- full output ---\n%s", want, ts)
		}
	}
	for _, forbidden := range []string{"Secret", "unexportedField", "drop"} {
		if strings.Contains(ts, forbidden) {
			t.Errorf("generated TS must not include %q", forbidden)
		}
	}

	var manifest rpcManifestJSON
	if err := json.Unmarshal(jsonBytes, &manifest); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if manifest.Counts.Total != 4 || manifest.Counts.ReadOnly != 2 || manifest.Counts.OperateStateful != 1 || manifest.Counts.OperateStandard != 1 {
		t.Fatalf("unexpected counts: %+v", manifest.Counts)
	}
}

func TestCheckDetectsDrift(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	structs, enums := writeSyntheticFixture(t, root)
	if err := checkOrWrite(root, structs, enums, true, false); err != nil {
		t.Fatalf("checkOrWrite(write): %v", err)
	}
	if err := checkOrWrite(root, structs, enums, false, false); err != nil {
		t.Fatalf("checkOrWrite(check clean): %v", err)
	}

	tsPath := filepath.Join(root, tsOutRelPath)
	tsBytes, err := os.ReadFile(tsPath)
	if err != nil {
		t.Fatal(err)
	}
	mutated := bytes.Replace(tsBytes, []byte("readonly id: string"), []byte("readonly id: number"), 1)
	if bytes.Equal(mutated, tsBytes) {
		t.Fatal("failed to mutate synthetic TS fixture")
	}
	if err := os.WriteFile(tsPath, mutated, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := checkOrWrite(root, structs, enums, false, false); err == nil || !strings.Contains(err.Error(), "drift detected") {
		t.Fatalf("expected drift error from checkOrWrite, got: %v", err)
	}
	diff := conciseDiff(tsOutRelPath, tsBytes, mutated)
	if !strings.Contains(diff, "readonly id: string") || !strings.Contains(diff, "readonly id: number") {
		t.Fatalf("unexpected diff output: %s", diff)
	}
}

func TestExtractManifestRejectsDuplicates(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	abs := filepath.Join(root, manifestRelPath)
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(abs, []byte(`package protocol
const (
	readOnlyMethods = "sap.dup"
	operateStatefulMethods = "sap.dup"
	operateStandardMethods = "sap.other"
)
`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := extractManifest(root); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("expected duplicate error, got: %v", err)
	}
}
