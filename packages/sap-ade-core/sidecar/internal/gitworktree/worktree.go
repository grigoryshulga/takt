package gitworktree

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
)

var functionGroupRe = regexp.MustCompile(`(?i)^[A-Z0-9_/]+$`)

type (
	SapFunctionMeta struct {
		State string `json:"state,omitempty"`
	}
	SapSourcePayload struct {
		Type      string              `json:"type"`
		Name      string              `json:"name"`
		Etag      string              `json:"etag"`
		PartEtags map[string]string   `json:"partEtags,omitempty"`
		Lines     []string            `json:"lines"`
		Group     string              `json:"group,omitempty"`
		Function  *SapFunctionMeta    `json:"function,omitempty"`
		Locals    map[string][]string `json:"locals,omitempty"`
	}
	CheckoutOptions struct {
		IncludeDiff            *bool
		DiffOptions            *CompareSourcesOptions
		Config                 *Config
		PackageName            string
		RefreshBaseline, Force bool
	}
	CheckoutResult struct {
		Status   string                `json:"status"`
		Created  bool                  `json:"created,omitempty"`
		Baseline *Baseline             `json:"baseline,omitempty"`
		Message  string                `json:"message,omitempty"`
		Diff     *CompareSourcesResult `json:"diff,omitempty"`
	}
	ClassPartTarget struct{ ClassName, Part string }
)

func normalizeCRLF(s string) string  { return strings.ReplaceAll(s, "\r\n", "\n") }
func decodeAbapName(v string) string { return strings.ToUpper(strings.ReplaceAll(v, "#", "/")) }
func headAt(ctx context.Context, root string) (string, error) {
	res, err := RunGit(ctx, []string{"rev-parse", "--verify", "HEAD"}, GitRunOptions{Dir: root, MaxBuffer: maxGitBuffer})
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(res.Stdout)), nil
}

func UncommittedChanges(ctx context.Context, workspacePath string, baselines map[string]Baseline) ([]string, error) {
	return runChecked(func() ([]string, error) {
		links := BaselinesByPath(baselines)
		if len(links) == 0 {
			return []string{}, nil
		}
		seen, out := map[string]bool{}, []string(nil)
		for p := range must(WorktreeStatus(ctx, must(OpenLocalGit(ctx, workspacePath)))) {
			if link := links[p]; link != nil && !seen[link.Key] {
				seen[link.Key], out = true, append(out, link.Key)
			}
		}
		sort.Strings(out)
		return out, nil
	})
}

func ParseClassPartPath(relPath string) (*ClassPartTarget, bool) {
	if !ValidPath(relPath) || IsInternalSapAdePath(relPath) {
		return nil, false
	}
	if m := abapClassPartRe.FindStringSubmatch(strings.ToLower(filepath.Base(filepath.FromSlash(relPath)))); m != nil {
		if cls := decodeAbapName(m[1]); abap.ReadableSourceObject.MatchString("CLASS:"+cls) && abap.AbapFileName(cls) == m[1] {
			return &ClassPartTarget{cls, m[2]}, true
		}
	}
	return nil, false
}

func buildSourceFiles(prefix string, target Target, source *SapSourcePayload) ([][2]string, error) {
	if source == nil || source.Type != target.Type || source.Name != target.Name || source.Etag == "" || !abap.LineArray(source.Lines) || len(source.Lines) == 0 {
		return nil, errors.New("Для выгрузки SAP должен вернуть исходник и ETag выбранного объекта.")
	}
	if target.Type == "FUNCTION" {
		if source.Group == "" || !functionGroupRe.MatchString(source.Group) || (source.Function != nil && source.Function.State != "" && source.Function.State != "ACTIVE") {
			return nil, errors.New("SAP должен вернуть активный исходник и группу функционального модуля.")
		}
		return [][2]string{{fmt.Sprintf("%s.fugr.%s.abap", abap.AbapFileName(source.Group), abap.AbapFileName(target.Name)), abap.SourceText(source.Lines)}}, nil
	}
	files := [][2]string{{prefix + ".abap", abap.SourceText(source.Lines)}}
	for _, e := range abap.PartNames {
		if target.Type == "CLASS" && source.Locals != nil && source.Locals[e.Property] != nil {
			lines := source.Locals[e.Property]
			if !abap.LineArray(lines) {
				return nil, errors.New("SAP вернул некорректную локальную секцию класса.")
			}
			if len(lines) > 0 {
				files = append(files, [2]string{fmt.Sprintf("%s.%s.abap", prefix, e.Suffix), abap.SourceText(lines)})
			}
		}
	}
	return files, nil
}

