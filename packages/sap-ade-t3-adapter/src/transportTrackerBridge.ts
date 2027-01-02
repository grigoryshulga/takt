// oxlint-disable effecttsgo/node-builtin-import -- Bridge registers pending worktrees when syncing linked transports.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { RpcCaller, SapAdeMcpRoleProfile } from "@sap-ade/core/ports";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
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
import { collectProjectWorkspaceMatchers, isRec, omitUndef, str } from "./utils.ts";

export interface SapTransportTrackerBridgeDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall" | "rpcManifest" | "settingsGetAll">;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly getRoleProfile: () => SapAdeMcpRoleProfile;
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
}

const PANEL_CALLER: RpcCaller = { surface: "panel", contributionId: "sap" };
const isReleased = (status: string): boolean => /^(R|RELEASED|O)$/i.test(status.trim());
const ENV_MAP: Record<string, SapTransportEnvTier> = {
  DEV: "DEV",
  TEST: "TEST",
  PRD: "PRD",
  PROD: "PRD",
  QAS: "TEST",
  QA: "TEST",
  TST: "TEST",
};

const normalizeScope = (raw: unknown): SapTransportTrackerScope | null => {
  if (!isRec(raw)) return null;
  const profileId = str(raw.profileId) || str(raw.id);
  const system = str(raw.system);
  const scope = normalizeSapTransportScope(str(raw.scope) || system || profileId);
  if (!scope) return null;
  const env: SapTransportEnvTier =
    ENV_MAP[str(raw.env ?? raw.tier).toUpperCase()] ??
    (classifySapEnvironmentTone(raw).toUpperCase() as SapTransportEnvTier);
  const label = (str(raw.label) || str(raw.name) || system || scope)
    .replace(/\s*\(\s*\d{3}\s*\)/gu, "")
    .replace(/\s*\/\s*\d{3}\b/gu, "")
    .replace(/\bQAS\b/giu, "TEST")
    .trim();
  const writable =
    typeof raw.writable === "boolean"
      ? raw.writable && env === "DEV"
      : env === "DEV" && raw.readOnly !== true && raw.allowWrites !== false;
  return {
    scope,
    profileId: profileId || scope,
    system: system || scope,
    client: str(raw.client),
    label,
    user: str(raw.user) || str(raw.username),
    env,
    writable,
  };
};

const normalizeTransportObject = (raw: unknown): SapTransportObjectRecord | null => {
  if (!isRec(raw)) return null;
  const taskTrkorr = str(raw.taskTrkorr);
  const description = str(raw.description);
  const sapUri = str(raw.sapUri);
  return {
    pgmid: str(raw.pgmid) || "R3TR",
    object: str(raw.object) || str(raw.objectType),
    objName: str(raw.objName) || str(raw.objectName),
    ...(description ? { description } : {}),
    lockFlag: Boolean(raw.lockFlag),
    ...(sapUri ? { sapUri } : {}),
    ...(taskTrkorr ? { taskTrkorr: normalizeSapTransportKey(taskTrkorr) } : {}),
    navigable: Boolean(raw.navigable),
  };
};

const normalizeTransportTask = (raw: unknown): SapTransportTaskRecord | null => {
  if (!isRec(raw)) return null;
  const objects = Array.isArray(raw.objects)
    ? raw.objects
        .map(normalizeTransportObject)
        .filter((o): o is SapTransportObjectRecord => o !== null)
    : undefined;
  return {
    number: normalizeSapTransportKey(str(raw.number) || str(raw.trkorr)),
    owner: str(raw.owner),
    status: str(raw.statusCode) || str(raw.status) || "D",
    description: str(raw.description) || str(raw.text),
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    ...(typeof raw.objectCount === "number" ? { objectCount: raw.objectCount } : {}),
    ...(objects !== undefined ? { objects } : {}),
  };
};

