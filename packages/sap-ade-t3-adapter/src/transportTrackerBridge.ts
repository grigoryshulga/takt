// oxlint-disable effecttsgo/node-builtin-import -- Bridge coordinates workspace paths with Node fs when registering pending worktrees.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { RpcCaller, SapAdeMcpRoleProfile } from "@sap-ade/core/ports";
import type { ThreadId } from "@t3tools/contracts";
import {
  deduplicateSapTransportObjects,
  normalizeSapTransportKey,
  normalizeSapTransportScope,
  type SapTransportCreateInput,
  type SapTransportCreateResult,
  type SapTransportDetail,
  type SapTransportEnvTier,
  type SapTransportImportHistory,
  type SapTransportListInput,
  type SapTransportListItem,
  type SapTransportListResult,
  type SapTransportObjectRecord,
  type SapTransportStmsRouteStage,
  type SapTransportStmsStep,
  type SapTransportStmsSystem,
  type SapTransportSyncIssueInput,
  type SapTransportSyncIssueResult,
  type SapTransportTaskRecord,
  type SapTransportTrackerBridge,
  type SapTransportTrackerScope,
  type SapTransportTrackerScopesResult,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import * as Effect from "effect/Effect";

import { classifySapEnvironmentTone } from "./bindingsSummary.ts";
import type { SapAdeGoHostClient } from "./goHostClient.ts";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import {
  canonicalWorkspacePath,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import { classifySapContextBinding, type SapAdeProjectSettingsStore } from "./projectSettings.ts";
import type { SapAdePushTopic } from "./protocol.ts";
import { materializeTaktWorktreeSkills } from "./skillMaterializer.ts";

export interface SapTransportTrackerBridgeDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall" | "rpcManifest" | "settingsGetAll">;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly getRoleProfile: () => SapAdeMcpRoleProfile;
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
}

const PANEL_CALLER: RpcCaller = { surface: "panel", contributionId: "sap" };
const FALLBACK_ISO = "1970-01-01T00:00:00.000Z";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const normalizeEnvTier = (
  value: unknown,
  profile?: Record<string, unknown>,
): SapTransportEnvTier => {
  const upper = str(value).toUpperCase();
  if (upper === "DEV" || upper === "TEST" || upper === "PRD") return upper;
  if (upper === "PROD") return "PRD";
  if (upper === "QAS" || upper === "QA" || upper === "TST") return "TEST";
  if (profile !== undefined) {
    return classifySapEnvironmentTone(profile).toUpperCase() as SapTransportEnvTier;
  }
  return "DEV";
};

const isReleasedTransportStatus = (status: string): boolean => {
  const upper = status.trim().toUpperCase();
  return upper === "R" || upper === "RELEASED" || upper === "O";
};

const normalizeScopeEntry = (raw: unknown): SapTransportTrackerScope | null => {
  if (!isPlainRecord(raw)) return null;
  const profileId = str(raw.profileId) || str(raw.id);
  const system = str(raw.system);
  const scope = normalizeSapTransportScope(str(raw.scope) || system || profileId);
  if (scope.length === 0) return null;
  const env = normalizeEnvTier(raw.env ?? raw.tier, raw);
  const client = str(raw.client);
  const label = (str(raw.label) || str(raw.name) || system || scope)
    .replace(/\s*\(\s*\d{3}\s*\)/gu, "")
    .replace(/\s*\/\s*\d{3}\b/gu, "")
    .replace(/\bQAS\b/giu, "TEST")
    .trim();
  const user = str(raw.user) || str(raw.username);
  const writable =
    typeof raw.writable === "boolean"
      ? raw.writable && env === "DEV"
      : env === "DEV" && raw.readOnly !== true && raw.allowWrites !== false;
  return {
    scope,
    profileId: profileId || scope,
    system: system || scope,
    client,
    label,
    user,
    env,
    writable,
  };
};

const parseProfilesFromSettings = (data: unknown): Array<SapTransportTrackerScope> => {
  if (!isPlainRecord(data)) return [];
  const rawProfiles = data.profiles;
  const entries: Array<Record<string, unknown>> = [];
  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      if (isPlainRecord(item)) entries.push(item);
    }
  } else if (isPlainRecord(rawProfiles)) {
    for (const [id, item] of Object.entries(rawProfiles)) {
      if (isPlainRecord(item)) entries.push({ ...item, id: str(item.id) || id });
    }
  }
  const seen = new Set<string>();
  const scopes: Array<SapTransportTrackerScope> = [];
  for (const profile of entries) {
    const normalized = normalizeScopeEntry(profile);
    if (normalized === null || seen.has(normalized.scope)) continue;
    seen.add(normalized.scope);
    scopes.push(normalized);
  }
  return scopes;
};

