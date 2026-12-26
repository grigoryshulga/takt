package gitworktree

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/canonical"
)

func TestCompareSources(t *testing.T) {
	t.Parallel()
	root, _ := initTestRepo(t)
	localText := "CLASS zcl_demo DEFINITION PUBLIC FINAL CREATE PUBLIC.\n  PUBLIC SECTION.\n    METHODS alpha.\n    METHODS beta.\nENDCLASS.\n\nCLASS zcl_demo IMPLEMENTATION.\n* Doc alpha\n  METHOD alpha.\n    WRITE 'A'.\n  ENDMETHOD.\n\n* Doc beta\n  METHOD beta.\n    WRITE 'B'.\n  ENDMETHOD.\nENDCLASS.\n"
	writeTestFile(t, root, "src/zcl_demo.clas.abap", localText)
	target := Target{Type: "CLASS", Name: "ZCL_DEMO"}
	localFiles, err := LocalSources(testCtx(), root, target)
	if err != nil {
		t.Fatalf("LocalSources: %v", err)
	}
	sapPermuted := &SapSourcePayload{
		Type: "CLASS", Name: "ZCL_DEMO",
		Lines: []string{
			"CLASS zcl_demo DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    METHODS alpha.", "    METHODS beta.",
			"protected section.", `*"* protected components of class ZCL_DEMO`, "private section.", `*"* private components of class ZCL_DEMO`,
			"ENDCLASS.", "", "CLASS ZCL_DEMO IMPLEMENTATION.", "* Doc beta", "  METHOD beta.", "    WRITE 'B'.", "  ENDMETHOD.",
			"* Doc alpha", "  METHOD alpha.", "    WRITE 'A'.", "  ENDMETHOD.", "ENDCLASS.",
		},
	}
	clean, err := CompareSources(testCtx(), localFiles, target, sapPermuted, nil, nil)
	if err != nil || clean.Patch != "" || len(clean.FileChanges) != 1 || clean.FileChanges[0].Status != "unchanged" {
		t.Fatalf("CompareSources clean: %+v err=%v", clean, err)
	}
	writeTestFile(t, root, "src/zcl_demo.clas.abap", strings.Replace(localText, "WRITE 'A'.", "WRITE 'A2'.", 1))
	edited, err := CompareSources(testCtx(), localFiles, target, sapPermuted, &CompareSourcesOptions{IncludeContext: true}, nil)
	if err != nil || len(edited.FileChanges) != 1 || edited.FileChanges[0].Added != 1 || edited.FileChanges[0].Deleted != 1 || !strings.Contains(edited.Patch, "+    WRITE 'A2'.") {
		t.Fatalf("CompareSources edited: %+v err=%v", edited, err)
	}
}