func commitSources(ctx context.Context, root string, segments []string, files [][2]string, originalHead, name string) (string, []string, error) {
	paths, litArgs := make([]string, len(files)), make([]string, len(files))
	for i, f := range files {
		p := strings.Join(append(slices.Clone(segments), f[0]), "/")
		paths[i], litArgs[i] = p, Literal(p)
		first, _, _ := strings.Cut(strings.ToLower(p), "/")
		if !ValidRelativePath(p) {
			return "", nil, fmt.Errorf("Некорректный путь выгрузки: %s.", p)
		}
		if first == ".git" || IsInternalSapAdePath(p) || slices.ContainsFunc(abap.DefaultHiddenWorktreePrefixes, func(pre string) bool { return strings.HasPrefix(first, pre) }) {
			return "", nil, fmt.Errorf("Нельзя выгружать исходники в служебный каталог: %s.", p)
		}
	}
	_, ignErr := RunGit(ctx, append([]string{"check-ignore", "--"}, paths...), GitRunOptions{Dir: root})
	if ignErr != nil && !isGitExit(ignErr, 1) {
		return "", nil, ignErr
	}
	for _, id := range []string{"GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"} {
		if _, err := RunGit(ctx, []string{"var", id}, GitRunOptions{Dir: root}); err != nil {
			return "", nil, err
		}
	}
	if _, err := ensureSafeDir(root, segments); err != nil || ctx.Err() != nil {
		return "", nil, cmp.Or(ctx.Err(), err)
	}
	var created []string
	var sha string
	rb := func(err error) (string, []string, error) {
		if sha == "" {
			if h, herr := headAt(context.Background(), root); herr == nil && h == originalHead {
				if len(created) > 0 {
					_, _ = RunGit(context.Background(), append([]string{"restore", "--staged", "--"}, mapSlice(created, Literal)...), GitRunOptions{Dir: root})
					for _, p := range created {
						_ = os.Remove(filepath.Join(root, filepath.FromSlash(p)))
					}
				}
				return "", nil, err
			}
		}
		return "", nil, fmt.Errorf("Выгрузка остановлена. Проверьте Git и файлы объекта перед повтором%s. %v", map[bool]string{true: " (коммит " + sha + ")"}[sha != ""], err)
	}
	for i, f := range files {
		h, err := os.OpenFile(filepath.Join(root, filepath.FromSlash(paths[i])), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if ctx.Err() != nil || err != nil {
			return rb(cmp.Or(ctx.Err(), err))
		}
		created = append(created, paths[i])
		_, werr := h.WriteString(f[1])
		if err := cmp.Or(werr, h.Close()); err != nil {
			return rb(err)
		}
	}
	addArgs := map[bool][]string{true: {"add", "--force", "--intent-to-add", "--"}, false: {"add", "--intent-to-add", "--"}}[ignErr == nil]
	if _, err := RunGit(ctx, append(addArgs, litArgs...), GitRunOptions{Dir: root}); err != nil {
		return rb(err)
	}
	if curHead, err := headAt(ctx, root); err != nil || curHead != originalHead {
		return rb(cmp.Or(err, errors.New("HEAD изменился во время выгрузки.")))
	}
	if _, err := RunGit(ctx, append([]string{"commit", "--only", "-m", "Выгружено из SAP: " + name, "--"}, litArgs...), GitRunOptions{Dir: root, Write: true}); err != nil {
		return rb(err)
	}
	var err error
	if sha, err = headAt(context.Background(), root); err != nil {
		sha = "HEAD"
		return rb(err)
	}
	changed, err := RunGit(context.Background(), []string{"diff-tree", "--no-commit-id", "--name-only", "-r", "-z", sha}, GitRunOptions{Dir: root})
	if err != nil {
		return rb(err)
	}
	got, want := splitNull(changed.Stdout), slices.Clone(paths)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		return rb(errors.New("Состав базового коммита изменился."))
	}
	return sha, paths, nil
}

