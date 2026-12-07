/// <reference types="node" />
// @effect-diagnostics nodeBuiltinImport:off -- Parity test compares pure-TS SHA-256 against node:crypto.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { sha256Hex, sha256HexFromBytes } from "./sha256Fallback";

const nodeSha256 = (value: string | Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

describe("pure-TS SHA-256 fallback", () => {
  it("matches NIST vectors for empty string and abc", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("matches node:crypto across exact padding and block boundaries", () => {
    for (const length of [55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129]) {
      const payload = "a".repeat(length);
      expect(sha256Hex(payload)).toBe(nodeSha256(payload));
    }
  });

  it("matches node:crypto for multi-byte UTF-8 Cyrillic, ABAP diffs, and astral code points", () => {
    const sample = [
      "*** ZCL_TEST\\CLAS.ZCL_TEST.METHOD",
      "-  DATA(lv_value) = 'старое значение 🚀'.",
      "+  DATA(lv_value) = 'новое значение ✨𝄞'.",
      "*** Конец проверки",
    ].join("\n");
    expect(sha256Hex(sample)).toBe(nodeSha256(sample));
  });

  it("matches node:crypto for a 100_000-byte binary payload", () => {
    const bytes = new Uint8Array(100_000);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = (i * 31 + 17) & 0xff;
    }
    expect(sha256HexFromBytes(bytes)).toBe(nodeSha256(bytes));
  });
});
