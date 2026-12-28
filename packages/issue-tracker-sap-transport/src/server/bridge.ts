import * as Effect from "effect/Effect";
import { IssueTrackerKind, type IssueTrackerAccountId } from "@t3tools/contracts/issue";
import type { IssueLink } from "@t3tools/source-control-core/shared/definition";

export const SAP_TRANSPORT_TRACKER_KIND = IssueTrackerKind.make("sap-transport");
export const SAP_TRANSPORT_TRACKER_HOST = "sap-transport.local";
export const SAP_TRKORR_RE = /^[A-Z0-9]{3}K[0-9A-Z]{6}$/;

export type SapTransportEnvTier = "DEV" | "TEST" | "PRD";
type StmsState = "ok" | "warning" | "error" | "pending";
type ReqType = "K" | "W" | "T" | "S" | string;
type ReqLabel =
  | "Workbench"
  | "Customizing"
  | "Transport of Copies"
  | "Development/Correction"
  | string;

export interface SapTransportTrackerScope {
  readonly scope: string;
  readonly profileId: string;
  readonly system: string;
  readonly client: string;
  readonly label: string;
  readonly user: string;
  readonly env: SapTransportEnvTier;
  readonly writable: boolean;
}
export interface SapTransportTrackerScopesResult {
  readonly configured: boolean;
  readonly scopes: ReadonlyArray<SapTransportTrackerScope>;
}
export interface SapTransportStmsStep {
  readonly step: string;
  readonly description: string;
  readonly rc: number | null;
  readonly timestamp: string | null;
}
export interface SapTransportStmsSystem {
  readonly system: string;
  readonly role: string;
  readonly status: StmsState;
  readonly maxRc: number | null;
  readonly lastImportedAt: string | null;
  readonly steps: ReadonlyArray<SapTransportStmsStep>;
}
export interface SapTransportImportHistory {
  readonly transport: string;
  readonly available: boolean;
  readonly systems: ReadonlyArray<SapTransportStmsSystem>;
}
export interface SapTransportStmsRouteStage {
  readonly env: SapTransportEnvTier;
  readonly state: StmsState;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly available: boolean;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
}
interface SapTransportBase {
  readonly key: string;
  readonly title: string;
  readonly status: "D" | "R" | string;
  readonly requestType: ReqType;
  readonly requestTypeLabel: ReqLabel;
  readonly owner: string;
  readonly targetSystem: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly isOwn?: boolean | undefined;
  readonly route?: ReadonlyArray<SapTransportStmsRouteStage> | undefined;
}
export interface SapTransportListItem extends SapTransportBase {
  readonly taskCount: number;
  readonly objectCount: number;
  readonly hasOwnTask?: boolean | undefined;
  readonly importHistory?: SapTransportImportHistory | null | undefined;
  readonly stmsSummary?: string | null | undefined;
}
export interface SapTransportListInput {
  readonly scope: string;
  readonly state: "open" | "closed" | "all";
  readonly involvement: "all" | "assigned" | "authored" | "mentioned";
  readonly viewer?: string | undefined;
  readonly owner?: string | undefined;
  readonly query?: string | undefined;
  readonly sort: "updated" | "created";
  readonly limit: number;
  readonly cursor?: string | undefined;
}
export interface SapTransportListResult {
  readonly viewer: string;
  readonly items: ReadonlyArray<SapTransportListItem>;
  readonly nextCursor: string | null;
}
export interface SapTransportObjectRecord {
  readonly pgmid: string;
  readonly object: string;
  readonly objName: string;
  readonly description?: string | undefined;
  readonly lockFlag?: boolean | undefined;
  readonly sapUri?: string | undefined;
  readonly taskTrkorr?: string | undefined;
  readonly navigable?: boolean | undefined;
}
export interface SapTransportTaskRecord {
  readonly number: string;
  readonly owner: string;
  readonly status: string;
  readonly description: string;
  readonly isOwn?: boolean | undefined;
  readonly objectCount?: number | undefined;
  readonly objects?: ReadonlyArray<SapTransportObjectRecord> | undefined;
}
export interface SapTransportDetail extends SapTransportBase {
  readonly viewer: string;
  readonly writable: boolean;
  readonly objectsTruncated?: boolean | undefined;
  readonly tasks: ReadonlyArray<SapTransportTaskRecord>;
  readonly objects: ReadonlyArray<SapTransportObjectRecord>;
  readonly importHistory: SapTransportImportHistory | null;
}
export interface SapTransportCreateInput {
  readonly scope: string;
  readonly title: string;
  readonly packageName?: string | undefined;
}
export interface SapTransportCreateResult {
  readonly key: string;
  readonly title: string;
  readonly status: "D" | string;
  readonly owner: string;
  readonly task?: string | undefined;
}
export interface SapTransportSyncIssueInput {
  readonly threadId: string;
  readonly projectId: string;
  readonly worktreePath: string;
  readonly scope: string;
  readonly transportNumber: string;
}
export interface SapTransportSyncIssueResult {
  readonly status:
    | "bound"
    | "already_bound"
    | "skipped_released"
    | "skipped_not_found"
    | "skipped_error";
  readonly attachedProfileId?: string | undefined;
}
export interface SapTransportTrackerBridge {
  readonly getScopes: () => Promise<SapTransportTrackerScopesResult>;
  readonly getProjectScopes?: (p: {
    readonly id: string;
    readonly workspaceRoot: string;
  }) => Promise<ReadonlyArray<string>>;
  readonly isReadOnlyMode?: () => boolean;
  readonly listTransports: (input: SapTransportListInput) => Promise<SapTransportListResult>;
  readonly getTransport: (input: {
    readonly scope: string;
    readonly key: string;
  }) => Promise<SapTransportDetail | null>;
  readonly createTransport: (input: SapTransportCreateInput) => Promise<SapTransportCreateResult>;
  readonly syncIssueTransportToSapWorkspace?: (
    input: SapTransportSyncIssueInput,
  ) => Promise<SapTransportSyncIssueResult>;
}
export interface ProjectTrackerBindingLike {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
  readonly accountId: IssueTrackerAccountId | null;
}

