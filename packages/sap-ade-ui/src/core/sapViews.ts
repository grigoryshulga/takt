import {
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeUnitObjectType,
  objectTypeCode,
  type InspectorViewDocument,
  type TableViewDocument,
} from "./models";
import { SapRpcError, type SapApiClient } from "./sapApiClient";

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const OBJECT_TYPE_RE = /^[A-Z0-9_]{2,10}$/;
const SAP_DATE_RE = /^\d{8}$/;
const SAP_TIME_RE = /^\d{6}$/;

export function normalizeSapDateKey(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const digits = raw.trim().replaceAll("-", "");
  return SAP_DATE_RE.test(digits) ? digits : undefined;
}

export function normalizeSapTimeKey(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const digits = raw.trim().replaceAll(":", "");
  return SAP_TIME_RE.test(digits) ? digits : undefined;
}

export function formatSapTimeColon(hhmmss: string): string {
  const digits = normalizeSapTimeKey(hhmmss);
  if (!digits) return hhmmss;
  return `${digits.slice(0, 2)}:${digits.slice(2, 4)}:${digits.slice(4, 6)}`;
}

export type SapViewDescriptor =
  | {
      readonly kind: "class";
      readonly viewKey: string;
      readonly title: string;
      readonly objectType: string;
      readonly objectName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "whereUsed";
      readonly viewKey: string;
      readonly title: string;
      readonly objectType?: string | undefined;
      readonly objectName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "history";
      readonly viewKey: string;
      readonly title: string;
      readonly objectType: string;
      readonly objectName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "table";
      readonly viewKey: string;
      readonly title: string;
      readonly tableName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "fm";
      readonly viewKey: string;
      readonly title: string;
      readonly objectType: "FUNC";
      readonly functionName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "unit";
      readonly viewKey: string;
      readonly title: string;
      readonly objectType: string;
      readonly objectName: string;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "dumpsList";
      readonly viewKey: string;
      readonly title: string;
      readonly date?: string | undefined;
      readonly program?: string | undefined;
      readonly user?: string | undefined;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "dump";
      readonly viewKey: string;
      readonly title: string;
      readonly date: string;
      readonly time: string;
      readonly user: string;
      readonly runtimeError?: string | undefined;
      readonly profileId?: string | undefined;
    };

export type SapOpenedView =
  | {
      readonly kind: "inspector";
      readonly viewKey: string;
      readonly title: string;
      readonly document: InspectorViewDocument;
      readonly revision: number;
    }
  | {
      readonly kind: "table";
      readonly viewKey: string;
      readonly title: string;
      readonly document: TableViewDocument;
      readonly revision: number;
    }
  | {
      readonly kind: "history";
      readonly viewKey: string;
      readonly title: string;
      readonly target: { readonly type: string; readonly name: string };
      readonly profileId?: string | undefined;
      readonly revision: number;
    }
  | {
      readonly kind: "dumpsList";
      readonly viewKey: string;
      readonly title: string;
      readonly date?: string | undefined;
      readonly program?: string | undefined;
      readonly user?: string | undefined;
      readonly profileId?: string | undefined;
      readonly revision: number;
    }
  | {
      readonly kind: "dump";
      readonly viewKey: string;
      readonly title: string;
      readonly date: string;
      readonly time: string;
      readonly user: string;
      readonly runtimeError?: string | undefined;
      readonly profileId?: string | undefined;
      readonly revision: number;
    };

export type SapOpenViewInput =
  | {
      readonly kind: "inspector";
      readonly document: InspectorViewDocument;
    }
  | {
      readonly kind: "table";
      readonly document: TableViewDocument;
    }
  | {
      readonly kind: "history";
      readonly target: { readonly type: string; readonly name: string };
      readonly profileId?: string | null | undefined;
    }
  | {
      readonly kind: "dumpsList";
      readonly date?: string | undefined;
      readonly program?: string | undefined;
      readonly user?: string | undefined;
      readonly profileId?: string | null | undefined;
    }
  | {
      readonly kind: "dump";
      readonly date: string;
      readonly time: string;
      readonly user: string;
      readonly runtimeError?: string | undefined;
      readonly profileId?: string | null | undefined;
    };

