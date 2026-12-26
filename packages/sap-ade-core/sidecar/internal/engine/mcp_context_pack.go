package engine

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/views"
)

const (
	contextPackDir         = ".sap-ade/refs"
	contextPackDefaultMax  = 15
	contextPackHardMax     = 20
	contextPackConcurrency = 4
	refsGitIgnoreMarker    = "# SAP ADE read-only context references\n*\n"
	sapAdeRefsReadOnlyErr  = "Files under .sap-ade/refs/ are read-only context references; call sap_checkout first to edit and publish an SAP object."
)

var (
	contextPackSlugSanitizeRe = regexp.MustCompile(`[^a-z0-9_]+`)
	contextPackCustomNameRe   = regexp.MustCompile(`^(?:[ZY][A-Z0-9_]*|/[A-Z0-9_]+/[A-Z0-9_]+)$`)
	contextPackSupportedTypes = map[string]bool{"CLAS": true, "INTF": true, "PROG": true, "INCL": true, "FUGR": true, "FUNC": true, "TABL": true, "STRU": true, "DTEL": true, "DOMA": true, "TTYP": true, "MSAG": true}
	contextPackSourceTypes    = map[string]string{"CLAS": "CLASS", "INTF": "INTERFACE", "PROG": "REPORT", "INCL": "INCLUDE", "FUNC": "FUNCTION"}
)

type contextPackTarget struct{ Type, Name string }

func (t contextPackTarget) key() string { return t.Type + ":" + t.Name }

type ContextPackEntry struct {
	Type         string `json:"type"`
	Name         string `json:"name"`
	Kind         string `json:"kind"`
	RelativePath string `json:"relativePath"`
	Bytes        int    `json:"bytes"`
	LineCount    int    `json:"lineCount"`
	Summary      string `json:"summary"`
}

type ContextPackResult struct {
	Directory   string             `json:"directory"`
	ObjectCount int                `json:"objectCount"`
	Truncated   bool               `json:"truncated"`
	Entries     []ContextPackEntry `json:"entries"`
	Warnings    []string           `json:"warnings"`
}

func normalizeContextPackTarget(raw map[string]any) (contextPackTarget, error) {
	if raw == nil {
		return contextPackTarget{}, errors.New("object entry must be an object with type and name")
	}
	rawType, rawName := strings.ToUpper(strFromMap(raw, "type")), strings.ToUpper(strFromMap(raw, "name"))
	if rawType == "" || rawName == "" {
		return contextPackTarget{}, errors.New("each object must specify non-empty type and name")
	}
	canonType, ok := abap.NormalizeTADIRType(rawType)
	if !ok || !contextPackSupportedTypes[canonType] {
		return contextPackTarget{}, fmt.Errorf("unsupported SAP object type %q for sap_context_pack", rawType)
	}
	return contextPackTarget{Type: canonType, Name: rawName}, nil
}

func contextPackSafeSlug(name string) string {
	slug := strings.Trim(contextPackSlugSanitizeRe.ReplaceAllString(strings.ReplaceAll(strings.ToLower(strings.TrimSpace(name)), "/", "_"), "_"), "_")
	if slug == "" {
		return "object"
	}
	if len(slug) > 80 {
		return slug[:80]
	}
	return slug
}

func isCustomerRefName(name string) bool {
	up := strings.ToUpper(strings.TrimSpace(name))
	return up != "" && contextPackCustomNameRe.MatchString(up)
}

func parseContextPackObjectList(raw any) ([]contextPackTarget, error) {
	var rawMaps []map[string]any
	switch v := raw.(type) {
	case []any:
		rawMaps = make([]map[string]any, len(v))
		for i, item := range v {
			rawMaps[i], _ = item.(map[string]any)
		}
	case []map[string]any:
		rawMaps = v
	default:
		return nil, nil
	}
	out := make([]contextPackTarget, 0, len(rawMaps))
	for i, m := range rawMaps {
		t, err := normalizeContextPackTarget(m)
		if err != nil {
			return nil, fmt.Errorf("invalid objects[%d]: %w", i, err)
		}
		out = append(out, t)
	}
	return out, nil
}

