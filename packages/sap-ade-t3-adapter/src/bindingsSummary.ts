// oxlint-disable effecttsgo/node-builtin-import -- Adapter storage aggregation uses Node crypto/fs/path/sqlite for local-only KV summary lookup.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { SettingsPort, StoragePort, WorkspaceRef } from "@sap-ade/core/ports";

import type {
  SapBindingsSummaryMap,
  SapEnvironmentTone,
  SapSidebarBindingSummary,
  SapSidebarTransportSummary,
} from "./protocol.ts";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";

export const SAP_ADE_TRANSPORT_META_PREFIX = "sap-ade-transport-meta-" as const;

export const transportMetaKey = (workspaceId: string): string =>
  `${SAP_ADE_TRANSPORT_META_PREFIX}${workspaceId}`;

export interface SapAdeTransportMetaEntry {
  readonly description?: string | undefined;
  readonly status?: "D" | "R" | "unknown" | undefined;
  readonly objectCount?: number | undefined;
}

export interface CollectSapBindingsSummaryDeps {
  readonly workspace: {
    readonly listWorkspaces: () => Promise<{
      readonly workspaces: readonly WorkspaceRef[];
      readonly truncated: boolean;
    }>;
  };
  readonly settings: Pick<SettingsPort, "get" | "getAll">;
  readonly storage: Pick<StoragePort, "get" | "keys">;
}

const PRD_PATTERN = /(?:^|[\s\-_./])(prd|prod|production|прод)(?:$|[\s\-_./])/i;
const TEST_PATTERN =
  /(?:^|[\s\-_./])(qas|qa|qual|test|stg|staging|uat|preprod|тест)(?:$|[\s\-_./])/i;
const PRD_HINT_PATTERN = /(?:prod|production|прод|live|боевой)/i;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sha256 = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

const workspaceStorageKey = (workspaceId: string): string => `workspace-${sha256(workspaceId)}`;

const operationJournalKey = (workspaceId: string): string =>
  `sap-operations-v1-${sha256(workspaceId)}`;

const normalizeBaseUrl = (value: unknown): string => {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
};

export function normalizeSapEnvironmentTone(value: unknown): SapEnvironmentTone {
  if (typeof value !== "string") return "dev";
  const normalized = value.trim().toLowerCase();
  if (normalized === "prd" || normalized === "prod") return "prd";
  if (normalized === "test" || normalized === "qas") return "test";
  return "dev";
}

const normalizeHeldLocksList = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const normalized: Array<string> = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
};

export function normalizeSapBindingsSummaryMap(data: unknown): unknown {
  if (!isPlainRecord(data)) return data;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(data)) {
    if (!isPlainRecord(entry)) {
      out[key] = entry;
      continue;
    }
    let nextEntry = entry;
    let entryChanged = false;
    if (typeof entry.environmentTone === "string") {
      const normalizedTone = normalizeSapEnvironmentTone(entry.environmentTone);
      if (normalizedTone !== entry.environmentTone) {
        nextEntry = { ...nextEntry, environmentTone: normalizedTone };
        entryChanged = true;
      }
    }
    const normalizedHeldLocks = normalizeHeldLocksList(entry.heldLocks);
    const hasValidLockCount =
      typeof entry.lockCount === "number" && Number.isFinite(entry.lockCount);
    if (normalizedHeldLocks !== undefined || hasValidLockCount) {
      const resolvedCount = Math.max(
        hasValidLockCount ? Math.max(0, Math.trunc(entry.lockCount as number)) : 0,
        normalizedHeldLocks?.length ?? 0,
      );
      if (
        nextEntry.lockCount !== resolvedCount ||
        (normalizedHeldLocks !== undefined && nextEntry.heldLocks !== normalizedHeldLocks)
      ) {
        nextEntry = {
          ...nextEntry,
          lockCount: resolvedCount,
          ...(normalizedHeldLocks === undefined ? {} : { heldLocks: normalizedHeldLocks }),
        };
        entryChanged = true;
      }
    }
    if (entryChanged) changed = true;
    out[key] = nextEntry;
  }
  return changed ? out : data;
}

