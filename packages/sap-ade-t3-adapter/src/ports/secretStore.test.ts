import { describe, expect, it } from "@effect/vitest";

import { createSapAdeSecretStore } from "./secretStore.ts";
import type {
  SapAdeFileSecretStore,
  SapAdeKeyringEntry,
  SapAdeKeyringModule,
} from "./secretStore.ts";

const makeKeyring = (): SapAdeKeyringModule => {
  const values = new Map<string, string>();
  class AsyncEntry implements SapAdeKeyringEntry {
    private readonly service: string;
    private readonly account: string;
    constructor(service: string, account: string) {
      this.service = service;
      this.account = account;
    }
    async getPassword(): Promise<string | undefined> {
      return values.get(`${this.service}:${this.account}`);
    }
    async setPassword(value: string): Promise<void> {
      values.set(`${this.service}:${this.account}`, value);
    }
    async deleteCredential(): Promise<boolean> {
      return values.delete(`${this.service}:${this.account}`);
    }
  }
  return { AsyncEntry };
};

const makeFileStore = (): SapAdeFileSecretStore => {
  const values = new Map<string, Uint8Array>();
  return {
    get: async (name) => values.get(name) ?? null,
    set: async (name, bytes) => {
      values.set(name, bytes);
      return true;
    },
    remove: async (name) => values.delete(name),
  };
};

const withKeyring = (keyring: SapAdeKeyringModule, overrides: Record<string, unknown> = {}) =>
  createSapAdeSecretStore({
    platform: "linux",
    env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
    keyringLoader: async () => keyring,
    ...overrides,
  });

describe("SAP ADE secret store port", () => {
  it("matches the real @napi-rs/keyring AsyncEntry constructor shape", async () => {
    const keyring = await import("@napi-rs/keyring").catch(() => null);
    if (keyring === null) return;
    expect(typeof keyring.AsyncEntry).toBe("function");
    const entry = new keyring.AsyncEntry("t3code-sap-ade-test", "shape-probe");
    expect(typeof entry.getPassword).toBe("function");
    expect(typeof entry.setPassword).toBe("function");
    expect(typeof entry.deleteCredential).toBe("function");
  });

  it("uses AsyncEntry on the OS keyring first", async () => {
    const store = withKeyring(makeKeyring());
    expect(await store.protectionStatus()).toEqual({ protected: true, backend: "keychain" });
    expect(await store.set("sap-login-1", "secret-value")).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBe("secret-value");
    expect(await store.delete("sap-login-1")).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBeNull();
  });

  it("treats a missing keyring entry as null and a missing delete as success", async () => {
    class MissingEntry implements SapAdeKeyringEntry {
      async getPassword(): Promise<string | undefined> {
        throw new Error("No matching entry");
      }
      async setPassword(): Promise<void> {
        throw new Error("No matching entry");
      }
      async deleteCredential(): Promise<boolean> {
        throw new Error("No matching entry");
      }
    }
    const store = withKeyring(
      { AsyncEntry: MissingEntry },
      { fileStore: null, allowUnprotectedFileSecrets: () => false },
    );
    expect(await store.get("sap-login-missing")).toBeNull();
    expect(await store.delete("sap-login-missing")).toEqual({ ok: true });
  });

  it("deletes keyring-only credentials without failing when the file is absent", async () => {
    const fileStore = makeFileStore();
    const store = withKeyring(makeKeyring(), { fileStore });
    await store.set("sap-login-keyring", "secret-value");
    expect(await store.delete("sap-login-keyring")).toEqual({ ok: true });
  });

  it("refuses unencrypted file storage unless explicitly allowed", async () => {
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      fileStore: makeFileStore(),
      allowUnprotectedFileSecrets: () => false,
    });
    const status = await store.protectionStatus();
    expect(status.protected).toBe(false);
    expect(status.backend).toBe("none");
    expect(status.detail).toContain("System keyring unavailable");
    expect((await store.set("sap-login-2", "secret-value")).ok).toBe(false);
  });

  it("does not report file-0600 protection when no file store is wired", async () => {
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      fileStore: null,
      allowUnprotectedFileSecrets: () => true,
    });
    expect(await store.protectionStatus()).toEqual(
      expect.objectContaining({ protected: false, backend: "none" }),
    );
  });

  it("uses the 0o600 file fallback when the user opts in", async () => {
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      fileStore: makeFileStore(),
      allowUnprotectedFileSecrets: () => true,
    });
    expect(await store.protectionStatus()).toEqual({ protected: true, backend: "file-0600" });
    expect(await store.set("sap-login-3", "secret-value")).toEqual({ ok: true });
    expect(await store.get("sap-login-3")).toBe("secret-value");
    expect(await store.delete("sap-login-3")).toEqual({ ok: true });
  });

  it("keeps an external reference as a marker and resolves it on read", async () => {
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      allowUnprotectedFileSecrets: () => false,
      resolveExternal: async (reference) =>
        reference === "op://vault/item/password" ? "resolved-secret" : null,
    });
    expect(await store.protectionStatus()).toEqual({ protected: true, backend: "1password" });
    expect(await store.set("sap-login-4", "op://vault/item/password")).toEqual({ ok: true });
    expect(await store.get("sap-login-4")).toBe("resolved-secret");
  });

  it("resolves an op:// password inside a JSON credential snapshot", async () => {
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      allowUnprotectedFileSecrets: () => false,
      resolveExternal: async (reference) =>
        reference === "op://vault/sap/password" ? "vault-password" : null,
    });
    const credential = JSON.stringify({ user: "DEVELOPER", password: "op://vault/sap/password" });
    expect(await store.set("sap-login-json", credential)).toEqual({ ok: true });
    expect(await store.get("sap-login-json")).toBe(
      JSON.stringify({ user: "DEVELOPER", password: "vault-password" }),
    );
  });

  it("never calls a keyring on headless Linux without a session bus", async () => {
    let loaded = false;
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      keyringLoader: async () => {
        loaded = true;
        return makeKeyring();
      },
    });
    expect(await store.protectionStatus()).toEqual(
      expect.objectContaining({ protected: false, backend: "none" }),
    );
    expect(loaded).toBe(false);
  });
});
