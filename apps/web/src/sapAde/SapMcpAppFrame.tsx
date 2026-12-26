import { createSapApiClient, type SapApiClient } from "@sap-ade/ui/api-client";
import { SapDataExplorer } from "@sap-ade/ui/dataset";
import { useSapHost } from "@sap-ade/ui/host";
import { SapPrChatAnchorCard } from "@sap-ade/ui/pr";
import type { SapPullRequest } from "@sap-ade/ui/rpc-types";
import {
  selectActiveJobForPr,
  selectSapPrById,
  selectSapPrByNumber,
  useSapStore,
} from "@sap-ade/ui/store";
import { SapPrListSkeleton, useDelayedLoading } from "@sap-ade/ui/ui";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef, ThreadId, TurnItemId } from "@t3tools/contracts";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { useEffect, useState } from "react";

import { createSapLinkDispatchContext } from "~/sapAde";
import { T3SapHostProvider } from "~/sapAde/host/T3SapHostProvider";
import { dispatchSapLink, isSapMarkdownHref, parseSapUri } from "~/sapAde/sapLinks";
import { preloadSapPanelsChunk } from "~/sapAde/sapViewRightPanelBridge";
import {
  isLatestCollapsibleSapMcpApp,
  makeSapMcpAppCollapseKey,
  sapMcpAppCollapseStore,
  useSapMcpAppCollapseOverride,
} from "~/sapAde/sapMcpAppCollapseStore";
import {
  extractSapToolResultRecord,
  getSapMcpAppMetadata,
  parseSapAppResult,
  parseSapDataExplorerPayload,
  unwrapSapToolInputRecord,
} from "~/sapAde/sapMcpApps";
import { extractSapMcpAppSummary, normalizeSapMcpAppEnv } from "~/sapAde/sapMcpAppSummary";
import {
  SapAbapUnitWidget,
  SapAtcReportWidget,
  SapBenchmarkWidget,
  SapCodeExecHitlWidget,
  SapEnhancementsWidget,
  SapGenericWidget,
  SapLocksQueueWidget,
  SapSt22DumpWidget,
  SapTablePreviewWidget,
  SapTransportStatusWidget,
  SapVersionTimelineWidget,
  SapWhereUsedWidget,
  type SapAppToolCaller,
} from "~/sapAde/SapMcpAppWidgets";
import { readSapActiveWorkspaceId, readSapAdeConnection } from "~/sapAde/sapRuntime";
import {
  SAP_SPILLOVER_EXPIRED_NOTICE,
  useHydratedSapToolResult,
} from "~/sapAde/useHydratedSapToolResult";
import { readThreadShell, useTimelineVisibleTurnItems } from "~/state/entities";
import { mcpAppEnvironment } from "~/state/mcpApps";
import { useTurnItemDetail } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";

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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function asPosInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

function dispatchSapHrefForProps(props: SapMcpAppFrameProps) {
  return (href: string) => {
    if (!isSapMarkdownHref(href)) return;
    const parsed = parseSapUri(href);
    if (!parsed) return;
    const ctx = createSapLinkDispatchContext({
      environmentId: props.environmentId,
      threadRef: props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId),
      cwd: props.cwd,
    });
    void dispatchSapLink(parsed, ctx);
  };
}

function extractToolErrorMessage(result: McpAppCallToolResult | undefined): string | undefined {
  if (!result || result.isError !== true) return undefined;
  const rec = extractSapToolResultRecord(result);
  if (rec) {
    const msg = asStr(rec.error) ?? asStr(rec.message);
    if (msg) return msg;
  }
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (isPlainObject(block) && block.type === "text" && asStr(block.text)) {
        return asStr(block.text);
      }
    }
  }
  return undefined;
}

function useFallbackSapMcpEnv() {
  return useSapStore((state) => {
    const wsId = state.activeWorkspaceId;
    if (!wsId) return undefined;
    const profile = state.byWorkspaceId[wsId]?.workspace?.profile;
    return profile ? normalizeSapMcpAppEnv(`${profile.system} ${profile.label ?? ""}`) : undefined;
  });
}

