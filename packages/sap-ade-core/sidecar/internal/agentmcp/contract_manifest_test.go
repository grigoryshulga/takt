package agentmcp

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/publishorder"
)

func canonicalizeJSON(t *testing.T, raw []byte) []byte {
	t.Helper()
	var parsed any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal json: %v", err)
	}
	canonical, err := json.Marshal(parsed)
	if err != nil {
		t.Fatalf("marshal canonical json: %v", err)
	}
	return canonical
}

func TestMCPToolsContractManifestParity(t *testing.T) {
	t.Parallel()

	gotBytes, err := MarshalMCPToolsContractJSON()
	if err != nil {
		t.Fatalf("MarshalMCPToolsContractJSON: %v", err)
	}

	// Determinism check: second serialization must be byte-for-byte identical.
	secondBytes, err := MarshalMCPToolsContractJSON()
	if err != nil {
		t.Fatalf("second MarshalMCPToolsContractJSON: %v", err)
	}
	if !bytes.Equal(gotBytes, secondBytes) {
		t.Fatal("MarshalMCPToolsContractJSON is non-deterministic across calls")
	}

	manifestPath := filepath.Join("..", "..", "..", "src", "contracts", "mcp-tools-contract.json")
	diskBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read %s: %v (run `pnpm --filter @sap-ade/core run contracts:generate`)", manifestPath, err)
	}
	if !bytes.Equal(canonicalizeJSON(t, diskBytes), canonicalizeJSON(t, gotBytes)) {
		t.Fatalf("%s is out of date with the live Go MCP tool registry/constants; run `pnpm --filter @sap-ade/core run contracts:generate`", manifestPath)
	}
}

