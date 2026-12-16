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
  requestAtcCheck,
  summarizeAtcFindings,
  type AtcPriorityFilter,
} from "./atcModel";

const DEFAULT_VISIBLE_FINDINGS = 4;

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

function priorityBadgeVariant(priority: SapAtcPriority): "error" | "warning" | "secondary" {
  if (priority === "P1") return "error";
  if (priority === "P2") return "warning";
  return "secondary";
}

function buildScope(props: {
  readonly scopeKind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly trkorr?: string | undefined;
}): SapAtcScope {
  if (props.scopeKind === "transport") {
    const trkorr = props.trkorr?.trim();
    return { kind: "transport", ...(trkorr ? { trkorr } : {}) };
  }
  if (props.scopeKind === "package") {
    const pkg = props.packageName?.trim();
    return { kind: "package", ...(pkg ? { package: pkg } : {}) };
  }
  const objectType = props.objectType?.trim();
  const objectName = props.objectName?.trim();
  return {
    kind: "object",
    ...(objectType ? { objectType } : {}),
    ...(objectName ? { objectName } : {}),
  };
}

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
  initialVisibleCount = DEFAULT_VISIBLE_FINDINGS,
  autoRun = true,
  profile,
  profileId,
  className,
}: AtcChecksPaneProps) {
  const scope = buildScope({ scopeKind, objectType, objectName, packageName, trkorr });
  const targetLabel = formatAtcTargetLabel(scope);
  const [variants, setVariants] = useState<readonly SapAtcVariant[]>(() => {
    if (initialVariants && initialVariants.length > 0) return initialVariants;
    const seed = initialVariant?.trim() || initialResult?.variant?.trim() || "";
    return seed ? [{ name: seed, isDefault: true }] : [];
  });
  const [selectedVariant, setSelectedVariant] = useState(
    () =>
      initialVariant?.trim() ||
      initialResult?.variant?.trim() ||
      initialVariants?.find((item) => item.isDefault)?.name ||
      initialVariants?.[0]?.name ||
      "",
  );
  const [loadingVariants, setLoadingVariants] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SapAtcCheckResult | null>(() =>
    initialResult ? normalizeAtcCheckResult(initialResult, scope) : null,
  );
  const [errorState, setErrorState] = useState<{
    readonly unavailable: boolean;
    readonly title: string;
    readonly message: string;
  } | null>(null);
  const [priorityFilter, setPriorityFilter] = useState<AtcPriorityFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const [fixingKey, setFixingKey] = useState("");
  const [openingKey, setOpeningKey] = useState("");

  const variantsAbortRef = useRef<AbortController | null>(null);
  const checkAbortRef = useRef<AbortController | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);
  const autoRanRef = useRef(Boolean(initialResult));
  const runningRef = useRef(false);
  const fixingRef = useRef(false);
  const openingRef = useRef(false);
  const mountedRef = useRef(true);

  const runCheck = useCallback(
    async (variantOverride?: string) => {
      if (runningRef.current) return;
      runningRef.current = true;
      checkAbortRef.current?.abort();
      const controller = new AbortController();
      checkAbortRef.current = controller;
      setRunning(true);
      setErrorState(null);
      const effectiveVariant = (variantOverride ?? selectedVariant).trim();
      try {
        const normalized = await requestAtcCheck(
          client,
          {
            workspaceId,
            scopeKind,
            objectType,
            objectName,
            packageName,
            trkorr,
            checkVariant: effectiveVariant,
            profileId,
          },
          { signal: controller.signal, timeoutMs: 120_000 },
        );
        if (controller.signal.aborted) return;
        setResult(normalized);
        if (normalized.variant && !selectedVariant) {
          setSelectedVariant(normalized.variant);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setErrorState(formatAtcErrorMessage(cause));
      } finally {
        runningRef.current = false;
        if (!controller.signal.aborted) setRunning(false);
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
    if (initialResult && initialVariants && initialVariants.length > 0) return;
    variantsAbortRef.current?.abort();
    const controller = new AbortController();
    variantsAbortRef.current = controller;

    const init = async () => {
      let resolvedDefault = initialVariant?.trim() || initialResult?.variant?.trim() || "";
      if (!initialVariants || initialVariants.length === 0) {
        setLoadingVariants(true);
        try {
          const rawVariants = await client.request(
            "sap.atc.variants",
            {
              workspaceId,
              ...(profileId ? { profileId } : {}),
            },
            {
              signal: controller.signal,
              timeoutMs: 30_000,
              caller: { surface: "panel", contributionId: "sap", workspaceId },
            },
          );
          if (controller.signal.aborted) return;
          const normalized = normalizeAtcVariantsResult(rawVariants);
          setVariants(normalized.variants);
          if (!resolvedDefault && normalized.defaultVariant) {
            resolvedDefault = normalized.defaultVariant;
          }
          if (resolvedDefault) {
            setSelectedVariant(resolvedDefault);
          }
        } catch {
          // Graceful fallback: check can still run with default variant on the backend.
        } finally {
          if (!controller.signal.aborted) setLoadingVariants(false);
        }
      }
      if (!controller.signal.aborted && autoRun && !autoRanRef.current) {
        autoRanRef.current = true;
        await runCheck(resolvedDefault);
      }
    };

    void init();

    return () => {
      controller.abort();
    };
  }, [
    autoRun,
    client,
    initialResult,
    initialVariant,
    initialVariants,
    profileId,
    runCheck,
    workspaceId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ATC RPCs and resets lock refs on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      variantsAbortRef.current?.abort();
      checkAbortRef.current?.abort();
      openAbortRef.current?.abort();
      runningRef.current = false;
      fixingRef.current = false;
      openingRef.current = false;
    };
  }, []);

  const openFindingSource = useCallback(
    async (finding: SapAtcFinding, rowKey: string) => {
      const targetName = finding.objectName.trim().toUpperCase();
      const targetType = finding.objectType.trim().toUpperCase() || "CLAS";
      const line = finding.line > 0 ? finding.line : undefined;
      if (!targetName || openingRef.current) return;

      openingRef.current = true;
      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      setOpeningKey(rowKey);

      try {
        if (!profileId) {
          try {
            const local = await client.request(
              "sap.openLocal",
              { workspaceId, object: { type: targetType, name: targetName } },
              {
                signal: controller.signal,
                timeoutMs: 25_000,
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

        try {
          const remote = await client.request(
            "sap.repository.openSource",
            {
              workspaceId,
              object: { type: targetType, name: targetName },
              ...(profileId ? { profileId } : {}),
            },
            {
              signal: controller.signal,
              timeoutMs: 45_000,
              caller: { surface: "panel", contributionId: "repository", workspaceId },
            },
          );
          if (controller.signal.aborted) return;
          if (remote?.path) {
            nav.openLocalFile(remote.path, line);
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
        }

        nav.openObjectDefinition({ type: targetType, name: targetName });
      } finally {
        openingRef.current = false;
        if (!controller.signal.aborted) setOpeningKey("");
      }
    },
    [client, nav, profileId, workspaceId],
  );

  const dispatchFix = useCallback(
    async (findingsToFix: readonly SapAtcFinding[], key: string) => {
      if (findingsToFix.length === 0 || fixingRef.current) return;
      fixingRef.current = true;
      setFixingKey(key);
      try {
        const environment = normalizeSapLandscapeEnv(result?.env, profile);
        const event = buildAtcFixActionEvent({
          scope: result?.scope ?? scope,
          findings: findingsToFix,
          variant: result?.variant || selectedVariant || undefined,
          ...(environment ? { environment } : {}),
        });
        const outcome = await dispatchSapAgentActionViaNav(
          nav,
          event,
          useSapStore.getState().agentDeliveryMode,
        );
        if (mountedRef.current && outcome.status === "sent") {
          nav.notify?.({
            title: "Замечания ATC переданы агенту",
            body: `Отправлено замечаний: ${findingsToFix.length}`,
            tone: "success",
          });
        }
      } finally {
        fixingRef.current = false;
        if (mountedRef.current) setFixingKey("");
      }
    },
    [nav, profile, result, scope, selectedVariant],
  );

  const findings = result?.findings ?? [];
  const summary = summarizeAtcFindings(findings, result?.summary);
  const filteredFindings = filterAtcFindings(findings, priorityFilter);
  const limit = Math.max(1, initialVisibleCount);
  const visibleFindings = showAll ? filteredFindings : filteredFindings.slice(0, limit);
  const hasOverflow = filteredFindings.length > limit;
  const p1Findings = findings.filter((item) => item.priority === "P1");
  const bulkFixFindings = p1Findings.length > 0 ? p1Findings : filteredFindings;

  const variantOptions = variants.map((variant) => ({
    value: variant.name,
    label: variant.name,
  }));

  const filterChips: readonly {
    readonly id: AtcPriorityFilter;
    readonly label: string;
    readonly count: number;
    readonly toneClass: string;
  }[] = [
    { id: "all", label: "Все", count: summary.total, toneClass: "text-foreground" },
    {
      id: "P1",
      label: "P1",
      count: summary.p1,
      toneClass: summary.p1 > 0 ? "text-error-foreground" : "text-muted-foreground",
    },
    {
      id: "P2",
      label: "P2",
      count: summary.p2,
      toneClass: summary.p2 > 0 ? "text-warning-foreground" : "text-muted-foreground",
    },
    { id: "P3", label: "P3", count: summary.p3, toneClass: "text-muted-foreground" },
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
            options={variantOptions}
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
          className="flex flex-wrap items-center gap-1"
          role="tablist"
          aria-label="Фильтр по приоритету ATC"
        >
          {filterChips.map((chip) => {
            const active = priorityFilter === chip.id;
            return (
              <button
                aria-selected={active}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs leading-none tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-border/80 bg-background font-medium text-foreground shadow-2xs"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                )}
                data-atc-filter={chip.id}
                key={chip.id}
                onClick={() => {
                  setPriorityFilter(chip.id);
                  setShowAll(false);
                }}
                role="tab"
                type="button"
              >
                <span>{chip.label}</span>
                <span className={cn("font-mono text-2xs", active ? chip.toneClass : "opacity-80")}>
                  {chip.count}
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
          {result ? (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              {summary.blockingP1Count > 0 ? (
                <span
                  className="shrink-0 font-medium text-error-foreground"
                  data-slot="sap-atc-blocking-indicator"
                >
                  {`${summary.blockingP1Count}× P1 блокируют`}
                </span>
              ) : (
                <span
                  className="shrink-0 font-medium text-success-foreground"
                  data-slot="sap-atc-blocking-indicator"
                >
                  Без блокирующих P1
                </span>
              )}
            </>
          ) : null}
        </div>
      </div>

      {running ? (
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
      ) : null}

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
          ) : filteredFindings.length === 0 ? (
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
              {visibleFindings.map((finding, index) => {
                const rowKey = `${finding.priority}:${finding.objectName}:${finding.line}:${index}`;
                const location = formatAtcFindingLocation(finding);
                const checkId = extractAtcCheckId(finding);
                const showBulkAgentCta = index === 0 && bulkFixFindings.length > 0;
                const isP3 = finding.priority === "P3";
                const headline =
                  checkId && !finding.message.includes(checkId)
                    ? `${finding.message} (${checkId})`
                    : finding.message;

                return (
                  <li
                    className="group flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5 transition-colors hover:bg-accent/25"
                    data-atc-priority={finding.priority}
                    data-slot="sap-atc-finding-row"
                    key={rowKey}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <SapBadge
                          className="shrink-0 font-mono"
                          size="sm"
                          variant={priorityBadgeVariant(finding.priority)}
                        >
                          {finding.priority}
                        </SapBadge>
                        <button
                          aria-busy={openingKey === rowKey || undefined}
                          className="group/loc inline-flex min-w-0 cursor-pointer items-center gap-1 truncate font-mono font-medium text-foreground text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                          data-slot="sap-atc-finding-location"
                          disabled={openingKey !== ""}
                          onClick={() => void openFindingSource(finding, rowKey)}
                          type="button"
                        >
                          <span className="truncate">{location}</span>
                          {openingKey === rowKey ? (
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
                        {showBulkAgentCta ? (
                          <SapButton
                            data-slot="sap-atc-fix-with-agent"
                            disabled={fixingKey !== ""}
                            onClick={() => void dispatchFix(bulkFixFindings, "bulk")}
                            pending={fixingKey === "bulk"}
                            pendingLabel="Отправка…"
                            size="xs"
                            variant="outline"
                          >
                            <SparklesIcon aria-hidden className="size-3" />
                            <span>Исправить с агентом</span>
                          </SapButton>
                        ) : !isP3 ? (
                          <SapButton
                            data-slot="sap-atc-fix-single"
                            disabled={fixingKey !== ""}
                            onClick={() => void dispatchFix([finding], rowKey)}
                            pending={fixingKey === rowKey}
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
                            onClick={() => void openFindingSource(finding, rowKey)}
                            pending={openingKey === rowKey}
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

                    {finding.snippet ? (
                      <div
                        className="flex min-w-0 items-start gap-2.5 rounded-md border border-border/50 bg-[var(--code-background,var(--muted))] px-2.5 py-1.5 font-mono text-2xs leading-relaxed"
                        data-slot="sap-atc-finding-snippet"
                      >
                        {finding.line > 0 ? (
                          <span className="shrink-0 select-none text-muted-foreground tabular-nums">
                            {finding.line}
                          </span>
                        ) : null}
                        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-foreground/90">
                          {finding.snippet}
                        </code>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {result && filteredFindings.length > 0 ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-t px-3.5 py-2 text-2xs text-muted-foreground tabular-nums"
          data-slot="sap-atc-footer"
        >
          <span>{`Показаны ${visibleFindings.length} из ${filteredFindings.length} замечаний`}</span>
          {hasOverflow ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-atc-toggle-all"
              onClick={() => setShowAll((current) => !current)}
              type="button"
            >
              <span>{showAll ? "Свернуть" : "Показать все"}</span>
              {showAll ? (
                <ChevronUpIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
              )}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
