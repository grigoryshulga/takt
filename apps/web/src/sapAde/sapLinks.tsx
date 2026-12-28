/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import {
  createSapApiClient,
  extractSapPr,
  loadDiffSnapshotPayload,
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import type { SapUiNotification } from "@sap-ade/ui/lane-contracts";
import type {
  AbapUnitResult,
  AvailableProfile,
  ClassOverview,
  MainTab,
  TableViewDocument,
  WhereUsedResult,
} from "@sap-ade/ui/models";
import { loadVerifiedProfiles, matchSapProfileQuery } from "@sap-ade/ui/read-profile-model";
import type {
  SapCallerContext,
  SapCallerSurface,
  SapContributionId,
  SapTransportsInspectResult,
} from "@sap-ade/ui/rpc-types";
import { selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import { describeDatasetView } from "@sap-ade/ui/views";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { useRightPanelStore } from "../rightPanelStore";
import { readProject, readThreadShell } from "../state/entities";
import {
  findSapBindingByThreadId,
  findSapBindingByWorktreePath,
  readSapBindingsSummary,
} from "./sapBindingsStore";
import {
  bindSapWorkspaceThread,
  openSapViewRightPanelTab,
  preloadSapPanelsChunk,
} from "./sapViewRightPanelBridge";

export type SapObjectLinkView = "definition" | "source" | "overview" | "history";
export type SapDiffLinkKind = "object";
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
      readonly profile?: string | undefined;
    }
  | { readonly kind: "fm"; readonly functionName: string; readonly profile?: string | undefined }
  | {
      readonly kind: "where-used";
      readonly objectType?: string | undefined;
      readonly objectName: string;
      readonly profile?: string | undefined;
    }
  | { readonly kind: "unit"; readonly objectType: string; readonly objectName: string }
  | { readonly kind: "worktree"; readonly tab: MainTab; readonly filter?: string | undefined }
  | { readonly kind: "search"; readonly query: string; readonly profile?: string | undefined }
  | { readonly kind: "pr"; readonly prNumber: number; readonly profileId?: string | undefined }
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
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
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
const verifiedProfilesCache = new Map<
  string,
  { readonly profiles: readonly AvailableProfile[]; readonly expiresAt: number }
>();

export function invalidateVerifiedProfilesCache(scope?: {
  readonly environmentId?: string | null;
  readonly workspaceId?: string | null;
}): void {
  if (!scope?.environmentId && !scope?.workspaceId) {
    verifiedProfilesCache.clear();
    return;
  }
  verifiedProfilesCache.delete(`${scope.environmentId ?? ""}:${scope.workspaceId ?? ""}`);
}

export function mapWhereUsedRpcHits(raw: unknown): WhereUsedResult["hits"] {
  if (!Array.isArray(raw)) return [];
  const out: Array<WhereUsedResult["hits"][number]> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const name =
      typeof r.name === "string" ? r.name : typeof r.objectName === "string" ? r.objectName : "";
    if (!name) continue;
    const include =
      typeof r.include === "string"
        ? r.include
        : typeof r.includeName === "string"
          ? r.includeName
          : undefined;
    out.push({
      objectType:
        typeof r.type === "string"
          ? r.type
          : typeof r.objectType === "string"
            ? r.objectType
            : "PROG",
      objectName: name,
      ...(include ? { include } : {}),
      ...(typeof r.snippet === "string" || typeof r.line === "number"
        ? {
            snippets: [
              {
                ...(typeof r.snippet === "string" ? { snippet: r.snippet } : {}),
                ...(typeof r.line === "number" ? { lineNumber: r.line } : {}),
              },
            ],
          }
        : {}),
    });
  }
  return out;
}

