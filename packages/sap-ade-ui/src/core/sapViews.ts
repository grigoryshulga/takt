// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- browser hydration timers outside Effect.
import {
  normalizeAbapIncludeName,
  normalizeAbapObjectTarget,
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeUnitObjectType,
  objectTypeCode,
  type InspectorViewDocument,
  type TableViewDocument,
} from "./models";
import { SapRpcError, type SapApiClient } from "./sapApiClient";
import type {
  SapAtcCheckResult,
  SapAtcScopeKind,
  SapObjectDetails,
  SapTransportsInspectResult,
} from "./sapRpcTypes";

const CTRL_RE = /[\u0000-\u001f\u007f]/;
const OBJ_TYPE_RE = /^[A-Z0-9_]{2,10}$/;
const DATASET_RE = /^[A-Za-z0-9_-]{3,64}$/;

export const normalizeSapDateKey = (raw: string | null | undefined): string | undefined => {
  const d = raw ? raw.trim().replaceAll("-", "") : "";
  return /^\d{8}$/.test(d) ? d : undefined;
};
export const normalizeSapTimeKey = (raw: string | null | undefined): string | undefined => {
  const d = raw ? raw.trim().replaceAll(":", "") : "";
  return /^\d{6}$/.test(d) ? d : undefined;
};
export const formatSapTimeColon = (hhmmss: string): string => {
  const d = normalizeSapTimeKey(hhmmss);
  return d ? `${d.slice(0, 2)}:${d.slice(2, 4)}:${d.slice(4, 6)}` : hhmmss;
};

type VB = {
  readonly viewKey: string;
  readonly title: string;
  readonly profileId?: string | undefined;
};
type OB = VB & { readonly revision: number };
type Obj = { readonly objectType: string; readonly objectName: string };
type DList = {
  readonly date?: string | undefined;
  readonly program?: string | undefined;
  readonly user?: string | undefined;
};
type Dump = {
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | undefined;
};
type Atc = {
  readonly scopeKind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly variant?: string | undefined;
};
type NP = { readonly profileId?: string | null | undefined };
type Tgt = { readonly target: { readonly type: string; readonly name: string } };

export interface SapDatasetOpenTarget extends NP {
  readonly datasetId: string;
  readonly title?: string | null | undefined;
}
export interface SapTransportOpenTarget extends NP {
  readonly trkorr: string;
  readonly initialInspect?: SapTransportsInspectResult | null | undefined;
}
export interface SapAtcOpenTarget extends NP, Omit<Atc, "scopeKind"> {
  readonly scopeKind?: SapAtcScopeKind | undefined;
  readonly autoRun?: boolean | undefined;
  readonly initialResult?: SapAtcCheckResult | null | undefined;
}

export type SapViewDescriptor =
  | (VB & Obj & { readonly kind: "class" })
  | (VB & {
      readonly kind: "whereUsed";
      readonly objectType?: string | undefined;
      readonly objectName: string;
    })
  | (VB & Obj & { readonly kind: "history" })
  | (VB & { readonly kind: "table"; readonly tableName: string })
  | (VB & { readonly kind: "fm"; readonly objectType: "FUNC"; readonly functionName: string })
  | (VB & Obj & { readonly kind: "unit" })
  | (VB & DList & { readonly kind: "dumpsList" })
  | (VB & Dump & { readonly kind: "dump" })
  | (VB & Atc & { readonly kind: "atc" })
  | (VB & { readonly kind: "transport"; readonly trkorr: string })
  | (VB & Obj & { readonly kind: "ddic" })
  | (VB & { readonly kind: "dataset"; readonly datasetId: string });