const parseStmsStep = (raw: unknown): SapTransportStmsStep | null => {
  if (!isPlainRecord(raw)) return null;
  const rc = typeof raw.rc === "number" && Number.isFinite(raw.rc) ? raw.rc : null;
  const timestamp = str(raw.timestamp) || null;
  return {
    step: str(raw.step),
    description: str(raw.description),
    rc,
    timestamp,
  };
};

const parseStmsSystem = (raw: unknown): SapTransportStmsSystem | null => {
  if (!isPlainRecord(raw)) return null;
  const rawStatus = str(raw.status).toLowerCase();
  const status: SapTransportStmsSystem["status"] =
    rawStatus === "ok" ||
    rawStatus === "warning" ||
    rawStatus === "error" ||
    rawStatus === "pending"
      ? rawStatus
      : "pending";
  const maxRc = typeof raw.maxRc === "number" && Number.isFinite(raw.maxRc) ? raw.maxRc : null;
  const lastImportedAt = str(raw.lastImportedAt) || null;
  const steps = Array.isArray(raw.steps)
    ? raw.steps.map(parseStmsStep).filter((entry): entry is SapTransportStmsStep => entry !== null)
    : [];
  const rawRole = str(raw.role) || str(raw.system);
  const role = rawRole.toUpperCase() === "QAS" ? "TEST" : rawRole;
  return {
    system: str(raw.system),
    role,
    status,
    maxRc,
    lastImportedAt,
    steps,
  };
};

const parseImportHistory = (raw: unknown): SapTransportImportHistory | null => {
  if (!isPlainRecord(raw)) return null;
  const systems = Array.isArray(raw.systems)
    ? raw.systems
        .map(parseStmsSystem)
        .filter((entry): entry is SapTransportStmsSystem => entry !== null)
    : [];
  return {
    transport: normalizeSapTransportKey(str(raw.transport)),
    available: raw.available === true,
    systems,
  };
};

const parseRouteStage = (raw: unknown): SapTransportStmsRouteStage | null => {
  if (!isPlainRecord(raw)) return null;
  const rawState = str(raw.state).toLowerCase();
  const state: SapTransportStmsRouteStage["state"] =
    rawState === "ok" || rawState === "warning" || rawState === "error" || rawState === "pending"
      ? rawState
      : "pending";
  const rc = typeof raw.rc === "number" && Number.isFinite(raw.rc) ? raw.rc : null;
  const importedAt = str(raw.importedAt) || null;
  const note = str(raw.note);
  return {
    env: normalizeEnvTier(raw.env),
    state,
    rc,
    importedAt,
    system: str(raw.system),
    available: raw.available === true,
    capabilityBlocked: raw.capabilityBlocked === true,
    ...(note.length > 0 ? { note } : {}),
  };
};

const parseRoute = (raw: unknown): ReadonlyArray<SapTransportStmsRouteStage> | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const stages = raw
    .map(parseRouteStage)
    .filter((entry): entry is SapTransportStmsRouteStage => entry !== null);
  return stages.length > 0 ? stages : undefined;
};

const normalizeStatusCode = (raw: Record<string, unknown>, defaultStatus = "D"): string => {
  const code = str(raw.statusCode);
  if (code.length > 0) return code.toUpperCase();
  const status = str(raw.status);
  if (status.toUpperCase() === "RELEASED") return "R";
  if (status.toUpperCase() === "MODIFIABLE") return "D";
  return status || defaultStatus;
};

