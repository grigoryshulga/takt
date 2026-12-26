package gitworktree

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"sap-ade-sidecar/internal/domain/abap"
)

const (
	DiffSuffix        = ".sap-review.diff"
	defaultPatchLimit = 58_000
)

var (
	objectNameRe      = regexp.MustCompile(`(?i)^` + abap.ObjectIdentifier + `$`)
	sourceTargetKinds = map[string]string{"CLASS": "CLASS", "CLAS": "CLASS", "INTERFACE": "INTERFACE", "INTF": "INTERFACE", "REPORT": "REPORT", "PROGRAM": "REPORT", "PROG": "REPORT", "INCLUDE": "INCLUDE", "INCL": "INCLUDE", "FUNCTION": "FUNCTION", "FUNC": "FUNCTION"}
)

type (
	Target struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	LocalSourceFile struct{ Path, Actual string }
	LocalSourceSet  struct {
		Files                                 map[string]LocalSourceFile
		Order, Pathspecs, MissingFromCheckout []string
		Prefix                                string
	}
	FileChange struct {
		Path    string `json:"path"`
		Status  string `json:"status"`
		Added   int    `json:"added"`
		Deleted int    `json:"deleted"`
	}
	CompareSourcesOptions struct {
		PatchLimit     int
		IncludeContext bool
	}
	LocalSourceFingerprint struct {
		Path              string `json:"path"`
		SourceFingerprint string `json:"sourceFingerprint"`
	}
	CompareSourcesResult struct {
		Patch          string                  `json:"patch"`
		Truncated      bool                    `json:"truncated"`
		FileChanges    []FileChange            `json:"fileChanges"`
		MissingLocal   []string                `json:"missingLocal"`
		UnavailableSap []string                `json:"unavailableSap"`
		ComparedAt     int64                   `json:"comparedAt"`
		Paths          []string                `json:"paths"`
		Etag           string                  `json:"etag"`
		Sources        [][3]string             `json:"sources,omitempty"`
		LocalSource    *LocalSourceFingerprint `json:"localSource,omitempty"`
	}
)

func atoiOrZero(s string) int { n, _ := strconv.Atoi(s); return n }
func SourceTarget(typeName, name string) *Target {
	if n := strings.TrimSpace(name); objectNameRe.MatchString(n) {
		if k, ok := sourceTargetKinds[strings.ToUpper(strings.TrimSpace(typeName))]; ok {
			return &Target{k, strings.ToUpper(n)}
		}
	}
	return nil
}

func LocalSources(ctx context.Context, root string, target Target) (*LocalSourceSet, error) {
	return runChecked(func() (*LocalSourceSet, error) {
		enc := abap.AbapFileName(target.Name)
		prefix := enc + "." + map[string]string{"CLASS": "clas", "INTERFACE": "intf", "REPORT": "prog", "INCLUDE": "prog"}[target.Type]
		specs := []string{":(icase,glob)**/*.fugr." + enc + ".abap"}
		if target.Type != "FUNCTION" {
			specs = []string{":(icase,glob)**/" + prefix + ".abap"}
			for _, p := range abap.PartNames {
				if target.Type == "CLASS" {
					specs = append(specs, ":(icase,glob)**/"+prefix+"."+p.Suffix+".abap")
				}
			}
		}
		var listed, removed *GitResult
		abortIf(runParallel(
			func() (e error) {
				listed, e = RunGit(ctx, append([]string{"ls-files", "-z", "--cached", "--others", "--exclude-standard", "--"}, specs...), GitRunOptions{Dir: root})
				return
			},
			func() (e error) {
				removed, e = RunGit(ctx, append([]string{"diff", "--name-only", "--no-renames", "--diff-filter=D", "-z", "HEAD", "--"}, specs...), GitRunOptions{Dir: root})
				return
			},
		))
		realRoot, deleted, seen, files, dirs := must(canonicalRealPath(root)), map[string]bool{}, map[string]bool{}, map[string]LocalSourceFile{}, map[string]struct{}{}
		var order, missing []string
		for _, p := range splitNull(removed.Stdout) {
			deleted[p] = !IsInternalSapAdePath(p)
		}
		for _, p := range append(splitNull(listed.Stdout), splitNull(removed.Stdout)...) {
			if IsInternalSapAdePath(p) || seen[p] {
				continue
			}
			seen[p] = true
			key, actual := strings.ToLower(filepath.Base(filepath.FromSlash(p))), ""
			if resolved, rerr := filepath.EvalSymlinks(filepath.Join(realRoot, filepath.FromSlash(p))); os.IsNotExist(rerr) {
				if !deleted[p] {
					missing = append(missing, p)
					continue
				}
			} else {
				abortIf(rerr)
				rel := must(filepath.Rel(realRoot, resolved))
				failIf(filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(filepath.ToSlash(rel), "../"), "Локальный исходник находится вне worktree.")
				failIf(!must(os.Stat(resolved)).Mode().IsRegular(), "Локальный исходник должен быть обычным файлом.")
				actual = resolved
			}
			failIf(files[key].Path != "", fmt.Sprintf("В worktree несколько файлов с именем %s.", key))
			files[key], order, dirs[filepath.ToSlash(filepath.Dir(filepath.FromSlash(p)))] = LocalSourceFile{p, actual}, append(order, key), struct{}{}
		}
		failIf(target.Type == "FUNCTION" && len(files) > 1, "В worktree несколько исходников этого функционального модуля.")
		failIf(target.Type == "CLASS" && len(dirs) > 1, "Части класса лежат в разных каталогах. Оставьте один комплект файлов для сравнения.")
		return &LocalSourceSet{files, order, specs, missing, prefix}, nil
	})
}

