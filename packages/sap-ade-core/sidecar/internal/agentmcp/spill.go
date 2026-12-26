package agentmcp

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sap-ade-sidecar/internal/domain/abap"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultContextSpillThresholdBytes = 8 * 1024
	DefaultContextDirectory           = ".sap-ade/context"
	DefaultContextMaxFiles            = 50
	DefaultContextMaxAge              = 24 * time.Hour
	DefaultPreviewMaxChars            = 1200
	DefaultPreviewMaxLines            = 20
	DefaultContextReadMaxBytes        = 8 * 1024 * 1024
)

var (
	nonPrintableControlsRe        = regexp.MustCompile(`[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]`)
	slugSanitizeRe                = regexp.MustCompile(`[^a-z0-9_]+`)
	contextArtifactFilenameRe     = regexp.MustCompile(`^[a-z0-9_-]+\.(json|abap|md|txt)$`)
	ErrContextArtifactInvalidPath = errors.New("invalid SAP ADE context artifact path")
	ErrContextArtifactTooLarge    = errors.New("SAP ADE context artifact exceeds maximum read size")
	ErrContextArtifactNotRegular  = errors.New("SAP ADE context artifact must be a regular local file without symlinks")
	errContextDirNotRegular       = errors.New("SAP ADE context directory must be a regular local directory without symlinks.")
)

type SpilledResult struct {
	Spilled      bool           `json:"spilled"`
	Tool         string         `json:"tool"`
	ID           string         `json:"id"`
	FilePath     string         `json:"filePath"`
	SapURI       string         `json:"sapUri,omitempty"`
	SizeBytes    int            `json:"sizeBytes"`
	PayloadBytes int            `json:"payloadBytes"`
	Format       string         `json:"format"`
	Metadata     map[string]any `json:"metadata"`
	Preview      string         `json:"preview"`
	Hint         string         `json:"hint"`
}
type ContextReadResult struct {
	Found     bool   `json:"found"`
	Expired   bool   `json:"expired,omitempty"`
	FilePath  string `json:"filePath"`
	Format    string `json:"format,omitempty"`
	SizeBytes int    `json:"sizeBytes,omitempty"`
	Data      any    `json:"data,omitempty"`
	Content   string `json:"content,omitempty"`
}
type SpillOutcome struct {
	Spilled bool
	Value   any
}
type ContextReadOptions struct {
	ContextDirectory string
	MaxBytes         int
}
type PruneOptions struct {
	MaxFiles     *int
	MaxAge       *time.Duration
	Now          time.Time
	KeepFilename string
}
type SpillOptions struct {
	WorktreeRoot, Tool, ContextDirectory string
	Input                                jObj
	Value, ThresholdBytes                any
	MaxFiles                             *int
	MaxAge                               *time.Duration
	PreviewMaxChars, PreviewMaxLines     int
	Now                                  func() time.Time
}
type ToolCallFunc func(ctx context.Context, scope *Scope, tool string, input jObj) (any, error)
type SpillMiddlewareOptions struct {
	ThresholdBytes                   any
	ThresholdFunc                    func(ctx context.Context, scope *Scope, tool string) (any, error)
	Env                              map[string]string
	ContextDirectory                 string
	MaxFiles                         *int
	MaxAge                           *time.Duration
	PreviewMaxChars, PreviewMaxLines int
	Now                              func() time.Time
	ResolveWorktreeRoot              func(scope *Scope) string
}

