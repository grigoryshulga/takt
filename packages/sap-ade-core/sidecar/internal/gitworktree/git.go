package gitworktree

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"sap-ade-sidecar/internal/canonical"
)

const (
	maxGitFileSize              = 1_000_000
	maxGitBuffer                = 8 * 1024 * 1024
	DefaultMaxFileBytes         = 1024 * 1024
	DefaultMaxPathLength        = 1024
	maxPublicationSnapshotBytes = 12 * 1024 * 1024
)

var (
	Sha                 = regexp.MustCompile(`^[a-f0-9]{40}(?:[a-f0-9]{24})?$`)
	ErrBinaryFile       = errors.New("Двоичный файл.")
	ErrInvalidUTF8      = errors.New("Файл не является текстом UTF-8.")
	windowsDeviceNameRe = regexp.MustCompile(`(?i)^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)`)
	gitDirLineRe        = regexp.MustCompile(`(?m)^gitdir:\s*(.+)$`)
	headRefRe           = regexp.MustCompile(`(?m)^ref:\s*(.+)$`)
	startingFolderRe    = regexp.MustCompile(`(?i)<STARTING_FOLDER>\s*([^<]*?)\s*</STARTING_FOLDER>`)
	safeFolderSegRe     = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
)

type gwAbort struct{ err error }

func runChecked[T any](fn func() (T, error)) (res T, err error) {
	defer func() {
		if r := recover(); r != nil {
			if a, ok := r.(gwAbort); ok {
				err = a.err
				return
			}
			panic(r)
		}
	}()
	return fn()
}
func abortIf(err error) {
	if err != nil {
		panic(gwAbort{err})
	}
}
func must[T any](v T, err error) T { abortIf(err); return v }
func failIf(cond bool, msg string) {
	if cond {
		panic(gwAbort{errors.New(msg)})
	}
}

type (
	GitExecError struct {
		Args           []string
		ExitCode       int
		Stdout, Stderr []byte
		Err            error
	}
	GitRunOptions struct {
		Dir       string
		Env       []string
		Input     []byte
		Write     bool
		MaxBuffer int
	}
	GitResult struct{ Stdout, Stderr []byte }
	Baseline  struct {
		SHA         string            `json:"sha"`
		Paths       []string          `json:"paths"`
		Etag        string            `json:"etag,omitempty"`
		PartEtags   map[string]string `json:"partEtags,omitempty"`
		Hash        string            `json:"hash,omitempty"`
		Transport   string            `json:"transport,omitempty"`
		PackageName string            `json:"packageName,omitempty"`
		System      string            `json:"system,omitempty"`
		Client      string            `json:"client,omitempty"`
	}
	PathBaseline   struct{ Key, SHA, Transport, PackageName string }
	OpenGitOptions struct{ Isolated, NoLazyFetch bool }
	LocalGit       struct {
		Root, Head string
		isolated   bool
		env        []string
	}
	CommittedChangesMap struct {
		Files           map[string]string
		CompleteForAbap bool
	}
	ByteCompareResult struct {
		Status         string
		Added, Deleted *int
		Patch          string
	}
	SafeFileRead struct {
		Path, Digest string
		Bytes        []byte
	}
	ReadFileOptions struct{ MaxBytes int }
	Config          struct {
		DiffDirectory, HistoryDirectory, ViewDirectory, PublicationGitSubdir, DiffTempPrefix string
		LegacyPublicationGitSubdirs                                                          []string
	}
	LocalCacheOptions struct {
		WorktreeTTL, CollisionTTL time.Duration
		MaxEntries                int
		Now                       func() time.Time
	}
	CacheLoadOptions struct {
		TTL   time.Duration
		Stamp string
		Force bool
	}
	cacheEntry struct {
		ns, wsID, stamp string
		value           any
		expiresAt       time.Time
	}
	inFlightTask struct {
		done        chan struct{}
		invalidated bool
		ns, wsID    string
		value       any
		err         error
	}
	LocalCache struct {
		worktreeTTL, collisionTTL time.Duration
		maxEntries                int
		now                       func() time.Time
		mu                        sync.Mutex
		entries                   map[string]*cacheEntry
		inFlight                  map[string]*inFlightTask
		rev, forceSeq             uint64
	}
	PublicationSnapshotStore struct {
		repo   *LocalGit
		config *Config
	}
)

