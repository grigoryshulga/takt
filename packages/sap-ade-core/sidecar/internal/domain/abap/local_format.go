package abap

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxLocalFormatFiles = 20
	maxLocalFileBytes   = 1024 * 1024
	maxLocalBatchBytes  = 4 * 1024 * 1024
	maxLocalDiffBytes   = 64 * 1024
	maxLocalLineRanges  = 100
)

var (
	DefaultHiddenWorktreePrefixes = []string{".sap-ade", ".sap-ade-", ".orca-sap-"}
	ErrFileChanged                = errors.New("Файл изменился после проверки. Обновите содержимое и повторите действие.")
	errFileTooLarge               = errors.New("file too large")
	errNotGitWorktree             = errors.New("not a git worktree")
	errGitResolve                 = errors.New("git changed-line resolution failed")
	windowsDeviceNameRe           = regexp.MustCompile(`(?i)^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)`)
	gitHunkHeaderRe               = regexp.MustCompile(`^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@`)
)

type (
	readFileRecord struct {
		bytes  []byte
		digest string
		info   os.FileInfo
	}
	FormatLocalInput struct {
		Paths       []string    `json:"paths"`
		Write       bool        `json:"write"`
		IndentSize  int         `json:"indentSize"`
		KeywordCase string      `json:"keywordCase"`
		IncludeDiff bool        `json:"includeDiff"`
		ChangedOnly bool        `json:"changedOnly,omitempty"`
		LineRanges  []LineRange `json:"lineRanges,omitempty"`
	}
	FormatLocalHooks struct {
		Locale                 string
		HiddenWorktreePrefixes []string
		VerifyScope            func(ctx context.Context) error
		ResolveChangedRanges   func(ctx context.Context, relPath string) ([]LineRange, bool, error)
	}
	FormatLocalFileResult struct {
		Path         string   `json:"path"`
		Changed      bool     `json:"changed"`
		Written      bool     `json:"written"`
		BeforeDigest string   `json:"beforeDigest"`
		AfterDigest  string   `json:"afterDigest"`
		LinesChanged int      `json:"linesChanged"`
		TotalLines   int      `json:"totalLines"`
		Warnings     []string `json:"warnings"`
		Diff         string   `json:"diff,omitempty"`
		Error        string   `json:"error,omitempty"`
	}
	FormatLocalResponse struct {
		Write         bool                    `json:"write"`
		IndentSize    int                     `json:"indentSize"`
		KeywordCase   string                  `json:"keywordCase"`
		ChangedCount  int                     `json:"changedCount"`
		WrittenCount  int                     `json:"writtenCount"`
		Files         []FormatLocalFileResult `json:"files"`
		DiffTruncated bool                    `json:"diffTruncated"`
		Cancelled     bool                    `json:"cancelled,omitempty"`
		Reason        string                  `json:"reason,omitempty"`
	}
)

func IsSapAdeWorkPath(relPath string) bool {
	return ValidRelativePath(relPath, 1024) && strings.HasPrefix(relPath, ".sap-ade/work/")
}
func ValidRelativePath(relPath string, maxLength int) bool {
	if relPath == "" || len(relPath) > cmp.Or(maxLength, 1024) || strings.ContainsFunc(relPath, func(r rune) bool { return r == '\\' || r == ':' || r < 0x20 }) {
		return false
	}
	return !slices.ContainsFunc(strings.Split(relPath, "/"), func(p string) bool {
		return p == "" || p == "." || p == ".." || p[len(p)-1] == '.' || p[len(p)-1] == ' ' || windowsDeviceNameRe.MatchString(p)
	})
}
func sha256Hex(data []byte) string { s := sha256.Sum256(data); return hex.EncodeToString(s[:]) }

