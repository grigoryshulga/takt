import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  makeMcpAppHost,
  McpAppHostRefusal,
  type McpAppCallToolResult,
  type McpAppDisplayMode,
  type McpAppDownload,
  type McpAppHost,
  type McpAppHostContext,
} from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef, ThreadId, TurnItemId } from "@t3tools/contracts";
import {
  clampMcpAppHeight,
  MCP_APP_COLOR_SCHEME_PARAM,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_MAX_HEIGHT,
  mcpAppAllowAttribute,
  mcpAppFileName,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { parseThreadLinkHref, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { GitFork, History, Info, Lock, Minimize2Icon, Puzzle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type FocusEvent, type ToggleEvent } from "react";
import { flushSync } from "react-dom";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { APP_BASE_NAME, APP_VERSION } from "~/branding";
import { attachMcpAppDocumentLink } from "~/components/chat/mcpAppDocumentLink";
import { Button } from "~/components/ui/button";
import { isConfirmDialogActive, requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { cn, randomUUID } from "~/lib/utils";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import { createSapApiClient, type SapApiClient } from "@sap-ade/ui/api-client";
import { SapDataExplorer } from "@sap-ade/ui/dataset";
import { SapPrChatAnchorCard } from "@sap-ade/ui/pr";
import type { SapPullRequest, SapTransportsInspectResult } from "@sap-ade/ui/rpc-types";
import {
  selectActiveJobForPr,
  selectSapPrById,
  selectSapPrByNumber,
  useSapStore,
} from "@sap-ade/ui/store";
import { SapPrListSkeleton, useDelayedLoading } from "@sap-ade/ui/ui";
import type { AbapUnitResult, TableField } from "@sap-ade/ui/models";
import { useSapHost } from "@sap-ade/ui/host";
import { createSapLinkDispatchContext } from "~/sapAde";
import { T3SapHostProvider } from "~/sapAde/host/T3SapHostProvider";
import {
  dispatchSapLink,
  isSapMarkdownHref,
  mapWhereUsedRpcHits,
  parseSapUri,
  type SapLinkHydration,
  type SapParsedLink,
} from "~/sapAde/sapLinks";
import { preloadSapPanelsChunk } from "~/sapAde/sapViewRightPanelBridge";
import {
  buildSapMcpAppStyleVariables,
  canAutoSaveSapDownload,
  decodeSapDownloadResource,
  extractSapToolResultMetaEnv,
  getSapMcpAppMetadata,
  isSapAbapUnitMcpApp,
  isSapDataExplorerMcpApp,
  isSapEnhancementsMcpApp,
  isSapLocksQueueMcpApp,
  isSapPrCardMcpApp,
  isSapSt22DumpMcpApp,
  isSapVersionTimelineMcpApp,
  isSapWhereUsedMcpApp,
  parseSapAbapUnitPayload,
  parseSapDataExplorerPayload,
  parseSapDownloadFileRequest,
  parseSapEnhancementsPayload,
  parseSapLocksQueuePayload,
  parseSapOpenLinkRequest,
  parseSapSt22DumpPayload,
  parseSapTablePayload,
  parseSapTransportStatusBatchPayload,
  parseSapVersionTimelinePayload,
  parseSapWhereUsedPayload,
  SAP_MCP_APP_MAX_DOWNLOAD_BYTES,
  unwrapSapToolInputRecord,
  type SapAbapUnitPayload,
  type SapMcpTablePayload,
  type SapObjectVersionItem,
  type SapWhereUsedPayload,
} from "~/sapAde/sapMcpApps";
import {
  SAP_ENHANCEMENTS_COMPACT_TITLE,
  SAP_ENHANCEMENTS_ERROR_FALLBACK,
  SAP_ENHANCEMENTS_TITLE,
  SapMcpAppEnhancementsCard,
} from "~/sapAde/SapMcpAppEnhancements";
import {
  SAP_LOCKS_QUEUE_ERROR_FALLBACK,
  SAP_LOCKS_QUEUE_TITLE,
  SapMcpAppLocksQueueCard,
} from "~/sapAde/SapMcpAppLocksQueue";
import { SapMcpAppV150Shell } from "~/sapAde/SapMcpAppV150Shell";
import {
  SAP_VERSION_TIMELINE_ERROR_FALLBACK,
  SAP_VERSION_TIMELINE_TITLE,
  SapMcpAppVersionTimelineCard,
} from "~/sapAde/SapMcpAppVersionTimeline";
import {
  SAP_WHERE_USED_ERROR_FALLBACK,
  SAP_WHERE_USED_TITLE,
  SapMcpAppWhereUsedCard,
} from "~/sapAde/SapMcpAppWhereUsed";
import {
  McpAppFrameMinimal,
  SAP_ABAP_UNIT_TITLE,
  SAP_ST22_DUMP_TITLE,
  SapAbapUnitCard,
  SapMcpAppTableView,
  SapSt22DumpCard,
  SapTransportStatusBatchCard,
} from "~/sapAde/SapMcpAppMinimal";
import {
  isLatestCollapsibleSapMcpApp,
  makeSapMcpAppCollapseKey,
  sapMcpAppCollapseStore,
  useSapMcpAppCollapseOverride,
} from "~/sapAde/sapMcpAppCollapseStore";
import { getSapMcpAppOuterBorderClass, SapMcpAppHeader } from "~/sapAde/SapMcpAppHeader";
import { extractSapMcpAppSummary, normalizeSapMcpAppEnv } from "~/sapAde/sapMcpAppSummary";
import { readSapActiveWorkspaceId, readSapAdeConnection } from "~/sapAde/sapRuntime";
import {
  SAP_SPILLOVER_EXPIRED_NOTICE,
  useHydratedSapToolResult,
  type SapHydrationState,
} from "~/sapAde/useHydratedSapToolResult";
import { readThreadShell, useTimelineVisibleTurnItems } from "~/state/entities";
import { mcpAppEnvironment } from "~/state/mcpApps";
import { useTurnItemDetail } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

const commandFailure = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const error = squashAtomCommandFailure(result);
  return new McpAppHostRefusal({
    message:
      error instanceof Error && error.message.trim() !== "" ? error.message : "Request failed.",
  });
};

const isMcpAppHostRefusal = Schema.is(McpAppHostRefusal);

const fullscreenSupported =
  typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;

function canEnterFullscreenNow(
  doc: Document,
  currentBox: HTMLDivElement | null,
  awaitingUser: boolean | undefined,
): boolean {
  const otherFullscreen = doc.querySelector("[data-mcp-app-fullscreen]");
  return (
    fullscreenSupported &&
    awaitingUser !== true &&
    !isConfirmDialogActive() &&
    (otherFullscreen === null || otherFullscreen === currentBox)
  );
}

const PAGE_ACTIVATION_MS = 5_000;

let lastPageInputAt = Number.NEGATIVE_INFINITY;
if (typeof window !== "undefined") {
  const note = () => {
    lastPageInputAt = performance.now();
  };
  if (navigator.userActivation?.isActive) note();
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"] as const) {
    window.addEventListener(type, note, true);
  }
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

interface SapMcpAppFrameProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly conversationThreadId: ThreadId;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly cwd?: string | undefined;
  readonly itemId: TurnItemId;
  readonly revision: string;
  readonly app: McpAppReference;
  readonly onSendMessage: ((text: string) => Promise<void>) | undefined;
  readonly awaitingUser?: boolean;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function pushPrCandidates(candidates: unknown[], value: Record<string, unknown>) {
  if (isPlainObject(value.pr)) candidates.push(value.pr);
  if (value.spilled === true && isPlainObject(value.metadata)) {
    const metadata = value.metadata;
    const topSapUri = asNonEmptyString(value.sapUri);
    const withSapUri = (record: Record<string, unknown>) =>
      topSapUri && !asNonEmptyString(record.sapUri) ? { ...record, sapUri: topSapUri } : record;
    if (isPlainObject(metadata.pr)) candidates.push(withSapUri(metadata.pr));
    candidates.push(withSapUri(metadata));
  }
  candidates.push(value);
}

function parseFallbackSapPr(
  toolResult: McpAppCallToolResult | undefined,
  toolArgs: unknown,
): {
  readonly pr: SapPullRequest | null;
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly profileId?: string | undefined;
} {
  const candidates: unknown[] = [];
  if (isPlainObject(toolResult)) {
    const structured = (toolResult as { readonly structuredContent?: unknown }).structuredContent;
    if (isPlainObject(structured)) {
      pushPrCandidates(candidates, structured);
    }
    const content = (toolResult as { readonly content?: unknown }).content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
          try {
            const parsed = JSON.parse(block.text) as unknown;
            if (isPlainObject(parsed)) {
              pushPrCandidates(candidates, parsed);
            }
          } catch {
            // Non-JSON text block; ignore.
          }
        }
      }
    }
  }
  if (isPlainObject(toolArgs)) {
    candidates.push(toolArgs);
  }

  for (const candidate of candidates) {
    if (!isPlainObject(candidate)) continue;
    const sapUri = asNonEmptyString(candidate.sapUri);
    const parsedUri = sapUri ? parseSapUri(sapUri) : null;
    const uriPr = parsedUri?.kind === "pr" ? parsedUri : undefined;
    const number =
      asPositiveNumber(candidate.number) ?? asPositiveNumber(candidate.prNumber) ?? uriPr?.prNumber;
    const id = asNonEmptyString(candidate.id) ?? asNonEmptyString(candidate.prId);
    const profileId = asNonEmptyString(candidate.profileId) ?? uriPr?.profileId;
    const title = asNonEmptyString(candidate.title) ?? asNonEmptyString(candidate.prTitle);
    if (number !== undefined && (id || title)) {
      const stateRaw = asNonEmptyString(candidate.state);
      const state =
        stateRaw === "open" ||
        stateRaw === "merging" ||
        stateRaw === "reconciling" ||
        stateRaw === "checkpoint_pending" ||
        stateRaw === "merged" ||
        stateRaw === "needs_attention" ||
        stateRaw === "closed"
          ? stateRaw
          : "open";
      const baseEnvRaw = asNonEmptyString(candidate.baseEnv)?.toUpperCase();
      const baseEnv =
        baseEnvRaw === "PRD" || baseEnvRaw === "PROD"
          ? "PRD"
          : baseEnvRaw === "TEST" || baseEnvRaw === "QAS"
            ? "TEST"
            : "DEV";
      const transport =
        asNonEmptyString(candidate.transport) ?? asNonEmptyString(candidate.resolvedTransport);
      const resolvedTransport = asNonEmptyString(candidate.resolvedTransport) ?? transport;
      const pr: SapPullRequest = {
        ...(candidate as unknown as SapPullRequest),
        id: id ?? `pr-${number}`,
        number,
        profileId: profileId ?? "default",
        workspaceId: asNonEmptyString(candidate.workspaceId) ?? "",
        baseEnv,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- SAP PR technical fallback identifier
        title: title ?? `SAP PR #${number}`,
        state,
        ...(transport ? { transport } : {}),
        ...(resolvedTransport ? { resolvedTransport } : {}),
        commits: Array.isArray(candidate.commits)
          ? (candidate.commits as SapPullRequest["commits"])
          : [],
        createdAt: asNonEmptyString(candidate.createdAt) ?? new Date().toISOString(),
        updatedAt: asNonEmptyString(candidate.updatedAt) ?? new Date().toISOString(),
      };
      return { pr, prId: pr.id, prNumber: pr.number, profileId: pr.profileId };
    }
    if (id || number !== undefined) {
      return {
        pr: null,
        ...(id ? { prId: id } : {}),
        ...(number !== undefined ? { prNumber: number } : {}),
        ...(profileId ? { profileId } : {}),
      };
    }
  }
  return { pr: null };
}

