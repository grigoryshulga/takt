package sappr

import (
	"context"
	"crypto/sha256"
	"maps"
	"slices"
	"strings"

	"github.com/pmezard/go-difflib/difflib"
)

const maxDiffStatsCacheEntries = 512

type (
	prDiffStatsCacheKey struct {
		prID            string
		headOID         string
		updatedAt       string
		baseLen         int
		baseFingerprint [32]byte
	}
	prDiffStats struct {
		additions    int
		deletions    int
		changedFiles int
	}
)

func baseBaselineFingerprint(base map[string]string) [32]byte {
	if len(base) == 0 {
		return [32]byte{}
	}
	h := sha256.New()
	for _, k := range slices.Sorted(maps.Keys(base)) {
		h.Write([]byte(k))
		h.Write([]byte{0})
		h.Write([]byte(base[k]))
		h.Write([]byte{0})
	}
	var sum [32]byte
	h.Sum(sum[:0])
	return sum
}

type (
	FileDiff struct {
		Path      string `json:"path"`
		Status    string `json:"status"`
		BeforeSHA string `json:"beforeSha,omitempty"`
		AfterSHA  string `json:"afterSha,omitempty"`
		Additions int    `json:"additions"`
		Deletions int    `json:"deletions"`
		Unified   string `json:"unified"`
	}
	DiffPage struct {
		Files        []FileDiff `json:"files"`
		TotalFiles   int        `json:"totalFiles"`
		Offset       int        `json:"offset"`
		Limit        int        `json:"limit"`
		HasMore      bool       `json:"hasMore"`
		Additions    int        `json:"additions"`
		Deletions    int        `json:"deletions"`
		ChangedFiles int        `json:"changedFiles"`
	}
)

func DiffFileContents(path, beforeText, afterText string) FileDiff {
	cp := strings.ReplaceAll(strings.TrimSpace(path), "\\", "/")
	for strings.HasPrefix(cp, "./") || strings.HasPrefix(cp, "/") {
		cp = strings.TrimPrefix(strings.TrimPrefix(cp, "./"), "/")
	}
	if strings.HasPrefix(cp, "a/") || strings.HasPrefix(cp, "b/") {
		cp = cp[2:]
	}
	status, fromF, toF, mode := "modified", "a/"+cp, "b/"+cp, ""
	if beforeText == "" && afterText != "" {
		status, fromF, mode = "added", "/dev/null", "new file mode 100644\n"
	} else if beforeText != "" && afterText == "" {
		status, toF, mode = "deleted", "/dev/null", "deleted file mode 100644\n"
	}
	norm := func(s string) string {
		if s == "" {
			return ""
		}
		if s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n"); !strings.HasSuffix(s, "\n") {
			s += "\n"
		}
		return s
	}
	text, _ := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: difflib.SplitLines(norm(beforeText)), B: difflib.SplitLines(norm(afterText)), FromFile: fromF, ToFile: toF, Context: 3})
	if text != "" {
		text = "diff --git a/" + cp + " b/" + cp + "\n" + mode + text
	}
	add, del, inHunk := 0, 0, false
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "@@ ") {
			inHunk = true
		} else if inHunk && len(line) > 0 {
			if line[0] == '+' {
				add++
			} else if line[0] == '-' {
				del++
			}
		}
	}
	return FileDiff{Path: cp, Status: status, Additions: add, Deletions: del, Unified: text}
}

func DiffFileMaps(ctx context.Context, blobs BlobStore, beforeFiles, afterFiles map[string]string, offset, limit int) (*DiffPage, error) {
	offset, changed := max(offset, 0), map[string]bool{}
	for _, m := range []map[string]string{beforeFiles, afterFiles} {
		for p := range m {
			if beforeFiles[p] != afterFiles[p] {
				changed[p] = true
			}
		}
	}
	paths := slices.Sorted(maps.Keys(changed))
	total, end := len(paths), len(paths)
	page := &DiffPage{Files: []FileDiff{}, TotalFiles: total, Offset: offset, Limit: limit, ChangedFiles: total}
	if limit > 0 && offset+limit < end {
		end, page.HasMore = offset+limit, true
	}
	readStr := func(sha string) (string, error) {
		if sha == "" || blobs == nil {
			return "", nil
		}
		b, err := blobs.Get(ctx, sha)
		return string(b), err
	}
	for i := offset; i < end; i++ {
		p := paths[i]
		bSHA, aSHA := beforeFiles[p], afterFiles[p]
		bTxt, err := readStr(bSHA)
		if err != nil {
			return nil, err
		}
		aTxt, err := readStr(aSHA)
		if err != nil {
			return nil, err
		}
		fd := DiffFileContents(p, bTxt, aTxt)
		fd.BeforeSHA, fd.AfterSHA, fd.Status = bSHA, aSHA, "modified"
		if bSHA == "" && aSHA != "" {
			fd.Status = "added"
		} else if bSHA != "" && aSHA == "" {
			fd.Status = "deleted"
		}
		page.Additions, page.Deletions, page.Files = page.Additions+fd.Additions, page.Deletions+fd.Deletions, append(page.Files, fd)
	}
	return page, nil
}