func TestMCPToolsContractInvariants(t *testing.T) {
	t.Parallel()

	contract := BuildMCPToolsContract()
	if contract.SchemaVersion != MCPToolsContractSchemaVersion {
		t.Fatalf("schemaVersion = %d, want %d", contract.SchemaVersion, MCPToolsContractSchemaVersion)
	}

	// 1. Canonical limit parity with publishorder.MaxSteps and agentmcp/codeexec constants.
	if contract.Limits.PRCommitMaxSteps != publishorder.MaxSteps {
		t.Fatalf("limits.prCommitMaxSteps = %d, want publishorder.MaxSteps (%d)", contract.Limits.PRCommitMaxSteps, publishorder.MaxSteps)
	}
	if PRCommitMaxSteps != publishorder.MaxSteps {
		t.Fatalf("PRCommitMaxSteps = %d, want publishorder.MaxSteps (%d)", PRCommitMaxSteps, publishorder.MaxSteps)
	}
	if contract.Limits.PRCommitMaxPaths != PRCommitMaxPaths {
		t.Fatalf("limits.prCommitMaxPaths = %d, want %d", contract.Limits.PRCommitMaxPaths, PRCommitMaxPaths)
	}
	if contract.Limits.PRCommitMaxCommitBodyChars != PRCommitMaxCommitBodyChars {
		t.Fatalf("limits.prCommitMaxCommitBodyChars = %d, want %d", contract.Limits.PRCommitMaxCommitBodyChars, PRCommitMaxCommitBodyChars)
	}
	if contract.Limits.PRCommitMaxPrBodyChars != PRCommitMaxPrBodyChars {
		t.Fatalf("limits.prCommitMaxPrBodyChars = %d, want %d", contract.Limits.PRCommitMaxPrBodyChars, PRCommitMaxPrBodyChars)
	}
	if contract.Limits.CodeExecMaxCallSteps != codeexec.MaxCallSteps {
		t.Fatalf("limits.codeExecMaxCallSteps = %d, want %d", contract.Limits.CodeExecMaxCallSteps, codeexec.MaxCallSteps)
	}

	// 2. ADR-0003 / Zero Human Proxying invariant: sap_pr_merge must NEVER be agent-accessible.
	if !slices.Contains(contract.ForbiddenForAgent, "sap_pr_merge") {
		t.Fatalf("forbiddenForAgent = %v, must contain sap_pr_merge", contract.ForbiddenForAgent)
	}
	if IsKnownTool("sap_pr_merge") {
		t.Fatal("ADR-0003 violation: sap_pr_merge must NEVER be a known MCP tool")
	}
	for _, profile := range AllRoleProfiles {
		listed, err := ListTools(profile)
		if err != nil {
			t.Fatalf("ListTools(%q): %v", profile, err)
		}
		for _, desc := range listed {
			if desc.Name == "sap_pr_merge" {
				t.Fatalf("ADR-0003 violation: sap_pr_merge exposed by ListTools(%q)", profile)
			}
		}
	}

	byName := make(map[string]MCPContractTool, len(contract.Tools))
	for i, tool := range contract.Tools {
		if i > 0 && contract.Tools[i-1].Name >= tool.Name {
			t.Fatalf("tools not strictly sorted by name: %q >= %q", contract.Tools[i-1].Name, tool.Name)
		}
		if slices.Contains(contract.ForbiddenForAgent, tool.Name) {
			t.Fatalf("ADR-0003 violation: forbidden tool %q appeared in contract tools", tool.Name)
		}
		if strings.HasPrefix(tool.Name, "sap_ui_") && tool.Audience != ToolAudienceAppOnly {
			t.Fatalf("UI tool %q has audience %q, want %q", tool.Name, tool.Audience, ToolAudienceAppOnly)
		}
		if strings.TrimSpace(tool.Description) == "" {
			t.Fatalf("tool %q has empty description in contract manifest", tool.Name)
		}
		if tool.InputSchema == nil || tool.InputSchema["type"] != "object" {
			t.Fatalf("tool %q missing valid object inputSchema: %+v", tool.Name, tool.InputSchema)
		}
		if len(tool.RoleProfiles) == 0 || !slices.Contains(tool.RoleProfiles, string(ProfileFull)) {
			t.Fatalf("tool %q has invalid roleProfiles %v", tool.Name, tool.RoleProfiles)
		}
		if tool.Annotations != nil {
			if ro, ok := tool.Annotations["readOnlyHint"].(bool); ok && ro != tool.ReadOnly {
				t.Fatalf("tool %q annotations.readOnlyHint (%v) != readOnly (%v)", tool.Name, ro, tool.ReadOnly)
			}
		}
		byName[tool.Name] = tool
	}

	// 3. Verify sap_pr_commit contract properties, full inputSchema, meta.ui, and limits match Go constants.
	prCommit, ok := byName["sap_pr_commit"]
	if !ok {
		t.Fatal("sap_pr_commit missing from MCP contract")
	}
	if prCommit.Audience != ToolAudienceAgent || prCommit.ReadOnly || !prCommit.SupportsDryRun {
		t.Fatalf("unexpected sap_pr_commit metadata: %+v", prCommit)
	}
	if _, hasUI := prCommit.Meta["ui"]; hasUI {
		t.Fatalf("sap_pr_commit must not carry legacy HTML ui:// metadata: %+v", prCommit.Meta)
	}
	stepsProp, ok := prCommit.Properties["steps"]
	if !ok || stepsProp.MinItems == nil || *stepsProp.MinItems != 1 || stepsProp.MaxItems == nil || *stepsProp.MaxItems != publishorder.MaxSteps {
		t.Fatalf("sap_pr_commit.properties.steps min/max = %+v/%+v, want 1/%d", stepsProp.MinItems, stepsProp.MaxItems, publishorder.MaxSteps)
	}
	if stepsProp.Items == nil || stepsProp.Items.Type != "object" || stepsProp.Items.Properties["tool"].Type != "string" || stepsProp.Items.Properties["args"].Type != "object" || stepsProp.Items.Properties["sourceFile"].Type != "string" {
		t.Fatalf("sap_pr_commit.properties.steps.items must type tool/args/sourceFile, got %+v", stepsProp.Items)
	}
	dependsOnProp, ok := prCommit.Properties["dependsOn"]
	if !ok || !slices.Contains(dependsOnProp.AnyOfTypes, "integer") || !slices.Contains(dependsOnProp.AnyOfTypes, "string") {
		t.Fatalf("sap_pr_commit.properties.dependsOn.anyOfTypes = %v, want string and integer", dependsOnProp.AnyOfTypes)
	}
	pathsProp, ok := prCommit.Properties["paths"]
	if !ok || pathsProp.MaxItems == nil || *pathsProp.MaxItems != PRCommitMaxPaths {
		t.Fatalf("sap_pr_commit.properties.paths.maxItems = %+v, want %d", pathsProp.MaxItems, PRCommitMaxPaths)
	}
	commitBodyProp, ok := prCommit.Properties["commitBody"]
	if !ok || commitBodyProp.MaxLength == nil || *commitBodyProp.MaxLength != PRCommitMaxCommitBodyChars {
		t.Fatalf("sap_pr_commit.properties.commitBody.maxLength = %+v, want %d", commitBodyProp.MaxLength, PRCommitMaxCommitBodyChars)
	}
	prBodyProp, ok := prCommit.Properties["prBody"]
	if !ok || prBodyProp.MaxLength == nil || *prBodyProp.MaxLength != PRCommitMaxPrBodyChars {
		t.Fatalf("sap_pr_commit.properties.prBody.maxLength = %+v, want %d", prBodyProp.MaxLength, PRCommitMaxPrBodyChars)
	}
	replaceStepsProp, ok := prCommit.Properties["replaceSteps"]
	if !ok || replaceStepsProp.Type != "boolean" {
		t.Fatalf("sap_pr_commit.properties.replaceSteps = %+v, want boolean", replaceStepsProp)
	}
}
