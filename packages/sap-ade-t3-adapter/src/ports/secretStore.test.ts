import { describe, expect, it } from "vite-plus/test";
import { createSapAdeSecretStore } from "./secretStore.ts";

describe("secretStore", () => {
  it("roundtrips native ServerSecretStore secrets, resolves external & t3-secret refs, and fails closed when unavailable", async () => {
    const map = new Map<string, Uint8Array>();
    const store = createSapAdeSecretStore({
      serverSecretStore: {
        get: async (n) => map.get(n) ?? null,
        set: async (n, b) => {
          map.set(n, b);
          return true;
        },
        remove: async (n) => map.delete(n),
        isAvailable: async () => true,
      },
      resolveExternal: async (ref) => (ref === "op://vault/sap/pass" ? "resolved-pw" : null),
      hasExternalProviders: () => true,
    });

    expect(await store.protectionStatus()).toMatchObject({
      protected: true,
      backend: "safeStorage",
    });
    expect(
      await store.set("p1", JSON.stringify({ user: "DEV", password: "op://vault/sap/pass" })),
    ).toEqual({ ok: true });
    expect(await store.get("p1")).toBe(JSON.stringify({ user: "DEV", password: "resolved-pw" }));
    expect(await store.delete("p1")).toEqual({ ok: true });
    expect(await store.get("p1")).toBeNull();

    map.set("shared-key", Buffer.from("shared-val", "utf8"));
    expect(await store.get("t3-secret:shared-key")).toBe("shared-val");
    expect(await store.set("bad", "t3-secret:../escape")).toMatchObject({ ok: false });

    const closed = createSapAdeSecretStore({ serverSecretStore: null, resolveExternal: null });
    expect(await closed.protectionStatus()).toMatchObject({ protected: false, backend: "none" });
    expect(await closed.set("k", "v")).toMatchObject({ ok: false });
  });
});
