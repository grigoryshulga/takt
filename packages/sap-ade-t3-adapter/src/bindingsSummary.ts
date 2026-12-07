// @effect-diagnostics nodeBuiltinImport:off -- Adapter storage aggregation uses Node crypto for SHA-256 storage key lookup.
import * as NodeCrypto from "node:crypto";

import type { SettingsPort, StoragePort, WorkspaceRef } from "@sap-ade/core/ports";

import type {
  SapBindingsSummaryMap,
  SapEnvironmentTone,
  SapSidebarBindingSummary,
  SapSidebarReceiptSummary,
  SapSidebarTransportSummary,
} from "./protocol.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";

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
const QAS_PATTERN =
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
  if (QAS_PATTERN.test(combined)) return "qas";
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

const parseReceiptRecord = (record: unknown): SapSidebarReceiptSummary | null => {
  if (!isPlainRecord(record)) return null;
  const confirmedAt =
    typeof record.createdAt === "string" && record.createdAt.length > 0
      ? record.createdAt
      : typeof record.confirmedAt === "string" && record.confirmedAt.length > 0
        ? record.confirmedAt
        : typeof record.closedAt === "string" && record.closedAt.length > 0
          ? record.closedAt
          : null;
  if (confirmedAt === null) return null;
  const jiraKey =
    typeof record.jiraKey === "string" && record.jiraKey.trim().length > 0
      ? record.jiraKey.trim()
      : typeof record.issue === "string" && record.issue.trim().length > 0
        ? record.issue.trim()
        : null;
  const outcomes = Array.isArray(record.outcomes) ? record.outcomes : undefined;
  const firstOutcome = outcomes && isPlainRecord(outcomes[0]) ? outcomes[0] : undefined;
  const transport =
    typeof firstOutcome?.transport === "string" && firstOutcome.transport.trim().length > 0
      ? firstOutcome.transport.trim()
      : typeof record.transport === "string" && record.transport.trim().length > 0
        ? record.transport.trim()
        : null;
  return {
    confirmedAt,
    jiraKey,
    transport,
    ...(outcomes === undefined ? {} : { objectCount: outcomes.length }),
  };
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
  const outcomeKeys = allKeys.filter((key) => key.startsWith("sap-task-outcome-"));
  const cacheKeys = allKeys.filter((key) => key.startsWith("sap-cache-v1-"));

  const [sapSettings, sapProfilesV1, operationRecords, outcomeRecords, cacheRecords] =
    await Promise.all([
      keySet.has("sap-settings") ? deps.storage.get("sap-settings") : Promise.resolve(undefined),
      keySet.has("sap-profiles-v1")
        ? deps.storage.get("sap-profiles-v1")
        : Promise.resolve(undefined),
      Promise.all(operationKeys.map(async (key) => [key, await deps.storage.get(key)] as const)),
      Promise.all(outcomeKeys.map(async (key) => [key, await deps.storage.get(key)] as const)),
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

      const expectedOutcomeKeyCore = `sap-task-outcome-${sha256(JSON.stringify(ws.id))}`;
      const expectedOutcomeKeyRaw = `sap-task-outcome-${sha256(ws.id)}`;
      let lastReceiptSummary: SapSidebarReceiptSummary | null = null;
      for (const [key, record] of outcomeRecords) {
        if (!isPlainRecord(record)) continue;
        const matchesWorkspace =
          record.workspaceId === ws.id ||
          (isPlainRecord(record.workspace) && record.workspace.id === ws.id) ||
          key === expectedOutcomeKeyCore ||
          key === expectedOutcomeKeyRaw;
        if (!matchesWorkspace) continue;
        const parsed = parseReceiptRecord(record);
        if (parsed === null) continue;
        if (
          lastReceiptSummary === null ||
          parsed.confirmedAt.localeCompare(lastReceiptSummary.confirmedAt) > 0
        ) {
          lastReceiptSummary = parsed;
        }
      }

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
          lastReceiptSummary,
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