function cleanProfileId(profileId: string | null | undefined): string | undefined {
  const trimmed = typeof profileId === "string" ? profileId.trim() : "";
  if (
    !trimmed ||
    CONTROL_CHAR_RE.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("@") ||
    trimmed.includes(":")
  ) {
    return undefined;
  }
  return trimmed;
}

function isSafeObjectName(name: string): boolean {
  return (
    name.length > 0 &&
    !CONTROL_CHAR_RE.test(name) &&
    !name.includes("..") &&
    !name.includes("\\") &&
    !name.includes(":") &&
    !name.includes("@")
  );
}

function profileSuffix(profileId: string | undefined): string {
  return profileId ? `@${profileId}` : "";
}

export function sapViewSurfaceId(viewKey: string): `sap-view:${string}` {
  return `sap-view:${viewKey}`;
}

export type SapInspectorViewDescriptor = Extract<
  SapViewDescriptor,
  { readonly kind: "class" | "whereUsed" | "fm" | "unit" }
>;
export type SapTableViewDescriptor = Extract<SapViewDescriptor, { readonly kind: "table" }>;
export type SapHistoryViewDescriptor = Extract<SapViewDescriptor, { readonly kind: "history" }>;
export type SapDumpsListViewDescriptor = Extract<SapViewDescriptor, { readonly kind: "dumpsList" }>;
export type SapDumpViewDescriptor = Extract<SapViewDescriptor, { readonly kind: "dump" }>;

export function describeInspectorView(
  rawDoc: InspectorViewDocument,
): SapInspectorViewDescriptor | null {
  const doc = normalizeInspectorDocument(rawDoc);
  const profileId = cleanProfileId(doc.profileId);
  const suffix = profileSuffix(profileId);

  switch (doc.viewKind) {
    case "class": {
      const objectType = objectTypeCode(doc.objectType || "CLAS");
      const objectName = (doc.objectName ?? "").trim().toUpperCase();
      if (!OBJECT_TYPE_RE.test(objectType) || !isSafeObjectName(objectName)) return null;
      return {
        kind: "class",
        viewKey: `class:${objectType}:${objectName}${suffix}`,
        title: objectName,
        objectType,
        objectName,
        ...(profileId ? { profileId } : {}),
      };
    }
    case "whereUsed": {
      const rawType = doc.objectType?.trim() ? objectTypeCode(doc.objectType) : "ANY";
      const objectName = (doc.objectName ?? "").trim().toUpperCase();
      if ((rawType !== "ANY" && !OBJECT_TYPE_RE.test(rawType)) || !isSafeObjectName(objectName)) {
        return null;
      }
      return {
        kind: "whereUsed",
        viewKey: `whereUsed:${rawType}:${objectName}${suffix}`,
        title: `Где используется: ${objectName}`,
        ...(rawType === "ANY" ? {} : { objectType: rawType }),
        objectName,
        ...(profileId ? { profileId } : {}),
      };
    }
    case "fm": {
      const functionName = (doc.functionName ?? doc.objectName ?? "").trim().toUpperCase();
      if (!isSafeObjectName(functionName)) return null;
      return {
        kind: "fm",
        viewKey: `fm:FUNC:${functionName}${suffix}`,
        title: `FM: ${functionName}`,
        objectType: "FUNC",
        functionName,
        ...(profileId ? { profileId } : {}),
      };
    }
    case "unit": {
      const objectType = objectTypeCode(doc.objectType || "CLAS");
      const objectName = (doc.objectName ?? "").trim().toUpperCase();
      if (!OBJECT_TYPE_RE.test(objectType) || !isSafeObjectName(objectName)) return null;
      return {
        kind: "unit",
        viewKey: `unit:${objectType}:${objectName}${suffix}`,
        title: `Unit: ${objectName}`,
        objectType,
        objectName,
        ...(profileId ? { profileId } : {}),
      };
    }
  }
}

