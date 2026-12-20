// oxlint-disable effecttsgo/global-date -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import { ArrowLeftIcon, BugIcon, RefreshCwIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  extractSapPrList,
  loadDiffSnapshotPayload,
  type SapConnectionConfig,
} from "../core/sapApiClient";
import type {
  SapCollisionThreadTarget,
  SapLaneNavigation,
  SapUiNotification,
} from "../core/laneContracts";
import type { SapAgentActionEvent, SapAgentDispatchResult } from "../core/sapAgentBridge";
import type { SapPullRequest } from "../core/sapRpcTypes";
import {
  bridgeStatusView,
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeWorktreeTab,
  objectTypeCode,
  targetTitle,
  type Collision,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type SapPanelTab,
  type TableViewDocument,
} from "../core/models";
import {
  selectBackLabel,
  selectCanGoBack,
  selectCanNavigateBack,
  selectCanNavigateForward,
  selectConfirmedPublicationCount,
  selectNextNavigationLabel,
  selectPendingApprovalCount,
  selectPreviousNavigationLabel,
  selectWorkspaceSlice,
  useSapStore,
} from "../core/sapStore";
import {
  consumeHydrationViewOpenPending,
  describeInspectorView,
  describeTableView,
  parseSapViewKey,
} from "../core/sapViews";
import {
  restoreSapNavigationEntry,
  useNavigationHistoryShortcuts,
  type SapNavigationEntry,
} from "../navigation/navigationHistory";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { SapDiffPane } from "../diff/index";
import { SapOperationsPane } from "../operations/index";
import { SapRepositoryPane } from "../repository/index";
import { SUPPORTED_DDIC_DEFINITION_TYPES } from "../repository/repositoryModel";
import { SapWorktreePane } from "../worktree/index";
import { SapViewSurfacePane } from "./SapViewSurfacePane";
import { useSapClient } from "./useSapClient";

export function applySapViewOpenedEvent(
  store: ReturnType<typeof useSapStore.getState>,
  workspaceId: string,
  event: {
    readonly viewKind: "inspector" | "table";
    readonly viewId?: string | undefined;
    readonly document: Readonly<Record<string, unknown>>;
  },
): void {
  if (event.viewKind === "inspector") {
    const normalized = normalizeInspectorDocument(
      event.document as Partial<InspectorViewDocument>,
      event.viewId || undefined,
    );
    const descriptor = describeInspectorView(normalized);
    if (descriptor && consumeHydrationViewOpenPending(workspaceId, descriptor.viewKey)) {
      if (store.byWorkspaceId[workspaceId]?.openViews[descriptor.viewKey] !== undefined) {
        store.openSapView(
          workspaceId,
          { kind: "inspector", document: normalized },
          { silent: true },
        );
      }
      return;
    }
    store.openInspector(workspaceId, normalized);
    return;
  }

  const normalized = normalizeTableDocument(
    event.document as Partial<TableViewDocument>,
    event.viewId || undefined,
  );
  const descriptor = describeTableView(normalized);
  if (descriptor && consumeHydrationViewOpenPending(workspaceId, descriptor.viewKey)) {
    if (store.byWorkspaceId[workspaceId]?.openViews[descriptor.viewKey] !== undefined) {
      store.openSapView(workspaceId, { kind: "table", document: normalized }, { silent: true });
    }
    return;
  }
  store.openTable(workspaceId, normalized);
}

interface PanelTab {
  readonly id: SapPanelTab;
  readonly label: string;
}

const mainPanelTabs: readonly PanelTab[] = [
  { id: "pending", label: "Ожидающие" },
  { id: "confirmed", label: "Подтверждённые" },
  { id: "summary", label: "Сводка" },
];

