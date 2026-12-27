package gitworktree

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSafeFilePathsAndReads(t *testing.T) {
	t.Parallel()
	for _, p := range []string{"src/zcl_demo.clas.abap", "zreport.prog.abap", "src/#ns#zcl_test.clas.abap", "a/b/c/file.txt"} {
		if !ValidRelativePath(p) {
			t.Errorf("ValidRelativePath(%q) = false, want true", p)
		}
	}
	for _, p := range []string{
		"", "/etc/passwd", "../secret", "src/../secret", "src/./file.abap", `src\file.abap`, "C:file.abap",
		"src/file\x00.abap", "src/file\n.abap", "src/CON.abap", "src/nul", "src/COM1.txt", "src/LPT2.abap",
		"src/trailing.", "src/trailing ", "src//double.abap", strings.Repeat("a", DefaultMaxPathLength+1),
	} {
		if ValidRelativePath(p) {
			t.Errorf("ValidRelativePath(%q) = true, want false", p)
		}
	}

	root, outside := t.TempDir(), t.TempDir()
	content := "REPORT zdemo.\nWRITE 'ok'.\n"
	writeTestFile(t, root, "src/zdemo.prog.abap", content)
	writeTestFile(t, root, "src/big.abap", strings.Repeat("x", 200))
	writeTestFile(t, outside, "secret.txt", "secret")

	got, err := ReadRelativeFile(testCtx(), root, "src/zdemo.prog.abap")
	wantSum := sha256.Sum256([]byte(content))
	if err != nil || string(got.Bytes) != content || got.Digest != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("ReadRelativeFile unexpected: %+v err=%v", got, err)
	}
	if _, err := ReadRelativeFile(testCtx(), root, "src/big.abap", ReadFileOptions{MaxBytes: 100}); err == nil {
		t.Fatal("expected MaxBytes error")
	}
	if _, err := ensureSafeDir(root, []string{"src", "sub"}); err != nil {
		t.Fatalf("ensureSafeDir failed: %v", err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(root, "src", "link.abap")); err == nil {
		if _, err := ReadRelativeFile(testCtx(), root, "src/link.abap"); err == nil {
			t.Fatal("expected symlink file rejected")
		}
		if err := os.Symlink(outside, filepath.Join(root, "linked_dir")); err == nil {
			if _, err := ReadRelativeFile(testCtx(), root, "linked_dir/secret.txt"); err == nil {
				t.Fatal("expected symlink dir rejected")
			}
			if _, err := ensureSafeDir(root, []string{"linked_dir", "nested"}); err == nil {
				t.Fatal("expected ensureSafeDir symlink rejected")
			}
		}
	}
}