func (b *engineMCPBackend) expandContextPackDeps(ctx context.Context, profile views.Profile, root contextPackTarget, prefetchedOverview, prefetchedTableDef map[string]map[string]any) ([]contextPackTarget, string) {
	var deps []contextPackTarget
	switch root.Type {
	case "CLAS", "INTF":
		ov, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_class_overview", map[string]any{"name": root.Name})
		if err != nil {
			return nil, fmt.Sprintf("Failed to expand dependencies for %s %s: %v", root.Type, root.Name, err)
		}
		if ov == nil {
			return nil, ""
		}
		prefetchedOverview[root.key()] = ov
		if sup := strings.ToUpper(strFromMap(ov, "superClass")); sup != "" {
			deps = append(deps, contextPackTarget{Type: "CLAS", Name: sup})
		}
		if rawIntfs, ok := ov["interfaces"].([]any); ok {
			for _, rawIntf := range rawIntfs {
				name := ""
				switch iv := rawIntf.(type) {
				case string:
					name = strings.ToUpper(strings.TrimSpace(iv))
				case map[string]any:
					name = strings.ToUpper(strFromMap(iv, "name"))
				}
				if name != "" {
					deps = append(deps, contextPackTarget{Type: "INTF", Name: name})
				}
			}
		}
	case "TABL", "STRU":
		td, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_table_definition", map[string]any{"name": root.Name})
		if err != nil {
			return nil, fmt.Sprintf("Failed to expand DDIC dependencies for %s %s: %v", root.Type, root.Name, err)
		}
		if td == nil {
			return nil, ""
		}
		prefetchedTableDef[root.key()] = td
		for _, fm := range extractMapRowsOrEmpty(td["fields"]) {
			if roll := strings.ToUpper(strFromMap(fm, "rollname")); isCustomerRefName(roll) {
				deps = append(deps, contextPackTarget{Type: "DTEL", Name: roll})
			}
			if dom := strings.ToUpper(strFromMap(fm, "domname")); isCustomerRefName(dom) {
				deps = append(deps, contextPackTarget{Type: "DOMA", Name: dom})
			}
		}
	}
	return deps, ""
}

