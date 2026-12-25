import { Loader2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import {
  hydrateSapViewDescriptor,
  parseSapViewKey,
  type SapOpenedView,
  type SapViewDescriptor,
} from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import { AtcChecksPane } from "../atc/index";
import { SapDataExplorer } from "../dataset/index";
import { SapDumpPane, SapDumpsListPane, SapInspectorPane } from "../inspector/index";
import { ObjectDefinitionView, ObjectHistoryPane } from "../repository/index";
import { SapTablePane } from "../table/index";
import { TransportDetailPane } from "../worktree/TransportDetailPane";

export interface SapViewSurfacePaneProps {
  readonly workspaceId: string | null;
  readonly workspace?: Workspace | null | undefined;
  readonly viewKey: string;
  readonly view?: SapOpenedView | null | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly visible?: boolean | undefined;
  readonly onInvalidViewKey?: ((viewKey: string) => void) | undefined;
}

function viewNeedsHydration(view: SapOpenedView | null): boolean {
  if (view === null) return true;
  if (view.kind === "ddic") return false;
  if (view.kind === "inspector") {
    const doc = view.document;
    if (doc.viewKind === "class") return doc.overview === undefined;
    if (doc.viewKind === "whereUsed") return doc.whereUsed === undefined;
    if (doc.viewKind === "fm") return doc.diagnostics === undefined && doc.fm === undefined;
  }
  return false;
}

function descriptorObjectType(descriptor: SapViewDescriptor): string | null {
  switch (descriptor.kind) {
    case "class":
    case "history":
    case "unit":
    case "fm":
    case "ddic":
      return descriptor.objectType;
    case "whereUsed":
      return descriptor.objectType ?? null;
    case "table":
    case "dataset":
      return "TABL";
    case "dumpsList":
    case "dump":
    case "transport":
      return null;
    case "atc":
      return descriptor.scopeKind === "package"
        ? "DEVC"
        : descriptor.scopeKind === "object"
          ? (descriptor.objectType ?? "CLAS")
          : null;
  }
}

function hydrationStatusMessage(descriptor: SapViewDescriptor): string {
  switch (descriptor.kind) {
    case "whereUsed":
      return `Ищем использования ${descriptor.objectName} в SAP…`;
    case "class":
      return `Загружаем структуру ${descriptor.objectName} из SAP…`;
    case "table":
      return `Загружаем таблицу ${descriptor.tableName} из SAP…`;
    case "atc":
      return `Загружаем ATC проверки для ${descriptor.trkorr ?? descriptor.packageName ?? descriptor.objectName ?? "SAP"}…`;
    case "transport":
      return `Загружаем CTS-запрос ${descriptor.trkorr}…`;
    case "ddic":
      return `Загружаем определение ${descriptor.objectName} из SAP…`;
    case "dataset":
      return "Загружаем выборку данных SAP…";
    default:
      return "Загружаем представление SAP…";
  }
}

export function SapViewSurfacePane({
  workspaceId,
  workspace,
  viewKey,
  view: explicitView,
  client,
  nav,
  visible = true,
  onInvalidViewKey,
}: SapViewSurfacePaneProps) {
  const descriptor = parseSapViewKey(viewKey);
  const canonicalKey = descriptor?.viewKey ?? "";
  const storedView = useSapStore((state) => {
    if (!canonicalKey) return null;
    const slice = selectWorkspaceSlice(state, workspaceId);
    return slice?.openViews[canonicalKey] ?? null;
  });
  const sliceWorkspace = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.workspace ?? null,
  );
  const liveSlice = readSapWorkspaceSlice(workspaceId);
  const resolvedWorkspace =
    workspace !== undefined ? workspace : (sliceWorkspace ?? liveSlice?.workspace ?? null);
  const resolvedView =
    explicitView ??
    storedView ??
    (canonicalKey ? (liveSlice?.openViews[canonicalKey] ?? null) : null);

  const [restoreErrorState, setRestoreErrorState] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);
  const [hydratedKey, setHydratedKey] = useState("");
  const [retryState, setRetryState] = useState<{
    readonly key: string;
    readonly nonce: number;
  }>({ key: "", nonce: 0 });

  const isInvalidKey = descriptor === null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the right-panel host to drop malformed or unrecoverable sap-view surface keys
  useEffect(() => {
    if (isInvalidKey) {
      onInvalidViewKey?.(viewKey);
    }
  }, [isInvalidKey, onInvalidViewKey, viewKey]);

  const viewScopeKey = canonicalKey && workspaceId ? `${workspaceId}:${canonicalKey}` : "";
  const retryNonce = viewScopeKey && retryState.key === viewScopeKey ? retryState.nonce : 0;
  const attemptKey = viewScopeKey ? `${viewScopeKey}:${retryNonce}` : "";
  const restoreError =
    attemptKey && restoreErrorState?.key === attemptKey ? restoreErrorState.message : null;
  const needsHydration =
    descriptor?.kind !== "dataset" &&
    viewNeedsHydration(resolvedView) &&
    hydratedKey !== attemptKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates persisted or shell-only sap-view tabs when their payload has not been loaded yet
  useEffect(() => {
    if (!canonicalKey || !workspaceId || !needsHydration) return;
    const parsed = parseSapViewKey(canonicalKey);
    if (!parsed || parsed.kind === "dataset") return;
    let active = true;
    const currentAttemptKey = `${workspaceId}:${canonicalKey}:${retryNonce}`;
    void hydrateSapViewDescriptor(client, workspaceId, parsed)
      .then((input) => {
        if (
          active ||
          useSapStore.getState().byWorkspaceId[workspaceId]?.openViews[canonicalKey] !== undefined
        ) {
          useSapStore.getState().openSapView(workspaceId, input, { silent: true });
        }
        if (!active) return;
        setHydratedKey(currentAttemptKey);
        setRestoreErrorState((prev) => (prev?.key === currentAttemptKey ? null : prev));
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setRestoreErrorState({
          key: currentAttemptKey,
          message:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось восстановить представление SAP.",
        });
      });
    return () => {
      active = false;
    };
  }, [canonicalKey, client, needsHydration, retryNonce, workspaceId]);

  if (descriptor === null) {
    return null;
  }

  if (!workspaceId) {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
        data-sap-view-key={descriptor.viewKey}
        data-slot="sap-view-surface"
        hidden={!visible}
      >
        <SapEmptyState compact title="Каталог не выбран" />
      </div>
    );
  }

  if (descriptor.kind === "dataset") {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground"
        data-sap-view-key={descriptor.viewKey}
        data-slot="sap-view-surface"
        hidden={!visible}
      >
        <SapDataExplorer
          client={client}
          datasetId={descriptor.datasetId}
          key={`${workspaceId}|${descriptor.viewKey}`}
          surface="panel"
          workspaceId={workspaceId}
        />
      </div>
    );
  }

  if (resolvedView === null || needsHydration) {
    const objectType = descriptorObjectType(descriptor);
    const statusMessage = hydrationStatusMessage(descriptor);
    const showHistoryControls = Boolean(nav.navigateHistoryBack && nav.navigateHistoryForward);
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
        data-sap-view-key={descriptor.viewKey}
        data-slot="sap-view-surface"
        hidden={!visible}
      >
        <div className={cn(SAP_SURFACE_SUBHEADER_CLASS, "min-w-0")} data-surface-subheader>
          {showHistoryControls ? (
            <>
              <SapNavigationHistoryControls
                backLabel={nav.backHistoryLabel}
                canBack={Boolean(nav.canNavigateBack)}
                canForward={Boolean(nav.canNavigateForward)}
                forwardLabel={nav.forwardHistoryLabel}
                onBack={() => nav.navigateHistoryBack?.()}
                onForward={() => nav.navigateHistoryForward?.()}
              />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : null}
          <SapObjectIcon type={objectType ?? ""} />
          {objectType ? (
            <SapBadge size="sm" variant="outline">
              {objectType}
            </SapBadge>
          ) : null}
          <span className="min-w-0 truncate font-medium text-foreground text-xs">
            {descriptor.title}
          </span>
          {resolvedWorkspace?.profile ? (
            <SapTargetBadge profile={resolvedWorkspace.profile} />
          ) : null}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3.5">
          {restoreError ? (
            <SapAlert
              action={
                <SapButton
                  onClick={() =>
                    setRetryState((prev) => ({
                      key: viewScopeKey,
                      nonce: prev.key === viewScopeKey ? prev.nonce + 1 : 1,
                    }))
                  }
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              title="Не удалось загрузить представление SAP"
              tone="danger"
            >
              {restoreError}
            </SapAlert>
          ) : (
            <>
              <div
                className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs"
                role="status"
              >
                <Loader2Icon
                  aria-hidden
                  className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                />
                <span className="min-w-0 truncate">{statusMessage}</span>
              </div>
              <SapSkeleton className="h-3 w-48" />
              <SapSkeleton className="h-16 w-full" shape="card" />
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground"
      data-sap-view-key={resolvedView.viewKey}
      data-slot="sap-view-surface"
      hidden={!visible}
    >
      {resolvedView.kind === "inspector" ? (
        <SapInspectorPane
          client={client}
          document={resolvedView.document}
          hideTitle
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          profile={resolvedWorkspace?.profile}
          visible={visible}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "table" ? (
        <SapTablePane
          client={client}
          document={resolvedView.document}
          hideTitle
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          visible={visible}
          workspace={resolvedWorkspace}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "dumpsList" ? (
        <SapDumpsListPane
          client={client}
          initialDate={resolvedView.date}
          initialProgram={resolvedView.program}
          initialUser={resolvedView.user}
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          profile={resolvedWorkspace?.profile}
          profileId={resolvedView.profileId}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "dump" ? (
        <SapDumpPane
          client={client}
          date={resolvedView.date}
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          profile={resolvedWorkspace?.profile}
          profileId={resolvedView.profileId}
          runtimeError={resolvedView.runtimeError}
          time={resolvedView.time}
          user={resolvedView.user}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "atc" ? (
        <AtcChecksPane
          autoRun={resolvedView.autoRun ?? true}
          client={client}
          initialResult={resolvedView.initialResult}
          initialVariant={resolvedView.variant}
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          objectName={resolvedView.objectName}
          objectType={resolvedView.objectType}
          packageName={resolvedView.packageName}
          profile={resolvedWorkspace?.profile}
          profileId={resolvedView.profileId}
          scopeKind={resolvedView.scopeKind}
          trkorr={resolvedView.trkorr}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "transport" ? (
        <TransportDetailPane
          client={client}
          initialInspect={resolvedView.initialInspect}
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          profileId={resolvedView.profileId}
          trkorr={resolvedView.trkorr}
          viewKey={resolvedView.viewKey}
          workspace={resolvedWorkspace}
          workspaceId={workspaceId}
        />
      ) : resolvedView.kind === "ddic" ? (
        <ObjectDefinitionView
          client={client}
          initialDetails={resolvedView.initialDetails}
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          onClose={() => nav.closeSapView?.(resolvedView.viewKey)}
          onNavigateObject={(next) =>
            nav.openObjectDefinition({
              ...next,
              ...(resolvedView.profileId ? { profileId: resolvedView.profileId } : {}),
            })
          }
          onOpenTable={(tableName) =>
            nav.openTable({
              tableName,
              ...(resolvedView.profileId ? { profileId: resolvedView.profileId } : {}),
            })
          }
          profile={
            !resolvedView.profileId || resolvedView.profileId === resolvedWorkspace?.profile.id
              ? resolvedWorkspace?.profile
              : undefined
          }
          profileId={resolvedView.profileId}
          target={resolvedView.target}
          workspaceId={workspaceId}
        />
      ) : (
        <ObjectHistoryPane
          client={client}
          hideTitle
          key={`${workspaceId}|${resolvedView.viewKey}|${resolvedView.revision}`}
          nav={nav}
          profile={resolvedWorkspace?.profile}
          target={resolvedView.target}
          workspaceId={workspaceId}
        />
      )}
    </div>
  );
}