export function classifySapEnvironmentTone(profile: {
  readonly label?: unknown;
  readonly name?: unknown;
  readonly system?: unknown;
  readonly tier?: unknown;
}): SapEnvironmentTone {
  const label = typeof profile.label === "string" ? profile.label : "";
  const name = typeof profile.name === "string" ? profile.name : "";
  const system = typeof profile.system === "string" ? profile.system.trim() : "";
  const tier = typeof profile.tier === "string" ? profile.tier : "";
  const combined = `${label} ${name} ${system} ${tier}`.trim();

  if (PRD_PATTERN.test(combined)) return "prd";
  if (/^[A-Z0-9]{2}P$/i.test(system) && PRD_HINT_PATTERN.test(combined)) return "prd";
  if (TEST_PATTERN.test(combined)) return "test";
  return "dev";
}

const normalizeTransportStatus = (value: unknown): "D" | "R" | "unknown" => {
  if (typeof value !== "string") return "D";
  const upper = value.trim().toUpperCase();
  if (upper === "D" || upper === "MODIFIABLE") return "D";
  if (upper === "R" || upper === "RELEASED") return "R";
  if (upper === "UNKNOWN") return "unknown";
  return "D";
};

const normalizeObjectTarget = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
    const type = trimmed.slice(0, colonIdx).trim().toUpperCase();
    const name = trimmed
      .slice(colonIdx + 1)
      .trim()
      .toUpperCase();
    return name.length > 0 ? `${type} ${name}` : null;
  }
  return trimmed.replace(/\s+/g, " ").toUpperCase();
};

const extractPlanTarget = (plan: Record<string, unknown>): string | null => {
  const candidates = [
    plan.target,
    isPlainRecord(plan.localSource) ? plan.localSource.target : undefined,
  ];
  for (const candidate of candidates) {
    if (isPlainRecord(candidate) && typeof candidate.name === "string" && candidate.name.trim()) {
      const type =
        typeof candidate.type === "string" && candidate.type.trim().length > 0
          ? `${candidate.type.trim().toUpperCase()} `
          : "";
      return `${type}${candidate.name.trim().toUpperCase()}`;
    }
  }
  if (isPlainRecord(plan.summary)) {
    const summaryObj = plan.summary.object ?? plan.summary.name;
    if (typeof summaryObj === "string") return normalizeObjectTarget(summaryObj);
  }
  return null;
};

const isUnresolvedState = (state: unknown): boolean =>
  state === "pending" || state === "submitted" || state === "unknown";

const isInactiveLockRecord = (record: Record<string, unknown>): boolean => {
  if (record.locked === false || record.active === false || record.released === true) return true;
  if (typeof record.state === "string") {
    const state = record.state.trim().toLowerCase();
    if (
      state === "released" ||
      state === "unlocked" ||
      state === "cleared" ||
      state === "dismissed" ||
      state === "rejected"
    ) {
      return true;
    }
  }
  return false;
};

const extractTargetFromLockRecord = (record: Record<string, unknown>): string | null => {
  if (isPlainRecord(record.target)) {
    const nested = extractTargetFromLockRecord(record.target);
    if (nested !== null) return nested;
  } else if (typeof record.target === "string") {
    const normalized = normalizeObjectTarget(record.target);
    if (normalized !== null) return normalized;
  }
  if (typeof record.name === "string" && record.name.trim().length > 0) {
    const type =
      typeof record.type === "string" && record.type.trim().length > 0
        ? `${record.type.trim().toUpperCase()} `
        : typeof record.objectType === "string" && record.objectType.trim().length > 0
          ? `${record.objectType.trim().toUpperCase()} `
          : "";
    return type.length > 0
      ? `${type}${record.name.trim().toUpperCase()}`
      : normalizeObjectTarget(record.name);
  }
  if (typeof record.objectName === "string" && record.objectName.trim().length > 0) {
    const type =
      typeof record.objectType === "string" && record.objectType.trim().length > 0
        ? `${record.objectType.trim().toUpperCase()} `
        : typeof record.type === "string" && record.type.trim().length > 0
          ? `${record.type.trim().toUpperCase()} `
          : "";
    return type.length > 0
      ? `${type}${record.objectName.trim().toUpperCase()}`
      : normalizeObjectTarget(record.objectName);
  }
  if (typeof record.object === "string") {
    return normalizeObjectTarget(record.object);
  }
  return null;
};

