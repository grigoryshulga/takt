import { ArrowLeftIcon, LoaderCircleIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadDiffSnapshotPayload, type SapConnectionConfig } from "../core/sapApiClient";
import type { SapLaneNavigation, SapUiNotification } from "../core/laneContracts";
import {
  bridgeStatusView,
  normalizeInspectorDocument,
  normalizeTableDocument,
  objectTypeCode,
  targetTitle,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type TableViewDocument,
} from "../core/models";
import {
  selectBackLabel,
  selectCanGoBack,
  selectPendingApprovalCount,
  selectWorkspaceSlice,
  useSapStore,
  type SapSurfaceMode,
} from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapModal } from "../core/ui/SapModal";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { SapDiffPane } from "../diff/index";
import { SapInspectorPane } from "../inspector/index";
import { SapOperationsPane } from "../operations/index";
import { ObjectHistoryPane, SapRepositoryPane } from "../repository/index";
import { SapTablePane } from "../table/index";
import { SapWorktreePane } from "../worktree/index";
import { useSapClient } from "./useSapClient";

interface SurfaceTab {
  readonly id: "worktree" | "repository";
  readonly label: string;
}

const surfaceTabs: readonly SurfaceTab[] = [
  { id: "worktree", label: "Worktree" },
  { id: "repository", label: "Репозиторий" },
];

function inspectorKindLabel(kind: InspectorViewDocument["viewKind"]): string {
  switch (kind) {
    case "class":
      return "Класс / интерфейс";
    case "whereUsed":
      return "Где используется";
    case "unit":
      return "ABAP Unit";
    case "fm":
      return "Функциональный модуль";
  }
}

export interface SapRightPanelProps {
  /** Canonical workspace id, for example `${environmentId}:${workspaceRoot}`; null when no worktree is open. */
  readonly workspaceId: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly threadId?: string | undefined;
  readonly connection: SapConnectionConfig;
  readonly visible: boolean;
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
  readonly onRequestMaximize?: ((maximized: boolean) => void) | undefined;
}