func (e *GitExecError) Error() string {
	return fmt.Sprintf("git %s (exit %d): %s", strings.Join(e.Args, " "), e.ExitCode, cmp.Or(strings.TrimSpace(string(e.Stderr)), fmt.Sprint(e.Err)))
}
func (e *GitExecError) Unwrap() error { return e.Err }
func asGitExecError(err error) (*GitExecError, bool) {
	var ge *GitExecError
	return ge, errors.As(err, &ge)
}
func isGitExit(err error, codes ...int) bool {
	ge, ok := asGitExecError(err)
	return ok && slices.Contains(codes, ge.ExitCode)
}
func Literal(p string) string      { return ":(literal)" + p }
func IsConflict(f string) bool     { return strings.Contains(f, "U") || f == "AA" || f == "DD" }
func HasStaged(f string) bool      { return len(f) >= 1 && f[0] != ' ' && f[0] != '?' }
func HasUnstaged(f string) bool    { return len(f) >= 2 && f[1] != ' ' }
func ValidPath(p string) bool      { return ValidRelativePath(p) }
func isRealDir(i os.FileInfo) bool { return i != nil && i.Mode()&os.ModeSymlink == 0 && i.IsDir() }
func isRealFile(i os.FileInfo) bool {
	return i != nil && i.Mode()&os.ModeSymlink == 0 && i.Mode().IsRegular()
}
func IsInternalSapAdePath(p string) bool {
	l := strings.ToLower(normalizeSlashPath(p))
	return l == ".sap-ade" || strings.HasPrefix(l, ".sap-ade/")
}
func Text(data []byte) (string, error) {
	if !utf8.Valid(data) {
		return "", ErrInvalidUTF8
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return "", ErrBinaryFile
	}
	return string(data), nil
}
func splitNull(b []byte) (out []string) {
	for s := range strings.SplitSeq(string(b), "\x00") {
		if s != "" {
			out = append(out, s)
		}
	}
	return
}
func runParallel(fns ...func() error) error {
	errs, wg := make([]error, len(fns)), sync.WaitGroup{}
	wg.Add(len(fns))
	for i, fn := range fns {
		go func(i int, f func() error) { defer wg.Done(); errs[i] = f() }(i, fn)
	}
	wg.Wait()
	return cmp.Or(errs...)
}
func lstatOrNil(p string) (os.FileInfo, error) {
	info, err := os.Lstat(p)
	return info, map[bool]error{false: err}[os.IsNotExist(err)]
}

func RunGit(ctx context.Context, args []string, opts GitRunOptions) (*GitResult, error) {
	if opts.Write {
		ctx = context.Background()
	} else if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	cmd, baseEnv := exec.CommandContext(ctx, "git", args...), opts.Env
	cmd.Dir = opts.Dir
	if baseEnv == nil {
		baseEnv = os.Environ()
	}
	cmd.Env = append(slices.DeleteFunc(slices.Clone(baseEnv), func(kv string) bool { return strings.HasPrefix(kv, "GIT_OPTIONAL_LOCKS=") }), "GIT_OPTIONAL_LOCKS=0")
	if opts.Input != nil {
		cmd.Stdin = bytes.NewReader(opts.Input)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		code := -1
		if exitErr, ok := err.(*exec.ExitError); ok {
			code = exitErr.ExitCode()
		}
		return nil, &GitExecError{args, code, stdout.Bytes(), stderr.Bytes(), err}
	}
	return &GitResult{stdout.Bytes(), stderr.Bytes()}, nil
}