function unwrapToolArgs(toolArgs: unknown): Record<string, unknown> | undefined {
  return unwrapSapToolInputRecord(toolArgs);
}

function isSapPrDryRun(toolResult: McpAppCallToolResult | undefined, toolArgs: unknown): boolean {
  if (unwrapToolArgs(toolArgs)?.dryRun === true) return true;
  if (isPlainObject(toolResult)) {
    const structured = (toolResult as { readonly structuredContent?: unknown }).structuredContent;
    if (isPlainObject(structured) && structured.dryRun === true) return true;
    const content = (toolResult as { readonly content?: unknown }).content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
          try {
            const parsed = JSON.parse(block.text) as unknown;
            if (isPlainObject(parsed) && parsed.dryRun === true) return true;
          } catch {
            // Non-JSON text block; ignore.
          }
        }
      }
    }
  }
  return false;
}

function hasExplicitNullPrWithoutRef(toolResult: McpAppCallToolResult | undefined): boolean {
  if (!isPlainObject(toolResult)) return false;
  const checkRecord = (record: Record<string, unknown>): boolean =>
    record.spilled !== true &&
    "pr" in record &&
    record.pr === null &&
    asNonEmptyString(record.prId) === undefined &&
    asPositiveNumber(record.prNumber) === undefined &&
    asNonEmptyString(record.sapUri) === undefined;

  const structured = (toolResult as { readonly structuredContent?: unknown }).structuredContent;
  if (isPlainObject(structured) && checkRecord(structured)) return true;
  const content = (toolResult as { readonly content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed = JSON.parse(block.text) as unknown;
          if (isPlainObject(parsed) && checkRecord(parsed)) return true;
        } catch {
          // Non-JSON text block; ignore.
        }
      }
    }
  }
  return false;
}

function SapPrCardNativeFrame(props: SapMcpAppFrameProps) {
  const detail = useTurnItemDetail({
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    revision: props.revision,
  });
  const storedItem = detail.data?.item;
  const toolCall =
    storedItem?.type === "dynamic_tool"
      ? {
          arguments: storedItem.input,
          result: (storedItem.output as { readonly result?: unknown } | undefined)?.result as
            | McpAppCallToolResult
            | undefined,
        }
      : undefined;

  const suppressCard =
    isSapPrDryRun(toolCall?.result, toolCall?.arguments) ||
    hasExplicitNullPrWithoutRef(toolCall?.result);
  const fallback = parseFallbackSapPr(toolCall?.result, toolCall?.arguments);

  const livePr = useSapStore((state) => {
    if (fallback.prId) {
      const byId = selectSapPrById(state, fallback.prId, { environmentId: props.environmentId });
      if (byId) return byId;
    }
    if (fallback.prNumber !== undefined) {
      return selectSapPrByNumber(state, fallback.prNumber, {
        environmentId: props.environmentId,
        profileId: fallback.profileId,
      });
    }
    return null;
  });

  const resolvedPr = livePr ?? fallback.pr;
  const showSkeleton = useDelayedLoading(!resolvedPr && detail.isPending, {
    delayMs: 150,
    minVisibleMs: 300,
  });
  const activeJob = useSapStore((state) =>
    resolvedPr
      ? selectActiveJobForPr(state, {
          environmentId: props.environmentId,
          prId: resolvedPr.id,
          repository: resolvedPr.repository,
          profileId: resolvedPr.profileId,
          prNumber: resolvedPr.number,
        })
      : null,
  );

  if (suppressCard) {
    return null;
  }

  if (!resolvedPr) {
    if (showSkeleton) {
      return (
        <div
          className="overflow-hidden rounded-lg border border-border/60"
          data-sap-mcp-app-kind="sap-pr-card"
        >
          <SapPrListSkeleton className="border-y-0" count={1} />
        </div>
      );
    }
    if (detail.isPending) {
      return <div data-sap-mcp-app-kind="sap-pr-card" />;
    }
    return (
      <div
        className="rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-muted-foreground text-xs"
        data-sap-mcp-app-kind="sap-pr-card"
      >
        <T>SAP Pull Request details are unavailable.</T>
      </div>
    );
  }

  const handleOpenPr = (pr: SapPullRequest) => {
    useSapStore.getState().hydratePrs([pr], { environmentId: props.environmentId });
    const uri = pr.profileId
      ? `sap://pr/${encodeURIComponent(pr.profileId)}/${pr.number}`
      : `sap://pr/${pr.number}`;
    const parsed = parseSapUri(uri);
    if (!parsed) return;
    const targetThreadRef =
      props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId);
    const context = createSapLinkDispatchContext({
      environmentId: props.environmentId,
      threadRef: targetThreadRef,
      cwd: props.cwd,
    });
    void dispatchSapLink(parsed, context);
  };

  return (
    <div data-sap-mcp-app-kind="sap-pr-card">
      <SapPrChatAnchorCard activeJob={activeJob} onOpenPr={handleOpenPr} pr={resolvedPr} />
    </div>
  );
}

function extractToolResultRecord(
  toolResult: McpAppCallToolResult | undefined,
): Record<string, unknown> | null {
  if (!isPlainObject(toolResult)) return null;
  const structured = (toolResult as { readonly structuredContent?: unknown }).structuredContent;
  if (isPlainObject(structured) && structured.spilled !== true) {
    return structured;
  }
  const content = (toolResult as { readonly content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed = JSON.parse(block.text) as unknown;
          if (isPlainObject(parsed) && parsed.spilled !== true) {
            return parsed;
          }
        } catch {
          // Non-JSON text block; ignore.
        }
      }
    }
  }
  return null;
}

function buildWhereUsedHydration(
  effectiveResult: McpAppCallToolResult | undefined,
  payload: SapWhereUsedPayload,
): SapLinkHydration {
  const rawRecord = extractToolResultRecord(effectiveResult);
  const rawWhereUsed =
    rawRecord && isPlainObject(rawRecord.whereUsed) ? rawRecord.whereUsed : undefined;
  const rawHits = Array.isArray(rawRecord?.hits)
    ? rawRecord.hits
    : Array.isArray(rawWhereUsed?.hits)
      ? rawWhereUsed.hits
      : null;

  const hits = rawHits
    ? mapWhereUsedRpcHits(rawHits as Parameters<typeof mapWhereUsedRpcHits>[0])
    : payload.items.map((item) => ({
        objectType: item.objectType,
        objectName: item.objectName,
        ...(item.member ? { include: item.member } : {}),
        ...(item.snippet || item.line !== undefined
          ? {
              snippets: [
                {
                  ...(item.snippet ? { snippet: item.snippet } : {}),
                  ...(item.line !== undefined ? { lineNumber: item.line } : {}),
                },
              ],
            }
          : {}),
      }));

  const complete = payload.truncated !== true && hits.length >= payload.totalCount;
  return {
    kind: "where-used",
    objectName: payload.objectName,
    ...(payload.objectType ? { objectType: payload.objectType } : {}),
    whereUsed: { hits },
    complete,
  };
}