func gitPatchPath(side, p string) string {
	v := side + "/" + p
	if strings.IndexFunc(v, func(r rune) bool { return r <= 0x20 || r == '"' || r == '\\' || r == 0x7f }) < 0 {
		return v
	}
	return strconv.Quote(v)
}

func runGitDiff(ctx context.Context, tempDir, relPath string, before, after []byte, needPatch bool) (*ByteCompareResult, error) {
	return runChecked(func() (*ByteCompareResult, error) {
		st, z := "modified", 0
		if before == nil && after != nil {
			st = "added"
		} else if after == nil && before != nil {
			st = "deleted"
		} else if bytes.Equal(before, after) {
			return &ByteCompareResult{"unchanged", &z, &z, ""}, nil
		}
		for _, raw := range [][]byte{before, after} {
			if raw != nil {
				if _, err := Text(raw); errors.Is(err, ErrBinaryFile) || errors.Is(err, ErrInvalidUTF8) {
					return &ByteCompareResult{Status: st}, nil
				} else {
					abortIf(err)
				}
			}
		}
		if tempDir == "" {
			tempDir = must(os.MkdirTemp("", effectiveConfig(nil).DiffTempPrefix))
			defer os.RemoveAll(tempDir)
		}
		sideFile := func(name string, raw []byte) string {
			if raw == nil {
				return os.DevNull
			}
			p := filepath.Join(tempDir, name)
			abortIf(os.WriteFile(p, raw, 0o600))
			return p
		}
		args := append([]string{"diff", "--no-index", "--no-color", "--no-ext-diff", "--text"}, map[bool][]string{true: {"--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= "}, false: {"--numstat"}}[needPatch]...)
		_, err := RunGit(ctx, append(args, "--", sideFile("before", before), sideFile("after", after)), GitRunOptions{Dir: tempDir})
		if err == nil {
			return &ByteCompareResult{"unchanged", &z, &z, ""}, nil
		}
		ge, ok := asGitExecError(err)
		if !ok || ge.ExitCode != 1 {
			return nil, err
		}
		if !needPatch {
			f := strings.SplitN(strings.TrimSpace(string(ge.Stdout)), "\t", 3)
			a, d := atoiOrZero(f[0]), atoiOrZero(f[min(1, len(f)-1)])
			return &ByteCompareResult{st, &a, &d, ""}, nil
		}
		lines, op, np := strings.Split(string(ge.Stdout), "\n"), gitPatchPath("a", relPath), gitPatchPath("b", relPath)
		first := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "@@ ") })
		if first < 0 {
			return &ByteCompareResult{st, &z, &z, strings.Join(append([]string{"diff --git " + op + " " + np}, lines[1:]...), "\n")}, nil
		}
		a, d := 0, 0
		for _, l := range lines[first:] {
			if strings.HasPrefix(l, "+") {
				a++
			} else if strings.HasPrefix(l, "-") {
				d++
			}
		}
		hdrs := append([]string{"diff --git " + op + " " + np}, lines[1:max(1, first-2)]...)
		return &ByteCompareResult{st, &a, &d, strings.Join(append(append(hdrs, map[bool]string{true: "--- /dev/null", false: "--- " + op}[before == nil], map[bool]string{true: "+++ /dev/null", false: "+++ " + np}[after == nil]), lines[first:]...), "\n")}, nil
	})
}

