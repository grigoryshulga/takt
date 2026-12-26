package gitworktree

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"sap-ade-sidecar/internal/canonical"
)

type gitTemplateEntry struct {
	rel   string
	isDir bool
	perm  fs.FileMode
	data  []byte
}

var (
	tplOnce    sync.Once
	tplEntries []gitTemplateEntry
	tplHead    string
	tplErr     error
)

func loadTestRepoTemplate() ([]gitTemplateEntry, string, error) {
	tplOnce.Do(func() {
		tmpDir, err := os.MkdirTemp("", "sap-ade-gw-git-tpl-*")
		if err != nil {
			tplErr = err
			return
		}
		defer os.RemoveAll(tmpDir)
		run := func(args ...string) (string, error) {
			cmd := exec.Command("git", args...)
			cmd.Dir = tmpDir
			out, err := cmd.CombinedOutput()
			if err != nil {
				return "", fmt.Errorf("git %v: %w\n%s", args, err, out)
			}
			return strings.TrimSpace(string(out)), nil
		}
		for _, args := range [][]string{
			{"init", "--template=", "-qb", "main"},
			{"config", "user.name", "Test User"},
			{"config", "user.email", "test@example.invalid"},
			{"commit", "-q", "--allow-empty", "-m", "initial"},
		} {
			if _, err := run(args...); err != nil {
				tplErr = err
				return
			}
		}
		if tplHead, tplErr = run("rev-parse", "HEAD"); tplErr != nil {
			return
		}
		tplErr = filepath.WalkDir(tmpDir, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			rel, err := filepath.Rel(tmpDir, path)
			if err != nil || rel == "." {
				return err
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if d.IsDir() {
				tplEntries = append(tplEntries, gitTemplateEntry{rel: rel, isDir: true, perm: info.Mode().Perm()})
				return nil
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			tplEntries = append(tplEntries, gitTemplateEntry{rel: rel, perm: info.Mode().Perm(), data: data})
			return nil
		})
	})
	return tplEntries, tplHead, tplErr
}

func runGitSync(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v in %s failed: %v\n%s", args, dir, err, out)
		return ""
	} else {
		return strings.TrimSpace(string(out))
	}
}

func initTestRepo(t *testing.T) (string, string) {
	t.Helper()
	entries, head, err := loadTestRepoTemplate()
	if err != nil {
		t.Fatalf("init git repo template: %v", err)
	}
	dir := t.TempDir()
	for _, e := range entries {
		target := filepath.Join(dir, e.rel)
		if e.isDir {
			if err := os.MkdirAll(target, e.perm|0o700); err != nil {
				t.Fatalf("mkdir %s: %v", target, err)
			}
		} else if err := os.WriteFile(target, e.data, e.perm); err != nil {
			t.Fatalf("write %s: %v", target, err)
		}
	}
	return dir, head
}

func writeTestFile(t *testing.T, root, rel, content string) {
	t.Helper()
	abs := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", abs, err)
	}
	if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", abs, err)
	}
}

func commitTestFile(t *testing.T, root, rel, content, msg string) string {
	t.Helper()
	writeTestFile(t, root, rel, content)
	runGitSync(t, root, "add", "--", rel)
	runGitSync(t, root, "commit", "-qm", msg)
	return runGitSync(t, root, "rev-parse", "HEAD")
}

func testCtx() context.Context { return context.Background() }
func strPtr(s string) *string  { return &s }
func testRoute() canonical.Route {
	return canonical.Route{ID: "dev", System: "DEV", Client: "100", BaseURL: "https://sap.example.invalid"}
}
func etagOf(ch string) string { return `"` + strings.Repeat(ch, 64) + `"` }
