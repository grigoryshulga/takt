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
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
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

interface CachedProfiles {
  readonly profiles: readonly AvailableProfile[];
  readonly expiresAt: number;
}

const verifiedProfilesCache = new Map<string, CachedProfiles>();

export function invalidateVerifiedProfilesCache(scope?: {
  readonly environmentId?: string | null;
  readonly workspaceId?: string | null;
}): void {
  if (!scope?.environmentId && !scope?.workspaceId) {
    verifiedProfilesCache.clear();
    return;
  }
  const key = `${scope.environmentId ?? ""}:${scope.workspaceId ?? ""}`;
  verifiedProfilesCache.delete(key);
}

export function mapWhereUsedRpcHits(raw: unknown): WhereUsedResult["hits"] {
  if (!Array.isArray(raw)) return [];
  const out: Array<WhereUsedResult["hits"][number]> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const name =
      typeof rec.name === "string"
        ? rec.name
        : typeof rec.objectName === "string"
          ? rec.objectName
          : "";
    const type =
      typeof rec.type === "string"
        ? rec.type
        : typeof rec.objectType === "string"
          ? rec.objectType
          : "PROG";
    if (!name) continue;
    out.push({
      objectType: type,
      objectName: name,
      ...(typeof rec.include === "string"
        ? { include: rec.include }
        : typeof rec.includeName === "string"
          ? { include: rec.includeName }
          : {}),
      ...(typeof rec.snippet === "string" || typeof rec.line === "number"
        ? {
            snippets: [
              {
                ...(typeof rec.snippet === "string" ? { snippet: rec.snippet } : {}),
                ...(typeof rec.line === "number" ? { lineNumber: rec.line } : {}),
              },
            ],
          }
        : {}),
    });
  }
  return out;
}

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function hasPathTraversal(v: string): boolean {
  return v.includes("..") || v.includes("\\") || v.includes("\0");
}

function parseTypeAndName(rest: string): { readonly type: string; readonly name: string } | null {
  const parts = rest.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const type = safeDecode(parts[0]!)?.trim().toUpperCase();
  const name = safeDecode(parts.slice(1).join("/"))?.trim();
  if (!type || !name || hasPathTraversal(type) || hasPathTraversal(name)) return null;
  return { type, name };
}

function parseMaxRows(raw: string | null): number {
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 200;
}

