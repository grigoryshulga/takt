/// <reference types="node" />
// @effect-diagnostics nodeBuiltinImport:off -- Fallback parity test compares against node:crypto.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { readDiffDocument, type DiffDocumentMetadata } from "./models";
import { computeRenderedDiffDigest, isSha256Hex, serializeDiffReviewDocument } from "./provenance";

const title = "Пакетная загрузка (1)";
const description = "Три объекта";
const detail = "ERP DEV · erp-dev-100/100";
const comparedAt = "2026-12-06T10:00:00.000Z";
const before = "Активный SAP";
const after = "Worktree";
const reviewDetails = JSON.stringify({ steps: [{ index: 1 }] }, null, 2);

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

  it("serializes version first and preserves every ADR-0004 header field", async () => {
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
      title,
      description,
      detail,
      comparedAt,
      before,
      after,
      reviewDetails,
      workspaceId: "workspace-1",
      token: "review-token",
      reviewDigest: "b".repeat(64),
      target: { type: "CLAS", name: "ZCL_TEST" },
    };
    const patch = "diff --git a/zcl_test.clas.abap b/zcl_test.clas.abap\n";
    const text = serializeDiffReviewDocument(metadata, patch);

    const expectedHeader = JSON.stringify(
      {
        version: 1,
        files: metadata.files,
        warnings: [],
        title,
        description,
        detail,
        comparedAt,
        before,
        after,
        reviewDetails,
        workspaceId: "workspace-1",
        token: "review-token",
        reviewDigest: "b".repeat(64),
        target: { type: "CLAS", name: "ZCL_TEST" },
      },
      null,
      2,
    );
    const expectedText = `${expectedHeader}\n\n${patch}`;

    expect(text.startsWith('{\n  "version": 1,')).toBe(true);
    expect(text).toBe(expectedText);
    expect(await computeRenderedDiffDigest(text)).toBe(
      await computeRenderedDiffDigest(expectedText),
    );

    const parsed = readDiffDocument(text);
    expect(parsed).toEqual({ ...metadata, patch });
    expect(parsed.title).toBe(title);
    expect(parsed.description).toBe(description);
    expect(parsed.detail).toBe(detail);
    expect(parsed.comparedAt).toBe(comparedAt);
    expect(parsed.before).toBe(before);
    expect(parsed.after).toBe(after);
    expect(parsed.reviewDetails).toBe(reviewDetails);
  });

  it("keeps optional source tuples inside the eight megabyte header budget", () => {
    const metadata: DiffDocumentMetadata = { version: 1, files: [], warnings: [] };
    const included = serializeDiffReviewDocument(metadata, "patch", [
      ["zcl_test.clas.abap", "REPORT ztest.", "REPORT ztest."],
    ]);
    expect(included).toContain('"sources"');
    expect(included).toContain('"zcl_test.clas.abap"');

    const tooLarge = serializeDiffReviewDocument(metadata, "patch", [
      ["big.abap", "x".repeat(8 * 1024 * 1024 + 1), ""],
    ]);
    expect(tooLarge).not.toContain('"sources"');
  });

  it("rejects malformed review identities", () => {
    expect(isSha256Hex("A".repeat(64))).toBe(false);
    expect(isSha256Hex("a".repeat(63))).toBe(false);
    expect(isSha256Hex("a".repeat(64))).toBe(true);
  });

  it("falls back to pure-TS SHA-256 over plain-HTTP LAN when crypto.subtle is unavailable", async () => {
    const rendered = [
      "*** ZCL_TEST\\CLAS.ZCL_TEST.METHOD",
      "-  DATA(lv_value) = 'старое'.",
      "+  DATA(lv_value) = 'новое'.",
      "*** Конец",
    ].join("\n");
    const expected = NodeCrypto.createHash("sha256").update(rendered).digest("hex");
    const webCryptoDigest = await computeRenderedDiffDigest(rendered);
    expect(webCryptoDigest).toBe(expected);

    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: { ...originalCrypto, subtle: undefined },
      configurable: true,
      writable: true,
    });
    try {
      const fallbackDigest = await computeRenderedDiffDigest(rendered);
      expect(fallbackDigest).toBe(expected);
      expect(isSha256Hex(fallbackDigest)).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
        writable: true,
      });
    }
  });
});