func (b *engineMCPBackend) toolContextPack(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, target, err := b.loadReadTarget(ctx, scope, args, "sap_context_pack")
	if err != nil {
		return nil, err
	}
	if rc == nil || strings.TrimSpace(rc.Workspace.Path) == "" {
		return nil, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	var rootTarget *contextPackTarget
	if rawRoot, ok := args["root"].(map[string]any); ok && rawRoot != nil {
		rt, rErr := normalizeContextPackTarget(rawRoot)
		if rErr != nil {
			return nil, fmt.Errorf("invalid root: %w", rErr)
		}
		rootTarget = &rt
	}
	explicitTargets, err := parseContextPackObjectList(args["objects"])
	if err != nil {
		return nil, err
	}
	if rootTarget == nil && len(explicitTargets) == 0 {
		return nil, errors.New("Supply at least one target via objects[] or root for sap_context_pack.")
	}

	maxObjects := contextPackDefaultMax
	if _, ok := args["maxObjects"]; ok {
		maxObjects = min(contextPackHardMax, max(1, intFromAny(args["maxObjects"])))
	}
	depth := 0
	if rootTarget != nil {
		depth = 1
	}
	if _, ok := args["depth"]; ok {
		depth = min(1, max(0, intFromAny(args["depth"])))
	}

	profile, warnings, truncated := target.Profile, make([]string, 0), false
	seen, targets := make(map[string]bool), make([]contextPackTarget, 0, maxObjects)
	addTarget := func(t contextPackTarget) bool {
		if seen[t.key()] {
			return true
		}
		if len(targets) >= maxObjects {
			truncated = true
			return false
		}
		seen[t.key()] = true
		targets = append(targets, t)
		return true
	}
	if rootTarget != nil {
		addTarget(*rootTarget)
	}
	for _, t := range explicitTargets {
		addTarget(t)
	}

	prefetchedOverview, prefetchedTableDef := make(map[string]map[string]any), make(map[string]map[string]any)
	if rootTarget != nil && depth == 1 {
		agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Expanding 1-hop dependencies for %s %s", rootTarget.Type, rootTarget.Name))
		deps, warn := b.expandContextPackDeps(ctx, profile, *rootTarget, prefetchedOverview, prefetchedTableDef)
		if warn != "" {
			warnings = append(warnings, warn)
		}
		skippedDeps := 0
		for _, dep := range deps {
			if !seen[dep.key()] && !addTarget(dep) {
				skippedDeps++
			}
		}
		if skippedDeps > 0 {
			warnings = append(warnings, fmt.Sprintf("Context pack truncated at maxObjects=%d (%d additional dependencies omitted).", maxObjects, skippedDeps))
		}
	}
	if truncated && len(warnings) == 0 {
		warnings = append(warnings, fmt.Sprintf("Context pack truncated at maxObjects=%d.", maxObjects))
	}

	refsRoot, err := ensureRefsDirectory(ctx, rc.Workspace.Path)
	if err != nil {
		return nil, err
	}
	defer refsRoot.Close()

	type fetchedResult struct {
		entries  []ContextPackEntry
		warnings []string
	}
	var writeMu sync.Mutex
	results := parallelMap(targets, contextPackConcurrency, func(idx int, t contextPackTarget) fetchedResult {
		agentmcp.ReportTaskProgress(ctx, float64(20+((idx+1)*75)/max(1, len(targets))), 100, fmt.Sprintf("Fetching %s %s", t.Type, t.Name))
		e, w := b.fetchAndWriteContextPackTarget(ctx, profile, refsRoot, &writeMu, t, prefetchedOverview[t.key()], prefetchedTableDef[t.key()])
		return fetchedResult{entries: e, warnings: w}
	})

	allEntries, fetchedObjects := make([]ContextPackEntry, 0, len(targets)*2), 0
	for _, r := range results {
		if len(r.entries) > 0 {
			fetchedObjects++
			allEntries = append(allEntries, r.entries...)
		}
		warnings = append(warnings, r.warnings...)
	}

	return ContextPackResult{Directory: contextPackDir, ObjectCount: fetchedObjects, Truncated: truncated, Entries: allEntries, Warnings: warnings}, nil
}

func sliceLenAny(m map[string]any, keys ...string) int {
	for _, k := range keys {
		if items, ok := m[k].([]any); ok {
			return len(items)
		}
	}
	return 0
}

func (b *engineMCPBackend) fetchAndWriteContextPackTarget(ctx context.Context, profile views.Profile, refsRoot *os.Root, writeMu *sync.Mutex, tgt contextPackTarget, cachedOverview, cachedTableDef map[string]any) (entries []ContextPackEntry, warnings []string) {
	typeDir, slug := strings.ToLower(tgt.Type), contextPackSafeSlug(tgt.Name)
	writeFile := func(filename string, data []byte) (string, error) {
		writeMu.Lock()
		defer writeMu.Unlock()
		return writeRefFile(refsRoot, typeDir, filename, data)
	}
	writeJSON := func(kind, filename, label, summary string, payload any) {
		raw, err := marshalPrettyJSON(payload)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s marshal: %v", label, err))
			return
		}
		relPath, err := writeFile(filename, raw)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s write: %v", label, err))
			return
		}
		entries = append(entries, ContextPackEntry{Type: tgt.Type, Name: tgt.Name, Kind: kind, RelativePath: relPath, Bytes: len(raw), LineCount: countTextLines(string(raw)), Summary: summary})
	}
	writeSource := func(srcRes map[string]any, methodCount int) {
		text, lines := sourceResponseToText(srcRes)
		relPath, err := writeFile(fmt.Sprintf("%s.%s.abap", slug, typeDir), []byte(text))
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s write source: %v", tgt.Type, tgt.Name, err))
			return
		}
		summary := fmt.Sprintf("%s %s (%d lines)", tgt.Type, tgt.Name, lines)
		if methodCount > 0 {
			summary = fmt.Sprintf("%s %s (%d lines, %d methods)", tgt.Type, tgt.Name, lines, methodCount)
		}
		entries = append(entries, ContextPackEntry{Type: tgt.Type, Name: tgt.Name, Kind: "source", RelativePath: relPath, Bytes: len(text), LineCount: lines, Summary: summary})
	}

	switch tgt.Type {
	case "CLAS", "INTF":
		ov, ovErr := cachedOverview, error(nil)
		if ov == nil {
			ov, ovErr = b.engine.sapBridge.ReadTool(ctx, profile, "sap_class_overview", map[string]any{"name": tgt.Name})
		}
		methodCount := sliceLenAny(ov, "methods")
		if srcRes, srcErr := b.engine.sapBridge.ReadTool(ctx, profile, "sap_read_source", map[string]any{"type": contextPackSourceTypes[tgt.Type], "name": tgt.Name}); srcErr != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s source: %v", tgt.Type, tgt.Name, srcErr))
		} else if srcRes != nil {
			writeSource(srcRes, methodCount)
		}
		if ovErr != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s overview: %v", tgt.Type, tgt.Name, ovErr))
		} else if ov != nil {
			writeJSON("overview", slug+".overview.json", tgt.Type+" "+tgt.Name+" overview", fmt.Sprintf("%s %s overview (%d methods)", tgt.Type, tgt.Name, methodCount), ov)
		}
	case "PROG", "INCL", "FUNC":
		srcRes, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_read_source", map[string]any{"type": contextPackSourceTypes[tgt.Type], "name": tgt.Name})
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s source: %v", tgt.Type, tgt.Name, err))
			return
		}
		writeSource(srcRes, 0)
	case "FUGR":
		res, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_repository_children", map[string]any{"type": "FUGR", "name": tgt.Name})
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("FUGR %s: %v", tgt.Name, err))
			return
		}
		writeJSON("fugr", slug+".fugr.json", "FUGR "+tgt.Name, fmt.Sprintf("FUGR %s (%d items)", tgt.Name, sliceLenAny(res, "items", "children")), res)
	case "TABL", "STRU":
		td, err := cachedTableDef, error(nil)
		if td == nil {
			td, err = b.engine.sapBridge.ReadTool(ctx, profile, "sap_table_definition", map[string]any{"name": tgt.Name})
		}
		if err != nil && tgt.Type == "STRU" {
			td, err = b.engine.sapBridge.ReadTool(ctx, profile, "sap_read_ddic", map[string]any{"type": "STRUCTURE", "name": tgt.Name})
		}
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s: %v", tgt.Type, tgt.Name, err))
			return
		}
		writeJSON("ddic", fmt.Sprintf("%s.%s.json", slug, typeDir), tgt.Type+" "+tgt.Name, fmt.Sprintf("%s %s (%d fields)", tgt.Type, tgt.Name, sliceLenAny(td, "fields", "components")), td)
	case "DTEL", "DOMA", "TTYP":
		res, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_read_ddic", map[string]any{"type": tgt.Type, "name": tgt.Name})
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("%s %s: %v", tgt.Type, tgt.Name, err))
			return
		}
		writeJSON("ddic", fmt.Sprintf("%s.%s.json", slug, typeDir), tgt.Type+" "+tgt.Name, fmt.Sprintf("%s %s definition", tgt.Type, tgt.Name), res)
	case "MSAG":
		res, err := b.engine.sapBridge.ReadTool(ctx, profile, "sap_read_message_class", map[string]any{"name": tgt.Name})
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("MSAG %s: %v", tgt.Name, err))
			return
		}
		writeJSON("message_class", slug+".msag.json", "MSAG "+tgt.Name, fmt.Sprintf("MSAG %s (%d messages)", tgt.Name, sliceLenAny(res, "messages")), res)
	}
	return entries, warnings
}