export function describeTableView(rawDoc: TableViewDocument): SapTableViewDescriptor | null {
  const doc = normalizeTableDocument(rawDoc);
  const tableName = doc.tableName.trim().toUpperCase();
  if (!isSafeObjectName(tableName)) return null;
  const profileId = cleanProfileId(doc.profileId);
  const suffix = profileSuffix(profileId);
  return {
    kind: "table",
    viewKey: `table:${tableName}${suffix}`,
    title: `SE16: ${tableName}`,
    tableName,
    ...(profileId ? { profileId } : {}),
  };
}

export function describeHistoryView(
  target: { readonly type: string; readonly name: string },
  rawProfileId?: string | null | undefined,
): SapHistoryViewDescriptor | null {
  const objectType = objectTypeCode(target.type || "CLAS");
  const objectName = target.name.trim().toUpperCase();
  if (!OBJECT_TYPE_RE.test(objectType) || !isSafeObjectName(objectName)) return null;
  const profileId = cleanProfileId(rawProfileId);
  const suffix = profileSuffix(profileId);
  return {
    kind: "history",
    viewKey: `history:${objectType}:${objectName}${suffix}`,
    title: `История: ${objectName}`,
    objectType,
    objectName,
    ...(profileId ? { profileId } : {}),
  };
}

export function describeDumpsListView(opts?: {
  readonly date?: string | null | undefined;
  readonly program?: string | null | undefined;
  readonly user?: string | null | undefined;
  readonly profileId?: string | null | undefined;
}): SapDumpsListViewDescriptor {
  const date = normalizeSapDateKey(opts?.date);
  const rawProgram = opts?.program?.trim().toUpperCase() ?? "";
  const program =
    rawProgram && rawProgram !== "ALL" && isSafeObjectName(rawProgram) ? rawProgram : undefined;
  const rawUser = opts?.user?.trim().toUpperCase() ?? "";
  const user = rawUser && isSafeObjectName(rawUser) ? rawUser : undefined;
  const profileId = cleanProfileId(opts?.profileId);
  const suffix = profileSuffix(profileId);
  const viewKey =
    date || program ? `dumps:${date ?? "TODAY"}:${program ?? "ALL"}${suffix}` : `dumps${suffix}`;
  return {
    kind: "dumpsList",
    viewKey,
    title: program ? `Дампы ST22: ${program}` : "Дампы ST22",
    ...(date ? { date } : {}),
    ...(program ? { program } : {}),
    ...(user ? { user } : {}),
    ...(profileId ? { profileId } : {}),
  };
}

export function describeDumpView(input: {
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | null | undefined;
  readonly profileId?: string | null | undefined;
}): SapDumpViewDescriptor | null {
  const date = normalizeSapDateKey(input.date);
  const time = normalizeSapTimeKey(input.time);
  const user = input.user.trim().toUpperCase();
  if (!date || !time || !isSafeObjectName(user)) return null;
  const runtimeError = input.runtimeError?.trim() || undefined;
  const profileId = cleanProfileId(input.profileId);
  const suffix = profileSuffix(profileId);
  return {
    kind: "dump",
    viewKey: `dump:${date}:${time}:${user}${suffix}`,
    title: runtimeError ? `ST22: ${runtimeError}` : `ST22 ${formatSapTimeColon(time)}`,
    date,
    time,
    user,
    ...(runtimeError ? { runtimeError } : {}),
    ...(profileId ? { profileId } : {}),
  };
}