function buildTableHydration(
  effectiveResult: McpAppCallToolResult | undefined,
  payload: SapMcpTablePayload,
): SapLinkHydration {
  const rawRecord = extractToolResultRecord(effectiveResult);
  const rawDefinition =
    rawRecord && isPlainObject(rawRecord.definition) ? rawRecord.definition : undefined;
  const rawDefFields = Array.isArray(rawDefinition?.fields)
    ? (rawDefinition.fields as readonly TableField[])
    : undefined;
  const fieldNames = payload.columns.map((col) => col.key);
  const complete = payload.rows.length >= payload.totalRows;

  return {
    kind: "table",
    tableName: payload.tableName,
    document: {
      tableName: payload.tableName,
      kind: "table",
      mode: "data",
      maxRows: Math.max(payload.rows.length, 100),
      ...(rawDefFields && rawDefFields.length > 0 ? { definition: { fields: rawDefFields } } : {}),
      data: {
        fields: fieldNames,
        rows: payload.rows,
      },
    },
    complete,
  };
}

function buildAbapUnitHydration(
  effectiveResult: McpAppCallToolResult | undefined,
  payload: SapAbapUnitPayload,
): SapLinkHydration {
  const rawRecord = extractToolResultRecord(effectiveResult);
  const rawUnit = rawRecord && isPlainObject(rawRecord.unit) ? rawRecord.unit : undefined;
  const unit: AbapUnitResult = rawUnit
    ? (rawUnit as unknown as AbapUnitResult)
    : {
        passed: payload.failedCount === 0,
        testsFound: payload.tests.length > 0,
        failureCount: payload.failedCount,
        tests: payload.tests.map((entry) => ({
          name: entry.name,
          status: entry.status,
          ...(entry.detail ? { message: entry.detail } : {}),
          ...(entry.objectType ? { objectType: entry.objectType } : {}),
          ...(entry.target ? { objectName: entry.target } : {}),
          ...(entry.line !== undefined ? { line: entry.line } : {}),
        })),
      };
  return {
    kind: "unit",
    objectName: payload.objectName,
    ...(payload.objectType ? { objectType: payload.objectType } : {}),
    unit,
    complete: true,
  };
}

function buildTransportHydration(
  effectiveResult: McpAppCallToolResult | undefined,
  trkorr: string,
): SapLinkHydration | undefined {
  const rawRecord = extractToolResultRecord(effectiveResult);
  if (!rawRecord) return undefined;
  const normalizedTarget = trkorr.trim().toUpperCase();
  const candidates: Array<Record<string, unknown>> = [rawRecord];
  if (Array.isArray(rawRecord.transports)) {
    for (const item of rawRecord.transports) {
      if (isPlainObject(item)) candidates.push(item);
    }
  }
  if (Array.isArray(rawRecord.items)) {
    for (const item of rawRecord.items) {
      if (isPlainObject(item)) candidates.push(item);
    }
  }
  for (const candidate of candidates) {
    const candidateTrkorr = asNonEmptyString(candidate.trkorr)?.toUpperCase();
    if (
      candidateTrkorr === normalizedTarget &&
      (Array.isArray(candidate.objects) || Array.isArray(candidate.tasks))
    ) {
      return {
        kind: "transport",
        trkorr: normalizedTarget,
        initialInspect: candidate as unknown as SapTransportsInspectResult,
      };
    }
  }
  return undefined;
}

function dispatchSapHrefForProps(
  props: SapMcpAppFrameProps,
  resolveHydration?: ((parsed: SapParsedLink) => SapLinkHydration | undefined) | undefined,
) {
  return (href: string) => {
    const parsed = parseSapUri(href);
    if (!parsed) return;
    const targetThreadRef =
      props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId);
    const context = createSapLinkDispatchContext({
      environmentId: props.environmentId,
      threadRef: targetThreadRef,
      cwd: props.cwd,
    });
    const hydration = resolveHydration?.(parsed);
    if (hydration) {
      void dispatchSapLink(parsed, context, { hydration });
    } else {
      void dispatchSapLink(parsed, context);
    }
  };
}

function useFallbackSapMcpEnv() {
  return useSapStore((state) => {
    const wsId = state.activeWorkspaceId;
    if (!wsId) return undefined;
    const profile = state.byWorkspaceId[wsId]?.workspace?.profile;
    if (!profile) return undefined;
    return normalizeSapMcpAppEnv(`${profile.system} ${profile.label ?? ""}`);
  });
}

function extractToolErrorMessage(result: unknown): string | undefined {
  if (!isPlainObject(result)) return undefined;
  const content = result.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        const trimmed = block.text.trim();
        if (trimmed.length > 0) return trimmed;
      }
    }
  }
  const structured = result.structuredContent;
  if (isPlainObject(structured) && typeof structured.error === "string") {
    const trimmed = structured.error.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

function SapSpilloverUnavailableNotice({
  notice,
  hydrationState,
  onRetry,
}: {
  readonly notice: string | undefined;
  readonly hydrationState: SapHydrationState;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <div
      className="flex min-w-0 items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
      data-slot="sap-mcp-app-spillover-notice"
      data-spillover-state={hydrationState}
      role="status"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{notice ?? SAP_SPILLOVER_EXPIRED_NOTICE}</span>
      </span>
      {hydrationState === "error" && onRetry ? (
        <Button
          className="shrink-0"
          data-slot="sap-mcp-app-spillover-retry"
          onClick={onRetry}
          size="xs"
          type="button"
          variant="outline"
        >
          <RefreshCw aria-hidden className="size-3 shrink-0" />
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Russian SAP ADE MCP App label */}
          <span>Повторить</span>
        </Button>
      ) : null}
    </div>
  );
}

function SapAbapUnitNativeFrame(props: SapMcpAppFrameProps) {
  const fallbackEnv = useFallbackSapMcpEnv();
  const detail = useTurnItemDetail({
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    revision: props.revision,
  });
  const storedItem = detail.data?.item;
  const toolCall =
    storedItem?.type === "dynamic_tool"
      ? {
          arguments: storedItem.input,
          result: (storedItem.output as { readonly result?: unknown } | undefined)?.result as
            | McpAppCallToolResult
            | undefined,
        }
      : undefined;
  const hydration = useHydratedSapToolResult(toolCall?.result, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    cwd: props.cwd,
    enabled: !detail.isPending && toolCall?.result?.isError !== true,
  });
  if (detail.isPending || hydration.isHydrating) {
    return (
      <McpAppFrameMinimal
        env={fallbackEnv}
        kind="abap-unit"
        state="loading"
        title={SAP_ABAP_UNIT_TITLE}
      />
    );
  }
  const effectiveResult = hydration.result;
  if (effectiveResult?.isError === true) {
    return (
      <McpAppFrameMinimal
        env={fallbackEnv}
        errorMessage={extractToolErrorMessage(effectiveResult)}
        kind="abap-unit"
        onRetry={() => detail.refresh()}
        state="error"
        title={SAP_ABAP_UNIT_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <McpAppFrameMinimal env={fallbackEnv} kind="abap-unit" title={SAP_ABAP_UNIT_TITLE}>
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </McpAppFrameMinimal>
    );
  }
  const payload = parseSapAbapUnitPayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <McpAppFrameMinimal env={fallbackEnv} kind="abap-unit" title={SAP_ABAP_UNIT_TITLE}>
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </McpAppFrameMinimal>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  const dispatchHref = dispatchSapHrefForProps(props, (parsed) =>
    parsed.kind === "unit" ? buildAbapUnitHydration(effectiveResult, payload) : undefined,
  );
  return (
    <SapAbapUnitCard
      onOpenLink={dispatchHref}
      payload={{ ...payload, env: payload.env ?? fallbackEnv }}
    />
  );
}

function SapSt22DumpNativeFrame(props: SapMcpAppFrameProps) {
  const fallbackEnv = useFallbackSapMcpEnv();
  const detail = useTurnItemDetail({
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    revision: props.revision,
  });
  const storedItem = detail.data?.item;
  const toolCall =
    storedItem?.type === "dynamic_tool"
      ? {
          arguments: storedItem.input,
          result: (storedItem.output as { readonly result?: unknown } | undefined)?.result as
            | McpAppCallToolResult
            | undefined,
        }
      : undefined;
  const hydration = useHydratedSapToolResult(toolCall?.result, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    cwd: props.cwd,
    enabled: !detail.isPending && toolCall?.result?.isError !== true,
  });
  if (detail.isPending || hydration.isHydrating) {
    return (
      <McpAppFrameMinimal
        env={fallbackEnv}
        kind="st22-dump"
        state="loading"
        title={SAP_ST22_DUMP_TITLE}
      />
    );
  }
  const effectiveResult = hydration.result;
  if (effectiveResult?.isError === true) {
    return (
      <McpAppFrameMinimal
        env={fallbackEnv}
        errorMessage={extractToolErrorMessage(effectiveResult)}
        kind="st22-dump"
        onRetry={() => detail.refresh()}
        state="error"
        title={SAP_ST22_DUMP_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <McpAppFrameMinimal env={fallbackEnv} kind="st22-dump" title={SAP_ST22_DUMP_TITLE}>
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </McpAppFrameMinimal>
    );
  }
  const dispatchHref = dispatchSapHrefForProps(props);
  const payload = parseSapSt22DumpPayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <McpAppFrameMinimal env={fallbackEnv} kind="st22-dump" title={SAP_ST22_DUMP_TITLE}>
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </McpAppFrameMinimal>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  return (
    <SapSt22DumpCard
      onOpenLink={dispatchHref}
      payload={{ ...payload, env: payload.env ?? fallbackEnv }}
    />
  );
}

const SAP_DATA_EXPLORER_TITLE = "Обозреватель данных";

