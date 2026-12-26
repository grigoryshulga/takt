import { describe, expect, it } from "vite-plus/test";
import {
  isSapTestClassPath,
  normalizeSapUnifiedDiffHunks,
  parseSapDiffObjectLabel,
  stripGitDiffPrefix,
} from "./sapDiffObjectLabel";

describe("sapDiffObjectLabel", () => {
  it("strips git prefixes and detects test classes", () => {
    expect(stripGitDiffPrefix("a/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(stripGitDiffPrefix("b/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(isSapTestClassPath("b/src/ZCL_DEMO.CLAS.TESTCLASSES.ABAP")).toBe(true);
    expect(isSapTestClassPath("src/zcl_demo.clas.abap")).toBe(false);
  });

  it.each([
    ["src/zcl_demo.clas.testclasses.abap", "CLAS", "ZCL_DEMO", "TESTCLASSES"],
    ["src/zcl_demo.clas.locals_def.abap", "CLAS", "ZCL_DEMO", "LOCALS_DEF"],
    ["src/zcl_demo.clas.locals_imp.abap", "CLAS", "ZCL_DEMO", "LOCALS_IMP"],
    ["src/zcl_demo.clas.macros.abap", "CLAS", "ZCL_DEMO", "MACROS"],
    ["src/zdemo_recalc_job.prog.abap", "PROG", "ZDEMO_RECALC_JOB", null],
    ["src/zif_demo_pricing.intf.abap", "INTF", "ZIF_DEMO_PRICING", null],
    ["src/zdemo_table.tabl.xml", "TABL", "ZDEMO_TABLE", null],
    ["src/zdemo_struct.stru.xml", "STRU", "ZDEMO_STRUCT", null],
    ["src/zdemo_cds.ddls.asddls", "DDLS", "ZDEMO_CDS", null],
    ["src/zdemo_incl.incl.abap", "INCL", "ZDEMO_INCL", null],
    ["src/zfg_demo.fugr.zfm_calc.abap", "FUNC", "ZFM_CALC", null],
    ["src/zfg_demo.fugr.xml", "FUGR", "ZFG_DEMO", null],
  ] as const)("parses %s -> %s %s (%s)", (path, objectType, name, part) => {
    const parsed = parseSapDiffObjectLabel(path);
    expect(parsed).toMatchObject({ kind: "sap-object", objectType, name, part, isRename: false });
  });

  it("handles SAP and non-abapGit renames cleanly", () => {
    expect(
      parseSapDiffObjectLabel("b/src/zcl_new.clas.abap", "a/src/zcl_old.clas.abap"),
    ).toMatchObject({
      kind: "sap-object",
      name: "ZCL_NEW",
      previousName: "ZCL_OLD",
      isRename: true,
      tooltip: "src/zcl_old.clas.abap → src/zcl_new.clas.abap",
    });
    expect(parseSapDiffObjectLabel("b/README.md", "a/README.md")).toMatchObject({
      kind: "file",
      path: "README.md",
      isRename: false,
    });
    expect(parseSapDiffObjectLabel("b/docs/new.md", "a/docs/old.md")).toMatchObject({
      kind: "file",
      path: "docs/new.md",
      previousPath: "docs/old.md",
      isRename: true,
    });
  });

  it("normalizes trailing-newline off-by-one hunks without altering valid or SQL-comment hunks", () => {
    const offByOne = [
      "diff --git a/src/zrep.prog.abap b/src/zrep.prog.abap",
      "--- a/src/zrep.prog.abap",
      "+++ b/src/zrep.prog.abap",
      "@@ -6,4 +6,4 @@",
      " START-OF-SELECTION.",
      "   CREATE OBJECT go_service.",
      "-  WRITE: / 'old'.",
      "+  WRITE: / 'new'.",
      "",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(offByOne)).toContain("@@ -6,3 +6,3 @@");

    const valid = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+c\n d";
    expect(normalizeSapUnifiedDiffHunks(valid)).toBe(valid);

    const truncated = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,6 +1,6 @@\n-b\n+c";
    expect(normalizeSapUnifiedDiffHunks(truncated)).toBe(truncated);

    const sqlComment =
      "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n SELECT 1;\n--- old\n+-- new";
    expect(normalizeSapUnifiedDiffHunks(sqlComment)).toBe(sqlComment);
  });
});
