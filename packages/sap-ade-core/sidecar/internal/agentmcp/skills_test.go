package agentmcp

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/agentmcp/skillsbundle"
	"sap-ade-sidecar/internal/protocol"
)

func rpcReq(t *testing.T, disp *Dispatcher, method string, params map[string]any) map[string]any {
	t.Helper()
	req, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatalf("marshal %s: %v", method, err)
	}
	raw, err := disp.HandleRequest(context.Background(), protocol.McpIdentity{}, req)
	if err != nil {
		t.Fatalf("%s failed: %v", method, err)
	}
	return decodeJSONMap(t, raw)
}

func readSkillContent(t *testing.T, disp *Dispatcher, uri string) map[string]any {
	t.Helper()
	resp := rpcReq(t, disp, "resources/read", map[string]any{"uri": uri})
	if resp["error"] != nil {
		t.Fatalf("resources/read(%q) error: %+v", uri, resp)
	}
	contents := resp["result"].(map[string]any)["contents"].([]any)
	if len(contents) != 1 {
		t.Fatalf("resources/read(%q) expected 1 content item, got %d", uri, len(contents))
	}
	return contents[0].(map[string]any)
}

func expectSkillErr(t *testing.T, disp *Dispatcher, uri string, wantCode int) {
	t.Helper()
	resp := rpcReq(t, disp, "resources/read", map[string]any{"uri": uri})
	errObj, ok := resp["error"].(map[string]any)
	if !ok || errObj["code"].(float64) != float64(wantCode) {
		t.Fatalf("resources/read(%q) = %+v, want error %d", uri, resp, wantCode)
	}
}