export function parseSapViewKey(rawViewKey: string): SapViewDescriptor | null {
  if (typeof rawViewKey !== "string" || !rawViewKey || CONTROL_CHAR_RE.test(rawViewKey)) {
    return null;
  }
  const trimmed = rawViewKey.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\")) return null;

  let base = trimmed;
  let profileId: string | undefined;
  const atIdx = trimmed.indexOf("@");
  if (atIdx !== -1) {
    if (atIdx === 0 || trimmed.indexOf("@", atIdx + 1) !== -1) return null;
    const parsedProfile = cleanProfileId(trimmed.slice(atIdx + 1));
    if (!parsedProfile) return null;
    profileId = parsedProfile;
    base = trimmed.slice(0, atIdx);
  }

  if (base === "dumps") {
    return describeDumpsListView(profileId ? { profileId } : undefined);
  }

  const firstColon = base.indexOf(":");
  if (firstColon <= 0) return null;
  const kind = base.slice(0, firstColon);
  const rest = base.slice(firstColon + 1);
  if (!rest) return null;

  if (kind === "dumps") {
    const colonIdx = rest.indexOf(":");
    if (colonIdx <= 0) return null;
    const rawDate = rest.slice(0, colonIdx).trim().toUpperCase();
    const rawProgram = rest
      .slice(colonIdx + 1)
      .trim()
      .toUpperCase();
    const date = rawDate === "TODAY" ? undefined : normalizeSapDateKey(rawDate);
    if (rawDate !== "TODAY" && !date) return null;
    if (rawProgram !== "ALL" && !isSafeObjectName(rawProgram)) return null;
    return describeDumpsListView({
      ...(date ? { date } : {}),
      ...(rawProgram !== "ALL" ? { program: rawProgram } : {}),
      ...(profileId ? { profileId } : {}),
    });
  }

  if (kind === "dump") {
    const parts = rest.split(":");
    if (parts.length !== 3) return null;
    const [rawDate, rawTime, rawUser] = parts;
    if (!rawDate || !rawTime || !rawUser) return null;
    return describeDumpView({
      date: rawDate,
      time: rawTime,
      user: rawUser,
      ...(profileId ? { profileId } : {}),
    });
  }

  if (kind === "table") {
    const tableName = rest.trim().toUpperCase();
    if (!isSafeObjectName(tableName)) return null;
    return describeTableView({
      tableName,
      ...(profileId ? { profileId } : {}),
    });
  }

  const secondColon = rest.indexOf(":");
  if (secondColon <= 0) return null;
  const rawType = rest.slice(0, secondColon).trim().toUpperCase();
  const rawName = rest
    .slice(secondColon + 1)
    .trim()
    .toUpperCase();
  if (!isSafeObjectName(rawName)) return null;

  switch (kind) {
    case "class":
      if (!OBJECT_TYPE_RE.test(rawType)) return null;
      return describeInspectorView({
        viewKind: "class",
        objectType: objectTypeCode(rawType),
        objectName: rawName,
        ...(profileId ? { profileId } : {}),
      });
    case "whereUsed":
      if (rawType !== "ANY" && !OBJECT_TYPE_RE.test(rawType)) return null;
      return describeInspectorView({
        viewKind: "whereUsed",
        ...(rawType === "ANY" ? {} : { objectType: objectTypeCode(rawType) }),
        objectName: rawName,
        ...(profileId ? { profileId } : {}),
      });
    case "history":
      if (!OBJECT_TYPE_RE.test(rawType)) return null;
      return describeHistoryView({ type: objectTypeCode(rawType), name: rawName }, profileId);
    case "fm":
      if (rawType !== "FUNC") return null;
      return describeInspectorView({
        viewKind: "fm",
        objectType: "FUNC",
        objectName: rawName,
        functionName: rawName,
        ...(profileId ? { profileId } : {}),
      });
    case "unit":
      if (!OBJECT_TYPE_RE.test(rawType)) return null;
      return describeInspectorView({
        viewKind: "unit",
        objectType: objectTypeCode(rawType),
        objectName: rawName,
        ...(profileId ? { profileId } : {}),
      });
    default:
      return null;
  }
}

export function parseSapViewSurfaceId(surfaceId: string): SapViewDescriptor | null {
  if (typeof surfaceId !== "string" || !surfaceId.startsWith("sap-view:")) return null;
  return parseSapViewKey(surfaceId.slice("sap-view:".length));
}

