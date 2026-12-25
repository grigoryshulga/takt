/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  createSapApiClient,
  extractSapPr,
  loadDiffSnapshotPayload,
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import type { SapUiNotification } from "@sap-ade/ui/lane-contracts";
import {
  normalizeAbapIncludeName,
  normalizeInspectorDocument,
  normalizeTableDocument,
  type AbapUnitResult,
  type AvailableProfile,
  type ClassOverview,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type MainTab,
  type TableViewDocument,
  type WhereUsedResult,
} from "@sap-ade/ui/models";
import { loadVerifiedProfiles, matchSapProfileQuery } from "@sap-ade/ui/read-profile-model";
import type {
  SapCallerContext,
  SapCallerSurface,
  SapContributionId,
  SapPullRequest,
  SapTransportsInspectResult,
} from "@sap-ade/ui/rpc-types";
import { selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import {
  Code2Icon,
  DatabaseIcon,
  FileDiffIcon,
  FolderGit2Icon,
  LoaderCircleIcon,
  PackageIcon,
  PlayIcon,
  SearchIcon,
  TableIcon,
  WaypointsIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { useRightPanelStore } from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { findSapBindingByWorktreePath } from "./sapBindingsStore";
import { describeDatasetView } from "@sap-ade/ui/views";
import {
  bindSapWorkspaceThread,
  openSapViewRightPanelTab,
  preloadSapPanelsChunk,
} from "./sapViewRightPanelBridge";

export type SapObjectLinkView = "definition" | "source" | "overview" | "history";
export type SapDiffLinkKind = "review" | "operation" | "publish" | "object";

export type SapParsedLink =
  | {
      readonly kind: "object";
      readonly objectType: string;
      readonly objectName: string;
      readonly view?: SapObjectLinkView | undefined;
      readonly profile?: string | undefined;
    }
  | {
      readonly kind: "table";
      readonly table: string;
      readonly where?: string | undefined;
      readonly fields?: readonly string[] | undefined;
      readonly maxRows: number;
      readonly mode: "data" | "struct";
      readonly profile?: string | undefined;
    }
  | {
      readonly kind: "diff";
      readonly id: string;
      readonly diffKind?: SapDiffLinkKind | undefined;
      readonly objectType?: string | undefined;
      readonly objectName?: string | undefined;
    }
  | {
      readonly kind: "transport";
      readonly trkorr: string;
      readonly tab: "transports" | "objects";
    }
  | {
      readonly kind: "fm";
      readonly functionName: string;
      readonly profile?: string | undefined;
    }
  | {
      readonly kind: "where-used";
      readonly objectType?: string | undefined;
      readonly objectName: string;
      readonly profile?: string | undefined;
    }
  | {
      readonly kind: "unit";
      readonly objectType: string;
      readonly objectName: string;
    }
  | {
      readonly kind: "worktree";
      readonly tab: MainTab;
      readonly filter?: string | undefined;
    }
  | {
      readonly kind: "search";
      readonly query: string;
      readonly profile?: string | undefined;
    }
  | {
      readonly kind: "pr";
      readonly prNumber: number;
      readonly profileId?: string | undefined;
    }
  | {
      readonly kind: "dataset";
      readonly datasetId: string;
      readonly title?: string | undefined;
      readonly profile?: string | undefined;
    };

export interface SapLinkDispatchContext {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly readConnection: (environmentId: EnvironmentId) => SapConnectionConfig | null;
  readonly readActiveWorkspaceId: (environmentId: EnvironmentId) => string | null;
  readonly readWorkspaceId: (
    connection: SapConnectionConfig,
    workspaceRoot: string,
    threadId: string | undefined,
  ) => Promise<string | null>;
  readonly notify: (notification: SapUiNotification) => void;
  readonly createClient?: ((connection: SapConnectionConfig) => SapApiClient) | undefined;
  readonly openPullRequests?: ((filter?: string | undefined) => void) | undefined;
}

export type SapLinkHydration =
  | {
      readonly kind: "where-used";
      readonly objectName: string;
      readonly objectType?: string | undefined;
      readonly whereUsed: WhereUsedResult;
      readonly complete: boolean;
    }
  | {
      readonly kind: "table";
      readonly tableName: string;
      readonly document: Partial<TableViewDocument>;
      readonly complete: boolean;
    }
  | {
      readonly kind: "unit";
      readonly objectName: string;
      readonly objectType?: string | undefined;
      readonly unit: AbapUnitResult;
      readonly complete: boolean;
    }
  | {
      readonly kind: "transport";
      readonly trkorr: string;
      readonly initialInspect?: SapTransportsInspectResult | null | undefined;
    }
  | {
      readonly kind: "class";
      readonly objectName: string;
      readonly objectType?: string | undefined;
      readonly overview: ClassOverview;
      readonly complete: boolean;
    };

export interface SapLinkDispatchOptions {
  readonly hydration?: SapLinkHydration | undefined;
}

export const VERIFIED_PROFILES_CACHE_TTL_MS = 30_000;

interface CachedVerifiedProfilesEntry {
  readonly profiles: readonly AvailableProfile[];
  readonly fetchedAt: number;
}

const verifiedProfilesCache = new Map<string, CachedVerifiedProfilesEntry>();
const verifiedProfilesInFlight = new Map<string, Promise<readonly AvailableProfile[]>>();

function verifiedProfilesCacheKey(environmentId: string, workspaceId: string): string {
  return `${environmentId}\0${workspaceId}`;
}

export function invalidateVerifiedProfilesCache(scope?: {
  readonly environmentId?: string | undefined;
  readonly workspaceId?: string | undefined;
}): void {
  if (!scope || (!scope.environmentId && !scope.workspaceId)) {
    verifiedProfilesCache.clear();
    verifiedProfilesInFlight.clear();
    return;
  }
  const envPrefix = scope.environmentId ? `${scope.environmentId}\0` : null;
  const wsSuffix = scope.workspaceId ? `\0${scope.workspaceId}` : null;
  const matches = (key: string): boolean => {
    if (envPrefix && wsSuffix) return key === `${scope.environmentId}\0${scope.workspaceId}`;
    if (envPrefix) return key.startsWith(envPrefix);
    if (wsSuffix) return key.endsWith(wsSuffix);
    return true;
  };
  for (const key of verifiedProfilesCache.keys()) {
    if (matches(key)) verifiedProfilesCache.delete(key);
  }
  for (const key of verifiedProfilesInFlight.keys()) {
    if (matches(key)) verifiedProfilesInFlight.delete(key);
  }
}

function readCachedVerifiedProfiles(
  environmentId: string,
  workspaceId: string,
  now = Date.now(),
): readonly AvailableProfile[] | null {
  const key = verifiedProfilesCacheKey(environmentId, workspaceId);
  const entry = verifiedProfilesCache.get(key);
  if (!entry) return null;
  if (now - entry.fetchedAt >= VERIFIED_PROFILES_CACHE_TTL_MS) {
    verifiedProfilesCache.delete(key);
    return null;
  }
  return entry.profiles;
}

async function loadVerifiedProfilesCached(
  client: SapApiClient,
  workspaceId: string,
): Promise<readonly AvailableProfile[]> {
  const cached = readCachedVerifiedProfiles(client.environmentId, workspaceId);
  if (cached !== null) return cached;
  const key = verifiedProfilesCacheKey(client.environmentId, workspaceId);
  const pending = verifiedProfilesInFlight.get(key);
  if (pending) return pending;
  const promise = loadVerifiedProfiles(client, workspaceId)
    .then((profiles) => {
      verifiedProfilesCache.set(key, { profiles, fetchedAt: Date.now() });
      return profiles;
    })
    .finally(() => {
      if (verifiedProfilesInFlight.get(key) === promise) {
        verifiedProfilesInFlight.delete(key);
      }
    });
  verifiedProfilesInFlight.set(key, promise);
  return promise;
}

type RawWhereUsedRpcHit = {
  readonly objectType?: string | null | undefined;
  readonly objectName?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly include?: string | null | undefined;
  readonly evidenceStatus?: string | null | undefined;
  readonly sourceReadError?: string | null | undefined;
  readonly sourceLineCount?: number | null | undefined;
  readonly snippet?: string | null | undefined;
  readonly snippetStartLine?: number | null | undefined;
  readonly lineNumber?: number | null | undefined;
  readonly snippets?:
    | ReadonlyArray<{
        readonly snippet?: string | null | undefined;
        readonly snippetStartLine?: number | null | undefined;
        readonly lineNumber?: number | null | undefined;
      }>
    | null
    | undefined;
};

export function mapWhereUsedRpcHits(
  hits: ReadonlyArray<RawWhereUsedRpcHit>,
): NonNullable<WhereUsedResult["hits"]> {
  return hits.map((hit) => {
    const mappedSnippets = Array.isArray(hit.snippets)
      ? hit.snippets.map((snippet) => ({
          ...(snippet.snippet !== undefined && snippet.snippet !== null
            ? { snippet: snippet.snippet }
            : {}),
          ...(snippet.snippetStartLine !== undefined && snippet.snippetStartLine !== null
            ? { snippetStartLine: snippet.snippetStartLine }
            : {}),
          ...(snippet.lineNumber !== undefined && snippet.lineNumber !== null
            ? { lineNumber: snippet.lineNumber }
            : {}),
        }))
      : (hit.snippet !== undefined && hit.snippet !== null) ||
          (hit.lineNumber !== undefined && hit.lineNumber !== null) ||
          (hit.snippetStartLine !== undefined && hit.snippetStartLine !== null)
        ? [
            {
              ...(hit.snippet !== undefined && hit.snippet !== null
                ? { snippet: hit.snippet }
                : {}),
              ...(hit.snippetStartLine !== undefined && hit.snippetStartLine !== null
                ? { snippetStartLine: hit.snippetStartLine }
                : {}),
              ...(hit.lineNumber !== undefined && hit.lineNumber !== null
                ? { lineNumber: hit.lineNumber }
                : {}),
            },
          ]
        : [];
    return {
      objectType: hit.objectType ?? null,
      objectName: hit.objectName ?? hit.name ?? null,
      ...(hit.include ? { include: hit.include } : {}),
      ...(hit.evidenceStatus !== undefined && hit.evidenceStatus !== null
        ? { evidenceStatus: hit.evidenceStatus }
        : {}),
      ...(hit.sourceReadError !== undefined && hit.sourceReadError !== null
        ? { sourceReadError: hit.sourceReadError }
        : {}),
      ...(hit.sourceLineCount !== undefined && hit.sourceLineCount !== null
        ? { sourceLineCount: hit.sourceLineCount }
        : {}),
      ...(mappedSnippets.length > 0 ? { snippets: mappedSnippets } : {}),
    };
  });
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const OBJECT_TYPE_RE = /^[A-Z0-9_]{2,10}$/;
const TRKORR_RE = /^[A-Z0-9_]{4,20}$/;
const DATASET_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const VALID_OBJECT_VIEWS = new Set<SapObjectLinkView>([
  "definition",
  "source",
  "overview",
  "history",
]);
const VALID_DIFF_KINDS = new Set<SapDiffLinkKind>(["review", "operation", "publish", "object"]);
const VALID_WORKTREE_TABS = new Set<MainTab>(["objects", "transports", "local", "approvals"]);

function safeDecode(raw: string): string | null {
  if (!raw || CONTROL_CHAR_RE.test(raw)) return null;
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || CONTROL_CHAR_RE.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

function hasPathTraversal(value: string): boolean {
  return value.includes("..") || value.includes("\\");
}

function parseTypeAndName(rest: string): { readonly type: string; readonly name: string } | null {
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return null;
  const rawType = safeDecode(rest.slice(0, slashIdx))?.trim().toUpperCase();
  const rawName = safeDecode(rest.slice(slashIdx + 1))?.trim();
  if (!rawType || !OBJECT_TYPE_RE.test(rawType)) return null;
  if (!rawName || hasPathTraversal(rawName)) return null;
  const normalizedInclude = normalizeAbapIncludeName(rawName);
  if (normalizedInclude) {
    return { type: normalizedInclude.type, name: normalizedInclude.name };
  }
  return { type: rawType, name: rawName };
}

function parseMaxRows(raw: string | null): number {
  if (!raw) return 100;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 100;
  return Math.min(500, Math.max(1, parsed));
}

export function parseSapUri(href: string): SapParsedLink | null {
  if (typeof href !== "string" || !href.startsWith("sap://")) return null;
  if (CONTROL_CHAR_RE.test(href)) return null;
  const withoutHash = href.split("#", 1)[0] ?? "";
  const body = withoutHash.slice("sap://".length);
  if (!body) return null;

  const queryIndex = body.indexOf("?");
  const pathPart = queryIndex === -1 ? body : body.slice(0, queryIndex);
  const queryString = queryIndex === -1 ? "" : body.slice(queryIndex + 1);
  const params = new URLSearchParams(queryString);

  const firstSlash = pathPart.indexOf("/");
  if (firstSlash === -1) {
    if (pathPart.toLowerCase() === "approvals") {
      const filter = params.get("filter") ?? undefined;
      return {
        kind: "worktree",
        tab: "approvals",
        ...(filter !== undefined ? { filter } : {}),
      };
    }
    return null;
  }
  if (firstSlash <= 0) return null;
  const host = pathPart.slice(0, firstSlash).toLowerCase();
  const rest = pathPart.slice(firstSlash + 1);
  if (host === "approvals" && !rest) {
    const filter = params.get("filter") ?? undefined;
    return {
      kind: "worktree",
      tab: "approvals",
      ...(filter !== undefined ? { filter } : {}),
    };
  }
  if (!rest) return null;

  const rawProfileParam = params.get("profile");
  const profileParam = rawProfileParam !== null ? rawProfileParam.trim() : undefined;
  if (
    profileParam !== undefined &&
    profileParam.length > 0 &&
    (CONTROL_CHAR_RE.test(profileParam) || hasPathTraversal(profileParam))
  ) {
    return null;
  }
  const rawEnvParam = params.get("env");
  const envParam = rawEnvParam !== null ? rawEnvParam.trim() : undefined;
  if (
    envParam !== undefined &&
    envParam.length > 0 &&
    (CONTROL_CHAR_RE.test(envParam) || hasPathTraversal(envParam))
  ) {
    return null;
  }
  const profile =
    profileParam && profileParam.length > 0
      ? profileParam
      : envParam && envParam.length > 0
        ? envParam
        : undefined;

  switch (host) {
    case "object": {
      const target = parseTypeAndName(rest);
      if (!target) return null;
      const rawView = params.get("view")?.trim().toLowerCase();
      if (rawView && !VALID_OBJECT_VIEWS.has(rawView as SapObjectLinkView)) return null;
      return {
        kind: "object",
        objectType: target.type,
        objectName: target.name,
        ...(rawView ? { view: rawView as SapObjectLinkView } : {}),
        ...(profile ? { profile } : {}),
      };
    }
    case "table": {
      const table = safeDecode(rest)?.trim().toUpperCase();
      if (!table || hasPathTraversal(table)) return null;
      const where = params.get("where")?.trim() || undefined;
      const rawFields = params.get("fields");
      const fields = rawFields
        ? rawFields
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
        : undefined;
      const rawMode = params.get("mode")?.trim().toLowerCase();
      if (rawMode && rawMode !== "data" && rawMode !== "struct") return null;
      return {
        kind: "table",
        table,
        ...(where ? { where } : {}),
        ...(fields && fields.length > 0 ? { fields } : {}),
        maxRows: parseMaxRows(params.get("maxRows")),
        mode: rawMode === "struct" ? "struct" : "data",
        ...(profile ? { profile } : {}),
      };
    }
    case "diff": {
      const rawId = safeDecode(rest)?.trim();
      if (!rawId || hasPathTraversal(rawId)) return null;
      const rawKind = params.get("kind")?.trim().toLowerCase();
      if (rawKind && !VALID_DIFF_KINDS.has(rawKind as SapDiffLinkKind)) return null;
      let objectType = params.get("type")?.trim().toUpperCase() || undefined;
      let objectName = params.get("name")?.trim() || undefined;
      let id = rawId;
      if (objectName) {
        const normalizedName = normalizeAbapIncludeName(objectName);
        if (normalizedName) {
          objectType = normalizedName.type;
          objectName = normalizedName.name;
        }
      }
      if (rawKind === "object") {
        const normalizedId = normalizeAbapIncludeName(rawId);
        if (normalizedId) {
          id = normalizedId.name;
          if (!objectName) {
            objectType = normalizedId.type;
            objectName = normalizedId.name;
          }
        }
      }
      return {
        kind: "diff",
        id,
        ...(rawKind ? { diffKind: rawKind as SapDiffLinkKind } : {}),
        ...(objectType ? { objectType } : {}),
        ...(objectName ? { objectName } : {}),
      };
    }
    case "transport": {
      const trkorr = safeDecode(rest)?.trim().toUpperCase();
      if (!trkorr || !TRKORR_RE.test(trkorr)) return null;
      const rawTab = params.get("tab")?.trim().toLowerCase();
      if (rawTab && rawTab !== "transports" && rawTab !== "objects") return null;
      return {
        kind: "transport",
        trkorr,
        tab: rawTab === "objects" ? "objects" : "transports",
      };
    }
    case "fm": {
      const functionName = safeDecode(rest)?.trim().toUpperCase();
      if (!functionName || hasPathTraversal(functionName)) return null;
      return { kind: "fm", functionName, ...(profile ? { profile } : {}) };
    }
    case "where-used": {
      if (!rest.startsWith("/") && rest.includes("/")) {
        const pair = parseTypeAndName(rest);
        if (pair) {
          return {
            kind: "where-used",
            objectType: pair.type,
            objectName: pair.name,
            ...(profile ? { profile } : {}),
          };
        }
      }
      const objectName = safeDecode(rest)?.trim();
      if (!objectName || hasPathTraversal(objectName)) return null;
      const normalizedInclude = normalizeAbapIncludeName(objectName);
      if (normalizedInclude) {
        return {
          kind: "where-used",
          objectType: normalizedInclude.type,
          objectName: normalizedInclude.name,
          ...(profile ? { profile } : {}),
        };
      }
      return { kind: "where-used", objectName, ...(profile ? { profile } : {}) };
    }
    case "unit": {
      const target = parseTypeAndName(rest);
      if (!target) return null;
      return { kind: "unit", objectType: target.type, objectName: target.name };
    }
    case "worktree": {
      const tab = safeDecode(rest)?.trim().toLowerCase();
      if (!tab || !VALID_WORKTREE_TABS.has(tab as MainTab)) return null;
      const filter = params.get("filter") ?? undefined;
      return {
        kind: "worktree",
        tab: tab as MainTab,
        ...(filter !== undefined ? { filter } : {}),
      };
    }
    case "search": {
      const query = safeDecode(rest)?.trim();
      if (!query) return null;
      return { kind: "search", query, ...(profile ? { profile } : {}) };
    }
    case "pr": {
      const segments = rest
        .split("/")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (segments.length === 1) {
        const rawNumber = safeDecode(segments[0]!)?.trim();
        if (!rawNumber || !/^[1-9]\d*$/.test(rawNumber)) return null;
        const prNumber = Number.parseInt(rawNumber, 10);
        if (!Number.isSafeInteger(prNumber) || prNumber <= 0) return null;
        return {
          kind: "pr",
          prNumber,
          ...(profile ? { profileId: profile } : {}),
        };
      }
      if (segments.length === 2) {
        const rawProfileId = safeDecode(segments[0]!)?.trim();
        const rawNumber = safeDecode(segments[1]!)?.trim();
        if (!rawProfileId || hasPathTraversal(rawProfileId)) return null;
        if (!rawNumber || !/^[1-9]\d*$/.test(rawNumber)) return null;
        const prNumber = Number.parseInt(rawNumber, 10);
        if (!Number.isSafeInteger(prNumber) || prNumber <= 0) return null;
        return {
          kind: "pr",
          prNumber,
          profileId: rawProfileId,
        };
      }
      return null;
    }
    case "dataset": {
      const datasetId = safeDecode(rest)?.trim();
      if (!datasetId || hasPathTraversal(datasetId) || !DATASET_ID_RE.test(datasetId)) return null;
      const title = params.get("title")?.trim() || undefined;
      return {
        kind: "dataset",
        datasetId,
        ...(title ? { title } : {}),
        ...(profile ? { profile } : {}),
      };
    }
    default:
      return null;
  }
}

export function isSapMarkdownHref(href: string | undefined): boolean {
  return href !== undefined && parseSapUri(href) !== null;
}

function toDiffSnapshotPayload(
  raw: unknown,
  workspaceId: string,
  fallbackToken?: string,
): DiffSnapshotPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Readonly<Record<string, unknown>>;
  if (typeof record.rawText !== "string") return null;
  return {
    version: 1,
    files: Array.isArray(record.files) ? (record.files as DiffSnapshotPayload["files"]) : [],
    warnings: Array.isArray(record.warnings)
      ? (record.warnings as DiffSnapshotPayload["warnings"])
      : [],
    rawText: record.rawText,
    workspaceId,
    ...(typeof record.token === "string"
      ? { token: record.token }
      : fallbackToken
        ? { token: fallbackToken }
        : {}),
    ...(typeof record.reviewDigest === "string" ? { reviewDigest: record.reviewDigest } : {}),
    ...(typeof record.state === "string" ? { state: record.state } : {}),
    ...(record.approval && typeof record.approval === "object"
      ? { approval: record.approval as DiffSnapshotPayload["approval"] }
      : {}),
    ...(record.target && typeof record.target === "object"
      ? { target: record.target as DiffSnapshotPayload["target"] }
      : {}),
    ...(typeof record.path === "string" ? { path: record.path } : {}),
    ...(typeof record.stale === "boolean" ? { stale: record.stale } : {}),
    ...(typeof record.title === "string" ? { title: record.title } : {}),
    ...(typeof record.description === "string" ? { description: record.description } : {}),
  };
}

function isInspectorDocument(value: unknown): value is Partial<InspectorViewDocument> {
  return typeof value === "object" && value !== null && ("viewKind" in value || "kind" in value);
}

function isTableDocument(
  value: unknown,
): value is Partial<TableViewDocument> & { readonly table?: string | undefined } {
  return typeof value === "object" && value !== null && ("tableName" in value || "table" in value);
}

async function resolveDiffFromOpened(
  client: SapApiClient,
  workspaceId: string,
  opened: unknown,
  makeCaller: (contributionId: SapContributionId, surface?: SapCallerSurface) => SapCallerContext,
  fallbackToken?: string,
): Promise<DiffSnapshotPayload | null> {
  const direct = toDiffSnapshotPayload(opened, workspaceId, fallbackToken);
  if (direct) return direct;
  if (!opened || typeof opened !== "object") return null;
  const record = opened as Readonly<Record<string, unknown>>;
  const path = typeof record.path === "string" ? record.path : undefined;
  const token = typeof record.token === "string" ? record.token : undefined;
  const reviewDigest = typeof record.reviewDigest === "string" ? record.reviewDigest : undefined;
  if (!path && !token) return null;
  return loadDiffSnapshotPayload(
    client,
    workspaceId,
    {
      ...(path ? { path } : {}),
      ...(token ? { token } : {}),
      ...(reviewDigest ? { reviewDigest } : {}),
    },
    { caller: makeCaller("sap-diff", "editor") },
  );
}

async function resolveDiffSnapshotReadOnly(
  client: SapApiClient,
  workspaceId: string,
  parsed: Extract<SapParsedLink, { readonly kind: "diff" }>,
  makeCaller: (contributionId: SapContributionId, surface?: SapCallerSurface) => SapCallerContext,
): Promise<DiffSnapshotPayload | null> {
  const sapCaller = makeCaller("sap", "panel");
  if (parsed.diffKind === "object") {
    const objectType = parsed.objectType ?? "CLAS";
    const objectName = parsed.objectName ?? parsed.id;
    const snap = await client.request(
      "sap.local.objectDiff",
      {
        workspaceId,
        object: `${objectType}:${objectName}`,
      },
      { caller: sapCaller },
    );
    return resolveDiffFromOpened(client, workspaceId, snap, makeCaller);
  }
  if (parsed.diffKind === "operation" || (!parsed.diffKind && HEX_64_RE.test(parsed.id))) {
    const snap = await client.request(
      "sap.operations.diff",
      { workspaceId, id: parsed.id },
      { caller: sapCaller },
    );
    return resolveDiffFromOpened(client, workspaceId, snap, makeCaller, parsed.id);
  }
  if (parsed.diffKind === "publish") {
    const snap = await client.request(
      "sap.publish.diff",
      { workspaceId, previewId: parsed.id },
      { caller: sapCaller },
    );
    return resolveDiffFromOpened(client, workspaceId, snap, makeCaller, parsed.id);
  }
  if (parsed.diffKind === "review") {
    const snap = await client.request(
      "sap.agent.reviewDiff",
      { workspaceId, id: parsed.id, previewId: parsed.id },
      { caller: sapCaller },
    );
    return resolveDiffFromOpened(client, workspaceId, snap, makeCaller, parsed.id);
  }
  try {
    const snap = await client.request(
      "sap.agent.reviewDiff",
      { workspaceId, id: parsed.id, previewId: parsed.id },
      { caller: sapCaller },
    );
    const payload = await resolveDiffFromOpened(client, workspaceId, snap, makeCaller, parsed.id);
    if (payload) return payload;
  } catch {
    // Fall through to operation/raw snapshot lookup.
  }
  try {
    const snap = await client.request(
      "sap.operations.diff",
      { workspaceId, id: parsed.id },
      { caller: sapCaller },
    );
    const payload = await resolveDiffFromOpened(client, workspaceId, snap, makeCaller, parsed.id);
    if (payload) return payload;
  } catch {
    // Fall through to raw snapshot lookup.
  }
  const rawSnap = await client.request(
    "sap.diff.readSnapshot",
    { workspaceId, token: parsed.id },
    { caller: makeCaller("sap-diff", "editor") },
  );
  return toDiffSnapshotPayload(rawSnap, workspaceId, parsed.id);
}

function resolveDiffFallbackTarget(
  workspaceId: string,
  parsed: Extract<SapParsedLink, { readonly kind: "diff" }>,
): { readonly type: string; readonly name: string } | undefined {
  if (parsed.objectName) {
    return { type: parsed.objectType ?? "CLAS", name: parsed.objectName };
  }
  if (parsed.diffKind === "object") {
    return { type: parsed.objectType ?? "CLAS", name: parsed.id };
  }
  const slice = useSapStore.getState().byWorkspaceId[workspaceId];
  const matchedPlan = slice?.unresolvedPlans.find((plan) => plan.id === parsed.id);
  const planSummary =
    matchedPlan?.summary &&
    typeof matchedPlan.summary === "object" &&
    !Array.isArray(matchedPlan.summary)
      ? (matchedPlan.summary as Readonly<Record<string, unknown>>)
      : null;
  const planTarget =
    planSummary?.target &&
    typeof planSummary.target === "object" &&
    !Array.isArray(planSummary.target)
      ? (planSummary.target as Readonly<Record<string, unknown>>)
      : null;
  if (typeof planTarget?.type === "string" && typeof planTarget?.name === "string") {
    return { type: planTarget.type, name: planTarget.name };
  }
  const matchedReq = slice?.workspace?.agentRequests?.find(
    (req) => req.kind === "review" && req.id === parsed.id,
  );
  if (matchedReq?.kind === "review" && matchedReq.target?.type && matchedReq.target?.name) {
    return { type: matchedReq.target.type, name: matchedReq.target.name };
  }
  return undefined;
}

type ResolvedOverrideProfile =
  | {
      readonly ok: true;
      readonly profileId?: string | undefined;
      readonly system?: string | undefined;
      readonly sapClient?: string | undefined;
      readonly label?: string | undefined;
    }
  | { readonly ok: false; readonly message: string };

const CANONICAL_CONTOUR_QUERIES = new Set(["dev", "test", "prd", "prod"]);

function matchesBoundProfileDirectly(
  boundProfile: AvailableProfile,
  profileQuery: string,
): boolean {
  const needle = profileQuery.trim().toLocaleLowerCase();
  if (!needle) return false;
  const normalizedSpace = needle.replace(/[\s/_-]+/g, "/");
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- AvailableProfile.client is the SAP MANDT number, not an RPC client
  const boundMandt = boundProfile.client.trim();
  const boundRoute = `${boundProfile.system.trim()}/${boundMandt}`.toLocaleLowerCase();
  if (
    boundProfile.id.trim().toLocaleLowerCase() === needle ||
    boundProfile.label.trim().toLocaleLowerCase() === needle ||
    boundRoute === needle ||
    boundRoute === normalizedSpace
  ) {
    return true;
  }
  if (CANONICAL_CONTOUR_QUERIES.has(needle)) {
    return matchSapProfileQuery([boundProfile], profileQuery) !== null;
  }
  return false;
}

function resolveOverrideProfileFromProfiles(
  profiles: readonly AvailableProfile[],
  workspaceId: string,
  profileQuery: string,
): ResolvedOverrideProfile {
  const boundProfile = useSapStore.getState().byWorkspaceId[workspaceId]?.workspace?.profile;
  const matched = matchSapProfileQuery(profiles, profileQuery);
  if (!matched) {
    const boundCandidate = boundProfile
      ? (profiles.find((profile) => profile.id === boundProfile.id) ?? boundProfile)
      : undefined;
    if (boundCandidate && matchSapProfileQuery([boundCandidate], profileQuery) !== null) {
      return { ok: true };
    }
    return {
      ok: false,
      message: `Профиль SAP «${profileQuery}» не найден среди проверенных профилей.`,
    };
  }
  if (boundProfile && matched.id === boundProfile.id) {
    return { ok: true };
  }
  return {
    ok: true,
    profileId: matched.id,
    system: matched.system,
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- AvailableProfile.client is the SAP MANDT number, not an RPC client
    sapClient: matched.client,
    label: matched.label,
  };
}

function resolveOverrideProfileForLinkSync(
  client: SapApiClient,
  workspaceId: string,
  profileQuery: string | undefined,
): ResolvedOverrideProfile | null {
  if (!profileQuery) return { ok: true };
  const boundProfile = useSapStore.getState().byWorkspaceId[workspaceId]?.workspace?.profile;
  if (boundProfile && matchesBoundProfileDirectly(boundProfile, profileQuery)) {
    return { ok: true };
  }
  const cached = readCachedVerifiedProfiles(client.environmentId, workspaceId);
  if (cached !== null) {
    return resolveOverrideProfileFromProfiles(cached, workspaceId, profileQuery);
  }
  return null;
}

async function resolveOverrideProfileForLink(
  client: SapApiClient,
  workspaceId: string,
  profileQuery: string | undefined,
): Promise<ResolvedOverrideProfile> {
  if (!profileQuery) return { ok: true };
  const syncResult = resolveOverrideProfileForLinkSync(client, workspaceId, profileQuery);
  if (syncResult !== null) return syncResult;
  const profiles = await loadVerifiedProfilesCached(client, workspaceId);
  return resolveOverrideProfileFromProfiles(profiles, workspaceId, profileQuery);
}

function isSapViewStillOpen(workspaceId: string, viewKey: string | undefined): boolean {
  if (!viewKey) return true;
  return Boolean(useSapStore.getState().byWorkspaceId[workspaceId]?.openViews[viewKey]);
}

export async function dispatchSapLink(
  parsed: SapParsedLink,
  context: SapLinkDispatchContext,
  options?: SapLinkDispatchOptions,
): Promise<void> {
  preloadSapPanelsChunk();
  const hydration = options?.hydration;
  const openMainSapSurface = () => {
    if (context.threadRef) {
      useRightPanelStore.getState().open(context.threadRef, "sap");
    }
  };
  if (parsed.kind === "worktree" && parsed.tab === "approvals" && context.openPullRequests) {
    context.openPullRequests(parsed.filter);
    return;
  }
  const environmentId = context.environmentId ?? context.threadRef?.environmentId;
  if (!environmentId) {
    context.notify({
      title: "SAP ADE",
      body: "Откройте тред с Git-worktree, привязанным к SAP.",
      tone: "info",
    });
    return;
  }
  const connection = context.readConnection(environmentId);
  if (!connection) {
    context.notify({
      title: "SAP ADE",
      body: "Подключение к серверу SAP ADE недоступно.",
      tone: "error",
    });
    return;
  }

  let workspaceId =
    context.readActiveWorkspaceId(environmentId) ??
    findSapBindingByWorktreePath(environmentId, context.cwd)?.workspaceId ??
    null;
  if (!workspaceId && context.cwd) {
    workspaceId = await context.readWorkspaceId(
      connection,
      context.cwd,
      context.threadRef?.threadId,
    );
  }
  if (!workspaceId) {
    context.notify({
      title: "SAP ADE",
      body: "Откройте тред с Git-worktree, привязанным к SAP.",
      tone: "info",
    });
    return;
  }

  if (context.threadRef) {
    bindSapWorkspaceThread(workspaceId, context.threadRef);
  }
  const store = useSapStore.getState();
  store.setActiveWorkspace(workspaceId);
  const client = (context.createClient ?? createSapApiClient)(connection);
  const makeCaller = (
    contributionId: SapContributionId,
    surface: SapCallerSurface = "panel",
  ): SapCallerContext => ({
    surface,
    contributionId,
    workspaceId,
    ...(context.threadRef?.threadId ? { threadId: context.threadRef.threadId } : {}),
  });

  try {
    const requestedProfile = "profile" in parsed ? parsed.profile : undefined;
    const resolvedProfile =
      resolveOverrideProfileForLinkSync(client, workspaceId, requestedProfile) ??
      (await resolveOverrideProfileForLink(client, workspaceId, requestedProfile));
    if (!resolvedProfile.ok) {
      context.notify({
        title: "SAP ADE",
        body: resolvedProfile.message,
        tone: "error",
      });
      return;
    }
    const profileId = resolvedProfile.profileId;
    const profileMeta = profileId
      ? {
          profileId,
          ...(resolvedProfile.system ? { system: resolvedProfile.system } : {}),
          ...(resolvedProfile.sapClient ? { client: resolvedProfile.sapClient } : {}),
          ...(resolvedProfile.label ? { profileLabel: resolvedProfile.label } : {}),
        }
      : {};

    switch (parsed.kind) {
      case "object": {
        if (parsed.view === "history") {
          store.setHistoryTarget(
            workspaceId,
            {
              type: parsed.objectType,
              name: parsed.objectName,
            },
            profileId,
          );
          return;
        }
        const isClassLike =
          parsed.objectType === "CLAS" ||
          parsed.objectType === "CLASS" ||
          parsed.objectType === "INTF" ||
          parsed.objectType === "INTERFACE";
        if (
          parsed.view === "overview" ||
          (isClassLike && (parsed.view === undefined || parsed.view === "definition"))
        ) {
          const classHydration =
            hydration?.kind === "class" &&
            hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
              ? hydration
              : undefined;
          let openedViewKey: string | undefined;
          if (classHydration) {
            openedViewKey = store.openInspector(workspaceId, {
              viewKind: "class",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
              ...profileMeta,
              overview: classHydration.overview,
            })?.viewKey;
            if (classHydration.complete) {
              return;
            }
          } else if (isClassLike) {
            openedViewKey = store.openInspector(workspaceId, {
              viewKind: "class",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
              ...profileMeta,
            })?.viewKey;
          }
          if (!profileId) {
            try {
              const opened = await client.request(
                "sap.view.openInspector",
                {
                  workspaceId,
                  kind: "class",
                  name: parsed.objectName,
                  objectType: parsed.objectType,
                },
                { caller: makeCaller("repository", "panel") },
              );
              if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
              if (isInspectorDocument(opened.document)) {
                store.openInspector(
                  workspaceId,
                  normalizeInspectorDocument(opened.document, opened.viewId),
                  openedViewKey ? { skipHistory: true } : undefined,
                );
                return;
              }
              if (opened.viewId) {
                store.openInspector(
                  workspaceId,
                  {
                    viewKind: "class",
                    viewId: opened.viewId,
                    objectType: parsed.objectType,
                    objectName: parsed.objectName,
                  },
                  openedViewKey ? { skipHistory: true } : undefined,
                );
                return;
              }
            } catch {
              // Fall back to direct class overview or repository inspector.
            }
          }
          try {
            const overview = await client.request(
              "sap.classOverview",
              {
                workspaceId,
                name: parsed.objectName,
                ...(profileId ? { profileId } : {}),
              },
              { caller: makeCaller("repository", "panel") },
            );
            if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
            store.openInspector(
              workspaceId,
              {
                viewKind: "class",
                objectType: parsed.objectType,
                objectName: parsed.objectName,
                ...profileMeta,
                overview,
              },
              openedViewKey ? { skipHistory: true } : undefined,
            );
            return;
          } catch {
            if (isClassLike) {
              if (!openedViewKey) {
                store.openInspector(workspaceId, {
                  viewKind: "class",
                  objectType: parsed.objectType,
                  objectName: parsed.objectName,
                  ...profileMeta,
                });
              }
              return;
            }
            openMainSapSurface();
            store.navigateRepository(workspaceId, {
              inspectObject: { type: parsed.objectType, name: parsed.objectName },
              ...(profileId ? { readProfileId: profileId } : {}),
            });
            return;
          }
        }
        if (parsed.view === "source") {
          if (!profileId) {
            try {
              const opened = await client.request(
                "sap.openLocal",
                {
                  workspaceId,
                  object: { type: parsed.objectType, name: parsed.objectName },
                },
                { caller: makeCaller("sap", "panel") },
              );
              if (opened.path) {
                if (context.threadRef) {
                  useRightPanelStore.getState().openFile(context.threadRef, opened.path);
                }
                return;
              }
            } catch {
              // Fall back to read-only repository source snapshot when not checked out locally.
            }
          }
          try {
            const opened = await client.request(
              "sap.repository.openSource",
              {
                workspaceId,
                object: { type: parsed.objectType, name: parsed.objectName },
                ...(profileId ? { profileId } : {}),
              },
              { caller: makeCaller("repository", "panel") },
            );
            if (opened.path) {
              if (context.threadRef) {
                useRightPanelStore.getState().openFile(context.threadRef, opened.path);
              }
              return;
            }
          } catch {
            // Fall back to repository inspector.
          }
        }
        openMainSapSurface();
        store.navigateRepository(workspaceId, {
          inspectObject: { type: parsed.objectType, name: parsed.objectName },
          ...(profileId ? { readProfileId: profileId } : {}),
        });
        return;
      }
      case "table": {
        const tableHydration =
          hydration?.kind === "table" &&
          hydration.tableName.toUpperCase() === parsed.table.toUpperCase()
            ? hydration
            : undefined;
        const initialTableDoc: TableViewDocument = tableHydration
          ? {
              ...tableHydration.document,
              tableName: tableHydration.document.tableName || parsed.table,
              ...(parsed.mode === "struct"
                ? { kind: "structure", mode: "struct" }
                : { mode: "data" }),
              ...(parsed.where ? { where: parsed.where } : {}),
              maxRows: tableHydration.document.maxRows ?? parsed.maxRows,
              ...profileMeta,
            }
          : {
              tableName: parsed.table,
              ...(parsed.mode === "struct"
                ? { kind: "structure", mode: "struct" }
                : { mode: "data" }),
              ...(parsed.where ? { where: parsed.where } : {}),
              maxRows: parsed.maxRows,
              ...profileMeta,
            };
        const openedViewKey = store.openTable(workspaceId, initialTableDoc)?.viewKey;
        if (tableHydration?.complete && parsed.mode !== "struct") {
          return;
        }
        const opened = await client.request(
          "sap.view.openTable",
          {
            workspaceId,
            name: parsed.table,
            mode: parsed.mode,
            ...(parsed.where ? { where: parsed.where } : {}),
            ...(parsed.fields ? { fields: parsed.fields } : {}),
            ...(profileId ? { profileId } : {}),
            maxRows: parsed.maxRows,
          },
          { caller: makeCaller("repository", "panel") },
        );
        if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
        if (isTableDocument(opened.document)) {
          const normalized = normalizeTableDocument(opened.document, opened.viewId);
          const nextDoc: TableViewDocument = {
            ...normalized,
            tableName: normalized.tableName || parsed.table,
            ...(parsed.where ? { where: parsed.where } : {}),
            ...profileMeta,
          };
          store.openTable(workspaceId, nextDoc, { skipHistory: true });
          return;
        }
        if (opened.viewId) {
          store.openTable(
            workspaceId,
            {
              tableName: parsed.table,
              viewId: opened.viewId,
              ...(parsed.mode === "struct" ? { kind: "structure" } : {}),
              ...(parsed.where ? { where: parsed.where } : {}),
              ...profileMeta,
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed.mode === "struct") {
          const details = await client.request(
            "sap.objectDetails",
            {
              workspaceId,
              object: { type: "TABL", name: parsed.table },
              ...(profileId ? { profileId } : {}),
            },
            { caller: makeCaller("repository", "panel") },
          );
          if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
          const fields = details.sections.flatMap((section) =>
            section.entries.map((entry) => ({
              fieldname: entry.name,
              datatype: entry.detail,
              description: entry.description,
            })),
          );
          store.openTable(
            workspaceId,
            {
              tableName: parsed.table,
              kind: "structure",
              ...(details.description ? { description: details.description } : {}),
              ...profileMeta,
              definition: { fields },
            },
            { skipHistory: true },
          );
          return;
        }
        return;
      }
      case "diff": {
        openMainSapSurface();
        let snapshot: DiffSnapshotPayload | null = null;
        let diffError = "";
        try {
          snapshot = await resolveDiffSnapshotReadOnly(client, workspaceId, parsed, makeCaller);
        } catch (cause) {
          diffError = cause instanceof Error && cause.message ? cause.message : "";
        }
        if (snapshot) {
          store.openDiff(workspaceId, snapshot);
        } else {
          const fallbackTarget = resolveDiffFallbackTarget(workspaceId, parsed);
          const message =
            diffError ||
            "Снимок сравнения устарел или больше недоступен. Откройте актуальный исходник или историю версий в SAP.";
          store.openDiffFallback(workspaceId, {
            id: parsed.id,
            message,
            ...(fallbackTarget ? { target: fallbackTarget } : {}),
          });
          context.notify({
            title: "Diff SAP",
            body: message,
            tone: "warning",
          });
        }
        return;
      }
      case "transport": {
        const transportHydration =
          hydration?.kind === "transport" &&
          hydration.trkorr.toUpperCase() === parsed.trkorr.toUpperCase()
            ? hydration
            : undefined;
        store.openTransport(workspaceId, {
          trkorr: parsed.trkorr,
          ...(profileId ? { profileId } : {}),
          ...(transportHydration?.initialInspect
            ? { initialInspect: transportHydration.initialInspect }
            : {}),
        });
        return;
      }
      case "fm": {
        const openedViewKey = store.openInspector(workspaceId, {
          viewKind: "fm",
          objectType: "FUNC",
          objectName: parsed.functionName,
          functionName: parsed.functionName,
          ...profileMeta,
        })?.viewKey;
        try {
          const opened = await client.request(
            "sap.view.openInspector",
            {
              workspaceId,
              kind: "fm",
              name: parsed.functionName,
            },
            { caller: makeCaller("repository", "panel") },
          );
          if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
          if (isInspectorDocument(opened.document)) {
            store.openInspector(
              workspaceId,
              {
                ...normalizeInspectorDocument(opened.document, opened.viewId),
                ...profileMeta,
              },
              { skipHistory: true },
            );
            return;
          }
          if (opened.viewId) {
            store.openInspector(
              workspaceId,
              {
                viewKind: "fm",
                viewId: opened.viewId,
                objectType: "FUNC",
                objectName: parsed.functionName,
                functionName: parsed.functionName,
                ...profileMeta,
              },
              { skipHistory: true },
            );
            return;
          }
        } catch {
          // Fall back to repository inspector.
        }
        openMainSapSurface();
        store.navigateRepository(workspaceId, {
          inspectObject: { type: "FUNC", name: parsed.functionName },
          ...(profileId ? { readProfileId: profileId } : {}),
        });
        return;
      }
      case "where-used": {
        const whereUsedHydration =
          hydration?.kind === "where-used" &&
          hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
            ? hydration
            : undefined;
        const openedViewKey = store.openInspector(workspaceId, {
          viewKind: "whereUsed",
          ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
          objectName: parsed.objectName,
          ...profileMeta,
          ...(whereUsedHydration ? { whereUsed: whereUsedHydration.whereUsed } : {}),
        })?.viewKey;
        if (whereUsedHydration?.complete) {
          return;
        }
        if (!profileId) {
          try {
            const opened = await client.request(
              "sap.view.openInspector",
              {
                workspaceId,
                kind: "whereUsed",
                name: parsed.objectName,
                ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
              },
              { caller: makeCaller("repository", "panel") },
            );
            if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
            if (isInspectorDocument(opened.document)) {
              store.openInspector(
                workspaceId,
                normalizeInspectorDocument(opened.document, opened.viewId),
                { skipHistory: true },
              );
              return;
            }
            if (opened.viewId) {
              store.openInspector(
                workspaceId,
                {
                  viewKind: "whereUsed",
                  viewId: opened.viewId,
                  ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
                  objectName: parsed.objectName,
                },
                { skipHistory: true },
              );
              return;
            }
          } catch {
            // Fall back to direct sap.whereUsed RPC.
          }
        }
        const result = await client.request(
          "sap.whereUsed",
          {
            workspaceId,
            name: parsed.objectName,
            contextLines: 3,
            ...(profileId ? { profileId } : {}),
          },
          { caller: makeCaller("repository", "panel") },
        );
        if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
        store.openInspector(
          workspaceId,
          {
            viewKind: "whereUsed",
            ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
            objectName: parsed.objectName,
            ...profileMeta,
            whereUsed: {
              hits: mapWhereUsedRpcHits(result.hits),
            },
          },
          { skipHistory: true },
        );
        return;
      }
      case "unit": {
        const unitHydration =
          hydration?.kind === "unit" &&
          hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
            ? hydration
            : undefined;
        const openedViewKey = store.openInspector(workspaceId, {
          viewKind: "unit",
          objectType: parsed.objectType,
          objectName: parsed.objectName,
          ...profileMeta,
          ...(unitHydration ? { unit: unitHydration.unit } : {}),
        })?.viewKey;
        if (unitHydration?.complete) {
          return;
        }
        try {
          const opened = await client.request(
            "sap.view.openInspector",
            {
              workspaceId,
              kind: "unit",
              name: parsed.objectName,
              objectType: parsed.objectType,
            },
            { caller: makeCaller("repository", "panel") },
          );
          if (!isSapViewStillOpen(workspaceId, openedViewKey)) return;
          if (isInspectorDocument(opened.document)) {
            store.openInspector(
              workspaceId,
              normalizeInspectorDocument(opened.document, opened.viewId),
              { skipHistory: true },
            );
            return;
          }
          if (opened.viewId) {
            store.openInspector(
              workspaceId,
              {
                viewKind: "unit",
                viewId: opened.viewId,
                objectType: parsed.objectType,
                objectName: parsed.objectName,
              },
              { skipHistory: true },
            );
            return;
          }
        } catch {
          // Fall back to repository inspector without running mutations.
        }
        openMainSapSurface();
        store.navigateRepository(workspaceId, {
          inspectObject: { type: parsed.objectType, name: parsed.objectName },
        });
        return;
      }
      case "worktree": {
        if (parsed.tab === "approvals") {
          if (context.openPullRequests) {
            context.openPullRequests(parsed.filter);
            return;
          }
          openMainSapSurface();
          store.navigateWorktreeTab(workspaceId, "objects", parsed.filter ?? "");
          return;
        }
        openMainSapSurface();
        if (parsed.tab === "local") {
          store.navigateWorktreeTab(workspaceId, "objects", parsed.filter ?? "", {
            onlyChanged: true,
          });
        } else if (parsed.tab === "objects") {
          store.navigateWorktreeTab(workspaceId, "objects", parsed.filter ?? "", {
            onlyChanged: false,
          });
        } else {
          store.navigateWorktreeTab(workspaceId, parsed.tab, parsed.filter ?? "");
        }
        return;
      }
      case "search": {
        openMainSapSurface();
        store.navigateRepository(workspaceId, {
          query: parsed.query,
          ...(profileId ? { readProfileId: profileId } : {}),
        });
        return;
      }
      case "dataset": {
        const descriptor = describeDatasetView({
          datasetId: parsed.datasetId,
          ...(parsed.title ? { title: parsed.title } : {}),
          ...(profileId ? { profileId } : {}),
        });
        if (!descriptor) {
          context.notify({
            title: "SAP ADE",
            body: "Некорректный идентификатор выборки данных.",
            tone: "error",
          });
          return;
        }
        if (context.threadRef) {
          openSapViewRightPanelTab(context.threadRef, descriptor.viewKey, descriptor.title, true);
          return;
        }
        openMainSapSurface();
        return;
      }
      case "pr": {
        const prEnvScope = { environmentId };
        let pr: SapPullRequest | null = selectSapPrByNumber(
          useSapStore.getState(),
          parsed.prNumber,
          {
            ...prEnvScope,
            ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
            workspaceId,
          },
        );
        if (!pr) {
          pr = selectSapPrByNumber(useSapStore.getState(), parsed.prNumber, {
            ...prEnvScope,
            ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
          });
        }
        if (!pr) {
          try {
            const fetched = await client.request(
              "sap.pr.get",
              { prNumber: parsed.prNumber, workspaceId },
              { caller: makeCaller("sap") },
            );
            const fetchedPr = extractSapPr(fetched);
            if (fetchedPr) {
              pr = fetchedPr;
              useSapStore.getState().hydratePrs([fetchedPr], prEnvScope);
            }
          } catch {
            // Fall back to deterministic synthetic repository target below.
          }
        }
        const workspaceProfileId =
          useSapStore.getState().byWorkspaceId[workspaceId]?.workspace?.profile.id;
        const rawResolvedProfileId =
          pr?.profileId || parsed.profileId || workspaceProfileId || "default";
        const resolvedProfileId = rawResolvedProfileId.toLowerCase().startsWith("sap-pr/")
          ? rawResolvedProfileId.slice("sap-pr/".length)
          : rawResolvedProfileId;
        const repository = pr?.repository || `sap-pr/${resolvedProfileId}`;
        const url = `https://sap-pr.local/${repository}/pull/${parsed.prNumber}`;
        if (context.threadRef) {
          const shell = readThreadShell(context.threadRef);
          const projectId = shell?.projectId;
          if (projectId) {
            useRightPanelStore.getState().openPullRequest(context.threadRef, {
              environmentId,
              projectId,
              host: "sap-pr.local",
              repository,
              number: parsed.prNumber,
              url,
            });
            return;
          }
        }
        if (context.openPullRequests) {
          context.openPullRequests();
          return;
        }
        openMainSapSurface();
        store.navigateWorktreeTab(workspaceId, "objects", "");
        return;
      }
    }
  } catch (error) {
    const message =
      error instanceof Error && error.message ? error.message : "Не удалось открыть SAP-ссылку.";
    context.notify({ title: "SAP ADE", body: message, tone: "error" });
  }
}

function formatDefaultLabel(parsed: SapParsedLink): string {
  const profileSuffix = "profile" in parsed && parsed.profile ? ` · ${parsed.profile}` : "";
  switch (parsed.kind) {
    case "object":
      return `${parsed.objectType} ${parsed.objectName}${profileSuffix}`;
    case "table":
      return `SE16 ${parsed.table}${profileSuffix}`;
    case "diff":
      return "Diff SAP";
    case "transport":
      return `CTS ${parsed.trkorr}`;
    case "fm":
      return `SE37 ${parsed.functionName}${profileSuffix}`;
    case "where-used":
      return parsed.objectType
        ? `Where-Used ${parsed.objectType} ${parsed.objectName}${profileSuffix}`
        : `Where-Used ${parsed.objectName}${profileSuffix}`;
    case "unit":
      return `ABAP Unit ${parsed.objectName}`;
    case "worktree":
      return `SAP ${parsed.tab}`;
    case "search":
      return `Поиск ${parsed.query}${profileSuffix}`;
    case "pr":
      return `SAP PR #${parsed.prNumber}`;
    case "dataset":
      return parsed.title
        ? `${parsed.title}${profileSuffix}`
        : `Данные ${parsed.datasetId}${profileSuffix}`;
  }
}

function SapLinkIcon(props: { readonly kind: SapParsedLink["kind"] }) {
  const className = "size-3 shrink-0 text-muted-foreground";
  switch (props.kind) {
    case "table":
    case "dataset":
      return <TableIcon aria-hidden className={className} />;
    case "diff":
      return <FileDiffIcon aria-hidden className={className} />;
    case "transport":
      return <PackageIcon aria-hidden className={className} />;
    case "fm":
      return <Code2Icon aria-hidden className={className} />;
    case "where-used":
      return <WaypointsIcon aria-hidden className={className} />;
    case "unit":
      return <PlayIcon aria-hidden className={className} />;
    case "worktree":
      return <FolderGit2Icon aria-hidden className={className} />;
    case "search":
      return <SearchIcon aria-hidden className={className} />;
    case "pr":
      return <PullRequestGlyph.pullRequest aria-hidden className={className} />;
    case "object":
      return <DatabaseIcon aria-hidden className={className} />;
  }
}

function hasCustomLabel(children: ReactNode, href: string): boolean {
  if (typeof children === "string") {
    const trimmed = children.trim();
    return trimmed.length > 0 && trimmed !== href.trim();
  }
  if (Array.isArray(children)) {
    const joined = children
      .map((part) => (typeof part === "string" || typeof part === "number" ? String(part) : ""))
      .join("")
      .trim();
    if (joined.length === 0) return children.length > 0;
    return joined !== href.trim();
  }
  return children !== null && children !== undefined;
}

export function SapMarkdownLinkChip(props: {
  readonly href: string;
  readonly parsed: SapParsedLink;
  readonly context: SapLinkDispatchContext;
  readonly children?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const label = hasCustomLabel(props.children, props.href)
    ? props.children
    : formatDefaultLabel(props.parsed);

  return (
    <button
      type="button"
      data-sap-uri={props.href}
      data-pending={pending ? "true" : undefined}
      aria-busy={pending || undefined}
      aria-label={props.href}
      disabled={pending}
      className={`inline-flex items-center gap-1 rounded-md border border-border/60 bg-card/60 px-1.5 py-0.5 align-baseline font-mono text-xs text-foreground transition-colors ${
        pending ? "cursor-wait opacity-75" : "cursor-pointer hover:bg-accent/70"
      }`}
      onMouseEnter={() => preloadSapPanelsChunk()}
      onFocus={() => preloadSapPanelsChunk()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (pending) return;
        setPending(true);
        void dispatchSapLink(props.parsed, props.context).then(
          () => setPending(false),
          () => setPending(false),
        );
      }}
    >
      {pending ? (
        <LoaderCircleIcon
          aria-hidden
          className="size-3 shrink-0 animate-spin text-muted-foreground"
        />
      ) : (
        <SapLinkIcon kind={props.parsed.kind} />
      )}
      <span>{label}</span>
    </button>
  );
}
