import { Popover } from "@base-ui/react/popover";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  FlaskConicalIcon,
  HistoryIcon,
  LayoutListIcon,
  LockIcon,
  MessageSquareShareIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapInspectorPaneProps } from "../core/laneContracts";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapApiClient } from "../core/sapApiClient";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import type { SapRepositoryOpenSourceRequest, SapViewOpenSourceRequest } from "../core/sapRpcTypes";
import {
  classPoolParts,
  formatEnvLabel,
  formatSapLandscapeError,
  normalizeInspectorDocument,
  objectTypeCode,
  overviewMetadata,
  type ClassOverview,
  type ClassPoolPart,
  type InspectorViewDocument,
  type SapEnvironment,
} from "../core/models";
import { ObjectHeaderCompact } from "../core/ui/ObjectHeaderCompact";
import {
  ObjectOverflowMenu,
  type ObjectOverflowMenuItem,
  type ObjectOverflowMenuSection,
} from "../core/ui/ObjectOverflowMenu";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  evaluateSapEnvAvailability,
  useLandscapeEnvironments,
  type SapLandscapeEnvironmentsMap,
} from "../core/ui/SapEnvSwitcher";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";
import { describeInspectorView } from "../core/sapViews";
import { CrossEnvDiffModal } from "../diff/CrossEnvDiffPane";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import { AbapUnitPane, normalizeAbapUnitResult } from "./AbapUnitPane";
import { ClassOverviewPane, formatClassChatReference } from "./ClassOverviewPane";
import { FmDiagnosticsPane } from "./FmDiagnosticsPane";
import { Sm12LockBadge } from "./Sm12LockBadge";
import { WhereUsedPane } from "./WhereUsedPane";

const ENV_CHIP_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  TEST: "border-[var(--sap-env-test)]/55 bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/55 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_DOT_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const ENV_MODE_LABELS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Разработка",
  DEV_DATA: "Только чтение",
  TEST: "Только чтение",
  PRD: "Ограниченный доступ, только чтение",
};

interface InspectorEnvChipProps {
  readonly value: SapEnvironment;
  readonly onChange: (next: SapEnvironment) => void;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly disabled?: boolean | undefined;
}

