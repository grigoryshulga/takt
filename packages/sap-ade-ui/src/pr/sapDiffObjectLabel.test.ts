import { describe, expect, it } from "vite-plus/test";

import {
  isSapTestClassPath,
  normalizeSapUnifiedDiffHunks,
  parseSapDiffObjectLabel,
  stripGitDiffPrefix,
} from "./sapDiffObjectLabel";

describe("stripGitDiffPrefix", () => {
  it("strips leading a/ and b/ prefixes", () => {
    expect(stripGitDiffPrefix("a/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(stripGitDiffPrefix("b/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(stripGitDiffPrefix("src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
  });
});

describe("isSapTestClassPath", () => {
  it("recognizes .clas.testclasses.abap with or without git prefixes", () => {
    expect(isSapTestClassPath("src/zcl_demo.clas.testclasses.abap")).toBe(true);
    expect(isSapTestClassPath("b/src/ZCL_DEMO.CLAS.TESTCLASSES.ABAP")).toBe(true);
    expect(isSapTestClassPath("src/zcl_demo.clas.abap")).toBe(false);
    expect(isSapTestClassPath("src/zcl_demo.clas.locals_def.abap")).toBe(false);
  });
});

describe("parseSapDiffObjectLabel", () => {
  it("parses main class file without rename when a/ and b/ match", () => {
    expect(
      parseSapDiffObjectLabel(
        "b/src/zcl_demo_price_service.clas.abap",
        "a/src/zcl_demo_price_service.clas.abap",
      ),
    ).toEqual({
      kind: "sap-object",
      objectType: "CLAS",
      name: "ZCL_DEMO_PRICE_SERVICE",
      part: null,
      isRename: false,
      previousName: null,
      previousPart: null,
      rawPath: "b/src/zcl_demo_price_service.clas.abap",
      cleanPath: "src/zcl_demo_price_service.clas.abap",
      previousCleanPath: null,
      tooltip: "b/src/zcl_demo_price_service.clas.abap",
    });
  });

  it.each([
    ["src/zcl_demo.clas.testclasses.abap", "TESTCLASSES"],
    ["src/zcl_demo.clas.locals_def.abap", "LOCALS_DEF"],
    ["src/zcl_demo.clas.locals_imp.abap", "LOCALS_IMP"],
    ["src/zcl_demo.clas.macros.abap", "MACROS"],
  ] as const)("extracts class part %s -> %s", (path, part) => {
    const parsed = parseSapDiffObjectLabel(path);
    expect(parsed.kind).toBe("sap-object");
    if (parsed.kind === "sap-object") {
      expect(parsed.objectType).toBe("CLAS");
      expect(parsed.name).toBe("ZCL_DEMO");
      expect(parsed.part).toBe(part);
      expect(parsed.isRename).toBe(false);
    }
  });

  it.each([
    ["src/zdemo_recalc_job.prog.abap", "PROG", "ZDEMO_RECALC_JOB"],
    ["src/zif_demo_pricing.intf.abap", "INTF", "ZIF_DEMO_PRICING"],
    ["src/zdemo_table.tabl.xml", "TABL", "ZDEMO_TABLE"],
    ["src/zdemo_struct.stru.xml", "STRU", "ZDEMO_STRUCT"],
    ["src/zdemo_cds.ddls.asddls", "DDLS", "ZDEMO_CDS"],
    ["src/zdemo_incl.incl.abap", "INCL", "ZDEMO_INCL"],
    ["src/zfg_demo.fugr.zfm_calc.abap", "FUNC", "ZFM_CALC"],
    ["src/zfg_demo.fugr.xml", "FUGR", "ZFG_DEMO"],
  ] as const)("parses %s as %s %s", (path, objectType, name) => {
    const parsed = parseSapDiffObjectLabel(path);
    expect(parsed.kind).toBe("sap-object");
    if (parsed.kind === "sap-object") {
      expect(parsed.objectType).toBe(objectType);
      expect(parsed.name).toBe(name);
      expect(parsed.part).toBeNull();
    }
  });

  it("handles real rename between SAP objects", () => {
    const parsed = parseSapDiffObjectLabel(
      "b/src/zcl_new_name.clas.abap",
      "a/src/zcl_old_name.clas.abap",
    );
    expect(parsed).toEqual({
      kind: "sap-object",
      objectType: "CLAS",
      name: "ZCL_NEW_NAME",
      part: null,
      isRename: true,
      previousName: "ZCL_OLD_NAME",
      previousPart: null,
      rawPath: "b/src/zcl_new_name.clas.abap",
      cleanPath: "src/zcl_new_name.clas.abap",
      previousCleanPath: "src/zcl_old_name.clas.abap",
      tooltip: "src/zcl_old_name.clas.abap → src/zcl_new_name.clas.abap",
    });
  });

  it("returns clean relative path for non-abapGit files without duplicate rename", () => {
    expect(parseSapDiffObjectLabel("b/README.md", "a/README.md")).toEqual({
      kind: "file",
      path: "README.md",
      isRename: false,
      previousPath: null,
      rawPath: "b/README.md",
      cleanPath: "README.md",
      previousCleanPath: null,
      tooltip: "b/README.md",
    });
  });

  it("handles real rename for non-abapGit files", () => {
    expect(parseSapDiffObjectLabel("b/docs/new.md", "a/docs/old.md")).toEqual({
      kind: "file",
      path: "docs/new.md",
      isRename: true,
      previousPath: "docs/old.md",
      rawPath: "b/docs/new.md",
      cleanPath: "docs/new.md",
      previousCleanPath: "docs/old.md",
      tooltip: "docs/old.md → docs/new.md",
    });
  });
});

describe("normalizeSapUnifiedDiffHunks", () => {
  it("corrects the trailing-newline off-by-one hunk header from the Go sidecar without altering valid hunks", () => {
    const offByOne = [
      "diff --git a/src/zrep_order_list.prog.abap b/src/zrep_order_list.prog.abap",
      "--- a/src/zrep_order_list.prog.abap",
      "+++ b/src/zrep_order_list.prog.abap",
      "@@ -6,5 +6,5 @@",
      " START-OF-SELECTION.",
      "   CREATE OBJECT go_service.",
      "   gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '1250.00' ).",
      "-  WRITE: / 'Created order:', gv_order_id.",
      "+  WRITE: / 'Created stacked order:', gv_order_id.",
      "",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(offByOne)).toContain("@@ -6,4 +6,4 @@");

    const valid = [
      "diff --git a/src/zcl_demo.clas.abap b/src/zcl_demo.clas.abap",
      "--- a/src/zcl_demo.clas.abap",
      "+++ b/src/zcl_demo.clas.abap",
      "@@ -1,3 +1,3 @@",
      " a",
      "-b",
      "+c",
      " d",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(valid)).toBe(valid);

    const truncated = [
      "diff --git a/src/zcl_demo.clas.abap b/src/zcl_demo.clas.abap",
      "--- a/src/zcl_demo.clas.abap",
      "+++ b/src/zcl_demo.clas.abap",
      "@@ -1,6 +1,6 @@",
      "-b",
      "+c",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(truncated)).toBe(truncated);

    const sqlCommentChange = [
      "diff --git a/src/zcl_amdp.clas.abap b/src/zcl_amdp.clas.abap",
      "--- a/src/zcl_amdp.clas.abap",
      "+++ b/src/zcl_amdp.clas.abap",
      "@@ -1,2 +1,2 @@",
      " SELECT 1;",
      "--- old comment",
      "+-- new comment",
      "--- a/src/zcl_other.clas.abap",
      "+++ b/src/zcl_other.clas.abap",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(sqlCommentChange)).toBe(sqlCommentChange);

    const addedPlusPlus = [
      "diff --git a/src/zcl_amdp.clas.abap b/src/zcl_amdp.clas.abap",
      "--- a/src/zcl_amdp.clas.abap",
      "+++ b/src/zcl_amdp.clas.abap",
      "@@ -1,2 +1,2 @@",
      " SELECT 1;",
      "-old",
      "+++ new",
    ].join("\n");
    expect(normalizeSapUnifiedDiffHunks(addedPlusPlus)).toBe(addedPlusPlus);
  });
});
