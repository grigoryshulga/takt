// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SapAdeMcpRoleProfile, SettingsPort } from "@sap-ade/core/ports";

import { DEFAULT_SAP_ADE_MCP_ROLE_PROFILE, parseSapAdeMcpRoleProfile } from "../mcpToolCatalog.ts";

export const SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES = 8 * 1024;

export const SAP_ADE_SETTINGS_DEFAULTS = {
  agentMcp: true,
  allowUnprotectedFileSecrets: false,
  executable: "",
  mcpRoleProfile: DEFAULT_SAP_ADE_MCP_ROLE_PROFILE as SapAdeMcpRoleProfile,
  mcpSpillThresholdBytes: SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES as number,
} as const;

export interface SapAdeSettingsValues {
  agentMcp: boolean;
  allowUnprotectedFileSecrets: boolean;
  executable: string;
  mcpRoleProfile: SapAdeMcpRoleProfile;
  mcpSpillThresholdBytes: number;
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
  const parsedProfile = parseSapAdeMcpRoleProfile(record.mcpRoleProfile);
  const rawThreshold = record.mcpSpillThresholdBytes;
  const mcpSpillThresholdBytes =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold >= 0
      ? Math.floor(rawThreshold)
      : defaults.mcpSpillThresholdBytes;
  return {
    agentMcp: typeof record.agentMcp === "boolean" ? record.agentMcp : defaults.agentMcp,
    allowUnprotectedFileSecrets:
      typeof record.allowUnprotectedFileSecrets === "boolean"
        ? record.allowUnprotectedFileSecrets
        : defaults.allowUnprotectedFileSecrets,
    executable: typeof record.executable === "string" ? record.executable : defaults.executable,
    mcpRoleProfile: parsedProfile ?? defaults.mcpRoleProfile,
    mcpSpillThresholdBytes,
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
    try {
      NodeFS.chmodSync(directory, 0o700);
    } catch {
      // A shared parent may refuse chmod; the file mode below is the hard guarantee.
    }
    const temporary = `${settingsPath}.${NodeCrypto.randomUUID()}.tmp`;
    NodeFS.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    try {
      NodeFS.renameSync(temporary, settingsPath);
    } catch (error) {
      try {
        NodeFS.unlinkSync(temporary);
      } catch {
        // The temporary file is already gone.
      }
      throw error;
    }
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
      const stored = record[key];
      if (stored !== undefined) return Promise.resolve(stored as T);
      const fallback = (defaults as unknown as Record<string, unknown>)[key];
      return Promise.resolve(fallback as T | undefined);
    },
    getAll(): Promise<Record<string, unknown>> {
      return Promise.resolve({ ...sanitize(record, defaults), ...record });
    },
    async set(key: string, value: unknown): Promise<void> {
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