function InspectorEnvChip({
  value,
  onChange,
  environments,
  disabled = false,
}: InspectorEnvChipProps) {
  const [open, setOpen] = useState(false);
  const label = formatEnvLabel(value);
  const readOnlySuffix = value === "DEV" ? "" : ` (${ENV_MODE_LABELS[value]})`;

  return (
    <Popover.Root onOpenChange={setOpen} open={open}>
      <Popover.Trigger
        aria-label={`Контур чтения: ${label}${readOnlySuffix}`}
        className={cn(
          "inline-flex h-6 shrink-0 cursor-pointer select-none items-center gap-1 rounded-[var(--control-radius)] border px-2 font-medium font-mono text-3xs leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-55",
          ENV_CHIP_CLASSES[value],
        )}
        data-env={value}
        data-slot="sap-env-chip"
        disabled={disabled}
        type="button"
      >
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[value])}
        />
        <span className="sap-cap-trim">{label}</span>
        <ChevronDownIcon aria-hidden className="size-3 opacity-75" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            aria-label="Выбор контура чтения"
            className="dropdown-glass w-52 overflow-hidden rounded-lg border border-border/70 p-1 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="sap-env-chip-menu"
            role="menu"
          >
            {(["DEV", "TEST", "PRD"] as const).map((env) => {
              const status = evaluateSapEnvAvailability({
                env,
                environments,
                capability: "readSource",
              });
              const selected = env === value;
              const isDisabled = disabled || !status.available;
              return (
                <button
                  aria-checked={selected}
                  aria-label={
                    status.disabledReason
                      ? `${status.label}: ${status.disabledReason}`
                      : status.label
                  }
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                    selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                  )}
                  data-env-option={env}
                  data-locked={!status.available ? "true" : "false"}
                  disabled={isDisabled}
                  key={env}
                  onClick={() => {
                    if (isDisabled) return;
                    setOpen(false);
                    if (env !== value) onChange(env);
                  }}
                  role="menuitemradio"
                  // oxlint-disable-next-line t3code/no-native-title-tooltip -- exposes landscape disable reason on unavailable env options
                  title={status.disabledReason}
                  type="button"
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[env])}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium font-mono text-xs leading-tight">
                      {status.label}
                    </span>
                    <span className="truncate text-3xs text-muted-foreground leading-tight">
                      {status.disabledReason ?? ENV_MODE_LABELS[env]}
                    </span>
                  </span>
                  {selected ? (
                    <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
                  ) : !status.available ? (
                    <LockIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  ) : null}
                </button>
              );
            })}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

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
  const [crossEnvTarget, setCrossEnvTarget] = useState<SapEnvironment | null>(null);
  const [loadedOverviewState, setLoadedOverviewState] = useState<{
    readonly env: SapEnvironment;
    readonly overview: ClassOverview;
  } | null>(null);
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

  const openSource = async (target?: InspectorOpenSourceTarget) => {
    if (busy || !objectName) return;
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

  const handleOverviewLoaded = useCallback(
    (loaded: ClassOverview) => {
      setLoadedOverviewState({ env: targetEnv, overview: loaded });
    },
    [targetEnv],
  );

  const classView = document.viewKind === "class";
  const isClassLike = objectType === "CLAS" || objectType === "INTF";
  const viewKey = describeInspectorView(document)?.viewKey;
  const showHistoryControls = Boolean(nav.navigateHistoryBack && nav.navigateHistoryForward);

  const activeOverview =
    loadedOverviewState && loadedOverviewState.env === targetEnv
      ? loadedOverviewState.overview
      : targetEnv === "DEV"
        ? document.overview
        : undefined;
  const headerMeta = classView && activeOverview ? overviewMetadata(activeOverview) : null;

  const preloadedUnitSummary = document.unit
    ? normalizeAbapUnitResult(document.unit, { objectType, objectName }).summary
    : null;

  const actionItems: readonly ObjectOverflowMenuItem[] = [
    ...(!classView && isClassLike && objectName
      ? [
          {
            id: "overview",
            label: "Обзор класса",
            icon: LayoutListIcon,
            onSelect: openClassOverview,
          },
        ]
      : []),
    ...(objectType === "CLAS" && document.viewKind !== "unit" && objectName
      ? [
          {
            id: "abap-unit",
            label: "ABAP Unit",
            icon: FlaskConicalIcon,
            disabled: busy,
            badge:
              preloadedUnitSummary && preloadedUnitSummary.total > 0
                ? `${preloadedUnitSummary.passed}/${preloadedUnitSummary.total}`
                : undefined,
            badgeTone: (preloadedUnitSummary && preloadedUnitSummary.failed > 0
              ? "error"
              : "success") as "error" | "success",
            onSelect: openUnit,
          },
        ]
      : []),
    ...(classView && objectName && isClassLike
      ? (["DEV", "TEST", "PRD"] as const)
          .filter((env) => env !== targetEnv)
          .map((env) => ({
            id: `compare-${env}`,
            label: `Сравнить с ${formatEnvLabel(env)}`,
            icon: ArrowLeftRightIcon,
            onSelect: () => setCrossEnvTarget(env),
          }))
      : []),
  ];

  const navItems: readonly ObjectOverflowMenuItem[] = [
    ...(document.viewKind !== "whereUsed" && objectName
      ? [
          {
            id: "where-used",
            label: "Где используется",
            icon: ArrowUpRightIcon,
            onSelect: openWhereUsed,
          },
        ]
      : []),
    ...(objectName
      ? [
          {
            id: "history",
            label: "История версий",
            icon: HistoryIcon,
            onSelect: openHistory,
          },
          {
            id: "send-to-chat",
            label: "В чат",
            icon: MessageSquareShareIcon,
            onSelect: () =>
              nav.insertChatReference(formatClassChatReference(objectType, objectName)),
          },
        ]
      : []),
  ];

  const overflowSections: readonly ObjectOverflowMenuSection[] = [
    ...(classView && objectType === "CLAS" && objectName
      ? [
          {
            id: "parts",
            label: "Части класса",
            items: [
              {
                id: "part-full",
                label: "Весь код",
                icon: Code2Icon,
                disabled: busy,
                onSelect: () => void openSource(),
              },
              ...classPoolParts.map((part): ObjectOverflowMenuItem => ({
                id: `part-${part.id}`,
                label: part.label,
                mono: true,
                description: part.description,
                disabled: busy,
                onSelect: () => void openSource({ part: part.id }),
              })),
            ],
          },
        ]
      : []),
    ...(actionItems.length > 0 ? [{ id: "actions", items: actionItems }] : []),
    ...(navItems.length > 0 ? [{ id: "navigation", items: navItems }] : []),
  ];

  const headerMetaSlot =
    headerMeta &&
    (headerMeta.packageName ||
      headerMeta.isFinal ||
      headerMeta.isAbstract ||
      headerMeta.isInactive) ? (
      <>
        {headerMeta.packageName ? (
          <span
            className="max-w-32 truncate font-mono text-2xs text-muted-foreground"
            data-slot="object-header-package"
          >
            {headerMeta.packageName}
          </span>
        ) : null}
        {headerMeta.isFinal ? (
          <SapBadge size="sm" variant="secondary">
            FINAL
          </SapBadge>
        ) : null}
        {headerMeta.isAbstract ? (
          <SapBadge size="sm" variant="info">
            ABSTRACT
          </SapBadge>
        ) : null}
        {headerMeta.isInactive ? (
          <SapBadge size="sm" variant="warning">
            INACTIVE
          </SapBadge>
        ) : null}
      </>
    ) : null;

  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-inspector-pane"
    >
      <ObjectHeaderCompact
        description={headerMeta?.description}
        envSlot={
          document.viewKind === "class" || document.viewKind === "whereUsed" ? (
            <InspectorEnvChip
              disabled={busy}
              environments={landscapeEnvs}
              onChange={(nextEnv) => {
                setError("");
                setTargetEnv(nextEnv);
                setReloadToken((token) => token + 1);
              }}
              value={targetEnv}
            />
          ) : null
        }
        hideTitle={hideTitle}
        historySlot={
          showHistoryControls ? (
            <SapNavigationHistoryControls
              backLabel={nav.backHistoryLabel}
              canBack={Boolean(nav.canNavigateBack)}
              canForward={Boolean(nav.canNavigateForward)}
              forwardLabel={nav.forwardHistoryLabel}
              onBack={() => nav.navigateHistoryBack?.()}
              onForward={() => nav.navigateHistoryForward?.()}
            />
          ) : null
        }
        iconSlot={<SapObjectIcon type={objectType} />}
        lockSlot={
          workspaceId && objectType && objectName ? (
            <Sm12LockBadge
              client={client}
              objectName={objectName}
              objectType={objectType}
              profileId={document.profileId}
              refreshToken={reloadToken}
              targetEnv={targetEnv}
              workspaceId={workspaceId}
            />
          ) : null
        }
        metaSlot={headerMetaSlot}
        overflowSlot={
          overflowSections.length > 0 ? <ObjectOverflowMenu sections={overflowSections} /> : null
        }
        primaryAction={
          document.viewKind !== "fm" ? (
            <SapButton
              aria-label="Открыть код"
              className="size-7 shrink-0 px-0 sm:size-6 @[480px]:h-6 @[480px]:w-auto @[480px]:px-2"
              disabled={busy}
              onClick={() => void openSource()}
              pending={busy}
              size="xs"
              variant="accent"
            >
              <Code2Icon aria-hidden />
              <span className="hidden @[480px]:inline">Открыть код</span>
            </SapButton>
          ) : null
        }
        refreshAction={
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить представление"
            onClick={() => {
              setError("");
              setReloadToken((token) => token + 1);
            }}
            size="icon-xs"
          />
        }
        title={objectName || viewKindLabels[document.viewKind] || document.viewKind}
      />

      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          classView ? "gap-0" : "gap-3 px-3.5 py-3",
        )}
      >
        {error ? (
          <div className={cn(classView && "shrink-0 px-3 pt-2")}>
            <SapAlert
              onDismiss={errorBanner.clear}
              size="compact"
              title="Действие не выполнено"
              tone="danger"
            >
              {error}
            </SapAlert>
          </div>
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
            onOverviewLoaded={handleOverviewLoaded}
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

      {crossEnvTarget !== null ? (
        <CrossEnvDiffModal
          client={client}
          initialSourceEnv={targetEnv}
          initialTargetEnv={crossEnvTarget}
          nav={nav}
          objectName={objectName}
          objectType={objectType}
          onOpenChange={(open) => {
            if (!open) setCrossEnvTarget(null);
          }}
          open
          profileId={document.profileId}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  );
}