export function isSapMarkdownHref(href: string | undefined): boolean {
  return typeof href === "string" && parseSapUri(href) !== null;
}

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

  switch (host) {
    case "object":
    case "obj": {
      const parsed = parseTypeAndName(rest);
      if (!parsed) return null;
      const v = url.searchParams.get("view")?.trim().toLowerCase();
      const view: SapObjectLinkView | undefined =
        v === "definition" || v === "source" || v === "overview" || v === "history" ? v : undefined;
      return { kind: "object", objectType: parsed.type, objectName: parsed.name, view, profile };
    }
    case "table":
    case "se16": {
      const table = safeDecode(rest)?.trim().toUpperCase();
      if (!table || hasPathTraversal(table)) return null;
      const mode = url.searchParams.get("mode")?.toLowerCase() === "struct" ? "struct" : "data";
      const where = url.searchParams.get("where")?.trim() || undefined;
      const fieldsParam = url.searchParams.get("fields")?.trim();
      const fields = fieldsParam
        ? fieldsParam
            .split(",")
            .map((f) => f.trim().toUpperCase())
            .filter(Boolean)
        : undefined;
      return {
        kind: "table",
        table,
        where,
        fields,
        maxRows: parseMaxRows(url.searchParams.get("maxRows")),
        mode,
        profile,
      };
    }
    case "diff": {
      const parts = rest.split("/").filter(Boolean);
      if (parts.length === 1) {
        const id = safeDecode(parts[0]!)?.trim();
        if (!id || hasPathTraversal(id)) return null;
        return { kind: "diff", id };
      }
      const parsed = parseTypeAndName(rest);
      if (!parsed) return null;
      return {
        kind: "diff",
        id: `${parsed.type}:${parsed.name}`,
        diffKind: "object",
        objectType: parsed.type,
        objectName: parsed.name,
      };
    }
    case "transport":
    case "tr": {
      const trkorr = safeDecode(segments[1] ?? "")
        ?.trim()
        .toUpperCase();
      if (!trkorr || hasPathTraversal(trkorr)) return null;
      const tab = segments[2]?.toLowerCase() === "objects" ? "objects" : "transports";
      return { kind: "transport", trkorr, tab };
    }
    case "fm":
    case "func": {
      const functionName = safeDecode(rest)?.trim().toUpperCase();
      if (!functionName || hasPathTraversal(functionName)) return null;
      return { kind: "fm", functionName, profile };
    }
    case "where-used":
    case "whereused": {
      const parts = rest.split("/").filter(Boolean);
      if (parts.length >= 2) {
        const parsed = parseTypeAndName(rest);
        if (!parsed) return null;
        return { kind: "where-used", objectType: parsed.type, objectName: parsed.name, profile };
      }
      const name = safeDecode(parts[0] ?? "")?.trim();
      if (!name || hasPathTraversal(name)) return null;
      return { kind: "where-used", objectName: name, profile };
    }
    case "unit": {
      const parsed = parseTypeAndName(rest);
      if (!parsed) return null;
      return { kind: "unit", objectType: parsed.type, objectName: parsed.name };
    }
    case "worktree": {
      const rawTab = (segments[1] ?? "objects").toLowerCase();
      const tab: MainTab =
        rawTab === "transports" ||
        rawTab === "repository" ||
        rawTab === "approvals" ||
        rawTab === "local" ||
        rawTab === "objects"
          ? (rawTab as MainTab)
          : "objects";
      const filter = url.searchParams.get("filter")?.trim() || undefined;
      return { kind: "worktree", tab, filter };
    }
    case "search": {
      const query = safeDecode(rest)?.trim() || url.searchParams.get("q")?.trim();
      if (!query) return null;
      return { kind: "search", query, profile };
    }
    case "pr": {
      const parts = segments.slice(1);
      if (parts.length === 1) {
        const raw = safeDecode(parts[0]!)?.trim();
        const num =
          raw && /^#?[1-9]\d*$/.test(raw) ? Number.parseInt(raw.replace(/^#/, ""), 10) : Number.NaN;
        if (!Number.isSafeInteger(num) || num <= 0) return null;
        return { kind: "pr", prNumber: num, ...(profile ? { profileId: profile } : {}) };
      }
      if (parts.length === 2) {
        const pid = safeDecode(parts[0]!)?.trim();
        const raw = safeDecode(parts[1]!)?.trim();
        const num =
          raw && /^#?[1-9]\d*$/.test(raw) ? Number.parseInt(raw.replace(/^#/, ""), 10) : Number.NaN;
        if (!pid || hasPathTraversal(pid) || !Number.isSafeInteger(num) || num <= 0) return null;
        return { kind: "pr", prNumber: num, profileId: pid };
      }
      return null;
    }
    case "dataset": {
      const datasetId = safeDecode(segments[1] ?? "")?.trim();
      if (!datasetId || hasPathTraversal(datasetId)) return null;
      const title = url.searchParams.get("title")?.trim() || undefined;
      return { kind: "dataset", datasetId, title, profile };
    }
    default:
      return null;
  }
}

async function resolveProfileOverride(
  client: SapApiClient,
  environmentId: string,
  workspaceId: string,
  requestedProfile: string | undefined,
): Promise<
  | {
      readonly ok: true;
      readonly profileId?: string;
      readonly label?: string;
      readonly system?: string;
      readonly sapClient?: string;
    }
  | { readonly ok: false; readonly message: string }