func TestEmbeddedSkillsBundleCompletenessAndIntegrity(t *testing.T) {
	t.Parallel()
	cat, err := LoadEmbeddedSkills()
	if err != nil || cat.Source() != "embedded" || cat.Warning() != "" {
		t.Fatalf("LoadEmbeddedSkills: err=%v src=%q warn=%q", err, cat.Source(), cat.Warning())
	}
	rawManifest, err := skillsbundle.FS.ReadFile(SkillsManifestFilename)
	if err != nil {
		t.Fatalf("read %s: %v", SkillsManifestFilename, err)
	}
	var disk SkillsManifest
	if err := json.Unmarshal(rawManifest, &disk); err != nil {
		t.Fatalf("unmarshal %s: %v", SkillsManifestFilename, err)
	}
	m := cat.Manifest()
	semverRe, hexRe := regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$`), regexp.MustCompile(`^[0-9a-f]{64}$`)
	if m.FormatVersion != SkillsFormatVersion || m.FormatVersion != disk.FormatVersion ||
		!semverRe.MatchString(m.Version) || m.Version != disk.Version ||
		m.URIScheme != SkillsURIScheme || m.URIScheme != disk.URIScheme ||
		!hexRe.MatchString(m.BundleSHA256) || m.BundleSHA256 != disk.BundleSHA256 {
		t.Fatalf("manifest header mismatch: %+v vs %+v", m, disk)
	}
	h := sha256.New()
	for _, sk := range m.Skills {
		for _, f := range sk.Files {
			raw, err := skillsbundle.FS.ReadFile(f.Path)
			if err != nil {
				t.Fatalf("read %q: %v", f.Path, err)
			}
			sum := sha256.Sum256(raw)
			sumHex := hex.EncodeToString(sum[:])
			if !hexRe.MatchString(f.SHA256) || int64(len(raw)) != f.Bytes || sumHex != f.SHA256 {
				t.Errorf("file %q mismatch: bytes=%d/%d sha=%s/%s", f.Path, len(raw), f.Bytes, sumHex, f.SHA256)
			}
			h.Write([]byte(f.Path + "\x00" + sumHex + "\n"))
		}
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != m.BundleSHA256 {
		t.Fatalf("bundle_sha256 got %q want %q", got, m.BundleSHA256)
	}
	expectedSlugs := []string{"takt-abap-coding", "takt-atc-fix", "takt-data-explorer", "takt-investigation", "takt-workflow"}
	if cat.SkillCount() != len(expectedSlugs) || cat.FileCount() == 0 {
		t.Fatalf("SkillCount=%d FileCount=%d", cat.SkillCount(), cat.FileCount())
	}
	for i, slug := range expectedSlugs {
		if m.Skills[i].Slug != slug || len(m.Skills[i].Files) == 0 {
			t.Errorf("skill[%d]=%+v want slug %q", i, m.Skills[i], slug)
		}
	}
}

func TestResourcesListTemplatesAndReadWithoutSAPConnection(t *testing.T) {
	t.Parallel()
	disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
	defer disp.Close()

	listResp := rpcReq(t, disp, "resources/list", map[string]any{})
	if listResp["error"] != nil {
		t.Fatalf("resources/list error: %+v", listResp)
	}
	resources := listResp["result"].(map[string]any)["resources"].([]any)
	if len(resources) != 16 {
		t.Fatalf("expected 16 resources, got %d", len(resources))
	}
	listed := map[string]bool{}
	for _, r := range resources {
		listed[r.(map[string]any)["uri"].(string)] = true
	}
	for _, slug := range strings.Fields("abap-domain-gate sap-mcp-setup sap-mcp-regression abap-workflow abap-writing abap-reading abap-querying abap-diagnosing abap-coding-setup abap-repo-setup jira-task-create orca-sap-worktree sap-worktree") {
		if listed["skill://sap-ade/"+slug] || listed["skill://takt/"+slug] {
			t.Errorf("legacy slug %q listed", slug)
		}
		expectSkillErr(t, disp, "skill://sap-ade/"+slug, CodeResourceNotFound)
	}
	first := resources[0].(map[string]any)
	if first["uri"] != "skill://takt/takt-abap-coding" || first["name"] != "takt-abap-coding" || first["mimeType"] != "text/markdown" || strings.TrimSpace(first["description"].(string)) == "" {
		t.Fatalf("unexpected first resource: %+v", first)
	}
	tpls := rpcReq(t, disp, "resources/templates/list", map[string]any{})["result"].(map[string]any)["resourceTemplates"].([]any)
	if len(tpls) != 2 ||
		tpls[0].(map[string]any)["uriTemplate"] != "skill://takt/{slug}" || tpls[0].(map[string]any)["name"] != "takt-skill" ||
		tpls[1].(map[string]any)["uriTemplate"] != "skill://takt/{slug}/{path}" || tpls[1].(map[string]any)["name"] != "takt-skill-file" {
		t.Fatalf("unexpected resource templates: %+v", tpls)
	}

	c0 := readSkillContent(t, disp, "skill://takt/takt-abap-coding")
	if c0["uri"] != "skill://takt/takt-abap-coding" || c0["mimeType"] != "text/markdown" || !strings.Contains(c0["text"].(string), "name: takt-abap-coding") {
		t.Fatalf("unexpected skill content: %+v", c0)
	}
	for _, refURI := range []string{
		"skill://takt/takt-abap-coding/references/classes-and-methods.md",
		"skill://takt/takt-investigation/references/diagnosis.md",
	} {
		rc := readSkillContent(t, disp, refURI)
		if rc["mimeType"] != "text/markdown" || len(rc["text"].(string)) < 100 {
			t.Fatalf("unexpected ref %q: %+v", refURI, rc)
		}
	}
	wf := readSkillContent(t, disp, "skill://takt/takt-workflow")
	wfText := wf["text"].(string)
	if !strings.Contains(wfText, "name: takt-workflow") || !strings.Contains(wfText, "sap_bind_system") || !strings.Contains(wfText, "SANDBOX_COMMIT_UNSUPPORTED") {
		t.Fatalf("takt-workflow missing required references")
	}
	for _, banned := range []string{"[Publication](sap://worktree/approvals)", "[Публикация](sap://worktree/approvals)", "[Open Approvals]", "SAP Worktree -> Approvals"} {
		if strings.Contains(wfText, banned) {
			t.Fatalf("takt-workflow still contains legacy token %q", banned)
		}
	}
	expectSkillErr(t, disp, "skill://sap-ade/does-not-exist", CodeResourceNotFound)
	expectSkillErr(t, disp, "skill://takt/takt-abap-coding/../../etc/passwd", CodeResourceNotFound)
	missing := rpcReq(t, disp, "resources/read", map[string]any{})["error"].(map[string]any)
	if missing["code"].(float64) != float64(protocol.CodeInvalidParams) {
		t.Fatalf("expected -32602 for missing uri, got %+v", missing)
	}
}

func TestResourcesWorkImmediatelyAfterInitializeOverStdio(t *testing.T) {
	t.Parallel()
	disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
	defer disp.Close()
	in := bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}` + "\n" +
			`{"jsonrpc":"2.0","id":2,"method":"resources/list","params":{}}` + "\n" +
			`{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"skill://takt/takt-workflow"}}` + "\n",
	)
	var out bytes.Buffer
	if err := disp.ServeStdio(context.Background(), "", ProfileReadOnly, in, &out); err != nil {
		t.Fatalf("ServeStdio: %v", err)
	}
	byID := map[int]map[string]any{}
	for sc := bufio.NewScanner(&out); sc.Scan(); {
		var m map[string]any
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			t.Fatalf("invalid json frame: %v", err)
		}
		if id, ok := m["id"].(float64); ok {
			byID[int(id)] = m
		}
	}
	if len(byID) != 3 || len(byID[2]["result"].(map[string]any)["resources"].([]any)) != 16 ||
		!strings.Contains(byID[3]["result"].(map[string]any)["contents"].([]any)[0].(map[string]any)["text"].(string), "takt-workflow") {
		t.Fatalf("unexpected stdio responses: %s", out.String())
	}
}

