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

const sanitize = (raw: unknown, d: SapAdeSettingsValues): SapAdeSettingsValues => {
  if (typeof raw !== "object" || raw === null) return { ...d };
  const r = raw as Record<string, unknown>;
  return {
    agentMcp: typeof r.agentMcp === "boolean" ? r.agentMcp : d.agentMcp,
    allowUnprotectedFileSecrets:
      typeof r.allowUnprotectedFileSecrets === "boolean"
        ? r.allowUnprotectedFileSecrets
        : d.allowUnprotectedFileSecrets,
    executable: typeof r.executable === "string" ? r.executable : d.executable,
    mcpRoleProfile: parseSapAdeMcpRoleProfile(r.mcpRoleProfile) ?? d.mcpRoleProfile,
    mcpSpillThresholdBytes:
      typeof r.mcpSpillThresholdBytes === "number" &&
      Number.isFinite(r.mcpSpillThresholdBytes) &&
      r.mcpSpillThresholdBytes >= 0
        ? Math.floor(r.mcpSpillThresholdBytes)
        : d.mcpSpillThresholdBytes,
  };
};

const readRec = (p: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(p, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function createSapAdeSettingsPort(options: SapAdeSettingsPortOptions): SapAdeSettingsPort {
  const settingsPath = NodePath.resolve(options.settingsPath);
  const defaults: SapAdeSettingsValues = { ...SAP_ADE_SETTINGS_DEFAULTS, ...options.defaults };
  const listeners = new Set<(e: { readonly key: string }) => void>();
  let record = readRec(settingsPath);

  return {
    settingsPath,
    supportsWatch: true,
    get values() {
      return sanitize(record, defaults);
    },
    get: <T = unknown>(key: string) =>
      Promise.resolve(
        (record[key] ?? (defaults as unknown as Record<string, unknown>)[key]) as T | undefined,
      ),
    getAll: () => Promise.resolve({ ...sanitize(record, defaults), ...record }),
    async set(key, value) {
      const next = { ...record, [key]: value };
      const dir = NodePath.dirname(settingsPath);
      NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        NodeFS.chmodSync(dir, 0o700);
      } catch {}
      const tmp = `${settingsPath}.${NodeCrypto.randomUUID()}.tmp`;
      NodeFS.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      try {
        NodeFS.renameSync(tmp, settingsPath);
      } catch (e) {
        try {
          NodeFS.unlinkSync(tmp);
        } catch {}
        throw e;
      }
      try {
        NodeFS.chmodSync(settingsPath, 0o600);
      } catch {}
      record = next;
      for (const l of listeners) l({ key });
    },
    onDidChange: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    reload: () => {
      record = readRec(settingsPath);
      return sanitize(record, defaults);
    },
  };
}