function useNativeFrameState(props: SapMcpAppFrameProps) {
  const fallbackEnv = useFallbackSapMcpEnv();
  const host = useSapHost();
  const detail = useTurnItemDetail({
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    revision: props.revision,
  });
  const storedItem = detail.data?.item;
  const isItemInProgress =
    storedItem?.status === "pending" ||
    storedItem?.status === "running" ||
    storedItem?.status === "waiting";
  const toolCall =
    storedItem?.type === "dynamic_tool"
      ? {
          arguments: storedItem.input,
          result: (storedItem.output as { readonly result?: unknown } | undefined)?.result as
            | McpAppCallToolResult
            | undefined,
        }
      : undefined;
  const hydration = useHydratedSapToolResult(toolCall?.result, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    cwd: props.cwd,
    enabled: !detail.isPending && !isItemInProgress && toolCall?.result?.isError !== true,
  });
  const effectiveResult = hydration.result;
  const resolvedThreadRef =
    props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId);
  const visibleTurnItems = useTimelineVisibleTurnItems(resolvedThreadRef);
  const isLatest = isLatestCollapsibleSapMcpApp(visibleTurnItems, {
    itemId: props.itemId,
    attachmentId: props.app.attachmentId,
  });
  const collapseKey = makeSapMcpAppCollapseKey({
    environmentId: props.environmentId,
    conversationThreadId: props.conversationThreadId,
    itemId: props.itemId,
    attachmentId: props.app.attachmentId,
  });
  const manualOverride = useSapMcpAppCollapseOverride(collapseKey);
  const expanded = manualOverride !== undefined ? manualOverride : isLatest;
  const onToggle = () => {
    sapMcpAppCollapseStore.set(collapseKey, !expanded);
  };
  const args = unwrapToolArgs(toolCall?.arguments);
  const metaEnv = normalizeSapMcpAppEnv(extractSapToolResultMetaEnv(effectiveResult));
  const argEnv = normalizeSapMcpAppEnv(
    args?.targetEnv ?? args?.env ?? args?.environment ?? args?.profileId ?? args?.profile,
  );
  const resultEnv = (() => {
    const res = effectiveResult;
    if (!isPlainObject(res)) return undefined;
    const structured = isPlainObject(res.structuredContent) ? res.structuredContent : undefined;
    return normalizeSapMcpAppEnv(
      structured?.env ?? structured?.targetEnv ?? structured?.environment,
    );
  })();
  const resolvedEnv = metaEnv ?? resultEnv ?? argEnv ?? fallbackEnv;
  const onOpenSettings = host.navigation.openSettings
    ? () =>
        host.navigation.openSettings?.({ section: "landscape", environmentId: props.environmentId })
    : undefined;
  return {
    fallbackEnv,
    resolvedEnv,
    detail,
    isLoading: detail.isPending || isItemInProgress || hydration.isHydrating,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
    onOpenSettings,
  };
}

function SapWhereUsedNativeFrame(props: SapMcpAppFrameProps) {
  const {
    resolvedEnv,
    detail,
    isLoading,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
    onOpenSettings,
  } = useNativeFrameState(props);
  const inputObjectName = (() => {
    const args = unwrapToolArgs(toolCall?.arguments);
    return (asNonEmptyString(args?.objectName) ?? asNonEmptyString(args?.name))?.toUpperCase();
  })();
  if (isLoading) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<GitFork aria-hidden className="size-3.5 shrink-0" />}
        kind="where-used"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="loading"
        title={SAP_WHERE_USED_TITLE}
      />
    );
  }
  if (effectiveResult?.isError === true) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        errorMessage={extractToolErrorMessage(effectiveResult) ?? SAP_WHERE_USED_ERROR_FALLBACK}
        expanded={expanded}
        icon={<GitFork aria-hidden className="size-3.5 shrink-0" />}
        kind="where-used"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onOpenSettings={onOpenSettings}
        onRetry={() => detail.refresh()}
        onToggle={onToggle}
        state="error"
        title={SAP_WHERE_USED_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<GitFork aria-hidden className="size-3.5 shrink-0" />}
        kind="where-used"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="ready"
        title={SAP_WHERE_USED_TITLE}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </SapMcpAppV150Shell>
    );
  }
  const payload = parseSapWhereUsedPayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <SapMcpAppV150Shell
          awaitingUser={props.awaitingUser}
          env={resolvedEnv}
          expanded={expanded}
          icon={<GitFork aria-hidden className="size-3.5 shrink-0" />}
          kind="where-used"
          objectName={inputObjectName}
          onFullscreenChange={props.onFullscreenChange}
          onToggle={onToggle}
          state="ready"
          title={SAP_WHERE_USED_TITLE}
        >
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </SapMcpAppV150Shell>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  return (
    <SapMcpAppWhereUsedCard
      awaitingUser={props.awaitingUser}
      expanded={expanded}
      onFullscreenChange={props.onFullscreenChange}
      onOpenLink={dispatchSapHrefForProps(props, (parsed) =>
        parsed.kind === "where-used"
          ? buildWhereUsedHydration(effectiveResult, payload)
          : undefined,
      )}
      onOpenSettings={onOpenSettings}
      onRetry={() => detail.refresh()}
      onSendMessage={props.onSendMessage}
      onToggle={onToggle}
      payload={{ ...payload, env: payload.env ?? resolvedEnv }}
    />
  );
}

function SapEnhancementsNativeFrame(props: SapMcpAppFrameProps) {
  const {
    resolvedEnv,
    detail,
    isLoading,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
    onOpenSettings,
  } = useNativeFrameState(props);
  const inputSpotName = (() => {
    const args = unwrapToolArgs(toolCall?.arguments);
    return (
      asNonEmptyString(args?.spot) ??
      asNonEmptyString(args?.spotName) ??
      asNonEmptyString(args?.enhancementName) ??
      asNonEmptyString(args?.objectName) ??
      asNonEmptyString(args?.name)
    )?.toUpperCase();
  })();
  if (isLoading) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        compactTitle={SAP_ENHANCEMENTS_COMPACT_TITLE}
        env={resolvedEnv}
        expanded={expanded}
        icon={<Puzzle aria-hidden className="size-3.5 shrink-0" />}
        kind="enhancements"
        objectName={inputSpotName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="loading"
        title={SAP_ENHANCEMENTS_TITLE}
      />
    );
  }
  if (effectiveResult?.isError === true) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        compactTitle={SAP_ENHANCEMENTS_COMPACT_TITLE}
        env={resolvedEnv}
        errorMessage={extractToolErrorMessage(effectiveResult) ?? SAP_ENHANCEMENTS_ERROR_FALLBACK}
        expanded={expanded}
        icon={<Puzzle aria-hidden className="size-3.5 shrink-0" />}
        kind="enhancements"
        objectName={inputSpotName}
        onFullscreenChange={props.onFullscreenChange}
        onOpenSettings={onOpenSettings}
        onRetry={() => detail.refresh()}
        onToggle={onToggle}
        state="error"
        title={SAP_ENHANCEMENTS_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        compactTitle={SAP_ENHANCEMENTS_COMPACT_TITLE}
        env={resolvedEnv}
        expanded={expanded}
        icon={<Puzzle aria-hidden className="size-3.5 shrink-0" />}
        kind="enhancements"
        objectName={inputSpotName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="ready"
        title={SAP_ENHANCEMENTS_TITLE}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </SapMcpAppV150Shell>
    );
  }
  const payload = parseSapEnhancementsPayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <SapMcpAppV150Shell
          awaitingUser={props.awaitingUser}
          compactTitle={SAP_ENHANCEMENTS_COMPACT_TITLE}
          env={resolvedEnv}
          expanded={expanded}
          icon={<Puzzle aria-hidden className="size-3.5 shrink-0" />}
          kind="enhancements"
          objectName={inputSpotName}
          onFullscreenChange={props.onFullscreenChange}
          onToggle={onToggle}
          state="ready"
          title={SAP_ENHANCEMENTS_TITLE}
        >
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </SapMcpAppV150Shell>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  return (
    <SapMcpAppEnhancementsCard
      awaitingUser={props.awaitingUser}
      expanded={expanded}
      onFullscreenChange={props.onFullscreenChange}
      onOpenLink={dispatchSapHrefForProps(props)}
      onOpenSettings={onOpenSettings}
      onRetry={() => detail.refresh()}
      onSendMessage={props.onSendMessage}
      onToggle={onToggle}
      payload={{ ...payload, env: payload.env ?? resolvedEnv }}
    />
  );
}