function isInspectorRecord(value: unknown): value is Partial<InspectorViewDocument> {
  return typeof value === "object" && value !== null && ("viewKind" in value || "kind" in value);
}

function isTableRecord(
  value: unknown,
): value is Partial<TableViewDocument> & { readonly table?: string | undefined } {
  return typeof value === "object" && value !== null && ("tableName" in value || "table" in value);
}

function shouldRethrowOpenInspectorError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof SapRpcError) {
    return !error.deterministicRejection || error.code === "timeout";
  }
  return false;
}

const inFlightViewHydrations = new Map<string, Promise<SapOpenViewInput>>();

export function clearSapViewHydrationCache(): void {
  inFlightViewHydrations.clear();
}

export function hydrateSapViewDescriptor(
  client: SapApiClient,
  workspaceId: string,
  descriptor: SapViewDescriptor,
  opts?: { readonly force?: boolean | undefined },
): Promise<SapOpenViewInput> {
  const cacheKey = `${client.environmentId}\u0000${workspaceId}\u0000${descriptor.viewKey}`;
  if (!opts?.force) {
    const existing = inFlightViewHydrations.get(cacheKey);
    if (existing) return existing;
  }
  const promise = restoreSapViewFromDescriptor(client, workspaceId, descriptor).finally(() => {
    if (inFlightViewHydrations.get(cacheKey) === promise) {
      inFlightViewHydrations.delete(cacheKey);
    }
  });
  inFlightViewHydrations.set(cacheKey, promise);
  return promise;
}