export function SapRightPanel({
  workspaceId,
  workspaceRoot,
  projectId,
  threadId,
  connection,
  visible,
  onOpenLocalFile,
  onOpenFile,
  onNavigateSettings,
  onNotify,
  onInsertChatText,
  onRequestMaximize,
}: SapRightPanelProps) {
  const client = useSapClient(connection);
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const pending = useSapStore((state) => selectPendingApprovalCount(state, workspaceId));
  const canGoBack = useSapStore((state) => selectCanGoBack(state, workspaceId));
  const backLabel = useSapStore((state) => selectBackLabel(state, workspaceId));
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

  const reload = (): Promise<void> => {
    if (!workspaceId) return Promise.resolve();
    setHealthNonce((current) => current + 1);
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
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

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
          if (event.viewKind === "inspector") {
            store.openInspector(
              workspaceId,
              normalizeInspectorDocument(
                document as Partial<InspectorViewDocument>,
                event.viewId || undefined,
              ),
            );
          } else {
            store.openTable(
              workspaceId,
              normalizeTableDocument(
                document as Partial<TableViewDocument>,
                event.viewId || undefined,
              ),
            );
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
          } else if (event.screen === "close") {
            store.setTaskCloseMode(workspaceId, "close");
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
  }, [client, openLocalFileDeduplicated, workspaceId, workspaceRoot, projectId, threadId]);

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
    openHistory(target) {
      useSapStore.getState().setHistoryTarget(workspaceId, target);
    },
    openObjectDefinition(target) {
      const code = objectTypeCode(target.type);
      if (code === "CLAS" || code === "INTF") {
        useSapStore.getState().openInspector(workspaceId, {
          viewKind: "class",
          objectType: code,
          objectName: target.name,
        });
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
    notify(notification) {
      onNotifyRef.current?.(notification);
    },
    requestMaximize(maximized) {
      onRequestMaximize?.(maximized);
    },
    setTaskCloseMode(mode) {
      useSapStore.getState().setTaskCloseMode(workspaceId, mode);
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
  const activeInspector = slice?.activeInspector ?? null;
  const activeTable = slice?.activeTable ?? null;
  const tabs = surfaceTabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    ...(tab.id === "worktree" && pending > 0
      ? { badge: pending, badgeTone: "warning" as const }
      : {}),
  }));
  const activeTopTab = surface === "worktree" || surface === "repository" ? surface : "";
  const inspectorTitle =
    activeInspector?.objectName?.trim() || activeInspector?.functionName?.trim() || "Инспектор SAP";
  const inspectorSubtitle = activeInspector
    ? [activeInspector.objectType, inspectorKindLabel(activeInspector.viewKind)]
        .filter(Boolean)
        .join(" · ") || undefined
    : undefined;
  const tableTitle = activeTable?.title?.trim() || activeTable?.tableName?.trim() || "Таблица SAP";
  const tableSubtitle = activeTable
    ? activeTable.description?.trim() ||
      (activeTable.title && activeTable.tableName && activeTable.title !== activeTable.tableName
        ? activeTable.tableName
        : undefined)
    : undefined;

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
        className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-border/60 border-b bg-background px-3.5 py-2"
        data-surface-subheader
      >
        <SapTabs
          ariaLabel="Разделы SAP"
          items={tabs}
          onValueChange={(id) => {
            const next = id as SapSurfaceMode;
            useSapStore.getState().setSurface(workspaceId, next);
          }}
          size="sm"
          value={activeTopTab}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {workspace ? (
            <SapTooltip label={healthTooltip}>
              <button
                aria-label={healthTooltip}
                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-health={effectiveHealth}
                data-slot="sap-health-indicator"
                onClick={openHealthDiagnostics}
                type="button"
              >
                <span aria-hidden className={`size-2 shrink-0 rounded-full ${healthDotClass}`} />
                <SapTargetBadge emphasizePrd profile={workspace.profile} />
              </button>
            </SapTooltip>
          ) : slice?.contextError ? (
            <SapTooltip label={healthTooltip}>
              <button
                aria-label={healthTooltip}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-health="error"
                data-slot="sap-health-indicator"
                onClick={openHealthDiagnostics}
                type="button"
              >
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-error" />
                <SapBadge size="sm" variant="error">
                  Нет связи
                </SapBadge>
              </button>
            </SapTooltip>
          ) : null}
          {slice?.loadingContext ? (
            <LoaderCircleIcon
              aria-label="Загрузка SAP"
              className="size-3.5 shrink-0 animate-spin text-muted-foreground"
            />
          ) : null}
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить SAP"
            onClick={reload}
            size="icon-sm"
          />
          <SapIconButton
            icon={SettingsIcon}
            label="Настройки SAP"
            onClick={() => onNavigateSettings?.()}
            size="icon-sm"
          />
        </div>
      </header>

      {slice?.contextError ? (
        <div className="shrink-0 px-2 pt-2">
          <SapAlert
            action={
              <SapButton onClick={reload} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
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
            surface === "worktree"
              ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
          hidden={surface !== "worktree"}
        >
          <SapWorktreePane
            activeTab={slice?.worktreeTab ?? "objects"}
            attachable={attachable}
            client={client}
            key={workspaceId}
            nav={nav}
            objectFilter={slice?.worktreeObjectFilter ?? ""}
            onOnlyChangedChange={(value) =>
              useSapStore.getState().setWorktreeOnlyChanged(workspaceId, value)
            }
            onlyChanged={slice?.worktreeOnlyChanged ?? false}
            taskCloseMode={slice?.taskCloseMode ?? null}
            visible={visible && surface === "worktree"}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        </div>
        {surface === "diff" ? (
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
        ) : surface === "history" ? (
          <ObjectHistoryPane
            backLabel={backLabel ?? undefined}
            client={client}
            key={workspaceId}
            nav={nav}
            onBack={() => useSapStore.getState().goBack(workspaceId)}
            profile={workspace?.profile}
            target={slice?.historyTarget ?? null}
            workspaceId={workspaceId}
          />
        ) : surface === "operations" ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div
              className="flex min-h-9 shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2.5 py-1.5"
              data-surface-subheader
            >
              <SapButton
                className="shrink-0 px-2"
                onClick={() => useSapStore.getState().goBack(workspaceId)}
                size="xs"
                variant="ghost"
              >
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                <span>{backLabel || "Назад"}</span>
              </SapButton>
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
              <span className="truncate font-medium text-foreground text-xs">Инструменты SAP</span>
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

      <SapModal
        flushBody
        maxWidth="2xl"
        onOpenChange={(open) => {
          if (!open) useSapStore.getState().closeInspector(workspaceId);
        }}
        open={activeInspector !== null}
        subtitle={inspectorSubtitle}
        title={inspectorTitle}
      >
        <SapInspectorPane
          client={client}
          document={activeInspector}
          key={workspaceId}
          nav={nav}
          visible={visible && activeInspector !== null}
          workspaceId={workspaceId}
        />
      </SapModal>

      <SapModal
        flushBody
        maxWidth="2xl"
        onOpenChange={(open) => {
          if (!open) useSapStore.getState().closeTable(workspaceId);
        }}
        open={activeTable !== null}
        subtitle={tableSubtitle}
        title={tableTitle}
      >
        <SapTablePane
          client={client}
          document={activeTable}
          key={workspaceId}
          nav={nav}
          visible={visible && activeTable !== null}
          workspace={workspace}
          workspaceId={workspaceId}
        />
      </SapModal>
    </div>
  );
}
