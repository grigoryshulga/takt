// oxlint-disable effecttsgo/node-builtin-import -- Read-only local SQLite KV lock enrichment for Go bindings summary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { StoragePort } from "@sap-ade/core/ports";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";
import type { SapEnvironmentTone } from "./protocol.ts";

export const SAP_ADE_TRANSPORT_META_PREFIX = "sap-ade-transport-meta-" as const;
export const transportMetaKey = (workspaceId: string): string =>
  `${SAP_ADE_TRANSPORT_META_PREFIX}${workspaceId}`;

const PRD_RE = /(?:^|[\s\-_./])(prd|prod|production|прод)(?:$|[\s\-_./])/i;
const TEST_RE = /(?:^|[\s\-_./])(qas|qa|qual|test|stg|staging|uat|preprod|тест)(?:$|[\s\-_./])/i;
const PRD_HINT_RE = /(?:prod|production|прод|live|боевой)/i;
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const sha256 = (v: string): string => NodeCrypto.createHash("sha256").update(v).digest("hex");

export const normalizeSapEnvironmentTone = (value: unknown): SapEnvironmentTone => {
  if (typeof value !== "string") return "dev";
  const l = value.trim().toLowerCase();
  return l === "prd" || l === "prod" ? "prd" : l === "test" || l === "qas" ? "test" : "dev";
};

export function classifySapEnvironmentTone(profile: {
  readonly label?: unknown;
  readonly name?: unknown;
  readonly system?: unknown;
  readonly tier?: unknown;
}): SapEnvironmentTone {
  const sys = typeof profile.system === "string" ? profile.system.trim() : "";
  const text = `${profile.label ?? ""} ${profile.name ?? ""} ${sys} ${profile.tier ?? ""}`.trim();
  if (PRD_RE.test(text) || (/^[A-Z0-9]{2}P$/i.test(sys) && PRD_HINT_RE.test(text))) return "prd";
  return TEST_RE.test(text) ? "test" : "dev";
}

export function normalizeSapBindingsSummaryMap(data: unknown): unknown {
  if (!isRec(data)) return data;
  const out: Record<string, unknown> = {};
  for (const [k, entry] of Object.entries(data)) {
    if (!isRec(entry)) {
      out[k] = entry;
      continue;
    }
    const heldLocks = Array.isArray(entry.heldLocks)
      ? [
          ...new Set(
            entry.heldLocks
              .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
              .map((x) => x.trim()),
          ),
        ]
      : undefined;
    const count =
      typeof entry.lockCount === "number" && Number.isFinite(entry.lockCount)
        ? Math.max(0, Math.trunc(entry.lockCount))
        : undefined;
    out[k] = {
      ...entry,
      ...(typeof entry.environmentTone === "string"
        ? { environmentTone: normalizeSapEnvironmentTone(entry.environmentTone) }
        : {}),
      ...(heldLocks !== undefined || count !== undefined
        ? {
            lockCount: Math.max(count ?? 0, heldLocks?.length ?? 0),
            ...(heldLocks !== undefined ? { heldLocks } : {}),
          }
        : {}),
    };
  }
  return out;
}

const collectLocks = (v: unknown, out: Set<string>): void => {
  if (typeof v === "string" && v.trim()) out.add(v.trim().replace(/\s+/g, " ").toUpperCase());
  else if (Array.isArray(v)) v.forEach((i) => collectLocks(i, out));
  else if (isRec(v) && v.locked !== false && v.active !== false && v.released !== true) {
    const label = String(v.name ?? v.objectName ?? v.object ?? "").trim();
    if (label)
      out.add(`${String(v.type ?? v.objectType ?? "").trim()} ${label}`.trim().toUpperCase());
    else if (isRec(v.target)) collectLocks(v.target, out);
  }
};

export async function enrichSapBindingsSummaryWithStorage(
  data: unknown,
  storage: Pick<StoragePort, "get">,
): Promise<unknown> {
  const norm = normalizeSapBindingsSummaryMap(data);
  if (!isRec(norm)) return norm;
  const out: Record<string, unknown> = {};
  await Promise.all(
    Object.entries(norm).map(async ([pathKey, entry]) => {
      if (!isRec(entry) || entry.lockCount !== undefined || entry.heldLocks !== undefined) {
        out[pathKey] = entry;
        return;
      }
      const wsId =
        typeof entry.workspaceId === "string" && entry.workspaceId.trim()
          ? entry.workspaceId.trim()
          : workspaceIdForPath(canonicalWorkspacePath(pathKey));
      const saved = await storage.get(`workspace-${sha256(wsId)}`).catch(() => undefined);
      const locks = new Set<string>();
      if (isRec(saved)) {
        collectLocks(saved.locks, locks);
        collectLocks(saved.activeLocks, locks);
      }
      out[pathKey] = { ...entry, lockCount: locks.size, heldLocks: [...locks].sort().slice(0, 10) };
    }),
  );
  return out;
}

export async function enrichSapBindingsSummaryFromLocalDb(
  data: unknown,
  sapDirectory: string,
): Promise<unknown> {
  const norm = normalizeSapBindingsSummaryMap(data);
  const dbPath = NodePath.join(sapDirectory, "state.sqlite");
  if (!isRec(norm) || !NodeFS.existsSync(dbPath)) return norm;
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const select = db.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
    return await enrichSapBindingsSummaryWithStorage(norm, {
      get: <T = unknown>(key: string) => {
        try {
          const row = select.get(key) as { value_json?: string } | undefined;
          return Promise.resolve(
            row?.value_json !== undefined ? (JSON.parse(row.value_json) as T) : undefined,
          );
        } catch {
          return Promise.resolve(undefined);
        }
      },
    });
  } catch {
    return norm;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
