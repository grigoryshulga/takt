// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";

import type { SecretProtectionStatus, SecretStorePort } from "@sap-ade/core/ports";

/** T3Code's native `ServerSecretStore` boundary (`<secretsDir>/<name>.bin`, 0o700 dir / 0o600 files). */
export interface SapAdeNativeSecretStore {
  readonly get: (name: string) => Promise<Uint8Array | null>;
  readonly set: (name: string, bytes: Uint8Array) => Promise<boolean>;
  readonly remove: (name: string) => Promise<boolean>;
  readonly isAvailable?: () => Promise<boolean>;
}

export interface SapAdeSecretStoreOptions {
  /** T3Code's native `ServerSecretStore` adapter (primary secret backend). */
  readonly serverSecretStore?: SapAdeNativeSecretStore | null;
  /** Resolves a `SecretReference` or `op://` URI through T3Code's `SecretResolver`. */
  readonly resolveExternal?: ((reference: string) => Promise<string | null>) | null;
  /** Reports whether T3Code has at least one configured external secret provider. */
  readonly hasExternalProviders?: () => boolean | Promise<boolean>;
  readonly externalReferencePrefixes?: readonly string[];
}

const EXTERNAL_MARKER = "external:";
const T3_SECRET_PREFIX = "t3-secret:";
const DEFAULT_EXTERNAL_PREFIXES = ["op://", "secret://", "onepassword://"];
const CREDENTIAL_SECRET_FIELDS = ["password", "secret"] as const;

const NATIVE_STORE_DETAIL = "Stored in T3Code native secret storage (ServerSecretStore).";
const EXTERNAL_STORE_DETAIL = "Resolved through T3Code SecretResolver.";
const UNAVAILABLE_DETAIL =
  "T3Code native secret storage is unavailable. Verify <stateDir>/secrets permissions or configure a T3Code secret provider.";

const hashKey = (key: string): string => NodeCrypto.createHash("sha256").update(key).digest("hex");

const isSafeSecretName = (name: string): boolean =>
  name.length > 0 && !/[/\\\0]/.test(name) && name !== "." && name !== "..";

const parseT3SecretReference = (value: string): string | null => {
  if (!value.startsWith(T3_SECRET_PREFIX)) return null;
  const name = value.slice(T3_SECRET_PREFIX.length).trim();
  return isSafeSecretName(name) ? name : null;
};