function SapVersionTimelineNativeFrame(props: SapMcpAppFrameProps) {
  const {
    resolvedEnv,
    detail,
    isLoading,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
    onOpenSettings,
  } = useNativeFrameState(props);
  const inputObjectName = (() => {
    const args = unwrapToolArgs(toolCall?.arguments);
    return (asNonEmptyString(args?.objectName) ?? asNonEmptyString(args?.name))?.toUpperCase();
  })();
  if (isLoading) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<History aria-hidden className="size-3.5 shrink-0" />}
        kind="version-timeline"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="loading"
        title={SAP_VERSION_TIMELINE_TITLE}
      />
    );
  }
  if (effectiveResult?.isError === true) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        errorMessage={
          extractToolErrorMessage(effectiveResult) ?? SAP_VERSION_TIMELINE_ERROR_FALLBACK
        }
        expanded={expanded}
        icon={<History aria-hidden className="size-3.5 shrink-0" />}
        kind="version-timeline"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onOpenSettings={onOpenSettings}
        onRetry={() => detail.refresh()}
        onToggle={onToggle}
        state="error"
        title={SAP_VERSION_TIMELINE_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<History aria-hidden className="size-3.5 shrink-0" />}
        kind="version-timeline"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="ready"
        title={SAP_VERSION_TIMELINE_TITLE}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </SapMcpAppV150Shell>
    );
  }
  const payload = parseSapVersionTimelinePayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <SapMcpAppV150Shell
          awaitingUser={props.awaitingUser}
          env={resolvedEnv}
          expanded={expanded}
          icon={<History aria-hidden className="size-3.5 shrink-0" />}
          kind="version-timeline"
          objectName={inputObjectName}
          onFullscreenChange={props.onFullscreenChange}
          onToggle={onToggle}
          state="ready"
          title={SAP_VERSION_TIMELINE_TITLE}
        >
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </SapMcpAppV150Shell>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  const dispatchHref = dispatchSapHrefForProps(props);
  const handleOpenDiff = (from: SapObjectVersionItem, to: SapObjectVersionItem) => {
    if (from.canCompare === false || to.canCompare === false) return;
    if (from.partType && to.partType && from.partType !== to.partType) return;
    const directHref = to.diffHref ?? from.diffHref;
    if (directHref && /^sap:\/\//i.test(directHref)) {
      dispatchHref(directHref);
      return;
    }
    if (props.onSendMessage) {
      const effectiveEnv = payload.env ?? resolvedEnv;
      const envPrefix = effectiveEnv ? `[${effectiveEnv}] ` : "";
      const partPart = from.partType && from.partType === to.partType ? ` (${from.partType})` : "";
      const trPart =
        from.trkorr || to.trkorr
          ? ` (${[from.trkorr, to.trkorr].filter(Boolean).join(" → ")})`
          : "";
      void props.onSendMessage(
        `${envPrefix}Открой diff ${payload.objectName}${partPart} между версиями ${from.label} и ${to.label}${trPart}.`,
      );
      return;
    }
    const objType = payload.objectType ?? "CLAS";
    dispatchHref(
      `sap://object/${encodeURIComponent(objType)}/${encodeURIComponent(payload.objectName)}?view=history`,
    );
  };
  return (
    <SapMcpAppVersionTimelineCard
      awaitingUser={props.awaitingUser}
      expanded={expanded}
      onFullscreenChange={props.onFullscreenChange}
      onOpenDiff={handleOpenDiff}
      onOpenSettings={onOpenSettings}
      onRetry={() => detail.refresh()}
      onToggle={onToggle}
      payload={{ ...payload, env: payload.env ?? resolvedEnv }}
    />
  );
}

function SapLocksQueueNativeFrame(props: SapMcpAppFrameProps) {
  const {
    resolvedEnv,
    detail,
    isLoading,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
    onOpenSettings,
  } = useNativeFrameState(props);
  const inputObjectName = (() => {
    const args = unwrapToolArgs(toolCall?.arguments);
    return (
      asNonEmptyString(args?.objectName) ??
      asNonEmptyString(args?.name) ??
      asNonEmptyString(args?.trkorr)
    )?.toUpperCase();
  })();
  if (isLoading) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<Lock aria-hidden className="size-3.5 shrink-0" />}
        kind="locks-queue"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="loading"
        title={SAP_LOCKS_QUEUE_TITLE}
      />
    );
  }
  if (effectiveResult?.isError === true) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        errorMessage={extractToolErrorMessage(effectiveResult) ?? SAP_LOCKS_QUEUE_ERROR_FALLBACK}
        expanded={expanded}
        icon={<Lock aria-hidden className="size-3.5 shrink-0" />}
        kind="locks-queue"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onOpenSettings={onOpenSettings}
        onRetry={() => detail.refresh()}
        onToggle={onToggle}
        state="error"
        title={SAP_LOCKS_QUEUE_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <SapMcpAppV150Shell
        awaitingUser={props.awaitingUser}
        env={resolvedEnv}
        expanded={expanded}
        icon={<Lock aria-hidden className="size-3.5 shrink-0" />}
        kind="locks-queue"
        objectName={inputObjectName}
        onFullscreenChange={props.onFullscreenChange}
        onToggle={onToggle}
        state="ready"
        title={SAP_LOCKS_QUEUE_TITLE}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </SapMcpAppV150Shell>
    );
  }
  const payload = parseSapLocksQueuePayload(effectiveResult, toolCall?.arguments);
  if (!payload) {
    if (hydration.isSpilled) {
      return (
        <SapMcpAppV150Shell
          awaitingUser={props.awaitingUser}
          env={resolvedEnv}
          expanded={expanded}
          icon={<Lock aria-hidden className="size-3.5 shrink-0" />}
          kind="locks-queue"
          objectName={inputObjectName}
          onFullscreenChange={props.onFullscreenChange}
          onToggle={onToggle}
          state="ready"
          title={SAP_LOCKS_QUEUE_TITLE}
        >
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </SapMcpAppV150Shell>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }
  return (
    <SapMcpAppLocksQueueCard
      awaitingUser={props.awaitingUser}
      expanded={expanded}
      onFullscreenChange={props.onFullscreenChange}
      onOpenLink={dispatchSapHrefForProps(props, (parsed) =>
        parsed.kind === "transport"
          ? buildTransportHydration(effectiveResult, parsed.trkorr)
          : undefined,
      )}
      onOpenSettings={onOpenSettings}
      onRefresh={() => detail.refresh()}
      onRetry={() => detail.refresh()}
      onSendMessage={props.onSendMessage}
      onToggle={onToggle}
      payload={{ ...payload, env: payload.env ?? resolvedEnv }}
    />
  );
}

function createUnavailableDatasetClient(environmentId: EnvironmentId): SapApiClient {
  return {
    environmentId,
    getHealth: () => Promise.reject(new Error("Подключение к SAP ADE недоступно.")),
    request: (() =>
      Promise.reject(new Error("Подключение к SAP ADE недоступно."))) as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

function SapDataExplorerNativeFrame(props: SapMcpAppFrameProps) {
  const {
    resolvedEnv,
    detail,
    isLoading,
    toolCall,
    effectiveResult,
    hydration,
    expanded,
    onToggle,
  } = useNativeFrameState(props);
  const [fullscreen, setFullscreen] = useState(false);
  const connection = readSapAdeConnection(props.environmentId);
  const workspaceId = readSapActiveWorkspaceId(props.environmentId);
  const client = connection
    ? createSapApiClient(connection)
    : createUnavailableDatasetClient(props.environmentId);
  const dispatchHref = dispatchSapHrefForProps(props);

  if (!expanded) {
    return <SapMcpAppIframeFrame {...props} />;
  }
  if (isLoading) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={resolvedEnv}
        expanded={expanded}
        kind="data-explorer"
        onToggle={onToggle}
        state="loading"
        title={SAP_DATA_EXPLORER_TITLE}
      />
    );
  }
  if (effectiveResult?.isError === true) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={resolvedEnv}
        errorMessage={extractToolErrorMessage(effectiveResult)}
        expanded={expanded}
        kind="data-explorer"
        onRetry={() => detail.refresh()}
        onToggle={onToggle}
        state="error"
        title={SAP_DATA_EXPLORER_TITLE}
      />
    );
  }
  if (
    hydration.isSpilled &&
    (hydration.hydrationState === "expired" || hydration.hydrationState === "error")
  ) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={resolvedEnv}
        expanded={expanded}
        kind="data-explorer"
        onToggle={onToggle}
        title={SAP_DATA_EXPLORER_TITLE}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </McpAppFrameMinimal>
    );
  }

  const payload = parseSapDataExplorerPayload(effectiveResult, toolCall?.arguments);
  const canRenderNativeExplorer =
    payload !== null &&
    (payload.initialMeta !== null || payload.initialPage !== null || connection !== null);
  if (!canRenderNativeExplorer) {
    if (hydration.isSpilled) {
      return (
        <McpAppFrameMinimal
          collapsible
          env={resolvedEnv}
          expanded={expanded}
          kind="data-explorer"
          onToggle={onToggle}
          title={SAP_DATA_EXPLORER_TITLE}
        >
          <SapSpilloverUnavailableNotice
            hydrationState={hydration.hydrationState}
            notice={hydration.notice}
            onRetry={hydration.retry}
          />
        </McpAppFrameMinimal>
      );
    }
    return <SapMcpAppIframeFrame {...props} />;
  }

  const handleOpenInPanel = (datasetId: string, title?: string) => {
    const params = new URLSearchParams();
    if (title && title.trim() !== "") params.set("title", title.trim());
    const envParam = payload.env ?? resolvedEnv;
    if (envParam) params.set("env", envParam);
    const query = params.toString();
    dispatchHref(`sap://dataset/${encodeURIComponent(datasetId)}${query ? `?${query}` : ""}`);
  };

  const handleSetFullscreen = (next: boolean) => {
    setFullscreen(next);
    props.onFullscreenChange?.(next);
  };

  return (
    <div
      className={fullscreen ? "fixed inset-0 z-50 bg-background p-3" : undefined}
      data-sap-mcp-app-kind="data-explorer"
    >
      <SapDataExplorer
        client={client}
        datasetId={payload.datasetId}
        initialMeta={payload.initialMeta}
        initialPage={payload.initialPage}
        onClose={fullscreen ? () => handleSetFullscreen(false) : undefined}
        onOpenFullscreen={
          !fullscreen && props.awaitingUser !== true ? () => handleSetFullscreen(true) : undefined
        }
        onOpenInPanel={handleOpenInPanel}
        surface={fullscreen ? "fullscreen" : "card"}
        workspaceId={workspaceId}
        workspaceRoot={props.cwd}
      />
    </div>
  );
}

