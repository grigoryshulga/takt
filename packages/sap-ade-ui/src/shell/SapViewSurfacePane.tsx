import { useEffect, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import {
  parseSapViewKey,
  restoreSapViewFromDescriptor,
  type SapOpenedView,
} from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapDumpPane, SapDumpsListPane, SapInspectorPane } from "../inspector/index";
import { ObjectHistoryPane } from "../repository/index";
import { SapTablePane } from "../table/index";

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
  if (view.kind === "inspector") {
    const doc = view.document;
    if (doc.viewKind === "class") return doc.overview === undefined;
    if (doc.viewKind === "whereUsed") return doc.whereUsed === undefined;
    if (doc.viewKind === "fm") return doc.diagnostics === undefined && doc.fm === undefined;
  }
  return false;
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
  const [retryNonce, setRetryNonce] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the right-panel host to drop malformed or unrecoverable sap-view surface keys
  useEffect(() => {
    if (descriptor === null) {
      onInvalidViewKey?.(viewKey);
    }
  }, [descriptor, onInvalidViewKey, viewKey]);

  const attemptKey =
    descriptor && workspaceId ? `${workspaceId}:${descriptor.viewKey}:${retryNonce}` : "";
  const restoreError =
    attemptKey && restoreErrorState?.key === attemptKey ? restoreErrorState.message : null;
  const needsHydration = viewNeedsHydration(resolvedView) && hydratedKey !== attemptKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates persisted or shell-only sap-view tabs when their payload has not been loaded yet
  useEffect(() => {
    if (!descriptor || !workspaceId || !needsHydration) return;
    const controller = new AbortController();
    const currentAttemptKey = `${workspaceId}:${descriptor.viewKey}:${retryNonce}`;
    void restoreSapViewFromDescriptor(client, workspaceId, descriptor, controller.signal)
      .then((input) => {
        if (controller.signal.aborted) return;
        useSapStore.getState().openSapView(workspaceId, input, { silent: true });
        setHydratedKey(currentAttemptKey);
        setRestoreErrorState((prev) => (prev?.key === currentAttemptKey ? null : prev));
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setRestoreErrorState({
          key: currentAttemptKey,
          message:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось восстановить представление SAP.",
        });
      });
    return () => controller.abort();
  }, [client, descriptor, needsHydration, retryNonce, workspaceId]);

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

  if (resolvedView === null || needsHydration) {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-col gap-3 bg-background p-3.5 text-foreground"
        data-sap-view-key={descriptor.viewKey}
        data-slot="sap-view-surface"
        hidden={!visible}
      >
        {restoreError ? (
          <SapAlert
            action={
              <SapButton
                onClick={() => setRetryNonce((value) => value + 1)}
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
          <SapSkeleton className="h-3 w-48" label="Загружаем представление SAP" />
        )}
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