> {
  if (!requestedProfile) return { ok: true };
  const key = `${environmentId}:${workspaceId}`;
  const now = Date.now();
  const cached = verifiedProfilesCache.get(key);
  let profiles: readonly AvailableProfile[];
  if (cached && cached.expiresAt > now) {
    profiles = cached.profiles;
  } else {
    profiles = await loadVerifiedProfiles(client, workspaceId);
    verifiedProfilesCache.set(key, { profiles, expiresAt: now + VERIFIED_PROFILES_CACHE_TTL_MS });
  }
  const matched = matchSapProfileQuery(profiles, requestedProfile);
  if (!matched) {
    return { ok: false, message: `Профиль SAP «${requestedProfile}» не найден.` };
  }
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- SAP profile mandant number, not an RPC client
  const sapClient = matched.client;
  return {
    ok: true,
    profileId: matched.id,
    label: matched.label,
    system: matched.system,
    ...(sapClient ? { sapClient } : {}),
  };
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

  if (context.threadRef) bindSapWorkspaceThread(workspaceId, context.threadRef);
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
    const resolved = await resolveProfileOverride(
      client,
      environmentId,
      workspaceId,
      requestedProfile,
    );
    if (!resolved.ok) {
      context.notify({ title: "SAP ADE", body: resolved.message, tone: "error" });
      return;
    }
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
          const classHydration =
            hydration?.kind === "class" &&
            hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
              ? hydration
              : undefined;
          const viewKey = store.openInspector(workspaceId, {
            viewKind: "class",
            objectType: parsed.objectType,
            objectName: parsed.objectName,
            ...profileMeta,
            ...(classHydration ? { overview: classHydration.overview } : {}),
          })?.viewKey;
          if (classHydration?.complete) return;
          try {
            const overview = await client.request(
              "sap.classOverview",
              { workspaceId, name: parsed.objectName, ...(profileId ? { profileId } : {}) },
              { caller: makeCaller("repository") },
            );
            if (!isSapViewStillOpen(workspaceId, viewKey)) return;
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
          if (!profileId) {
            try {
              const opened = await client.request(
                "sap.openLocal",
                { workspaceId, object: { type: parsed.objectType, name: parsed.objectName } },
                { caller: makeCaller("sap") },
              );
              if (opened.path && context.threadRef) {
                useRightPanelStore.getState().openFile(context.threadRef, opened.path);
                return;
              }
            } catch {
              // fall through to repository source
            }
          }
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
        const tableHydration =
          hydration?.kind === "table" &&
          hydration.tableName.toUpperCase() === parsed.table.toUpperCase()
            ? hydration
            : undefined;
        const viewKey = store.openTable(workspaceId, {
          ...tableHydration?.document,
          tableName: parsed.table,
          ...(parsed.mode === "struct" ? { kind: "structure", mode: "struct" } : { mode: "data" }),
          ...(parsed.where ? { where: parsed.where } : {}),
          maxRows: tableHydration?.document.maxRows ?? parsed.maxRows,
          ...profileMeta,
        })?.viewKey;
        if (tableHydration?.complete && parsed.mode !== "struct") return;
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
        }
        return;
      }

      case "diff": {
        const snapshot =
          parsed.objectType && parsed.objectName
            ? await client.request(
                "sap.local.objectDiff",
                { workspaceId, object: `${parsed.objectType}:${parsed.objectName}` },
                { caller: makeCaller("sap-diff", "editor") },
              )
            : await loadDiffSnapshotPayload(
                client,
                workspaceId,
                { token: parsed.id },
                { caller: makeCaller("sap-diff", "editor") },
              );
        if (snapshot) store.openDiff(workspaceId, snapshot as Parameters<typeof store.openDiff>[1]);
        return;
      }

      case "transport": {
        openMainSapSurface();
        const trHydration = hydration?.kind === "transport" ? hydration : undefined;
        store.openTransport(workspaceId, {
          trkorr: parsed.trkorr,
          ...(profileId ? { profileId } : {}),
          ...(trHydration?.initialInspect ? { initialInspect: trHydration.initialInspect } : {}),
        });
        return;
      }

      case "fm": {
        store.openInspector(workspaceId, {
          viewKind: "fm",
          objectType: "FUNC",
          objectName: parsed.functionName,
          ...profileMeta,
        });
        return;
      }

      case "where-used": {
        const wuHydration =
          hydration?.kind === "where-used" &&
          hydration.objectName.toUpperCase() === parsed.objectName.toUpperCase()
            ? hydration
            : undefined;
        const viewKey = store.openInspector(workspaceId, {
          viewKind: "whereUsed",
          objectType: parsed.objectType ?? "PROG",
          objectName: parsed.objectName,
          ...profileMeta,
          ...(wuHydration ? { whereUsed: wuHydration.whereUsed } : {}),
        })?.viewKey;
        if (wuHydration?.complete) return;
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
        if (!isSapViewStillOpen(workspaceId, viewKey)) return;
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

      case "unit": {
        const unitHydration = hydration?.kind === "unit" ? hydration : undefined;
        store.openInspector(workspaceId, {
          viewKind: "unit",
          objectType: parsed.objectType,
          objectName: parsed.objectName,
          ...(unitHydration ? { unit: unitHydration.unit } : {}),
        });
        return;
      }

      case "worktree": {
        openMainSapSurface();
        if (parsed.tab === "local") {
          store.navigateWorktreeTab(workspaceId, "objects", parsed.filter ?? "", {
            onlyChanged: true,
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
        let pr = selectSapPrByNumber(useSapStore.getState(), parsed.prNumber, { environmentId });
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
              store.hydratePrs([fetchedPr], { environmentId });
            }
          } catch {
            // Fall back to synthetic PR ref below.
          }
        }
        const wsProfileId = store.byWorkspaceId[workspaceId]?.workspace?.profile.id;
        const rawPid = pr?.profileId || parsed.profileId || wsProfileId || "default";
        const pid = rawPid.toLowerCase().startsWith("sap-pr/")
          ? rawPid.slice("sap-pr/".length)
          : rawPid;
        const repository = pr?.repository || `sap-pr/${pid}`;
        const url = `https://sap-pr.local/${repository}/pull/${parsed.prNumber}`;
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
            url,
          });
          return;
        }
        context.openPullRequests?.(`#${parsed.prNumber}`);
        return;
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