function useSapNativeAppState(props: SapMcpAppFrameProps) {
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
  const toolInput = storedItem?.type === "dynamic_tool" ? storedItem.input : undefined;
  const rawToolResult =
    storedItem?.type === "dynamic_tool"
      ? ((storedItem.output as { readonly result?: unknown } | undefined)?.result as
          | McpAppCallToolResult
          | undefined)
      : undefined;
  const hydration = useHydratedSapToolResult(rawToolResult, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    itemId: props.itemId,
    cwd: props.cwd,
    enabled: !detail.isPending && !isItemInProgress && rawToolResult?.isError !== true,
  });

  const collapseKey = makeSapMcpAppCollapseKey({
    environmentId: props.environmentId,
    conversationThreadId: props.conversationThreadId,
    itemId: props.itemId,
    attachmentId: props.app.attachmentId,
  });
  const collapseOverride = useSapMcpAppCollapseOverride(collapseKey);
  const timelineItems = useTimelineVisibleTurnItems(
    props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId),
  );
  const defaultExpanded = isLatestCollapsibleSapMcpApp(timelineItems, {
    itemId: props.itemId,
    attachmentId: props.app.attachmentId,
  });
  const expanded = collapseOverride ?? defaultExpanded;
  const onToggle = () => sapMcpAppCollapseStore.set(collapseKey, !expanded);

  const callToolCmd = useAtomCommand(mcpAppEnvironment.callTool, { reportFailure: false });
  const callAppTool: SapAppToolCaller = async (name, args) => {
    const res = await callToolCmd({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId, name, arguments: args },
    });
    if (res._tag !== "Success") {
      const err = squashAtomCommandFailure(res);
      throw err instanceof Error ? err : new Error("Запрос инструмента завершился ошибкой.");
    }
    return res.value;
  };

  const isLoading = detail.isPending || isItemInProgress || hydration.hydrationState === "loading";
  const toolResult = hydration.result;
  const notice =
    hydration.hydrationState === "expired"
      ? SAP_SPILLOVER_EXPIRED_NOTICE
      : hydration.hydrationState === "error"
        ? hydration.notice
        : undefined;

  return {
    toolInput,
    toolResult,
    isLoading,
    expanded,
    onToggle,
    callAppTool,
    notice,
    errorMessage: extractToolErrorMessage(toolResult),
  };
}

function parseFallbackSapPr(
  toolResult: McpAppCallToolResult | undefined,
  toolArgs: unknown,
): {
  readonly pr: SapPullRequest | null;
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
} {
  const data = extractSapToolResultRecord(toolResult);
  const args = unwrapSapToolInputRecord(toolArgs);
  const candidate = isPlainObject(data?.pr) ? data.pr : data;
  const prId = asStr(candidate?.id) ?? asStr(data?.prId) ?? asStr(args?.prId);
  const prNumber = asPosInt(candidate?.number) ?? asPosInt(data?.number) ?? asPosInt(args?.number);
  const pr =
    isPlainObject(candidate) && asStr(candidate.id) && asStr(candidate.title)
      ? (candidate as unknown as SapPullRequest)
      : null;
  return { pr, prId, prNumber };
}

function SapPrCardNativeFrame(props: SapMcpAppFrameProps) {
  const { toolResult, toolInput, isLoading } = useSapNativeAppState(props);
  const fallback = parseFallbackSapPr(toolResult, toolInput);
  const storePrById = useSapStore((s) =>
    fallback.prId ? selectSapPrById(s, fallback.prId) : undefined,
  );
  const storePrByNum = useSapStore((s) =>
    fallback.prNumber ? selectSapPrByNumber(s, fallback.prNumber) : undefined,
  );
  const pr = storePrById ?? storePrByNum ?? fallback.pr;
  const activeJob = useSapStore((s) => (pr ? selectActiveJobForPr(s, pr.id) : undefined));
  const showSkeleton = useDelayedLoading(isLoading && !pr);
  const host = useSapHost();

  if (showSkeleton) {
    return (
      <div data-sap-mcp-app-kind="sap-pr-card">
        <SapPrListSkeleton count={1} />
      </div>
    );
  }
  if (!pr) {
    return <div data-sap-mcp-app-kind="sap-pr-card" />;
  }
  return (
    <div data-sap-mcp-app-kind="sap-pr-card">
      <SapPrChatAnchorCard
        activeJob={activeJob}
        onOpenPr={() => host.navigation.openLink?.(`sap://pr/${encodeURIComponent(pr.id)}`)}
        pr={pr}
      />
    </div>
  );
}

