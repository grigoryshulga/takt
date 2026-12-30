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
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import { useEffect, useState, type ComponentType } from "react";

import { createSapLinkDispatchContext } from "~/sapAde";
import {
  DatagenCatalogCardWidget,
  DatagenCleanupCardWidget,
  DatagenInspectCardWidget,
  DatagenRunCardWidget,
  DatagenScenariosCardWidget,
} from "~/sapAde/DatagenMcpWidgets";
import { T3SapHostProvider } from "~/sapAde/host/T3SapHostProvider";
import {
  dispatchSapLink,
  isSapMarkdownHref,
  openExternalHttpUrl,
  parseSapUri,
} from "~/sapAde/sapLinks";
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
  type SapMcpAppKind,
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
  type CommonWidgetProps,
  type SapAppToolCaller,
} from "~/sapAde/SapMcpAppWidgets";
import { readSapActiveWorkspaceId, readSapAdeConnection } from "~/sapAde/sapRuntime";
import { preloadSapPanelsChunk } from "~/sapAde/sapViewRightPanelBridge";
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

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const asPosInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;

const dispatchSapHrefForProps = (props: SapMcpAppFrameProps) => (href: string) => {
  const trimmed = href.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    void openExternalHttpUrl(trimmed);
    return;
  }
  if (!isSapMarkdownHref(trimmed)) return;
  const parsed = parseSapUri(trimmed);
  if (!parsed) return;
  void dispatchSapLink(
    parsed,
    createSapLinkDispatchContext({
      environmentId: props.environmentId,
      threadRef: props.threadRef ?? scopeThreadRef(props.environmentId, props.conversationThreadId),
      cwd: props.cwd,
    }),
  );
};

function extractToolErrorMessage(result: McpAppCallToolResult | undefined): string | undefined {
  if (!result || result.isError !== true) return undefined;
  const rec = extractSapToolResultRecord(result);
  const msg = asStr(rec?.error) ?? asStr(rec?.message);
  if (msg) return msg;
  if (Array.isArray(result.content))
    for (const b of result.content)
      if (isObj(b) && b.type === "text" && asStr(b.text)) return asStr(b.text);
  return undefined;
}

const useFallbackSapMcpEnv = () =>
  useSapStore((s) => {
    const profile = s.activeWorkspaceId
      ? s.byWorkspaceId[s.activeWorkspaceId]?.workspace?.profile
      : undefined;
    return profile ? normalizeSapMcpAppEnv(`${profile.system} ${profile.label ?? ""}`) : undefined;
  });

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
  const expanded =
    collapseOverride ??
    isLatestCollapsibleSapMcpApp(timelineItems, {
      itemId: props.itemId,
      attachmentId: props.app.attachmentId,
    });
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

  const toolResult = hydration.result;
  return {
    toolInput,
    toolResult,
    expanded,
    callAppTool,
    isLoading: detail.isPending || isItemInProgress || hydration.hydrationState === "loading",
    onToggle: () => sapMcpAppCollapseStore.set(collapseKey, !expanded),
    notice:
      hydration.hydrationState === "expired"
        ? (hydration.notice ?? SAP_SPILLOVER_EXPIRED_NOTICE)
        : hydration.hydrationState === "error"
          ? hydration.notice
          : undefined,
    errorMessage: extractToolErrorMessage(toolResult),
  };
}

