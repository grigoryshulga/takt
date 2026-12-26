import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  LoaderCircleIcon,
  PlayIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TargetProfile } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcPriority,
  SapAtcScope,
  SapAtcScopeKind,
  SapAtcVariant,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapSelect } from "../core/ui/SapSelect";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import {
  buildAtcFixActionEvent,
  extractAtcCheckId,
  filterAtcFindings,
  formatAtcErrorMessage,
  formatAtcFindingLocation,
  formatAtcTargetLabel,
  normalizeAtcCheckResult,
  normalizeAtcVariantsResult,
  openAtcFindingSource,
  requestAtcCheck,
  summarizeAtcFindings,
  type AtcPriorityFilter,
} from "./atcModel";

export interface AtcChecksPaneProps {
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
}

const PRIORITY_VARIANT: Record<SapAtcPriority, "error" | "warning" | "secondary"> = {
  P1: "error",
  P2: "warning",
  P3: "secondary",
};

export function AtcChecksPane({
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
}: AtcChecksPaneProps) {
  const scope: SapAtcScope = {
    kind: scopeKind,
    ...(trkorr?.trim() ? { trkorr: trkorr.trim() } : {}),
    ...(packageName?.trim() ? { package: packageName.trim() } : {}),
    ...(objectType?.trim() ? { objectType: objectType.trim() } : {}),
    ...(objectName?.trim() ? { objectName: objectName.trim() } : {}),
  };
  const targetLabel = formatAtcTargetLabel(scope);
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
    initialResult ? normalizeAtcCheckResult(initialResult, scope) : null,
  );
  const [errorState, setErrorState] = useState<ReturnType<typeof formatAtcErrorMessage> | null>(
    null,
  );
  const [priorityFilter, setPriorityFilter] = useState<AtcPriorityFilter>("all");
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
      const ctrl = new AbortController();
      abortsRef.current.c = ctrl;
      setRunning(true);
      setErrorState(null);
      try {
        const res = await requestAtcCheck(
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
        if (!ctrl.signal.aborted) setErrorState(formatAtcErrorMessage(cause));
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
    const ctrl = new AbortController();
    abortsRef.current.v = ctrl;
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
          const norm = normalizeAtcVariantsResult(raw);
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
    const ctrl = new AbortController();
    abortsRef.current.o = ctrl;
    setOpeningKey(rowKey);
    try {
      await openAtcFindingSource({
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
      const event = buildAtcFixActionEvent({
        scope: result?.scope ?? scope,
        findings: items,
        variant: result?.variant || selectedVariant || undefined,
        ...(environment ? { environment } : {}),
      });
      const out = await dispatchSapAgentActionViaNav(
        nav,
        event,
        useSapStore.getState().agentDeliveryMode,
      );
      if (locksRef.current.mounted && out.status === "sent") {
        nav.notify?.({
          title: "Замечания ATC переданы агенту",
          body: `Отправлено замечаний: ${items.length}`,
          tone: "success",
        });
      }
    } finally {
      locksRef.current.fixing = false;
      if (locksRef.current.mounted) setFixingKey("");
    }
  };

  const findings = result?.findings ?? [];
  const summary = summarizeAtcFindings(findings, result?.summary);
  const filtered = filterAtcFindings(findings, priorityFilter);
  const limit = Math.max(1, initialVisibleCount);
  const visible = showAll ? filtered : filtered.slice(0, limit);
  const p1 = findings.filter((f) => f.priority === "P1");
  const bulkFix = p1.length ? p1 : filtered;
  const chips: readonly { id: AtcPriorityFilter; label: string; count: number; tone: string }[] = [
    { id: "all", label: "Все", count: summary.total, tone: "text-foreground" },
    {
      id: "P1",
      label: "P1",
      count: summary.p1,
      tone: summary.p1 > 0 ? "text-error-foreground" : "text-muted-foreground",
    },
    {
      id: "P2",
      label: "P2",
      count: summary.p2,
      tone: summary.p2 > 0 ? "text-warning-foreground" : "text-muted-foreground",
    },
    { id: "P3", label: "P3", count: summary.p3, tone: "text-muted-foreground" },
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
          {chips.map((c) => {
            const active = priorityFilter === c.id;
            return (
              <button
                aria-selected={active}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs leading-none tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-border/80 bg-background font-medium text-foreground shadow-2xs"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                )}
                data-atc-filter={c.id}
                key={c.id}
                onClick={() => {
                  setPriorityFilter(c.id);
                  setShowAll(false);
                }}
                role="tab"
                type="button"
              >
                <span>{c.label}</span>
                <span className={cn("font-mono text-2xs", active ? c.tone : "opacity-80")}>
                  {c.count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-2xs tabular-nums">
          <span
            className="truncate font-mono text-muted-foreground"
            data-slot="sap-atc-target-label"
          >
            {targetLabel}
          </span>
          {result && (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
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
            </>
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
                const cid = extractAtcCheckId(f);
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
                          variant={PRIORITY_VARIANT[f.priority]}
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
                          <span className="truncate">{formatAtcFindingLocation(f)}</span>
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