export type SapOpenedView =
  | (Omit<OB, "profileId"> & {
      readonly kind: "inspector";
      readonly document: InspectorViewDocument;
    })
  | (Omit<OB, "profileId"> & { readonly kind: "table"; readonly document: TableViewDocument })
  | (OB & Tgt & { readonly kind: "history" })
  | (OB & DList & { readonly kind: "dumpsList" })
  | (OB & Dump & { readonly kind: "dump" })
  | (OB &
      Atc & {
        readonly kind: "atc";
        readonly autoRun?: boolean | undefined;
        readonly initialResult?: SapAtcCheckResult | null | undefined;
      })
  | (OB & {
      readonly kind: "transport";
      readonly trkorr: string;
      readonly initialInspect?: SapTransportsInspectResult | null | undefined;
    })
  | (OB & Tgt & { readonly kind: "ddic"; readonly initialDetails?: SapObjectDetails | undefined });

export type SapOpenViewInput =
  | { readonly kind: "inspector"; readonly document: InspectorViewDocument }
  | { readonly kind: "table"; readonly document: TableViewDocument }
  | (Tgt & NP & { readonly kind: "history" })
  | (DList & NP & { readonly kind: "dumpsList" })
  | (Dump & NP & { readonly kind: "dump" })
  | ({ readonly kind: "atc" } & SapAtcOpenTarget)
  | ({ readonly kind: "transport" } & SapTransportOpenTarget)
  | (Tgt & NP & { readonly kind: "ddic"; readonly initialDetails?: SapObjectDetails | undefined });

type ByKind<K extends SapViewDescriptor["kind"]> = Extract<SapViewDescriptor, { readonly kind: K }>;
export type SapInspectorViewDescriptor = ByKind<"class" | "whereUsed" | "fm" | "unit">;
export type SapTableViewDescriptor = ByKind<"table">;
export type SapHistoryViewDescriptor = ByKind<"history">;
export type SapDumpsListViewDescriptor = ByKind<"dumpsList">;
export type SapDumpViewDescriptor = ByKind<"dump">;
export type SapAtcViewDescriptor = ByKind<"atc">;
export type SapTransportViewDescriptor = ByKind<"transport">;
export type SapDdicViewDescriptor = ByKind<"ddic">;
export type SapDatasetViewDescriptor = ByKind<"dataset">;

const isSafe = (s: string): boolean =>
  s.length > 0 && !CTRL_RE.test(s) && !/[\\:@]/.test(s) && !s.includes("..");
const up = (s: string | null | undefined): string =>
  typeof s === "string" ? s.trim().toUpperCase() : "";
const cleanPid = (id: string | null | undefined): string | undefined => {
  const t = typeof id === "string" ? id.trim() : "";
  return isSafe(t) ? t : undefined;
};
const opt = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
const mk = <T extends SapViewDescriptor>(
  kind: T["kind"],
  baseKey: string,
  title: string,
  rawPid: string | null | undefined,
  rest: Omit<T, "kind" | "viewKey" | "title" | "profileId">,
): T => {
  const profileId = cleanPid(rawPid);
  return {
    kind,
    viewKey: profileId ? `${baseKey}@${profileId}` : baseKey,
    title,
    ...opt(rest as Record<string, unknown>),
    ...(profileId ? { profileId } : {}),
  } as T;
};

export const sapViewSurfaceId = (viewKey: string): `sap-view:${string}` => `sap-view:${viewKey}`;

export function describeInspectorView(
  rawDoc: InspectorViewDocument,
): SapInspectorViewDescriptor | null {
  const doc = normalizeInspectorDocument(rawDoc);
  if (doc.viewKind === "fm") {
    const fn = up(doc.functionName ?? doc.objectName);
    return isSafe(fn)
      ? mk<ByKind<"fm">>("fm", `fm:FUNC:${fn}`, `FM: ${fn}`, doc.profileId, {
          objectType: "FUNC",
          functionName: fn,
        })
      : null;
  }
  if (doc.viewKind === "whereUsed") {
    const raw = up(doc.objectName);
    const inc = normalizeAbapIncludeName(raw);
    const type = inc ? inc.type : doc.objectType?.trim() ? objectTypeCode(doc.objectType) : "ANY";
    const name = inc ? inc.name : raw;
    if ((type !== "ANY" && !OBJ_TYPE_RE.test(type)) || !isSafe(name)) return null;
    return mk<ByKind<"whereUsed">>(
      "whereUsed",
      `whereUsed:${type}:${name}`,
      `Где используется: ${name}`,
      doc.profileId,
      { objectName: name, objectType: type === "ANY" ? undefined : type },
    );
  }
  const n = normalizeAbapObjectTarget(doc.objectType || "CLAS", up(doc.objectName));
  if (!OBJ_TYPE_RE.test(n.type) || !isSafe(n.name)) return null;
  const k = doc.viewKind === "unit" ? "unit" : "class";
  return mk<ByKind<"class" | "unit">>(
    k,
    `${k}:${n.type}:${n.name}`,
    k === "unit" ? `Unit: ${n.name}` : n.name,
    doc.profileId,
    { objectType: n.type, objectName: n.name },
  );
}

