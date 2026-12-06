// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SettingsPort } from "@sap-ade/core/ports";

export const SAP_ADE_SETTINGS_DEFAULTS = {
  agentMcp: true,
  allowUnprotectedFileSecrets: false,
  executable: "",
} as const;

export interface SapAdeSettingsValues {
  agentMcp: boolean;
  allowUnprotectedFileSecrets: boolean;
  executable: string;
}

export interface SapAdeSettingsPort extends SettingsPort {
  readonly settingsPath: string;
  readonly values: SapAdeSettingsValues;
  reload(): SapAdeSettingsValues;
}

export interface SapAdeSettingsPortOptions {
  readonly settingsPath: string;
  readonly defaults?: Partial<SapAdeSettingsValues>;
}

const sanitize = (raw: unknown, defaults: SapAdeSettingsValues): SapAdeSettingsValues => {
  if (typeof raw !== "object" || raw === null) return { ...defaults };
  const record = raw as Record<string, unknown>;
  return {
    agentMcp: typeof record.agentMcp === "boolean" ? record.agentMcp : defaults.agentMcp,
    allowUnprotectedFileSecrets:
      typeof record.allowUnprotectedFileSecrets === "boolean"
        ? record.allowUnprotectedFileSecrets
        : defaults.allowUnprotectedFileSecrets,
    executable: typeof record.executable === "string" ? record.executable : defaults.executable,
  };
};

const readRecord = (settingsPath: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    // A missing or corrupt file starts from defaults; the next commit rewrites it.
    return {};
  }
};

/**
 * `<stateDir>/sap-ade/settings.json`, written atomically with 0o600. `onDidChange` fires after
 * this process commits, which is what the MCP seam needs when a user flips `agentMcp`.
 */
export function createSapAdeSettingsPort(options: SapAdeSettingsPortOptions): SapAdeSettingsPort {
  const settingsPath = NodePath.resolve(options.settingsPath);
  const defaults: SapAdeSettingsValues = { ...SAP_ADE_SETTINGS_DEFAULTS, ...options.defaults };
  const listeners = new Set<(event: { readonly key: string }) => void>();
  let record = readRecord(settingsPath);

  const writeAtomic = (next: Record<string, unknown>): void => {
    const directory = NodePath.dirname(settingsPath);
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${settingsPath}.${NodeCrypto.randomUUID()}.tmp`;
    NodeFS.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    NodeFS.renameSync(temporary, settingsPath);
    try {
      NodeFS.chmodSync(settingsPath, 0o600);
    } catch {
      // The write mode already applied on a fresh file.
    }
  };

  return {
    settingsPath,
    supportsWatch: true,
    get values(): SapAdeSettingsValues {
      return sanitize(record, defaults);
    },
    get<T = unknown>(key: string): Promise<T | undefined> {
      return Promise.resolve(record[key] as T | undefined);
    },
    getAll(): Promise<Record<string, unknown>> {
      return Promise.resolve({ ...sanitize(record, defaults), ...record });
    },
    set(key: string, value: unknown): Promise<void> {
      const next = { ...record, [key]: value };
      writeAtomic(next);
      record = next;
      for (const listener of listeners) listener({ key });
      return Promise.resolve();
    },
    onDidChange(listener: (event: { readonly key: string }) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload(): SapAdeSettingsValues {
      record = readRecord(settingsPath);
      return sanitize(record, defaults);
    },
  };
}