export interface SapRightPanelProps {
  /** Canonical workspace id, for example `${environmentId}:${workspaceRoot}`; null when no worktree is open. */
  readonly workspaceId: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly threadId?: string | undefined;
  readonly connection: SapConnectionConfig;
  readonly visible: boolean;
  /** True when the host opens dedicated `sap-view:*` right-panel tabs for openViews entries. */
  readonly hostHandlesViews?: boolean | undefined;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onOpenFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
  readonly onNavigateSettings?:
    | ((opts?: {
        readonly profileId?: string | undefined;
        readonly create?: boolean | undefined;
      }) => void)
    | undefined;
  readonly onNotify?: ((notification: SapUiNotification) => void) | undefined;
  readonly onInsertChatText?: ((text: string) => void) | undefined;
  readonly onSendChatMessage?: ((text: string) => Promise<boolean> | boolean) | undefined;
  readonly onDispatchAgentAction?:
    | ((event: SapAgentActionEvent) => Promise<SapAgentDispatchResult> | SapAgentDispatchResult)
    | undefined;
  readonly resolveCollisionThread?:
    | ((collision: Collision) => SapCollisionThreadTarget | null)
    | undefined;
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
  readonly onOpenSapPr?:
    | ((
        pr: SapPullRequest,
        opts?: { readonly tab?: "summary" | "code" | "commits" | undefined },
      ) => Promise<void> | void)
    | undefined;
  readonly onRequestMaximize?: ((maximized: boolean) => void) | undefined;
}