export function describeTableView(rawDoc: TableViewDocument): SapTableViewDescriptor | null {
  const doc = normalizeTableDocument(rawDoc);
  const tableName = up(doc.tableName);
  return isSafe(tableName)
    ? mk<SapTableViewDescriptor>(
        "table",
        `table:${tableName}`,
        `SE16: ${tableName}`,
        doc.profileId,
        { tableName },
      )
    : null;
}

export function describeHistoryView(
  target: { readonly type: string; readonly name: string },
  rawPid?: string | null,
): SapHistoryViewDescriptor | null {
  const n = normalizeAbapObjectTarget(target.type || "CLAS", up(target.name));
  return OBJ_TYPE_RE.test(n.type) && isSafe(n.name)
    ? mk<SapHistoryViewDescriptor>(
        "history",
        `history:${n.type}:${n.name}`,
        `История: ${n.name}`,
        rawPid,
        { objectType: n.type, objectName: n.name },
      )
    : null;
}

export function describeDumpsListView(opts?: DList & NP): SapDumpsListViewDescriptor {
  const date = normalizeSapDateKey(opts?.date);
  const rp = up(opts?.program);
  const program = rp && rp !== "ALL" && isSafe(rp) ? rp : undefined;
  const ru = up(opts?.user);
  const user = isSafe(ru) ? ru : undefined;
  const key = date || program ? `dumps:${date ?? "TODAY"}:${program ?? "ALL"}` : "dumps";
  return mk<SapDumpsListViewDescriptor>(
    "dumpsList",
    key,
    program ? `Дампы ST22: ${program}` : "Дампы ST22",
    opts?.profileId,
    { date, program, user },
  );
}

export function describeDumpView(i: {
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | null | undefined;
  readonly profileId?: string | null | undefined;
}): SapDumpViewDescriptor | null {
  const [date, time, user] = [normalizeSapDateKey(i.date), normalizeSapTimeKey(i.time), up(i.user)];
  if (!date || !time || !isSafe(user)) return null;
  const runtimeError = i.runtimeError?.trim() || undefined;
  return mk<SapDumpViewDescriptor>(
    "dump",
    `dump:${date}:${time}:${user}`,
    runtimeError ? `ST22: ${runtimeError}` : `ST22 ${formatSapTimeColon(time)}`,
    i.profileId,
    { date, time, user, runtimeError },
  );
}