func sourceResponseToText(res map[string]any) (string, int) {
	if res == nil {
		return "", 0
	}
	if lines := stringSliceFromAny(res["lines"]); lines != nil {
		if len(lines) == 0 {
			return "", 0
		}
		return strings.Join(lines, "\n") + "\n", len(lines)
	}
	if src, ok := res["source"].(string); ok {
		return src, countTextLines(src)
	}
	raw, _ := marshalPrettyJSON(res)
	return string(raw), countTextLines(string(raw))
}

func countTextLines(text string) int {
	trimmed := strings.TrimSuffix(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"), "\n")
	if trimmed == "" {
		return 0
	}
	return strings.Count(trimmed, "\n") + 1
}

func marshalPrettyJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	err := enc.Encode(v)
	return buf.Bytes(), err
}

func ensureRegularSubdir(root *os.Root, rel, symlinkErr string) error {
	info, err := root.Lstat(rel)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return errors.New(symlinkErr)
		}
		if mkErr := root.Mkdir(rel, 0o700); mkErr != nil && !errors.Is(mkErr, os.ErrExist) {
			return mkErr
		}
		if info, err = root.Lstat(rel); err != nil {
			return err
		}
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New(symlinkErr)
	}
	return nil
}

func ensureRefsDirectory(ctx context.Context, worktreeRoot string) (*os.Root, error) {
	realRoot, err := filepath.EvalSymlinks(worktreeRoot)
	if err != nil {
		return nil, err
	}
	wtRoot, err := os.OpenRoot(realRoot)
	if err != nil {
		return nil, err
	}
	defer wtRoot.Close()
	const symlinkMsg = "SAP ADE refs directory must be a regular local directory without symlinks."
	curRel := ""
	for part := range strings.SplitSeq(contextPackDir, "/") {
		if curRel == "" {
			curRel = part
		} else {
			curRel += "/" + part
		}
		if err := ensureRegularSubdir(wtRoot, curRel, symlinkMsg); err != nil {
			return nil, err
		}
	}
	refsRoot, err := wtRoot.OpenRoot(contextPackDir)
	if err != nil {
		return nil, errors.New(symlinkMsg)
	}
	if err := ensureRefsGitIgnore(refsRoot); err != nil {
		_ = refsRoot.Close()
		return nil, err
	}
	_ = ensureSapAdeGitInfoExclude(ctx, realRoot)
	return refsRoot, nil
}