const normalizeTransportListItem = (raw: unknown): SapTransportListItem | null => {
  if (!isRec(raw)) return null;
  const key = normalizeSapTransportKey(str(raw.key) || str(raw.trkorr) || str(raw.number));
  if (!key) return null;
  const createdAt = str(raw.createdAt);
  const updatedAt = str(raw.updatedAt) || str(raw.changedAt) || createdAt;
  const importHistory = isRec(raw.importHistory)
    ? (raw.importHistory as unknown as SapTransportImportHistory)
    : raw.importHistory === null
      ? null
      : undefined;
  const stmsSummary =
    typeof raw.stmsSummary === "string"
      ? raw.stmsSummary
      : raw.stmsSummary === null
        ? null
        : undefined;
  return {
    key,
    title: str(raw.title) || str(raw.description) || str(raw.text),
    status: str(raw.statusCode) || str(raw.status),
    requestType: str(raw.requestType) || str(raw.type),
    requestTypeLabel: str(raw.requestTypeLabel),
    owner: str(raw.owner),
    targetSystem: str(raw.targetSystem),
    createdAt,
    updatedAt,
    taskCount: typeof raw.taskCount === "number" ? raw.taskCount : 0,
    objectCount: typeof raw.objectCount === "number" ? raw.objectCount : 0,
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    ...(typeof raw.hasOwnTask === "boolean" ? { hasOwnTask: raw.hasOwnTask } : {}),
    ...(Array.isArray(raw.route)
      ? { route: raw.route as ReadonlyArray<SapTransportStmsRouteStage> }
      : {}),
    ...(importHistory !== undefined ? { importHistory } : {}),
    ...(stmsSummary !== undefined ? { stmsSummary } : {}),
  };
};

const normalizeTransportDetail = (
  raw: Record<string, unknown>,
  fallbackKey: string,
  scopeInfo: SapTransportTrackerScope | null,
  isReadOnly: boolean,
): SapTransportDetail => {
  const createdAt = str(raw.createdAt);
  const updatedAt = str(raw.updatedAt) || str(raw.changedAt) || createdAt;
  return {
    key: normalizeSapTransportKey(
      str(raw.key) || str(raw.trkorr) || str(raw.number) || fallbackKey,
    ),
    title: str(raw.title) || str(raw.description) || str(raw.text),
    status: str(raw.statusCode) || str(raw.status),
    requestType: str(raw.requestType) || str(raw.type),
    requestTypeLabel: str(raw.requestTypeLabel),
    owner: str(raw.owner),
    targetSystem: str(raw.targetSystem),
    createdAt,
    updatedAt,
    ...(typeof raw.isOwn === "boolean" ? { isOwn: raw.isOwn } : {}),
    viewer: str(raw.viewer) || (scopeInfo?.user ?? ""),
    writable:
      typeof raw.writable === "boolean"
        ? raw.writable
        : (scopeInfo?.writable ?? true) && !isReadOnly,
    ...(typeof raw.objectsTruncated === "boolean"
      ? { objectsTruncated: raw.objectsTruncated }
      : {}),
    tasks: Array.isArray(raw.tasks)
      ? raw.tasks.map(normalizeTransportTask).filter((t): t is SapTransportTaskRecord => t !== null)
      : [],
    objects: Array.isArray(raw.objects)
      ? raw.objects
          .map(normalizeTransportObject)
          .filter((o): o is SapTransportObjectRecord => o !== null)
      : [],
    ...(Array.isArray(raw.route)
      ? { route: raw.route as ReadonlyArray<SapTransportStmsRouteStage> }
      : {}),
    importHistory: isRec(raw.importHistory)
      ? (raw.importHistory as unknown as SapTransportImportHistory)
      : null,
  };
};