export function describeAtcView(i: SapAtcOpenTarget): SapAtcViewDescriptor | null {
  const variant = i.variant?.trim() || undefined;
  const [trkorr, pkgName, objName] = [
    up(i.trkorr) || undefined,
    up(i.packageName) || undefined,
    up(i.objectName) || undefined,
  ];
  const rawType = i.objectType?.trim() ? objectTypeCode(i.objectType) : undefined;
  const scopeKind: SapAtcScopeKind =
    i.scopeKind ??
    (trkorr ? "transport" : rawType === "DEVC" || (pkgName && !objName) ? "package" : "object");
  if (scopeKind === "transport") {
    return trkorr && isSafe(trkorr)
      ? mk<SapAtcViewDescriptor>("atc", `atc:TR:${trkorr}`, `ATC: ${trkorr}`, i.profileId, {
          scopeKind,
          trkorr,
          variant,
        })
      : null;
  }
  if (scopeKind === "package") {
    const packageName = pkgName || objName;
    return packageName && isSafe(packageName)
      ? mk<SapAtcViewDescriptor>(
          "atc",
          `atc:DEVC:${packageName}`,
          `ATC: ${packageName}`,
          i.profileId,
          { scopeKind, objectType: "DEVC", packageName, variant },
        )
      : null;
  }
  const n = objName ? normalizeAbapObjectTarget(rawType ?? "CLAS", objName) : null;
  const ot = n?.type ?? rawType ?? "CLAS";
  return OBJ_TYPE_RE.test(ot) && n?.name && isSafe(n.name)
    ? mk<SapAtcViewDescriptor>("atc", `atc:${ot}:${n.name}`, `ATC: ${n.name}`, i.profileId, {
        scopeKind,
        objectType: ot,
        objectName: n.name,
        variant,
      })
    : null;
}

export function describeTransportView(
  i: SapTransportOpenTarget,
): SapTransportViewDescriptor | null {
  const trkorr = up(i.trkorr);
  return isSafe(trkorr)
    ? mk<SapTransportViewDescriptor>(
        "transport",
        `transport:${trkorr}`,
        `CTS ${trkorr}`,
        i.profileId,
        { trkorr },
      )
    : null;
}

export function describeDdicView(
  target: { readonly type: string; readonly name: string },
  rawPid?: string | null,
): SapDdicViewDescriptor | null {
  const rt = objectTypeCode(target.type);
  const objectType = rt === "STRUCTURE" || rt === "INTTAB" ? "STRU" : rt;
  const objectName = up(target.name);
  return OBJ_TYPE_RE.test(objectType) && isSafe(objectName)
    ? mk<SapDdicViewDescriptor>("ddic", `ddic:${objectType}:${objectName}`, objectName, rawPid, {
        objectType,
        objectName,
      })
    : null;
}

export function describeDatasetView(i: SapDatasetOpenTarget): SapDatasetViewDescriptor | null {
  const datasetId = i.datasetId.trim();
  return DATASET_RE.test(datasetId)
    ? mk<SapDatasetViewDescriptor>(
        "dataset",
        `dataset:${datasetId}`,
        i.title?.trim() || "Данные SAP",
        i.profileId,
        { datasetId },
      )
    : null;
}