const isSingleLockDescriptor = (record: Record<string, unknown>): boolean =>
  "target" in record ||
  "object" in record ||
  "name" in record ||
  "objectName" in record ||
  "lockHandle" in record ||
  "locked" in record;

const collectHeldLocksFromValue = (value: unknown, out: Set<string>): void => {
  if (typeof value === "string") {
    const normalized = normalizeObjectTarget(value);
    if (normalized !== null) out.add(normalized);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        const normalized = normalizeObjectTarget(item);
        if (normalized !== null) out.add(normalized);
      } else if (isPlainRecord(item) && !isInactiveLockRecord(item)) {
        const target = extractTargetFromLockRecord(item);
        if (target !== null) out.add(target);
      }
    }
    return;
  }
  if (!isPlainRecord(value)) return;
  if (isSingleLockDescriptor(value)) {
    if (!isInactiveLockRecord(value)) {
      const target = extractTargetFromLockRecord(value);
      if (target !== null) out.add(target);
    }
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (entry === false || entry === null || entry === undefined) continue;
    if (isPlainRecord(entry)) {
      if (isInactiveLockRecord(entry)) continue;
      const target = extractTargetFromLockRecord(entry) ?? normalizeObjectTarget(key);
      if (target !== null) out.add(target);
    } else {
      const target = normalizeObjectTarget(key);
      if (target !== null) out.add(target);
    }
  }
};

const extractWorkspaceHeldLocks = (
  saved: Record<string, unknown> | null,
  workspacePlans: ReadonlyArray<Record<string, unknown>>,
): { readonly lockCount: number; readonly heldLocks: readonly string[] } => {
  const locks = new Set<string>();

  if (saved !== null) {
    collectHeldLocksFromValue(saved.locks, locks);
    collectHeldLocksFromValue(saved.activeLocks, locks);
    if (Array.isArray(saved.agentRequests)) {
      for (const req of saved.agentRequests) {
        if (!isPlainRecord(req)) continue;
        if (!isUnresolvedState(req.state)) continue;
        collectHeldLocksFromValue(req.locks, locks);
        collectHeldLocksFromValue(req.activeLocks, locks);
        if (
          req.locked === true ||
          (typeof req.lockHandle === "string" && req.lockHandle.trim().length > 0)
        ) {
          const target =
            extractTargetFromLockRecord(req) ??
            (typeof req.name === "string" ? normalizeObjectTarget(req.name) : null);
          if (target !== null) locks.add(target);
        }
      }
    }
  }

  for (const plan of workspacePlans) {
    collectHeldLocksFromValue(plan.locks, locks);
    collectHeldLocksFromValue(plan.activeLocks, locks);
    if (isPlainRecord(plan.preview)) {
      collectHeldLocksFromValue(plan.preview.locks, locks);
    }
    if (isPlainRecord(plan.reconciliation)) {
      collectHeldLocksFromValue(plan.reconciliation.locks, locks);
    }
    if (
      plan.locked === true ||
      (typeof plan.lockHandle === "string" && plan.lockHandle.trim().length > 0)
    ) {
      const target = extractPlanTarget(plan);
      if (target !== null) locks.add(target);
    }
  }

  const sorted = [...locks].sort();
  return {
    lockCount: sorted.length,
    heldLocks: sorted.slice(0, 10),
  };
};

const extractUnresolvedPlansFromRecord = (value: unknown): Array<Record<string, unknown>> => {
  if (!isPlainRecord(value)) return [];
  const plans: Array<Record<string, unknown>> = [];
  const pushIfUnresolved = (plan: unknown) => {
    if (isPlainRecord(plan) && isUnresolvedState(plan.state)) {
      plans.push(plan);
    }
  };
  if (Array.isArray(value.plans)) {
    for (const plan of value.plans) pushIfUnresolved(plan);
  } else if (isPlainRecord(value.plans)) {
    for (const plan of Object.values(value.plans)) pushIfUnresolved(plan);
  } else if ("state" in value) {
    pushIfUnresolved(value);
  }
  return plans;
};

