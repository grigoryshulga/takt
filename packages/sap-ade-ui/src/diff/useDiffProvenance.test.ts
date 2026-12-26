import { describe, expect, it } from "vite-plus/test";
import type { DiffSnapshotPayload } from "../core/models";
import { normalizeDiffPath, parseDiffPayload } from "./useDiffProvenance";

const samplePatch = [
  "diff --git a/src/zcl_demo.clas.abap b/src/zcl_demo.clas.abap",
  "--- a/src/zcl_demo.clas.abap",
  "+++ b/src/zcl_demo.clas.abap",
  "@@ -1,3 +1,4 @@",
  " CLASS zcl_demo IMPLEMENTATION.",
  "   METHOD run.",
  "+    rv_ok = abap_true.",
  "   ENDMETHOD.",
].join("\n");

function makeRawDoc(patch: string): string {
  return `${JSON.stringify({
    version: 1,
    title: "CLAS ZCL_DEMO",
    target: { type: "CLAS", name: "ZCL_DEMO" },
    files: [{ path: "src/zcl_demo.clas.abap", status: "modified", added: 1, deleted: 0 }],
    warnings: [],
  })}\n\n${patch}`;
}

describe("useDiffProvenance (pure diff payload parser)", () => {
  it("normalizes git/windows prefixes", () => {
    expect(normalizeDiffPath("a/src\\zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(normalizeDiffPath("./b/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
    expect(normalizeDiffPath("/src/zcl_demo.clas.abap")).toBe("src/zcl_demo.clas.abap");
  });

  it("parses canonical diff document and preserves file order", () => {
    const payload: DiffSnapshotPayload = {
      version: 1,
      title: "CLAS ZCL_DEMO",
      files: [],
      warnings: [],
      rawText: makeRawDoc(samplePatch),
    };
    const parsed = parseDiffPayload(payload);
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]?.entry.path).toBe("src/zcl_demo.clas.abap");
    expect(parsed.files[0]?.entry.added).toBe(1);
    expect(parsed.stale).toBe(false);
  });

  it("hydrates partial diffs when full before/after sources are provided", () => {
    const before = "CLASS zcl_demo IMPLEMENTATION.\n  METHOD run.\n  ENDMETHOD.\nENDCLASS.\n";
    const after =
      "CLASS zcl_demo IMPLEMENTATION.\n  METHOD run.\n    rv_ok = abap_true.\n  ENDMETHOD.\nENDCLASS.\n";
    const payload: DiffSnapshotPayload = {
      version: 1,
      title: "CLAS ZCL_DEMO",
      files: [],
      warnings: [],
      rawText: makeRawDoc(samplePatch),
      sources: [["src/zcl_demo.clas.abap", before, after]],
    };
    const parsed = parseDiffPayload(payload);
    expect(parsed.files[0]?.metadata.isPartial).toBe(false);
  });

  it("reconstructs whole-file new diffs so full context is expandable", () => {
    const newPatch = [
      "diff --git a/src/zcl_new.clas.abap b/src/zcl_new.clas.abap",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/zcl_new.clas.abap",
      "@@ -0,0 +1,2 @@",
      "+CLASS zcl_new DEFINITION.",
      "+ENDCLASS.",
    ].join("\n");
    const parsed = parseDiffPayload({
      version: 1,
      title: "CLAS ZCL_NEW",
      files: [],
      warnings: [],
      rawText: `${JSON.stringify({
        version: 1,
        title: "CLAS ZCL_NEW",
        files: [],
        warnings: [],
      })}\n\n${newPatch}`,
    });
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]?.metadata.isPartial).toBe(false);
    expect(parsed.files[0]?.entry.status).toBe("added");
  });

  it("marks stale when payload state is stale", () => {
    const parsed = parseDiffPayload({
      version: 1,
      title: "CLAS ZCL_DEMO",
      files: [],
      warnings: [],
      rawText: makeRawDoc(samplePatch),
      state: "stale",
    });
    expect(parsed.stale).toBe(true);
  });
});