func OpenLocalGit(ctx context.Context, dir string, opts ...OpenGitOptions) (*LocalGit, error) {
	return runChecked(func() (*LocalGit, error) {
		var opt OpenGitOptions
		if len(opts) > 0 {
			opt = opts[0]
		}
		env := slices.DeleteFunc(os.Environ(), func(kv string) bool {
			return opt.Isolated && strings.IndexByte(kv, '=') >= 4 && strings.EqualFold(kv[:4], "GIT_")
		})
		if opt.NoLazyFetch {
			env = append(env, "GIT_NO_LAZY_FETCH=1")
		}
		repo := &LocalGit{Root: must(canonicalRealPath(dir)), isolated: opt.Isolated, env: env}
		if res, err := repo.Git(ctx, []string{"rev-parse", "--show-prefix", "--verify", "HEAD"}); err == nil {
			p, h, _ := strings.Cut(normalizeCRLF(string(res.Stdout)), "\n")
			failIf(strings.TrimSpace(p) != "", "Откройте корень локального Git-worktree.")
			repo.Head = strings.TrimSpace(h)
		} else {
			failIf(!isGitExit(err, 128), err.Error())
			failIf(must(repo.gitOut(ctx, "rev-parse", "--show-prefix")) != "", "Откройте корень локального Git-worktree.")
		}
		return repo, nil
	})
}

func (r *LocalGit) Git(ctx context.Context, args []string, opts ...GitRunOptions) (*GitResult, error) {
	var opt GitRunOptions
	if len(opts) > 0 {
		opt = opts[0]
	}
	opt.Dir, opt.Env, opt.MaxBuffer = r.Root, r.env, cmp.Or(opt.MaxBuffer, maxGitBuffer)
	if r.isolated {
		args = append([]string{"-c", "core.fsmonitor=false"}, args...)
	}
	return RunGit(ctx, args, opt)
}
func (r *LocalGit) gitOut(ctx context.Context, args ...string) (string, error) {
	res, err := r.Git(ctx, args)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(res.Stdout)), nil
}
func (r *LocalGit) gitOpt(ctx context.Context, args ...string) (string, error) {
	s, err := r.gitOut(ctx, args...)
	return s, map[bool]error{false: err}[isGitExit(err, 1, 128)]
}
func (r *LocalGit) GitDir(ctx context.Context) (string, error) {
	gd, err := r.gitOut(ctx, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return "", err
	}
	return canonicalRealPath(gd)
}
func (r *LocalGit) Blob(ctx context.Context, rev, relPath string) ([]byte, error) {
	if !ValidPath(relPath) || (rev != "" && !Sha.MatchString(rev)) {
		return nil, errors.New("Некорректный путь или Git-база.")
	}
	res, err := r.Git(ctx, []string{"cat-file", "blob", rev + ":" + relPath})
	if isGitExit(err, 128) {
		return nil, nil
	}
	if err != nil || len(res.Stdout) > maxGitFileSize {
		return nil, cmp.Or(err, errors.New("Файл слишком велик для сравнения."))
	}
	return res.Stdout, nil
}
func (r *LocalGit) Disk(ctx context.Context, relPath string) ([]byte, error) {
	if !ValidPath(relPath) {
		return nil, errors.New("Некорректный путь файла.")
	}
	res, err := ReadRelativeFile(ctx, r.Root, relPath, ReadFileOptions{MaxBytes: maxGitFileSize})
	if err != nil {
		return nil, map[bool]error{false: err}[os.IsNotExist(err)]
	}
	return res.Bytes, nil
}

func BaselinesByPath(baselines map[string]Baseline) map[string]*PathBaseline {
	mapped := map[string]*PathBaseline{}
	for key, bl := range baselines {
		if !Sha.MatchString(bl.SHA) {
			continue
		}
		for _, p := range bl.Paths {
			if ValidPath(p) {
				if _, dup := mapped[p]; dup {
					mapped[p] = nil
				} else {
					mapped[p] = &PathBaseline{key, bl.SHA, bl.Transport, bl.PackageName}
				}
			}
		}
	}
	return mapped
}

