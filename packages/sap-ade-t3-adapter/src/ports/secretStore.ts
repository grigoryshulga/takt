// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import type { SecretProtectionStatus, SecretStorePort } from "@sap-ade/core/ports";

export interface SapAdeNativeSecretStore {
  readonly get: (name: string) => Promise<Uint8Array | null>;
  readonly set: (name: string, bytes: Uint8Array) => Promise<boolean>;
  readonly remove: (name: string) => Promise<boolean>;
  readonly isAvailable?: () => Promise<boolean>;
}

export interface SapAdeSecretStoreOptions {
  readonly serverSecretStore?: SapAdeNativeSecretStore | null;
  readonly resolveExternal?: ((reference: string) => Promise<string | null>) | null;
  readonly hasExternalProviders?: () => boolean | Promise<boolean>;
  readonly externalReferencePrefixes?: readonly string[];
}

const EXTERNAL_MARKER = "external:";
const T3_SECRET_PREFIX = "t3-secret:";
const DEFAULT_EXTERNAL_PREFIXES = ["op://", "secret://", "onepassword://"];
const SECRET_FIELDS = ["password", "secret"] as const;
const UNAVAILABLE_DETAIL =
  "T3Code native secret storage is unavailable. Verify <stateDir>/secrets permissions or configure a T3Code secret provider.";

const isSafeName = (n: string) => n.length > 0 && !/[/\\\0]/.test(n) && n !== "." && n !== "..";
const parseT3Ref = (v: string): string | null =>
  v.startsWith(T3_SECRET_PREFIX) && isSafeName(v.slice(T3_SECRET_PREFIX.length).trim())
    ? v.slice(T3_SECRET_PREFIX.length).trim()
    : null;
const parseObj = (v: string): Record<string, unknown> | null => {
  if (!v.trimStart().startsWith("{")) return null;
  try {
    const p: unknown = JSON.parse(v);
    return typeof p === "object" && p !== null && !Array.isArray(p)
      ? (p as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export function createSapAdeSecretStore(options: SapAdeSecretStoreOptions = {}): SecretStorePort {
  const native = options.serverSecretStore ?? null;
  const prefixes = options.externalReferencePrefixes ?? DEFAULT_EXTERNAL_PREFIXES;
  const memRefs = new Map<string, string>();
  const secretName = (k: string) =>
    `sap-ade.${NodeCrypto.createHash("sha256").update(k).digest("hex")}`;
  const isExt = (v: string) => prefixes.some((p) => v.startsWith(p));
  const nativeOk = async () =>
    native !== null &&
    (native.isAvailable ? Boolean(await native.isAvailable().catch(() => false)) : true);
  const extOk = async () =>
    Boolean(options.resolveExternal) &&
    (options.hasExternalProviders
      ? Boolean(await Promise.resolve(options.hasExternalProviders()).catch(() => false))
      : true);

  const readNative = async (name: string): Promise<string | null> => {
    if (!isSafeName(name) || !native || !(await nativeOk())) return null;
    try {
      const bytes = await native.get(name);
      return bytes && bytes.byteLength > 0 ? Buffer.from(bytes).toString("utf8") : null;
    } catch {
      return null;
    }
  };

  const writeNative = async (
    key: string,
    value: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!native || !(await nativeOk())) return { ok: false, error: UNAVAILABLE_DETAIL };
    try {
      return (await native.set(secretName(key), Buffer.from(value, "utf8")))
        ? { ok: true }
        : { ok: false, error: "Could not store the SAP ADE secret in T3Code secret storage." };
    } catch {
      return { ok: false, error: "Could not store the SAP ADE secret in T3Code secret storage." };
    }
  };

  const decodeVal = async (v: string): Promise<string | null> => {
    if (v.startsWith(EXTERNAL_MARKER)) {
      const r = await options.resolveExternal?.(v.slice(EXTERNAL_MARKER.length)).catch(() => null);
      return r ? r : null;
    }
    if (v.startsWith(T3_SECRET_PREFIX)) {
      const n = parseT3Ref(v);
      return n ? readNative(n) : null;
    }
    return v;
  };

  return {
    async protectionStatus(): Promise<SecretProtectionStatus> {
      if (await nativeOk())
        return {
          protected: true,
          backend: "safeStorage",
          detail: "Stored in T3Code native secret storage (ServerSecretStore).",
        };
      if (await extOk())
        return {
          protected: true,
          backend: "1password",
          detail: "Resolved through T3Code SecretResolver.",
        };
      return { protected: false, backend: "none", detail: UNAVAILABLE_DETAIL };
    },
    async get(key) {
      if (key.startsWith(T3_SECRET_PREFIX)) {
        const n = parseT3Ref(key);
        return n ? readNative(n) : null;
      }
      const stored = (await readNative(secretName(key))) ?? memRefs.get(key) ?? null;
      if (stored === null) return null;
      if (stored.startsWith(EXTERNAL_MARKER) || stored.startsWith(T3_SECRET_PREFIX))
        return decodeVal(stored);
      const obj = parseObj(stored);
      if (!obj) return stored;
      let decoded: Record<string, unknown> | null = null;
      for (const f of SECRET_FIELDS) {
        const c = obj[f];
        if (
          typeof c === "string" &&
          (c.startsWith(EXTERNAL_MARKER) || c.startsWith(T3_SECRET_PREFIX))
        ) {
          const r = await decodeVal(c);
          if (r === null) return null;
          decoded ??= { ...obj };
          decoded[f] = r;
        }
      }
      return decoded ? JSON.stringify(decoded) : stored;
    },
    async set(key, value) {
      let storedValue = value;
      let keepsExternal = false;
      if (value.startsWith(T3_SECRET_PREFIX)) {
        const n = parseT3Ref(value);
        if (!n) return { ok: false, error: "Invalid T3Code secret reference." };
        storedValue = `${T3_SECRET_PREFIX}${n}`;
      } else if (isExt(value)) {
        storedValue = `${EXTERNAL_MARKER}${value}`;
        keepsExternal = true;
      } else {
        const obj = parseObj(value);
        if (obj) {
          let enc: Record<string, unknown> | null = null;
          for (const f of SECRET_FIELDS) {
            const c = obj[f];
            if (typeof c !== "string") continue;
            if (c.startsWith(T3_SECRET_PREFIX)) {
              const n = parseT3Ref(c);
              if (!n) return { ok: false, error: "Invalid T3Code secret reference." };
              enc ??= { ...obj };
              enc[f] = `${T3_SECRET_PREFIX}${n}`;
            } else if (isExt(c)) {
              enc ??= { ...obj };
              enc[f] = `${EXTERNAL_MARKER}${c}`;
              keepsExternal = true;
            }
          }
          if (enc) storedValue = JSON.stringify(enc);
        }
      }
      const res = await writeNative(key, storedValue);
      if (res.ok) {
        memRefs.delete(key);
        return res;
      }
      if (keepsExternal && (await extOk())) {
        memRefs.set(key, storedValue);
        return { ok: true };
      }
      return res;
    },
    async delete(key) {
      memRefs.delete(key);
      if (key.startsWith(T3_SECRET_PREFIX) || !native) return { ok: true };
      try {
        return (await native.remove(secretName(key)))
          ? { ok: true }
          : { ok: false, error: "Could not remove the SAP ADE secret." };
      } catch {
        return { ok: false, error: "Could not remove the SAP ADE secret." };
      }
    },
  };
}