export async function restoreSapViewFromDescriptor(
  client: SapApiClient,
  workspaceId: string,
  descriptor: SapViewDescriptor,
  signal?: AbortSignal | undefined,
): Promise<SapOpenViewInput> {
  const caller = { surface: "panel" as const, contributionId: "repository" as const, workspaceId };

  switch (descriptor.kind) {
    case "history":
      return {
        kind: "history",
        target: { type: descriptor.objectType, name: descriptor.objectName },
        ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
      };

    case "dumpsList":
      return {
        kind: "dumpsList",
        ...(descriptor.date ? { date: descriptor.date } : {}),
        ...(descriptor.program ? { program: descriptor.program } : {}),
        ...(descriptor.user ? { user: descriptor.user } : {}),
        ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
      };

    case "dump":
      return {
        kind: "dump",
        date: descriptor.date,
        time: descriptor.time,
        user: descriptor.user,
        ...(descriptor.runtimeError ? { runtimeError: descriptor.runtimeError } : {}),
        ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
      };

    case "table": {
      const opened = await client.request(
        "sap.view.openTable",
        {
          workspaceId,
          name: descriptor.tableName,
          mode: "data",
          maxRows: 100,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
        { signal, timeoutMs: 60_000, caller },
      );
      if (isTableRecord(opened.document)) {
        const normalized = normalizeTableDocument(opened.document, opened.viewId);
        return {
          kind: "table",
          document: {
            ...normalized,
            tableName: normalized.tableName || descriptor.tableName,
            ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
          },
        };
      }
      return {
        kind: "table",
        document: {
          tableName: descriptor.tableName,
          ...(opened.viewId ? { viewId: opened.viewId } : {}),
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
      };
    }

    case "class": {
      if (!descriptor.profileId) {
        try {
          const opened = await client.request(
            "sap.view.openInspector",
            {
              workspaceId,
              kind: "class",
              name: descriptor.objectName,
              objectType: descriptor.objectType,
            },
            { signal, timeoutMs: 60_000, caller },
          );
          if (isInspectorRecord(opened.document)) {
            return {
              kind: "inspector",
              document: normalizeInspectorDocument(opened.document, opened.viewId),
            };
          }
        } catch (error) {
          if (shouldRethrowOpenInspectorError(error, signal)) throw error;
        }
      }
      const overview = await client.request(
        "sap.classOverview",
        {
          workspaceId,
          name: descriptor.objectName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
        { signal, timeoutMs: 60_000, caller },
      );
      return {
        kind: "inspector",
        document: {
          viewKind: "class",
          objectType: descriptor.objectType,
          objectName: descriptor.objectName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
          overview,
        },
      };
    }

    case "whereUsed": {
      if (!descriptor.profileId) {
        try {
          const opened = await client.request(
            "sap.view.openInspector",
            {
              workspaceId,
              kind: "whereUsed",
              name: descriptor.objectName,
              ...(descriptor.objectType ? { objectType: descriptor.objectType } : {}),
            },
            { signal, timeoutMs: 90_000, caller },
          );
          if (isInspectorRecord(opened.document)) {
            return {
              kind: "inspector",
              document: normalizeInspectorDocument(opened.document, opened.viewId),
            };
          }
        } catch (error) {
          if (shouldRethrowOpenInspectorError(error, signal)) throw error;
        }
      }
      const result = await client.request(
        "sap.whereUsed",
        {
          workspaceId,
          name: descriptor.objectName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
        { signal, timeoutMs: 90_000, caller },
      );
      return {
        kind: "inspector",
        document: {
          viewKind: "whereUsed",
          ...(descriptor.objectType ? { objectType: descriptor.objectType } : {}),
          objectName: descriptor.objectName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
          whereUsed: {
            hits: (Array.isArray(result.hits) ? result.hits : []).map((hit) => {
              const snippets = Array.isArray(hit.snippets)
                ? hit.snippets.map(
                    (snippet: {
                      readonly snippet?: string | undefined;
                      readonly snippetStartLine?: number | undefined;
                      readonly lineNumber?: number | undefined;
                    }) => ({
                      snippet: snippet.snippet ?? null,
                      snippetStartLine: snippet.snippetStartLine ?? null,
                      lineNumber: snippet.lineNumber ?? null,
                    }),
                  )
                : hit.snippet || hit.lineNumber !== undefined || hit.snippetStartLine !== undefined
                  ? [
                      {
                        snippet: hit.snippet ?? null,
                        snippetStartLine: hit.snippetStartLine ?? null,
                        lineNumber: hit.lineNumber ?? null,
                      },
                    ]
                  : [];
              return {
                objectType: hit.objectType ?? null,
                objectName: hit.objectName ?? null,
                name: (hit as { readonly name?: string | null }).name ?? null,
                include: hit.include ?? null,
                evidenceStatus: hit.evidenceStatus ?? null,
                sourceReadError: hit.sourceReadError ?? null,
                sourceLineCount: hit.sourceLineCount ?? null,
                snippets,
              };
            }),
          },
        },
      };
    }

    case "fm": {
      try {
        const opened = await client.request(
          "sap.view.openInspector",
          {
            workspaceId,
            kind: "fm",
            name: descriptor.functionName,
            objectType: "FUNC",
          },
          { signal, timeoutMs: 90_000, caller },
        );
        if (isInspectorRecord(opened.document)) {
          return {
            kind: "inspector",
            document: {
              ...normalizeInspectorDocument(opened.document, opened.viewId),
              ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
            },
          };
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      return {
        kind: "inspector",
        document: {
          viewKind: "fm",
          objectType: "FUNC",
          objectName: descriptor.functionName,
          functionName: descriptor.functionName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
      };
    }

    case "unit": {
      try {
        const opened = await client.request(
          "sap.view.openInspector",
          {
            workspaceId,
            kind: "unit",
            name: descriptor.objectName,
            objectType: normalizeUnitObjectType(descriptor.objectType),
          },
          { signal, timeoutMs: 120_000, caller },
        );
        if (isInspectorRecord(opened.document)) {
          return {
            kind: "inspector",
            document: normalizeInspectorDocument(opened.document, opened.viewId),
          };
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      return {
        kind: "inspector",
        document: {
          viewKind: "unit",
          objectType: descriptor.objectType,
          objectName: descriptor.objectName,
          ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
        },
      };
    }
  }
}
