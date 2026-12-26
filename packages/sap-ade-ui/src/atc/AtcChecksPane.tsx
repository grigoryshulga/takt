import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LoaderCircleIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TargetProfile } from "../core/models";
import { normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcPriority,
  SapAtcScope,
  SapAtcScopeKind,
  SapAtcVariant,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapSelect } from "../core/ui/SapSelect";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useSapHost } from "../host/SapHostContext";
import * as m from "./atcModel";

export type AtcGroupMode = "object" | "priority";

export interface AtcChecksPaneProps {
  readonly workspaceId: string;
  readonly client?: SapApiClient | undefined;
  readonly nav?: SapLaneNavigation | undefined;
  readonly scopeKind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly initialVariant?: string | undefined;
  readonly initialVariants?: readonly SapAtcVariant[] | undefined;
  readonly initialResult?: SapAtcCheckResult | null | undefined;
  readonly initialVisibleCount?: number | undefined;
  readonly autoRun?: boolean | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly profileId?: string | undefined;
  readonly className?: string | undefined;
  // Controlled embedded mode props (used by SapPrAtcTab while preserving standalone compatibility).
  readonly controlled?: boolean | undefined;
  readonly controlledResult?: SapAtcCheckResult | null | undefined;
  readonly controlledLoading?: boolean | undefined;
  readonly controlledError?: string | null | undefined;
  readonly controlledVariants?: readonly SapAtcVariant[] | undefined;
  readonly controlledVariantsLoading?: boolean | undefined;
  readonly controlledSelectedVariant?: string | undefined;
  readonly onSelectedVariantChange?: ((variant: string) => void) | undefined;
  readonly onRunCheck?: ((variant: string) => Promise<void> | void) | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => Promise<void> | void) | undefined;
  readonly onFixFindings?:
    | ((findings: readonly SapAtcFinding[]) => Promise<void> | void)
    | undefined;
  readonly defaultGroupBy?: AtcGroupMode | undefined;
  readonly hideZeroPriorities?: boolean | undefined;
  readonly resultVariantHint?: string | null | undefined;
  readonly targetMetaLabel?: string | undefined;
  readonly targetMetaTime?: string | undefined;
  readonly targetSelector?: ReactNode | undefined;
  readonly splitInspector?: boolean | undefined;
  readonly dataSlot?: string | undefined;
  readonly variantSelectSlot?: string | undefined;
  readonly runButtonSlot?: string | undefined;
}

const findingKey = (f: SapAtcFinding, idx: number) =>
  `${f.priority}:${f.objectType}:${f.objectName}:${f.line}:${f.checkId ?? ""}:${idx}`;

export function AtcChecksPane(p: AtcChecksPaneProps) {
  const {
    workspaceId,
    client,
    nav,
    scopeKind,
    objectType,
    objectName,
    packageName,
    trkorr,
    initialVariant,
    initialVariants,
    initialResult = null,
    initialVisibleCount = 4,
    autoRun = true,
    profile,
    profileId,
    className,
    controlled = false,
  } = p;

  if (controlled) {
    return <ControlledAtcChecksPane {...p} />;
  }

  return (
    <StandaloneAtcChecksPane
      autoRun={autoRun}
      className={className}
      client={client!}
      initialResult={initialResult}
      initialVariant={initialVariant}
      initialVariants={initialVariants}
      initialVisibleCount={initialVisibleCount}
      nav={nav!}
      objectName={objectName}
      objectType={objectType}
      packageName={packageName}
      profile={profile}
      profileId={profileId}
      scopeKind={scopeKind}
      trkorr={trkorr}
      workspaceId={workspaceId}
    />
  );
}