func TestOpenLocalGitSnapshotsAndBaselines(t *testing.T) {
	t.Parallel()
	root, _ := initTestRepo(t)
	sha1 := commitTestFile(t, root, "src/a.abap", "line a\n", "add a")
	sha2 := commitTestFile(t, root, "src/b.abap", "line b\n", "add b")

	if _, err := OpenLocalGit(testCtx(), filepath.Join(root, "src")); err == nil {
		t.Fatal("expected subdir OpenLocalGit error")
	}
	repo, err := OpenLocalGit(testCtx(), root, OpenGitOptions{Isolated: true, NoLazyFetch: true})
	if err != nil || repo.Head != sha2 {
		t.Fatalf("OpenLocalGit got %+v err=%v", repo, err)
	}
	if b0, err := repo.Blob(testCtx(), sha1, "src/a.abap"); err != nil || string(b0) != "line a\n" {
		t.Fatalf("Blob(sha1, a) = %q, %v", b0, err)
	}
	if b1, err := repo.Blob(testCtx(), sha1, "src/b.abap"); err != nil || b1 != nil {
		t.Fatalf("Blob(sha1, b) = %q, %v", b1, err)
	}
	if s, err := Text([]byte("hello\n")); err != nil || s != "hello\n" {
		t.Fatalf("Text valid failed: %q %v", s, err)
	}
	if _, err := Text([]byte("bin\x00data")); err != ErrBinaryFile {
		t.Fatalf("expected ErrBinaryFile, got %v", err)
	}
	if _, err := Text([]byte{0xff, 0xfe}); err != ErrInvalidUTF8 {
		t.Fatalf("expected ErrInvalidUTF8, got %v", err)
	}

	mapped := BaselinesByPath(map[string]Baseline{
		"CLASS:ZCL_A":  {SHA: sha1, Paths: []string{"src/a.abap", "src/shared.abap"}, Transport: "DEVK900001"},
		"REPORT:ZREP1": {SHA: sha1, Paths: []string{"src/shared.abap"}},
	})
	if mapped["src/a.abap"] == nil || mapped["src/a.abap"].Key != "CLASS:ZCL_A" || mapped["src/shared.abap"] != nil {
		t.Fatalf("unexpected BaselinesByPath: %+v", mapped)
	}

	rel, err := SaveSnapshot(testCtx(), root, ".sap-ade-diffs", "# Снимки сравнения SAP ADE\n*\n", "test.diff", "diff content")
	if err != nil || rel != ".sap-ade-diffs/test.diff" {
		t.Fatalf("SaveSnapshot got %q err=%v", rel, err)
	}
	lines := []string{"REPORT zdemo.", "WRITE 'hello'."}
	store := PublicationSnapshots(repo, DefaultConfig())
	hash, err := store.Save(testCtx(), lines)
	if err != nil {
		t.Fatalf("store.Save failed: %v", err)
	}
	raw, err := store.Read(testCtx(), hash)
	var got []string
	if err != nil || json.Unmarshal(raw, &got) != nil || len(got) != 2 || got[1] != lines[1] {
		t.Fatalf("store.Read mismatch: %q %v", raw, err)
	}
	_ = os.WriteFile(filepath.Join(root, ".git", "sap-ade-publications", hash), []byte(`["tampered"]`), 0o600)
	if corrupt, err := store.Read(testCtx(), hash); err != nil || corrupt != nil {
		t.Fatalf("expected nil for tampered snapshot, got %q err=%v", corrupt, err)
	}
}