const parseListItem = (raw: unknown, defaultStatus = "D"): SapTransportListItem | null => {
  if (!isPlainRecord(raw)) return null;
  const key = normalizeSapTransportKey(str(raw.key) || str(raw.number) || str(raw.trkorr));
  if (key.length === 0) return null;
  const title = str(raw.title) || str(raw.text) || str(raw.description) || key;
  const status = normalizeStatusCode(raw, defaultStatus);
  const requestType = str(raw.requestType) || str(raw.type) || "K";
  const requestTypeLabel =
    str(raw.requestTypeLabel) || (requestType.toUpperCase() === "W" ? "Customizing" : "Workbench");
  const updatedAt = str(raw.updatedAt) || str(raw.changedAt) || str(raw.createdAt) || FALLBACK_ISO;
  const createdAt = str(raw.createdAt) || updatedAt;
  const importHistory = parseImportHistory(raw.importHistory);
  const route = parseRoute(raw.route);
  const stmsSummary = str(raw.stmsSummary) || null;
  return {
    key,
    title,
    status,
    requestType,
    requestTypeLabel,
    owner: str(raw.owner) || str(raw.user),
    targetSystem: str(raw.targetSystem) || str(raw.target),
    updatedAt,
    createdAt,
    taskCount: num(raw.taskCount),
    objectCount: num(raw.objectCount ?? raw.total),
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    ...(typeof raw.hasOwnTask === "boolean" ? { hasOwnTask: raw.hasOwnTask } : {}),
    ...(importHistory === null ? {} : { importHistory }),
    ...(route === undefined ? {} : { route }),
    ...(stmsSummary === null ? {} : { stmsSummary }),
  };
};

const parseObjectRecord = (raw: unknown): SapTransportObjectRecord | null => {
  if (!isPlainRecord(raw)) return null;
  const objName = str(raw.objName) || str(raw.objectName) || str(raw.name);
  const object = str(raw.object) || str(raw.objectType) || str(raw.type);
  if (objName.length === 0 && object.length === 0) return null;
  const description = str(raw.description);
  const sapUri = str(raw.sapUri);
  const taskTrkorr = str(raw.taskTrkorr) || str(raw.task);
  return {
    pgmid: str(raw.pgmid) || "R3TR",
    object,
    objName,
    ...(description.length > 0 ? { description } : {}),
    ...(typeof raw.lockFlag === "boolean" ? { lockFlag: raw.lockFlag } : {}),
    ...(sapUri.length > 0 ? { sapUri } : {}),
    ...(taskTrkorr.length > 0 ? { taskTrkorr: normalizeSapTransportKey(taskTrkorr) } : {}),
    ...(typeof raw.navigable === "boolean" ? { navigable: raw.navigable } : {}),
  };
};

const parseTaskRecord = (raw: unknown): SapTransportTaskRecord | null => {
  if (!isPlainRecord(raw)) return null;
  const number = normalizeSapTransportKey(str(raw.number) || str(raw.trkorr));
  if (number.length === 0) return null;
  const objects = Array.isArray(raw.objects)
    ? deduplicateSapTransportObjects(
        raw.objects
          .map(parseObjectRecord)
          .filter((entry): entry is SapTransportObjectRecord => entry !== null),
      )
    : undefined;
  return {
    number,
    owner: str(raw.owner) || str(raw.user),
    status: normalizeStatusCode(raw, "D"),
    description: str(raw.description) || str(raw.text),
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    ...(typeof raw.objectCount === "number" ? { objectCount: raw.objectCount } : {}),
    ...(objects !== undefined ? { objects } : {}),
  };
};

const parseDetail = (
  raw: Record<string, unknown>,
  fallback: { readonly key: string; readonly viewer: string; readonly writable: boolean },
): SapTransportDetail => {
  const key = normalizeSapTransportKey(
    str(raw.key) || str(raw.trkorr) || str(raw.number) || fallback.key,
  );
  const title = str(raw.title) || str(raw.text) || str(raw.description) || key;
  const status = normalizeStatusCode(raw, "D");
  const requestType = str(raw.requestType) || str(raw.type) || "K";
  const requestTypeLabel =
    str(raw.requestTypeLabel) || (requestType.toUpperCase() === "W" ? "Customizing" : "Workbench");
  const updatedAt = str(raw.updatedAt) || str(raw.changedAt) || str(raw.createdAt) || FALLBACK_ISO;
  const createdAt = str(raw.createdAt) || updatedAt;
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks
        .map(parseTaskRecord)
        .filter((entry): entry is SapTransportTaskRecord => entry !== null)
    : [];
  const objects = Array.isArray(raw.objects)
    ? deduplicateSapTransportObjects(
        raw.objects
          .map(parseObjectRecord)
          .filter((entry): entry is SapTransportObjectRecord => entry !== null),
      )
    : [];
  const route = parseRoute(raw.route);
  return {
    viewer: str(raw.viewer) || fallback.viewer,
    writable: typeof raw.writable === "boolean" ? raw.writable : fallback.writable,
    key,
    title,
    status,
    requestType,
    requestTypeLabel,
    owner: str(raw.owner) || str(raw.user),
    targetSystem: str(raw.targetSystem) || str(raw.target),
    updatedAt,
    createdAt,
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    ...(typeof raw.objectsTruncated === "boolean"
      ? { objectsTruncated: raw.objectsTruncated }
      : {}),
    tasks,
    objects,
    ...(route === undefined ? {} : { route }),
    importHistory: parseImportHistory(raw.importHistory),
  };
};

