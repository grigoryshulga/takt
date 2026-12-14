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
    | {
        readonly type: string;
        readonly name: string;
        readonly method?: string | undefined;
      }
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
    | {
        readonly kind: string;
        readonly summary: string;
        readonly at: string;
      }
    | undefined;
  readonly updatedAt: string;
}

const VALID_SURFACES = new Set(["worktree", "diff", "repository", "operations", "view"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

export function normalizeUiContextEnvironment(raw: unknown): SapUiContextLandscapeEnv | undefined {
  const text = boundedString(raw, 32)?.toUpperCase();
  if (!text) return undefined;
  if (text === "PROD" || text === "PRD" || text.includes("PROD")) return "PROD";
  if (
    text === "TEST" ||
    text === "TST" ||
    text === "QA" ||
    text === "QAS" ||
    text.includes("TEST")
  ) {
    return "TEST";
  }
  if (text === "DEV" || text.includes("DEV")) return "DEV";
  return undefined;
}

export function sanitizeSapUiContextInput(
  raw: unknown,
  fallback: {
    readonly workspaceId?: string | undefined;
    readonly threadId?: string | undefined;
  } = {},
): SapUiContextRecord | null {
  if (!isRecord(raw)) return null;
  const workspaceId =
    boundedString(raw.workspaceId, 256) ?? boundedString(fallback.workspaceId, 256);
  if (!workspaceId) return null;

  const rawSurface = boundedString(raw.activeSurface, 32) ?? "worktree";
  const activeSurface = (
    VALID_SURFACES.has(rawSurface) ? rawSurface : "worktree"
  ) as SapUiContextRecord["activeSurface"];

  const threadId = boundedString(raw.threadId, 160) ?? boundedString(fallback.threadId, 160);
  const environment = normalizeUiContextEnvironment(raw.environment);
  const profileId = boundedString(raw.profileId, 120);
  const profileLabel = boundedString(raw.profileLabel, 120);
  const rawTransport = boundedString(raw.transport, 32)?.split(/\s+/)[0]?.toUpperCase();
  const transport = rawTransport && rawTransport !== "$TMP" ? rawTransport : undefined;
  const worktreeTab = boundedString(raw.worktreeTab, 40);

  let activeObject: SapUiContextRecord["activeObject"];
  if (isRecord(raw.activeObject)) {
    const type = boundedString(raw.activeObject.type, 16)?.toUpperCase();
    const name = boundedString(raw.activeObject.name, 120)?.toUpperCase();
    const method = boundedString(raw.activeObject.method, 80);
    if (type && name) {
      activeObject = { type, name, ...(method ? { method } : {}) };
    }
  }

  let activeTable: SapUiContextRecord["activeTable"];
  if (isRecord(raw.activeTable)) {
    const tableName = boundedString(raw.activeTable.tableName, 64)?.toUpperCase();
    const mode =
      raw.activeTable.mode === "data" || raw.activeTable.mode === "struct"
        ? raw.activeTable.mode
        : undefined;
    const where = boundedString(raw.activeTable.where, 240);
    if (tableName) {
      activeTable = {
        tableName,
        ...(mode ? { mode } : {}),
        ...(where ? { where } : {}),
      };
    }
  }

  let activeDump: SapUiContextRecord["activeDump"];
  if (isRecord(raw.activeDump)) {
    const date = boundedString(raw.activeDump.date, 32);
    const time = boundedString(raw.activeDump.time, 32);
    const user = boundedString(raw.activeDump.user, 40);
    const runtimeError = boundedString(raw.activeDump.runtimeError, 80);
    const program = boundedString(raw.activeDump.program, 80);
    if (date && time && user) {
      activeDump = {
        date,
        time,
        user,
        ...(runtimeError ? { runtimeError } : {}),
        ...(program ? { program } : {}),
      };
    }
  }

  let activeDiff: SapUiContextRecord["activeDiff"];
  if (isRecord(raw.activeDiff)) {
    const proposalId = boundedString(raw.activeDiff.proposalId, 120);
    const title = boundedString(raw.activeDiff.title, 160);
    const diffTransport = boundedString(raw.activeDiff.transport, 32)?.toUpperCase();
    if (proposalId || title || diffTransport) {
      activeDiff = {
        ...(proposalId ? { proposalId } : {}),
        ...(title ? { title } : {}),
        ...(diffTransport ? { transport: diffTransport } : {}),
      };
    }
  }

  let lastAction: SapUiContextRecord["lastAction"];
  if (isRecord(raw.lastAction)) {
    const kind = boundedString(raw.lastAction.kind, 40);
    const summary = boundedString(raw.lastAction.summary, 240);
    const at = boundedString(raw.lastAction.at, 64) ?? new Date().toISOString();
    if (kind && summary) {
      lastAction = { kind, summary, at };
    }
  }

  return {
    workspaceId,
    ...(threadId ? { threadId } : {}),
    ...(environment ? { environment } : {}),
    ...(profileId ? { profileId } : {}),
    ...(profileLabel ? { profileLabel } : {}),
    ...(transport ? { transport } : {}),
    activeSurface,
    ...(worktreeTab ? { worktreeTab } : {}),
    ...(activeObject ? { activeObject } : {}),
    ...(activeTable ? { activeTable } : {}),
    ...(activeDump ? { activeDump } : {}),
    ...(activeDiff ? { activeDiff } : {}),
    ...(lastAction ? { lastAction } : {}),
    updatedAt: boundedString(raw.updatedAt, 64) ?? new Date().toISOString(),
  };
}

export interface SapAdeUiContextStore {
  set(record: SapUiContextRecord): SapUiContextRecord;
  get(query: {
    readonly workspaceId?: string | undefined;
    readonly threadId?: string | undefined;
  }): SapUiContextRecord | null;
  clearWorkspace(workspaceId: string): void;
}

export function createSapAdeUiContextStore(maxEntries = 128): SapAdeUiContextStore {
  const byWorkspaceId = new Map<string, SapUiContextRecord>();
  const byThreadId = new Map<string, SapUiContextRecord>();

  const touch = <K, V>(map: Map<K, V>, key: K, value: V) => {
    map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  return {
    set(record) {
      touch(byWorkspaceId, record.workspaceId, record);
      if (record.threadId) {
        touch(byThreadId, record.threadId, record);
      }
      return record;
    },
    get(query) {
      if (query.threadId) {
        const byThread = byThreadId.get(query.threadId);
        if (byThread) return byThread;
      }
      if (query.workspaceId) {
        return byWorkspaceId.get(query.workspaceId) ?? null;
      }
      return null;
    },
    clearWorkspace(workspaceId) {
      byWorkspaceId.delete(workspaceId);
      for (const [threadId, record] of byThreadId.entries()) {
        if (record.workspaceId === workspaceId) {
          byThreadId.delete(threadId);
        }
      }
    },
  };
}

function isActiveDiffMissingFromTaskContext(
  proposalId: string,
  payload: Record<string, unknown>,
): boolean {
  if (payload.pendingProposalsCount === 0) {
    return true;
  }
  if (Array.isArray(payload.pendingProposals)) {
    const present = payload.pendingProposals.some(
      (entry) => isRecord(entry) && (entry.id === proposalId || entry.proposalId === proposalId),
    );
    if (!present) return true;
  }
  return false;
}

export function reconcileUiContextWithTaskContext(
  uiContext: SapUiContextRecord,
  taskContextPayload: unknown,
): SapUiContextRecord {
  const proposalId = uiContext.activeDiff?.proposalId;
  if (!proposalId || !isRecord(taskContextPayload)) {
    return uiContext;
  }
  if (!isActiveDiffMissingFromTaskContext(proposalId, taskContextPayload)) {
    return uiContext;
  }
  const { activeDiff: _dropped, ...rest } = uiContext;
  return rest;
}

export function extractSapTaskContextPayload(response: unknown): Record<string, unknown> | null {
  if (!isRecord(response) || response.error !== undefined) return null;
  const result = response.result;
  if (!isRecord(result) || result.isError === true) return null;
  if (isRecord(result.structuredContent)) return result.structuredContent;
  if (Array.isArray(result.content) && result.content.length > 0) {
    const first = result.content[0];
    if (isRecord(first) && first.type === "text" && typeof first.text === "string") {
      try {
        const parsed: unknown = JSON.parse(first.text);
        if (isRecord(parsed)) return parsed;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function enrichSapTaskContextMcpResponse(
  response: unknown,
  uiContext: SapUiContextRecord | null,
): unknown {
  if (uiContext === null || !isRecord(response) || response.error !== undefined) {
    return response;
  }
  const result = response.result;
  if (!isRecord(result) || result.isError === true) {
    return response;
  }

  let nextStructured = result.structuredContent;
  if (isRecord(result.structuredContent)) {
    const effectiveUiContext = reconcileUiContextWithTaskContext(
      uiContext,
      result.structuredContent,
    );
    nextStructured = {
      ...result.structuredContent,
      uiContext: effectiveUiContext,
    };
  }

  let nextContent = result.content;
  if (Array.isArray(result.content) && result.content.length > 0) {
    const first = result.content[0];
    if (isRecord(first) && first.type === "text" && typeof first.text === "string") {
      try {
        const parsed: unknown = JSON.parse(first.text);
        if (isRecord(parsed)) {
          const effectiveUiContext = reconcileUiContextWithTaskContext(uiContext, parsed);
          const updatedFirst = {
            ...first,
            text: JSON.stringify({ ...parsed, uiContext: effectiveUiContext }),
          };
          nextContent = [updatedFirst, ...result.content.slice(1)];
        }
      } catch {
        // Leave non-JSON text untouched.
      }
    }
  }

  return {
    ...response,
    result: {
      ...result,
      ...(nextStructured !== undefined ? { structuredContent: nextStructured } : {}),
      ...(nextContent !== undefined ? { content: nextContent } : {}),
    },
  };
}