func CheckoutSources(ctx context.Context, root string, target Target, source *SapSourcePayload, baseline *Baseline, opts ...CheckoutOptions) (*CheckoutResult, error) {
	return runChecked(func() (*CheckoutResult, error) {
		var o CheckoutOptions
		if len(opts) > 0 {
			o = opts[0]
		}
		realRoot := must(canonicalRealPath(root))
		head, local := must(headAt(ctx, realRoot)), must(LocalSources(ctx, realRoot, target))
		files := must(buildSourceFiles(local.Prefix, target, source))
		hash := must(Digest(files))
		hasDirty := len(must(RunGit(ctx, append([]string{"status", "--porcelain=v1", "-z", "--untracked-files=all", "--"}, local.Pathspecs...), GitRunOptions{Dir: realRoot})).Stdout) > 0
		blocked := func(msg string) (*CheckoutResult, error) {
			res := &CheckoutResult{Status: "blocked", Message: msg}
			if o.IncludeDiff == nil || *o.IncludeDiff {
				res.Diff = must(CompareSources(ctx, local, target, source, o.DiffOptions, o.Config))
			}
			return res, nil
		}
		if len(local.Files) > 0 && len(local.MissingFromCheckout) == 0 {
			diskOK, headOK, paths := len(local.Files) == len(files), len(local.Files) == len(files), make([]string, 0, len(files))
			if diskOK {
				for _, f := range files {
					lf, ok := local.Files[f[0]]
					if !ok || lf.Actual == "" {
						diskOK, headOK = false, false
						break
					}
					if normalizeCRLF(string(must(os.ReadFile(lf.Actual)))) != f[1] {
						diskOK = false
					}
					if blobRes, err := RunGit(ctx, []string{"show", head + ":" + lf.Path}, GitRunOptions{Dir: realRoot}); err != nil || normalizeCRLF(string(blobRes.Stdout)) != f[1] {
						headOK = false
					}
					paths = append(paths, lf.Path)
				}
			} else {
				for _, lf := range local.Files {
					if lf.Path != "" {
						paths = append(paths, lf.Path)
					}
				}
				sort.Strings(paths)
			}
			if (diskOK && len(paths) == len(files)) || o.Force || (o.RefreshBaseline && !hasDirty) {
				failIf(must(headAt(ctx, realRoot)) != head, "HEAD изменился во время проверки. Повторите выгрузку.")
				if diskOK && len(paths) == len(files) && baseline != nil && baseline.Hash == hash && slices.Equal(baseline.Paths, paths) && headOK && !hasDirty && !o.RefreshBaseline && !o.Force {
					if _, err := RunGit(ctx, []string{"merge-base", "--is-ancestor", baseline.SHA, head}, GitRunOptions{Dir: realRoot}); err != nil {
						failIf(isGitExit(err, 1, 128), "Сохранённый базовый коммит объекта отсутствует в текущей истории Git.")
						abortIf(err)
					}
					u := *baseline
					u.Etag = source.Etag
					u.PartEtags = maps.Clone(source.PartEtags)
					return &CheckoutResult{Status: "ready", Baseline: &u}, nil
				}
				return &CheckoutResult{Status: "ready", Message: map[bool]string{true: "Baseline .sap-ade обновлён до актуального состояния SAP."}[!(diskOK && len(paths) == len(files))], Baseline: &Baseline{SHA: head, Paths: paths, Etag: source.Etag, PartEtags: maps.Clone(source.PartEtags), Hash: hash}}, nil
			}
		}
		switch {
		case hasDirty:
			return blocked("У файлов объекта есть локальные изменения.")
		case len(local.MissingFromCheckout) > 0:
			return blocked("Часть отслеживаемых файлов отсутствует в рабочем дереве.")
		case len(local.Files) > 0:
			if len(local.Files) != len(files) {
				return blocked("Набор файлов объекта отличается от SAP.")
			}
			if slices.ContainsFunc(files, func(f [2]string) bool { lf, ok := local.Files[f[0]]; return !ok || lf.Actual == "" }) {
				return blocked("Локальный комплект исходников отличается от SAP.")
			}
			return blocked("Версия объекта в worktree или в HEAD отличается от SAP.")
		case baseline != nil && !o.RefreshBaseline && !o.Force:
			return blocked("Файлы сохранённой базы отсутствуют в worktree. Восстановите их из Git перед выгрузкой.")
		}
		sha, paths, err := commitSources(ctx, realRoot, must(readStartingFolder(realRoot)), files, head, target.Name)
		abortIf(err)
		return &CheckoutResult{Status: "ready", Created: true, Baseline: &Baseline{SHA: sha, Paths: paths, Etag: source.Etag, PartEtags: maps.Clone(source.PartEtags), Hash: hash}}, nil
	})
}
