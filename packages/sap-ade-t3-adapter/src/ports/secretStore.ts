// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";

import type { SecretProtectionStatus, SecretStorePort } from "@sap-ade/core/ports";

/** The keytar-compatible surface `@napi-rs/keyring` exposes. */
export interface SapAdeKeyring {
  readonly getPassword: (service: string, account: string) => Promise<string | null>;
  readonly setPassword: (service: string, account: string, value: string) => Promise<void>;
  readonly deletePassword: (service: string, account: string) => Promise<boolean>;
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
  readonly keyringLoader?: () => Promise<SapAdeKeyring | null>;
  readonly fileStore?: SapAdeFileSecretStore | null;
  readonly allowUnprotectedFileSecrets?: () => boolean | Promise<boolean>;
  /** Resolves a `SecretReference` or `op://` URI through the host secret resolver. */
  readonly resolveExternal?: ((reference: string) => Promise<string | null>) | null;
  readonly externalReferencePrefixes?: readonly string[];
}

export const SAP_ADE_KEYRING_SERVICE = "t3code-sap-ade";
const EXTERNAL_MARKER = "external:";
const DEFAULT_EXTERNAL_PREFIXES = ["op://", "secret://", "onepassword://"];

const loadKeyringModule = async (): Promise<SapAdeKeyring | null> => {
  try {
    const imported = (await import("@napi-rs/keyring")) as Partial<SapAdeKeyring>;
    if (
      typeof imported.getPassword !== "function" ||
      typeof imported.setPassword !== "function" ||
      typeof imported.deletePassword !== "function"
    ) {
      return null;
    }
    return imported as SapAdeKeyring;
  } catch {
    return null;
  }
};

const unavailableDetail =
  "System keyring unavailable. Unlock the OS keyring, use credential files, or explicitly enable 0600 server file storage for non-PRD profiles.";

const hashKey = (key: string): string => NodeCrypto.createHash("sha256").update(key).digest("hex");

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
  let keyringPromise: Promise<SapAdeKeyring | null> | undefined;

  const keyring = (): Promise<SapAdeKeyring | null> => {
    if (platform === "linux" && env.DBUS_SESSION_BUS_ADDRESS === undefined) {
      return Promise.resolve(null);
    }
    keyringPromise ??= (options.keyringLoader ?? loadKeyringModule)();
    return keyringPromise;
  };

  const isExternalReference = (value: string): boolean =>
    externalPrefixes.some((prefix) => value.startsWith(prefix));

  const allowFile = async (): Promise<boolean> =>
    (await options.allowUnprotectedFileSecrets?.()) === true;

  const fileKey = (key: string): string => `sap-ade.${hashKey(key)}`;

  const readStored = async (key: string): Promise<string | null> => {
    const store = await keyring();
    if (store !== null) {
      try {
        const value = await store.getPassword(serviceName, key);
        if (typeof value === "string") return value;
      } catch {
        // A locked keyring falls through to the explicit file fallback.
      }
    }
    const reference = memoryReferences.get(key);
    if (reference !== undefined) return reference;
    if (options.fileStore !== null && options.fileStore !== undefined && (await allowFile())) {
      const bytes = await options.fileStore.get(fileKey(key));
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
        await store.setPassword(serviceName, key, value);
        return { ok: true };
      } catch {
        // Fall through to the explicitly allowed file fallback.
      }
    }
    if (options.fileStore !== null && options.fileStore !== undefined && (await allowFile())) {
      const ok = await options.fileStore.set(fileKey(key), Buffer.from(value, "utf8"));
      return ok ? { ok: true } : { ok: false, error: "Could not write the SAP ADE secret file." };
    }
    return { ok: false, error: unavailableDetail };
  };

  return {
    async protectionStatus(): Promise<SecretProtectionStatus> {
      if ((await keyring()) !== null) return { protected: true, backend: "keychain" };
      if (await allowFile()) return { protected: true, backend: "file-0600" };
      if (options.resolveExternal !== null && options.resolveExternal !== undefined) {
        return { protected: true, backend: "1password" };
      }
      return { protected: false, backend: "none", detail: unavailableDetail };
    },

    async get(key: string): Promise<string | null> {
      const stored = await readStored(key);
      if (stored === null) return null;
      if (!stored.startsWith(EXTERNAL_MARKER)) return stored;
      const reference = stored.slice(EXTERNAL_MARKER.length);
      return options.resolveExternal ? await options.resolveExternal(reference) : null;
    },

    async set(key: string, value: string): Promise<{ ok: boolean; error?: string }> {
      if (isExternalReference(value)) {
        memoryReferences.set(key, `${EXTERNAL_MARKER}${value}`);
        const stored = await writeStored(key, `${EXTERNAL_MARKER}${value}`);
        if (stored.ok) return { ok: true };
        return options.resolveExternal !== null && options.resolveExternal !== undefined
          ? { ok: true }
          : stored;
      }
      return writeStored(key, value);
    },

    async delete(key: string): Promise<{ ok: boolean; error?: string }> {
      memoryReferences.delete(key);
      let ok = true;
      const store = await keyring();
      if (store !== null) {
        try {
          await store.deletePassword(serviceName, key);
        } catch {
          ok = false;
        }
      }
      if (options.fileStore !== null && options.fileStore !== undefined) {
        const removed = await options.fileStore.remove(fileKey(key));
        if (!removed) ok = false;
      }
      return ok ? { ok: true } : { ok: false, error: "Could not remove the SAP ADE secret." };
    },
  };
}