func TestSkillsLocalOverrideEnvAndSecurityFallback(t *testing.T) {
	writeManifest := func(t *testing.T, dir, slug, desc string, files []map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{
			"format_version": 1, "version": "9.9.9-local", "uri_scheme": "skill://takt", "bundle_sha256": "local-dev",
			"skills": []map[string]any{{"slug": slug, "uri": "skill://takt/" + slug, "name": slug, "description": desc, "files": files}},
		})
		if err := os.WriteFile(filepath.Join(dir, SkillsManifestFilename), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Run("valid override", func(t *testing.T) {
		dir := t.TempDir()
		_ = os.MkdirAll(filepath.Join(dir, "skills", "custom-skill", "references"), 0o755)
		skillMD := "---\nname: custom-skill\ndescription: \"Local override skill\"\n---\n# Custom Override\n"
		_ = os.WriteFile(filepath.Join(dir, "skills", "custom-skill", "SKILL.md"), []byte(skillMD), 0o644)
		_ = os.WriteFile(filepath.Join(dir, "skills", "custom-skill", "references", "guide.md"), []byte("# Ref\n"), 0o644)
		writeManifest(t, dir, "custom-skill", "Local override skill", []map[string]any{
			{"path": "skills/custom-skill/SKILL.md", "uri": "skill://takt/custom-skill", "mimeType": "text/markdown"},
			{"path": "skills/custom-skill/references/guide.md", "uri": "skill://takt/custom-skill/references/guide.md", "mimeType": "text/markdown"},
		})
		t.Setenv(EnvSkillsDir, dir)
		disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
		defer disp.Close()
		if !strings.HasPrefix(disp.SkillsCatalog().Source(), "override:") || disp.SkillsCatalog().Warning() != "" {
			t.Fatalf("source=%q warn=%q", disp.SkillsCatalog().Source(), disp.SkillsCatalog().Warning())
		}
		if res := rpcReq(t, disp, "resources/list", map[string]any{})["result"].(map[string]any)["resources"].([]any); len(res) != 2 {
			t.Fatalf("expected 2 resources, got %d", len(res))
		}
		if readSkillContent(t, disp, "skill://takt/custom-skill")["text"].(string) != skillMD {
			t.Fatal("overridden SKILL.md mismatch")
		}
	})
	t.Run("path traversal falls back to embedded", func(t *testing.T) {
		parent := t.TempDir()
		_ = os.WriteFile(filepath.Join(parent, "secret.txt"), []byte("TOP-SECRET"), 0o644)
		dir := filepath.Join(parent, "bundle")
		_ = os.MkdirAll(filepath.Join(dir, "skills", "evil-skill"), 0o755)
		writeManifest(t, dir, "evil-skill", "Traversal", []map[string]any{
			{"path": "skills/evil-skill/../../../secret.txt", "uri": "skill://takt/evil-skill", "mimeType": "text/plain"},
		})
		if _, err := LoadSkillsFromDir(dir); err == nil {
			t.Fatal("expected traversal rejection")
		}
		t.Setenv(EnvSkillsDir, dir)
		disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
		defer disp.Close()
		if disp.SkillsCatalog().Source() != "embedded" || !strings.Contains(disp.SkillsCatalog().Warning(), EnvSkillsDir) || disp.SkillsCatalog().SkillCount() != 5 {
			t.Fatalf("unexpected fallback: src=%q warn=%q count=%d", disp.SkillsCatalog().Source(), disp.SkillsCatalog().Warning(), disp.SkillsCatalog().SkillCount())
		}
	})
	t.Run("symlink rejected", func(t *testing.T) {
		parent := t.TempDir()
		outside := filepath.Join(parent, "outside.md")
		_ = os.WriteFile(outside, []byte("outside"), 0o644)
		dir := filepath.Join(parent, "bundle")
		skillDir := filepath.Join(dir, "skills", "link-skill")
		_ = os.MkdirAll(skillDir, 0o755)
		if err := os.Symlink(outside, filepath.Join(skillDir, "SKILL.md")); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		writeManifest(t, dir, "link-skill", "Symlink", []map[string]any{
			{"path": "skills/link-skill/SKILL.md", "uri": "skill://takt/link-skill", "mimeType": "text/markdown"},
		})
		if _, err := LoadSkillsFromDir(dir); err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error, got %v", err)
		}
	})
}

