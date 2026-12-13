// oxlint-disable effecttsgo/node-builtin-import -- Hashing test verifies compatibility with existing sap-ade.<sha256> keys.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";

import { createSapAdeSecretStore } from "./secretStore.ts";
import type { SapAdeNativeSecretStore } from "./secretStore.ts";

const makeNativeStore = (
  options: {
    readonly available?: boolean;
    readonly failSet?: boolean;
    readonly failRemove?: boolean;
    readonly initial?: Record<string, string>;
  } = {},
): SapAdeNativeSecretStore & { readonly entries: Map<string, Uint8Array> } => {
  const entries = new Map<string, Uint8Array>(
    Object.entries(options.initial ?? {}).map(([key, value]) => [key, Buffer.from(value, "utf8")]),
  );
  return {
    entries,
    isAvailable: async () => options.available ?? true,
    get: async (name) => entries.get(name) ?? null,
    set: async (name, bytes) => {
      if (options.failSet === true) return false;
      entries.set(name, bytes);
      return true;
    },
    remove: async (name) => {
      if (options.failRemove === true) return false;
      entries.delete(name);
      return true;
    },
  };
};

describe("SAP ADE secret store port (T3Code native ServerSecretStore)", () => {
  it("stores, reads, and deletes secrets through T3Code ServerSecretStore without any OS keyring", async () => {
    const nativeStore = makeNativeStore();
    const store = createSapAdeSecretStore({ serverSecretStore: nativeStore });

    expect(await store.protectionStatus()).toEqual({
      protected: true,
      backend: "safeStorage",
      detail: expect.stringContaining("ServerSecretStore"),
    });

    const credential = JSON.stringify({ user: "DEVELOPER", password: "sap-password-123" });
    expect(await store.set("sap-login-1", credential)).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBe(credential);

    const expectedHash = NodeCrypto.createHash("sha256").update("sap-login-1").digest("hex");
    expect(nativeStore.entries.has(`sap-ade.${expectedHash}`)).toBe(true);

    expect(await store.delete("sap-login-1")).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBeNull();
    expect(nativeStore.entries.size).toBe(0);
  });

  it("treats deleting a missing secret as success and reports removal failures", async () => {
    const okStore = createSapAdeSecretStore({ serverSecretStore: makeNativeStore() });
    expect(await okStore.get("sap-login-missing")).toBeNull();
    expect(await okStore.delete("sap-login-missing")).toEqual({ ok: true });

    const failingStore = createSapAdeSecretStore({
      serverSecretStore: makeNativeStore({ failRemove: true }),
    });
    expect(await failingStore.delete("sap-login-fail")).toEqual({
      ok: false,
      error: "Could not remove the SAP ADE secret.",
    });
  });

  it("resolves t3-secret:<name> references directly from T3Code ServerSecretStore without duplicating plaintext", async () => {
    const nativeStore = makeNativeStore({
      initial: { "sap-prd-pass": "super-secret-prd-pass" },
    });
    const store = createSapAdeSecretStore({ serverSecretStore: nativeStore });

    expect(await store.get("t3-secret:sap-prd-pass")).toBe("super-secret-prd-pass");

    const credential = JSON.stringify({ user: "PRD_USER", password: "t3-secret:sap-prd-pass" });
    expect(await store.set("sap-login-prd", credential)).toEqual({ ok: true });

    // Stored bytes must keep the reference, never the resolved plaintext password.
    const storedKey = `sap-ade.${NodeCrypto.createHash("sha256").update("sap-login-prd").digest("hex")}`;
    const storedRaw = Buffer.from(nativeStore.entries.get(storedKey) ?? new Uint8Array()).toString(
      "utf8",
    );
    expect(storedRaw).toContain("t3-secret:sap-prd-pass");
    expect(storedRaw).not.toContain("super-secret-prd-pass");

    expect(await store.get("sap-login-prd")).toBe(
      JSON.stringify({ user: "PRD_USER", password: "super-secret-prd-pass" }),
    );

    // Deleting a t3-secret: key must not remove shared T3Code secrets.
    expect(await store.delete("t3-secret:sap-prd-pass")).toEqual({ ok: true });
    expect(nativeStore.entries.has("sap-prd-pass")).toBe(true);
  });

  it("rejects invalid or path-traversing t3-secret references fail-closed", async () => {
    const nativeStore = makeNativeStore();
    const store = createSapAdeSecretStore({ serverSecretStore: nativeStore });

    expect(await store.set("sap-login-bad-1", "t3-secret:../escape")).toEqual({
      ok: false,
      error: "Invalid T3Code secret reference.",
    });
    expect(
      await store.set(
        "sap-login-bad-2",
        JSON.stringify({ user: "DEV", password: "t3-secret:nested/path" }),
      ),
    ).toEqual({
      ok: false,
      error: "Invalid T3Code secret reference.",
    });
    expect(await store.get("t3-secret:../escape")).toBeNull();
  });

  it("stores op:// references as external markers in ServerSecretStore and resolves via SecretResolver", async () => {
    const nativeStore = makeNativeStore();
    const store = createSapAdeSecretStore({
      serverSecretStore: nativeStore,
      hasExternalProviders: () => true,
      resolveExternal: async (reference) =>
        reference === "op://vault/sap/password" ? "vault-password" : null,
    });

    const credential = JSON.stringify({ user: "DEVELOPER", password: "op://vault/sap/password" });
    expect(await store.set("sap-login-json", credential)).toEqual({ ok: true });

    const storedKey = `sap-ade.${NodeCrypto.createHash("sha256").update("sap-login-json").digest("hex")}`;
    const storedRaw = Buffer.from(nativeStore.entries.get(storedKey) ?? new Uint8Array()).toString(
      "utf8",
    );
    expect(storedRaw).toContain("external:op://vault/sap/password");
    expect(storedRaw).not.toContain("vault-password");

    expect(await store.get("sap-login-json")).toBe(
      JSON.stringify({ user: "DEVELOPER", password: "vault-password" }),
    );
  });

  it("fails closed when T3Code ServerSecretStore is unavailable and no external provider is configured", async () => {
    const store = createSapAdeSecretStore({
      serverSecretStore: makeNativeStore({ available: false }),
      resolveExternal: async () => null,
      hasExternalProviders: () => false,
    });

    const status = await store.protectionStatus();
    expect(status.protected).toBe(false);
    expect(status.backend).toBe("none");
    expect(status.detail).toContain("T3Code native secret storage is unavailable");
    expect(status.detail).not.toContain("keyring");

    const writeResult = await store.set("sap-login-prd", "my-sensitive-prd-password");
    expect(writeResult.ok).toBe(false);
    expect(writeResult.error).not.toContain("my-sensitive-prd-password");
    expect(await store.get("sap-login-prd")).toBeNull();
  });

  it("falls back to 1Password reporting only when an external provider is configured and still refuses literal password writes", async () => {
    const store = createSapAdeSecretStore({
      serverSecretStore: makeNativeStore({ available: false }),
      hasExternalProviders: () => true,
      resolveExternal: async (reference) =>
        reference === "op://vault/item/password" ? "resolved-secret" : null,
    });

    expect(await store.protectionStatus()).toEqual({
      protected: true,
      backend: "1password",
      detail: expect.stringContaining("SecretResolver"),
    });

    // External reference succeeds without persisting plaintext.
    expect(await store.set("sap-login-op", "op://vault/item/password")).toEqual({ ok: true });
    expect(await store.get("sap-login-op")).toBe("resolved-secret");

    // Literal password MUST still fail closed when ServerSecretStore is unavailable.
    const literalWrite = await store.set(
      "sap-login-prd-literal",
      JSON.stringify({ user: "PRD", password: "never-leak-this-password" }),
    );
    expect(literalWrite.ok).toBe(false);
    expect(literalWrite.error).not.toContain("never-leak-this-password");
  });

  it("never leaks plaintext secrets in error responses when native writes fail", async () => {
    const store = createSapAdeSecretStore({
      serverSecretStore: makeNativeStore({ failSet: true }),
    });
    const result = await store.set(
      "sap-login-error",
      JSON.stringify({ user: "ADMIN", password: "ultra-secret-value-xyz" }),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain("ultra-secret-value-xyz");
    expect(result.error).not.toContain("ADMIN");
  });
});