export function createSapTransportTrackerBridge(
  deps: SapTransportTrackerBridgeDeps,
): SapTransportTrackerBridge {
  const syncInFlight = new Set<string>();
  const hasGoMethod = (m: string) => deps.goHost.rpcManifest.some((e) => e.method === m);

  const getScopes = async (): Promise<SapTransportTrackerScopesResult> => {
    const res = await deps.goHost
      .rpcCall("sap.transports.trackerScopes", {}, PANEL_CALLER)
      .catch(() => null);
    if (!res?.ok || !isRec(res.data)) return { configured: false, scopes: [] };
    const scopes = (Array.isArray(res.data.scopes) ? res.data.scopes : [])
      .map(normalizeScope)
      .filter((e): e is SapTransportTrackerScope => e !== null);
    return {
      configured:
        (typeof res.data.configured === "boolean" ? res.data.configured : true) &&
        scopes.length > 0,
      scopes,
    };
  };

  const findScopeInfo = async (scope: string): Promise<SapTransportTrackerScope | null> => {
    const norm = normalizeSapTransportScope(scope);
    return (
      (await getScopes()).scopes.find((c) =>
        [c.scope, c.system, c.profileId].some((k) => normalizeSapTransportScope(k) === norm),
      ) ?? null
    );
  };

  const getProjectScopes = async (project: {
    readonly id: string;
    readonly workspaceRoot: string;
  }): Promise<ReadonlyArray<string>> => {
    const { configured, scopes } = await getScopes();
    if (!configured || scopes.length === 0) return [];
    const byKey = new Map<string, string>();
    for (const s of scopes) {
      byKey.set(s.profileId, s.scope);
      byKey.set(normalizeSapTransportScope(s.system), s.scope);
      byKey.set(normalizeSapTransportScope(s.scope), s.scope);
    }
    const resolved = new Set<string>();
    const add = (id?: string | null) => {
      const m = id ? (byKey.get(id) ?? byKey.get(normalizeSapTransportScope(id))) : undefined;
      if (m) resolved.add(m);
    };
    add(
      deps.projectSettings.get({ projectId: project.id, workspaceRoot: project.workspaceRoot })
        .defaultProfileId,
    );

    const [{ workspaces }, threads, sumRes] = await Promise.all([
      deps.workspace.listWorkspaces().catch(() => ({ workspaces: [], truncated: false })),
      Effect.runPromise(deps.host.listActiveThreads().pipe(Effect.orElseSucceed(() => []))),
      deps.goHost.rpcCall("sap.bindings.summary", {}, PANEL_CALLER).catch(() => null),
    ]);
    if (sumRes?.ok && isRec(sumRes.data)) {
      const { paths, wsIds } = collectProjectWorkspaceMatchers(
        project.id,
        undefined,
        workspaces,
        threads,
      );
      for (const [k, raw] of Object.entries(sumRes.data))
        if (isRec(raw) && (paths.has(canonicalWorkspacePath(k)) || wsIds.has(str(raw.workspaceId))))
          add(str(raw.profileId) || str(raw.systemId));
    }
    return [...resolved];
  };

  const listTransports = async (input: SapTransportListInput): Promise<SapTransportListResult> => {
    const scope = normalizeSapTransportScope(input.scope);
    const owner =
      input.involvement !== "all" && input.viewer ? input.viewer : input.owner?.trim() || undefined;
    const includeCopy = Boolean(
      input.query &&
      (/(?:^|[^a-z0-9_])copy(?:$|[^a-z0-9_])/iu.test(input.query) ||
        /^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6,}$/iu.test(input.query.trim())),
    );
    const useSearch =
      hasGoMethod("sap.transports.search") || !hasGoMethod("sap.transports.trackerList");
    const res = await deps.goHost.rpcCall(
      useSearch ? "sap.transports.search" : "sap.transports.trackerList",
      omitUndef(
        useSearch
          ? {
              scope,
              status:
                input.state === "open"
                  ? "modifiable"
                  : input.state === "closed"
                    ? "released"
                    : "all",
              owner,
              query: input.query,
              includeCopyTransports: includeCopy || undefined,
              limit: input.limit,
              cursor: input.cursor,
            }
          : {
              scope,
              state: input.state,
              involvement: input.involvement,
              viewer: input.viewer,
              query: input.query,
              sort: input.sort,
              limit: input.limit,
              cursor: input.cursor,
            },
      ),
      PANEL_CALLER,
    );
    if (!res.ok) throw new Error(res.error);
    if (!isRec(res.data)) throw new Error("Invalid SAP transport list response.");
    return {
      viewer: str(res.data.viewer) || (input.viewer ?? ""),
      items: (Array.isArray(res.data.items) ? res.data.items : [])
        .map(normalizeTransportListItem)
        .filter((item): item is SapTransportListItem => item !== null),
      nextCursor: str(res.data.nextCursor) || null,
    };
  };

  const getTransport = async (input: {
    readonly scope: string;
    readonly key: string;
  }): Promise<SapTransportDetail | null> => {
    const scope = normalizeSapTransportScope(input.scope);
    const key = normalizeSapTransportKey(input.key);
    const useInspect =
      hasGoMethod("sap.transports.inspect") || !hasGoMethod("sap.transports.trackerGet");
    const res = await deps.goHost.rpcCall(
      useInspect ? "sap.transports.inspect" : "sap.transports.trackerGet",
      useInspect ? { scope, trkorr: key, key } : { scope, key },
      PANEL_CALLER,
    );
    if (!res.ok) {
      if (res.code === "not_found" || /not[\s_-]?found|не найден/iu.test(res.error)) return null;
      throw new Error(res.error);
    }
    if (!isRec(res.data)) return null;
    const scopeInfo = await findScopeInfo(scope);
    return normalizeTransportDetail(
      res.data,
      key,
      scopeInfo,
      deps.getRoleProfile() === "read-only",
    );
  };

  const createTransport = async (
    input: SapTransportCreateInput,
  ): Promise<SapTransportCreateResult> => {
    if (deps.getRoleProfile() === "read-only")
      throw new Error("ENV_POLICY_DENIED: read-only mode prohibits creating transports.");
    const scope = normalizeSapTransportScope(input.scope);
    const scopeInfo = await findScopeInfo(scope);
    if (scopeInfo !== null && (!scopeInfo.writable || scopeInfo.env !== "DEV"))
      throw new Error(`ENV_POLICY_DENIED: system ${scope} is not writable (${scopeInfo.env}).`);
    const res = await deps.goHost.rpcCall(
      "sap.transports.trackerCreate",
      omitUndef({ scope, title: input.title, packageName: input.packageName }),
      PANEL_CALLER,
    );
    if (!res.ok) throw new Error(res.error);
    if (!isRec(res.data)) throw new Error("SAP ADE returned an empty create transport response.");
    const key = normalizeSapTransportKey(
      str(res.data.key) || str(res.data.number) || str(res.data.trkorr),
    );
    if (!key) throw new Error("SAP ADE did not return a created transport number.");
    const task = str(res.data.task);
    return {
      key,
      title: str(res.data.title) || str(res.data.text) || input.title,
      status: str(res.data.status) || "D",
      owner: str(res.data.owner) || scopeInfo?.user || "",
      ...(task ? { task } : {}),
    };
  };

  const syncIssueTransportToSapWorkspace = async (
    input: SapTransportSyncIssueInput,
  ): Promise<SapTransportSyncIssueResult> => {
    const scope = normalizeSapTransportScope(input.scope);
    const transportNumber = normalizeSapTransportKey(input.transportNumber);
    const guardKey = `${input.threadId}:${scope}:${transportNumber}`;
    if (syncInFlight.has(guardKey)) return { status: "already_bound" };
    syncInFlight.add(guardKey);
    try {
      const detail = await getTransport({ scope, key: transportNumber });
      if (!detail) return { status: "skipped_not_found" };
      if (isReleased(detail.status)) return { status: "skipped_released" };

      const canonicalPath = canonicalWorkspacePath(input.worktreePath);
      const workspaceId = workspaceIdForPath(canonicalPath);
      const { workspaces } = await deps.workspace
        .listWorkspaces()
        .catch(() => ({ workspaces: [], truncated: false }));
      if (
        !workspaces.some(
          (c) =>
            c.id === workspaceId || (c.path && canonicalWorkspacePath(c.path) === canonicalPath),
        ) &&
        NodeFS.existsSync(canonicalPath)
      )
        deps.workspace.registerPendingWorktree({
          workspaceId,
          worktreePath: canonicalPath,
          projectId: input.projectId,
          name: NodePath.basename(canonicalPath) || transportNumber,
        });

      const caller: RpcCaller = {
        surface: "panel",
        contributionId: "sap",
        workspaceId,
        threadId: input.threadId,
      };
      const storeVal = {
        sessionId: "sap-ade-issue-sync",
        canOperate: true,
        isMutating: true,
        caller: { workspaceId, threadId: input.threadId },
      };
      const callAs = (m: string, p: Record<string, unknown>) =>
        runWithSapAdeRpcCaller(storeVal, () => deps.goHost.rpcCall(m, p, caller));
      const ctx = await callAs("sap.context", { workspaceId, worktreePath: canonicalPath });
      if (!ctx.ok) return { status: "skipped_error" };

      const isSapRepo = deps.projectSettings.get(
        omitUndef({ projectId: input.projectId, workspaceRoot: canonicalPath }),
      ).isSapRepository;
      let attachedProfileId: string | undefined;
      const binding = classifySapContextBinding(ctx.data);
      if (binding === "unbound") {
        const scopeInfo = await findScopeInfo(scope);
        if (!scopeInfo) return { status: "skipped_not_found" };
        if (!(await callAs("sap.attach", { workspaceId, profileId: scopeInfo.profileId })).ok)
          return { status: "skipped_error" };
        attachedProfileId = scopeInfo.profileId;
        if (isSapRepo) await materializeTaktWorktreeSkills(canonicalPath).catch(() => {});
        deps.publish("sap.binding.changed", {
          workspaceId,
          worktreePath: canonicalPath,
          threadId: input.threadId,
          profileId: scopeInfo.profileId,
        });
      } else if (binding === "bound" && isSapRepo)
        await materializeTaktWorktreeSkills(canonicalPath).catch(() => {});

      const rawTrs = isRec(ctx.data)
        ? [
            ctx.data.transports,
            isRec(ctx.data.workspace) ? ctx.data.workspace.transports : null,
          ].flat()
        : [];
      const alreadyBound = rawTrs.some((item) => {
        const k =
          typeof item === "string"
            ? item
            : isRec(item)
              ? str(item.number) || str(item.trkorr) || str(item.key)
              : "";
        return k && normalizeSapTransportKey(k) === transportNumber;
      });
      const syncGroup = () =>
        deps.host.syncSapThreadAutoGroup
          ? Effect.runPromise(
              deps.host.syncSapThreadAutoGroup({
                threadId: input.threadId as ThreadId,
                worktreePath: canonicalPath,
                transportId: transportNumber,
                transportTitle: detail.title,
              }),
            ).catch(() => false)
          : Promise.resolve(false);
      if (alreadyBound) {
        await syncGroup();
        return { status: "already_bound", ...(attachedProfileId ? { attachedProfileId } : {}) };
      }
      if (!(await callAs("sap.bindTransport", { workspaceId, number: transportNumber })).ok)
        return { status: "skipped_error" };
      await syncGroup();
      deps.publish("sap.binding.changed", {
        workspaceId,
        worktreePath: canonicalPath,
        threadId: input.threadId,
      });
      return { status: "bound", ...(attachedProfileId ? { attachedProfileId } : {}) };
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
