import { RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapInspectorPaneProps } from "../core/laneContracts";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapApiClient } from "../core/sapApiClient";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import type { SapRepositoryOpenSourceRequest, SapViewOpenSourceRequest } from "../core/sapRpcTypes";
import {
  formatSapLandscapeError,
  normalizeInspectorDocument,
  objectTypeCode,
  type ClassPoolPart,
  type InspectorViewDocument,
  type SapEnvironment,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapEnvSwitcher, useLandscapeEnvironments } from "../core/ui/SapEnvSwitcher";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { describeInspectorView } from "../core/sapViews";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import { AbapUnitPane } from "./AbapUnitPane";
import { ClassOverviewPane } from "./ClassOverviewPane";
import { FmDiagnosticsPane } from "./FmDiagnosticsPane";
import { Sm12LockBadge } from "./Sm12LockBadge";
import { WhereUsedPane } from "./WhereUsedPane";

export type InspectorOpenSourceTarget =
  | string
  | {
      readonly method?: string | undefined;
      readonly part?: ClassPoolPart | undefined;
      readonly line?: number | undefined;
    };

export async function requestInspectorOpenSource(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly viewId?: string | undefined;
    readonly profileId?: string | undefined;
    readonly targetEnv?: SapEnvironment | undefined;
    readonly object: { readonly type: string; readonly name: string };
    readonly method?: string | undefined;
    readonly part?: ClassPoolPart | undefined;
    readonly signal: AbortSignal;
  },
): Promise<{ readonly path?: string | undefined } | null> {
  const send = async (includePart: boolean) => {
    const partField = includePart && input.part ? { part: input.part } : {};
    const targetEnvField =
      input.targetEnv && input.targetEnv !== "DEV" ? { targetEnv: input.targetEnv } : {};
    if (input.viewId && !input.profileId && !targetEnvField.targetEnv) {
      const payload: SapViewOpenSourceRequest & { readonly part?: ClassPoolPart } = {
        viewId: input.viewId,
        object: input.object,
        ...(input.method ? { method: input.method } : {}),
        ...partField,
      };
      return (await client.request("sap.view.openSource", payload, {
        signal: input.signal,
        timeoutMs: 75_000,
        caller: {
          surface: "editor",
          contributionId: "sap-inspect",
          workspaceId: input.workspaceId,
        },
      })) as { readonly path?: string | undefined } | null;
    }
    const payload: SapRepositoryOpenSourceRequest & { readonly part?: ClassPoolPart } = {
      workspaceId: input.workspaceId,
      object: input.object,
      ...(input.method ? { method: input.method } : {}),
      ...(input.profileId ? { profileId: input.profileId } : {}),
      ...targetEnvField,
      ...partField,
    };
    return (await client.request("sap.repository.openSource", payload, {
      signal: input.signal,
      timeoutMs: 75_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
    })) as { readonly path?: string | undefined } | null;
  };

  if (!input.part) {
    return send(false);
  }
  try {
    return await send(true);
  } catch (error) {
    if (input.signal.aborted) throw error;
    return send(false);
  }
}

export function inspectorBreadcrumbLabel(doc: InspectorViewDocument): string {
  const name = (doc.objectName ?? doc.functionName ?? "").trim();
  if (doc.viewKind === "unit") return name ? `${name} · Unit` : "ABAP Unit";
  if (doc.viewKind === "whereUsed") return name ? `${name} · Где исп.` : "Где используется";
  return name || viewKindLabels[doc.viewKind] || doc.viewKind;
}

const viewKindLabels: Readonly<Record<string, string>> = {
  class: "Структура",
  whereUsed: "Где используется",
  unit: "ABAP Unit",
  fm: "SE37",
};

function documentKey(document: InspectorViewDocument): string {
  return (
    document.viewId ??
    `${document.viewKind}:${document.objectType ?? ""}:${document.objectName ?? ""}:${document.functionName ?? ""}:${document.profileId ?? ""}`
  );
}

export function SapInspectorPane(props: SapInspectorPaneProps) {
  const { document } = props;
  if (!document) {
    return <SapEmptyState compact title="Инспектор SAP" />;
  }
  const normalized = normalizeInspectorDocument(document);
  return (
    <InspectorSession
      key={`${props.workspaceId}|${documentKey(normalized)}`}
      {...props}
      document={normalized}
    />
  );
}