func WorktreeStatus(ctx context.Context, repo *LocalGit, extraArgs ...string) (map[string]string, error) {
	res, err := repo.Git(ctx, append([]string{"status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"}, extraArgs...))
	if err != nil {
		return nil, err
	}
	paths := map[string]string{}
	for _, row := range bytes.Split(res.Stdout, []byte{0}) {
		if len(row) >= 4 && !IsInternalSapAdePath(string(row[3:])) {
			flags, p := string(row[:2]), string(row[3:])
			paths[p] = map[bool]string{true: "D?", false: flags}[paths[p] == "??" || (paths[p] != "" && flags == "??")]
		}
	}
	return paths, nil
}

func BranchCreation(ctx context.Context, repo *LocalGit, savedFork string) (string, error) {
	return runChecked(func() (string, error) {
		if repo.Head == "" {
			return "", nil
		}
		fork := savedFork
		if fork == "" {
			if ref := must(repo.gitOpt(ctx, "symbolic-ref", "--quiet", "HEAD")); ref != "" {
				fork = must(repo.gitOpt(ctx, "reflog", "show", "--format=%H", "--grep-reflog=^branch: Created from ", "-1", ref))
			}
		}
		if !Sha.MatchString(fork) {
			return "", nil
		}
		if _, err := repo.Git(ctx, []string{"merge-base", "--is-ancestor", fork, repo.Head}); err != nil {
			return "", map[bool]error{false: err}[isGitExit(err, 1, 128)]
		}
		return fork, nil
	})
}

func committedChanges(ctx context.Context, repo *LocalGit, base string, paths []string) (*CommittedChangesMap, error) {
	out := &CommittedChangesMap{Files: map[string]string{}}
	if repo.Head == "" || base == "" || base == repo.Head || len(paths) == 0 {
		return out, nil
	}
	res, err := repo.Git(ctx, append([]string{"diff", "--name-status", "--no-renames", "-z", base, repo.Head, "--"}, paths...))
	if isGitExit(err, 128) || err != nil {
		return out, map[bool]error{false: err}[isGitExit(err, 128)]
	}
	fields := strings.Split(string(res.Stdout), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if (fields[i] != "" || fields[i+1] != "") && !IsInternalSapAdePath(fields[i+1]) {
			out.Files[fields[i+1]] = fields[i]
		}
	}
	return out, nil
}

func changedPaths(ctx context.Context, repo *LocalGit, byPath map[string]*PathBaseline, flagsByPath map[string]string, committedByBase map[string]*CommittedChangesMap) (map[string]string, error) {
	return runChecked(func() (map[string]string, error) {
		paths := maps.Clone(flagsByPath)
		if paths == nil {
			paths = must(WorktreeStatus(ctx, repo))
		}
		maps.DeleteFunc(paths, func(k, _ string) bool { return IsInternalSapAdePath(k) })
		groups := map[string][]string{}
		for p, bl := range byPath {
			if _, ok := paths[p]; bl == nil || ok {
				continue
			}
			if pre := committedByBase[bl.SHA]; pre != nil {
				if st, has := pre.Files[p]; has || (pre.CompleteForAbap && strings.HasSuffix(strings.ToLower(p), ".abap")) {
					if st != "" {
						paths[p] = "  "
					}
					continue
				}
			}
			groups[bl.SHA] = append(groups[bl.SHA], Literal(p))
		}
		if repo.Head == "" || len(groups) == 0 {
			return paths, nil
		}
		fork, _ := BranchCreation(ctx, repo, "")
		for rev, cands := range groups {
			eff := strings.TrimSpace(rev)
			if Sha.MatchString(fork) && eff != "" && fork != eff {
				if _, err := repo.Git(ctx, []string{"merge-base", "--is-ancestor", eff, fork}); err == nil {
					eff = fork
				}
			}
			if eff != "" && eff != repo.Head {
				if res, err := repo.Git(ctx, append([]string{"diff", "--name-only", "--no-renames", "-z", eff, repo.Head, "--"}, cands...)); !isGitExit(err, 128) {
					abortIf(err)
					for _, p := range splitNull(res.Stdout) {
						paths[p] = "  "
					}
				}
			}
		}
		return paths, nil
	})
}