export function parseSapViewKey(rawViewKey: string): SapViewDescriptor | null {
  const trimmed = typeof rawViewKey === "string" ? rawViewKey.trim() : "";
  if (!trimmed || CTRL_RE.test(trimmed) || trimmed.includes("..") || trimmed.includes("\\"))
    return null;
  const [base, rawPid, extraAt] = trimmed.split("@");
  if (!base || extraAt !== undefined) return null;
  const profileId = rawPid !== undefined ? cleanPid(rawPid) : undefined;
  if (rawPid !== undefined && !profileId) return null;
  const p = opt({ profileId });
  if (base === "dumps") return describeDumpsListView(p);
  const [kind, ...parts] = base.split(":");
  const rest = parts.join(":");
  if (!kind || !rest) return null;
  if (kind === "table") return describeTableView({ tableName: rest, ...p });
  if (kind === "transport") return describeTransportView({ trkorr: rest, ...p });
  if (kind === "dataset") return describeDatasetView({ datasetId: rest, ...p });
  if (kind === "dump")
    return parts.length === 3 && parts.every(Boolean)
      ? describeDumpView({ date: parts[0]!, time: parts[1]!, user: parts[2]!, ...p })
      : null;
  const [rt, rn] = [up(parts[0]), up(parts.slice(1).join(":"))];
  if (!rt || !rn) return null;
  if (kind === "dumps") {
    const date = rt === "TODAY" ? undefined : normalizeSapDateKey(rt);
    if ((rt !== "TODAY" && !date) || (rn !== "ALL" && !isSafe(rn))) return null;
    return describeDumpsListView({
      ...opt({ date, program: rn === "ALL" ? undefined : rn }),
      ...p,
    });
  }
  if (!isSafe(rn)) return null;
  if (kind === "whereUsed")
    return rt === "ANY" || OBJ_TYPE_RE.test(rt)
      ? describeInspectorView({
          viewKind: "whereUsed",
          objectName: rn,
          ...opt({ objectType: rt === "ANY" ? undefined : objectTypeCode(rt) }),
          ...p,
        })
      : null;
  if (kind === "fm")
    return rt === "FUNC"
      ? describeInspectorView({
          viewKind: "fm",
          objectType: "FUNC",
          objectName: rn,
          functionName: rn,
          ...p,
        })
      : null;
  if (kind === "atc") {
    if (rt === "TR") return describeAtcView({ scopeKind: "transport", trkorr: rn, ...p });
    if (rt === "DEVC") return describeAtcView({ scopeKind: "package", packageName: rn, ...p });
    return OBJ_TYPE_RE.test(rt)
      ? describeAtcView({
          scopeKind: "object",
          objectType: objectTypeCode(rt),
          objectName: rn,
          ...p,
        })
      : null;
  }
  if (!OBJ_TYPE_RE.test(rt)) return null;
  const code = objectTypeCode(rt);
  if (kind === "class" || kind === "unit")
    return describeInspectorView({ viewKind: kind, objectType: code, objectName: rn, ...p });
  if (kind === "history") return describeHistoryView({ type: code, name: rn }, profileId);
  return kind === "ddic" ? describeDdicView({ type: code, name: rn }, profileId) : null;
}

export const parseSapViewSurfaceId = (id: string): SapViewDescriptor | null =>
  typeof id === "string" && id.startsWith("sap-view:") ? parseSapViewKey(id.slice(9)) : null;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const inFlight = new Map<string, Promise<SapOpenViewInput>>();
const pending = new Map<
  string,
  { inFlight: number; until: number; timer: ReturnType<typeof setTimeout> | null }
>();
const pKey = (ws: string, vk: string) => `${ws}\0${vk}`;

function bumpExpiry(ws: string, vk: string, ms: number): void {
  const k = pKey(ws, vk);
  const e = pending.get(k);
  if (!e) return;
  if (e.timer) clearTimeout(e.timer);
  e.until = Math.max(e.until, Date.now() + ms);
  e.timer = setTimeout(() => {
    const cur = pending.get(k);
    if (cur === e && cur.inFlight <= 0 && Date.now() >= cur.until) pending.delete(k);
  }, ms);
}

export function markHydrationViewOpenPending(
  ws: string,
  vk: string,
  opts?: { readonly scheduleExpiry?: boolean | undefined },
): void {
  const k = pKey(ws, vk);
  const e = pending.get(k) ?? { inFlight: 0, until: 0, timer: null };
  pending.set(k, e);
  if (opts?.scheduleExpiry === false) e.inFlight += 1;
  else bumpExpiry(ws, vk, 10_000);
}

export function isHydrationViewOpenPending(ws: string, vk: string): boolean {
  const k = pKey(ws, vk);
  const e = pending.get(k);
  if (!e) return false;
  if (e.inFlight > 0 || Date.now() < e.until) return true;
  if (e.timer) clearTimeout(e.timer);
  pending.delete(k);
  return false;
}

export function consumeHydrationViewOpenPending(ws: string, vk: string): boolean {
  if (!isHydrationViewOpenPending(ws, vk)) return false;
  const e = pending.get(pKey(ws, vk));
  if (e && e.inFlight <= 0) e.until = Math.min(e.until, Date.now() + 250);
  return true;
}

export function clearSapViewHydrationCache(): void {
  inFlight.clear();
  for (const e of pending.values()) if (e.timer) clearTimeout(e.timer);
  pending.clear();
}