func ensureRefsGitIgnore(refsRoot *os.Root) error {
	f, err := refsRoot.OpenFile(".gitignore", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err == nil {
		_, wErr := f.WriteString(refsGitIgnoreMarker)
		return errors.Join(wErr, f.Sync(), f.Close())
	}
	if !errors.Is(err, os.ErrExist) {
		return err
	}
	if info, err := refsRoot.Lstat(".gitignore"); err != nil || !info.Mode().IsRegular() {
		return errors.New("SAP ADE refs .gitignore must be a regular file.")
	}
	existing, err := refsRoot.Open(".gitignore")
	if err != nil {
		return err
	}
	data, rErr := io.ReadAll(io.LimitReader(existing, 64*1024))
	_ = existing.Close()
	if rErr != nil {
		return rErr
	}
	for line := range strings.SplitSeq(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "*" {
			return nil
		}
	}
	return errors.New("SAP ADE refs directory has an incompatible .gitignore.")
}

func ensureSapAdeGitInfoExclude(ctx context.Context, realRoot string) error {
	res, err := gitworktree.RunGit(ctx, []string{"rev-parse", "--git-path", "info/exclude"}, gitworktree.GitRunOptions{Dir: realRoot})
	if err != nil {
		return err
	}
	excludePath := strings.TrimSpace(string(res.Stdout))
	if excludePath == "" {
		return nil
	}
	if !filepath.IsAbs(excludePath) {
		excludePath = filepath.Join(realRoot, excludePath)
	}
	if err := os.MkdirAll(filepath.Dir(excludePath), 0o755); err != nil {
		return err
	}
	existing, err := os.ReadFile(excludePath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for line := range strings.SplitSeq(strings.ReplaceAll(string(existing), "\r\n", "\n"), "\n") {
		if t := strings.TrimSpace(line); t == ".sap-ade/" || t == ".sap-ade" || t == "/.sap-ade/" {
			return nil
		}
	}
	var buf bytes.Buffer
	buf.Write(existing)
	if len(existing) > 0 && existing[len(existing)-1] != '\n' {
		buf.WriteByte('\n')
	}
	buf.WriteString(".sap-ade/\n")
	return os.WriteFile(excludePath, buf.Bytes(), 0o644)
}

func writeRefFile(refsRoot *os.Root, subDir, filename string, data []byte) (string, error) {
	if err := ensureRegularSubdir(refsRoot, subDir, "SAP ADE refs subdirectory must be a regular directory without symlinks."); err != nil {
		return "", err
	}
	subRoot, err := refsRoot.OpenRoot(subDir)
	if err != nil {
		return "", err
	}
	defer subRoot.Close()
	var randBuf [6]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return "", err
	}
	tmpName := ".tmp-" + hex.EncodeToString(randBuf[:])
	f, err := subRoot.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	renamed := false
	defer func() {
		if !renamed {
			_ = subRoot.Remove(tmpName)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return "", err
	}
	if err := subRoot.Rename(tmpName, filename); err != nil {
		return "", err
	}
	renamed = true
	return contextPackDir + "/" + subDir + "/" + filename, nil
}

func rejectSapAdePaths(paths []string) error {
	for _, p := range paths {
		if gitworktree.IsInternalSapAdePath(p) {
			return errors.New(sapAdeRefsReadOnlyErr)
		}
	}
	return nil
}
