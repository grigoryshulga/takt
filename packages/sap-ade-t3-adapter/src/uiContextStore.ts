// oxlint-disable effecttsgo/global-date -- ephemeral UI focus timestamps are wall-clock ISO strings.
import { DATAGEN_MCP_SERVER_NAME, DEFAULT_DATAGEN_BASE_URL } from "./mcpSeam.ts";
import { isRec, omitUndef } from "./utils.ts";

export type SapUiContextLandscapeEnv = "DEV" | "TEST" | "PROD";

export interface SapTaskContextDatagen {
  readonly available: boolean;
  readonly standId: string;
  readonly sapTargetEnv?: "DEV_DATA" | "TEST" | "SAND" | undefined;
  readonly reason?: string | undefined;
  readonly webBaseUrl: string;
  readonly mcpServerName: string;
  readonly defaultTeamSlug?: string | undefined;
}

export interface SapTaskContextDatagenOptions {
  readonly webBaseUrl?: string | undefined;
  readonly mcpServerName?: string | undefined;
  readonly defaultTeamSlug?: string | undefined;
}

export interface SapUiContextRecord {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly environment?: SapUiContextLandscapeEnv | undefined;
  readonly profileId?: string | undefined;
  readonly profileLabel?: string | undefined;
  readonly transport?: string | undefined;
  readonly activeSurface: "worktree" | "diff" | "repository" | "operations" | "view";
  readonly worktreeTab?: string | undefined;
  readonly activeObject?:
    | { readonly type: string; readonly name: string; readonly method?: string | undefined }
    | undefined;
  readonly activeTable?:
    | {
        readonly tableName: string;
        readonly mode?: "data" | "struct" | undefined;
        readonly where?: string | undefined;
      }
    | undefined;
  readonly activeDump?:
    | {
        readonly date: string;
        readonly time: string;
        readonly user: string;
        readonly runtimeError?: string | undefined;
        readonly program?: string | undefined;
      }
    | undefined;
  readonly activeDiff?:
    | {
        readonly proposalId?: string | undefined;
        readonly title?: string | undefined;
        readonly transport?: string | undefined;
      }
    | undefined;
  readonly lastAction?:
    | { readonly kind: string; readonly summary: string; readonly at: string }
    | undefined;
  readonly updatedAt: string;
}

export interface SapAdeUiContextStore {
  set(record: SapUiContextRecord): SapUiContextRecord;
  get(query: {
    readonly workspaceId?: string | undefined;
    readonly threadId?: string | undefined;
  }): SapUiContextRecord | null;
  clearWorkspace(workspaceId: string): void;
}

const VALID_SURFACES = new Set(["worktree", "diff", "repository", "operations", "view"]);
const bnd = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
};

export function normalizeUiContextEnvironment(raw: unknown): SapUiContextLandscapeEnv | undefined {
  const t = bnd(raw, 32)?.toUpperCase();
  if (!t) return undefined;
  if (t === "PROD" || t === "PRD" || t.includes("PROD")) return "PROD";
  if (t === "TEST" || t === "TST" || t === "QA" || t === "QAS" || t.includes("TEST")) return "TEST";
  return t === "DEV" || t.includes("DEV") ? "DEV" : undefined;
}