function formatDefaultLabel(parsed: SapParsedLink): string {
  switch (parsed.kind) {
    case "object":
      return `${parsed.objectType} ${parsed.objectName}`;
    case "table":
      return parsed.table;
    case "diff":
      return parsed.objectName ? `Diff ${parsed.objectName}` : `Diff ${parsed.id}`;
    case "transport":
      return parsed.trkorr;
    case "fm":
      return parsed.functionName;
    case "where-used":
      return `Где используется ${parsed.objectName}`;
    case "unit":
      return `ABAP Unit ${parsed.objectName}`;
    case "worktree":
      return `SAP ${parsed.tab}`;
    case "search":
      return parsed.query;
    case "pr":
      return `SAP PR #${parsed.prNumber}`;
    case "dataset":
      return parsed.title ?? parsed.datasetId;
  }
}

function SapLinkIcon({ kind }: { readonly kind: SapParsedLink["kind"] }) {
  const cls = "size-3 shrink-0";
  switch (kind) {
    case "table":
      return <TableIcon aria-hidden className={cls} />;
    case "diff":
      return <FileDiffIcon aria-hidden className={cls} />;
    case "transport":
      return <PackageIcon aria-hidden className={cls} />;
    case "fm":
      return <PlayIcon aria-hidden className={cls} />;
    case "where-used":
      return <WaypointsIcon aria-hidden className={cls} />;
    case "worktree":
      return <FolderGit2Icon aria-hidden className={cls} />;
    case "search":
      return <SearchIcon aria-hidden className={cls} />;
    case "dataset":
      return <DatabaseIcon aria-hidden className={cls} />;
    case "pr":
      return <PullRequestGlyph.pullRequest aria-hidden className={cls} />;
    default:
      return <Code2Icon aria-hidden className={cls} />;
  }
}

export function SapMarkdownLinkChip(props: {
  readonly href: string;
  readonly children?: ReactNode;
  readonly context: SapLinkDispatchContext;
}) {
  const [busy, setBusy] = useState(false);
  const parsed = parseSapUri(props.href);
  if (!parsed) {
    return (
      <span className="font-mono text-xs text-muted-foreground">
        {props.children ?? props.href}
      </span>
    );
  }
  const hasCustom =
    props.children !== undefined &&
    props.children !== null &&
    String(props.children).trim() !== props.href.trim();
  const label = hasCustom ? props.children : formatDefaultLabel(parsed);

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await dispatchSapLink(parsed, props.context);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 align-baseline font-mono text-2xs text-foreground transition-colors hover:bg-muted"
      data-sap-link-kind={parsed.kind}
      disabled={busy}
      onClick={() => void handleClick()}
      type="button"
    >
      {busy ? (
        <LoaderCircleIcon aria-hidden className="size-3 shrink-0 animate-spin" />
      ) : (
        <SapLinkIcon kind={parsed.kind} />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
}