func ValidRelativePath(p string, maxLen int) bool {
	return abap.ValidRelativePath(p, posOr(maxLen, 1024))
}
func normalizeContextDirectory(dir string) (string, error) {
	c := strings.TrimRight(cmp.Or(trim(dir), DefaultContextDirectory), "/")
	return c, pick(!ValidRelativePath(c, 256), errors.New("SAP ADE context directory must be a valid worktree-relative path."), nil)
}
func openSafeContextRoot(wtPath, normDir string, create bool, notRegErr error) (*os.Root, string, bool, error) {
	realRoot, err := filepath.EvalSymlinks(wtPath)
	if err != nil {
		return nil, "", false, err
	}
	wtRoot, err := os.OpenRoot(realRoot)
	if err != nil {
		return nil, "", false, err
	}
	defer wtRoot.Close()
	cur := ""
	for _, part := range strings.Split(normDir, "/") {
		cur = strings.TrimPrefix(cur+"/"+part, "/")
		st, err := wtRoot.Lstat(cur)
		if errors.Is(err, os.ErrNotExist) {
			if !create {
				return nil, realRoot, false, nil
			}
			if err = wtRoot.Mkdir(cur, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
				return nil, "", false, err
			}
			st, err = wtRoot.Lstat(cur)
		}
		if err != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
			return nil, "", false, fmt.Errorf("%w: %v", cmp.Or(notRegErr, errContextDirNotRegular), cmp.Or(err, errors.New("symlinks forbidden")))
		}
	}
	ctxRoot, err := wtRoot.OpenRoot(normDir)
	return ctxRoot, realRoot, err == nil, pick(errors.Is(err, os.ErrNotExist) && !create, nil, err)
}
func ReadContextArtifact(worktreeRoot, filePath string, opts ContextReadOptions) (*ContextReadResult, error) {
	normDir, err := normalizeContextDirectory(opts.ContextDirectory)
	fn := strings.TrimPrefix(filePath, normDir+"/")
	if err != nil || trim(worktreeRoot) == "" || !ValidRelativePath(filePath, 512) || !strings.HasPrefix(filePath, normDir+"/") || !contextArtifactFilenameRe.MatchString(fn) {
		return nil, fmt.Errorf("%w: invalid path", ErrContextArtifactInvalidPath)
	}
	canon, maxB := normDir+"/"+fn, posOr(opts.MaxBytes, DefaultContextReadMaxBytes)
	exp := &ContextReadResult{Expired: true, FilePath: canon}
	ctxRoot, _, exists, err := openSafeContextRoot(trim(worktreeRoot), normDir, false, ErrContextArtifactNotRegular)
	if err != nil || !exists {
		return exp, err
	}
	defer ctxRoot.Close()
	st, err := ctxRoot.Lstat(fn)
	if errors.Is(err, os.ErrNotExist) {
		return exp, nil
	}
	if err != nil || !st.Mode().IsRegular() {
		return nil, ErrContextArtifactNotRegular
	}
	if st.Size() > int64(maxB) {
		return nil, ErrContextArtifactTooLarge
	}
	f, err := ctxRoot.Open(fn)
	if err != nil {
		return exp, pick(errors.Is(err, os.ErrNotExist), nil, ErrContextArtifactNotRegular)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, int64(maxB)+1))
	if err != nil || len(raw) > maxB {
		return nil, cmp.Or(err, ErrContextArtifactTooLarge)
	}
	res := &ContextReadResult{Found: true, FilePath: canon, Format: strings.TrimPrefix(filepath.Ext(fn), "."), SizeBytes: len(raw)}
	if res.Format == "json" {
		return res, json.Unmarshal(raw, &res.Data)
	}
	res.Content = string(raw)
	return res, nil
}
func ResolveSpillThresholdBytes(value any, env map[string]string, fallback int) (int, bool) {
	parse := func(raw string) (int, bool, bool) {
		t := strings.ToLower(trim(raw))
		if t == "0" || t == "off" || t == "false" || t == "disabled" {
			return 0, false, true
		}
		p, err := strconv.ParseFloat(t, 64)
		ok := t != "" && err == nil && !math.IsNaN(p) && !math.IsInf(p, 0) && p > 0
		return int(math.Floor(max(p, 0))), ok, ok
	}
	if b, ok := value.(bool); ok && !b {
		return 0, false
	} else if s, ok := value.(string); ok {
		if n, en, ok := parse(s); ok {
			return n, en
		}
	} else if f, ok := toNum(value); ok {
		return int(math.Floor(max(f, 0))), f > 0
	}
	if n, en, ok := parse(pick(env != nil, env["SAP_ADE_MCP_SPILL_THRESHOLD_BYTES"], os.Getenv("SAP_ADE_MCP_SPILL_THRESHOLD_BYTES"))); ok {
		return n, en
	}
	return posOr(fallback, DefaultContextSpillThresholdBytes), true
}
func IsSpilledResult(value any) bool {
	switch v := value.(type) {
	case *SpilledResult:
		return v != nil && v.Spilled && v.FilePath != ""
	case SpilledResult:
		return v.Spilled && v.FilePath != ""
	case jObj:
		_, okP := v["filePath"].(string)
		_, okS := toNum(v["sizeBytes"])
		return boolFromMap(v, "spilled") && okP && okS
	}
	return false
}
func BuildSpillPreviewText(content string, maxChars, maxLines int) string {
	maxChars, maxLines = posOr(maxChars, DefaultPreviewMaxChars), posOr(maxLines, DefaultPreviewMaxLines)
	lines := strings.Split(nonPrintableControlsRe.ReplaceAllString(normalizeNewlines(content), ""), "\n")
	trunc := len(lines) > maxLines
	if trunc {
		lines = lines[:maxLines]
	}
	p := strings.Join(lines, "\n")
	if r := []rune(p); len(r) > maxChars {
		p, trunc = string(r[:maxChars]), true
	}
	return strings.TrimRight(p, " \t\n\r\f\v") + pick(trunc, "\n... [truncated]", "")
}
func BuildSpillSapURI(tool string, in jObj, value any) string {
	obj, esc := mapOf(toGenericValue(value)), url.PathEscape
	p := func(k string) string { return upperNonEmpty(pickStr(obj, in, k)) }
	pr := mapOf(toGenericValue(cmp.Or(obj["pullRequest"], obj["pr"])))
	if tool == "sap_pr_commit" || tool == "sap_pr_update" || tool == "sap_pr_status" {
		if boolFromMap(obj, "dryRun") {
			return ""
		}
		if u := cmp.Or(stringFromMap(obj, "sapUri"), stringFromMap(pr, "sapUri")); u != "" {
			return u
		}
		prof := cmp.Or(stringFromMap(obj, "profileId"), stringFromMap(pr, "profileId"))
		if n, ok := toSafeInt64(cmp.Or(obj["prNumber"], pr["number"], pr["prNumber"])); ok && n > 0 && prof != "" {
			return fmt.Sprintf("sap://pr/%s/%d", esc(prof), n)
		}
		return ""
	}
	if u := cmp.Or(stringFromMap(obj, "sapUri"), stringFromMap(pr, "sapUri")); u != "" {
		return u
	}
	switch tool {
	case "sap_table_definition", "sap_table_data":
		n := p(pick(tool == "sap_table_data", "table", "name"))
		return pick(n != "", "sap://table/"+esc(n)+"?mode="+pick(tool == "sap_table_data", "data", "struct"), "")
	case "sap_bind_transport", "sap_transports":
		tr := p("trkorr|number|transport")
		return pick(tr != "", "sap://transport/"+esc(tr), "")
	case "sap_where_used":
		n := abap.ParseProgramIncludeName(p("name")).BaseName
		return pick(n != "", "sap://where-used/"+esc(n), "")
	case "sap_search":
		q := trim(stringFromMap(in, "query"))
		return pick(q != "", "sap://search/"+esc(q), "")
	case "sap_read_source", "sap_outline", "sap_class_overview", "sap_object_history":
		if n := p("objectName|name"); n != "" {
			norm := abap.NormalizeObjectTarget(cmp.Or(p("objectType|type"), "PROG"), n, "")
			return "sap://object/" + esc(cmp.Or(norm.ObjectType, "PROG")) + "/" + esc(norm.ObjectName)
		}
	}
	return ""
}
func ExtractSpillMetadata(tool string, in jObj, value any, lineCount int) jObj {
	meta, gen := jObj{"lineCount": lineCount}, toGenericValue(value)
	obj := mapOf(gen)
	if obj == nil {
		if arr, ok := gen.([]any); ok {
			meta["itemCount"] = len(arr)
		}
		return meta
	}
	pr, ks, ac := mapOf(toGenericValue(cmp.Or(obj["pullRequest"], obj["pr"]))), sortedKeys(obj), map[string]int{}
	trunc512 := func(s string) string {
		if r := []rune(s); len(r) > 512 {
			return string(r[:512])
		}
		return s
	}
	sOf := func(k string) string { return cmp.Or(stringFromMap(obj, k), stringFromMap(pr, k)) }
	for _, k := range strings.Fields("type name state method part symbol table profileId baseEnv title transport dumpId exception program prId") {
		if v := cmp.Or(sOf(k), stringFromMap(in, k)); v != "" {
			meta[k] = pick(k == "title", trunc512(v), v)
		}
	}
	prNum, hasPRNum := toSafeInt64(cmp.Or(obj["prNumber"], pr["number"], pr["prNumber"]))
	if (tool == "sap_pr_commit" || tool == "sap_pr_update" || tool == "sap_pr_status") && !boolFromMap(obj, "dryRun") {
		if prID := cmp.Or(stringFromMap(obj, "prId"), stringFromMap(pr, "id")); prID != "" {
			sapURI := BuildSpillSapURI(tool, in, value)
			tr := cmp.Or(stringFromMap(pr, "resolvedTransport"), stringFromMap(obj, "resolvedTransport"), stringFromMap(pr, "transport"), stringFromMap(obj, "transport"))
			title := trunc512(cmp.Or(sOf("title"), stringFromMap(in, "prTitle")))
			nested := jObj{"id": prID, "profileId": sOf("profileId"), "title": title, "state": sOf("state"), "baseEnv": sOf("baseEnv"), "sapUri": sapURI, "transport": tr, "workspaceId": sOf("workspaceId"), "createdAt": sOf("createdAt"), "updatedAt": sOf("updatedAt")}
			meta["prId"], meta["sapUri"], meta["transport"], meta["workspaceId"], meta["title"], meta["createdAt"], meta["updatedAt"] = prID, sapURI, tr, nested["workspaceId"], title, nested["createdAt"], nested["updatedAt"]
			if hasPRNum && prNum > 0 {
				meta["prNumber"], nested["number"] = int(prNum), int(prNum)
			}
			for _, bk := range [3]string{"isDraft", "created", "linkedToThread"} {
				for _, m := range [2]jObj{obj, pr} {
					if v, ok := m[bk].(bool); ok {
						meta[bk] = v
						if bk == "isDraft" {
							nested[bk] = v
						}
						break
					}
				}
			}
			for _, ik := range [3]string{"additions", "deletions", "changedFiles"} {
				if n, ok := toSafeInt64(cmp.Or(obj[ik], pr[ik])); ok {
					meta[ik], nested[ik] = int(n), int(n)
				}
			}
			meta["pr"] = nested
		}
	}
	if hasPRNum && prNum > 0 {
		meta["prNumber"] = int(prNum)
	}
	for _, k := range ks {
		if arr, ok := toAnySlice(obj[k]); ok {
			ac[k] = len(arr)
		}
	}
	meta["keys"] = ks[:min(len(ks), 25)]
	if len(ac) > 0 {
		meta["arrayCounts"] = ac
		if n, ok := ac["lines"]; ok {
			meta["returnedLines"] = n
		}
		if n, ok := ac["rows"]; ok {
			meta["rowCount"] = n
		}
	}
	if tr, ok := obj["truncated"].(bool); ok {
		meta["truncated"] = tr
	}
	return meta
}
func PruneContextArtifacts(dir string, opts PruneOptions) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{}, pick(errors.Is(err, os.ErrNotExist), nil, err)
	}
	maxFiles, maxAge, now := derefOr(opts.MaxFiles, DefaultContextMaxFiles), derefOr(opts.MaxAge, DefaultContextMaxAge), opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	type fe struct {
		name string
		mod  time.Time
	}
	var keep []fe
	removed := []string{}
	for _, e := range entries {
		if n := e.Name(); !strings.HasPrefix(n, ".") {
			if st, err := e.Info(); err == nil && st.Mode().IsRegular() {
				if n != opts.KeepFilename && maxAge >= 0 && now.Sub(st.ModTime()) > maxAge {
					_ = os.Remove(filepath.Join(dir, n))
					removed = append(removed, n)
				} else {
					keep = append(keep, fe{n, st.ModTime()})
				}
			}
		}
	}
	if maxFiles >= 0 && len(keep) > maxFiles {
		slices.SortFunc(keep, func(a, b fe) int { return cmp.Or(a.mod.Compare(b.mod), cmp.Compare(a.name, b.name)) })
		for ex, i := len(keep)-maxFiles, 0; ex > 0 && i < len(keep); i++ {
			if keep[i].name != opts.KeepFilename {
				_ = os.Remove(filepath.Join(dir, keep[i].name))
				removed, ex = append(removed, keep[i].name), ex-1
			}
		}
	}
	return removed, nil
}
func SpillPayload(ctx context.Context, opts SpillOptions) (SpillOutcome, error) {
	limit, en := ResolveSpillThresholdBytes(opts.ThresholdBytes, map[string]string{}, DefaultContextSpillThresholdBytes)
	if IsSpilledResult(opts.Value) || !en || limit <= 0 {
		return SpillOutcome{Value: opts.Value}, nil
	}
	gen, payloadBytes, format, content := mapOf(toGenericValue(opts.Value)), 0, "json", ""
	if s, ok := opts.Value.(string); ok {
		payloadBytes, format, content = len(s), "txt", s
	} else if raw, err := marshalJSON(opts.Value, false); err != nil {
		return SpillOutcome{}, err
	} else if payloadBytes = len(raw); opts.Tool == "sap_read_source" && gen["lines"] != nil {
		format = "abap"
		if lines := extractStringSlice(gen["lines"]); len(lines) > 0 {
			content = strings.Join(lines, "\n") + "\n"
		}
	} else if ind, err := marshalJSON(opts.Value, true); err != nil {
		return SpillOutcome{}, err
	} else {
		content = string(ind)
	}
	decBytes := pick(format == "abap", len(content), payloadBytes)
	if f, ok := toNum(gen["sizeBytes"]); ok && f >= 0 {
		decBytes = int(math.Floor(f))
	}
	if decBytes <= 0 || decBytes <= limit {
		return SpillOutcome{Value: opts.Value}, nil
	}
	normDir, err := normalizeContextDirectory(opts.ContextDirectory)
	if err != nil {
		return SpillOutcome{}, err
	}
	nowTime, slug := nowUTC(opts.Now), strings.Trim(slugSanitizeRe.ReplaceAllString(strings.ToLower(opts.Tool), "_"), "_")
	var rb [4]byte
	_, _ = rand.Read(rb[:])
	id := fmt.Sprintf("%s-%d-%s", cmp.Or(slug[:min(len(slug), 40)], "mcp"), nowTime.UnixMilli(), hex.EncodeToString(rb[:]))
	fn, fp := id+"."+format, normDir+"/"+id+"."+format
	ctxRoot, realRoot, _, err := openSafeContextRoot(opts.WorktreeRoot, normDir, true, nil)
	if err != nil {
		return SpillOutcome{}, err
	}
	defer ctxRoot.Close()
	gitOut := func(a ...string) ([]byte, error) {
		c := exec.CommandContext(ctx, "git", a...)
		c.Dir = realRoot
		return c.Output()
	}
	_, revErr := gitOut("rev-parse", "--git-dir")
	if revErr == nil {
		if tr, err := gitOut("ls-files", "--", normDir); err != nil || trim(string(tr)) != "" {
			return SpillOutcome{}, cmp.Or(err, errors.New("Git already tracks the SAP ADE context directory."))
		}
	}
	if f, err := ctxRoot.OpenFile(".gitignore", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600); err == nil {
		_, wErr := f.WriteString("# SAP ADE MCP context artifacts\n*\n")
		if err = errors.Join(wErr, f.Sync(), f.Close()); err != nil {
			return SpillOutcome{}, err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return SpillOutcome{}, err
	} else if st, err := ctxRoot.Lstat(".gitignore"); err != nil || !st.Mode().IsRegular() {
		return SpillOutcome{}, errors.New("SAP ADE context .gitignore must be a regular file.")
	} else if data, err := ctxRoot.ReadFile(".gitignore"); err != nil || !slices.ContainsFunc(strings.Split(normalizeNewlines(string(data)), "\n"), func(l string) bool { return trim(l) == "*" }) {
		return SpillOutcome{}, cmp.Or(err, errors.New("SAP ADE context directory is occupied by an incompatible .gitignore."))
	}
	if revErr == nil {
		if _, err := gitOut("check-ignore", "-q", "--", fp); err != nil {
			return SpillOutcome{}, errors.New("Git does not ignore SAP ADE context artifacts.")
		}
	}
	tmp := ".tmp-" + strings.ToLower(rand.Text()[:12])
	f, err := ctxRoot.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return SpillOutcome{}, err
	}
	_, wErr := f.Write([]byte(content))
	if err = errors.Join(wErr, f.Sync(), f.Close()); err == nil {
		err = ctxRoot.Rename(tmp, fn)
	}
	if err != nil {
		_ = ctxRoot.Remove(tmp)
		return SpillOutcome{}, err
	}
	_, _ = PruneContextArtifacts(filepath.Join(realRoot, filepath.FromSlash(normDir)), PruneOptions{opts.MaxFiles, opts.MaxAge, nowTime, fn})
	return SpillOutcome{true, &SpilledResult{true, opts.Tool, id, fp, BuildSpillSapURI(opts.Tool, opts.Input, opts.Value), len(content), payloadBytes, format, ExtractSpillMetadata(opts.Tool, opts.Input, opts.Value, countLines(content)), BuildSpillPreviewText(content, opts.PreviewMaxChars, opts.PreviewMaxLines), fmt.Sprintf("Full response saved to %s (%d bytes). Read specific line ranges or search this file locally.", fp, len(content))}}, nil
}
func WithContextSpilling(call ToolCallFunc, opts SpillMiddlewareOptions) ToolCallFunc {
	return func(ctx context.Context, scope *Scope, tool string, input jObj) (any, error) {
		val, err := call(ctx, scope, tool, input)
		if err != nil || IsSpilledResult(val) {
			return val, err
		}
		raw := opts.ThresholdBytes
		if opts.ThresholdFunc != nil {
			if raw, err = opts.ThresholdFunc(ctx, scope, tool); err != nil {
				return nil, err
			}
		}
		lim, en := ResolveSpillThresholdBytes(raw, opts.Env, DefaultContextSpillThresholdBytes)
		wt := derefOr(scope, Scope{}).WorktreeRoot
		if opts.ResolveWorktreeRoot != nil {
			wt = opts.ResolveWorktreeRoot(scope)
		}
		if !en || lim <= 0 || trim(wt) == "" {
			return val, nil
		}
		out, err := SpillPayload(ctx, SpillOptions{wt, tool, opts.ContextDirectory, input, val, lim, opts.MaxFiles, opts.MaxAge, opts.PreviewMaxChars, opts.PreviewMaxLines, opts.Now})
		return out.Value, err
	}
}