const safeDecode = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};
const hasPathTraversal = (v: string) => v.includes("..") || v.includes("\\") || v.includes("\0");
const parseTypeAndName = (rest: string) => {
  const parts = rest.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const type = safeDecode(parts[0]!)?.trim().toUpperCase();
  const name = safeDecode(parts.slice(1).join("/"))?.trim();
  return type && name && !hasPathTraversal(type) && !hasPathTraversal(name) ? { type, name } : null;
};
const parseMaxRows = (raw: string | null) => {
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 200;
};
const parsePrNum = (raw: string | null | undefined) => {
  const s = raw?.trim();
  const n = s && /^#?[1-9]\d*$/.test(s) ? Number.parseInt(s.replace(/^#/, ""), 10) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export const isSapMarkdownHref = (href: string | undefined): boolean =>
  typeof href === "string" && parseSapUri(href) !== null;

export function parseSapUri(href: string): SapParsedLink | null {
  const trimmed = href.trim();
  if (!/^sap:\/\//i.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed.replace(/^sap:\/\//i, "https://sap.local/"));
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const host = segments[0]!.toLowerCase();
  const rest = segments.slice(1).join("/");
  const profile = url.searchParams.get("profile")?.trim() || undefined;

  if (host === "object" || host === "obj") {
    const p = parseTypeAndName(rest);
    if (!p) return null;
    const v = url.searchParams.get("view")?.trim().toLowerCase();
    const view: SapObjectLinkView | undefined =
      v === "definition" || v === "source" || v === "overview" || v === "history" ? v : undefined;
    return { kind: "object", objectType: p.type, objectName: p.name, view, profile };
  }
  if (host === "table" || host === "se16") {
    const table = safeDecode(rest)?.trim().toUpperCase();
    if (!table || hasPathTraversal(table)) return null;
    const fieldsParam = url.searchParams.get("fields")?.trim();
    return {
      kind: "table",
      table,
      profile,
      where: url.searchParams.get("where")?.trim() || undefined,
      fields: fieldsParam
        ? fieldsParam
            .split(",")
            .map((f) => f.trim().toUpperCase())
            .filter(Boolean)
        : undefined,
      maxRows: parseMaxRows(url.searchParams.get("maxRows")),
      mode: url.searchParams.get("mode")?.toLowerCase() === "struct" ? "struct" : "data",
    };
  }
  if (host === "diff") {
    const parts = rest.split("/").filter(Boolean);
    if (parts.length === 1) {
      const id = safeDecode(parts[0]!)?.trim();
      return id && !hasPathTraversal(id) ? { kind: "diff", id } : null;
    }
    const p = parseTypeAndName(rest);
    return p
      ? {
          kind: "diff",
          id: `${p.type}:${p.name}`,
          diffKind: "object",
          objectType: p.type,
          objectName: p.name,
        }
      : null;
  }
  if (host === "transport" || host === "tr") {
    const trkorr = safeDecode(segments[1] ?? "")
      ?.trim()
      .toUpperCase();
    return trkorr && !hasPathTraversal(trkorr)
      ? {
          kind: "transport",
          trkorr,
          tab: segments[2]?.toLowerCase() === "objects" ? "objects" : "transports",
          ...(profile ? { profile } : {}),
        }
      : null;
  }
  if (host === "fm" || host === "func") {
    const functionName = safeDecode(rest)?.trim().toUpperCase();
    return functionName && !hasPathTraversal(functionName)
      ? { kind: "fm", functionName, profile }
      : null;
  }
  if (host === "where-used" || host === "whereused") {
    const parts = rest.split("/").filter(Boolean);
    if (parts.length >= 2) {
      const p = parseTypeAndName(rest);
      return p ? { kind: "where-used", objectType: p.type, objectName: p.name, profile } : null;
    }
    const name = safeDecode(parts[0] ?? "")?.trim();
    return name && !hasPathTraversal(name)
      ? { kind: "where-used", objectName: name, profile }
      : null;
  }
  if (host === "unit") {
    const p = parseTypeAndName(rest);
    return p ? { kind: "unit", objectType: p.type, objectName: p.name } : null;
  }
  if (host === "worktree") {
    const rawTab = (segments[1] ?? "objects").toLowerCase();
    const tab: MainTab = ["transports", "repository", "approvals", "local", "objects"].includes(
      rawTab,
    )
      ? (rawTab as MainTab)
      : "objects";
    return { kind: "worktree", tab, filter: url.searchParams.get("filter")?.trim() || undefined };
  }
  if (host === "search") {
    const query = safeDecode(rest)?.trim() || url.searchParams.get("q")?.trim();
    return query ? { kind: "search", query, profile } : null;
  }
  if (host === "pr") {
    const parts = segments.slice(1);
    if (parts.length === 1) {
      const n = parsePrNum(safeDecode(parts[0]!));
      return n ? { kind: "pr", prNumber: n, ...(profile ? { profileId: profile } : {}) } : null;
    }
    if (parts.length === 2) {
      const pid = safeDecode(parts[0]!)?.trim();
      const n = parsePrNum(safeDecode(parts[1]!));
      return pid && !hasPathTraversal(pid) && n
        ? { kind: "pr", prNumber: n, profileId: pid }
        : null;
    }
    return null;
  }
  if (host === "dataset") {
    const datasetId = safeDecode(segments[1] ?? "")?.trim();
    return datasetId && !hasPathTraversal(datasetId)
      ? {
          kind: "dataset",
          datasetId,
          title: url.searchParams.get("title")?.trim() || undefined,
          profile,
        }
      : null;
  }
  return null;
}

const PROFILE_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function formatProfileNotFoundMessage(requestedProfile: string): string {
  const trimmed = requestedProfile.trim();
  if (!trimmed || PROFILE_UUID_RE.test(trimmed)) {
    return "Профиль SAP для этой ссылки не найден или не подтверждён в настройках.";
  }
  return `Профиль SAP «${trimmed}» не найден или не подтверждён в настройках.`;
}

export async function resolveSapProfileOverride(
  client: SapApiClient,
  environmentId: string,
  workspaceId: string,
  requestedProfile?: string,
) {
  if (!requestedProfile)
    return {
      ok: true as const,
      profileId: undefined,
      label: undefined,
      system: undefined,
      sapClient: undefined,
    };
  const key = `${environmentId}:${workspaceId}`;
  const cached = verifiedProfilesCache.get(key);
  const profiles =
    cached && cached.expiresAt > Date.now()
      ? cached.profiles
      : await loadVerifiedProfiles(client, workspaceId).then((p) => {
          if (p.length > 0) {
            verifiedProfilesCache.set(key, {
              profiles: p,
              expiresAt: Date.now() + VERIFIED_PROFILES_CACHE_TTL_MS,
            });
          }
          return p;
        });
  const matched = matchSapProfileQuery(profiles, requestedProfile);
  if (!matched)
    return { ok: false as const, message: formatProfileNotFoundMessage(requestedProfile) };
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- SAP profile mandant number, not an RPC client
  const sapClient = matched.client;
  return {
    ok: true as const,
    profileId: matched.id,
    label: matched.label,
    system: matched.system,
    ...(sapClient ? { sapClient } : {}),
  };
}

const isSapViewStillOpen = (workspaceId: string, viewKey?: string) =>
  !viewKey || Boolean(useSapStore.getState().byWorkspaceId[workspaceId]?.openViews[viewKey]);

export async function dispatchSapLink(
  parsed: SapParsedLink,
  context: SapLinkDispatchContext,
  options?: SapLinkDispatchOptions,
): Promise<void> {
  preloadSapPanelsChunk();
  const hydration = options?.hydration;
  const openMainSapSurface = () => {
    if (context.threadRef) useRightPanelStore.getState().open(context.threadRef, "sap");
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
      tone: "error",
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

  const requestedProfile =
    (("profile" in parsed ? parsed.profile : undefined) ?? context.profileId)?.trim() || undefined;
  const explicitWorkspaceId = context.workspaceId?.trim() || null;
  const threadShell = context.threadRef ? readThreadShell(context.threadRef) : null;
  const projectCwd = threadShell?.projectId
    ? (readProject({ environmentId, projectId: threadShell.projectId })?.workspaceRoot ?? undefined)
    : undefined;
  const effectiveCwd =
    context.cwd?.trim() || threadShell?.worktreePath?.trim() || projectCwd?.trim() || undefined;
  const threadBinding = context.threadRef
    ? findSapBindingByThreadId(environmentId, context.threadRef.threadId)
    : null;
  let workspaceId =
    explicitWorkspaceId ??
    threadBinding?.workspaceId ??
    (effectiveCwd
      ? (findSapBindingByWorktreePath(environmentId, effectiveCwd)?.workspaceId ?? null)
      : null);
  if (!workspaceId && effectiveCwd)
    workspaceId = await context.readWorkspaceId(
      connection,
      effectiveCwd,
      context.threadRef?.threadId,
    );
  if (!workspaceId) workspaceId = context.readActiveWorkspaceId(environmentId) ?? null;

  const client = (context.createClient ?? createSapApiClient)(connection);
  let fallbackProfileId = requestedProfile;
  const isReadOnlyLink =
    parsed.kind === "object" ||
    parsed.kind === "table" ||
    parsed.kind === "fm" ||
    parsed.kind === "where-used" ||
    parsed.kind === "search";
  if (!workspaceId && (requestedProfile || isReadOnlyLink)) {
    const bindings = Object.values(readSapBindingsSummary(environmentId));
    if (requestedProfile) {
      const needle = requestedProfile.toLowerCase();
      const matchedBinding = bindings.find(
        (b) =>
          b.workspaceId &&
          (b.profileId?.toLowerCase() === needle || b.systemId.toLowerCase() === needle),
      );
      if (matchedBinding?.workspaceId) workspaceId = matchedBinding.workspaceId;
    } else if (isReadOnlyLink) {
      const boundWs = bindings.find((b) => Boolean(b.workspaceId))?.workspaceId;
      if (boundWs) workspaceId = boundWs;
    }
  }
  if (!workspaceId && (requestedProfile || isReadOnlyLink)) {
    const profiles = await loadVerifiedProfiles(client, "");
    const matched = requestedProfile
      ? matchSapProfileQuery(profiles, requestedProfile)
      : isReadOnlyLink
        ? (profiles[0] ?? null)
        : null;
    if (matched) {
      fallbackProfileId = matched.id;
      workspaceId = `sap-readonly:${matched.id}`;
    }
  }
  if (!workspaceId) {
    context.notify({
      title: "SAP ADE",
      body: "Не удалось определить SAP workspace. Откройте тред с Git-worktree, привязанным к SAP.",
      tone: "error",
    });
    return;
  }

  const store = useSapStore.getState();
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
    const resolved = await resolveSapProfileOverride(
      client,
      environmentId,
      workspaceId,
      fallbackProfileId,
    );
    if (!resolved.ok) {
      context.notify({ title: "SAP ADE", body: resolved.message, tone: "error" });
      return;
    }
    if (context.threadRef) bindSapWorkspaceThread(workspaceId, context.threadRef);
    store.setActiveWorkspace(workspaceId);
    const profileId = resolved.profileId;
    const profileMeta = profileId
      ? {
          profileId,
          ...(resolved.system ? { system: resolved.system } : {}),
          ...(resolved.sapClient ? { client: resolved.sapClient } : {}),
          ...(resolved.label ? { profileLabel: resolved.label } : {}),
        }
      : {};

    switch (parsed.kind) {
      case "object": {
        if (parsed.view === "history") {
          store.setHistoryTarget(
            workspaceId,
            { type: parsed.objectType, name: parsed.objectName },
            profileId,
          );
          return;
        }
        const isClassLike = parsed.objectType === "CLAS" || parsed.objectType === "INTF";
        if (
          parsed.view === "overview" ||
          (isClassLike && (!parsed.view || parsed.view === "definition"))
        ) {
          const ch =
            hydration?.kind === "class" &&
            hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
              ? hydration
              : undefined;
          const viewKey = store.openInspector(workspaceId, {
            viewKind: "class",
            objectType: parsed.objectType,
            objectName: parsed.objectName,
            ...profileMeta,
            ...(ch ? { overview: ch.overview } : {}),
          })?.viewKey;
          if (ch?.complete) return;
          try {
            const overview = await client.request(
              "sap.classOverview",
              { workspaceId, name: parsed.objectName, ...(profileId ? { profileId } : {}) },
              { caller: makeCaller("repository") },
            );
            if (isSapViewStillOpen(workspaceId, viewKey))
              store.openInspector(
                workspaceId,
                {
                  viewKind: "class",
                  objectType: parsed.objectType,
                  objectName: parsed.objectName,
                  ...profileMeta,
                  overview,
                },
                { skipHistory: true },
              );
          } catch {
            if (!isClassLike) {
              openMainSapSurface();
              store.navigateRepository(workspaceId, {
                inspectObject: { type: parsed.objectType, name: parsed.objectName },
                ...(profileId ? { readProfileId: profileId } : {}),
              });
            }
          }
          return;
        }
        if (parsed.view === "source") {
          const opened = await client.request(
            "sap.repository.openSource",
            {
              workspaceId,
              object: { type: parsed.objectType, name: parsed.objectName },
              ...(profileId ? { profileId } : {}),
            },
            { caller: makeCaller("repository") },
          );
          if (opened.path && context.threadRef) {
            useRightPanelStore.getState().openFile(context.threadRef, opened.path);
            return;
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
        const th =
          hydration?.kind === "table" &&
          hydration.tableName.toUpperCase() === parsed.table.toUpperCase()
            ? hydration
            : undefined;
        const viewKey = store.openTable(workspaceId, {
          ...th?.document,
          tableName: parsed.table,
          ...(parsed.mode === "struct" ? { kind: "structure", mode: "struct" } : { mode: "data" }),
          ...(parsed.where ? { where: parsed.where } : {}),
          maxRows: th?.document.maxRows ?? parsed.maxRows,
          ...profileMeta,
        })?.viewKey;
        if (th?.complete && parsed.mode !== "struct") return;
        if (parsed.mode === "struct") {
          const details = await client.request(
            "sap.objectDetails",
            {
              workspaceId,
              object: { type: "TABL", name: parsed.table },
              ...(profileId ? { profileId } : {}),
            },
            { caller: makeCaller("repository") },
          );
          if (!isSapViewStillOpen(workspaceId, viewKey)) return;
          const fields = details.sections.flatMap((s) =>
            s.entries.map((e) => ({
              fieldname: e.name,
              datatype: e.detail,
              description: e.description,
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
        }
        return;
      }
      case "diff": {
        const snapshot = parsed.id
          ? await loadDiffSnapshotPayload(
              client,
              workspaceId,
              { token: parsed.id },
              { caller: makeCaller("sap-diff", "editor") },
            )
          : null;
        if (snapshot) store.openDiff(workspaceId, snapshot as Parameters<typeof store.openDiff>[1]);
        return;
      }
      case "transport": {
        const th = hydration?.kind === "transport" ? hydration : undefined;
        const opened = store.openTransport(workspaceId, {
          trkorr: parsed.trkorr,
          ...(profileId ? { profileId } : {}),
          ...(th?.initialInspect ? { initialInspect: th.initialInspect } : {}),
        });
        if (!opened) {
          context.notify({
            title: "SAP ADE",
            body: `Не удалось открыть транспорт ${parsed.trkorr}.`,
            tone: "error",
          });
          openMainSapSurface();
          return;
        }
        if (!context.threadRef) {
          openMainSapSurface();
        }
        return;
      }
      case "fm":
        store.openInspector(workspaceId, {
          viewKind: "fm",
          objectType: "FUNC",
          objectName: parsed.functionName,
          ...profileMeta,
        });
        return;
      case "where-used": {
        const wh =
          hydration?.kind === "where-used" &&
          hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
            ? hydration
            : undefined;
        const viewKey = store.openInspector(workspaceId, {
          viewKind: "whereUsed",
          objectType: parsed.objectType ?? "PROG",
          objectName: parsed.objectName,
          ...profileMeta,
          ...(wh ? { whereUsed: wh.whereUsed } : {}),
        })?.viewKey;
        if (wh?.complete) return;
        const res = await client.request(
          "sap.whereUsed",
          {
            workspaceId,
            name: parsed.objectName,
            ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
            ...(profileId ? { profileId } : {}),
          },
          { caller: makeCaller("repository") },
        );
        if (isSapViewStillOpen(workspaceId, viewKey))
          store.openInspector(
            workspaceId,
            {
              viewKind: "whereUsed",
              objectType: parsed.objectType ?? "PROG",
              objectName: parsed.objectName,
              ...profileMeta,
              whereUsed: { hits: mapWhereUsedRpcHits(res.hits) },
            },
            { skipHistory: true },
          );
        return;
      }
      case "unit":
        store.openInspector(workspaceId, {
          viewKind: "unit",
          objectType: parsed.objectType,
          objectName: parsed.objectName,
          ...(hydration?.kind === "unit" ? { unit: hydration.unit } : {}),
        });
        return;
      case "worktree":
        openMainSapSurface();
        if (parsed.tab === "local")
          store.navigateWorktreeTab(workspaceId, "objects", parsed.filter ?? "", {
            onlyChanged: true,
          });
        else store.navigateWorktreeTab(workspaceId, parsed.tab, parsed.filter ?? "");
        return;
      case "search":
        openMainSapSurface();
        store.navigateRepository(workspaceId, {
          query: parsed.query,
          ...(profileId ? { readProfileId: profileId } : {}),
        });
        return;
      case "dataset": {
        const desc = describeDatasetView({
          datasetId: parsed.datasetId,
          ...(parsed.title ? { title: parsed.title } : {}),
          ...(profileId ? { profileId } : {}),
        });
        if (!desc) {
          context.notify({
            title: "SAP ADE",
            body: "Некорректный идентификатор выборки данных.",
            tone: "error",
          });
          return;
        }
        if (context.threadRef)
          openSapViewRightPanelTab(context.threadRef, desc.viewKey, desc.title, true);
        else openMainSapSurface();
        return;
      }
      case "pr": {
        let pr = selectSapPrByNumber(useSapStore.getState(), parsed.prNumber, { environmentId });
        if (!pr) {
          try {
            const fetched = extractSapPr(
              await client.request(
                "sap.pr.get",
                { prNumber: parsed.prNumber, workspaceId },
                { caller: makeCaller("sap") },
              ),
            );
            if (fetched) {
              pr = fetched;
              store.hydratePrs([fetched], { environmentId });
            }
          } catch {}
        }
        const rawPid =
          pr?.profileId ||
          parsed.profileId ||
          store.byWorkspaceId[workspaceId]?.workspace?.profile.id ||
          "default";
        const pid = rawPid.toLowerCase().startsWith("sap-pr/") ? rawPid.slice(7) : rawPid;
        const repository = pr?.repository || `sap-pr/${pid}`;
        const projectId = context.threadRef
          ? readThreadShell(context.threadRef)?.projectId
          : undefined;
        if (context.threadRef && projectId) {
          useRightPanelStore.getState().openPullRequest(context.threadRef, {
            environmentId,
            projectId,
            host: "sap-pr.local",
            repository,
            number: parsed.prNumber,
            url: `https://sap-pr.local/${repository}/pull/${parsed.prNumber}`,
          });
          return;
        }
        context.openPullRequests?.(`#${parsed.prNumber}`);
      }
    }
  } catch (err) {
    context.notify({
      title: "SAP ADE",
      body: err instanceof Error ? err.message : "Не удалось открыть SAP-ссылку.",
      tone: "error",
    });
  }
}

function formatDefaultLabel(p: SapParsedLink): string {
  switch (p.kind) {
    case "object":
      return `${p.objectType} ${p.objectName}`;
    case "table":
      return p.table;
    case "diff":
      return p.objectName ? `Diff ${p.objectName}` : `Diff ${p.id}`;
    case "transport":
      return p.trkorr;
    case "fm":
      return p.functionName;
    case "where-used":
      return `Где используется ${p.objectName}`;
    case "unit":
      return `ABAP Unit ${p.objectName}`;
    case "worktree":
      return `SAP ${p.tab}`;
    case "search":
      return p.query;
    case "pr":
      return `SAP PR #${p.prNumber}`;
    case "dataset":
      return p.title ?? p.datasetId;
  }
}

const LINK_ICONS: Readonly<Partial<Record<SapParsedLink["kind"], LucideIcon>>> = {
  table: TableIcon,
  diff: FileDiffIcon,
  transport: PackageIcon,
  fm: PlayIcon,
  "where-used": WaypointsIcon,
  worktree: FolderGit2Icon,
  search: SearchIcon,
  dataset: DatabaseIcon,
};

export function SapMarkdownLinkChip(props: {
  readonly href: string;
  readonly children?: ReactNode;
  readonly context: SapLinkDispatchContext;
}) {
  const [busy, setBusy] = useState(false);
  const parsed = parseSapUri(props.href);
  if (!parsed)
    return (
      <span className="font-mono text-xs text-muted-foreground">
        {props.children ?? props.href}
      </span>
    );
  const label =
    props.children != null && String(props.children).trim() !== props.href.trim()
      ? props.children
      : formatDefaultLabel(parsed);
  const Icon = LINK_ICONS[parsed.kind] ?? Code2Icon;
  return (
    <button
      className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 align-baseline font-mono text-2xs text-foreground transition-colors hover:bg-muted"
      data-sap-link-kind={parsed.kind}
      disabled={busy}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void dispatchSapLink(parsed, props.context).finally(() => setBusy(false));
      }}
      type="button"
    >
      {busy ? (
        <LoaderCircleIcon aria-hidden className="size-3 shrink-0 animate-spin" />
      ) : parsed.kind === "pr" ? (
        <PullRequestGlyph.pullRequest aria-hidden className="size-3 shrink-0" />
      ) : (
        <Icon aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
}