export function hydrateSapViewDescriptor(
  client: SapApiClient,
  wsId: string,
  desc: SapViewDescriptor,
  opts?: { readonly force?: boolean | undefined },
): Promise<SapOpenViewInput> {
  const k = `${client.environmentId}\0${wsId}\0${desc.viewKey}`;
  if (!opts?.force && inFlight.has(k)) return inFlight.get(k)!;
  const p = restoreSapViewFromDescriptor(client, wsId, desc).finally(() => {
    if (inFlight.get(k) === p) inFlight.delete(k);
  });
  inFlight.set(k, p);
  return p;
}

export async function restoreSapViewFromDescriptor(
  client: SapApiClient,
  workspaceId: string,
  desc: SapViewDescriptor,
  signal?: AbortSignal,
): Promise<SapOpenViewInput> {
  const caller = { surface: "panel" as const, contributionId: "repository" as const, workspaceId };
  const p = opt({ profileId: desc.profileId });
  const track = <T>(fn: () => Promise<T>): Promise<T> => {
    markHydrationViewOpenPending(workspaceId, desc.viewKey, { scheduleExpiry: false });
    return fn().finally(() => {
      const e = pending.get(pKey(workspaceId, desc.viewKey));
      if (e) {
        e.inFlight = Math.max(0, e.inFlight - 1);
        bumpExpiry(workspaceId, desc.viewKey, 2_000);
      }
    });
  };
  const openInsp = async (
    kind: "class" | "whereUsed" | "fm" | "unit",
    name: string,
    objectType: string | undefined,
    timeoutMs: number,
    rethrow: boolean,
  ): Promise<SapOpenViewInput | null> => {
    try {
      const res = await track(() =>
        client.request(
          "sap.view.openInspector",
          { workspaceId, kind, name, ...opt({ objectType }) },
          { signal, timeoutMs, caller },
        ),
      );
      if (isObj(res.document) && ("viewKind" in res.document || "kind" in res.document)) {
        return {
          kind: "inspector",
          document: {
            ...normalizeInspectorDocument(
              res.document as Partial<InspectorViewDocument>,
              res.viewId,
            ),
            ...p,
          },
        };
      }
    } catch (e) {
      if (
        signal?.aborted ||
        (rethrow && e instanceof SapRpcError && (!e.deterministicRejection || e.code === "timeout"))
      )
        throw e;
    }
    return null;
  };

  switch (desc.kind) {
    case "history":
    case "ddic":
      return { kind: desc.kind, target: { type: desc.objectType, name: desc.objectName }, ...p };
    case "dumpsList":
    case "dump":
    case "atc":
    case "transport": {
      const { viewKey: _v, title: _t, ...rest } = desc;
      return rest;
    }
    case "dataset":
      throw new Error("Dataset views hydrate directly inside SapDataExplorer.");
    case "table": {
      const res = await track(() =>
        client.request(
          "sap.view.openTable",
          { workspaceId, name: desc.tableName, mode: "data", maxRows: 100, ...p },
          { signal, timeoutMs: 60_000, caller },
        ),
      );
      const doc =
        isObj(res.document) && ("tableName" in res.document || "table" in res.document)
          ? normalizeTableDocument(res.document as Partial<TableViewDocument>, res.viewId)
          : { tableName: desc.tableName, ...opt({ viewId: res.viewId }) };
      return {
        kind: "table",
        document: { ...doc, tableName: doc.tableName || desc.tableName, ...p },
      };
    }
    case "class": {
      const opened = !desc.profileId
        ? await openInsp("class", desc.objectName, desc.objectType, 60_000, true)
        : null;
      if (opened) return opened;
      const overview = await client.request(
        "sap.classOverview",
        { workspaceId, name: desc.objectName, ...p },
        { signal, timeoutMs: 60_000, caller },
      );
      return {
        kind: "inspector",
        document: {
          viewKind: "class",
          objectType: desc.objectType,
          objectName: desc.objectName,
          ...p,
          overview,
        },
      };
    }
    case "whereUsed": {
      const opened = !desc.profileId
        ? await openInsp("whereUsed", desc.objectName, desc.objectType, 90_000, true)
        : null;
      if (opened) return opened;
      const res = await client.request(
        "sap.whereUsed",
        { workspaceId, name: desc.objectName, ...p },
        { signal, timeoutMs: 90_000, caller },
      );
      const mkS = (s: {
        readonly snippet?: string | undefined;
        readonly snippetStartLine?: number | undefined;
        readonly lineNumber?: number | undefined;
      }) => ({
        snippet: s.snippet ?? null,
        snippetStartLine: s.snippetStartLine ?? null,
        lineNumber: s.lineNumber ?? null,
      });
      const hits = (Array.isArray(res.hits) ? res.hits : []).map((h) => ({
        objectType: h.objectType ?? null,
        objectName: h.objectName ?? null,
        name: (h as { readonly name?: string | null }).name ?? null,
        include: h.include ?? null,
        evidenceStatus: h.evidenceStatus ?? null,
        sourceReadError: h.sourceReadError ?? null,
        sourceLineCount: h.sourceLineCount ?? null,
        snippets: Array.isArray(h.snippets)
          ? h.snippets.map(mkS)
          : h.snippet || h.lineNumber !== undefined || h.snippetStartLine !== undefined
            ? [mkS(h)]
            : [],
      }));
      return {
        kind: "inspector",
        document: {
          viewKind: "whereUsed",
          objectName: desc.objectName,
          ...opt({ objectType: desc.objectType }),
          ...p,
          whereUsed: { hits },
        },
      };
    }
    case "fm":
      return (
        (await openInsp("fm", desc.functionName, "FUNC", 90_000, false)) ?? {
          kind: "inspector",
          document: {
            viewKind: "fm",
            objectType: "FUNC",
            objectName: desc.functionName,
            functionName: desc.functionName,
            ...p,
          },
        }
      );
    case "unit":
      return (
        (await openInsp(
          "unit",
          desc.objectName,
          normalizeUnitObjectType(desc.objectType),
          120_000,
          false,
        )) ?? {
          kind: "inspector",
          document: {
            viewKind: "unit",
            objectType: desc.objectType,
            objectName: desc.objectName,
            ...p,
          },
        }
      );
  }
}