func TestCheckoutSources(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ kind, name, wantT, wantN string }{
		{"CLAS", "zcl_demo", "CLASS", "ZCL_DEMO"},
		{"FUNC", "/ns/z_fn", "FUNCTION", "/NS/Z_FN"},
		{"UNKNOWN", "ZCL_DEMO", "", ""},
	} {
		got := SourceTarget(tc.kind, tc.name)
		if (tc.wantT == "") != (got == nil) || (got != nil && (got.Type != tc.wantT || got.Name != tc.wantN)) {
			t.Fatalf("SourceTarget(%q,%q) = %+v", tc.kind, tc.name, got)
		}
	}

	// Class with parts, clean reuse, dirty block with diff.
	root, _ := initTestRepo(t)
	target := Target{Type: "CLASS", Name: "ZCL_DEMO"}
	src := &SapSourcePayload{
		Type: "CLASS", Name: "ZCL_DEMO", Etag: etagOf("a"),
		PartEtags: map[string]string{"locals_def": etagOf("a-def")},
		Lines:     []string{"CLASS zcl_demo DEFINITION PUBLIC.", "ENDCLASS."}, Locals: map[string][]string{"localsDef": {"* local def"}},
	}
	res, err := CheckoutSources(testCtx(), root, target, src, nil)
	if err != nil || res.Status != "ready" || !res.Created || len(res.Baseline.Paths) != 2 || res.Baseline.PartEtags["locals_def"] != etagOf("a-def") {
		t.Fatalf("CheckoutSources: %+v err=%v", res, err)
	}
	if res2, err := CheckoutSources(testCtx(), root, target, src, res.Baseline); err != nil || res2.Created || res2.Baseline.SHA != res.Baseline.SHA || res2.Baseline.PartEtags["locals_def"] != etagOf("a-def") {
		t.Fatalf("CheckoutSources reuse: %+v err=%v", res2, err)
	}
	writeTestFile(t, root, "src/zcl_demo.clas.abap", "CLASS zcl_demo DEFINITION PUBLIC.\n* dirty\nENDCLASS.\n")
	if res3, err := CheckoutSources(testCtx(), root, target, src, res.Baseline); err != nil || res3.Status != "blocked" || res3.Diff == nil || !strings.Contains(res3.Diff.Patch, "+* dirty") {
		t.Fatalf("CheckoutSources dirty: %+v err=%v", res3, err)
	}

	// .abapgit.xml STARTING_FOLDER + gitignored src/ + O_EXCL guard + forbidden .sap-ade/.
	root2, _ := initTestRepo(t)
	commitTestFile(t, root2, ".abapgit.xml", `<asx:abap><DATA><STARTING_FOLDER>/abap/src/</STARTING_FOLDER></DATA></asx:abap>`, "abapgit")
	resXML, err := CheckoutSources(testCtx(), root2, Target{Type: "REPORT", Name: "ZDEMO"}, &SapSourcePayload{Type: "REPORT", Name: "ZDEMO", Etag: etagOf("b"), Lines: []string{"REPORT zdemo."}}, nil)
	if err != nil || !resXML.Created || resXML.Baseline.Paths[0] != "abap/src/zdemo.prog.abap" {
		t.Fatalf("abapgit starting folder: %+v err=%v", resXML, err)
	}

	root3, _ := initTestRepo(t)
	commitTestFile(t, root3, ".gitignore", "src/\n", "ignore src")
	writeTestFile(t, root3, "src/unrelated.txt", "keep ignored\n")
	ignSrc := &SapSourcePayload{Type: "CLASS", Name: "ZCL_IGN_DEMO", Etag: etagOf("d"), Lines: []string{"CLASS zcl_ign_demo DEFINITION PUBLIC.", "ENDCLASS."}, Locals: map[string][]string{"localsDef": {"* local"}}}
	resIgn, err := CheckoutSources(testCtx(), root3, Target{Type: "CLASS", Name: "ZCL_IGN_DEMO"}, ignSrc, nil)
	if err != nil || !resIgn.Created || len(resIgn.Baseline.Paths) != 2 {
		t.Fatalf("gitignored checkout: %+v err=%v", resIgn, err)
	}
	if out, _ := RunGit(testCtx(), []string{"ls-files", "--cached", "--", "src/unrelated.txt"}, GitRunOptions{Dir: root3}); strings.TrimSpace(string(out.Stdout)) != "" {
		t.Fatalf("unrelated ignored file got staged: %q", out.Stdout)
	}
	writeTestFile(t, root3, "src/zrep_existing.prog.abap", "REPORT zrep_existing.\n* keep user content\n")
	if _, err := CheckoutSources(testCtx(), root3, Target{Type: "REPORT", Name: "ZREP_EXISTING"}, &SapSourcePayload{Type: "REPORT", Name: "ZREP_EXISTING", Etag: etagOf("e"), Lines: []string{"REPORT zrep_existing.", "* sap"}}, nil); err == nil {
		t.Fatal("expected O_EXCL failure for existing untracked file")
	}
	commitTestFile(t, root3, ".abapgit.xml", `<asx:abap><DATA><STARTING_FOLDER>/.sap-ade/</STARTING_FOLDER></DATA></asx:abap>`, "bad")
	if _, err := CheckoutSources(testCtx(), root3, Target{Type: "REPORT", Name: "ZREP_FORBIDDEN"}, &SapSourcePayload{Type: "REPORT", Name: "ZREP_FORBIDDEN", Etag: etagOf("f"), Lines: []string{"REPORT zrep_forbidden."}}, nil); err == nil {
		t.Fatal("expected .sap-ade/ checkout rejected")
	}
}