let activeBridge: SapTransportTrackerBridge | null = null;
export const registerActiveSapTransportTrackerBridge = (b: SapTransportTrackerBridge | null) => {
  activeBridge = b;
};
export const getActiveSapTransportTrackerBridge = () => activeBridge;
export const safeTrim = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const normalizeSapTransportScope = (s: string) => safeTrim(s).toLowerCase();
export const normalizeSapTransportKey = (k: string) => safeTrim(k).toUpperCase();
export const isValidSapTransportKey = (k: string) => {
  const n = normalizeSapTransportKey(k);
  return n.length > 0 && !n.startsWith("$");
};

export function parseSapTransportKey(raw: string): string | null {
  const t = safeTrim(raw);
  if (!t) return null;
  if (/^sap:\/\//iu.test(t)) {
    const m = /^sap:\/\/transport\/([^/?#]+)\/?$/iu.exec(t);
    try {
      const d = m ? decodeURIComponent(m[1]!).toUpperCase() : "";
      return SAP_TRKORR_RE.test(d) ? d : null;
    } catch {
      return null;
    }
  }
  const n = t.toUpperCase();
  return SAP_TRKORR_RE.test(n) ? n : null;
}
export const isSapTransportRequestKey = (raw: string) => parseSapTransportKey(raw) !== null;

const isBlank = (v?: string) => {
  const t = safeTrim(v);
  return !t || t === "-";
};
const score = (o: SapTransportObjectRecord) =>
  (isBlank(o.object) ? 0 : 8) +
  (safeTrim(o.taskTrkorr) ? 4 : 0) +
  (o.navigable ? 2 : 0) +
  (safeTrim(o.sapUri) ? 1 : 0) +
  (safeTrim(o.description) ? 1 : 0) +
  (o.lockFlag ? 1 : 0);

const mergeObj = (
  a: SapTransportObjectRecord,
  b: SapTransportObjectRecord,
): SapTransportObjectRecord => {
  const taskTrkorr = safeTrim(a.taskTrkorr) || safeTrim(b.taskTrkorr);
  return {
    pgmid: safeTrim(a.pgmid) || safeTrim(b.pgmid) || "R3TR",
    object: !isBlank(a.object) ? safeTrim(a.object) : !isBlank(b.object) ? safeTrim(b.object) : "",
    objName: safeTrim(a.objName) || safeTrim(b.objName),
    description: safeTrim(a.description) || safeTrim(b.description) || undefined,
    lockFlag: a.lockFlag || b.lockFlag ? true : (a.lockFlag ?? b.lockFlag),
    sapUri: safeTrim(a.sapUri) || safeTrim(b.sapUri) || undefined,
    taskTrkorr: taskTrkorr ? normalizeSapTransportKey(taskTrkorr) : undefined,
    navigable: a.navigable || b.navigable ? true : (a.navigable ?? b.navigable),
  };
};

export function deduplicateSapTransportObjects(
  objects: ReadonlyArray<SapTransportObjectRecord>,
): ReadonlyArray<SapTransportObjectRecord> {
  if (objects.length <= 1) return objects;
  const typed = new Set(
    objects
      .filter((o) => safeTrim(o.objName) && !isBlank(o.object))
      .map((o) => safeTrim(o.objName).toUpperCase()),
  );
  const fb = new Map<string, SapTransportObjectRecord>();
  const out = new Map<string, SapTransportObjectRecord>();
  for (const o of objects) {
    const name = safeTrim(o.objName).toUpperCase();
    const blank = isBlank(o.object);
    if (blank && name && typed.has(name)) {
      const p = fb.get(name);
      fb.set(name, p ? mergeObj(p, o) : o);
      continue;
    }
    const key = `${blank ? "-" : safeTrim(o.object).toUpperCase()}\0${name}`;
    const p = out.get(key);
    out.set(key, !p ? o : score(o) > score(p) ? mergeObj(o, p) : mergeObj(p, o));
  }
  return [...out.values()].map((o) => {
    const e = fb.get(safeTrim(o.objName).toUpperCase());
    return e ? mergeObj(o, e) : o;
  });
}

export const sapTransportIssueUrl = (scope: string, key: string) =>
  `https://${SAP_TRANSPORT_TRACKER_HOST}/transport/${encodeURIComponent(normalizeSapTransportScope(scope))}/${encodeURIComponent(normalizeSapTransportKey(key))}`;

export function parseSapTransportIssueUrl(
  url: URL,
): (IssueLink & { readonly workspace: string }) | null {
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.hostname.toLowerCase() !== SAP_TRANSPORT_TRACKER_HOST
  )
    return null;
  const m = /^\/transport\/([^/]+)\/([^/]+)\/?$/u.exec(url.pathname);
  try {
    const scope = m ? normalizeSapTransportScope(decodeURIComponent(m[1]!)) : "";
    const key = m ? normalizeSapTransportKey(decodeURIComponent(m[2]!)) : "";
    return scope && key
      ? { host: SAP_TRANSPORT_TRACKER_HOST, workspace: SAP_TRANSPORT_TRACKER_HOST, scope, key }
      : null;
  } catch {
    return null;
  }
}

export function appendSapTransportProjectBindings<T extends ProjectTrackerBindingLike>(
  project: { readonly id: string; readonly workspaceRoot: string },
  existing: ReadonlyArray<T>,
): Effect.Effect<ReadonlyArray<T>> {
  const resolveScopes = activeBridge?.getProjectScopes;
  if (!resolveScopes) return Effect.succeed(existing);
  return Effect.promise(() => resolveScopes(project).catch(() => [] as ReadonlyArray<string>)).pipe(
    Effect.map((scopes) => {
      const seen = new Set(
        existing
          .filter((i) => i.tracker === SAP_TRANSPORT_TRACKER_KIND)
          .map((i) => normalizeSapTransportScope(i.scope)),
      );
      const added = scopes
        .map(normalizeSapTransportScope)
        .filter((s) => s && !seen.has(s) && Boolean(seen.add(s)))
        .map(
          (scope) =>
            ({
              tracker: SAP_TRANSPORT_TRACKER_KIND,
              host: SAP_TRANSPORT_TRACKER_HOST,
              scope,
              accountId: null,
            }) as T,
        );
      return added.length ? [...existing, ...added] : existing;
    }),
  );
}