export interface SapViewOpenedStoreLike {
  readonly byWorkspaceId: Readonly<
    Record<string, { readonly openViews: Readonly<Record<string, unknown>> } | undefined>
  >;
  readonly openSapView: (
    wsId: string,
    view: SapOpenViewInput,
    opts?: { readonly silent?: boolean | undefined },
  ) => unknown;
  readonly openInspector: (wsId: string, doc: InspectorViewDocument) => unknown;
  readonly openTable: (wsId: string, doc: TableViewDocument) => unknown;
}

export function applySapViewOpenedEvent(
  store: SapViewOpenedStoreLike,
  wsId: string,
  event: {
    readonly viewKind: "inspector" | "table";
    readonly viewId?: string | undefined;
    readonly document: Readonly<Record<string, unknown>>;
  },
): void {
  const isI = event.viewKind === "inspector";
  const doc = isI
    ? normalizeInspectorDocument(
        event.document as Partial<InspectorViewDocument>,
        event.viewId || undefined,
      )
    : normalizeTableDocument(
        event.document as Partial<TableViewDocument>,
        event.viewId || undefined,
      );
  const desc = isI
    ? describeInspectorView(doc as InspectorViewDocument)
    : describeTableView(doc as TableViewDocument);
  if (desc && consumeHydrationViewOpenPending(wsId, desc.viewKey)) {
    if (store.byWorkspaceId[wsId]?.openViews[desc.viewKey] !== undefined) {
      store.openSapView(
        wsId,
        isI
          ? { kind: "inspector", document: doc as InspectorViewDocument }
          : { kind: "table", document: doc as TableViewDocument },
        { silent: true },
      );
    }
    return;
  }
  if (isI) store.openInspector(wsId, doc as InspectorViewDocument);
  else store.openTable(wsId, doc as TableViewDocument);
}