const isUnknownMethodResponse = (
  response: { readonly ok: false; readonly code?: string; readonly error: string },
  method: string,
  hasMethod: (name: string) => boolean,
): boolean =>
  response.code === "not_found" &&
  (!hasMethod(method) || /unknown.*rpc|method not found/iu.test(response.error));

const queryRequestsCopyTransports = (query: string | undefined): boolean => {
  const trimmed = query?.trim();
  if (!trimmed) return false;
  return (
    /(?:^|[^a-z0-9_])copy(?:$|[^a-z0-9_])/iu.test(trimmed) ||
    /^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6,}$/iu.test(trimmed)
  );
};

const extractTransportsFromContext = (data: unknown): Set<string> => {
  const bound = new Set<string>();
  if (!isPlainRecord(data)) return bound;
  const workspaceData = isPlainRecord(data.workspace) ? data.workspace : null;
  const collections = [data.transports, workspaceData?.transports];
  for (const collection of collections) {
    if (!Array.isArray(collection)) continue;
    for (const item of collection) {
      if (typeof item === "string" && item.trim().length > 0) {
        bound.add(normalizeSapTransportKey(item));
      } else if (isPlainRecord(item)) {
        const key = str(item.number) || str(item.trkorr) || str(item.key);
        if (key.length > 0) bound.add(normalizeSapTransportKey(key));
      }
    }
  }
  return bound;
};