function InspectorSession({
  workspaceId,
  document,
  profile,
  hideTitle = false,
  client,
  nav,
}: SapInspectorPaneProps & { readonly document: InspectorViewDocument }) {
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const landscapeEnvs = useLandscapeEnvironments(client, slice?.workspace?.profile ?? null);
  const objectType = objectTypeCode(
    document.objectType ?? (document.viewKind === "fm" ? "FUNC" : "CLAS"),
  );
  const objectName = (document.objectName ?? document.functionName ?? "").trim();
  const [targetEnv, setTargetEnv] = useState<SapEnvironment>("DEV");
  const [busy, setBusy] = useState(false);
  const errorBanner = useScopedBanner(`${workspaceId}\0${objectType}\0${objectName}\0${targetEnv}`);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const [reloadToken, setReloadToken] = useState(0);
  const requestController = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP inspector source open when the pane unmounts
  useEffect(
    () => () => {
      requestController.current?.abort();
      requestController.current = null;
    },
    [],
  );

  const trackRequest = () => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    return controller;
  };

  const profileCarry = document.profileId
    ? {
        profileId: document.profileId,
        ...(document.system ? { system: document.system } : {}),
        ...(document.client ? { client: document.client } : {}),
        ...(document.profileLabel ? { profileLabel: document.profileLabel } : {}),
      }
    : {};
  const effectiveProfile =
    document.system && document.client
      ? {
          system: document.system,
          client: document.client,
          ...(document.profileLabel ? { label: document.profileLabel } : {}),
        }
      : profile;

  const openSource = async (target?: InspectorOpenSourceTarget) => {
    if (busy || requestController.current !== null || !objectName) return;
    const method = typeof target === "string" ? target : target?.method;
    const part = typeof target === "object" ? target?.part : undefined;
    const line = typeof target === "object" ? target?.line : undefined;
    const controller = trackRequest();
    setBusy(true);
    setError("");
    try {
      const object = { type: objectType, name: objectName };
      if (line !== undefined && !document.profileId && targetEnv === "DEV") {
        try {
          const local = await client.request(
            "sap.openLocal",
            { workspaceId, object },
            {
              signal: controller.signal,
              timeoutMs: 30_000,
              caller: { surface: "panel", contributionId: "sap", workspaceId },
            },
          );
          if (controller.signal.aborted) return;
          if (local?.path) {
            nav.openLocalFile(local.path, line);
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      const result = await requestInspectorOpenSource(client, {
        workspaceId,
        viewId: document.viewId,
        profileId: document.profileId,
        targetEnv,
        object,
        method,
        part,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result?.path) {
        nav.openLocalFile(result.path, line);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = formatSapLandscapeError(cause, targetEnv, "Не удалось открыть исходник SAP.");
      if (nav.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setError(message);
      }
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
        setBusy(false);
      }
    }
  };

  const navigateObject = (type: "CLAS" | "INTF", name: string) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    nav.openInspector({
      viewKind: "class",
      objectType: type,
      objectName: cleanName,
      ...profileCarry,
    });
  };

  const openClassOverview = () => {
    if (!objectName) return;
    nav.openInspector({
      viewKind: "class",
      objectType,
      objectName,
      ...profileCarry,
    });
  };

  const openWhereUsed = () => {
    if (!objectName) return;
    nav.openInspector({
      viewKind: "whereUsed",
      objectType,
      objectName,
      ...profileCarry,
    });
  };

  const openUnit = () => {
    if (!objectName) return;
    nav.openInspector({
      viewKind: "unit",
      objectType,
      objectName,
      ...profileCarry,
    });
  };

  const openHistory = () => {
    if (!objectName) return;
    nav.openHistory({ type: objectType, name: objectName });
  };

  const classView = document.viewKind === "class";
  const isClassLike = objectType === "CLAS" || objectType === "INTF";
  const viewKey = describeInspectorView(document)?.viewKey;
  const showHistoryControls = Boolean(nav.navigateHistoryBack && nav.navigateHistoryForward);

  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-inspector-pane"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "min-w-0 overflow-x-auto [scrollbar-width:none]",
        )}
        data-surface-subheader
      >
        <div className="flex shrink-0 items-center gap-1.5">
          {showHistoryControls ? (
            <>
              <SapNavigationHistoryControls
                backLabel={nav.backHistoryLabel}
                canBack={Boolean(nav.canNavigateBack)}
                canForward={Boolean(nav.canNavigateForward)}
                forwardLabel={nav.forwardHistoryLabel}
                onBack={() => nav.navigateHistoryBack?.()}
                onForward={() => nav.navigateHistoryForward?.()}
                showShortcutHint
              />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : null}
          <SapObjectIcon type={objectType} />
          <SapBadge size="sm" variant="outline">
            {objectType}
          </SapBadge>
          {hideTitle ? null : (
            <span className="max-w-40 truncate font-mono font-medium text-foreground text-xs">
              {objectName}
            </span>
          )}
          <span className="hidden truncate text-muted-foreground text-xs @[560px]:inline">
            {viewKindLabels[document.viewKind] ?? document.viewKind}
          </span>
          {effectiveProfile ? <SapTargetBadge profile={effectiveProfile} /> : null}
          {workspaceId && objectType && objectName ? (
            <Sm12LockBadge
              client={client}
              objectName={objectName}
              objectType={objectType}
              profileId={document.profileId}
              refreshToken={reloadToken}
              targetEnv={targetEnv}
              workspaceId={workspaceId}
            />
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {document.viewKind === "class" || document.viewKind === "whereUsed" ? (
            <SapEnvSwitcher
              ariaLabel="Контур чтения кода в инспекторе"
              capability="readSource"
              disabled={busy}
              environments={landscapeEnvs}
              onChange={(nextEnv) => {
                setError("");
                setTargetEnv(nextEnv);
                setReloadToken((token) => token + 1);
              }}
              value={targetEnv}
            />
          ) : null}
          {!classView && isClassLike ? (
            <SapButton onClick={openClassOverview} size="xs" variant="ghost">
              Обзор класса
            </SapButton>
          ) : null}
          {document.viewKind !== "whereUsed" ? (
            <SapButton onClick={openWhereUsed} size="xs" variant="ghost">
              Где используется
            </SapButton>
          ) : null}
          {objectName ? (
            <SapButton onClick={openHistory} size="xs" variant="ghost">
              История версий
            </SapButton>
          ) : null}
          {objectType === "CLAS" && document.viewKind !== "unit" ? (
            <SapButton disabled={busy} onClick={openUnit} size="xs" variant="ghost">
              ABAP Unit
            </SapButton>
          ) : null}
          {document.viewKind !== "fm" ? (
            <SapButton
              disabled={busy}
              onClick={() => void openSource()}
              pending={busy}
              pendingLabel="Открываем…"
              size="xs"
              variant="outline"
            >
              Открыть код
            </SapButton>
          ) : null}
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить представление"
            onClick={() => {
              setError("");
              setReloadToken((token) => token + 1);
            }}
            size="icon-xs"
          />
        </div>
      </div>

      {targetEnv !== "DEV" &&
      (document.viewKind === "class" || document.viewKind === "whereUsed") ? (
        <div
          className={cn(
            "flex shrink-0 items-center gap-2 border-border/50 border-b px-3.5 py-1.5 text-2xs",
            targetEnv === "PRD"
              ? "bg-[var(--sap-env-prd-surface)]/55 text-[var(--sap-env-prd-fg)]"
              : "bg-[var(--sap-env-test-surface)]/55 text-[var(--sap-env-test-fg)]",
          )}
          data-sap-env-status={targetEnv}
          data-slot="sap-inspector-env-status"
        >
          {targetEnv === "PRD"
            ? "PRD · Ограниченный доступ · только чтение"
            : "TEST · Только чтение · просмотр кода и структуры"}
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden px-3.5 py-3">
        {error ? (
          <SapAlert
            onDismiss={errorBanner.clear}
            size="compact"
            title="Действие не выполнено"
            tone="danger"
          >
            {error}
          </SapAlert>
        ) : null}

        {classView ? (
          <ClassOverviewPane
            client={client}
            document={document}
            key={`${workspaceId}:${objectType}:${objectName}:${document.profileId ?? ""}:${targetEnv}:${document.initialMethod ?? ""}:${document.highlightLine ?? ""}`}
            nav={nav}
            onNavigateObject={navigateObject}
            onOpenSource={(target) => void openSource(target)}
            onOpenUnit={openUnit}
            onSendToChat={(text) => nav.insertChatReference(text)}
            openingSource={busy}
            reloadToken={reloadToken}
            targetEnv={targetEnv}
            viewKey={viewKey}
            workspaceId={workspaceId}
          />
        ) : document.viewKind === "whereUsed" ? (
          <WhereUsedPane
            client={client}
            document={document}
            key={`${workspaceId}:${objectType}:${objectName}:${document.profileId ?? ""}:${targetEnv}`}
            onOpenLocalFile={(relativePath, line) => nav.openLocalFile(relativePath, line)}
            reloadToken={reloadToken}
            targetEnv={targetEnv}
            workspaceId={workspaceId}
          />
        ) : document.viewKind === "unit" ? (
          <AbapUnitPane
            client={client}
            document={document}
            key={`${workspaceId}:${objectType}:${objectName}:${document.profileId ?? ""}`}
            onCheckSt22={
              nav.openDumpsList
                ? () =>
                    nav.openDumpsList?.({
                      ...(objectName ? { program: objectName } : {}),
                      ...(document.profileId ? { profileId: document.profileId } : {}),
                    })
                : undefined
            }
            onOpenSource={(target) => void openSource(target)}
            onSendToChat={(text) =>
              dispatchSapAgentActionViaNav(
                nav,
                {
                  kind: "unit_fix",
                  objectType,
                  objectName,
                  markdown: text,
                  environment: normalizeSapLandscapeEnv(profile),
                  explicit: true,
                },
                useSapStore.getState().agentDeliveryMode,
              )
            }
            openingSource={busy}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        ) : (
          <FmDiagnosticsPane
            client={client}
            document={document}
            key={`${workspaceId}:${document.functionName ?? objectName}:${document.profileId ?? ""}`}
            nav={nav}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        )}
      </div>
    </div>
  );
}
