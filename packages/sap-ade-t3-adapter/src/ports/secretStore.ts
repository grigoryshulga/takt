// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";

import type { SecretProtectionStatus, SecretStorePort } from "@sap-ade/core/ports";

/** One `@napi-rs/keyring` entry; the real API is `new AsyncEntry(service, account)`. */
export interface SapAdeKeyringEntry {
  getPassword(): Promise<string | undefined>;
  setPassword(value: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

/** The subset of `@napi-rs/keyring` the OS keyring tier needs. */
export interface SapAdeKeyringModule {
  readonly AsyncEntry: new (service: string, account: string) => SapAdeKeyringEntry;
}

/** The subset of `ServerSecretStore` the 0o600 fallback needs. */
export interface SapAdeFileSecretStore {
  readonly get: (name: string) => Promise<Uint8Array | null>;
  readonly set: (name: string, bytes: Uint8Array) => Promise<boolean>;
  readonly remove: (name: string) => Promise<boolean>;
}

export interface SapAdeSecretStoreOptions {
  readonly serviceName?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly keyringLoader?: () => Promise<SapAdeKeyringModule | null>;
  readonly fileStore?: SapAdeFileSecretStore | null;
  readonly allowUnprotectedFileSecrets?: () => boolean | Promise<boolean>;
  /** Resolves a `SecretReference` or `op://` URI through the host secret resolver. */
  readonly resolveExternal?: ((reference: string) => Promise<string | null>) | null;
  readonly externalReferencePrefixes?: readonly string[];
}

export const SAP_ADE_KEYRING_SERVICE = "t3code-sap-ade";
const EXTERNAL_MARKER = "external:";
const DEFAULT_EXTERNAL_PREFIXES = ["op://", "secret://", "onepassword://"];
const CREDENTIAL_SECRET_FIELDS = ["password", "secret"] as const;

const loadKeyringModule = async (): Promise<SapAdeKeyringModule | null> => {
  try {
    const imported = (await import("@napi-rs/keyring")) as Partial<SapAdeKeyringModule>;
    return typeof imported.AsyncEntry === "function" ? (imported as SapAdeKeyringModule) : null;
  } catch {
    return null;
  }
};

const unavailableDetail =
  "System keyring unavailable. Unlock the OS keyring, use credential files, or explicitly enable 0600 server file storage for non-PRD profiles.";

const hashKey = (key: string): string => NodeCrypto.createHash("sha256").update(key).digest("hex");

const isMissingCredential = (error: unknown): boolean =>
  /no (matching )?entry|not found|noentry/i.test(
    String((error as { message?: unknown } | null | undefined)?.message ?? ""),
  );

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
 * Resolves SAP credentials through the OS keyring first, then an external secret provider, and
 * only with an explicit opt-in through the host's 0o600 server secret file. Values never pass
 * through logs, and an external reference is stored as a marker, never as the secret itself.
 */
export function createSapAdeSecretStore(options: SapAdeSecretStoreOptions = {}): SecretStorePort {
  const serviceName = options.serviceName ?? SAP_ADE_KEYRING_SERVICE;
  const platform = options.platform;
  const env = options.env ?? {};
  const externalPrefixes = options.externalReferencePrefixes ?? DEFAULT_EXTERNAL_PREFIXES;
  const memoryReferences = new Map<string, string>();
  let keyringPromise: Promise<SapAdeKeyringModule | null> | undefined;

  const keyring = (): Promise<SapAdeKeyringModule | null> => {
    if (platform === "linux" && env.DBUS_SESSION_BUS_ADDRESS === undefined) {
      return Promise.resolve(null);
    }
    keyringPromise ??= (options.keyringLoader ?? loadKeyringModule)();
    return keyringPromise;
  };

  const isExternalReference = (value: string): boolean =>
    externalPrefixes.some((prefix) => value.startsWith(prefix));

  const resolveReference = async (reference: string): Promise<string | null> =>
    options.resolveExternal === undefined || options.resolveExternal === null
      ? null
      : options.resolveExternal(reference);

  const allowFile = async (): Promise<boolean> =>
    (await options.allowUnprotectedFileSecrets?.()) === true;

  const fileStore = options.fileStore ?? null;
  const fileKey = (key: string): string => `sap-ade.${hashKey(key)}`;

  const readStored = async (key: string): Promise<string | null> => {
    const store = await keyring();
    if (store !== null) {
      try {
        const value = await new store.AsyncEntry(serviceName, key).getPassword();
        if (typeof value === "string") return value;
      } catch (error) {
        if (isMissingCredential(error)) {
          // A missing keyring item falls through to the other tiers.
        }
      }
    }
    const reference = memoryReferences.get(key);
    if (reference !== undefined) return reference;
    if (fileStore !== null && (await allowFile())) {
      const bytes = await fileStore.get(fileKey(key));
      if (bytes !== null) return Buffer.from(bytes).toString("utf8");
    }
    return null;
  };

  const writeStored = async (
    key: string,
    value: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const store = await keyring();
    if (store !== null) {
      try {
        await new store.AsyncEntry(serviceName, key).setPassword(value);
        return { ok: true };
      } catch {
        // Fall through to the explicitly allowed file fallback.
      }
    }
    if (fileStore !== null && (await allowFile())) {
      const ok = await fileStore.set(fileKey(key), Buffer.from(value, "utf8"));
      return ok ? { ok: true } : { ok: false, error: "Could not write the SAP ADE secret file." };
    }
    return { ok: false, error: unavailableDetail };
  };

  /** Keeps only a reference on disk when the value is a JSON credential with an `op://` field. */
  const encodeForStorage = (value: string): string => {
    if (isExternalReference(value)) return `${EXTERNAL_MARKER}${value}`;
    const credential = parseCredentialObject(value);
    if (credential === null) return value;
    let encoded: Record<string, unknown> | null = null;
    for (const field of CREDENTIAL_SECRET_FIELDS) {
      const candidate = credential[field];
      if (typeof candidate === "string" && isExternalReference(candidate)) {
        encoded ??= { ...credential };
        encoded[field] = `${EXTERNAL_MARKER}${candidate}`;
      }
    }
    return encoded === null ? value : JSON.stringify(encoded);
  };

  const decodeStored = async (stored: string): Promise<string | null> => {
    if (stored.startsWith(EXTERNAL_MARKER)) {
      return resolveReference(stored.slice(EXTERNAL_MARKER.length));
    }
    const credential = parseCredentialObject(stored);
    if (credential === null) return stored;
    let decoded: Record<string, unknown> | null = null;
    for (const field of CREDENTIAL_SECRET_FIELDS) {
      const candidate = credential[field];
      if (typeof candidate === "string" && candidate.startsWith(EXTERNAL_MARKER)) {
        const resolved = await resolveReference(candidate.slice(EXTERNAL_MARKER.length));
        if (resolved === null) return null;
        decoded ??= { ...credential };
        decoded[field] = resolved;
      }
    }
    return decoded === null ? stored : JSON.stringify(decoded);
  };

  return {
    async protectionStatus(): Promise<SecretProtectionStatus> {
      if ((await keyring()) !== null) return { protected: true, backend: "keychain" };
      if (fileStore !== null && (await allowFile())) {
        return { protected: true, backend: "file-0600" };
      }
      if (options.resolveExternal !== null && options.resolveExternal !== undefined) {
        return { protected: true, backend: "1password" };
      }
      return { protected: false, backend: "none", detail: unavailableDetail };
    },

    async get(key: string): Promise<string | null> {
      const stored = await readStored(key);
      return stored === null ? null : decodeStored(stored);
    },

    async set(key: string, value: string): Promise<{ ok: boolean; error?: string }> {
      const storedValue = encodeForStorage(value);
      const credential = parseCredentialObject(storedValue);
      const keepsExternalReference =
        storedValue.startsWith(EXTERNAL_MARKER) ||
        (credential !== null &&
          CREDENTIAL_SECRET_FIELDS.some((field) => {
            const candidate = credential[field];
            return typeof candidate === "string" && candidate.startsWith(EXTERNAL_MARKER);
          }));
      if (keepsExternalReference) {
        memoryReferences.set(key, storedValue);
        const stored = await writeStored(key, storedValue);
        if (stored.ok) return { ok: true };
        return options.resolveExternal !== null && options.resolveExternal !== undefined
          ? { ok: true }
          : stored;
      }
      return writeStored(key, storedValue);
    },

    async delete(key: string): Promise<{ ok: boolean; error?: string }> {
      memoryReferences.delete(key);
      let ok = true;
      const store = await keyring();
      if (store !== null) {
        try {
          await new store.AsyncEntry(serviceName, key).deleteCredential();
        } catch (error) {
          if (!isMissingCredential(error)) ok = false;
        }
      }
      if (fileStore !== null) {
        try {
          // A missing file is already the desired state; only I/O errors fail the delete.
          await fileStore.remove(fileKey(key));
        } catch {
          ok = false;
        }
      }
      return ok ? { ok: true } : { ok: false, error: "Could not remove the SAP ADE secret." };
    },
  };
}