export function SapMcpAppFrame(props: SapMcpAppFrameProps) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speculatively preloads the lazy SAP panels chunk when an MCP App card mounts so opening the side panel has zero chunk-fetch latency
  useEffect(() => {
    preloadSapPanelsChunk();
  }, []);

  const threadRef =
    props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId);
  const openLink = dispatchSapHrefForProps(props);
  const sendChatMessage = props.onSendMessage
    ? async (text: string) => {
        await props.onSendMessage?.(text);
        return true;
      }
    : undefined;

  return (
    <T3SapHostProvider
      agent={sendChatMessage ? { sendChatMessage } : undefined}
      environmentId={props.environmentId}
      navigation={{ openLink }}
      threadRef={threadRef}
    >
      {isSapPrCardMcpApp(props.app) ? (
        <SapPrCardNativeFrame {...props} />
      ) : isSapDataExplorerMcpApp(props.app) ? (
        <SapDataExplorerNativeFrame {...props} />
      ) : isSapAbapUnitMcpApp(props.app) ? (
        <SapAbapUnitNativeFrame {...props} />
      ) : isSapSt22DumpMcpApp(props.app) ? (
        <SapSt22DumpNativeFrame {...props} />
      ) : isSapWhereUsedMcpApp(props.app) ? (
        <SapWhereUsedNativeFrame {...props} />
      ) : isSapEnhancementsMcpApp(props.app) ? (
        <SapEnhancementsNativeFrame {...props} />
      ) : isSapVersionTimelineMcpApp(props.app) ? (
        <SapVersionTimelineNativeFrame {...props} />
      ) : isSapLocksQueueMcpApp(props.app) ? (
        <SapLocksQueueNativeFrame {...props} />
      ) : (
        <SapMcpAppIframeFrame {...props} />
      )}
    </T3SapHostProvider>
  );
}

