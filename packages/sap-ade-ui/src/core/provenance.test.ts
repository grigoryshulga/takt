import { describe, expect, it } from "vite-plus/test";
import { readDiffDocument, type DiffDocumentMetadata } from "./models";
import {
  computeDiffReviewDigest,
  computeRenderedDiffDigest,
  isSha256Hex,
  serializeDiffReviewDocument,
} from "./provenance";

describe("ADR-0004 rendered diff provenance", () => {
  it("hashes the exact UTF-8 bytes of the rendered comparison", async () => {
    expect(await computeRenderedDiffDigest("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    const rendered = [
      "*** ZCL_TEST\\CLAS.ZCL_TEST.METHOD",
      "-  DATA(lv_value) = 'старое'.",
      "+  DATA(lv_value) = 'новое'.",
      "*** Конец",
    ].join("\n");

    const digest = await computeRenderedDiffDigest(rendered);
    expect(digest).toBe("bc2a5c6148bc822f20b4bf30ea2e5e54661530fcfc0abbc1095bb26d6afe99ea");
    expect(isSha256Hex(digest)).toBe(true);
  });

  it("serializes the canonical .sap-review.diff document", async () => {
    const metadata: DiffDocumentMetadata = {
      version: 1,
      files: [
        {
          path: "zcl_test.clas.abap",
          status: "modified",
          added: 1,
          deleted: 1,
          object: { type: "CLAS", name: "ZCL_TEST" },
        },
      ],
      warnings: [],
      workspaceId: "workspace-1",
      token: "review-token",
      reviewDigest: "b".repeat(64),
      target: { type: "CLAS", name: "ZCL_TEST" },
    };
    const patch = "diff --git a/zcl_test.clas.abap b/zcl_test.clas.abap\n";
    const text = serializeDiffReviewDocument(metadata, patch);

    expect(text.endsWith(`\n\n${patch}`)).toBe(true);
    const header = text.slice(0, text.indexOf("\n\n"));
    expect(JSON.parse(header)).toEqual({
      version: 1,
      files: metadata.files,
      warnings: [],
      workspaceId: "workspace-1",
      token: "review-token",
      reviewDigest: "b".repeat(64),
      target: { type: "CLAS", name: "ZCL_TEST" },
    });

    const parsed = readDiffDocument(text);
    expect(parsed.patch).toBe(patch);
    expect(parsed.target?.name).toBe("ZCL_TEST");

    const digest = await computeDiffReviewDigest(metadata, patch);
    expect(digest).toBe(await computeRenderedDiffDigest(text));
  });

  it("keeps optional source context inside the eight megabyte header budget", () => {
    const metadata: DiffDocumentMetadata = { version: 1, files: [], warnings: [] };
    const included = serializeDiffReviewDocument(metadata, "patch", [
      { path: "zcl_test.clas.abap", text: "REPORT ztest." },
    ]);
    expect(included).toContain('"sources"');

    const tooLarge = serializeDiffReviewDocument(metadata, "patch", [
      { path: "big.abap", text: "x".repeat(8 * 1024 * 1024 + 1) },
    ]);
    expect(tooLarge).not.toContain('"sources"');
  });

  it("rejects malformed review identities", () => {
    expect(isSha256Hex("A".repeat(64))).toBe(false);
    expect(isSha256Hex("a".repeat(63))).toBe(false);
    expect(isSha256Hex("a".repeat(64))).toBe(true);
  });
});