export function SapRightPanel({
  workspaceId,
  workspaceRoot,
  projectId,
  threadId,
  connection,
  visible,
  hostHandlesViews = false,
  onOpenLocalFile,
  onOpenFile,
  onNavigateSettings,
  onNotify,
  onInsertChatText,
  onSendChatMessage,
  onDispatchAgentAction,
  resolveCollisionThread,
  onOpenThread,
  onOpenSapPr,
  onRequestMaximize,
}: SapRightPanelProps) {
  const client = useSapClient(connection);
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const pending = useSapStore((state) => selectPendingApprovalCount(state, workspaceId));
  const confirmedCount = useSapStore((state) =>
    selectConfirmedPublicationCount(state, workspaceId),
  );
  const canGoBack = useSapStore((state) => selectCanGoBack(state, workspaceId));
  const backLabel = useSapStore((state) => selectBackLabel(state, workspaceId));
  const canNavigateBack = useSapStore((state) => selectCanNavigateBack(state, workspaceId));
  const canNavigateForward = useSapStore((state) => selectCanNavigateForward(state, workspaceId));
  const backHistoryLabel = useSapStore((state) =>
    selectPreviousNavigationLabel(state, workspaceId),
  );
  const forwardHistoryLabel = useSapStore((state) => selectNextNavigationLabel(state, workspaceId));
  const [bridgeHealth, setBridgeHealth] = useState<{
    readonly key: string;
    readonly status: "checking" | "ok" | "degraded" | "error";
    readonly available?: number | undefined;
    readonly total?: number | undefined;
    readonly error?: string | undefined;
  }>({ key: "", status: "checking" });
  const [healthNonce, setHealthNonce] = useState(0);
  const callbacksRef = useRef<{
    onOpenLocalFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
    onOpenFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
    onNavigateSettings?: SapRightPanelProps["onNavigateSettings"];
  }>({});
  const onNotifyRef = useRef<SapRightPanelProps["onNotify"]>(onNotify);
  const lastLocalOpenRef = useRef<{
    readonly path: string;
    readonly line: number | undefined;
    readonly at: number;
  } | null>(null);

  const openLocalFileDeduplicated = useCallback(
    (relativePath: string, line?: number | undefined) => {
      const now = Date.now();
      const last = lastLocalOpenRef.current;
      if (last && last.path === relativePath && last.line === line && now - last.at < 500) {
        return;
      }
      lastLocalOpenRef.current = { path: relativePath, line, at: now };
      const openLocal = callbacksRef.current.onOpenLocalFile ?? callbacksRef.current.onOpenFile;
      openLocal?.(relativePath, line);
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps WS handlers on the host's latest callbacks without reconnecting
  useEffect(() => {
    callbacksRef.current = {
      onOpenLocalFile,
      onOpenFile,
      onNavigateSettings,
    };
    onNotifyRef.current = onNotify;
  }, [onOpenLocalFile, onOpenFile, onNavigateSettings, onNotify]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the host's active worktree in the SAP store
  useEffect(() => {
    useSapStore.getState().setActiveWorkspace(workspaceId);
  }, [workspaceId]);

  const refreshPendingPrs = useCallback(() => {
    if (!workspaceId) return;
    void useSapStore
      .getState()
      .runGuarded(workspaceId, "prs", async ({ signal, isCurrent }) => {
        const result = await client.request(
          "sap.pr.list",
          { workspaceId, includeClosed: true },
          { signal },
        );
        if (!isCurrent()) return;
        const prs = extractSapPrList(result);
        if (result && (prs.length > 0 || Array.isArray(result.prs))) {
          useSapStore.getState().hydratePrs(prs, { workspaceId });
        }
      })
      .catch(() => {
        // Silently ignore unsupported RPC or transient errors in shell-level badge prefetch.
      });
  }, [client, workspaceId]);

  const reload = (): Promise<void> => {
    if (!workspaceId) return Promise.resolve();
    setHealthNonce((current) => current + 1);
    refreshPendingPrs();
    return useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
  };

  const boundProfileId = slice?.workspace?.profile.id ?? "";
  const healthKey = workspaceId && boundProfileId ? `${workspaceId}:${boundProfileId}` : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes SAP/Bridge health for the clickable header indicator
  useEffect(() => {
    if (!workspaceId || !boundProfileId || !visible || healthNonce < 0) return;
    const controller = new AbortController();
    const requestKey = `${workspaceId}:${boundProfileId}`;
    void client.request("sap.bridge.status", { workspaceId }, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        const view = bridgeStatusView(result);
        setBridgeHealth({
          key: requestKey,
          status: view.allAvailable ? "ok" : "degraded",
          available: view.available,
          total: view.total,
        });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setBridgeHealth({
          key: requestKey,
          status: "error",
          error:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось проверить SAP Bridge.",
        });
      },
    );
    return () => controller.abort();
  }, [boundProfileId, client, healthNonce, visible, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the SAP route bound to this worktree from the RPC service
  useEffect(() => {
    if (!workspaceId) return;
    void useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
    refreshPendingPrs();
  }, [client, refreshPendingPrs, workspaceId, workspaceRoot, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards the SAP ADE WebSocket event stream into the shell store
  useEffect(() => {
    if (!workspaceId) return;
    const loadSnapshot = (token: string) => {
      void useSapStore.getState().runGuarded(workspaceId, "diff", async ({ isCurrent, signal }) => {
        try {
          const payload = await loadDiffSnapshotPayload(client, workspaceId, { token }, { signal });
          if (!isCurrent() || !payload) return;
          useSapStore.getState().openDiff(workspaceId, {
            ...payload,
            state: payload.state ?? "confirmed",
          });
        } catch {
          // Keep the cleared diff surface without a stale document.
        }
      });
    };
    return client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      const store = useSapStore.getState();
      switch (event.topic) {
        case "sap.view.opened": {
          const document = event.document;
          if (event.viewKind === "diff") {
            if (document) {
              const payload = document as DiffSnapshotPayload;
              store.openDiff(workspaceId, {
                ...payload,
                ...(event.token ? { token: event.token } : {}),
                ...(event.contentBytes !== undefined ? { contentBytes: event.contentBytes } : {}),
                ...(event.contentDigest ? { contentDigest: event.contentDigest } : {}),
              });
            } else {
              store.clearDiff(workspaceId);
              if (event.token) loadSnapshot(event.token);
            }
            break;
          }
          if (!document) {
            break;
          }
          if (event.viewKind === "history") {
            const record = document as Readonly<Record<string, unknown>>;
            const rawName =
              typeof record.objectName === "string"
                ? record.objectName
                : typeof record.name === "string"
                  ? record.name
                  : "";
            const rawType =
              typeof record.objectType === "string"
                ? record.objectType
                : typeof record.type === "string"
                  ? record.type
                  : "";
            if (rawName.trim() && rawType.trim()) {
              store.setHistoryTarget(workspaceId, { type: rawType.trim(), name: rawName.trim() });
            }
            break;
          }
          if (event.viewKind === "inspector" || event.viewKind === "table") {
            applySapViewOpenedEvent(store, workspaceId, {
              viewKind: event.viewKind,
              viewId: event.viewId,
              document: document as Readonly<Record<string, unknown>>,
            });
          }
          break;
        }
        case "sap.openLocalFile": {
          openLocalFileDeduplicated(event.relativePath, event.line);
          break;
        }
        case "sap.navigation":
          if (event.panel === "repository") {
            store.navigateRepository(workspaceId);
          } else if (event.panel === "operations") {
            store.navigateOperations(workspaceId);
          } else if (event.screen === "settings") {
            callbacksRef.current.onNavigateSettings?.();
          } else if (event.screen === "approvals") {
            store.navigateWorktreeTab(workspaceId, "approvals");
          } else if (event.screen === "refresh") {
            void store.loadWorkspaceContext(client, workspaceId, {
              workspaceRoot,
              projectId: projectId ?? undefined,
              threadId,
            });
          } else {
            store.setSurface(workspaceId, "worktree");
          }
          break;
        case "sap.status.changed":
          store.applyStatusPatch(workspaceId, event);
          break;
        case "sap.pr.changed":
          store.applyPrEvent(event);
          if (!event.pr) {
            refreshPendingPrs();
          }
          break;
        case "sap.pr.mergeProgress":
          store.applyMergeProgressEvent(event);
          break;
        case "sap.job.changed":
          store.applyJobEvent(event);
          break;
        case "sap.binding.changed":
        case "sap.operations.changed":
        case "sap.agent.changed":
          void store.loadWorkspaceContext(client, workspaceId, {
            workspaceRoot,
            projectId: projectId ?? undefined,
            threadId,
          });
          break;
        case "sap.notification": {
          const notification: SapUiNotification = {
            title: event.title ?? "SAP",
            ...(event.message ? { body: event.message } : {}),
            ...(event.tone ? { tone: event.tone } : {}),
          };
          onNotifyRef.current?.(notification);
          break;
        }
      }
    });
  }, [
    client,
    openLocalFileDeduplicated,
    refreshPendingPrs,
    workspaceId,
    workspaceRoot,
    projectId,
    threadId,
  ]);

  const restoreEntry = useCallback(
    (entry: SapNavigationEntry | null) => {
      if (!entry || !workspaceId) return;
      const store = useSapStore.getState();
      restoreSapNavigationEntry(entry, {
        openSurface: (snapshot) => {
          store.restoreNavigationSurface(workspaceId, snapshot);
        },
        openLocalFile: (relativePath, line) => openLocalFileDeduplicated(relativePath, line),
        openDiffSurface: (opts) => {
          store.restoreNavigationDiff(workspaceId, opts?.diffKey);
        },
        openViewByKey: (viewKey, opts) => {
          const parsed = parseSapViewKey(viewKey);
          if (parsed?.kind === "class") {
            store.openInspector(
              workspaceId,
              {
                viewKind: "class",
                objectType: parsed.objectType,
                objectName: parsed.objectName,
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
                ...(opts?.method ? { initialMethod: opts.method } : {}),
                ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
                ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (parsed?.kind === "whereUsed") {
            store.openInspector(
              workspaceId,
              {
                viewKind: "whereUsed",
                ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
                objectName: parsed.objectName,
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (parsed?.kind === "unit") {
            store.openInspector(
              workspaceId,
              {
                viewKind: "unit",
                objectType: parsed.objectType,
                objectName: parsed.objectName,
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (parsed?.kind === "fm") {
            store.openInspector(
              workspaceId,
              {
                viewKind: "fm",
                objectType: "FUNC",
                objectName: parsed.functionName,
                functionName: parsed.functionName,
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
                ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
                ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (parsed?.kind === "table") {
            store.openTable(
              workspaceId,
              {
                tableName: parsed.tableName,
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (parsed?.kind === "ddic") {
            store.openDdicDefinition(
              workspaceId,
              { type: parsed.objectType, name: parsed.objectName },
              {
                ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
                skipHistory: true,
              },
            );
            return;
          }
          if (parsed?.kind === "history") {
            store.setHistoryTarget(
              workspaceId,
              { type: parsed.objectType, name: parsed.objectName },
              parsed.profileId,
            );
            return;
          }
          if (parsed?.kind === "transport") {
            store.openTransport(workspaceId, {
              trkorr: parsed.trkorr,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
            });
          }
        },
        openObjectDefinition: (target) => {
          const code = objectTypeCode(target.type);
          if (code === "CLAS" || code === "INTF") {
            store.openInspector(
              workspaceId,
              {
                viewKind: "class",
                objectType: code,
                objectName: target.name,
                ...(target.method ? { initialMethod: target.method } : {}),
                ...(target.line !== undefined ? { highlightLine: target.line } : {}),
                ...(target.scrollTop !== undefined ? { scrollTop: target.scrollTop } : {}),
              },
              { skipHistory: true },
            );
            return;
          }
          if (SUPPORTED_DDIC_DEFINITION_TYPES.has(code)) {
            store.openDdicDefinition(
              workspaceId,
              { type: code, name: target.name },
              { skipHistory: true },
            );
            return;
          }
          store.navigateRepository(workspaceId, {
            inspectObject: { type: code, name: target.name },
          });
        },
      });
    },
    [openLocalFileDeduplicated, workspaceId],
  );

  const handleHistoryBack = useCallback(() => {
    if (!workspaceId) return;
    restoreEntry(useSapStore.getState().navigateHistoryBack(workspaceId));
  }, [restoreEntry, workspaceId]);

  const handleHistoryForward = useCallback(() => {
    if (!workspaceId) return;
    restoreEntry(useSapStore.getState().navigateHistoryForward(workspaceId));
  }, [restoreEntry, workspaceId]);

  useNavigationHistoryShortcuts({
    enabled: Boolean(visible && workspaceId),
    canBack: canNavigateBack,
    canForward: canNavigateForward,
    onBack: handleHistoryBack,
    onForward: handleHistoryForward,
  });

  const isInitialContextLoading = Boolean(
    workspaceId && slice?.loadingContext && !slice.workspace && !slice.attachable,
  );
  const showPanelContextSkeleton = useDelayedLoading(isInitialContextLoading);

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground" hidden={!visible}>
        <SapEmptyState compact title="Каталог не выбран" />
      </div>
    );
  }

  const surface = slice?.activeSurface ?? "worktree";
  const nav: SapLaneNavigation = {
    openDiff(payload) {
      useSapStore.getState().openDiff(workspaceId, payload);
    },
    openInspector(document) {
      useSapStore.getState().openInspector(workspaceId, document);
    },
    closeInspector() {
      useSapStore.getState().closeInspector(workspaceId);
    },
    openTable(document) {
      useSapStore.getState().openTable(workspaceId, document);
    },
    closeTable() {
      useSapStore.getState().closeTable(workspaceId);
    },
    goBack() {
      useSapStore.getState().goBack(workspaceId);
    },
    canGoBack,
    backLabel: backLabel ?? undefined,
    navigateHistoryBack: handleHistoryBack,
    navigateHistoryForward: handleHistoryForward,
    canNavigateBack,
    canNavigateForward,
    backHistoryLabel: backHistoryLabel ?? undefined,
    forwardHistoryLabel: forwardHistoryLabel ?? undefined,
    recordNavigationEntry(entry) {
      useSapStore.getState().pushNavigationHistory(workspaceId, entry);
    },
    updateNavigationScroll(scrollTop) {
      useSapStore.getState().updateNavigationScroll(workspaceId, scrollTop);
    },
    openHistory(target) {
      useSapStore.getState().setHistoryTarget(workspaceId, target);
    },
    openDumpsList(opts) {
      useSapStore.getState().openDumpsList(workspaceId, opts);
    },
    openDump(target) {
      useSapStore.getState().openDump(workspaceId, target);
    },
    openAtc(target) {
      useSapStore.getState().openAtc(workspaceId, target);
    },
    openTransport(target) {
      useSapStore.getState().openTransport(workspaceId, target);
    },
    ...(onOpenSapPr ? { openSapPr: onOpenSapPr } : {}),
    closeSapView(viewKey) {
      useSapStore.getState().closeSapView(workspaceId, viewKey);
    },
    openObjectDefinition(target) {
      const code = objectTypeCode(target.type);
      if (code === "CLAS" || code === "INTF") {
        useSapStore.getState().openInspector(workspaceId, {
          viewKind: "class",
          objectType: code,
          objectName: target.name,
          ...(target.profileId ? { profileId: target.profileId } : {}),
        });
        return;
      }
      if (SUPPORTED_DDIC_DEFINITION_TYPES.has(code)) {
        useSapStore
          .getState()
          .openDdicDefinition(
            workspaceId,
            { type: code, name: target.name },
            target.profileId !== undefined ? { profileId: target.profileId } : undefined,
          );
        return;
      }
      useSapStore.getState().navigateRepository(workspaceId, { inspectObject: target });
    },
    openWorktreeTab(tab, filterObject, opts) {
      useSapStore.getState().navigateWorktreeTab(workspaceId, tab, filterObject, opts);
    },
    openOperations(tab) {
      useSapStore.getState().navigateOperations(workspaceId, tab);
    },
    openRepository(initialQuery) {
      useSapStore
        .getState()
        .navigateRepository(workspaceId, initialQuery !== undefined ? { query: initialQuery } : {});
    },
    openLocalFile(relativePath, line) {
      openLocalFileDeduplicated(relativePath, line);
    },
    openSettings(opts) {
      onNavigateSettings?.(opts);
    },
    insertChatReference(text) {
      onInsertChatText?.(text);
    },
    ...(onSendChatMessage ? { sendChatMessage: onSendChatMessage } : {}),
    ...(onDispatchAgentAction ? { dispatchAgentAction: onDispatchAgentAction } : {}),
    ...(resolveCollisionThread ? { resolveCollisionThread } : {}),
    ...(onOpenThread ? { openThread: onOpenThread } : {}),
    notify(notification) {
      onNotifyRef.current?.(notification);
    },
    requestMaximize(maximized) {
      onRequestMaximize?.(maximized);
    },
    async refreshShellMetrics() {
      await useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
        workspaceRoot,
        projectId: projectId ?? undefined,
        threadId,
      });
    },
  };

  const workspace = slice?.workspace ?? null;
  const attachable = slice?.attachable ?? null;
  const fallbackView =
    !hostHandlesViews && slice?.lastOpenedViewKey
      ? (slice.openViews[slice.lastOpenedViewKey] ?? null)
      : null;
  const tabs = mainPanelTabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    ...(tab.id === "pending" && pending > 0
      ? { badge: pending, badgeTone: "warning" as const }
      : {}),
    ...(tab.id === "confirmed" && confirmedCount > 0 ? { badge: confirmedCount } : {}),
  }));
  const activeTopTab =
    surface === "worktree" ? normalizeWorktreeTab(slice?.worktreeTab ?? "pending") : "";

  const activeBridgeHealth = healthKey && bridgeHealth.key === healthKey ? bridgeHealth : null;
  const effectiveHealth: "checking" | "ok" | "degraded" | "error" = slice?.contextError
    ? "error"
    : !workspace
      ? "checking"
      : (activeBridgeHealth?.status ?? "checking");
  const healthDotClass =
    effectiveHealth === "ok"
      ? "bg-success"
      : effectiveHealth === "degraded"
        ? "bg-warning"
        : effectiveHealth === "error"
          ? "bg-error"
          : "bg-muted-foreground/50";
  const healthTooltip = slice?.contextError
    ? `SAP недоступен: ${slice.contextError}. Нажмите для настроек подключения.`
    : workspace
      ? effectiveHealth === "ok"
        ? `${targetTitle(workspace.profile)} · SAP и Bridge доступны (${activeBridgeHealth?.available ?? 0}/${activeBridgeHealth?.total ?? 0}). Нажмите для диагностики Bridge.`
        : effectiveHealth === "degraded"
          ? `${targetTitle(workspace.profile)} · Bridge: ${activeBridgeHealth?.available ?? 0}/${activeBridgeHealth?.total ?? 0} модулей. Нажмите для диагностики Bridge.`
          : effectiveHealth === "error"
            ? `${targetTitle(workspace.profile)} · ${activeBridgeHealth?.error ?? "Ошибка проверки SAP Bridge"}. Нажмите для диагностики подключения.`
            : `${targetTitle(workspace.profile)} · Проверка SAP Bridge… Нажмите для диагностики.`
      : "Настройки подключения SAP";
  const openHealthDiagnostics = () => {
    if (workspace && !slice?.contextError) {
      useSapStore.getState().navigateOperations(workspaceId, "bridge");
      return;
    }
    onNavigateSettings?.(workspace ? { profileId: workspace.profile.id } : undefined);
  };

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      hidden={!visible}
    >
      <header
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "@container/sap-header justify-between gap-1.5")}
        data-surface-subheader
      >
        <SapTabs
          ariaLabel="Разделы SAP"
          className="min-w-0"
          items={tabs}
          onValueChange={(id) => {
            useSapStore.getState().navigateWorktreeTab(workspaceId, id as SapPanelTab);
          }}
          size="sm"
          value={activeTopTab}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <SapTooltip label="Поиск и инспекция объектов в репозитории SAP">
            <SapButton
              aria-label="Поиск и инспекция объектов в репозитории SAP"
              aria-pressed={surface === "repository"}
              className="px-1.5 @min-[560px]/sap-header:px-2"
              data-slot="sap-header-repository-button"
              onClick={() => useSapStore.getState().navigateRepository(workspaceId)}
              size="xs"
              variant={surface === "repository" ? "secondary" : "ghost"}
            >
              <SearchIcon aria-hidden className="size-3.5" />
              <span className="hidden @min-[560px]/sap-header:inline">Поиск</span>
            </SapButton>
          </SapTooltip>
          {workspace ? (
            <SapTooltip label="Открыть свежие дампы ST22 текущего пользователя">
              <SapButton
                aria-label="Открыть свежие дампы ST22 текущего пользователя"
                className="px-1.5 @min-[560px]/sap-header:px-2"
                data-slot="sap-header-dumps-button"
                onClick={() => nav.openDumpsList?.()}
                size="xs"
                variant="ghost"
              >
                <BugIcon aria-hidden className="size-3.5" />
                <span className="hidden @min-[560px]/sap-header:inline">Дампы</span>
              </SapButton>
            </SapTooltip>
          ) : null}
          {workspace ? (
            <SapTooltip label={healthTooltip}>
              <button
                aria-label={healthTooltip}
                className="inline-flex shrink-0 cursor-pointer items-center rounded-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-health={effectiveHealth}
                data-slot="sap-health-indicator"
                onClick={openHealthDiagnostics}
                type="button"
              >
                <SapTargetBadge
                  emphasizePrd
                  profile={workspace.profile}
                  statusDotClassName={healthDotClass}
                />
              </button>
            </SapTooltip>
          ) : slice?.contextError ? (
            <SapTooltip label={healthTooltip}>
              <button
                aria-label={healthTooltip}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-health="error"
                data-slot="sap-health-indicator"
                onClick={openHealthDiagnostics}
                type="button"
              >
                <SapBadge size="sm" variant="error">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-error" />
                  Нет связи
                </SapBadge>
              </button>
            </SapTooltip>
          ) : null}
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить SAP"
            onClick={reload}
            pending={Boolean(slice?.loadingContext)}
            size="icon-xs"
          />
          <SapIconButton
            icon={SettingsIcon}
            label="Настройки SAP"
            onClick={() => onNavigateSettings?.()}
            size="icon-xs"
          />
        </div>
      </header>

      {slice?.contextError ? (
        <div className="shrink-0 px-2 pt-2">
          <SapAlert
            action={
              <SapButton
                onClick={reload}
                pending={Boolean(slice?.loadingContext)}
                pendingLabel="Обновляем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            size="compact"
            title="Маршрут SAP недоступен"
            tone="warning"
          >
            {slice.contextError}
          </SapAlert>
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          className={
            surface === "worktree" && !fallbackView
              ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
          hidden={surface !== "worktree" || Boolean(fallbackView)}
        >
          {isInitialContextLoading ? (
            showPanelContextSkeleton ? (
              <SapTreeListSkeleton className="p-3" count={6} label="Загрузка рабочей области SAP" />
            ) : null
          ) : (
            <SapWorktreePane
              activeTab={slice?.worktreeTab ?? "pending"}
              attachable={attachable}
              client={client}
              key={workspaceId}
              nav={nav}
              objectFilter={slice?.worktreeObjectFilter ?? ""}
              onOnlyChangedChange={(value) =>
                useSapStore.getState().setWorktreeOnlyChanged(workspaceId, value)
              }
              onlyChanged={slice?.worktreeOnlyChanged ?? false}
              refreshNonce={healthNonce}
              visible={visible && surface === "worktree" && !fallbackView}
              workspace={workspace}
              workspaceId={workspaceId}
            />
          )}
        </div>
        {fallbackView ? (
          <SapViewSurfacePane
            client={client}
            nav={nav}
            view={fallbackView}
            viewKey={fallbackView.viewKey}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "diff" ? (
          <SapDiffPane
            backLabel={backLabel ?? undefined}
            client={client}
            fallback={slice?.diffFallback ?? null}
            key={workspaceId}
            nav={nav}
            onBack={() => useSapStore.getState().goBack(workspaceId)}
            onDecisionSettled={reload}
            payload={slice?.activeDiff ?? null}
            visible={visible}
            workspaceId={workspaceId}
          />
        ) : surface === "operations" ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div
              className={cn(SAP_SURFACE_SUBHEADER_CLASS, "overflow-hidden")}
              data-surface-subheader
            >
              <SapButton
                className="max-w-44 shrink-0 px-2"
                onClick={() => useSapStore.getState().goBack(workspaceId)}
                size="xs"
                variant="ghost"
              >
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                <span className="truncate">{backLabel || "Назад"}</span>
              </SapButton>
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
              <span className="min-w-0 truncate font-medium text-foreground text-xs">
                Инструменты SAP
              </span>
            </div>
            <SapOperationsPane
              attachable={attachable}
              client={client}
              initialTab={slice?.operationsInitialTab}
              key={workspaceId}
              nav={nav}
              visible={visible}
              workspace={workspace}
              workspaceId={workspaceId}
            />
          </div>
        ) : surface === "repository" ? (
          <SapRepositoryPane
            attachable={attachable}
            client={client}
            initialQuery={slice?.repositoryInitialQuery}
            inspectObject={slice?.inspectObjectTarget}
            key={workspaceId}
            nav={nav}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
    </div>
  );
}