export function createSapTransportTrackerBridge(
  deps: SapTransportTrackerBridgeDeps,
): SapTransportTrackerBridge {
  const syncInFlight = new Set<string>();

  const hasGoMethod = (method: string): boolean =>
    deps.goHost.rpcManifest.some((entry) => entry.method === method);

  const getScopes = async (): Promise<SapTransportTrackerScopesResult> => {
    const response = await deps.goHost
      .rpcCall("sap.transports.trackerScopes", {}, PANEL_CALLER)
      .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "RPC failed" }));

    if (response.ok && isPlainRecord(response.data)) {
      const scopes = Array.isArray(response.data.scopes)
        ? response.data.scopes
            .map(normalizeScopeEntry)
            .filter((entry): entry is SapTransportTrackerScope => entry !== null)
        : [];
      const configured =
        typeof response.data.configured === "boolean"
          ? response.data.configured && scopes.length > 0
          : scopes.length > 0;
      return { configured, scopes };
    }

    if (!response.ok && response.code === "not_found") {
      const settingsRes = await deps.goHost
        .rpcCall("sap.settings", {}, PANEL_CALLER)
        .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "RPC failed" }));
      if (settingsRes.ok) {
        const scopes = parseProfilesFromSettings(settingsRes.data);
        return { configured: scopes.length > 0, scopes };
      }
      const fallbackSettings = await deps.goHost
        .settingsGetAll()
        .catch(() => ({}) as Record<string, unknown>);
      const scopes = parseProfilesFromSettings(fallbackSettings);
      return { configured: scopes.length > 0, scopes };
    }

    return { configured: false, scopes: [] };
  };

  const findScopeInfo = async (scope: string): Promise<SapTransportTrackerScope | null> => {
    const normalized = normalizeSapTransportScope(scope);
    const { scopes } = await getScopes();
    return (
      scopes.find(
        (candidate) =>
          normalizeSapTransportScope(candidate.scope) === normalized ||
          normalizeSapTransportScope(candidate.system) === normalized ||
          normalizeSapTransportScope(candidate.profileId) === normalized,
      ) ?? null
    );
  };

  const getProjectScopes = async (project: {
    readonly id: string;
    readonly workspaceRoot: string;
  }): Promise<ReadonlyArray<string>> => {
    const { configured, scopes } = await getScopes();
    if (!configured || scopes.length === 0) return [];

    const byProfileId = new Map<string, string>();
    const bySystem = new Map<string, string>();
    for (const entry of scopes) {
      byProfileId.set(entry.profileId, entry.scope);
      bySystem.set(normalizeSapTransportScope(entry.system), entry.scope);
      bySystem.set(normalizeSapTransportScope(entry.scope), entry.scope);
    }

    const resolved = new Set<string>();
    const addByProfileOrSystem = (profileId?: string | null, system?: string | null) => {
      if (profileId) {
        const match =
          byProfileId.get(profileId) ?? bySystem.get(normalizeSapTransportScope(profileId));
        if (match !== undefined) {
          resolved.add(match);
          return;
        }
      }
      if (system) {
        const match = bySystem.get(normalizeSapTransportScope(system));
        if (match !== undefined) resolved.add(match);
      }
    };

    const projectConfig = deps.projectSettings.get({
      projectId: project.id,
      workspaceRoot: project.workspaceRoot,
    });
    if (projectConfig.defaultProfileId !== null) {
      addByProfileOrSystem(projectConfig.defaultProfileId, null);
    }

    const [{ workspaces }, activeThreads, summaryRes] = await Promise.all([
      deps.workspace.listWorkspaces().catch(() => ({ workspaces: [], truncated: false })),
      Effect.runPromise(deps.host.listActiveThreads().pipe(Effect.orElseSucceed(() => []))),
      deps.goHost
        .rpcCall("sap.bindings.summary", {}, PANEL_CALLER)
        .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" })),
    ]);

    if (summaryRes.ok && isPlainRecord(summaryRes.data)) {
      const projectPaths = new Set<string>();
      const projectWorkspaceIds = new Set<string>();
      for (const ws of workspaces) {
        if (ws.projectId !== project.id) continue;
        projectWorkspaceIds.add(ws.id);
        if (ws.path !== undefined) projectPaths.add(canonicalWorkspacePath(ws.path));
      }
      for (const thread of activeThreads) {
        if (
          thread.projectId !== project.id ||
          thread.deletedAt !== null ||
          thread.archivedAt !== null ||
          thread.worktreePath === null
        ) {
          continue;
        }
        const canonical = canonicalWorkspacePath(thread.worktreePath);
        projectPaths.add(canonical);
        projectWorkspaceIds.add(workspaceIdForPath(canonical));
      }

      for (const [pathKey, rawEntry] of Object.entries(summaryRes.data)) {
        if (!isPlainRecord(rawEntry)) continue;
        const wsId = str(rawEntry.workspaceId);
        const canonicalKey = canonicalWorkspacePath(pathKey);
        if (!projectPaths.has(canonicalKey) && !projectWorkspaceIds.has(wsId)) continue;
        addByProfileOrSystem(str(rawEntry.profileId) || null, str(rawEntry.systemId) || null);
      }
    }

    return [...resolved];
  };

  const listTransports = async (input: SapTransportListInput): Promise<SapTransportListResult> => {
    const scope = normalizeSapTransportScope(input.scope);
    const searchStatus =
      input.state === "open" ? "modifiable" : input.state === "closed" ? "released" : "all";
    const includeCopyTransports = queryRequestsCopyTransports(input.query);
    const explicitOwner = input.owner?.trim() || undefined;
    const searchOwner = input.involvement !== "all" && input.viewer ? input.viewer : explicitOwner;
    const searchResponse = await deps.goHost.rpcCall(
      "sap.transports.search",
      {
        scope,
        status: searchStatus,
        ...(searchOwner ? { owner: searchOwner } : {}),
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(includeCopyTransports ? { includeCopyTransports: true } : {}),
        limit: input.limit,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      },
      PANEL_CALLER,
    );

    if (searchResponse.ok && isPlainRecord(searchResponse.data)) {
      const items = Array.isArray(searchResponse.data.items)
        ? searchResponse.data.items
            .map((entry) => parseListItem(entry))
            .filter((entry): entry is SapTransportListItem => entry !== null)
        : [];
      const nextCursor =
        typeof searchResponse.data.nextCursor === "string" &&
        searchResponse.data.nextCursor.trim().length > 0
          ? searchResponse.data.nextCursor.trim()
          : null;
      return {
        viewer: str(searchResponse.data.viewer) || (input.viewer ?? ""),
        items,
        nextCursor,
      };
    }

    if (
      !searchResponse.ok &&
      !isUnknownMethodResponse(searchResponse, "sap.transports.search", hasGoMethod)
    ) {
      throw new Error(searchResponse.error);
    }

    const response = await deps.goHost.rpcCall(
      "sap.transports.trackerList",
      {
        scope,
        state: input.state,
        involvement: input.involvement,
        ...(input.viewer === undefined ? {} : { viewer: input.viewer }),
        ...(input.query === undefined ? {} : { query: input.query }),
        sort: input.sort,
        limit: input.limit,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      },
      PANEL_CALLER,
    );

    if (response.ok && isPlainRecord(response.data)) {
      const items = Array.isArray(response.data.items)
        ? response.data.items
            .map((entry) => parseListItem(entry))
            .filter((entry): entry is SapTransportListItem => entry !== null)
        : [];
      const nextCursor =
        typeof response.data.nextCursor === "string" && response.data.nextCursor.trim().length > 0
          ? response.data.nextCursor.trim()
          : null;
      return {
        viewer: str(response.data.viewer) || (input.viewer ?? ""),
        items,
        nextCursor,
      };
    }

    if (!response.ok && response.code === "not_found") {
      const scopeInfo = await findScopeInfo(scope);
      if (scopeInfo === null) {
        throw new Error(`SAP-система ${scope} не найдена.`);
      }
      const statuses: ReadonlyArray<"D" | "R"> =
        input.state === "open" ? ["D"] : input.state === "closed" ? ["R"] : ["D", "R"];
      const byKey = new Map<string, SapTransportListItem>();
      for (const status of statuses) {
        const optRes = await deps.goHost.rpcCall(
          "sap.transportOptions",
          {
            profileId: scopeInfo.profileId,
            status,
            ...(input.query ? { query: input.query } : {}),
            includeBound: true,
          },
          PANEL_CALLER,
        );
        if (!optRes.ok) {
          if (statuses.length === 1) throw new Error(optRes.error);
          continue;
        }
        const rawData = optRes.data;
        const rows = Array.isArray(rawData)
          ? rawData
          : isPlainRecord(rawData) && Array.isArray(rawData.transports)
            ? rawData.transports
            : isPlainRecord(rawData) && Array.isArray(rawData.options)
              ? rawData.options
              : isPlainRecord(rawData) && Array.isArray(rawData.items)
                ? rawData.items
                : [];
        for (const row of rows) {
          const item = parseListItem(row, status);
          if (item !== null && !byKey.has(item.key)) {
            byKey.set(item.key, item);
          }
        }
      }

      const viewer = scopeInfo.user || input.viewer || "";
      let items = [...byKey.values()];
      if (input.state === "open") {
        items = items.filter((item) => !isReleasedTransportStatus(item.status));
      } else if (input.state === "closed") {
        items = items.filter((item) => isReleasedTransportStatus(item.status));
      }
      if (input.involvement !== "all" && viewer.length > 0) {
        const wanted = viewer.toLowerCase();
        items = items.filter(
          (item) => item.owner.length === 0 || item.owner.toLowerCase() === wanted,
        );
      } else if (explicitOwner !== undefined) {
        const wanted = explicitOwner.toLowerCase();
        items = items.filter((item) => item.owner.toLowerCase() === wanted);
      }
      if (input.query !== undefined && input.query.trim().length > 0) {
        const needle = input.query.trim().toLowerCase();
        items = items.filter(
          (item) =>
            item.key.toLowerCase().includes(needle) ||
            item.title.toLowerCase().includes(needle) ||
            item.owner.toLowerCase().includes(needle),
        );
      }
      const sortField = input.sort === "created" ? "createdAt" : "updatedAt";
      items.sort((left, right) => right[sortField].localeCompare(left[sortField]));
      const offset =
        input.cursor !== undefined && /^\d+$/u.test(input.cursor)
          ? Number.parseInt(input.cursor, 10)
          : 0;
      const limit = Math.max(1, input.limit);
      const slice = items.slice(offset, offset + limit);
      const nextCursor =
        offset + slice.length < items.length ? String(offset + slice.length) : null;
      return { viewer, items: slice, nextCursor };
    }

    if (!response.ok) {
      throw new Error(response.error);
    }
    throw new Error("Invalid SAP transport list response.");
  };

  const getTransport = async (input: {
    readonly scope: string;
    readonly key: string;
  }): Promise<SapTransportDetail | null> => {
    const scope = normalizeSapTransportScope(input.scope);
    const key = normalizeSapTransportKey(input.key);
    const inspectResponse = await deps.goHost.rpcCall(
      "sap.transports.inspect",
      { scope, trkorr: key, key },
      PANEL_CALLER,
    );

    if (inspectResponse.ok && isPlainRecord(inspectResponse.data)) {
      const scopeInfo = await findScopeInfo(scope);
      const writable = (scopeInfo?.writable ?? true) && deps.getRoleProfile() !== "read-only";
      return parseDetail(inspectResponse.data, {
        key,
        viewer: scopeInfo?.user ?? "",
        writable,
      });
    }

    if (
      !inspectResponse.ok &&
      !isUnknownMethodResponse(inspectResponse, "sap.transports.inspect", hasGoMethod)
    ) {
      if (
        inspectResponse.code === "not_found" ||
        /not[\s_-]?found|не найден/iu.test(inspectResponse.error)
      ) {
        return null;
      }
      throw new Error(inspectResponse.error);
    }

    const response = await deps.goHost.rpcCall(
      "sap.transports.trackerGet",
      { scope, key },
      PANEL_CALLER,
    );

    if (response.ok && isPlainRecord(response.data)) {
      const scopeInfo = await findScopeInfo(scope);
      const writable = (scopeInfo?.writable ?? true) && deps.getRoleProfile() !== "read-only";
      return parseDetail(response.data, {
        key,
        viewer: scopeInfo?.user ?? "",
        writable,
      });
    }

    if (
      !response.ok &&
      response.code === "not_found" &&
      !hasGoMethod("sap.transports.trackerGet")
    ) {
      const scopeInfo = await findScopeInfo(scope);
      if (scopeInfo === null) return null;
      const fallback = await deps.goHost.rpcCall(
        "sap.transport",
        { profileId: scopeInfo.profileId, number: key, allowUnbound: true },
        PANEL_CALLER,
      );
      if (!fallback.ok) {
        if (fallback.code === "not_found" || /not[\s_-]?found|не найден/iu.test(fallback.error)) {
          return null;
        }
        throw new Error(fallback.error);
      }
      if (!isPlainRecord(fallback.data)) return null;
      return parseDetail(fallback.data, {
        key,
        viewer: scopeInfo.user,
        writable: scopeInfo.writable && deps.getRoleProfile() !== "read-only",
      });
    }

    if (
      !response.ok &&
      (response.code === "not_found" || /not[\s_-]?found|не найден/iu.test(response.error))
    ) {
      return null;
    }

    throw new Error(response.ok ? "Invalid SAP transport detail response." : response.error);
  };

  const createTransport = async (
    input: SapTransportCreateInput,
  ): Promise<SapTransportCreateResult> => {
    if (deps.getRoleProfile() === "read-only") {
      throw new Error("ENV_POLICY_DENIED: read-only mode prohibits creating transports.");
    }
    const scope = normalizeSapTransportScope(input.scope);
    const scopeInfo = await findScopeInfo(scope);
    if (scopeInfo !== null && (!scopeInfo.writable || scopeInfo.env !== "DEV")) {
      throw new Error(`ENV_POLICY_DENIED: system ${scope} is not writable (${scopeInfo.env}).`);
    }
    const response = await deps.goHost.rpcCall(
      "sap.transports.trackerCreate",
      {
        scope,
        title: input.title,
        ...(input.packageName === undefined ? {} : { packageName: input.packageName }),
      },
      PANEL_CALLER,
    );
    if (!response.ok) {
      throw new Error(response.error);
    }
    if (!isPlainRecord(response.data)) {
      throw new Error("SAP ADE returned an empty create transport response.");
    }
    const key = normalizeSapTransportKey(
      str(response.data.key) || str(response.data.number) || str(response.data.trkorr),
    );
    if (key.length === 0) {
      throw new Error("SAP ADE did not return a created transport number.");
    }
    const task = str(response.data.task);
    return {
      key,
      title: str(response.data.title) || str(response.data.text) || input.title,
      status: str(response.data.status) || "D",
      owner: str(response.data.owner) || scopeInfo?.user || "",
      ...(task.length > 0 ? { task } : {}),
    };
  };

  const syncIssueTransportToSapWorkspace = async (
    input: SapTransportSyncIssueInput,
  ): Promise<SapTransportSyncIssueResult> => {
    const scope = normalizeSapTransportScope(input.scope);
    const transportNumber = normalizeSapTransportKey(input.transportNumber);
    const guardKey = `${input.threadId}:${scope}:${transportNumber}`;
    if (syncInFlight.has(guardKey)) {
      return { status: "already_bound" };
    }
    syncInFlight.add(guardKey);
    try {
      const detail = await getTransport({ scope, key: transportNumber });
      if (detail === null) {
        return { status: "skipped_not_found" };
      }
      // Released transports stay as reference-only thread issues and must never become the
      // active publication transport of a worktree.
      if (isReleasedTransportStatus(detail.status)) {
        return { status: "skipped_released" };
      }

      const canonicalPath = canonicalWorkspacePath(input.worktreePath);
      const workspaceId = workspaceIdForPath(canonicalPath);

      const { workspaces } = await deps.workspace
        .listWorkspaces()
        .catch(() => ({ workspaces: [], truncated: false }));
      const knownWorkspace = workspaces.find(
        (candidate) =>
          candidate.id === workspaceId ||
          (candidate.path !== undefined &&
            canonicalWorkspacePath(candidate.path) === canonicalPath),
      );
      if (knownWorkspace === undefined && NodeFS.existsSync(canonicalPath)) {
        deps.workspace.registerPendingWorktree({
          workspaceId,
          worktreePath: canonicalPath,
          projectId: input.projectId,
          name: NodePath.basename(canonicalPath) || transportNumber,
        });
      }

      const caller: RpcCaller = {
        surface: "panel",
        contributionId: "sap",
        workspaceId,
        threadId: input.threadId,
      };
      const callerStoreValue = {
        sessionId: "sap-ade-issue-sync",
        canOperate: true,
        isMutating: true,
        caller: { workspaceId, threadId: input.threadId },
      };

      const contextResponse = await runWithSapAdeRpcCaller(callerStoreValue, () =>
        deps.goHost.rpcCall("sap.context", { workspaceId, worktreePath: canonicalPath }, caller),
      );
      if (!contextResponse.ok) {
        return { status: "skipped_error" };
      }

      let attachedProfileId: string | undefined;
      const bindingStatus = classifySapContextBinding(contextResponse.data);
      if (bindingStatus === "unbound") {
        const scopeInfo = await findScopeInfo(scope);
        if (scopeInfo === null) {
          return { status: "skipped_not_found" };
        }
        const attachRes = await runWithSapAdeRpcCaller(callerStoreValue, () =>
          deps.goHost.rpcCall(
            "sap.attach",
            { workspaceId, profileId: scopeInfo.profileId },
            caller,
          ),
        );
        if (!attachRes.ok) {
          return { status: "skipped_error" };
        }
        attachedProfileId = scopeInfo.profileId;
        await materializeTaktWorktreeSkills(canonicalPath).catch(() => undefined);
        deps.publish("sap.binding.changed", {
          workspaceId,
          worktreePath: canonicalPath,
          threadId: input.threadId,
          profileId: scopeInfo.profileId,
        });
      } else if (bindingStatus === "bound") {
        await materializeTaktWorktreeSkills(canonicalPath).catch(() => undefined);
      }

      const existingTransports = extractTransportsFromContext(contextResponse.data);
      if (existingTransports.has(transportNumber)) {
        if (deps.host.syncSapThreadAutoGroup !== undefined) {
          await Effect.runPromise(
            deps.host.syncSapThreadAutoGroup({
              threadId: input.threadId as ThreadId,
              worktreePath: canonicalPath,
              transportId: transportNumber,
              transportTitle: detail.title,
            }),
          ).catch(() => false);
        }
        return {
          status: "already_bound",
          ...(attachedProfileId === undefined ? {} : { attachedProfileId }),
        };
      }

      const bindRes = await runWithSapAdeRpcCaller(callerStoreValue, () =>
        deps.goHost.rpcCall("sap.bindTransport", { workspaceId, number: transportNumber }, caller),
      );
      if (!bindRes.ok) {
        return { status: "skipped_error" };
      }

      if (deps.host.syncSapThreadAutoGroup !== undefined) {
        await Effect.runPromise(
          deps.host.syncSapThreadAutoGroup({
            threadId: input.threadId as ThreadId,
            worktreePath: canonicalPath,
            transportId: transportNumber,
            transportTitle: detail.title,
          }),
        ).catch(() => false);
      }

      deps.publish("sap.binding.changed", {
        workspaceId,
        worktreePath: canonicalPath,
        threadId: input.threadId,
      });
      return {
        status: "bound",
        ...(attachedProfileId === undefined ? {} : { attachedProfileId }),
      };
    } catch {
      return { status: "skipped_error" };
    } finally {
      syncInFlight.delete(guardKey);
    }
  };

  return {
    getScopes,
    getProjectScopes,
    isReadOnlyMode: () => deps.getRoleProfile() === "read-only",
    listTransports,
    getTransport,
    createTransport,
    syncIssueTransportToSapWorkspace,
  };
}
