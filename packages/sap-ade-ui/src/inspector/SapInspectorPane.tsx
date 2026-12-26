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
import { SapBadge } from "../core/ui/SapBadge";
import { SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { evaluateSapEnvAvailability, useLandscapeEnvironments } from "../core/ui/SapEnvSwitcher";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";
import { describeInspectorView } from "../core/sapViews";
import { CrossEnvDiffModal } from "../diff/CrossEnvDiffPane";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import { AbapUnitPane, normalizeAbapUnitResult } from "./AbapUnitPane";
import { ClassOverviewPane, formatClassChatReference } from "./ClassOverviewPane";
import { Sm12LockBadge } from "./Sm12LockBadge";
import { WhereUsedPane } from "./WhereUsedPane";

const ENV_CHIP: Record<SapEnvironment, string> = {
  DEV: "border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  TEST: "border-[var(--sap-env-test)]/55 bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/55 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

export type InspectorOpenSourceTarget =
  | string
  | { readonly method?: string; readonly part?: ClassPoolPart; readonly line?: number };

export async function requestInspectorOpenSource(
  client: SapApiClient,
  i: {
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
  const send = async (withPart: boolean) => {
    const extra = {
      ...(i.method ? { method: i.method } : {}),
      ...(withPart && i.part ? { part: i.part } : {}),
    };
    const env = i.targetEnv && i.targetEnv !== "DEV" ? { targetEnv: i.targetEnv } : {};
    if (i.viewId && !i.profileId && !env.targetEnv) {
      return (await client.request(
        "sap.view.openSource",
        { viewId: i.viewId, object: i.object, ...extra },
        { signal: i.signal, timeoutMs: 75_000 },
      )) as { path?: string } | null;
    }
    return (await client.request(
      "sap.repository.openSource",
      {
        workspaceId: i.workspaceId,
        object: i.object,
        ...(i.profileId ? { profileId: i.profileId } : {}),
        ...env,
        ...extra,
      },
      { signal: i.signal, timeoutMs: 75_000 },
    )) as { path?: string } | null;
  };
  if (!i.part) return send(false);
  try {
    return await send(true);
  } catch (e) {
    if (i.signal.aborted) throw e;
    return send(false);
  }
}

export function inspectorBreadcrumbLabel(doc: InspectorViewDocument): string {
  const name = (doc.objectName ?? doc.functionName ?? "").trim();
  return doc.viewKind === "unit"
    ? name
      ? `${name} · Unit`
      : "ABAP Unit"
    : doc.viewKind === "whereUsed"
      ? name
        ? `${name} · Где исп.`
        : "Где используется"
      : name || doc.viewKind;
}

export function SapInspectorPane(props: SapInspectorPaneProps) {
  if (!props.document) return <SapEmptyState compact title="Инспектор SAP" />;
  const doc = normalizeInspectorDocument(props.document);
  const key =
    doc.viewId ??
    `${doc.viewKind}:${doc.objectType ?? ""}:${doc.objectName ?? ""}:${doc.profileId ?? ""}`;
  return <InspectorSession {...props} document={doc} key={`${props.workspaceId}|${key}`} />;
}

function InspectorSession({
  workspaceId,
  document,
  profile,
  hideTitle = false,
  client,
  nav,
}: SapInspectorPaneProps & { readonly document: InspectorViewDocument }) {
  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const landscapeEnvs = useLandscapeEnvironments(client, slice?.workspace?.profile ?? null);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = (document.objectName ?? document.functionName ?? "").trim();
  const [targetEnv, setTargetEnv] = useState<SapEnvironment>("DEV");
  const [envOpen, setEnvOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [crossEnvTarget, setCrossEnvTarget] = useState<SapEnvironment | null>(null);
  const [loadedOverview, setLoadedOverview] = useState<{
    env: SapEnvironment;
    overview: ClassOverview;
  } | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const ctrlRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight openSource on unmount
  useEffect(
    () => () => {
      ctrlRef.current?.abort();
      ctrlRef.current = null;
    },
    [],
  );

  const profileCarry = document.profileId
    ? {
        profileId: document.profileId,
        ...(document.system ? { system: document.system } : {}),
        ...(document.client ? { client: document.client } : {}),
      }
    : {};

  const openSource = async (target?: InspectorOpenSourceTarget) => {
    if (busy || !objectName) return;
    const method = typeof target === "string" ? target : target?.method;
    const part = typeof target === "object" ? target?.part : undefined;
    const line = typeof target === "object" ? target?.line : undefined;
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setBusy(true);
    setError("");
    try {
      const object = { type: objectType, name: objectName };
      if (line !== undefined && !document.profileId && targetEnv === "DEV") {
        const local = await client
          .request("sap.openLocal", { workspaceId, object }, { signal: ctrl.signal })
          .catch(() => null);
        if (!ctrl.signal.aborted && local?.path) return nav.openLocalFile(local.path, line);
      }
      const res = await requestInspectorOpenSource(client, {
        workspaceId,
        viewId: document.viewId,
        profileId: document.profileId,
        targetEnv,
        object,
        method,
        part,
        signal: ctrl.signal,
      });
      if (!ctrl.signal.aborted && res?.path) nav.openLocalFile(res.path, line);
    } catch (c) {
      if (!ctrl.signal.aborted)
        setError(formatSapLandscapeError(c, targetEnv, "Не удалось открыть исходник SAP."));
    } finally {
      if (ctrlRef.current === ctrl) {
        ctrlRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleOverviewLoaded = useCallback(
    (overview: ClassOverview) => setLoadedOverview({ env: targetEnv, overview }),
    [targetEnv],
  );
  const classView = document.viewKind === "class";
  const isClassLike = objectType === "CLAS" || objectType === "INTF";
  const activeOverview =
    loadedOverview?.env === targetEnv
      ? loadedOverview.overview
      : targetEnv === "DEV"
        ? document.overview
        : undefined;
  const headerMeta = classView && activeOverview ? overviewMetadata(activeOverview) : null;
  const unitSummary = document.unit
    ? normalizeAbapUnitResult(document.unit, { objectType, objectName }).summary
    : null;

  const actions: ObjectOverflowMenuItem[] = [
    ...(!classView && isClassLike && objectName
      ? [
          {
            id: "overview",
            label: "Обзор класса",
            icon: LayoutListIcon,
            onSelect: () =>
              nav.openInspector({ viewKind: "class", objectType, objectName, ...profileCarry }),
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
            badge: unitSummary?.total ? `${unitSummary.passed}/${unitSummary.total}` : undefined,
            badgeTone: (unitSummary?.failed ? "error" : "success") as "error" | "success",
            onSelect: () =>
              nav.openInspector({ viewKind: "unit", objectType, objectName, ...profileCarry }),
          },
        ]
      : []),
    ...(classView && isClassLike && objectName
      ? (["DEV", "TEST", "PRD"] as const)
          .filter((e) => e !== targetEnv)
          .map((e) => ({
            id: `compare-${e}`,
            label: `Сравнить с ${formatEnvLabel(e)}`,
            icon: ArrowLeftRightIcon,
            onSelect: () => setCrossEnvTarget(e),
          }))
      : []),
  ];
  const navItems: ObjectOverflowMenuItem[] = objectName
    ? [
        ...(document.viewKind !== "whereUsed"
          ? [
              {
                id: "where-used",
                label: "Где используется",
                icon: ArrowUpRightIcon,
                onSelect: () =>
                  nav.openInspector({
                    viewKind: "whereUsed",
                    objectType,
                    objectName,
                    ...profileCarry,
                  }),
              },
            ]
          : []),
        {
          id: "history",
          label: "История версий",
          icon: HistoryIcon,
          onSelect: () => nav.openHistory({ type: objectType, name: objectName }),
        },
        {
          id: "send-to-chat",
          label: "В чат",
          icon: MessageSquareShareIcon,
          onSelect: () => nav.insertChatReference(formatClassChatReference(objectType, objectName)),
        },
      ]
    : [];
  const overflowSections: ObjectOverflowMenuSection[] = [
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
    ...(actions.length ? [{ id: "actions", items: actions }] : []),
    ...(navItems.length ? [{ id: "navigation", items: navItems }] : []),
  ];

  const envSlot =
    classView || document.viewKind === "whereUsed" ? (
      <div className="relative inline-flex">
        <button
          aria-expanded={envOpen}
          aria-label={`Контур чтения: ${formatEnvLabel(targetEnv)}`}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border px-2 font-medium font-mono text-3xs leading-none disabled:opacity-55",
            ENV_CHIP[targetEnv],
          )}
          data-env={targetEnv}
          data-slot="sap-env-chip"
          disabled={busy}
          onClick={() => setEnvOpen((v) => !v)}
          type="button"
        >
          <span className="sap-cap-trim">{formatEnvLabel(targetEnv)}</span>
          <ChevronDownIcon aria-hidden className="size-3 opacity-75" />
        </button>
        {envOpen ? (
          <div
            aria-label="Выбор контура чтения"
            className="dropdown-glass absolute top-full right-0 z-50 mt-1 w-48 rounded-lg border border-border/70 p-1 shadow-lg"
            data-slot="sap-env-chip-menu"
            role="menu"
          >
            {(["DEV", "TEST", "PRD"] as const).map((env) => {
              const st = evaluateSapEnvAvailability({
                env,
                environments: landscapeEnvs,
                capability: "readSource",
              });
              const sel = env === targetEnv;
              return (
                <button
                  aria-checked={sel}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs disabled:opacity-50",
                    sel ? "bg-accent" : "hover:bg-accent/70",
                  )}
                  data-env-option={env}
                  data-locked={!st.available ? "true" : "false"}
                  disabled={busy || !st.available}
                  key={env}
                  onClick={() => {
                    setEnvOpen(false);
                    if (env !== targetEnv) {
                      setError("");
                      setTargetEnv(env);
                    }
                  }}
                  role="menuitemradio"
                  type="button"
                >
                  <span className="font-mono font-medium">{st.label}</span>
                  {sel ? (
                    <CheckIcon aria-hidden className="size-3.5" />
                  ) : !st.available ? (
                    <LockIcon aria-hidden className="size-3 text-muted-foreground" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    ) : null;

  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-inspector-pane"
    >
      <ObjectHeaderCompact
        description={headerMeta?.description}
        envSlot={envSlot}
        hideTitle={hideTitle}
        historySlot={
          nav.navigateHistoryBack && nav.navigateHistoryForward ? (
            <SapNavigationHistoryControls
              backLabel={nav.backHistoryLabel}
              canBack={Boolean(nav.canNavigateBack)}
              canForward={Boolean(nav.canNavigateForward)}
              forwardLabel={nav.forwardHistoryLabel}
              onBack={nav.navigateHistoryBack}
              onForward={nav.navigateHistoryForward}
            />
          ) : null
        }
        iconSlot={<SapObjectIcon className="size-3.5 shrink-0" type={objectType} />}
        lockSlot={
          objectName ? (
            <Sm12LockBadge
              client={client}
              objectName={objectName}
              objectType={objectType}
              profileId={document.profileId}
              targetEnv={targetEnv}
              workspaceId={workspaceId}
            />
          ) : null
        }
        metaSlot={
          headerMeta ? (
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
            </>
          ) : null
        }
        overflowSlot={
          overflowSections.length ? <ObjectOverflowMenu sections={overflowSections} /> : null
        }
        primaryAction={
          objectName ? (
            <SapIconButton
              disabled={busy}
              icon={Code2Icon}
              label="Открыть исходный код"
              onClick={() => void openSource()}
              size="icon-xs"
            />
          ) : null
        }
        refreshAction={
          <SapIconButton
            disabled={busy}
            icon={RefreshCwIcon}
            label="Обновить"
            onClick={() => setReloadToken((n) => n + 1)}
            size="icon-xs"
          />
        }
        title={objectName || inspectorBreadcrumbLabel(document)}
      />
      {error ? (
        <div className="px-3 pt-2">
          <SapAlert onDismiss={() => setError("")} size="compact" tone="danger">
            {error}
          </SapAlert>
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {classView ? (
          <ClassOverviewPane
            client={client}
            document={document}
            nav={nav}
            onNavigateObject={(type, name) =>
              nav.openInspector({
                viewKind: "class",
                objectType: type,
                objectName: name.trim(),
                ...profileCarry,
              })
            }
            onOpenSource={(t) => void openSource(t)}
            onOverviewLoaded={handleOverviewLoaded}
            onSendToChat={(text) => nav.insertChatReference(text)}
            openingSource={busy}
            reloadToken={reloadToken}
            targetEnv={targetEnv}
            viewKey={describeInspectorView(document)?.viewKey}
            workspaceId={workspaceId}
          />
        ) : document.viewKind === "whereUsed" ? (
          <WhereUsedPane
            client={client}
            document={document}
            onOpenLocalFile={(path, line) => nav.openLocalFile(path, line)}
            reloadToken={reloadToken}
            targetEnv={targetEnv}
            workspaceId={workspaceId}
          />
        ) : document.viewKind === "unit" && document.unit ? (
          <AbapUnitPane
            onFixWithAgent={(m) =>
              void dispatchSapAgentActionViaNav(
                nav,
                {
                  kind: "unit_fix",
                  objectType,
                  objectName,
                  markdown: `ABAP Unit ошибка в ${m.name}: ${m.message ?? ""}`,
                  environment: normalizeSapLandscapeEnv(profile),
                  explicit: true,
                },
                useSapStore.getState().agentDeliveryMode,
              )
            }
            onOpenSource={(t) =>
              void openSource(t.line !== undefined ? { line: t.line } : undefined)
            }
            unit={document.unit}
          />
        ) : (
          <SapEmptyState compact title="Просмотр объекта недоступен" />
        )}
      </div>
      {crossEnvTarget ? (
        <CrossEnvDiffModal
          client={client}
          initialSourceEnv={targetEnv}
          initialTargetEnv={crossEnvTarget}
          nav={nav}
          objectName={objectName}
          objectType={objectType}
          onOpenChange={(o) => !o && setCrossEnvTarget(null)}
          open
          profileId={document.profileId}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  );
}