function SapDataExplorerNativeFrame(props: SapMcpAppFrameProps) {
  const { toolResult, isLoading, expanded, onToggle, notice, errorMessage } =
    useSapNativeAppState(props);
  const [fullscreen, setFullscreen] = useState(false);
  const fallbackEnv = useFallbackSapMcpEnv();
  const meta = getSapMcpAppMetadata(props.app);
  const payload = parseSapDataExplorerPayload(toolResult);
  const summary = extractSapMcpAppSummary({ meta, toolResult, isLoading, fallbackEnv });
  const openLink = dispatchSapHrefForProps(props);

  const threadShell = readThreadShell(
    props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId),
  );
  const workspaceId = readSapActiveWorkspaceId(props.environmentId) ?? threadShell?.projectId ?? "";
  const connection = readSapAdeConnection(props.environmentId);
  const client: SapApiClient = createSapApiClient(
    connection ?? { environmentId: props.environmentId, httpBaseUrl: "" },
  );

  const handleSetFullscreen = (next: boolean) => {
    setFullscreen(next);
    props.onFullscreenChange?.(next);
  };

  if (!payload) {
    return (
      <SapGenericWidget
        errorMessage={errorMessage}
        expanded={expanded}
        notice={notice}
        onOpenLink={openLink}
        onToggle={onToggle}
        payload={null}
        state={isLoading ? "loading" : errorMessage ? "error" : "empty"}
        summary={summary}
      />
    );
  }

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
        onOpenInPanel={() => openLink(`sap://dataset/${encodeURIComponent(payload.datasetId)}`)}
        surface={fullscreen ? "fullscreen" : "card"}
        workspaceId={workspaceId}
        workspaceRoot={props.cwd}
      />
    </div>
  );
}

function SapNativeWidgetBody(props: SapMcpAppFrameProps) {
  const meta = getSapMcpAppMetadata(props.app);
  const fallbackEnv = useFallbackSapMcpEnv();
  const openLink = dispatchSapHrefForProps(props);
  const {
    toolInput,
    toolResult,
    isLoading,
    expanded,
    onToggle,
    callAppTool,
    notice,
    errorMessage,
  } = useSapNativeAppState(props);

  const summary = extractSapMcpAppSummary({
    meta,
    toolInput,
    toolResult,
    isLoading,
    fallbackEnv,
  });
  const parsed = isLoading ? null : parseSapAppResult(meta.kind, toolResult, toolInput);
  const state: "loading" | "ready" | "empty" | "error" = isLoading
    ? "loading"
    : toolResult?.isError === true
      ? "error"
      : parsed
        ? "ready"
        : "empty";

  const common = {
    summary,
    state,
    expanded,
    onToggle,
    onOpenLink: openLink,
    onSendMessage: props.onSendMessage,
    callAppTool,
    notice,
    errorMessage,
  };

  switch (meta.kind) {
    case "atc-report":
      return (
        <SapAtcReportWidget
          {...common}
          payload={parsed?.kind === "atc-report" ? parsed.payload : null}
        />
      );
    case "benchmark":
      return (
        <SapBenchmarkWidget
          {...common}
          payload={parsed?.kind === "benchmark" ? parsed.payload : null}
        />
      );
    case "code-exec":
      return (
        <SapCodeExecHitlWidget
          {...common}
          payload={parsed?.kind === "code-exec" ? parsed.payload : null}
        />
      );
    case "table-preview":
      return (
        <SapTablePreviewWidget
          {...common}
          payload={parsed?.kind === "table-preview" ? parsed.payload : null}
        />
      );
    case "transport-status":
      return (
        <SapTransportStatusWidget
          {...common}
          payload={parsed?.kind === "transport-status" ? parsed.payload : null}
        />
      );
    case "abap-unit":
      return (
        <SapAbapUnitWidget
          {...common}
          payload={parsed?.kind === "abap-unit" ? parsed.payload : null}
        />
      );
    case "st22-dump":
      return (
        <SapSt22DumpWidget
          {...common}
          payload={parsed?.kind === "st22-dump" ? parsed.payload : null}
        />
      );
    case "where-used":
      return (
        <SapWhereUsedWidget
          {...common}
          payload={parsed?.kind === "where-used" ? parsed.payload : null}
        />
      );
    case "enhancements":
      return (
        <SapEnhancementsWidget
          {...common}
          payload={parsed?.kind === "enhancements" ? parsed.payload : null}
        />
      );
    case "version-timeline":
      return (
        <SapVersionTimelineWidget
          {...common}
          payload={parsed?.kind === "version-timeline" ? parsed.payload : null}
        />
      );
    case "locks-queue":
      return (
        <SapLocksQueueWidget
          {...common}
          payload={parsed?.kind === "locks-queue" ? parsed.payload : null}
        />
      );
    default:
      return (
        <SapGenericWidget
          {...common}
          payload={parsed?.kind === "generic" ? parsed.payload : null}
        />
      );
  }
}

export function SapMcpAppFrame(props: SapMcpAppFrameProps) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speculatively preloads the lazy SAP panels chunk when an MCP App card mounts so opening the side panel has zero chunk-fetch latency
  useEffect(() => {
    preloadSapPanelsChunk();
  }, []);

  const meta = getSapMcpAppMetadata(props.app);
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
      {meta.kind === "sap-pr-card" ? (
        <SapPrCardNativeFrame {...props} />
      ) : meta.kind === "data-explorer" ? (
        <SapDataExplorerNativeFrame {...props} />
      ) : (
        <SapNativeWidgetBody {...props} />
      )}
    </T3SapHostProvider>
  );
}
