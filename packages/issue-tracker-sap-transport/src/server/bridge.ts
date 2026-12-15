import * as Effect from "effect/Effect";
import { IssueTrackerKind, type IssueTrackerAccountId } from "@t3tools/contracts";
import type { IssueLink } from "@t3tools/source-control-core/shared/definition";

export const SAP_TRANSPORT_TRACKER_KIND = IssueTrackerKind.make("sap-transport");
export const SAP_TRANSPORT_TRACKER_HOST = "sap-transport.local";

export type SapTransportEnvTier = "DEV" | "TEST" | "PRD";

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
  readonly status: "ok" | "warning" | "error" | "pending";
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
  readonly state: "ok" | "warning" | "error" | "pending";
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly available: boolean;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
}

export interface SapTransportListItem {
  readonly key: string;
  readonly title: string;
  readonly status: "D" | "R" | string;
  readonly requestType: "K" | "W" | "T" | "S" | string;
  readonly requestTypeLabel:
    | "Workbench"
    | "Customizing"
    | "Transport of Copies"
    | "Development/Correction"
    | string;
  readonly owner: string;
  readonly targetSystem: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly taskCount: number;
  readonly objectCount: number;
  readonly isOwn?: boolean | undefined;
  readonly hasOwnTask?: boolean | undefined;
  readonly importHistory?: SapTransportImportHistory | null | undefined;
  readonly route?: ReadonlyArray<SapTransportStmsRouteStage> | undefined;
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

export interface SapTransportTaskRecord {
  readonly number: string;
  readonly owner: string;
  readonly status: string;
  readonly description: string;
  readonly isOwn?: boolean | undefined;
  readonly objectCount?: number | undefined;
  readonly objects?: ReadonlyArray<SapTransportObjectRecord> | undefined;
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

export interface SapTransportDetail {
  readonly viewer: string;
  readonly writable: boolean;
  readonly key: string;
  readonly title: string;
  readonly status: "D" | "R" | string;
  readonly requestType: "K" | "W" | "T" | "S" | string;
  readonly requestTypeLabel:
    | "Workbench"
    | "Customizing"
    | "Transport of Copies"
    | "Development/Correction"
    | string;
  readonly owner: string;
  readonly targetSystem: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly isOwn?: boolean | undefined;
  readonly objectsTruncated?: boolean | undefined;
  readonly tasks: ReadonlyArray<SapTransportTaskRecord>;
  readonly objects: ReadonlyArray<SapTransportObjectRecord>;
  readonly route?: ReadonlyArray<SapTransportStmsRouteStage> | undefined;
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
  readonly getProjectScopes?: (project: {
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

let activeBridge: SapTransportTrackerBridge | null = null;

export function registerActiveSapTransportTrackerBridge(
  bridge: SapTransportTrackerBridge | null,
): void {
  activeBridge = bridge;
}

export function getActiveSapTransportTrackerBridge(): SapTransportTrackerBridge | null {
  return activeBridge;
}

export function normalizeSapTransportScope(scope: string): string {
  return scope.trim().toLowerCase();
}

export const SAP_TRKORR_RE = /^[A-Z0-9]{3}K[0-9A-Z]{6}$/;
const SAP_TRANSPORT_URI_RE = /^sap:\/\/transport\/([^/?#]+)\/?$/iu;

export function parseSapTransportKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/^sap:\/\//iu.test(trimmed)) {
    const match = SAP_TRANSPORT_URI_RE.exec(trimmed);
    if (match === null) return null;
    try {
      const decoded = decodeURIComponent(match[1]!).toUpperCase();
      return SAP_TRKORR_RE.test(decoded) ? decoded : null;
    } catch {
      return null;
    }
  }
  const normalized = trimmed.toUpperCase();
  return SAP_TRKORR_RE.test(normalized) ? normalized : null;
}

export function isSapTransportRequestKey(raw: string): boolean {
  return parseSapTransportKey(raw) !== null;
}

export function normalizeSapTransportKey(key: string): string {
  return key.trim().toUpperCase();
}

export function isValidSapTransportKey(key: string): boolean {
  const normalized = normalizeSapTransportKey(key);
  return normalized.length > 0 && !normalized.startsWith("$");
}

function isBlankTransportObjectType(raw: string | undefined): boolean {
  const trimmed = (raw ?? "").trim();
  return trimmed.length === 0 || trimmed === "-";
}

function transportObjectRichness(obj: SapTransportObjectRecord): number {
  let score = 0;
  if (!isBlankTransportObjectType(obj.object)) score += 8;
  if ((obj.taskTrkorr ?? "").trim().length > 0) score += 4;
  if (obj.navigable === true) score += 2;
  if ((obj.sapUri ?? "").trim().length > 0) score += 1;
  if ((obj.description ?? "").trim().length > 0) score += 1;
  if (obj.lockFlag === true) score += 1;
  return score;
}

function mergeTransportObjects(
  primary: SapTransportObjectRecord,
  secondary: SapTransportObjectRecord,
): SapTransportObjectRecord {
  const pgmid = primary.pgmid.trim() || secondary.pgmid.trim() || "R3TR";
  const object = !isBlankTransportObjectType(primary.object)
    ? primary.object.trim()
    : !isBlankTransportObjectType(secondary.object)
      ? secondary.object.trim()
      : "";
  const objName = primary.objName.trim() || secondary.objName.trim();
  const description = (primary.description ?? "").trim() || (secondary.description ?? "").trim();
  const sapUri = (primary.sapUri ?? "").trim() || (secondary.sapUri ?? "").trim();
  const taskTrkorr = (primary.taskTrkorr ?? "").trim() || (secondary.taskTrkorr ?? "").trim();
  const lockFlag =
    primary.lockFlag === true || secondary.lockFlag === true
      ? true
      : (primary.lockFlag ?? secondary.lockFlag);
  const navigable =
    primary.navigable === true || secondary.navigable === true
      ? true
      : (primary.navigable ?? secondary.navigable);

  return {
    pgmid,
    object,
    objName,
    ...(description.length > 0 ? { description } : {}),
    ...(typeof lockFlag === "boolean" ? { lockFlag } : {}),
    ...(sapUri.length > 0 ? { sapUri } : {}),
    ...(taskTrkorr.length > 0 ? { taskTrkorr: normalizeSapTransportKey(taskTrkorr) } : {}),
    ...(typeof navigable === "boolean" ? { navigable } : {}),
  };
}

export function deduplicateSapTransportObjects(
  objects: ReadonlyArray<SapTransportObjectRecord>,
): ReadonlyArray<SapTransportObjectRecord> {
  if (objects.length <= 1) return objects;

  const typedNames = new Set<string>();
  for (const obj of objects) {
    const nameKey = obj.objName.trim().toUpperCase();
    if (nameKey.length > 0 && !isBlankTransportObjectType(obj.object)) {
      typedNames.add(nameKey);
    }
  }

  const typelessFallbackByName = new Map<string, SapTransportObjectRecord>();
  const deduped = new Map<string, SapTransportObjectRecord>();

  for (const obj of objects) {
    const nameKey = obj.objName.trim().toUpperCase();
    const blankType = isBlankTransportObjectType(obj.object);
    if (blankType && nameKey.length > 0 && typedNames.has(nameKey)) {
      const existingFallback = typelessFallbackByName.get(nameKey);
      typelessFallbackByName.set(
        nameKey,
        existingFallback === undefined ? obj : mergeTransportObjects(existingFallback, obj),
      );
      continue;
    }

    const typeKey = blankType ? "-" : obj.object.trim().toUpperCase();
    const key = `${typeKey}\0${nameKey}`;
    const existing = deduped.get(key);
    if (existing === undefined) {
      deduped.set(key, obj);
      continue;
    }

    const merged =
      transportObjectRichness(obj) > transportObjectRichness(existing)
        ? mergeTransportObjects(obj, existing)
        : mergeTransportObjects(existing, obj);
    deduped.set(key, merged);
  }

  return [...deduped.values()].map((obj) => {
    const nameKey = obj.objName.trim().toUpperCase();
    const fallback = typelessFallbackByName.get(nameKey);
    return fallback === undefined ? obj : mergeTransportObjects(obj, fallback);
  });
}

export function sapTransportIssueUrl(scope: string, key: string): string {
  const normalizedScope = normalizeSapTransportScope(scope);
  const normalizedKey = normalizeSapTransportKey(key);
  return `https://${SAP_TRANSPORT_TRACKER_HOST}/transport/${encodeURIComponent(normalizedScope)}/${encodeURIComponent(normalizedKey)}`;
}

export function parseSapTransportIssueUrl(
  url: URL,
): (IssueLink & { readonly workspace: string }) | null {
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname.toLowerCase() !== SAP_TRANSPORT_TRACKER_HOST) return null;
  const match = /^\/transport\/([^/]+)\/([^/]+)\/?$/u.exec(url.pathname);
  if (match === null) return null;
  try {
    const scope = normalizeSapTransportScope(decodeURIComponent(match[1]!));
    const key = normalizeSapTransportKey(decodeURIComponent(match[2]!));
    if (scope.length === 0 || key.length === 0) return null;
    return {
      host: SAP_TRANSPORT_TRACKER_HOST,
      workspace: SAP_TRANSPORT_TRACKER_HOST,
      scope,
      key,
    };
  } catch {
    return null;
  }
}

export interface ProjectTrackerBindingLike {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
  readonly accountId: IssueTrackerAccountId | null;
}

/**
 * Appends SAP ADE project transport scopes beside existing Jira/git-host bindings without
 * overwriting or displacing the user's explicit tracker binding.
 */
export function appendSapTransportProjectBindings<T extends ProjectTrackerBindingLike>(
  project: { readonly id: string; readonly workspaceRoot: string },
  existing: ReadonlyArray<T>,
): Effect.Effect<ReadonlyArray<T>> {
  const bridge = activeBridge;
  if (bridge === null || bridge.getProjectScopes === undefined) {
    return Effect.succeed(existing);
  }
  const resolveScopes = bridge.getProjectScopes;
  return Effect.promise(() => resolveScopes(project).catch(() => [] as ReadonlyArray<string>)).pipe(
    Effect.map((scopes) => {
      if (scopes.length === 0) return existing;
      const seen = new Set(
        existing
          .filter((item) => item.tracker === SAP_TRANSPORT_TRACKER_KIND)
          .map((item) => normalizeSapTransportScope(item.scope)),
      );
      const appended: Array<T> = [];
      for (const rawScope of scopes) {
        const normalized = normalizeSapTransportScope(rawScope);
        if (normalized.length === 0 || seen.has(normalized)) continue;
        seen.add(normalized);
        appended.push({
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: normalized,
          accountId: null,
        } as T);
      }
      return appended.length === 0 ? existing : [...existing, ...appended];
    }),
  );
}