function ControlledAtcChecksPane(p: AtcChecksPaneProps) {
  const host = useSapHost();
  const {
    scopeKind,
    objectType,
    objectName,
    packageName,
    trkorr,
    controlledResult = null,
    controlledLoading = false,
    controlledError = null,
    controlledVariants = [],
    controlledVariantsLoading = false,
    controlledSelectedVariant = "DEFAULT",
    onSelectedVariantChange,
    onRunCheck,
    onOpenFinding,
    onFixFindings,
    defaultGroupBy = "object",
    hideZeroPriorities = true,
    resultVariantHint = null,
    targetMetaLabel,
    targetMetaTime,
    targetSelector,
    splitInspector = true,
    dataSlot = "sap-pr-atc-tab",
    variantSelectSlot = "sap-pr-atc-variant",
    runButtonSlot = "sap-pr-atc-run",
    className,
  } = p;

  const scope: SapAtcScope = {
    kind: scopeKind,
    ...(trkorr?.trim() ? { trkorr: trkorr.trim() } : {}),
    ...(packageName?.trim() ? { package: packageName.trim() } : {}),
    ...(objectType?.trim() ? { objectType: objectType.trim() } : {}),
    ...(objectName?.trim() ? { objectName: objectName.trim() } : {}),
  };
  const targetLabel = targetMetaLabel ?? m.formatAtcTargetLabel(scope);

  const [priorityFilter, setPriorityFilter] = useState<m.AtcPriorityFilter>("all");
  const [groupBy, setGroupBy] = useState<AtcGroupMode>(defaultGroupBy);
  const [collapsedGroups, setCollapsedGroups] = useState<Readonly<Record<string, boolean>>>({});
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [fixingKey, setFixingKey] = useState("");

  const findings = useMemo(() => controlledResult?.findings ?? [], [controlledResult?.findings]);
  const summary = useMemo(
    () => m.summarizeAtcFindings(findings, controlledResult?.summary),
    [controlledResult?.summary, findings],
  );

  const presentPriorities = useMemo(() => {
    const out: SapAtcPriority[] = [];
    if (summary.p1 > 0) out.push("P1");
    if (summary.p2 > 0) out.push("P2");
    if (summary.p3 > 0) out.push("P3");
    return out;
  }, [summary.p1, summary.p2, summary.p3]);

  const effectivePriorityFilter: m.AtcPriorityFilter =
    priorityFilter !== "all" && !presentPriorities.includes(priorityFilter)
      ? "all"
      : priorityFilter;

  const filtered = useMemo(
    () => m.filterAtcFindings(findings, effectivePriorityFilter),
    [effectivePriorityFilter, findings],
  );
  const groups = useMemo(() => m.groupAtcFindingsByObject(filtered), [filtered]);

  const keyedFindings = useMemo(
    () =>
      groupBy === "object"
        ? groups.flatMap((g) => g.findings.map((f, i) => ({ key: findingKey(f, i), finding: f })))
        : filtered.map((f, i) => ({ key: findingKey(f, i), finding: f })),
    [filtered, groupBy, groups],
  );

  const activeEntry = useMemo(
    () => keyedFindings.find((e) => e.key === selectedKey) ?? keyedFindings[0] ?? null,
    [keyedFindings, selectedKey],
  );

  const handleFix = async (items: readonly SapAtcFinding[], key: string) => {
    if (!items.length || !onFixFindings || fixingKey) return;
    setFixingKey(key);
    try {
      await onFixFindings(items);
    } finally {
      setFixingKey("");
    }
  };

  const variantOptions = controlledVariants.length
    ? controlledVariants.map((v) => ({ value: v.name, label: v.name }))
    : [
        {
          value: controlledSelectedVariant || "DEFAULT",
          label: controlledSelectedVariant || "DEFAULT",
        },
      ];

  const priorityOptions: readonly {
    readonly id: m.AtcPriorityFilter;
    readonly label: string;
    readonly count: number;
  }[] = [
    { id: "all", label: "Все", count: summary.total },
    ...(
      [
        ["P1", summary.p1],
        ["P2", summary.p2],
        ["P3", summary.p3],
      ] as const
    )
      .filter(([, count]) => !hideZeroPriorities || count > 0)
      .map(([id, count]) => ({ id, label: id, count })),
  ];

  const hasActiveFilter = effectivePriorityFilter !== "all" || groupBy !== "object";
  const HostPopover = host.controls.Popover;

  const filterPanel = (
    <div
      className="flex min-w-44 flex-col gap-2.5 p-1.5 text-xs"
      data-slot="sap-pr-atc-filter-panel"
    >
      {priorityOptions.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">Приоритет</span>
          <div className="flex flex-wrap gap-1" role="group">
            {priorityOptions.map((opt) => (
              <button
                aria-pressed={effectivePriorityFilter === opt.id}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-2xs tabular-nums transition-colors",
                  effectivePriorityFilter === opt.id
                    ? "border-border bg-accent font-medium text-foreground"
                    : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
                )}
                data-atc-filter={opt.id}
                key={opt.id}
                onClick={() => setPriorityFilter(opt.id)}
                type="button"
              >
                <span>{opt.label}</span>
                {opt.count > 0 && <span className="font-mono">{opt.count}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <span className="font-medium text-2xs text-muted-foreground">Группировка</span>
        <div className="flex gap-1" role="group">
          {(
            [
              ["object", "По объекту"],
              ["priority", "По приоритету"],
            ] as const
          ).map(([mode, label]) => (
            <button
              aria-pressed={groupBy === mode}
              className={cn(
                "inline-flex h-6 flex-1 cursor-pointer items-center justify-center rounded-md border px-2 text-2xs transition-colors",
                groupBy === mode
                  ? "border-border bg-accent font-medium text-foreground"
                  : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
              )}
              data-atc-group-mode={mode}
              key={mode}
              onClick={() => setGroupBy(mode)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const renderFindingRow = (f: SapAtcFinding, key: string, compactObject: boolean) => {
    const isSelected = activeEntry?.key === key;
    return (
      <li
        className={cn(
          "group flex min-w-0 items-start justify-between gap-2 px-3 py-2 transition-colors hover:bg-accent/40",
          splitInspector && isSelected && "@[760px]/pr-workspace:bg-accent/60",
        )}
        data-atc-priority={f.priority}
        data-slot="sap-atc-finding-row"
        key={key}
      >
        <button
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => setSelectedKey(key)}
          type="button"
        >
          <SapBadge
            className="mt-0.5 shrink-0 font-mono"
            size="sm"
            variant={m.ATC_PRIORITY_VARIANT[f.priority]}
          >
            {f.priority}
          </SapBadge>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="min-w-0 break-words text-foreground text-xs leading-snug">
              {f.message}
            </span>
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {compactObject
                ? f.line > 0
                  ? `Строка ${f.line}`
                  : f.objectName
                : m.formatAtcFindingLocation(f)}
            </span>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
          {onOpenFinding && (
            <SapIconButton
              aria-label={`Перейти к коду ${m.formatAtcFindingLocation(f)}`}
              data-slot="sap-atc-open-code"
              icon={ArrowRightIcon}
              label="Перейти к коду"
              onClick={() => void onOpenFinding(f)}
              size="icon-xs"
            />
          )}
          {onFixFindings && (
            <SapIconButton
              aria-label={`Исправить с агентом: ${f.message}`}
              data-slot="sap-atc-fix-single"
              disabled={fixingKey !== ""}
              icon={SparklesIcon}
              label="Исправить с агентом"
              onClick={() => void handleFix([f], key)}
              size="icon-xs"
            />
          )}
        </div>
      </li>
    );
  };

  const findingsList =
    groupBy === "object" ? (
      <div className="divide-y divide-border/50" data-slot="sap-atc-findings-list">
        {groups.map((g) => {
          const isCollapsed = Boolean(collapsedGroups[g.objectKey]);
          return (
            <section data-atc-object-group={g.objectName} key={g.objectKey}>
              <button
                aria-expanded={!isCollapsed}
                className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 bg-muted/25 px-3 text-left font-mono text-2xs font-medium text-foreground transition-colors hover:bg-accent/50"
                onClick={() =>
                  setCollapsedGroups((prev) => ({
                    ...prev,
                    [g.objectKey]: !prev[g.objectKey],
                  }))
                }
                type="button"
              >
                {isCollapsed ? (
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 truncate">{g.objectName}</span>
                {g.findings.length > 1 && (
                  <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                    {g.findings.length}
                  </span>
                )}
              </button>
              {!isCollapsed && (
                <ul className="divide-y divide-border/40" role="list">
                  {g.findings.map((f, i) => renderFindingRow(f, findingKey(f, i), true))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    ) : (
      <ul className="divide-y divide-border/40" data-slot="sap-atc-findings-list" role="list">
        {filtered.map((f, i) => renderFindingRow(f, findingKey(f, i), false))}
      </ul>
    );

  return (
    <div
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground",
        className,
      )}
      data-atc-scope={scopeKind}
      data-slot={dataSlot}
    >
      <div
        className="flex h-8 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-border/60 border-b px-2.5"
        data-slot="sap-pr-atc-toolbar"
      >
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden">
          <div className="min-w-0 max-w-[140px] shrink" data-slot={variantSelectSlot}>
            <SapSelect
              ariaLabel="Вариант ATC проверки"
              className="w-full font-mono"
              disabled={controlledVariantsLoading || controlledLoading}
              onValueChange={(v) => onSelectedVariantChange?.(v)}
              options={variantOptions}
              placeholder={controlledVariantsLoading ? "Загрузка…" : "Вариант ATC"}
              size="compact"
              value={controlledSelectedVariant}
            />
          </div>
          {targetSelector}
          <span
            className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground @[760px]/pr-workspace:inline"
            data-slot="sap-atc-target-label"
          >
            {targetLabel}
          </span>
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-1">
          {targetMetaTime && (
            <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground tabular-nums @[760px]/pr-workspace:inline">
              {targetMetaTime}
            </span>
          )}
          <SapIconButton
            aria-label="Запустить проверку ATC"
            data-slot={runButtonSlot}
            disabled={controlledLoading || !onRunCheck}
            icon={controlledLoading ? LoaderCircleIcon : RefreshCwIcon}
            label="Запустить проверку ATC"
            onClick={() => void onRunCheck?.(controlledSelectedVariant)}
            size="icon-xs"
          />
          {HostPopover ? (
            <HostPopover
              align="end"
              data-slot="sap-pr-atc-filter-popover"
              onOpenChange={setFilterPopoverOpen}
              open={filterPopoverOpen}
              side="bottom"
              trigger={
                <SapIconButton
                  aria-label="Фильтры и группировка ATC"
                  data-slot="sap-pr-atc-filter-trigger"
                  icon={SlidersHorizontalIcon}
                  label="Фильтры и группировка"
                  size="icon-xs"
                  variant={hasActiveFilter ? "secondary" : "ghost"}
                />
              }
              width="auto"
            >
              {filterPanel}
            </HostPopover>
          ) : null}
          {findings.length > 0 && onFixFindings && (
            <SapIconButton
              aria-label="Исправить все замечания с агентом"
              data-slot="sap-atc-fix-with-agent"
              disabled={fixingKey !== ""}
              icon={SparklesIcon}
              label="Исправить все с агентом"
              onClick={() => void handleFix(filtered, "bulk")}
              size="icon-xs"
            />
          )}
        </div>
      </div>

      {(targetLabel || resultVariantHint) && (
        <div
          className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-border/50 border-b px-3 py-1 text-2xs text-muted-foreground @[760px]/pr-workspace:hidden"
          data-slot="sap-pr-atc-submeta"
        >
          <span className="min-w-0 truncate font-mono">{targetLabel}</span>
          <span className="shrink-0 font-mono tabular-nums">
            {resultVariantHint ?? targetMetaTime ?? ""}
          </span>
        </div>
      )}

      {resultVariantHint && (
        <div
          className="hidden min-w-0 shrink-0 items-center justify-between gap-2 border-border/50 border-b bg-muted/20 px-3 py-1 text-2xs text-muted-foreground @[760px]/pr-workspace:flex"
          data-slot="sap-pr-atc-variant-hint"
        >
          <span>{resultVariantHint}</span>
        </div>
      )}

      {controlledLoading && (
        <div className="shrink-0 border-border/60 border-b px-3 py-2" data-slot="sap-atc-progress">
          <SapPhasedProgressBar
            label={`Проверка ATC (${controlledSelectedVariant || "DEFAULT"})…`}
            pct={35}
            phase="checking_atc"
            state="running"
            tone="info"
            variant="card"
          />
        </div>
      )}

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {controlledError ? (
          <div className="p-3">
            <SapAlert
              action={
                onRunCheck ? (
                  <SapButton
                    disabled={controlledLoading}
                    onClick={() => void onRunCheck(controlledSelectedVariant)}
                    size="xs"
                    variant="outline"
                  >
                    Повторить
                  </SapButton>
                ) : undefined
              }
              size="compact"
              title="Ошибка ATC проверки"
              tone="danger"
            >
              {controlledError}
            </SapAlert>
          </div>
        ) : !controlledResult && controlledLoading ? null : !controlledResult ? (
          <SapEmptyState
            action={
              onRunCheck ? (
                <SapButton
                  disabled={controlledLoading}
                  onClick={() => void onRunCheck(controlledSelectedVariant)}
                  size="xs"
                  variant="outline"
                >
                  <PlayIcon aria-hidden className="size-3" />
                  <span>Запустить ATC</span>
                </SapButton>
              ) : undefined
            }
            compact
            description={`Запустите анализ для ${targetLabel}.`}
            icon={ShieldCheckIcon}
            title="Проверка ATC не запускалась"
          />
        ) : findings.length === 0 ? (
          <SapEmptyState
            compact
            description={`Вариант ${controlledResult.variant} не обнаружил замечаний.`}
            icon={ShieldCheckIcon}
            title="Замечаний ATC не найдено"
          />
        ) : filtered.length === 0 ? (
          <SapEmptyState
            action={
              <SapButton onClick={() => setPriorityFilter("all")} size="xs" variant="outline">
                Показать все ({summary.total})
              </SapButton>
            }
            compact
            title={`Нет замечаний с приоритетом ${effectivePriorityFilter}`}
          />
        ) : splitInspector ? (
          <div className="flex min-h-full min-w-0 flex-col @[760px]/pr-workspace:grid @[760px]/pr-workspace:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
            <div className="min-w-0 @[760px]/pr-workspace:border-border/60 @[760px]/pr-workspace:border-r">
              {findingsList}
            </div>
            {activeEntry && (
              <aside
                className="hidden min-w-0 flex-col gap-3 p-4 @[760px]/pr-workspace:flex"
                data-slot="sap-pr-atc-inspector"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <SapBadge
                    className="mt-0.5 shrink-0 font-mono"
                    size="sm"
                    variant={m.ATC_PRIORITY_VARIANT[activeEntry.finding.priority]}
                  >
                    {activeEntry.finding.priority}
                  </SapBadge>
                  <h3 className="min-w-0 break-words font-semibold text-foreground text-sm leading-snug">
                    {activeEntry.finding.message}
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
                  <span>
                    Объект:{" "}
                    <span className="font-mono text-foreground">
                      {activeEntry.finding.objectName}
                    </span>
                  </span>
                  {activeEntry.finding.line > 0 && (
                    <span className="tabular-nums">
                      Строка:{" "}
                      <span className="font-mono text-foreground">{activeEntry.finding.line}</span>
                    </span>
                  )}
                  {m.extractAtcCheckId(activeEntry.finding) && (
                    <span>
                      Проверка:{" "}
                      <span className="font-mono text-foreground">
                        {m.extractAtcCheckId(activeEntry.finding)}
                      </span>
                    </span>
                  )}
                </div>
                {activeEntry.finding.checkTitle &&
                  activeEntry.finding.checkTitle !== activeEntry.finding.message && (
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {activeEntry.finding.checkTitle}
                    </p>
                  )}
                {activeEntry.finding.snippet && (
                  <div
                    className="flex min-w-0 items-start gap-2.5 rounded-md border border-border/60 bg-[var(--code-background,var(--muted))] px-3 py-2 font-mono text-2xs leading-relaxed"
                    data-slot="sap-atc-finding-snippet"
                  >
                    {activeEntry.finding.line > 0 && (
                      <span className="shrink-0 select-none text-muted-foreground tabular-nums">
                        {activeEntry.finding.line}
                      </span>
                    )}
                    <code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-foreground">
                      {activeEntry.finding.snippet}
                    </code>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {onOpenFinding && (
                    <SapButton
                      data-slot="sap-pr-atc-inspector-open"
                      onClick={() => void onOpenFinding(activeEntry.finding)}
                      size="xs"
                      variant="outline"
                    >
                      <ArrowRightIcon aria-hidden className="size-3" />
                      <span>
                        {activeEntry.finding.line > 0
                          ? `Перейти к строке ${activeEntry.finding.line}`
                          : "Открыть код"}
                      </span>
                    </SapButton>
                  )}
                  {onFixFindings && (
                    <SapButton
                      data-slot="sap-pr-atc-inspector-fix"
                      disabled={fixingKey !== ""}
                      onClick={() => void handleFix([activeEntry.finding], activeEntry.key)}
                      pending={fixingKey === activeEntry.key}
                      pendingLabel="Отправка…"
                      size="xs"
                      variant="default"
                    >
                      <SparklesIcon aria-hidden className="size-3" />
                      <span>Исправить с агентом</span>
                    </SapButton>
                  )}
                </div>
              </aside>
            )}
          </div>
        ) : (
          findingsList
        )}
      </div>
    </div>
  );
}

function StandaloneAtcChecksPane(p: {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly scopeKind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly initialVariant?: string | undefined;
  readonly initialVariants?: readonly SapAtcVariant[] | undefined;
  readonly initialResult?: SapAtcCheckResult | null | undefined;
  readonly initialVisibleCount?: number | undefined;
  readonly autoRun?: boolean | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly profileId?: string | undefined;
  readonly className?: string | undefined;
}) {
  const {
    workspaceId,
    client,
    nav,
    scopeKind,
    objectType,
    objectName,
    packageName,
    trkorr,
    initialVariant,
    initialVariants,
    initialResult = null,
    initialVisibleCount = 4,
    autoRun = true,
    profile,
    profileId,
    className,
  } = p;
  const scope: SapAtcScope = {
    kind: scopeKind,
    ...(trkorr?.trim() ? { trkorr: trkorr.trim() } : {}),
    ...(packageName?.trim() ? { package: packageName.trim() } : {}),
    ...(objectType?.trim() ? { objectType: objectType.trim() } : {}),
    ...(objectName?.trim() ? { objectName: objectName.trim() } : {}),
  };
  const targetLabel = m.formatAtcTargetLabel(scope);
  const seedVariant = initialVariant?.trim() || initialResult?.variant?.trim() || "";
  const [variants, setVariants] = useState<readonly SapAtcVariant[]>(() =>
    initialVariants?.length
      ? initialVariants
      : seedVariant
        ? [{ name: seedVariant, isDefault: true }]
        : [],
  );
  const [selectedVariant, setSelectedVariant] = useState(
    () =>
      seedVariant ||
      initialVariants?.find((v) => v.isDefault)?.name ||
      initialVariants?.[0]?.name ||
      "",
  );
  const [loadingVariants, setLoadingVariants] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SapAtcCheckResult | null>(() =>
    initialResult ? m.normalizeAtcCheckResult(initialResult, scope) : null,
  );
  const [errorState, setErrorState] = useState<ReturnType<typeof m.formatAtcErrorMessage> | null>(
    null,
  );
  const [priorityFilter, setPriorityFilter] = useState<m.AtcPriorityFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const [fixingKey, setFixingKey] = useState("");
  const [openingKey, setOpeningKey] = useState("");

  const abortsRef = useRef<{ v?: AbortController; c?: AbortController; o?: AbortController }>({});
  const locksRef = useRef({
    autoRan: Boolean(initialResult),
    running: false,
    fixing: false,
    opening: false,
    mounted: true,
  });

  const runCheck = useCallback(
    async (variantOverride?: string) => {
      if (locksRef.current.running) return;
      locksRef.current.running = true;
      abortsRef.current.c?.abort();
      const ctrl = (abortsRef.current.c = new AbortController());
      setRunning(true);
      setErrorState(null);
      try {
        const res = await m.requestAtcCheck(
          client,
          {
            workspaceId,
            scopeKind,
            objectType,
            objectName,
            packageName,
            trkorr,
            checkVariant: (variantOverride ?? selectedVariant).trim(),
            profileId,
          },
          { signal: ctrl.signal, timeoutMs: 120_000 },
        );
        if (ctrl.signal.aborted) return;
        setResult(res);
        if (res.variant && !selectedVariant) setSelectedVariant(res.variant);
      } catch (cause) {
        if (!ctrl.signal.aborted) setErrorState(m.formatAtcErrorMessage(cause));
      } finally {
        locksRef.current.running = false;
        if (!ctrl.signal.aborted) setRunning(false);
      }
    },
    [
      client,
      objectName,
      objectType,
      packageName,
      profileId,
      scopeKind,
      selectedVariant,
      trkorr,
      workspaceId,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ATC check variants on mount and triggers initial check when autoRun is enabled
  useEffect(() => {
    if (initialResult && initialVariants?.length) return;
    abortsRef.current.v?.abort();
    const ctrl = (abortsRef.current.v = new AbortController());
    void (async () => {
      let def = seedVariant;
      if (!initialVariants?.length) {
        setLoadingVariants(true);
        try {
          const raw = await client.request(
            "sap.atc.variants",
            { workspaceId, ...(profileId ? { profileId } : {}) },
            {
              signal: ctrl.signal,
              timeoutMs: 30_000,
              caller: { surface: "panel", contributionId: "sap", workspaceId },
            },
          );
          if (ctrl.signal.aborted) return;
          const norm = m.normalizeAtcVariantsResult(raw);
          setVariants(norm.variants);
          if (!def && norm.defaultVariant) def = norm.defaultVariant;
          if (def) setSelectedVariant(def);
        } catch {
          // Graceful fallback to backend default variant.
        } finally {
          if (!ctrl.signal.aborted) setLoadingVariants(false);
        }
      }
      if (!ctrl.signal.aborted && autoRun && !locksRef.current.autoRan) {
        locksRef.current.autoRan = true;
        await runCheck(def);
      }
    })();
    return () => ctrl.abort();
  }, [
    autoRun,
    client,
    initialResult,
    initialVariants,
    profileId,
    runCheck,
    seedVariant,
    workspaceId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ATC RPCs and resets lock refs on unmount
  useEffect(() => {
    const locks = locksRef.current;
    const aborts = abortsRef.current;
    locks.mounted = true;
    return () => {
      locks.mounted = false;
      aborts.v?.abort();
      aborts.c?.abort();
      aborts.o?.abort();
      locks.running = locks.fixing = locks.opening = false;
    };
  }, []);

  const openFinding = async (finding: SapAtcFinding, rowKey: string) => {
    if (locksRef.current.opening || !finding.objectName.trim()) return;
    locksRef.current.opening = true;
    abortsRef.current.o?.abort();
    const ctrl = (abortsRef.current.o = new AbortController());
    setOpeningKey(rowKey);
    try {
      await m.openAtcFindingSource({
        client,
        nav,
        workspaceId,
        profileId,
        finding,
        signal: ctrl.signal,
      });
    } finally {
      locksRef.current.opening = false;
      if (!ctrl.signal.aborted) setOpeningKey("");
    }
  };

  const dispatchFix = async (items: readonly SapAtcFinding[], key: string) => {
    if (!items.length || locksRef.current.fixing) return;
    locksRef.current.fixing = true;
    setFixingKey(key);
    try {
      const environment = normalizeSapLandscapeEnv(result?.env, profile);
      await m.dispatchAtcFixToAgent(nav, {
        scope: result?.scope ?? scope,
        findings: items,
        variant: result?.variant || selectedVariant || undefined,
        ...(environment ? { environment } : {}),
      });
    } finally {
      locksRef.current.fixing = false;
      if (locksRef.current.mounted) setFixingKey("");
    }
  };

  const findings = result?.findings ?? [];
  const summary = m.summarizeAtcFindings(findings, result?.summary);
  const filtered = m.filterAtcFindings(findings, priorityFilter);
  const limit = Math.max(1, initialVisibleCount);
  const visible = showAll ? filtered : filtered.slice(0, limit);
  const p1 = findings.filter((f) => f.priority === "P1");
  const bulkFix = p1.length ? p1 : filtered;
  const chips: readonly [m.AtcPriorityFilter, string, number, string][] = [
    ["all", "Все", summary.total, "text-foreground"],
    ["P1", "P1", summary.p1, summary.p1 > 0 ? "text-error-foreground" : "text-muted-foreground"],
    ["P2", "P2", summary.p2, summary.p2 > 0 ? "text-warning-foreground" : "text-muted-foreground"],
    ["P3", "P3", summary.p3, "text-muted-foreground"],
  ];

  return (
    <div
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground",
        className,
      )}
      data-atc-scope={scopeKind}
      data-slot="sap-atc-checks-pane"
    >
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2 overflow-hidden")}
        data-slot="sap-atc-header"
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <h2 className="truncate font-semibold text-foreground text-xs">ATC проверки</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SapSelect
            ariaLabel="Вариант ATC проверки"
            className="w-36 font-mono sm:w-40"
            disabled={loadingVariants || running}
            onValueChange={setSelectedVariant}
            options={variants.map((v) => ({ value: v.name, label: v.name }))}
            placeholder={loadingVariants ? "Загрузка…" : "Вариант ATC"}
            size="compact"
            value={selectedVariant}
          />
          <SapButton
            data-slot="sap-atc-run-button"
            disabled={running}
            onClick={() => void runCheck()}
            pending={running}
            pendingLabel="Проверяем…"
            size="compact"
            variant="default"
          >
            <PlayIcon aria-hidden className="size-3.5" />
            <span>Запустить</span>
          </SapButton>
        </div>
      </div>

      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-muted/20 px-3.5 py-1.5"
        data-slot="sap-atc-filter-bar"
      >
        <div
          aria-label="Фильтр по приоритету ATC"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {chips.map(([id, label, count, tone]) => {
            const active = priorityFilter === id;
            return (
              <button
                aria-selected={active}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs leading-none tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-border/80 bg-background font-medium text-foreground shadow-2xs"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                )}
                data-atc-filter={id}
                key={id}
                onClick={() => {
                  setPriorityFilter(id);
                  setShowAll(false);
                }}
                role="tab"
                type="button"
              >
                <span>{label}</span>
                <span className={cn("font-mono text-2xs", active ? tone : "opacity-80")}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex min-w-0 items-center gap-2 text-2xs tabular-nums">
          <span
            className="truncate font-mono text-muted-foreground"
            data-slot="sap-atc-target-label"
          >
            {targetLabel}
          </span>
          {result && (
            <span
              className={cn(
                "shrink-0 font-medium",
                summary.blockingP1Count > 0 ? "text-error-foreground" : "text-success-foreground",
              )}
              data-slot="sap-atc-blocking-indicator"
            >
              {summary.blockingP1Count > 0
                ? `${summary.blockingP1Count}× P1 блокируют`
                : "Без блокирующих P1"}
            </span>
          )}
        </div>
      </div>

      {running && (
        <div
          className="shrink-0 border-border/60 border-b bg-background px-3.5 py-2.5"
          data-slot="sap-atc-progress"
        >
          <SapPhasedProgressBar
            label={`Проверка ATC (${selectedVariant || "DEFAULT"})…`}
            pct={35}
            phase="checking_atc"
            rightLabel={targetLabel}
            state="running"
            steps={[]}
            tone="info"
            variant="detail"
          />
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className={cn("min-h-full", running && "pointer-events-none select-none opacity-60")}>
          {errorState ? (
            <div className="p-3.5">
              <SapAlert
                action={
                  <SapButton
                    disabled={running}
                    onClick={() => void runCheck()}
                    pending={running}
                    pendingLabel="Проверяем…"
                    size="xs"
                    variant="outline"
                  >
                    Повторить
                  </SapButton>
                }
                size="compact"
                title={errorState.title}
                tone={errorState.unavailable ? "warning" : "danger"}
              >
                {errorState.message}
              </SapAlert>
            </div>
          ) : !result && running ? null : !result ? (
            <SapEmptyState
              action={
                <SapButton
                  disabled={running}
                  onClick={() => void runCheck()}
                  pending={running}
                  pendingLabel="Проверяем…"
                  size="sm"
                  variant="default"
                >
                  <PlayIcon aria-hidden className="size-3.5" />
                  Запустить ATC проверку
                </SapButton>
              }
              compact
              description={`Выберите вариант проверки и запустите анализ для ${targetLabel}.`}
              icon={ShieldCheckIcon}
              title="Проверка не запускалась"
            />
          ) : findings.length === 0 ? (
            <SapEmptyState
              compact
              description={`Вариант ${result.variant} не обнаружил замечаний для ${targetLabel}.`}
              icon={ShieldCheckIcon}
              title="Замечаний ATC не найдено"
            />
          ) : filtered.length === 0 ? (
            <SapEmptyState
              action={
                <SapButton onClick={() => setPriorityFilter("all")} size="xs" variant="outline">
                  Показать все ({summary.total})
                </SapButton>
              }
              compact
              title={`Нет замечаний с приоритетом ${priorityFilter}`}
            />
          ) : (
            <ul
              className="flex flex-col divide-y divide-border/50"
              data-slot="sap-atc-findings-list"
            >
              {visible.map((f, i) => {
                const key = `${f.priority}:${f.objectName}:${f.line}:${i}`;
                const cid = m.extractAtcCheckId(f);
                const headline =
                  cid && !f.message.includes(cid) ? `${f.message} (${cid})` : f.message;
                return (
                  <li
                    className="group flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5 transition-colors hover:bg-accent/25"
                    data-atc-priority={f.priority}
                    data-slot="sap-atc-finding-row"
                    key={key}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <SapBadge
                          className="shrink-0 font-mono"
                          size="sm"
                          variant={m.ATC_PRIORITY_VARIANT[f.priority]}
                        >
                          {f.priority}
                        </SapBadge>
                        <button
                          aria-busy={openingKey === key || undefined}
                          className="group/loc inline-flex min-w-0 cursor-pointer items-center gap-1 truncate font-mono font-medium text-foreground text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                          data-slot="sap-atc-finding-location"
                          disabled={openingKey !== ""}
                          onClick={() => void openFinding(f, key)}
                          type="button"
                        >
                          <span className="truncate">{m.formatAtcFindingLocation(f)}</span>
                          {openingKey === key ? (
                            <LoaderCircleIcon
                              aria-hidden
                              className="size-3 shrink-0 text-muted-foreground sap-spinner"
                            />
                          ) : (
                            <ArrowUpRightIcon
                              aria-hidden
                              className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/loc:opacity-100"
                            />
                          )}
                        </button>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {i === 0 && bulkFix.length > 0 ? (
                          <SapButton
                            data-slot="sap-atc-fix-with-agent"
                            disabled={fixingKey !== ""}
                            onClick={() => void dispatchFix(bulkFix, "bulk")}
                            pending={fixingKey === "bulk"}
                            pendingLabel="Отправка…"
                            size="xs"
                            variant="outline"
                          >
                            <SparklesIcon aria-hidden className="size-3" />
                            <span>Исправить с агентом</span>
                          </SapButton>
                        ) : f.priority !== "P3" ? (
                          <SapButton
                            data-slot="sap-atc-fix-single"
                            disabled={fixingKey !== ""}
                            onClick={() => void dispatchFix([f], key)}
                            pending={fixingKey === key}
                            pendingLabel="Отправка…"
                            size="xs"
                            variant="ghost-muted"
                          >
                            Исправить
                          </SapButton>
                        ) : (
                          <SapButton
                            data-slot="sap-atc-open-code"
                            disabled={openingKey !== ""}
                            onClick={() => void openFinding(f, key)}
                            pending={openingKey === key}
                            pendingLabel="Открываем…"
                            size="xs"
                            variant="ghost-muted"
                          >
                            <span>Код</span>
                            <ArrowUpRightIcon aria-hidden className="size-3" />
                          </SapButton>
                        )}
                      </div>
                    </div>
                    <p className="break-words text-foreground text-xs leading-snug">{headline}</p>
                    {f.snippet && (
                      <div
                        className="flex min-w-0 items-start gap-2.5 rounded-md border border-border/50 bg-[var(--code-background,var(--muted))] px-2.5 py-1.5 font-mono text-2xs leading-relaxed"
                        data-slot="sap-atc-finding-snippet"
                      >
                        {f.line > 0 && (
                          <span className="shrink-0 select-none text-muted-foreground tabular-nums">
                            {f.line}
                          </span>
                        )}
                        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-foreground/90">
                          {f.snippet}
                        </code>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {result && filtered.length > 0 && (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-t px-3.5 py-2 text-2xs text-muted-foreground tabular-nums"
          data-slot="sap-atc-footer"
        >
          <span>{`Показаны ${visible.length} из ${filtered.length} замечаний`}</span>
          {filtered.length > limit && (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-atc-toggle-all"
              onClick={() => setShowAll((c) => !c)}
              type="button"
            >
              <span>{showAll ? "Свернуть" : "Показать все"}</span>
              {showAll ? (
                <ChevronUpIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