function SapMcpAppIframeFrame(props: SapMcpAppFrameProps) {
  const m = useMessages();
  const { app } = props;
  const meta = getSapMcpAppMetadata(app);
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const lastExportAtRef = useRef<number>(Number.NEGATIVE_INFINITY);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(MCP_APP_DEFAULT_HEIGHT);
  const [navigatedAway, setNavigatedAway] = useState(false);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [displayMode, setDisplayMode] = useState<McpAppDisplayMode>("inline");
  const [closed, setClosed] = useState(false);
  const [documentId, setDocumentId] = useState(randomUUID);

  const resolvedThreadRef =
    props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId);
  const visibleTurnItems = useTimelineVisibleTurnItems(resolvedThreadRef);
  const isLatest = isLatestCollapsibleSapMcpApp(visibleTurnItems, {
    itemId: props.itemId,
    attachmentId: app.attachmentId,
  });
  const collapseKey = makeSapMcpAppCollapseKey({
    environmentId: props.environmentId,
    conversationThreadId: props.conversationThreadId,
    itemId: props.itemId,
    attachmentId: app.attachmentId,
  });
  const manualOverride = useSapMcpAppCollapseOverride(collapseKey);
  const expanded = manualOverride !== undefined ? manualOverride : isLatest;
  const [hasBeenExpanded, setHasBeenExpanded] = useState(() => expanded);
  if ((expanded || displayMode === "fullscreen") && !hasBeenExpanded) {
    setHasBeenExpanded(true);
  }

  const fallbackEnv = useFallbackSapMcpEnv();

  const detail = useTurnItemDetail({
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    revision: props.revision,
  });
  const storedItem = detail.data?.item;
  const toolCall =
    storedItem?.type === "dynamic_tool"
      ? {
          arguments: storedItem.input,
          result: (storedItem.output as { readonly result?: unknown } | undefined)?.result as
            | McpAppCallToolResult
            | undefined,
        }
      : undefined;

  const isItemInProgress =
    storedItem?.status === "pending" ||
    storedItem?.status === "running" ||
    storedItem?.status === "waiting";
  const isTableApp = meta.kind === "table-preview" || meta.kind === "data-explorer";
  const isInlineNativeIframeKind = isTableApp || meta.kind === "transport-status";
  const hydration = useHydratedSapToolResult(toolCall?.result, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    cwd: props.cwd,
    enabled:
      displayMode !== "fullscreen" &&
      !detail.isPending &&
      !isItemInProgress &&
      toolCall?.result?.isError !== true &&
      isInlineNativeIframeKind,
  });
  const effectiveToolResult = isInlineNativeIframeKind ? hydration.result : toolCall?.result;
  const inlineTransportBatchPayload =
    displayMode !== "fullscreen" &&
    !detail.isPending &&
    !isItemInProgress &&
    !hydration.isHydrating &&
    effectiveToolResult?.isError !== true &&
    meta.kind === "transport-status"
      ? parseSapTransportStatusBatchPayload(effectiveToolResult, toolCall?.arguments)
      : null;
  const inlineTablePayload =
    displayMode !== "fullscreen" &&
    !detail.isPending &&
    !isItemInProgress &&
    !hydration.isHydrating &&
    effectiveToolResult?.isError !== true &&
    isTableApp
      ? parseSapTablePayload(effectiveToolResult, toolCall?.arguments)
      : null;
  const inlineTableError =
    displayMode !== "fullscreen" &&
    !detail.isPending &&
    !isItemInProgress &&
    effectiveToolResult?.isError === true &&
    isTableApp;
  const inlineTableSpilloverUnavailable =
    displayMode !== "fullscreen" &&
    isTableApp &&
    hydration.isSpilled &&
    !hydration.isHydrating &&
    inlineTablePayload === null &&
    (hydration.hydrationState === "expired" ||
      hydration.hydrationState === "error" ||
      hydration.hydrationState === "hydrated");

  const attachBox = (box: HTMLDivElement) => {
    boxRef.current = box;
    if (box.clientWidth > 0) setWidth(box.clientWidth);
    const stopResize = observeResize(box, ([entry]) => {
      if (entry) {
        const nextWidth = Math.round(entry.contentRect.width);
        if (nextWidth > 0) setWidth(nextWidth);
      }
      if (fullscreenSupported && box.matches(":popover-open")) {
        hostRef.current?.updateHostContext();
      }
    });
    return () => {
      stopResize();
      boxRef.current = null;
    };
  };

  const resource = {
    _tag: "attachment" as const,
    attachmentId: app.attachmentId,
    fileName: mcpAppFileName(app),
    mimeType: "text/html",
    disposition: "inline" as const,
    renderIntent: "mcp-app" as const,
    mcpAppDocumentId: documentId,
  };
  const isInlineTablePending =
    displayMode !== "fullscreen" &&
    isTableApp &&
    (detail.isPending || isItemInProgress || hydration.isHydrating);
  const isInlineTransportPending =
    displayMode !== "fullscreen" && meta.kind === "transport-status" && hydration.isHydrating;
  const [appDocument, setAppDocument] = useState<{ src: string; proof: string } | null>(null);
  const shouldFetchIframeAsset =
    hasBeenExpanded &&
    appDocument === null &&
    inlineTablePayload === null &&
    inlineTransportBatchPayload === null &&
    !inlineTableError &&
    !isInlineTablePending &&
    !isInlineTransportPending &&
    !inlineTableSpilloverUnavailable;
  const asset = useLongLivedAssetUrl(shouldFetchIframeAsset ? props.environmentId : null, resource);
  if (appDocument === null && asset._tag === "Success" && asset.mcpAppDocumentProof !== undefined) {
    const url = new URL(asset.url);
    url.searchParams.set(MCP_APP_COLOR_SCHEME_PARAM, theme.appearance);
    setAppDocument({ src: url.toString(), proof: asset.mcpAppDocumentProof });
  }

  const callTool = useAtomCommand(mcpAppEnvironment.callTool, { reportFailure: false });
  const toolInfo = useAtomCommand(mcpAppEnvironment.toolInfo, { reportFailure: false });
  const toolDefinition = useEnvironmentQuery(
    mcpAppEnvironment.toolInfoQuery({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId, name: app.tool },
    }),
  ).data?.tool;
  const readResource = useAtomCommand(mcpAppEnvironment.readResource, { reportFailure: false });
  const updateModelContext = useAtomCommand(mcpAppEnvironment.updateModelContext, {
    reportFailure: false,
  });

  const navigate = useNavigate();
  const view = useOwnerWindow();
  const readLive = useStableCallback(() => ({
    navigate,
    fromPopout: view !== window,
    theme,
    width,
    props,
    callTool,
    toolInfo,
    readResource,
    updateModelContext,
    displayMode,
    expanded,
    toolDefinition,
  }));
  const hostRef = useRef<McpAppHost | null>(null);

  const [stepAsideFor, setStepAsideFor] = useState(props.awaitingUser);
  if (stepAsideFor !== props.awaitingUser) {
    setStepAsideFor(props.awaitingUser);
    if (props.awaitingUser === true) setDisplayMode("inline");
  }

  const attachFullscreenChrome = (chrome: HTMLDivElement) => {
    const box = chrome.parentElement;
    if (box === null) return;
    if (!box.matches(":popover-open")) box.showPopover();
    readLive().props.onFullscreenChange?.(true);
    return () => {
      if (box.matches(":popover-open")) box.hidePopover();
      readLive().props.onFullscreenChange?.(false);
    };
  };

  const onBoxToggle = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.newState === "closed") setDisplayMode("inline");
  };

  const onBoxBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (
      displayMode === "fullscreen" &&
      next instanceof Node &&
      !event.currentTarget.contains(next)
    ) {
      setDisplayMode("inline");
    }
  };

  const setInlineSync = () => {
    flushSync(() => setDisplayMode("inline"));
  };

  const attachFrame = useStableCallback((frame: HTMLIFrameElement) => {
    if (appDocument === null) return;
    frameRef.current = frame;

    const hostContext = (): McpAppHostContext => {
      const current = readLive();
      return {
        theme: current.theme.appearance,
        styles: { variables: buildSapMcpAppStyleVariables(current.theme) },
        displayMode: current.displayMode,
        availableDisplayModes: fullscreenSupported ? ["inline", "fullscreen"] : ["inline"],
        containerDimensions:
          current.displayMode === "fullscreen"
            ? {
                width: frameRef.current?.clientWidth || window.innerWidth,
                height: frameRef.current?.clientHeight || window.innerHeight,
              }
            : { width: current.width, maxHeight: MCP_APP_MAX_HEIGHT },
        platform: isElectron ? "desktop" : "web",
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: `t3-code/${APP_VERSION}`,
        deviceCapabilities: {
          touch: window.matchMedia("(pointer: coarse)").matches,
          hover: window.matchMedia("(hover: hover)").matches,
        },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        ...(current.toolDefinition === undefined
          ? {}
          : { toolInfo: { tool: current.toolDefinition } }),
      };
    };

    const isFrameUserActivated = () =>
      document.activeElement === frameRef.current && navigator.userActivation?.isActive === true;

    const ask = async (message: string) => {
      setInlineSync();
      const approved = await requestConfirmDialog(message);
      if (approved === undefined) {
        throw new McpAppHostRefusal({ message: "T3 could not ask for approval here." });
      }
      return approved;
    };

    const scope = () => {
      const { environmentId, threadId, itemId } = readLive().props;
      return { environmentId, input: { threadId, itemId } };
    };

    const requireCurrentDocument = () => {
      if (hostRef.current !== host) {
        throw new McpAppHostRefusal({ message: "The app document was closed." });
      }
    };

    const performDownloadFiles = async (files: ReadonlyArray<McpAppDownload>): Promise<void> => {
      const autoSave = canAutoSaveSapDownload(files, {
        hasUserActivation: isFrameUserActivated(),
        lastExportAtMs: lastExportAtRef.current,
        nowMs: Date.now(),
      });
      if (!autoSave) {
        const names = files.map((file) => file.name).join(", ");
        const approved = await ask(m(msg`Save ${{ names }} from ${{ server: meta.title }}?`));
        if (approved !== true) {
          throw new McpAppHostRefusal({ message: "Declined by the user." });
        }
      }
      for (const file of files) {
        requireCurrentDocument();
        let bytes: Uint8Array | undefined;
        let mimeType = file.mimeType ?? "application/octet-stream";
        if (file._tag === "embedded") {
          bytes = file.bytes;
        } else {
          const { environmentId, input } = scope();
          const read = await readLive().readResource({
            environmentId,
            input: { ...input, uri: file.uri },
          });
          if (read._tag !== "Success") throw commandFailure(read);
          const content = read.value.contents[0];
          const decoded = decodeSapDownloadResource(content);
          if (!decoded.ok) {
            throw new McpAppHostRefusal({
              message:
                decoded.reason === "too-large"
                  ? `${file.name} is too large to save.`
                  : `${file.name} has no contents.`,
            });
          }
          bytes = decoded.bytes;
          if (decoded.mimeType !== undefined) mimeType = decoded.mimeType;
        }
        if (bytes === undefined) {
          throw new McpAppHostRefusal({ message: `${file.name} has no contents.` });
        }
        if (bytes.byteLength > SAP_MCP_APP_MAX_DOWNLOAD_BYTES) {
          throw new McpAppHostRefusal({ message: `${file.name} is too large to save.` });
        }
        requireCurrentDocument();
        saveBlob(new Blob([bytes.slice()], { type: mimeType }), file.name);
      }
    };

    const documentLink = attachMcpAppDocumentLink(
      frame,
      appDocument.proof,
      (data) => {
        // Intercept ui/download-file before host.receive(data) to bypass upstream's 256 KiB cap.
        const downloadReq = parseSapDownloadFileRequest(data);
        if (downloadReq !== null) {
          if (!downloadReq.ok) {
            documentLink.post({
              jsonrpc: "2.0",
              id: downloadReq.id,
              error: { code: downloadReq.code, message: downloadReq.message },
            });
            return;
          }
          void performDownloadFiles(downloadReq.files).then(
            () => {
              if (hostRef.current === host) {
                documentLink.post({ jsonrpc: "2.0", id: downloadReq.id, result: {} });
              }
            },
            (error: unknown) => {
              if (hostRef.current !== host) return;
              if (isMcpAppHostRefusal(error)) {
                documentLink.post({
                  jsonrpc: "2.0",
                  id: downloadReq.id,
                  result: { isError: true },
                });
                return;
              }
              documentLink.post({
                jsonrpc: "2.0",
                id: downloadReq.id,
                error: {
                  code: -32000,
                  message:
                    error instanceof Error && error.message.trim() !== ""
                      ? error.message
                      : // oxlint-disable-next-line t3code/no-untranslated-copy -- JSON-RPC protocol error message
                        "Download failed.",
                },
              });
            },
          );
          return;
        }

        // Intercept sap:// links before host.receive(data) because upstream only allows http(s).
        const sapLinkReq = parseSapOpenLinkRequest(data);
        if (sapLinkReq !== null) {
          if (!isFrameUserActivated()) {
            documentLink.post({
              jsonrpc: "2.0",
              id: sapLinkReq.id,
              error: {
                code: -32000,
                // oxlint-disable-next-line t3code/no-untranslated-copy -- JSON-RPC protocol error message
                message: "Links open only from a click in the app.",
              },
            });
            return;
          }
          const parsed = isSapMarkdownHref(sapLinkReq.url) ? parseSapUri(sapLinkReq.url) : null;
          if (parsed === null) {
            documentLink.post({
              jsonrpc: "2.0",
              id: sapLinkReq.id,
              error: {
                code: -32602,
                // oxlint-disable-next-line t3code/no-untranslated-copy -- JSON-RPC protocol error message
                message: "Invalid sap:// URI.",
              },
            });
            return;
          }
          if (readLive().displayMode === "fullscreen") {
            setInlineSync();
          }
          const currentProps = readLive().props;
          const resolvedThreadRef =
            currentProps.threadRef ??
            scopeThreadRef(currentProps.environmentId, currentProps.conversationThreadId);
          void dispatchSapLink(
            parsed,
            createSapLinkDispatchContext({
              environmentId: currentProps.environmentId,
              threadRef: resolvedThreadRef,
              cwd: currentProps.cwd,
            }),
          ).then(
            () => {
              if (hostRef.current === host) {
                documentLink.post({ jsonrpc: "2.0", id: sapLinkReq.id, result: {} });
              }
            },
            (error: unknown) => {
              if (hostRef.current !== host) return;
              documentLink.post({
                jsonrpc: "2.0",
                id: sapLinkReq.id,
                error: {
                  code: -32000,
                  message:
                    error instanceof Error && error.message.trim() !== ""
                      ? error.message
                      : // oxlint-disable-next-line t3code/no-untranslated-copy -- JSON-RPC protocol error message
                        "Failed to open SAP link.",
                },
              });
            },
          );
          return;
        }

        host.receive(data);
      },
      (reason) => {
        hostRef.current = null;
        host.dispose();
        if (reason === "missing") setBridgeMissing(true);
        else setNavigatedAway(true);
        setDisplayMode("inline");
      },
    );

    const host = makeMcpAppHost({
      app,
      hostVersion: APP_VERSION,
      post: documentLink.post,
      hostContext,
      callTool: async ({ name, arguments: args }) => {
        const { environmentId, input } = scope();
        const info = await readLive().toolInfo({ environmentId, input: { ...input, name } });
        requireCurrentDocument();
        if (info._tag !== "Success") throw commandFailure(info);
        if (!info.value.callable) {
          throw new McpAppHostRefusal({ message: "This app cannot call that tool." });
        }
        if (info.value.readOnly !== true) {
          const approved = await ask(
            `${m(msg`Allow ${{ server: meta.title }} to run ${{ tool: info.value.title ?? name }}?`)}\n${JSON.stringify(args, null, 2)}`,
          );
          if (approved !== true) {
            throw new McpAppHostRefusal({ message: "Declined by the user." });
          }
        }
        requireCurrentDocument();
        const result = await readLive().callTool({
          environmentId,
          input: { ...input, name, arguments: args },
        });
        if (result._tag !== "Success") throw commandFailure(result);
        if (name === "sap_ui_dataset_export" && result.value.isError !== true) {
          lastExportAtRef.current = Date.now();
        }
        return result.value;
      },
      readResource: async ({ uri }) => {
        const { environmentId, input } = scope();
        const result = await readLive().readResource({
          environmentId,
          input: { ...input, uri },
        });
        if (result._tag !== "Success") throw commandFailure(result);
        return result.value;
      },
      openLink: async (url) => {
        if (!isFrameUserActivated()) {
          throw new McpAppHostRefusal({ message: "Links open only from a click in the app." });
        }
        const { environmentId } = readLive().props;
        const link = parseThreadLinkHref(url);
        if (link !== null && (link.environmentId ?? environmentId) === environmentId) {
          const candidates = threadLinkCandidates(link, environmentId);
          const ref =
            candidates.find((candidate) => readThreadShell(candidate) !== null) ?? candidates[0]!;
          const { navigate, fromPopout } = readLive();
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              resolveThreadOpenRoute(ref, readThreadShell(ref), fromPopout),
            ),
          });
          return;
        }
        window.open(url, "_blank", "noopener,noreferrer");
      },
      sendMessage: async (text) => {
        const send = readLive().props.onSendMessage;
        if (send === undefined) {
          throw new McpAppHostRefusal({ message: "Messages are not available here." });
        }
        // Zero Human Proxying: deliver directly on user click inside the widget, prompt otherwise.
        if (!isFrameUserActivated()) {
          const approved = await ask(
            `${m(msg`Send this message from ${{ server: meta.title }}?`)}\n${text}`,
          );
          if (approved !== true) {
            throw new McpAppHostRefusal({ message: "Declined by the user." });
          }
          requireCurrentDocument();
        }
        await send(text);
      },
      updateModelContext: async (context) => {
        const { environmentId, input } = scope();
        const result = await readLive().updateModelContext({
          environmentId,
          input: {
            ...input,
            ...context,
            conversationThreadId: readLive().props.conversationThreadId,
          },
        });
        if (result._tag !== "Success") throw commandFailure(result);
      },
      requestDisplayMode: async (mode) => {
        const current = readLive();
        const doc = boxRef.current?.ownerDocument ?? document;
        if (
          mode === "fullscreen" &&
          (!canEnterFullscreenNow(doc, boxRef.current, current.props.awaitingUser) ||
            !isFrameUserActivated() ||
            performance.now() - lastPageInputAt < PAGE_ACTIVATION_MS)
        ) {
          return current.displayMode;
        }
        if (mode === "inline") {
          setInlineSync();
        } else {
          setDisplayMode(mode);
        }
        return mode;
      },
      downloadFile: performDownloadFiles,
      onRequestTeardown: () => {
        if (readLive().displayMode === "fullscreen") {
          setInlineSync();
          return;
        }
        void host.teardown().then(() => {
          if (hostRef.current === host) setClosed(true);
        });
      },
      onSizeChanged: (size) => {
        const current = readLive();
        if (current.displayMode === "fullscreen") return;
        if (!current.expanded) return;
        if (size.height !== undefined && size.height > 0) {
          setHeight(clampMcpAppHeight(size.height));
        }
      },
    });
    hostRef.current = host;
    return () => {
      hostRef.current = null;
      frameRef.current = null;
      void host.teardown();
      host.dispose();
      documentLink.dispose();
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes theme, width, display mode and tool definition to the SAP MCP app host in the iframe
  useEffect(() => {
    hostRef.current?.updateHostContext();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Context changes trigger a resend.
  }, [theme, width, displayMode, toolDefinition]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the current tool call to the SAP MCP app host, again for each new iframe document
  useEffect(() => {
    if (toolCall !== undefined) hostRef.current?.setToolCall(toolCall);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each new document needs the call.
  }, [toolCall, appDocument, hasBeenExpanded]);

  if (closed) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-muted-foreground text-xs">
        <span>
          <T>
            The <Var>{meta.title}</Var> app was closed
          </T>
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setAppDocument(null);
            setDocumentId(randomUUID());
            setHasBeenExpanded(true);
            sapMcpAppCollapseStore.set(collapseKey, true);
            setClosed(false);
          }}
        >
          <T>Show app</T>
        </Button>
      </div>
    );
  }

  if (
    bridgeMissing ||
    (appDocument === null && asset._tag === "Success" && asset.mcpAppDocumentProof === undefined)
  ) {
    return (
      <p className="rounded-lg border border-border px-3 py-2 text-muted-foreground text-xs">
        <T>
          The <Var>{meta.title}</Var> app needs a newer <Var>{APP_BASE_NAME}</Var> server on this
          environment. Update the server to use it.
        </T>
      </p>
    );
  }

  const fullscreen = displayMode === "fullscreen";
  const isAssetLoading = shouldFetchIframeAsset && asset._tag !== "Failure";
  const isLoading = detail.isPending || isItemInProgress || isAssetLoading;
  const summary = extractSapMcpAppSummary({
    meta,
    toolInput: toolCall?.arguments,
    toolResult: effectiveToolResult,
    isLoading,
    isAssetError: hasBeenExpanded && appDocument === null && asset._tag === "Failure",
    navigatedAway,
    fallbackEnv,
  });
  const outerBorderClass = getSapMcpAppOuterBorderClass(summary.tone);
  const canOpenFullscreen = fullscreenSupported && props.awaitingUser !== true && !fullscreen;
  const dispatchHref = dispatchSapHrefForProps(props);

  const handleToggle = () => {
    const next = !expanded;
    sapMcpAppCollapseStore.set(collapseKey, next);
    if (next && !hasBeenExpanded) {
      setHasBeenExpanded(true);
    }
  };

  const handleHeaderFullscreen = () => {
    const doc = boxRef.current?.ownerDocument ?? document;
    if (!canEnterFullscreenNow(doc, boxRef.current, props.awaitingUser)) {
      return;
    }
    if (!hasBeenExpanded) {
      setHasBeenExpanded(true);
    }
    setDisplayMode("fullscreen");
  };

  if (isInlineTablePending && expanded) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={summary.env ?? fallbackEnv}
        expanded={expanded}
        kind={meta.kind}
        onToggle={handleToggle}
        state="loading"
        title={summary.title || meta.title}
      />
    );
  }

  if (inlineTableError) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={summary.env ?? fallbackEnv}
        errorMessage={extractToolErrorMessage(effectiveToolResult)}
        expanded={expanded}
        kind={meta.kind}
        onRetry={() => detail.refresh()}
        onToggle={handleToggle}
        state="error"
        title={summary.title || meta.title}
      />
    );
  }

  if (inlineTableSpilloverUnavailable) {
    return (
      <McpAppFrameMinimal
        collapsible
        env={summary.env ?? fallbackEnv}
        expanded={expanded}
        kind={meta.kind}
        onToggle={handleToggle}
        title={summary.title || meta.title}
      >
        <SapSpilloverUnavailableNotice
          hydrationState={hydration.hydrationState}
          notice={hydration.notice}
          onRetry={hydration.retry}
        />
      </McpAppFrameMinimal>
    );
  }

  if (inlineTransportBatchPayload) {
    return (
      <SapTransportStatusBatchCard
        collapsible
        expanded={expanded}
        onOpenLink={dispatchSapHrefForProps(props, (parsed) =>
          parsed.kind === "transport"
            ? buildTransportHydration(effectiveToolResult, parsed.trkorr)
            : undefined,
        )}
        onToggle={handleToggle}
        payload={inlineTransportBatchPayload}
      />
    );
  }

  if (inlineTablePayload) {
    const resolvedTableEnv = inlineTablePayload.env ?? fallbackEnv;
    const openTableParams = new URLSearchParams({ mode: "data" });
    if (resolvedTableEnv) openTableParams.set("env", resolvedTableEnv);
    const dispatchTableHref = dispatchSapHrefForProps(props, (parsed) =>
      parsed.kind === "table" && !parsed.where
        ? buildTableHydration(effectiveToolResult, inlineTablePayload)
        : undefined,
    );
    return (
      <SapMcpAppTableView
        collapsible
        expanded={expanded}
        onFullscreen={canOpenFullscreen ? handleHeaderFullscreen : undefined}
        onOpenInPanel={() =>
          dispatchTableHref(
            `sap://table/${encodeURIComponent(inlineTablePayload.tableName)}?${openTableParams.toString()}`,
          )
        }
        onOpenLink={dispatchHref}
        onToggle={handleToggle}
        payload={{
          ...inlineTablePayload,
          env: resolvedTableEnv,
        }}
      />
    );
  }

  return (
    <div
      data-sap-mcp-app-kind={meta.kind}
      data-sap-mcp-app-expanded={expanded ? "true" : "false"}
      className={cn("overflow-hidden rounded-lg border bg-card", outerBorderClass)}
    >
      <SapMcpAppHeader
        canFullscreen={canOpenFullscreen}
        expanded={expanded}
        kind={meta.kind}
        onFullscreen={handleHeaderFullscreen}
        onToggle={handleToggle}
        summary={summary}
      />
      {hasBeenExpanded ? (
        <div
          className={cn(!expanded && !fullscreen && "hidden")}
          data-sap-mcp-app-body=""
          style={fullscreen ? undefined : { height }}
        >
          <div
            ref={attachBox}
            {...(fullscreenSupported
              ? { popover: "auto" as const, onToggle: onBoxToggle, onBlur: onBoxBlur }
              : {})}
            data-mcp-app-fullscreen={fullscreen ? "" : undefined}
            className={cn(
              "relative size-full overflow-hidden",
              fullscreen
                ? "fixed inset-0 m-0 flex h-dvh max-h-none w-dvw max-w-none flex-col border-0 bg-background p-0"
                : "block! static! m-0 border-0 bg-transparent p-0 text-inherit",
            )}
            style={fullscreen ? { paddingTop: nativeTitlebarHeight } : undefined}
          >
            {fullscreen ? (
              <div
                ref={attachFullscreenChrome}
                className="flex h-10 shrink-0 items-center justify-between border-border border-b px-3 text-sm"
              >
                <span className="truncate font-medium">{summary.title || meta.title}</span>
                <Button
                  aria-label={gt`Exit full screen`}
                  size="icon-sm"
                  variant="ghost"
                  onClick={setInlineSync}
                >
                  <Minimize2Icon className="size-4" />
                </Button>
              </div>
            ) : null}
            {navigatedAway ? (
              <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
                <T>
                  The <Var>{meta.title}</Var> app left its page and was stopped
                </T>
              </p>
            ) : appDocument !== null ? (
              <iframe
                ref={attachFrame}
                src={appDocument.src}
                referrerPolicy="no-referrer"
                title={meta.title}
                sandbox="allow-scripts allow-forms"
                allow={mcpAppAllowAttribute(app.permissions)}
                className={cn("block w-full border-0", fullscreen ? "min-h-0 flex-1" : "h-full")}
                style={{ colorScheme: theme.appearance }}
              />
            ) : asset._tag === "Failure" ? (
              <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
                <T>
                  Unable to load the <Var>{meta.title}</Var> app
                </T>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