func TestAbapCodingCleanedBundleContracts(t *testing.T) {
	t.Parallel()
	disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
	defer disp.Close()

	listed := map[string]bool{}
	for _, r := range rpcReq(t, disp, "resources/list", map[string]any{})["result"].(map[string]any)["resources"].([]any) {
		listed[r.(map[string]any)["uri"].(string)] = true
	}
	for _, uri := range []string{
		"skill://takt/takt-abap-coding/references/formatting.md", "skill://takt/takt-abap-coding/references/linting.md",
		"skill://sap-ade/abap-coding/references/formatting.md", "skill://sap-ade/abap-coding/references/linting.md",
	} {
		if listed[uri] {
			t.Errorf("removed URI %q must not be listed", uri)
		}
		expectSkillErr(t, disp, uri, CodeResourceNotFound)
	}
	text := readSkillContent(t, disp, "skill://takt/takt-abap-coding")["text"].(string)
	for _, req := range []string{"sap_format", "sap_check", "sap_atc", "sap-architecture.json"} {
		if !strings.Contains(text, req) {
			t.Errorf("missing required token %q", req)
		}
	}
	lower := strings.ToLower(text)
	for _, forb := range []string{"format_abap.py", "abap_formatter", "node_modules/.bin/abaplint", "abap-repo-setup", "abap-project.md", "formatting.md", "linting.md", "manual transfer"} {
		if strings.Contains(lower, forb) {
			t.Errorf("contains forbidden token %q", forb)
		}
	}
	for _, file := range []string{"classes-and-methods.md", "control-flow.md", "errors-and-messages.md", "language-and-types.md", "modern-abap.md", "naming.md", "practices-and-process.md", "tables-and-database.md"} {
		uri := "skill://takt/takt-abap-coding/references/" + file
		c0 := readSkillContent(t, disp, uri)
		txt := c0["text"].(string)
		if c0["uri"] != uri || c0["mimeType"] != "text/markdown" || strings.TrimSpace(txt) == "" {
			t.Errorf("unexpected ref %q: %+v", uri, c0)
		}
		lt := strings.ToLower(txt)
		for _, tok := range []string{"format_abap.py", "abaplint", "abap-repo-setup", "formatting.md", "linting.md"} {
			if strings.Contains(lt, tok) {
				t.Errorf("%s contains forbidden token %q", uri, tok)
			}
		}
	}
}

