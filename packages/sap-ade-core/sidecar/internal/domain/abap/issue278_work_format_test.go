package abap

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestFormatLocalAbapFiles_SapAdeWorkAllowedAndInternalsRejected(t *testing.T) {
	t.Parallel()
	root, outsideDir := t.TempDir(), t.TempDir()
	wf := func(rel, content string) {
		t.Helper()
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for rel, body := range map[string]string{
		".sap-ade/work/draft.abap":              "IF lv_x = 1.\nWRITE lv_x.\nENDIF.\n",
		".sap-ade/work/sub/zcl_draft.clas.abap": "CLASS zcl_draft DEFINITION PUBLIC.\nPUBLIC SECTION.\nMETHODS run.\nENDCLASS.\n",
		".sap-ade/context/x.json":               "{}\n", ".sap-ade/context/x.abap": "REPORT x.\n",
		".sap-ade/refs/zcl_ref.clas.abap": "REPORT zref.\n", ".sap-ade/state.sqlite": "sqlite\n",
		".sap-ade/state/draft.abap": "REPORT zstate.\n", ".sap-ade/config.abap": "REPORT zcfg.\n",
		".sap-ade-diffs/foo.abap": "REPORT zdiff.\n", ".git/config": "[core]\n", ".git/hook.abap": "REPORT zgit.\n",
	} {
		wf(rel, body)
	}
	outFile := filepath.Join(outsideDir, "outside.abap")
	if err := os.WriteFile(outFile, []byte("REPORT zout.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outFile, filepath.Join(root, ".sap-ade", "work", "escape.abap")); err != nil {
		t.Fatal(err)
	}
	if r, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{".sap-ade/work/draft.abap"}, IncludeDiff: true}, FormatLocalHooks{Locale: "en"}); err != nil || r.ChangedCount != 1 || r.WrittenCount != 0 {
		t.Fatalf("check=%+v err=%v", r, err)
	}
	if r, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{".sap-ade/work/draft.abap", ".sap-ade/work/sub/zcl_draft.clas.abap"}, Write: true}, FormatLocalHooks{Locale: "en"}); err != nil || r.WrittenCount != 2 {
		t.Fatalf("write=%+v err=%v", r, err)
	}
	if got, err := os.ReadFile(filepath.Join(root, ".sap-ade", "work", "draft.abap")); err != nil || string(got) != "IF lv_x = 1.\n  WRITE lv_x.\nENDIF.\n" {
		t.Fatalf("formatted=%q err=%v", got, err)
	}
	for _, p := range []string{
		".sap-ade/context/x.json", ".sap-ade/context/x.abap", ".sap-ade/refs/zcl_ref.clas.abap",
		".sap-ade/state.sqlite", ".sap-ade/state/draft.abap", ".sap-ade/config.abap",
		".sap-ade-diffs/foo.abap", ".git/config", ".git/hook.abap", ".GIT/hook.abap",
		".SAP-ADE/refs/zcl_ref.clas.abap", ".SAP-ADE/context/x.abap", ".Sap-Ade-Diffs/foo.abap",
		".sap-ade/work/../context/x.abap", ".sap-ade/work/escape.abap",
	} {
		if _, err := FormatLocalAbapFiles(context.Background(), root, FormatLocalInput{Paths: []string{p}}, FormatLocalHooks{Locale: "en"}); err == nil {
			t.Fatalf("expected forbidden path %q to fail", p)
		}
	}
}