/**
 * Enriches a `sap.bindings.summary` payload with local KV lock telemetry without
 * spawning the Go sidecar or performing SAP network calls. Preserves any `lockCount` /
 * `heldLocks` already populated by the Go sidecar.
 */
export async function enrichSapBindingsSummaryWithStorage(
  data: unknown,
  storage: Pick<StoragePort, "get">,
): Promise<unknown> {
  const normalized = normalizeSapBindingsSummaryMap(data);
  if (!isPlainRecord(normalized)) return normalized;

  const entries = Object.entries(normalized);
  if (entries.length === 0) return normalized;

  let changed = false;
  const out: Record<string, unknown> = {};
  await Promise.all(
    entries.map(async ([pathKey, entry]) => {
      if (!isPlainRecord(entry)) {
        out[pathKey] = entry;
        return;
      }
      if (entry.lockCount !== undefined || entry.heldLocks !== undefined) {
        out[pathKey] = entry;
        return;
      }
      const wsId =
        typeof entry.workspaceId === "string" && entry.workspaceId.trim().length > 0
          ? entry.workspaceId.trim()
          : workspaceIdForPath(canonicalWorkspacePath(pathKey));
      const [savedRaw, opRaw] = await Promise.all([
        storage.get(workspaceStorageKey(wsId)).catch(() => undefined),
        storage.get(operationJournalKey(wsId)).catch(() => undefined),
      ]);
      const saved = isPlainRecord(savedRaw) ? savedRaw : null;
      const plans = extractUnresolvedPlansFromRecord(opRaw);
      const { lockCount, heldLocks } = extractWorkspaceHeldLocks(saved, plans);
      out[pathKey] = {
        ...entry,
        lockCount,
        heldLocks,
      };
      changed = true;
    }),
  );

  return changed ? out : normalized;
}

/**
 * Reads lock telemetry from an existing local SQLite KV file in read-only mode.
 * Never creates `state.sqlite` when absent (e.g. fresh installs or mock sidecar tests).
 */
export async function enrichSapBindingsSummaryFromLocalDb(
  data: unknown,
  sapDirectory: string,
): Promise<unknown> {
  const normalized = normalizeSapBindingsSummaryMap(data);
  if (!isPlainRecord(normalized)) return normalized;
  const dbPath = NodePath.join(sapDirectory, "state.sqlite");
  if (!NodeFS.existsSync(dbPath)) return normalized;

  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const select = database.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
    const readOnlyStorage: Pick<StoragePort, "get"> = {
      get<T = unknown>(key: string): Promise<T | undefined> {
        try {
          const row = select.get(key) as { value_json?: string } | undefined;
          if (row?.value_json === undefined) return Promise.resolve(undefined);
          return Promise.resolve(JSON.parse(row.value_json) as T);
        } catch {
          return Promise.resolve(undefined);
        }
      },
    };
    return await enrichSapBindingsSummaryWithStorage(normalized, readOnlyStorage);
  } catch {
    return normalized;
  } finally {
    try {
      database?.close();
    } catch {
      // Ignore close errors on read-only handle.
    }
  }
}

const extractProfilesMap = (
  settingsAll: Record<string, unknown>,
  sapSettings: unknown,
  sapProfilesV1: unknown,
): Map<string, Record<string, unknown>> => {
  const map = new Map<string, Record<string, unknown>>();
  const addList = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (isPlainRecord(entry) && typeof entry.id === "string" && entry.id.length > 0) {
          map.set(entry.id, entry);
        }
      }
      return;
    }
    if (isPlainRecord(value)) {
      for (const [id, entry] of Object.entries(value)) {
        if (isPlainRecord(entry)) {
          const resolvedId = typeof entry.id === "string" && entry.id.length > 0 ? entry.id : id;
          map.set(resolvedId, { ...entry, id: resolvedId });
        }
      }
    }
  };
  addList(sapProfilesV1);
  if (isPlainRecord(sapSettings)) addList(sapSettings.profiles);
  addList(settingsAll.profiles);
  return map;
};