func TestLocalChangesAndCheckpoints(t *testing.T) {
	t.Parallel()
	root, _ := initTestRepo(t)
	profile := testRoute()

	classLines := []string{"CLASS zcl_alpha DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "CLASS zcl_alpha IMPLEMENTATION.", "  METHOD run.", "    WRITE 'v1'.", "  ENDMETHOD.", "ENDCLASS."}
	testLines := []string{"CLASS ltc_demo DEFINITION FOR TESTING.", "ENDCLASS."}
	coClass, err := CheckoutSources(testCtx(), root, Target{Type: "CLASS", Name: "ZCL_ALPHA"}, &SapSourcePayload{
		Type: "CLASS", Name: "ZCL_ALPHA", Etag: etagOf("a"), Lines: classLines, Locals: map[string][]string{"testClasses": testLines},
	}, nil)
	if err != nil {
		t.Fatalf("CheckoutSources class: %v", err)
	}
	blClass := *coClass.Baseline
	blClass.System, blClass.Client, blClass.Transport = profile.System, profile.Client, "DEVK900001"

	repLines := []string{"REPORT zrep_beta.", "WRITE 'hello'."}
	coRep, err := CheckoutSources(testCtx(), root, Target{Type: "REPORT", Name: "ZREP_BETA"}, &SapSourcePayload{
		Type: "REPORT", Name: "ZREP_BETA", Etag: etagOf("b"), Lines: repLines,
	}, nil)
	if err != nil {
		t.Fatalf("CheckoutSources report: %v", err)
	}
	blRep := *coRep.Baseline
	blRep.System, blRep.Client = profile.System, profile.Client

	delBefore := "REPORT zrep_del.\nWRITE 'old'.\n"
	commitTestFile(t, root, "src/zrep_del.prog.abap", delBefore, "add del")
	saved := &WorkspaceBinding{Profile: &profile, Baselines: map[string]Baseline{"CLASS:ZCL_ALPHA": blClass, "REPORT:ZREP_BETA": blRep}}

	modClass := strings.Replace(strings.Join(classLines, "\n")+"\n", "WRITE 'v1'.", "WRITE 'v2'.", 1)
	modTests := strings.Join(testLines, "\n") + "\n* updated\n"
	modRep := "REPORT zrep_beta.\nWRITE 'world'.\nWRITE 'extra'.\n"
	writeTestFile(t, root, "src/zcl_alpha.clas.abap", modClass)
	writeTestFile(t, root, "src/zcl_alpha.clas.testclasses.abap", modTests)
	writeTestFile(t, root, "src/zrep_beta.prog.abap", modRep)
	writeTestFile(t, root, "src/znew_notes.txt", "line1\nline2\n")
	_ = os.Remove(filepath.Join(root, "src/zrep_del.prog.abap"))

	if uncomm, err := UncommittedChanges(testCtx(), root, saved.Baselines); err != nil || len(uncomm) != 2 {
		t.Fatalf("UncommittedChanges: %v err=%v", uncomm, err)
	}
	if objCh, err := ObjectChanges(testCtx(), root, "ws-1", saved, &CollectChangesOptions{}, nil); err != nil || objCh.Objects["CLASS:ZCL_ALPHA"].State != "uncommitted" || objCh.UncommittedCount != 5 {
		t.Fatalf("ObjectChanges: %+v err=%v", objCh, err)
	}
	listed, err := ListLocalChanges(testCtx(), WorkspaceRef{ID: "ws-1", Path: root}, saved, &ListLocalChangesOptions{IncludeOther: true, IncludeCommitted: true, SelectionAll: true}, nil)
	if err != nil || listed.Total != 2 || listed.Other == nil || listed.Other.Total != 3 || !listed.Files[0].CanPrepare {
		t.Fatalf("ListLocalChanges: %+v err=%v", listed, err)
	}

	hClass, _ := Digest(canonical.NormalizeLines(modClass))
	hTests, _ := Digest(canonical.NormalizeLines(modTests))
	hRep, _ := Digest(canonical.NormalizeLines(modRep))
	writeTestFile(t, root, "src/zrep_del.prog.abap", delBefore)
	_ = os.Remove(filepath.Join(root, "src/znew_notes.txt"))

	cps := map[string]PublicationCheckpoint{
		"src/zcl_alpha.clas.abap":             {Object: "CLASS:ZCL_ALPHA", Kind: "source", Hash: hClass, Active: true},
		"src/zcl_alpha.clas.testclasses.abap": {Object: "CLASS:ZCL_ALPHA", Kind: "source", Hash: hTests, Active: true},
		"src/zrep_beta.prog.abap":             {Object: "REPORT:ZREP_BETA", Kind: "source", Hash: hRep, Active: true},
	}
	objClean, err := ObjectChanges(testCtx(), root, "ws-1", saved, &CollectChangesOptions{Checkpoints: cps}, nil)
	if err != nil || len(objClean.Objects) != 0 || objClean.UncommittedCount != 0 || objClean.NewFileCount == nil || *objClean.NewFileCount != 0 {
		t.Fatalf("expected clean ObjectChanges after pub, got %+v err=%v", objClean, err)
	}
	zero := 0
	listedClean, err := ListLocalChanges(testCtx(), WorkspaceRef{ID: "ws-1", Path: root}, saved, &ListLocalChangesOptions{
		Offset: &zero, CommittedOffset: &zero, IncludeCommitted: true, Collect: &CollectChangesOptions{Checkpoints: cps},
	}, nil)
	if err != nil || listedClean.Total != 0 || listedClean.Committed == nil || listedClean.Committed.Total != 3 {
		t.Fatalf("expected 3 published files in Committed, got %+v err=%v", listedClean, err)
	}
}

func TestParseClassPartPath(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		path      string
		ok        bool
		cls, part string
	}{
		{"src/zcl_demo.clas.testclasses.abap", true, "ZCL_DEMO", "testclasses"},
		{"src/zcl_demo.clas.locals_def.abap", true, "ZCL_DEMO", "locals_def"},
		{"src/zcl_demo.clas.locals_imp.abap", true, "ZCL_DEMO", "locals_imp"},
		{"src/zcl_demo.clas.macros.abap", true, "ZCL_DEMO", "macros"},
		{"SRC/ZCL_UPPER.CLAS.TESTCLASSES.ABAP", true, "ZCL_UPPER", "testclasses"},
		{"src/#demo#cl_part.clas.locals_def.abap", true, "/DEMO/CL_PART", "locals_def"},
		{"src/zcl_demo.clas.abap", false, "", ""},
		{"src/zcl_demo.clas.unknown.abap", false, "", ""},
		{".sap-ade/zcl_demo.clas.testclasses.abap", false, "", ""},
		{"../zcl_demo.clas.testclasses.abap", false, "", ""},
	} {
		got, ok := ParseClassPartPath(tc.path)
		if ok != tc.ok || (ok && (got.ClassName != tc.cls || got.Part != tc.part)) {
			t.Fatalf("ParseClassPartPath(%q) = %+v,%v want %s/%s,%v", tc.path, got, ok, tc.cls, tc.part, tc.ok)
		}
	}
}