func CompareSources(ctx context.Context, localFiles *LocalSourceSet, target Target, source *SapSourcePayload, opts *CompareSourcesOptions, cfg *Config) (*CompareSourcesResult, error) {
	return runChecked(func() (*CompareSourcesResult, error) {
		patchLimit, includeCtx := defaultPatchLimit, false
		if opts != nil {
			patchLimit, includeCtx = cmp.Or(opts.PatchLimit, defaultPatchLimit), opts.IncludeContext
		}
		failIf(source == nil || source.Lines == nil || (source.Name != "" && source.Name != target.Name) || (source.Type != "" && source.Type != target.Type), "Адаптер SAP вернул исходник в неизвестном формате.")
		failIf(target.Type == "FUNCTION" && source.Function != nil && source.Function.State != "" && source.Function.State != "ACTIVE", "SAP вернул черновик функционального модуля вместо активного исходника.")
		primary := localFiles.Prefix + ".abap"
		if target.Type == "FUNCTION" {
			for k := range localFiles.Files {
				primary = k
			}
			if len(localFiles.Order) > 0 {
				primary = localFiles.Order[0]
			}
			failIf(source.Group != "" && primary != fmt.Sprintf("%s.fugr.%s.abap", abap.AbapFileName(source.Group), abap.AbapFileName(target.Name)), "Локальный функциональный модуль относится к другой группе функций.")
		}
		remote, keys, paths := map[string][]string{primary: source.Lines}, []string{primary}, []string(nil)
		if target.Type == "CLASS" && source.Locals != nil {
			for _, e := range abap.PartNames {
				if lines := source.Locals[e.Property]; len(lines) > 0 {
					k := localFiles.Prefix + "." + e.Suffix + ".abap"
					remote[k], keys = lines, append(keys, k)
				}
			}
		}
		ordered := localFiles.Order
		if len(ordered) == 0 {
			for k := range localFiles.Files {
				ordered = append(ordered, k)
			}
			sort.Slice(ordered, func(i, j int) bool { return localFiles.Files[ordered[i]].Path < localFiles.Files[ordered[j]].Path })
		}
		for _, k := range ordered {
			if lf, ok := localFiles.Files[k]; ok {
				paths = append(paths, lf.Path)
			}
			if !slices.Contains(keys, k) {
				keys = append(keys, k)
			}
		}
		for k := range localFiles.Files {
			if !slices.Contains(keys, k) {
				keys = append(keys, k)
			}
		}
		tempDir := must(os.MkdirTemp("", effectiveConfig(cfg).DiffTempPrefix))
		defer os.RemoveAll(tempDir)
		var diffBuf strings.Builder
		fileChanges, missingLocal, unavailableSap, sources, localSource := []FileChange{}, []string{}, []string{}, [][3]string(nil), (*LocalSourceFingerprint)(nil)
		for _, key := range keys {
			lf, ok := localFiles.Files[key]
			if !ok {
				missingLocal = append(missingLocal, key)
				continue
			}
			if target.Type == "CLASS" && key != primary && source.Locals == nil {
				unavailableSap = append(unavailableSap, lf.Path)
				continue
			}
			remoteLines, hasRemote := remote[key]
			if lf.Actual == "" && !hasRemote {
				continue
			}
			var beforeB, afterB []byte
			var bs, as string
			if lf.Actual != "" {
				raw := must(os.ReadFile(lf.Actual))
				abortIf(ctx.Err())
				as, afterB = normalizeCRLF(string(raw)), []byte(normalizeCRLF(string(raw)))
				if includeCtx && key == primary {
					sum := sha256.Sum256(raw)
					localSource = &LocalSourceFingerprint{lf.Path, hex.EncodeToString(sum[:])}
				}
			}
			if hasRemote {
				bs = abap.SourceText(remoteLines)
				if target.Type == "CLASS" && key == primary && afterB != nil {
					bs = abap.AlignClassSourceForCompare(bs, as)
				}
				beforeB = []byte(bs)
			}
			res := must(runGitDiff(ctx, tempDir, lf.Path, beforeB, afterB, true))
			diffBuf.WriteString(res.Patch)
			fc := FileChange{Path: lf.Path, Status: res.Status}
			if res.Added != nil {
				fc.Added, fc.Deleted = *res.Added, *res.Deleted
			}
			fileChanges = append(fileChanges, fc)
			if includeCtx && res.Status != "unchanged" {
				sources = append(sources, [3]string{lf.Path, bs, as})
			}
		}
		out := []byte(diffBuf.String())
		truncated, end := len(out) > patchLimit, len(out)
		if truncated {
			end = max(0, bytes.LastIndexByte(out[:patchLimit], '\n')+1)
		}
		return &CompareSourcesResult{string(out[:end]), truncated, fileChanges, missingLocal, unavailableSap, time.Now().UnixMilli(), paths, source.Etag, sources, localSource}, nil
	})
}

func SaveDiffFile(ctx context.Context, root, filename, contents string, cfg *Config) (string, error) {
	c := effectiveConfig(cfg)
	return SaveSnapshot(ctx, root, c.DiffDirectory, map[bool]string{true: "# Снимки сравнения SAP Worktrees\n*\n", false: "# Снимки сравнения SAP ADE\n*\n"}[c.DiffDirectory == ".orca-sap-diffs"], filename, contents)
}
func mapSlice[T any](in []T, fn func(T) T) []T {
	out := make([]T, len(in))
	for i, v := range in {
		out[i] = fn(v)
	}
	return out
}
func uniqueStrings(items []string) []string {
	seen, out := map[string]bool{}, []string{}
	for _, v := range items {
		if v != "" && !seen[v] {
			seen[v], out = true, append(out, v)
		}
	}
	return out
}