func verifyNoSymlinkComponents(root *os.Root, relPath string) (os.FileInfo, error) {
	parts, cur := strings.Split(relPath, "/"), ""
	var last os.FileInfo
	for i, part := range parts {
		cur = strings.TrimPrefix(cur+"/"+part, "/")
		info, err := root.Lstat(cur)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 || (i == len(parts)-1 && !info.Mode().IsRegular()) || (i < len(parts)-1 && !info.IsDir()) {
			return nil, errors.New("Требуется обычный файл внутри worktree.")
		}
		last = info
	}
	return last, nil
}
func readRootFile(ctx context.Context, root *os.Root, relPath string, maxBytes int64) (*readFileRecord, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !ValidRelativePath(relPath, 1024) {
		return nil, errors.New("Укажите относительный путь файла внутри worktree.")
	}
	lBefore, err := verifyNoSymlinkComponents(root, relPath)
	if err != nil || lBefore.Size() > maxBytes {
		return nil, cmp.Or(err, errFileTooLarge)
	}
	f, err := root.Open(relPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	before, err := f.Stat()
	if err != nil || !before.Mode().IsRegular() || !os.SameFile(lBefore, before) {
		return nil, cmp.Or(err, errors.New("Файл слишком велик или его идентичность не подтверждена."))
	}
	if before.Size() > maxBytes {
		return nil, errFileTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err = cmp.Or(err, ctx.Err()); err != nil || int64(len(data)) > maxBytes {
		return nil, cmp.Or(err, errFileTooLarge)
	}
	after, e1 := f.Stat()
	lAfter, e2 := verifyNoSymlinkComponents(root, relPath)
	if err = cmp.Or(e1, e2); err != nil {
		return nil, err
	}
	if int64(len(data)) != before.Size() || !before.ModTime().Equal(after.ModTime()) || !os.SameFile(before, lAfter) || !before.ModTime().Equal(lAfter.ModTime()) {
		return nil, errors.New("Файл изменился во время чтения. Повторите действие.")
	}
	return &readFileRecord{data, sha256Hex(data), before}, nil
}
func replaceRootFile(ctx context.Context, root *os.Root, relPath string, data []byte, expected *readFileRecord) error {
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case !ValidRelativePath(relPath, 1024):
		return errors.New("Укажите относительный путь файла внутри worktree.")
	case len(data) > maxLocalFileBytes:
		return errors.New("Новое содержимое файла должно быть не больше 1 МиБ.")
	case expected == nil || expected.info == nil || expected.digest == "":
		return errors.New("Сначала прочитайте файл перед заменой.")
	}
	checkTarget := func() error {
		cur, err := readRootFile(ctx, root, relPath, maxLocalFileBytes)
		if err != nil || !os.SameFile(cur.info, expected.info) || cur.info.Size() != expected.info.Size() || !cur.info.ModTime().Equal(expected.info.ModTime()) || cur.digest != expected.digest {
			return cmp.Or(ctx.Err(), ErrFileChanged)
		}
		return ctx.Err()
	}
	var rb [16]byte
	if err := checkTarget(); err != nil {
		return err
	}
	if _, err := rand.Read(rb[:]); err != nil {
		return err
	}
	dir := path.Dir(relPath)
	tmpRel := cond(dir == "." || dir == "", "", dir+"/") + ".sap-format-" + hex.EncodeToString(rb[:]) + ".tmp"
	mode, renamed := cmp.Or(expected.info.Mode().Perm(), os.FileMode(0o644)), false
	tmp, err := root.OpenFile(tmpRel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	defer func() {
		if tmp != nil {
			_ = tmp.Close()
		}
		if !renamed {
			_ = root.Remove(tmpRel)
		}
	}()
	if _, err = tmp.Write(data); err != nil || (runtime.GOOS != "windows" && func() error { err = tmp.Chmod(mode); return err }() != nil) {
		return err
	}
	sErr, cErr := tmp.Sync(), tmp.Close()
	tmp = nil
	if err = cmp.Or(sErr, cErr, checkTarget(), root.Rename(tmpRel, relPath)); err != nil {
		return err
	}
	renamed = true
	return nil
}
func runGit(ctx context.Context, rootDir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", rootDir}, args...)...)
	var out bytes.Buffer
	cmd.Stdout = &out
	err := cmd.Run()
	return out.String(), err
}
func ResolveGitLineRanges(ctx context.Context, rootDir, relPath, baseRef string) ([]LineRange, bool, error) {
	if out, err := runGit(ctx, rootDir, "rev-parse", "--is-inside-work-tree"); err != nil || strings.TrimSpace(out) != "true" {
		return nil, false, cmp.Or(ctx.Err(), errNotGitWorktree)
	}
	ref := strings.TrimSpace(baseRef)
	if ref == "" {
		if _, err := runGit(ctx, rootDir, "rev-parse", "--verify", "--quiet", "HEAD"); err != nil {
			return nil, ctx.Err() == nil, ctx.Err()
		}
		ref = "HEAD"
	}
	if _, err := runGit(ctx, rootDir, "cat-file", "-e", ref+":"+relPath); err != nil {
		return nil, ctx.Err() == nil, ctx.Err()
	}
	diff, err := runGit(ctx, rootDir, "diff", "--unified=0", "--no-color", ref, "--", relPath)
	if err != nil {
		return nil, false, cmp.Or(ctx.Err(), errGitResolve)
	}
	var ranges []LineRange
	for _, line := range strings.Split(diff, "\n") {
		if m := gitHunkHeaderRe.FindStringSubmatch(line); m != nil {
			start, e1 := strconv.Atoi(m[1])
			count, e2 := 1, error(nil)
			if m[2] != "" {
				count, e2 = strconv.Atoi(m[2])
			}
			if e1 == nil && e2 == nil && count > 0 {
				ranges = append(ranges, LineRange{start, start + count - 1})
			}
		}
	}
	return ranges, false, nil
}
func FormatLocalAbapFiles(ctx context.Context, rootDir string, input FormatLocalInput, hooks FormatLocalHooks) (*FormatLocalResponse, error) {
	ctx = cmp.Or(ctx, context.Background())
	tr := func(ru, en string) string { return cond(hooks.Locale == "ru", ru, en) }
	errTr := func(ru, en string, args ...any) error { return fmt.Errorf(tr(ru, en), args...) }
	indentSize, keywordCase := cmp.Or(input.IndentSize, 2), cmp.Or(input.KeywordCase, "preserve")
	switch {
	case len(input.Paths) < 1 || len(input.Paths) > maxLocalFormatFiles:
		return nil, errTr("Укажите от 1 до 20 относительных путей .abap внутри worktree.", "Provide 1 to 20 worktree-relative .abap paths.")
	case indentSize < 2 || indentSize > 4:
		return nil, errTr("Размер отступа должен быть 2, 3 или 4 пробела.", "Indent size must be 2, 3 or 4 spaces.")
	case keywordCase != "preserve" && keywordCase != "upper" && keywordCase != "lower":
		return nil, errTr("Регистр ключевых слов: preserve, upper или lower.", "Keyword case must be preserve, upper or lower.")
	case input.ChangedOnly && len(input.LineRanges) > 0:
		return nil, errTr("Нельзя одновременно указать changedOnly и lineRanges.", "changedOnly and lineRanges cannot be combined.")
	case len(input.LineRanges) > maxLocalLineRanges || slices.ContainsFunc(input.LineRanges, func(lr LineRange) bool { return lr.Start < 1 || lr.End < lr.Start }):
		return nil, errTr("Укажите не более 100 корректных диапазонов строк (начало >= 1, начало <= конец).", "Provide at most 100 valid 1-based line ranges (start >= 1 and start <= end).")
	}
	prefixes := hooks.HiddenWorktreePrefixes
	if len(prefixes) == 0 {
		prefixes = DefaultHiddenWorktreePrefixes
	}
	seen, paths := map[string]bool{}, make([]string, 0, len(input.Paths))
	for _, p := range input.Paths {
		if p == "" {
			return nil, errTr("Укажите от 1 до 20 относительных путей .abap внутри worktree.", "Provide 1 to 20 worktree-relative .abap paths.")
		}
		if seen[p] {
			continue
		}
		seen[p] = true
		if !ValidRelativePath(p, 1024) || !strings.HasSuffix(strings.ToLower(p), ".abap") {
			return nil, errTr("Форматировать можно только обычные .abap-файлы внутри worktree: %s", "Format only regular .abap files inside the worktree: %s", p)
		}
		first, _, _ := strings.Cut(p, "/")
		if lf := strings.ToLower(first); lf == ".git" || (!IsSapAdeWorkPath(p) && slices.ContainsFunc(prefixes, func(pfx string) bool { return strings.HasPrefix(lf, strings.ToLower(pfx)) })) {
			return nil, errTr("Нельзя форматировать служебные файлы Git и плагина: %s", "Do not format Git or plugin state files: %s", p)
		}
		paths = append(paths, p)
	}
	if len(input.LineRanges) > 0 && len(paths) != 1 {
		return nil, errTr("Параметр lineRanges применяется ровно к одному пути.", "lineRanges applies to exactly one path.")
	}
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	resolveRanges := hooks.ResolveChangedRanges
	if resolveRanges == nil {
		resolveRanges = func(ctx context.Context, p string) ([]LineRange, bool, error) {
			return ResolveGitLineRanges(ctx, rootDir, p, "")
		}
	}
	type preparedFile struct {
		relPath, source string
		read            *readFileRecord
		res             FormatResult
		fmtBytes        []byte
	}
	prepared, totalBytes, changedCount := make([]preparedFile, 0, len(paths)), int64(0), 0
	for _, relPath := range paths {
		rec, err := readRootFile(ctx, root, relPath, maxLocalFileBytes)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if errors.Is(err, errFileTooLarge) {
				return nil, errTr("Файл %s больше 1 МиБ.", "%s is larger than 1 MiB.", relPath)
			}
			return nil, errTr("Не удалось прочитать %s как исходник ABAP в UTF-8.", "Cannot read %s as UTF-8 ABAP source.", relPath)
		}
		if totalBytes += int64(len(rec.bytes)); totalBytes > maxLocalBatchBytes {
			return nil, errTr("Выбранные файлы превышают лимит форматирования 4 МиБ.", "The selected files exceed the 4 MiB formatting budget.")
		}
		if !utf8.Valid(rec.bytes) {
			return nil, errTr("Не удалось прочитать %s как исходник ABAP в UTF-8.", "Cannot read %s as UTF-8 ABAP source.", relPath)
		}
		if bytes.IndexByte(rec.bytes, 0) >= 0 {
			return nil, errTr("Файл %s содержит байты NUL.", "%s contains NUL bytes.", relPath)
		}
		hasBOM := bytes.HasPrefix(rec.bytes, []byte{0xef, 0xbb, 0xbf})
		source, fmtOpts, skip := strings.TrimPrefix(string(rec.bytes), "\uFEFF"), FormatOptions{indentSize, keywordCase, input.LineRanges}, false
		if len(input.LineRanges) == 0 && input.ChangedOnly {
			ranges, fullFile, rErr := resolveRanges(ctx, relPath)
			if rErr != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				if errors.Is(rErr, errNotGitWorktree) {
					return nil, errTr("Режим changedOnly требует Git-worktree.", "changedOnly requires a Git worktree.")
				}
				if errors.Is(rErr, errGitResolve) {
					return nil, errTr("Не удалось определить изменённые строки Git для %s.", "Cannot resolve Git changed lines for %s.", relPath)
				}
				return nil, rErr
			}
			if !fullFile {
				skip, fmtOpts.LineRanges = len(ranges) == 0, ranges
			}
		}
		res, formatted := FormatResult{Formatted: source, TotalLines: len(normalizeLines(source)), Warnings: []string{}}, string(rec.bytes)
		if !skip {
			if res, err = FormatAbap(source, fmtOpts); err != nil {
				return nil, err
			}
			formatted = cond(hasBOM, "\uFEFF"+res.Formatted, res.Formatted)
		}
		fmtBytes := []byte(formatted)
		res.Changed, res.Formatted = !bytes.Equal(fmtBytes, rec.bytes), formatted
		if res.Changed {
			changedCount++
		}
		prepared = append(prepared, preparedFile{relPath, source, rec, res, fmtBytes})
	}
	resp := &FormatLocalResponse{Write: input.Write, IndentSize: indentSize, KeywordCase: keywordCase, ChangedCount: changedCount, Files: make([]FormatLocalFileResult, 0, len(prepared))}
	diffBytes, diffStopped, pending := 0, false, []int(nil)
	for i, pf := range prepared {
		entry := FormatLocalFileResult{Path: pf.relPath, Changed: pf.res.Changed, BeforeDigest: pf.read.digest, AfterDigest: sha256Hex(pf.fmtBytes), LinesChanged: pf.res.LinesChanged, TotalLines: pf.res.TotalLines, Warnings: pf.res.Warnings}
		if input.IncludeDiff && pf.res.Changed && !diffStopped {
			if diff, trunc := BoundedUnifiedDiff(pf.source, strings.TrimPrefix(pf.res.Formatted, "\uFEFF"), pf.relPath, DiffBudget{}); trunc || diffBytes+len(diff) > maxLocalDiffBytes {
				resp.DiffTruncated, diffStopped = true, true
			} else {
				entry.Diff, diffBytes = diff, diffBytes+len(diff)
			}
		}
		resp.Files = append(resp.Files, entry)
		if pf.res.Changed {
			pending = append(pending, i)
		}
	}
	if !input.Write || len(pending) == 0 {
		return resp, nil
	}
	cancelMsg := tr("Форматирование отменено.", "Formatting was cancelled.")
	markRemaining := func(start int) {
		for _, idx := range pending[start:] {
			if !resp.Files[idx].Written && resp.Files[idx].Error == "" {
				resp.Files[idx].Error = cancelMsg
			}
		}
		resp.Cancelled = true
	}
	for pos, fi := range pending {
		pf := prepared[fi]
		if err := ctx.Err(); err != nil {
			markRemaining(pos)
			resp.Reason = err.Error()
			return resp, nil
		}
		var wErr error
		if hooks.VerifyScope != nil {
			wErr = hooks.VerifyScope(ctx)
		}
		if wErr = cmp.Or(wErr, ctx.Err()); wErr == nil {
			wErr = replaceRootFile(ctx, root, pf.relPath, pf.fmtBytes, pf.read)
		}
		if wErr != nil {
			if resp.WrittenCount == 0 {
				return nil, cmp.Or(ctx.Err(), wErr)
			}
			resp.Files[fi].Error = wErr.Error()
			markRemaining(pos + 1)
			if ctx.Err() != nil {
				resp.Reason = ctx.Err().Error()
			}
			return resp, nil
		}
		resp.Files[fi].Written, resp.WrittenCount = true, resp.WrittenCount+1
	}
	return resp, nil
}