const parseCredentialObject = (value: string): Record<string, unknown> | null => {
  if (!value.trimStart().startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * Stores SAP ADE credentials directly in T3Code's native `ServerSecretStore` (`0o700` dir / `0o600`
 * atomic files) and resolves `op://` / `t3-secret:` references without persisting resolved plaintext.
 * Fails closed whenever the underlying T3Code secret store is unavailable.
 */
export function createSapAdeSecretStore(options: SapAdeSecretStoreOptions = {}): SecretStorePort {
  const nativeStore = options.serverSecretStore ?? null;
  const externalPrefixes = options.externalReferencePrefixes ?? DEFAULT_EXTERNAL_PREFIXES;
  const memoryReferences = new Map<string, string>();

  const secretName = (key: string): string => `sap-ade.${hashKey(key)}`;

  const isExternalReference = (value: string): boolean =>
    externalPrefixes.some((prefix) => value.startsWith(prefix));

  const isNativeAvailable = async (): Promise<boolean> => {
    if (nativeStore === null) return false;
    if (nativeStore.isAvailable === undefined) return true;
    try {
      return (await nativeStore.isAvailable()) === true;
    } catch {
      return false;
    }
  };

  const hasExternal = async (): Promise<boolean> => {
    if (options.resolveExternal === undefined || options.resolveExternal === null) return false;
    if (options.hasExternalProviders === undefined) return true;
    try {
      return (await options.hasExternalProviders()) === true;
    } catch {
      return false;
    }
  };

  const resolveReference = async (reference: string): Promise<string | null> => {
    if (options.resolveExternal === undefined || options.resolveExternal === null) return null;
    try {
      const resolved = await options.resolveExternal(reference);
      return resolved !== null && resolved !== "" ? resolved : null;
    } catch {
      return null;
    }
  };

  const readNativeByName = async (name: string): Promise<string | null> => {
    if (!isSafeSecretName(name) || nativeStore === null || !(await isNativeAvailable())) {
      return null;
    }
    try {
      const bytes = await nativeStore.get(name);
      if (bytes === null || bytes.byteLength === 0) return null;
      return Buffer.from(bytes).toString("utf8");
    } catch {
      return null;
    }
  };

  const readStored = async (key: string): Promise<string | null> => {
    const nativeValue = await readNativeByName(secretName(key));
    if (nativeValue !== null) return nativeValue;
    const reference = memoryReferences.get(key);
    if (reference !== undefined) return reference;
    return null;
  };

  const writeNative = async (
    key: string,
    value: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (nativeStore === null || !(await isNativeAvailable())) {
      return { ok: false, error: UNAVAILABLE_DETAIL };
    }
    try {
      const ok = await nativeStore.set(secretName(key), Buffer.from(value, "utf8"));
      return ok
        ? { ok: true }
        : { ok: false, error: "Could not store the SAP ADE secret in T3Code secret storage." };
    } catch {
      return { ok: false, error: "Could not store the SAP ADE secret in T3Code secret storage." };
    }
  };

  const validateAndEncode = (
    value: string,
  ):
    | { readonly ok: true; readonly storedValue: string; readonly keepsExternalReference: boolean }
    | { readonly ok: false; readonly error: string } => {
    if (value.startsWith(T3_SECRET_PREFIX)) {
      const name = parseT3SecretReference(value);
      return name === null
        ? { ok: false, error: "Invalid T3Code secret reference." }
        : { ok: true, storedValue: `${T3_SECRET_PREFIX}${name}`, keepsExternalReference: false };
    }
    if (isExternalReference(value)) {
      return {
        ok: true,
        storedValue: `${EXTERNAL_MARKER}${value}`,
        keepsExternalReference: true,
      };
    }
    const credential = parseCredentialObject(value);
    if (credential === null) {
      return { ok: true, storedValue: value, keepsExternalReference: false };
    }
    let encoded: Record<string, unknown> | null = null;
    let hasExternalField = false;
    for (const field of CREDENTIAL_SECRET_FIELDS) {
      const candidate = credential[field];
      if (typeof candidate !== "string") continue;
      if (candidate.startsWith(T3_SECRET_PREFIX)) {
        const name = parseT3SecretReference(candidate);
        if (name === null) return { ok: false, error: "Invalid T3Code secret reference." };
        encoded ??= { ...credential };
        encoded[field] = `${T3_SECRET_PREFIX}${name}`;
      } else if (isExternalReference(candidate)) {
        encoded ??= { ...credential };
        encoded[field] = `${EXTERNAL_MARKER}${candidate}`;
        hasExternalField = true;
      }
    }
    return {
      ok: true,
      storedValue: encoded === null ? value : JSON.stringify(encoded),
      keepsExternalReference: hasExternalField,
    };
  };

  const decodeField = async (candidate: string): Promise<string | null> => {
    if (candidate.startsWith(EXTERNAL_MARKER)) {
      return resolveReference(candidate.slice(EXTERNAL_MARKER.length));
    }
    if (candidate.startsWith(T3_SECRET_PREFIX)) {
      const name = parseT3SecretReference(candidate);
      return name === null ? null : readNativeByName(name);
    }
    return candidate;
  };

  const decodeStored = async (stored: string): Promise<string | null> => {
    if (stored.startsWith(EXTERNAL_MARKER) || stored.startsWith(T3_SECRET_PREFIX)) {
      return decodeField(stored);
    }
    const credential = parseCredentialObject(stored);
    if (credential === null) return stored;
    let decoded: Record<string, unknown> | null = null;
    for (const field of CREDENTIAL_SECRET_FIELDS) {
      const candidate = credential[field];
      if (
        typeof candidate === "string" &&
        (candidate.startsWith(EXTERNAL_MARKER) || candidate.startsWith(T3_SECRET_PREFIX))
      ) {
        const resolved = await decodeField(candidate);
        if (resolved === null) return null;
        decoded ??= { ...credential };
        decoded[field] = resolved;
      }
    }
    return decoded === null ? stored : JSON.stringify(decoded);
  };

  return {
    async protectionStatus(): Promise<SecretProtectionStatus> {
      if (await isNativeAvailable()) {
        return { protected: true, backend: "safeStorage", detail: NATIVE_STORE_DETAIL };
      }
      if (await hasExternal()) {
        return { protected: true, backend: "1password", detail: EXTERNAL_STORE_DETAIL };
      }
      return { protected: false, backend: "none", detail: UNAVAILABLE_DETAIL };
    },

    async get(key: string): Promise<string | null> {
      if (key.startsWith(T3_SECRET_PREFIX)) {
        const name = parseT3SecretReference(key);
        return name === null ? null : readNativeByName(name);
      }
      const stored = await readStored(key);
      return stored === null ? null : decodeStored(stored);
    },

    async set(key: string, value: string): Promise<{ ok: boolean; error?: string }> {
      const encoded = validateAndEncode(value);
      if (!encoded.ok) return { ok: false, error: encoded.error };
      if (encoded.keepsExternalReference) {
        const stored = await writeNative(key, encoded.storedValue);
        if (stored.ok) {
          memoryReferences.delete(key);
          return { ok: true };
        }
        if (await hasExternal()) {
          memoryReferences.set(key, encoded.storedValue);
          return { ok: true };
        }
        return stored;
      }
      const stored = await writeNative(key, encoded.storedValue);
      if (stored.ok) memoryReferences.delete(key);
      return stored;
    },

    async delete(key: string): Promise<{ ok: boolean; error?: string }> {
      memoryReferences.delete(key);
      if (key.startsWith(T3_SECRET_PREFIX)) {
        // Never remove a shared T3Code secret entry owned outside SAP ADE.
        return { ok: true };
      }
      if (nativeStore === null) return { ok: true };
      try {
        const ok = await nativeStore.remove(secretName(key));
        return ok ? { ok: true } : { ok: false, error: "Could not remove the SAP ADE secret." };
      } catch {
        return { ok: false, error: "Could not remove the SAP ADE secret." };
      }
    },
  };
}