func TestLegacySkillURIAliasesAndNoObsoletePrClose(t *testing.T) {
	t.Parallel()
	disp := NewDispatcher(DispatcherConfig{DisableSpill: true})
	defer disp.Close()

	for _, tc := range [][2]string{
		{"skill://sap-ade/sap-ade-workflow", "skill://takt/takt-workflow"},
		{"skill://sap-ade/abap-coding", "skill://takt/takt-abap-coding"},
		{"skill://sap-ade/abap-atc-fix", "skill://takt/takt-atc-fix"},
		{"skill://sap-ade/abap-investigation", "skill://takt/takt-investigation"},
		{"skill://sap-ade/sap-data-explorer", "skill://takt/takt-data-explorer"},
		{"skill://sap-ade/abap-coding/references/classes-and-methods.md", "skill://takt/takt-abap-coding/references/classes-and-methods.md"},
		{"skill://sap-ade/abap-investigation/references/diagnosis.md", "skill://takt/takt-investigation/references/diagnosis.md"},
		{"skill://sap-ade/sap-data-explorer/references/query-constraints.md", "skill://takt/takt-data-explorer/references/query-constraints.md"},
	} {
		canon, leg := readSkillContent(t, disp, tc[1]), readSkillContent(t, disp, tc[0])
		if canon["uri"] != tc[1] || canon["_meta"] != nil {
			t.Fatalf("canonical %q invalid: %+v", tc[1], canon)
		}
		meta, _ := leg["_meta"].(map[string]any)
		if leg["uri"] != tc[0] || leg["mimeType"] != canon["mimeType"] || leg["text"] != canon["text"] ||
			len(meta) != 2 || meta["canonicalUri"] != tc[1] || meta["deprecatedAlias"] != true {
			t.Fatalf("legacy alias %q mismatch: %+v", tc[0], leg)
		}
	}
	resources := rpcReq(t, disp, "resources/list", map[string]any{})["result"].(map[string]any)["resources"].([]any)
	for _, r := range resources {
		if !strings.HasPrefix(r.(map[string]any)["uri"].(string), "skill://takt/") {
			t.Fatalf("unexpected non-canonical uri in resources/list: %+v", r)
		}
	}
	for _, bad := range []string{
		"skill://sap-ade/does-not-exist", "skill://sap-ade/sap-worktree", "skill://sap-ade/abap-repo-setup",
		"skill://sap-ade/abap-coding/", "skill://sap-ade/abap-coding/references/formatting.md",
		"skill://sap-ade/abap-coding/../takt-workflow", "skill://sap-ade/abap-coding/references/..%2F..%2Fsecret",
		`skill://sap-ade/abap-coding\references\naming.md`, "skill://sap-ade/takt-abap-coding",
		"skill://sap-ade", "skill://sap-ade/", "skill://takt/abap-coding",
		"skill://takt/takt-abap-coding/", "skill://takt/takt-abap-coding/../takt-workflow",
	} {
		expectSkillErr(t, disp, bad, CodeResourceNotFound)
	}
	expectSkillErr(t, disp, "   ", protocol.CodeInvalidParams)
	expectSkillErr(t, disp, "", protocol.CodeInvalidParams)

	cat, err := LoadEmbeddedSkills()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cat.ReadResource("  "); err == nil || errors.Is(err, ErrResourceNotFound) {
		t.Fatalf("ReadResource(empty) = %v", err)
	}
	if _, err := cat.ReadResource("skill://sap-ade/abap-coding/../x"); !errors.Is(err, ErrResourceNotFound) {
		t.Fatalf("ReadResource(traversal) = %v", err)
	}
	checked, atcFixText := 0, ""
	for _, sk := range cat.Manifest().Skills {
		for _, f := range sk.Files {
			checked++
			c0 := readSkillContent(t, disp, f.URI)
			txt := c0["text"].(string)
			if c0["uri"] != f.URI || c0["mimeType"] != f.MimeType || strings.TrimSpace(txt) == "" {
				t.Fatalf("unexpected file %q: %+v", f.URI, c0)
			}
			if strings.Contains(strings.ToLower(txt), "sap_pr_close") {
				t.Errorf("%s references obsolete sap_pr_close", f.URI)
			}
			if f.URI == "skill://takt/takt-atc-fix" {
				atcFixText = txt
			}
		}
	}
	if checked != cat.FileCount() || !strings.Contains(atcFixText, `sap_pr_update(state: "closed"`) {
		t.Fatalf("checked=%d/%d atcFix ok=%v", checked, cat.FileCount(), strings.Contains(atcFixText, `sap_pr_update(state: "closed"`))
	}
}