interface CachedTransportMeta {
  readonly description?: string | undefined;
  readonly status?: "D" | "R" | "unknown" | undefined;
  readonly objectCount?: number | undefined;
}

const parseCacheRecord = (record: unknown): CachedTransportMeta | null => {
  if (!isPlainRecord(record)) return null;
  const source = isPlainRecord(record.data) ? record.data : record;
  const description =
    typeof source.description === "string"
      ? source.description
      : typeof source.text === "string"
        ? source.text
        : undefined;
  const status =
    typeof source.status === "string" ? normalizeTransportStatus(source.status) : undefined;
  const objectCount =
    typeof source.total === "number" && Number.isFinite(source.total)
      ? Math.max(0, Math.trunc(source.total))
      : Array.isArray(source.objects)
        ? source.objects.length
        : undefined;
  if (description === undefined && status === undefined && objectCount === undefined) return null;
  return { description, status, objectCount };
};

/**
 * Pure local aggregation of SAP bindings across all registered workspaces.
 * Never spawns the Go sidecar or performs SAP network I/O, and strips all secrets/URLs (ADR-0005).
 */
export async function collectSapBindingsSummary(
  deps: CollectSapBindingsSummaryDeps,
): Promise<SapBindingsSummaryMap> {
  const [{ workspaces }, settingsAll, allKeys] = await Promise.all([
    deps.workspace.listWorkspaces(),
    deps.settings.getAll().catch(() => ({}) as Record<string, unknown>),
    deps.storage.keys(),
  ]);

  const keySet = new Set(allKeys);
  const operationKeys = allKeys.filter((key) => key.startsWith("sap-operations-v1-"));
  const cacheKeys = allKeys.filter((key) => key.startsWith("sap-cache-v1-"));

  const [sapSettings, sapProfilesV1, operationRecords, cacheRecords] = await Promise.all([
    keySet.has("sap-settings") ? deps.storage.get("sap-settings") : Promise.resolve(undefined),
    keySet.has("sap-profiles-v1")
      ? deps.storage.get("sap-profiles-v1")
      : Promise.resolve(undefined),
    Promise.all(operationKeys.map(async (key) => [key, await deps.storage.get(key)] as const)),
    Promise.all(cacheKeys.map(async (key) => [key, await deps.storage.get(key)] as const)),
  ]);

  const profilesById = extractProfilesMap(settingsAll, sapSettings, sapProfilesV1);

  const unresolvedPlansByWorkspace = new Map<string, Array<Record<string, unknown>>>();
  const unresolvedPlansByKey = new Map<string, Array<Record<string, unknown>>>();

  const recordPlan = (key: string, plan: unknown) => {
    if (!isPlainRecord(plan) || !isUnresolvedState(plan.state)) return;
    const scopeWorkspaceId =
      isPlainRecord(plan.scope) && typeof plan.scope.workspaceId === "string"
        ? plan.scope.workspaceId
        : undefined;
    if (scopeWorkspaceId !== undefined) {
      const list = unresolvedPlansByWorkspace.get(scopeWorkspaceId) ?? [];
      list.push(plan);
      unresolvedPlansByWorkspace.set(scopeWorkspaceId, list);
      return;
    }
    const list = unresolvedPlansByKey.get(key) ?? [];
    list.push(plan);
    unresolvedPlansByKey.set(key, list);
  };

  for (const [key, value] of operationRecords) {
    if (!isPlainRecord(value)) continue;
    if (Array.isArray(value.plans)) {
      for (const plan of value.plans) recordPlan(key, plan);
    } else if (isPlainRecord(value.plans)) {
      for (const plan of Object.values(value.plans)) recordPlan(key, plan);
    } else if ("state" in value) {
      recordPlan(key, value);
    }
  }

  const cacheByTrkorr = new Map<string, CachedTransportMeta>();
  for (const [key, value] of cacheRecords) {
    const lastDash = key.lastIndexOf("-");
    if (lastDash <= 0 || lastDash >= key.length - 1) continue;
    const trkorr = key.slice(lastDash + 1).toUpperCase();
    const parsed = parseCacheRecord(value);
    if (parsed !== null) {
      const existing = cacheByTrkorr.get(trkorr);
      cacheByTrkorr.set(trkorr, {
        description: parsed.description ?? existing?.description,
        status: parsed.status ?? existing?.status,
        objectCount: parsed.objectCount ?? existing?.objectCount,
      });
    }
  }

  interface BoundWorkspaceDraft {
    readonly workspace: WorkspaceRef;
    readonly worktreePath: string;
    readonly routeKey: string;
    readonly targets: Set<string>;
    readonly summaryBase: Omit<SapSidebarBindingSummary, "collisionCount" | "collisionTargets">;
  }

  const drafts: Array<BoundWorkspaceDraft> = [];

  await Promise.all(
    workspaces.map(async (ws) => {
      if (ws.path === undefined || ws.path.length === 0) return;
      const savedKey = workspaceStorageKey(ws.id);
      if (!keySet.has(savedKey)) return;
      const saved = await deps.storage.get(savedKey);
      if (!isPlainRecord(saved) || saved.detached === true) return;
      const savedProfile = isPlainRecord(saved.profile) ? saved.profile : null;
      if (savedProfile === null || typeof savedProfile.id !== "string" || !savedProfile.id) return;

      const fullProfile = profilesById.get(savedProfile.id);
      const mergedProfile: Record<string, unknown> = {
        ...savedProfile,
        ...fullProfile,
      };
      const profileId = String(savedProfile.id);
      const profileLabel =
        (typeof mergedProfile.name === "string" && mergedProfile.name.trim()) ||
        (typeof mergedProfile.label === "string" && mergedProfile.label.trim()) ||
        profileId;
      const systemId = String(mergedProfile.system ?? "")
        .trim()
        .toUpperCase();
      const client = String(mergedProfile.client ?? "").trim();
      const environmentTone = classifySapEnvironmentTone(mergedProfile);
      const readOnly = Boolean(mergedProfile.readOnly) || mergedProfile.allowWrites === false;

      const metaKey = transportMetaKey(ws.id);
      const storedMeta = keySet.has(metaKey) ? await deps.storage.get(metaKey) : undefined;
      const adapterMeta = isPlainRecord(storedMeta) ? storedMeta : {};
      const savedTransportMeta = isPlainRecord(saved.transportMeta) ? saved.transportMeta : {};
      const baselines = isPlainRecord(saved.baselines) ? saved.baselines : {};

      const baselineCountByTransport = new Map<string, number>();
      const targets = new Set<string>();
      for (const [baselineKey, baselineValue] of Object.entries(baselines)) {
        const normalizedTarget = normalizeObjectTarget(baselineKey);
        if (normalizedTarget !== null) targets.add(normalizedTarget);
        if (isPlainRecord(baselineValue) && typeof baselineValue.transport === "string") {
          const tr = baselineValue.transport.trim().toUpperCase();
          if (tr.length > 0) {
            baselineCountByTransport.set(tr, (baselineCountByTransport.get(tr) ?? 0) + 1);
          }
        }
      }

      const rawTransports = Array.isArray(saved.transports) ? saved.transports : [];
      const transports: Array<SapSidebarTransportSummary> = [];
      for (let index = 0; index < rawTransports.length; index++) {
        const raw = rawTransports[index];
        if (typeof raw !== "string" || raw.trim().length === 0) continue;
        const trkorr = raw.trim().toUpperCase();
        const metaFromAdapter = isPlainRecord(adapterMeta[trkorr])
          ? adapterMeta[trkorr]
          : undefined;
        const metaFromSaved = isPlainRecord(savedTransportMeta[trkorr])
          ? savedTransportMeta[trkorr]
          : undefined;
        const metaFromCache = cacheByTrkorr.get(trkorr);

        const description =
          (typeof metaFromAdapter?.description === "string" && metaFromAdapter.description) ||
          (typeof metaFromSaved?.description === "string" && metaFromSaved.description) ||
          metaFromCache?.description ||
          "";
        const status =
          metaFromAdapter?.status !== undefined
            ? normalizeTransportStatus(metaFromAdapter.status)
            : metaFromSaved?.status !== undefined
              ? normalizeTransportStatus(metaFromSaved.status)
              : (metaFromCache?.status ?? "D");
        const objectCount =
          typeof metaFromAdapter?.objectCount === "number" &&
          Number.isFinite(metaFromAdapter.objectCount)
            ? Math.max(0, Math.trunc(metaFromAdapter.objectCount))
            : typeof metaFromSaved?.objectCount === "number" &&
                Number.isFinite(metaFromSaved.objectCount)
              ? Math.max(0, Math.trunc(metaFromSaved.objectCount))
              : (metaFromCache?.objectCount ?? baselineCountByTransport.get(trkorr) ?? 0);

        transports.push({
          trkorr,
          status,
          description,
          objectCount,
          isPrimary: index === 0,
        });
      }

      const activeRequestIds = new Set<string>();
      let pendingApprovals = 0;
      if (Array.isArray(saved.agentRequests)) {
        for (const req of saved.agentRequests) {
          if (!isPlainRecord(req)) continue;
          if (req.state !== "pending" && req.state !== "submitted") continue;
          pendingApprovals += 1;
          if (typeof req.id === "string" && req.id.length > 0) activeRequestIds.add(req.id);
          if (typeof req.name === "string") {
            const target = normalizeObjectTarget(req.name);
            if (target !== null) targets.add(target);
          }
        }
      }
      if (isPlainRecord(saved.transportCreation)) {
        const requestId =
          typeof saved.transportCreation.requestId === "string"
            ? saved.transportCreation.requestId
            : undefined;
        if (requestId === undefined || !activeRequestIds.has(requestId)) {
          pendingApprovals += 1;
        }
      } else if (saved.transportCreation) {
        pendingApprovals += 1;
      }

      const opKey = operationJournalKey(ws.id);
      const workspacePlans = [
        ...(unresolvedPlansByWorkspace.get(ws.id) ?? []),
        ...(unresolvedPlansByKey.get(opKey) ?? []),
      ];
      pendingApprovals += workspacePlans.length;
      for (const plan of workspacePlans) {
        const target = extractPlanTarget(plan);
        if (target !== null) targets.add(target);
      }

      const { lockCount, heldLocks } = extractWorkspaceHeldLocks(saved, workspacePlans);

      const worktreePath = canonicalWorkspacePath(ws.path);
      const routeKey = `${systemId}|${client}|${normalizeBaseUrl(mergedProfile.baseUrl)}`;
      drafts.push({
        workspace: ws,
        worktreePath,
        routeKey,
        targets,
        summaryBase: {
          workspaceId: ws.id,
          worktreePath,
          profileId,
          profileLabel,
          systemId,
          client,
          environmentTone,
          readOnly,
          transports,
          pendingApprovals,
          lockCount,
          heldLocks,
        },
      });
    }),
  );

  // Cross-worktree collision detection on the same SAP route (pure local, zero child processes).
  const targetOwnersByRoute = new Map<string, Map<string, Set<string>>>();
  for (const draft of drafts) {
    if (draft.workspace.kind !== "worktree") continue;
    let routeMap = targetOwnersByRoute.get(draft.routeKey);
    if (routeMap === undefined) {
      routeMap = new Map();
      targetOwnersByRoute.set(draft.routeKey, routeMap);
    }
    for (const target of draft.targets) {
      let owners = routeMap.get(target);
      if (owners === undefined) {
        owners = new Set();
        routeMap.set(target, owners);
      }
      owners.add(draft.workspace.id);
    }
  }

  const result: Record<string, SapSidebarBindingSummary> = {};
  for (const draft of drafts) {
    const colliding: Array<string> = [];
    if (draft.workspace.kind === "worktree") {
      const routeMap = targetOwnersByRoute.get(draft.routeKey);
      if (routeMap !== undefined) {
        for (const target of draft.targets) {
          const owners = routeMap.get(target);
          if (owners !== undefined && owners.size > 1) {
            colliding.push(target);
          }
        }
      }
    }
    colliding.sort();
    result[draft.worktreePath] = {
      ...draft.summaryBase,
      collisionCount: colliding.length,
      collisionTargets: colliding.slice(0, 10),
    };
  }

  return result;
}
