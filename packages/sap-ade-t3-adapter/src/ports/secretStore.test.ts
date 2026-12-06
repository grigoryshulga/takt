import { describe, expect, it } from "@effect/vitest";

import { createSapAdeSecretStore } from "./secretStore.ts";
import type { SapAdeFileSecretStore, SapAdeKeyring } from "./secretStore.ts";

const makeKeyring = (): SapAdeKeyring => {
  const values = new Map<string, string>();
  return {
    getPassword: async (service, account) => values.get(`${service}:${account}`) ?? null,
    setPassword: async (service, account, value) => {
      values.set(`${service}:${account}`, value);
    },
    deletePassword: async (service, account) => values.delete(`${service}:${account}`),
  };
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

describe("SAP ADE secret store port", () => {
  it("uses the OS keyring first", async () => {
    const keyring = makeKeyring();
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
      keyringLoader: async () => keyring,
    });
    expect(await store.protectionStatus()).toEqual({ protected: true, backend: "keychain" });
    expect(await store.set("sap-login-1", "secret-value")).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBe("secret-value");
    expect(await store.delete("sap-login-1")).toEqual({ ok: true });
    expect(await store.get("sap-login-1")).toBeNull();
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
    const result = await store.set("sap-login-2", "secret-value");
    expect(result.ok).toBe(false);
  });

  it("uses the 0o600 file fallback when the user opts in", async () => {
    const fileStore = makeFileStore();
    const store = createSapAdeSecretStore({
      platform: "linux",
      env: {},
      fileStore,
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