export function sanitizeSapUiContextInput(
  raw: unknown,
  fallback: {
    readonly workspaceId?: string | undefined;
    readonly threadId?: string | undefined;
  } = {},
): SapUiContextRecord | null {
  if (!isRec(raw)) return null;
  const workspaceId = bnd(raw.workspaceId, 256) ?? bnd(fallback.workspaceId, 256);
  if (!workspaceId) return null;
  const rawSurface = bnd(raw.activeSurface, 32) ?? "worktree";
  const rawTr = bnd(raw.transport, 32)?.split(/\s+/)[0]?.toUpperCase();
  const o = isRec(raw.activeObject) ? raw.activeObject : null;
  const t = isRec(raw.activeTable) ? raw.activeTable : null;
  const d = isRec(raw.activeDump) ? raw.activeDump : null;
  const df = isRec(raw.activeDiff) ? raw.activeDiff : null;
  const a = isRec(raw.lastAction) ? raw.lastAction : null;
  const [ot, on] = [bnd(o?.type, 16), bnd(o?.name, 120)];
  const tn = bnd(t?.tableName, 64);
  const [dd, dt, du] = [bnd(d?.date, 32), bnd(d?.time, 32), bnd(d?.user, 40)];
  const [dp, dti, dtr] = [bnd(df?.proposalId, 120), bnd(df?.title, 160), bnd(df?.transport, 32)];
  const [ak, as] = [bnd(a?.kind, 40), bnd(a?.summary, 240)];
  return omitUndef({
    workspaceId,
    threadId: bnd(raw.threadId, 160) ?? bnd(fallback.threadId, 160),
    environment: normalizeUiContextEnvironment(raw.environment),
    profileId: bnd(raw.profileId, 120),
    profileLabel: bnd(raw.profileLabel, 120),
    transport: rawTr && rawTr !== "$TMP" ? rawTr : undefined,
    activeSurface: VALID_SURFACES.has(rawSurface) ? rawSurface : "worktree",
    worktreeTab: bnd(raw.worktreeTab, 40),
    activeObject:
      ot && on
        ? omitUndef({ type: ot.toUpperCase(), name: on.toUpperCase(), method: bnd(o?.method, 80) })
        : undefined,
    activeTable: tn
      ? omitUndef({
          tableName: tn.toUpperCase(),
          mode: t?.mode === "data" || t?.mode === "struct" ? t.mode : undefined,
          where: bnd(t?.where, 240),
        })
      : undefined,
    activeDump:
      dd && dt && du
        ? omitUndef({
            date: dd,
            time: dt,
            user: du,
            runtimeError: bnd(d?.runtimeError, 80),
            program: bnd(d?.program, 80),
          })
        : undefined,
    activeDiff:
      dp || dti || dtr
        ? omitUndef({ proposalId: dp, title: dti, transport: dtr?.toUpperCase() })
        : undefined,
    lastAction:
      ak && as
        ? { kind: ak, summary: as, at: bnd(a?.at, 64) ?? new Date().toISOString() }
        : undefined,
    updatedAt: bnd(raw.updatedAt, 64) ?? new Date().toISOString(),
  }) as unknown as SapUiContextRecord;
}

export function createSapAdeUiContextStore(maxEntries = 128): SapAdeUiContextStore {
  const byWs = new Map<string, SapUiContextRecord>();
  const byThread = new Map<string, SapUiContextRecord>();
  const touch = (map: Map<string, SapUiContextRecord>, k: string, v: SapUiContextRecord) => {
    map.delete(k);
    map.set(k, v);
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };
  return {
    set(record) {
      touch(byWs, record.workspaceId, record);
      if (record.threadId) touch(byThread, record.threadId, record);
      return record;
    },
    get: (q) =>
      (q.threadId ? byThread.get(q.threadId) : undefined) ??
      (q.workspaceId ? byWs.get(q.workspaceId) : undefined) ??
      null,
    clearWorkspace(workspaceId) {
      byWs.delete(workspaceId);
      for (const [tid, rec] of byThread.entries())
        if (rec.workspaceId === workspaceId) byThread.delete(tid);
    },
  };
}

export function reconcileUiContextWithTaskContext(
  uiContext: SapUiContextRecord,
  payload: unknown,
): SapUiContextRecord {
  const id = uiContext.activeDiff?.proposalId;
  if (!id || !isRec(payload)) return uiContext;
  const missing =
    payload.pendingProposalsCount === 0 ||
    (Array.isArray(payload.pendingProposals) &&
      !payload.pendingProposals.some((e) => isRec(e) && (e.id === id || e.proposalId === id)));
  if (!missing) return uiContext;
  const { activeDiff: _dropped, ...rest } = uiContext;
  return rest;
}