func FilePair(ctx context.Context, repo *LocalGit, relPath, side string, bl *PathBaseline) (from, to []byte, err error) {
	return from, to, runParallel(
		func() (e error) {
			if side == "base" {
				if bl == nil {
					return errors.New("У файла нет Git-базы SAP.")
				}
				from, e = repo.Blob(ctx, bl.SHA, relPath)
			} else if side == "unstaged" {
				from, e = repo.Blob(ctx, "", relPath)
			} else if repo.Head != "" {
				from, e = repo.Blob(ctx, repo.Head, relPath)
			}
			return
		},
		func() (e error) {
			if side == "staged" {
				to, e = repo.Blob(ctx, "", relPath)
			} else {
				to, e = repo.Disk(ctx, relPath)
			}
			return
		},
	)
}

func DefaultConfig() *Config {
	return &Config{DiffDirectory: ".sap-ade-diffs", HistoryDirectory: ".sap-ade-history", ViewDirectory: ".sap-ade-views", PublicationGitSubdir: "sap-ade-publications", DiffTempPrefix: "sap-ade-diff-"}
}
func effectiveConfig(cfg *Config) *Config {
	out := *DefaultConfig()
	if cfg != nil {
		out.DiffDirectory, out.HistoryDirectory, out.ViewDirectory = cmp.Or(cfg.DiffDirectory, out.DiffDirectory), cmp.Or(cfg.HistoryDirectory, out.HistoryDirectory), cmp.Or(cfg.ViewDirectory, out.ViewDirectory)
		out.PublicationGitSubdir, out.DiffTempPrefix = cmp.Or(cfg.PublicationGitSubdir, out.PublicationGitSubdir), cmp.Or(cfg.DiffTempPrefix, out.DiffTempPrefix)
	}
	return &out
}
func normalizeSlashPath(p string) string {
	if c := strings.TrimPrefix(strings.TrimPrefix(strings.ReplaceAll(strings.TrimSpace(p), "\\", "/"), "./"), "/"); c != "." {
		return c
	}
	return ""
}
func readStartingFolder(root string) ([]string, error) {
	return runChecked(func() ([]string, error) {
		p := filepath.Join(root, ".abapgit.xml")
		info := must(lstatOrNil(p))
		if info == nil {
			return []string{"src"}, nil
		}
		failIf(!isRealFile(info), ".abapgit.xml должен быть обычным локальным файлом.")
		m := startingFolderRe.FindSubmatch(must(os.ReadFile(p)))
		if m == nil {
			return []string{"src"}, nil
		}
		var segs []string
		for part := range strings.SplitSeq(strings.Trim(string(m[1]), "/"), "/") {
			if part != "" {
				l := strings.ToLower(part)
				failIf(!safeFolderSegRe.MatchString(part) || l == "." || l == ".." || l == ".git", "Укажите безопасный STARTING_FOLDER в .abapgit.xml.")
				segs = append(segs, part)
			}
		}
		return segs, nil
	})
}
func ValidRelativePath(p string, maxLength ...int) bool {
	limit := DefaultMaxPathLength
	if len(maxLength) > 0 && maxLength[0] > 0 {
		limit = maxLength[0]
	}
	if p == "" || len(p) > limit || strings.ContainsAny(p, `\:`) || strings.IndexFunc(p, func(r rune) bool { return r <= 0x1f }) >= 0 {
		return false
	}
	for part := range strings.SplitSeq(p, "/") {
		if part == "" || part == "." || part == ".." || part[len(part)-1] == '.' || part[len(part)-1] == ' ' || windowsDeviceNameRe.MatchString(part) {
			return false
		}
	}
	return true
}
func canonicalRealPath(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(abs)
}
func ReadRelativeFile(ctx context.Context, root, relative string, opts ...ReadFileOptions) (*SafeFileRead, error) {
	return runChecked(func() (*SafeFileRead, error) {
		abortIf(ctx.Err())
		failIf(!ValidRelativePath(relative), "Укажите относительный путь файла внутри worktree.")
		maxBytes := DefaultMaxFileBytes
		if len(opts) > 0 && opts[0].MaxBytes > 0 {
			maxBytes = opts[0].MaxBytes
		}
		canonicalRoot := must(canonicalRealPath(root))
		rootFS := must(os.OpenRoot(canonicalRoot))
		defer rootFS.Close()
		f := must(rootFS.Open(relative))
		defer f.Close()
		info := must(f.Stat())
		failIf(!info.Mode().IsRegular() || info.Size() > int64(maxBytes), "Файл слишком велик или его идентичность не подтверждена.")
		buf := must(io.ReadAll(io.LimitReader(f, info.Size()+1)))
		abortIf(ctx.Err())
		after := must(f.Stat())
		failIf(int64(len(buf)) != info.Size() || info.ModTime() != after.ModTime(), "Файл изменился во время чтения. Повторите действие.")
		sum := sha256.Sum256(buf)
		return &SafeFileRead{filepath.Join(canonicalRoot, filepath.FromSlash(relative)), hex.EncodeToString(sum[:]), buf}, nil
	})
}
func ensureSafeDir(root string, segments []string) (string, error) {
	return runChecked(func() (string, error) {
		cur := must(canonicalRealPath(root))
		for _, seg := range segments {
			failIf(seg == "" || seg == "." || seg == ".." || strings.ContainsAny(seg, `/\`), fmt.Sprintf("некорректный сегмент каталога: %q", seg))
			cur = filepath.Join(cur, seg)
			if err := os.Mkdir(cur, 0o755); err != nil && !os.IsExist(err) {
				abortIf(err)
			}
			failIf(!isRealDir(must(os.Lstat(cur))), "Каталог выгрузки должен находиться внутри worktree без символьных ссылок.")
		}
		return cur, nil
	})
}
func marshalJSONCompact(v any) ([]byte, error) {
	var buf bytes.Buffer
	if raw, ok := v.(json.RawMessage); ok {
		return buf.Bytes(), json.Compact(&buf, raw)
	}
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'}), err
}
func Digest(v any) (string, error) {
	b, err := marshalJSONCompact(v)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}
func writeAtomicFile(ctx context.Context, directory, filename, text string) error {
	_, err := runChecked(func() (struct{}, error) {
		abortIf(ctx.Err())
		var rnd [16]byte
		_, _ = rand.Read(rnd[:])
		root := must(canonicalRealPath(directory))
		tmp := filepath.Join(root, "."+hex.EncodeToString(rnd[:])+".tmp")
		h := must(os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600))
		_, werr := h.WriteString(text)
		if err := cmp.Or(werr, h.Sync(), h.Close(), ctx.Err()); err != nil {
			_ = os.Remove(tmp)
			return struct{}{}, err
		}
		if err := os.Rename(tmp, filepath.Join(root, filename)); err != nil {
			_ = os.Remove(tmp)
			return struct{}{}, err
		}
		return struct{}{}, nil
	})
	return err
}
func SaveSnapshot(ctx context.Context, root, dirName, markerText, filename, contents string) (string, error) {
	return runChecked(func() (string, error) {
		realRoot := must(canonicalRealPath(root))
		failIf(len(must(RunGit(ctx, []string{"ls-files", "--", dirName}, GitRunOptions{Dir: realRoot})).Stdout) > 0, "Git уже отслеживает служебный каталог снимков SAP.")
		dir, ignorePath := filepath.Join(realRoot, dirName), filepath.Join(realRoot, dirName, ".gitignore")
		if os.Mkdir(dir, 0o700) == nil {
			abortIf(os.WriteFile(ignorePath, []byte(markerText), 0o600))
		}
		failIf(!isRealDir(must(os.Lstat(dir))), "Каталог снимков SAP должен быть локальным и без символьных ссылок.")
		failIf(!isRealFile(must(lstatOrNil(ignorePath))) || string(must(os.ReadFile(ignorePath))) != markerText, "Служебный каталог снимков SAP занят другими файлами.")
		rel := dirName + "/" + filename
		if _, err := RunGit(ctx, []string{"check-ignore", "-q", "--", rel}, GitRunOptions{Dir: realRoot}); err != nil {
			failIf(isGitExit(err, 1), "Git не игнорирует снимок SAP.")
			abortIf(err)
		}
		return rel, writeAtomicFile(ctx, dir, filename, contents)
	})
}
func PublicationSnapshots(repo *LocalGit, cfg *Config) *PublicationSnapshotStore {
	return &PublicationSnapshotStore{repo, effectiveConfig(cfg)}
}
func (s *PublicationSnapshotStore) Read(ctx context.Context, hash string) (json.RawMessage, error) {
	if !canonical.IsValidHex64(hash) {
		return nil, nil
	}
	gd, err := s.repo.GitDir(ctx)
	if err != nil || ctx.Err() != nil {
		return nil, cmp.Or(err, ctx.Err())
	}
	folder, fp := filepath.Join(gd, s.config.PublicationGitSubdir), filepath.Join(gd, s.config.PublicationGitSubdir, hash)
	di, e1 := lstatOrNil(folder)
	fi, e2 := lstatOrNil(fp)
	if e1 != nil || e2 != nil || !isRealDir(di) || !isRealFile(fi) || fi.Size() > maxPublicationSnapshotBytes {
		return nil, cmp.Or(e1, e2)
	}
	data, err := os.ReadFile(fp)
	if err != nil {
		return nil, map[bool]error{false: err}[os.IsNotExist(err)]
	}
	var parsed any
	var compact bytes.Buffer
	if json.Unmarshal(data, &parsed) != nil || json.Compact(&compact, data) != nil {
		return nil, nil
	}
	if sum := sha256.Sum256(compact.Bytes()); hex.EncodeToString(sum[:]) != hash {
		return nil, nil
	}
	return json.RawMessage(compact.Bytes()), nil
}
func (s *PublicationSnapshotStore) Save(ctx context.Context, snapshot any) (string, error) {
	return runChecked(func() (string, error) {
		folder := filepath.Join(must(s.repo.GitDir(ctx)), s.config.PublicationGitSubdir)
		abortIf(os.MkdirAll(folder, 0o700))
		failIf(!isRealDir(must(os.Lstat(folder))), "Каталог версий SAP должен быть обычным каталогом.")
		raw := must(marshalJSONCompact(snapshot))
		sum := sha256.Sum256(raw)
		hash := hex.EncodeToString(sum[:])
		return hash, writeAtomicFile(ctx, folder, hash, string(raw))
	})
}
func NewLocalCache(opts ...LocalCacheOptions) *LocalCache {
	var o LocalCacheOptions
	if len(opts) > 0 {
		o = opts[0]
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	return &LocalCache{worktreeTTL: cmp.Or(o.WorktreeTTL, 2*time.Second), collisionTTL: cmp.Or(o.CollisionTTL, 10*time.Second), maxEntries: cmp.Or(o.MaxEntries, 32), now: o.Now, entries: map[string]*cacheEntry{}, inFlight: map[string]*inFlightTask{}}
}
func statStamp(p string) string {
	if info, err := os.Stat(p); err == nil {
		return fmt.Sprintf("%d:%d", info.ModTime().UnixNano(), info.Size())
	}
	return "missing"
}
func resolveRelativePath(base, raw string) string {
	if p := strings.TrimSpace(raw); filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Clean(filepath.Join(base, strings.TrimSpace(raw)))
}
func (c *LocalCache) WorktreeStamp(wsPath, extraKey string, tracked []string) string {
	dotGit, rootStat, filesStamp := filepath.Join(wsPath, ".git"), statStamp(wsPath), ""
	if n := min(len(tracked), 64); n > 0 {
		filesStamp = "|f=" + strings.Join(mapSlice(tracked[:n], func(t string) string { return statStamp(filepath.Join(wsPath, filepath.FromSlash(t))) }), ",")
	}
	c.mu.Lock()
	gRev := c.rev
	c.mu.Unlock()
	gitDir, commonDir := dotGit, dotGit
	if info, err := os.Stat(dotGit); err != nil {
		return fmt.Sprintf("nogit|%s|g=%d|%s%s", rootStat, gRev, extraKey, filesStamp)
	} else if !info.IsDir() {
		raw, err := os.ReadFile(dotGit)
		m := gitDirLineRe.FindSubmatch(raw)
		if err != nil || m == nil {
			return fmt.Sprintf("nogit|%s|g=%d|%s%s", rootStat, gRev, extraKey, filesStamp)
		}
		gitDir, commonDir = resolveRelativePath(wsPath, string(m[1])), resolveRelativePath(wsPath, string(m[1]))
		if cd, err := os.ReadFile(filepath.Join(gitDir, "commondir")); err == nil && strings.TrimSpace(string(cd)) != "" {
			commonDir = resolveRelativePath(gitDir, string(cd))
		}
	}
	headStat, refStat := statStamp(filepath.Join(gitDir, "HEAD")), "detached"
	if headStat == "missing" {
		refStat = "missing"
	} else if raw, err := os.ReadFile(filepath.Join(gitDir, "HEAD")); err == nil {
		if m := headRefRe.FindSubmatch(raw); m != nil {
			refStat = statStamp(filepath.Join(commonDir, filepath.FromSlash(strings.TrimSpace(string(m[1])))))
		}
	}
	return fmt.Sprintf("%s|%s|%s|%s|%s|g=%d|%s%s", statStamp(filepath.Join(gitDir, "index")), headStat, refStat, statStamp(filepath.Join(commonDir, "packed-refs")), rootStat, gRev, extraKey, filesStamp)
}
func (c *LocalCache) GetOrLoad(ctx context.Context, ns, wsID, key string, opts CacheLoadOptions, loader func(context.Context) (any, error)) (any, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	ttl, ck := cmp.Or(opts.TTL, map[bool]time.Duration{true: c.collisionTTL, false: c.worktreeTTL}[ns == "collisions" || ns == "editedTargets"]), ns+"\x00"+wsID+"\x00"+key
	c.mu.Lock()
	startRev, stamp := c.rev, fmt.Sprintf("%s|r=%d", opts.Stamp, c.rev)
	if !opts.Force {
		if ex, ok := c.entries[ck]; ok && ex.stamp == stamp && c.now().Before(ex.expiresAt) {
			c.mu.Unlock()
			return ex.value, nil
		}
	}
	delete(c.entries, ck)
	fk := ck + "|" + stamp
	if opts.Force {
		c.forceSeq++
		fk = fmt.Sprintf("%s#f#%d", ck, c.forceSeq)
	}
	task := c.inFlight[fk]
	if task == nil {
		task = &inFlightTask{done: make(chan struct{}), ns: ns, wsID: wsID}
		c.inFlight[fk] = task
		go func(t *inFlightTask) {
			defer close(t.done)
			val, err := loader(context.Background())
			c.mu.Lock()
			t.value, t.err = val, err
			if err == nil && !t.invalidated && c.rev == startRev && ttl > 0 {
				if len(c.entries) >= c.maxEntries {
					clear(c.entries)
				}
				c.entries[ck] = &cacheEntry{ns, wsID, stamp, val, c.now().Add(ttl)}
			}
			if c.inFlight[fk] == t {
				delete(c.inFlight, fk)
			}
			c.mu.Unlock()
		}(task)
	}
	c.mu.Unlock()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-task.done:
		return task.value, task.err
	}
}
func (c *LocalCache) Invalidate(wsID, _ string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.rev++
	for k, e := range c.entries {
		if wsID == "" || e.wsID == wsID || e.ns == "collisions" {
			delete(c.entries, k)
		}
	}
	for _, t := range c.inFlight {
		if wsID == "" || t.wsID == wsID || t.ns == "collisions" {
			t.invalidated = true
		}
	}
}
func (c *LocalCache) InvalidateAll() { c.Invalidate("", "") }