function SapPrCardNativeFrame(props: SapMcpAppFrameProps) {
  const { toolResult, toolInput, isLoading } = useSapNativeAppState(props);
  const data = extractSapToolResultRecord(toolResult);
  const args = unwrapSapToolInputRecord(toolInput);
  const cand = isObj(data?.pr) ? data.pr : data;
  const prId = asStr(cand?.id) ?? asStr(data?.prId) ?? asStr(args?.prId);
  const prNumber = asPosInt(cand?.number) ?? asPosInt(data?.number) ?? asPosInt(args?.number);
  const fallbackPr =
    isObj(cand) && asStr(cand.id) && asStr(cand.title) ? (cand as unknown as SapPullRequest) : null;
  const storePrById = useSapStore((s) => (prId ? selectSapPrById(s, prId) : undefined));
  const storePrByNum = useSapStore((s) =>
    prNumber ? selectSapPrByNumber(s, prNumber) : undefined,
  );
  const pr = storePrById ?? storePrByNum ?? fallbackPr;
  const activeJob = useSapStore((s) => (pr ? selectActiveJobForPr(s, pr.id) : undefined));
  const showSkeleton = useDelayedLoading(isLoading && !pr);
  const host = useSapHost();

  if (showSkeleton)
    return (
      <div data-sap-mcp-app-kind="sap-pr-card">
        <SapPrListSkeleton count={1} />
      </div>
    );
  if (!pr) return <div data-sap-mcp-app-kind="sap-pr-card" />;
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
  const client: SapApiClient = createSapApiClient(
    readSapAdeConnection(props.environmentId) ?? {
      environmentId: props.environmentId,
      httpBaseUrl: "",
    },
  );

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
  const setFs = (next: boolean) => {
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
        onClose={fullscreen ? () => setFs(false) : undefined}
        onOpenFullscreen={
          !fullscreen && props.awaitingUser !== true ? () => setFs(true) : undefined
        }
        onOpenInPanel={() => openLink(`sap://dataset/${encodeURIComponent(payload.datasetId)}`)}
        surface={fullscreen ? "fullscreen" : "card"}
        workspaceId={workspaceId}
        workspaceRoot={props.cwd}
      />
    </div>
  );
}

const NATIVE_WIDGETS: Readonly<
  Partial<Record<SapMcpAppKind, ComponentType<CommonWidgetProps & { readonly payload: never }>>>
> = {
  "atc-report": SapAtcReportWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  benchmark: SapBenchmarkWidget as ComponentType<CommonWidgetProps & { readonly payload: never }>,
  "code-exec": SapCodeExecHitlWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "table-preview": SapTablePreviewWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "transport-status": SapTransportStatusWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "abap-unit": SapAbapUnitWidget as ComponentType<CommonWidgetProps & { readonly payload: never }>,
  "st22-dump": SapSt22DumpWidget as ComponentType<CommonWidgetProps & { readonly payload: never }>,
  "where-used": SapWhereUsedWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  enhancements: SapEnhancementsWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "version-timeline": SapVersionTimelineWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "locks-queue": SapLocksQueueWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "datagen-run": DatagenRunCardWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "datagen-inspect": DatagenInspectCardWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "datagen-cleanup": DatagenCleanupCardWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "datagen-catalog": DatagenCatalogCardWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
  "datagen-scenarios": DatagenScenariosCardWidget as ComponentType<
    CommonWidgetProps & { readonly payload: never }
  >,
};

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
  const summary = extractSapMcpAppSummary({ meta, toolInput, toolResult, isLoading, fallbackEnv });
  const parsed = isLoading ? null : parseSapAppResult(meta.kind, toolResult, toolInput);
  const state: "loading" | "ready" | "empty" | "error" = isLoading
    ? "loading"
    : toolResult?.isError === true
      ? "error"
      : parsed
        ? "ready"
        : "empty";
  const Widget =
    NATIVE_WIDGETS[meta.kind] ??
    (SapGenericWidget as ComponentType<CommonWidgetProps & { readonly payload: never }>);
  const payload =
    parsed &&
    (parsed.kind === meta.kind || (!NATIVE_WIDGETS[meta.kind] && parsed.kind === "generic"))
      ? parsed.payload
      : null;
  return (
    <Widget
      callAppTool={callAppTool}
      errorMessage={errorMessage}
      expanded={expanded}
      notice={notice}
      onOpenLink={openLink}
      onSendMessage={props.onSendMessage}
      onToggle={onToggle}
      payload={payload as never}
      state={state}
      summary={summary}
    />
  );
}

export function SapMcpAppFrame(props: SapMcpAppFrameProps) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speculatively preloads the lazy SAP panels chunk when an MCP App card mounts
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