export function extractSapTaskContextPayload(response: unknown): Record<string, unknown> | null {
  if (
    !isRec(response) ||
    response.error !== undefined ||
    !isRec(response.result) ||
    response.result.isError === true
  )
    return null;
  if (isRec(response.result.structuredContent)) return response.result.structuredContent;
  const first = Array.isArray(response.result.content) ? response.result.content[0] : null;
  if (isRec(first) && first.type === "text" && typeof first.text === "string") {
    try {
      const parsed: unknown = JSON.parse(first.text);
      return isRec(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

const DATAGEN_PRD_STAND_RE =
  /(?:^|[-_./])(prd|prod|production|прод|[a-z]\dp|[a-z]p\d|p\d{2})(?:$|[-_./])/i;
const DATAGEN_CLIENT_100_RE = /-100$/i;

function isPrdSystemOrStand(system: string | undefined, standId?: string | undefined): boolean {
  const sys = system?.trim() ?? "";
  if (sys && DATAGEN_PRD_STAND_RE.test(sys)) return true;
  const stand = standId?.trim() ?? "";
  if (stand && DATAGEN_PRD_STAND_RE.test(stand)) return true;
  return false;
}

function normalizeDatagenContour(
  raw: unknown,
): "DEV" | "DEV_DATA" | "TEST" | "SAND" | "PRD" | null {
  const s = bnd(raw, 32)?.toUpperCase();
  if (!s) return null;
  if (s === "PRD" || s === "PROD" || s === "PRODUCTION") return "PRD";
  if (s === "DEV_DATA" || s === "DEV-D") return "DEV_DATA";
  if (s === "TEST" || s === "QA" || s === "TST") return "TEST";
  if (s === "SAND" || s === "SANDBOX" || s === "SBX") return "SAND";
  if (s === "DEV") return "DEV";
  return null;
}

function resolveStandIdFromEnvRecord(entry: Record<string, unknown>): string {
  const explicit = bnd(entry.datagenStandId, 64);
  if (explicit) return explicit;
  const sys = bnd(entry.system, 32)?.toLowerCase();
  const client = bnd(entry.client, 16)?.toLowerCase();
  return sys && client ? `${sys}-${client}` : "";
}

export function resolveDatagenTaskContext(
  payload: unknown,
  uiContext: SapUiContextRecord | null,
  options?: SapTaskContextDatagenOptions,
): SapTaskContextDatagen | null {
  if (!isRec(payload)) return null;
  const webBaseUrl = (options?.webBaseUrl?.trim() || DEFAULT_DATAGEN_BASE_URL).replace(/\/+$/, "");
  const mcpServerName = options?.mcpServerName?.trim() || DATAGEN_MCP_SERVER_NAME;
  const defaultTeamSlug = bnd(options?.defaultTeamSlug, 64);
  const existing = isRec(payload.datagen) ? payload.datagen : null;
  const profile = isRec(payload.profile) ? payload.profile : null;
  const envs = isRec(payload.environments)
    ? payload.environments
    : isRec(profile?.environments)
      ? profile.environments
      : null;

  const uiEnv = normalizeDatagenContour(uiContext?.environment);
  const payloadEnv = normalizeDatagenContour(
    payload.env ?? payload.defaultEnv ?? profile?.defaultEnv,
  );
  const activeEnv = uiEnv ?? payloadEnv;

  if (!existing && !envs && payload.bound !== true) return null;

  if (activeEnv === "PRD") {
    return omitUndef({
      available: false,
      standId: "",
      reason: "PRD_FORBIDDEN",
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  // If the user switched the UI focus to a different contour (for example TEST or PROD) than the
  // sidecar's default env, re-resolve from landscape environments; otherwise enrich sidecar output.
  const canUseSidecarDatagen = existing !== null && (uiEnv === null || uiEnv === payloadEnv);
  if (canUseSidecarDatagen) {
    const available = existing.available === true;
    const rawStandId = available ? (bnd(existing.standId, 64) ?? "") : "";
    const sapTargetEnv = normalizeDatagenContour(existing.sapTargetEnv ?? existing.targetEnv);
    if (available && isPrdSystemOrStand(undefined, rawStandId)) {
      return omitUndef({
        available: false,
        standId: "",
        reason: "PRD_FORBIDDEN",
        webBaseUrl,
        mcpServerName,
        defaultTeamSlug: bnd(existing.defaultTeamSlug, 64) ?? defaultTeamSlug,
      }) as unknown as SapTaskContextDatagen;
    }
    if (available && sapTargetEnv === "DEV_DATA" && DATAGEN_CLIENT_100_RE.test(rawStandId)) {
      return omitUndef({
        available: false,
        standId: "",
        reason: "DEV_DATA_NOT_CONFIGURED",
        webBaseUrl,
        mcpServerName,
        defaultTeamSlug: bnd(existing.defaultTeamSlug, 64) ?? defaultTeamSlug,
      }) as unknown as SapTaskContextDatagen;
    }
    const safeTargetEnv =
      sapTargetEnv === "DEV_DATA" || sapTargetEnv === "TEST" || sapTargetEnv === "SAND"
        ? sapTargetEnv
        : undefined;
    return omitUndef({
      available: available && rawStandId.length > 0,
      standId: available ? rawStandId : "",
      sapTargetEnv: available ? safeTargetEnv : undefined,
      reason: available ? undefined : (bnd(existing.reason, 64) ?? "UNAVAILABLE"),
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug: bnd(existing.defaultTeamSlug, 64) ?? defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  if (!activeEnv || !envs) {
    return omitUndef({
      available: false,
      standId: "",
      reason: "ENV_UNKNOWN",
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  const targetContour = activeEnv === "DEV" ? "DEV_DATA" : activeEnv;
  const entry = isRec(envs[targetContour]) ? envs[targetContour] : null;
  if (!entry || entry.enabled === false) {
    return omitUndef({
      available: false,
      standId: "",
      reason: activeEnv === "DEV" ? "DEV_DATA_NOT_CONFIGURED" : "ENV_NOT_CONFIGURED",
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  const standId = resolveStandIdFromEnvRecord(entry);
  if (isPrdSystemOrStand(bnd(entry.system, 32), standId)) {
    return omitUndef({
      available: false,
      standId: "",
      reason: "PRD_FORBIDDEN",
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  if (!standId || (targetContour === "DEV_DATA" && DATAGEN_CLIENT_100_RE.test(standId))) {
    return omitUndef({
      available: false,
      standId: "",
      reason:
        activeEnv === "DEV" || targetContour === "DEV_DATA"
          ? "DEV_DATA_NOT_CONFIGURED"
          : "STAND_ID_UNRESOLVED",
      webBaseUrl,
      mcpServerName,
      defaultTeamSlug,
    }) as unknown as SapTaskContextDatagen;
  }

  return omitUndef({
    available: true,
    standId,
    sapTargetEnv: targetContour,
    webBaseUrl,
    mcpServerName,
    defaultTeamSlug,
  }) as unknown as SapTaskContextDatagen;
}

export function enrichSapTaskContextMcpResponse(
  response: unknown,
  uiContext: SapUiContextRecord | null,
  datagenOptions?: SapTaskContextDatagenOptions,
): unknown {
  if (
    !isRec(response) ||
    response.error !== undefined ||
    !isRec(response.result) ||
    response.result.isError === true
  )
    return response;
  const basePayload = extractSapTaskContextPayload(response);
  const datagen = resolveDatagenTaskContext(basePayload, uiContext, datagenOptions);
  if (!uiContext && !datagen) return response;

  const mergePayload = (target: Record<string, unknown>): Record<string, unknown> => ({
    ...target,
    ...(uiContext ? { uiContext: reconcileUiContextWithTaskContext(uiContext, target) } : {}),
    ...(datagen ? { datagen } : {}),
  });

  const result = response.result;
  const structuredContent = isRec(result.structuredContent)
    ? mergePayload(result.structuredContent)
    : result.structuredContent;
  let content = result.content;
  const first = Array.isArray(result.content) ? result.content[0] : null;
  if (isRec(first) && first.type === "text" && typeof first.text === "string") {
    try {
      const parsed: unknown = JSON.parse(first.text);
      if (isRec(parsed))
        content = [
          {
            ...first,
            text: JSON.stringify(mergePayload(parsed)),
          },
          ...(result.content as unknown[]).slice(1),
        ];
    } catch {}
  }
  return {
    ...response,
    result: {
      ...result,
      ...(structuredContent !== undefined ? { structuredContent } : {}),
      ...(content !== undefined ? { content } : {}),
    },
  };
}
