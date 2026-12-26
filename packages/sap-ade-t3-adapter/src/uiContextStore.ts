// oxlint-disable effecttsgo/global-date -- ephemeral UI focus timestamps are wall-clock ISO strings.
export type SapUiContextLandscapeEnv = "DEV" | "TEST" | "PROD";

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
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const bounded = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? (t.length > max ? t.slice(0, max) : t) : undefined;
};

export function normalizeUiContextEnvironment(raw: unknown): SapUiContextLandscapeEnv | undefined {
  const t = bounded(raw, 32)?.toUpperCase();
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
  const workspaceId = bounded(raw.workspaceId, 256) ?? bounded(fallback.workspaceId, 256);
  if (!workspaceId) return null;
  const rawSurface = bounded(raw.activeSurface, 32) ?? "worktree";
  const rawTr = bounded(raw.transport, 32)?.split(/\s+/)[0]?.toUpperCase();
  const obj =
    isRec(raw.activeObject) &&
    bounded(raw.activeObject.type, 16) &&
    bounded(raw.activeObject.name, 120)
      ? {
          type: bounded(raw.activeObject.type, 16)!.toUpperCase(),
          name: bounded(raw.activeObject.name, 120)!.toUpperCase(),
          ...(bounded(raw.activeObject.method, 80)
            ? { method: bounded(raw.activeObject.method, 80) }
            : {}),
        }
      : undefined;
  const tbl =
    isRec(raw.activeTable) && bounded(raw.activeTable.tableName, 64)
      ? {
          tableName: bounded(raw.activeTable.tableName, 64)!.toUpperCase(),
          ...(raw.activeTable.mode === "data" || raw.activeTable.mode === "struct"
            ? { mode: raw.activeTable.mode as "data" | "struct" }
            : {}),
          ...(bounded(raw.activeTable.where, 240)
            ? { where: bounded(raw.activeTable.where, 240) }
            : {}),
        }
      : undefined;
  const dmp =
    isRec(raw.activeDump) &&
    bounded(raw.activeDump.date, 32) &&
    bounded(raw.activeDump.time, 32) &&
    bounded(raw.activeDump.user, 40)
      ? {
          date: bounded(raw.activeDump.date, 32)!,
          time: bounded(raw.activeDump.time, 32)!,
          user: bounded(raw.activeDump.user, 40)!,
          ...(bounded(raw.activeDump.runtimeError, 80)
            ? { runtimeError: bounded(raw.activeDump.runtimeError, 80) }
            : {}),
          ...(bounded(raw.activeDump.program, 80)
            ? { program: bounded(raw.activeDump.program, 80) }
            : {}),
        }
      : undefined;
  const diff =
    isRec(raw.activeDiff) &&
    (bounded(raw.activeDiff.proposalId, 120) ||
      bounded(raw.activeDiff.title, 160) ||
      bounded(raw.activeDiff.transport, 32))
      ? {
          ...(bounded(raw.activeDiff.proposalId, 120)
            ? { proposalId: bounded(raw.activeDiff.proposalId, 120) }
            : {}),
          ...(bounded(raw.activeDiff.title, 160)
            ? { title: bounded(raw.activeDiff.title, 160) }
            : {}),
          ...(bounded(raw.activeDiff.transport, 32)
            ? { transport: bounded(raw.activeDiff.transport, 32)!.toUpperCase() }
            : {}),
        }
      : undefined;
  const act =
    isRec(raw.lastAction) &&
    bounded(raw.lastAction.kind, 40) &&
    bounded(raw.lastAction.summary, 240)
      ? {
          kind: bounded(raw.lastAction.kind, 40)!,
          summary: bounded(raw.lastAction.summary, 240)!,
          at: bounded(raw.lastAction.at, 64) ?? new Date().toISOString(),
        }
      : undefined;

  return {
    workspaceId,
    ...((bounded(raw.threadId, 160) ?? bounded(fallback.threadId, 160))
      ? { threadId: bounded(raw.threadId, 160) ?? bounded(fallback.threadId, 160) }
      : {}),
    ...(normalizeUiContextEnvironment(raw.environment)
      ? { environment: normalizeUiContextEnvironment(raw.environment) }
      : {}),
    ...(bounded(raw.profileId, 120) ? { profileId: bounded(raw.profileId, 120) } : {}),
    ...(bounded(raw.profileLabel, 120) ? { profileLabel: bounded(raw.profileLabel, 120) } : {}),
    ...(rawTr && rawTr !== "$TMP" ? { transport: rawTr } : {}),
    activeSurface: (VALID_SURFACES.has(rawSurface)
      ? rawSurface
      : "worktree") as SapUiContextRecord["activeSurface"],
    ...(bounded(raw.worktreeTab, 40) ? { worktreeTab: bounded(raw.worktreeTab, 40) } : {}),
    ...(obj ? { activeObject: obj } : {}),
    ...(tbl ? { activeTable: tbl } : {}),
    ...(dmp ? { activeDump: dmp } : {}),
    ...(diff ? { activeDiff: diff } : {}),
    ...(act ? { lastAction: act } : {}),
    updatedAt: bounded(raw.updatedAt, 64) ?? new Date().toISOString(),
  };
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
    get(q) {
      return (
        (q.threadId ? byThread.get(q.threadId) : undefined) ??
        (q.workspaceId ? byWs.get(q.workspaceId) : undefined) ??
        null
      );
    },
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

export function enrichSapTaskContextMcpResponse(
  response: unknown,
  uiContext: SapUiContextRecord | null,
): unknown {
  if (
    !uiContext ||
    !isRec(response) ||
    response.error !== undefined ||
    !isRec(response.result) ||
    response.result.isError === true
  )
    return response;
  const result = response.result;
  const structuredContent = isRec(result.structuredContent)
    ? {
        ...result.structuredContent,
        uiContext: reconcileUiContextWithTaskContext(uiContext, result.structuredContent),
      }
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
            text: JSON.stringify({
              ...parsed,
              uiContext: reconcileUiContextWithTaskContext(uiContext, parsed),
            }),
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
