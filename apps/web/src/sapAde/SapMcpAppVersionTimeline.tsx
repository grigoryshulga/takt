/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge, SapCheckbox } from "@sap-ade/ui/ui";
import { ArrowUpRight, History } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { SapObjectVersionItem, SapVersionTimelinePayload } from "./sapMcpApps";
import { normalizeSapMcpAppEnv } from "./sapMcpAppSummary";
import { SapMcpAppV150Shell } from "./SapMcpAppV150Shell";

export const SAP_VERSION_TIMELINE_TITLE = "История версий";
export const SAP_VERSION_TIMELINE_ERROR_FALLBACK = "Не удалось загрузить историю версий.";

export interface SapMcpAppVersionTimelineCardProps {
  readonly payload: SapVersionTimelinePayload;
  readonly pageSize?: number | undefined;
  readonly state?: "ready" | "loading" | "error" | undefined;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenDiff?:
    | ((from: SapObjectVersionItem, to: SapObjectVersionItem) => void)
    | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly awaitingUser?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

function isVersionComparable(version: SapObjectVersionItem): boolean {
  return version.canCompare !== false;
}

function arePartsCompatible(a: SapObjectVersionItem, b: SapObjectVersionItem): boolean {
  return !a.partType || !b.partType || a.partType === b.partType;
}

function findFirstCompatiblePair(
  versions: ReadonlyArray<SapObjectVersionItem>,
): ReadonlyArray<string> | null {
  for (let i = 0; i < versions.length; i += 1) {
    const first = versions[i]!;
    for (let j = i + 1; j < versions.length; j += 1) {
      const second = versions[j]!;
      if (arePartsCompatible(first, second)) {
        return [second.id, first.id];
      }
    }
  }
  return null;
}

function getInitialSelectedIds(
  versions: ReadonlyArray<SapObjectVersionItem>,
): ReadonlyArray<string> {
  const comparable = versions.filter(isVersionComparable);
  if (comparable.length === 0) return [];
  if (comparable.length >= 3 && comparable[0]?.status === "active") {
    const nonActivePair = findFirstCompatiblePair(comparable.slice(1));
    if (nonActivePair) return nonActivePair;
  }
  const anyPair = findFirstCompatiblePair(comparable);
  if (anyPair) return anyPair;
  return [comparable[0]!.id];
}

function resolveDiffEligibility(
  versions: ReadonlyArray<SapObjectVersionItem>,
  pair: ReadonlyArray<SapObjectVersionItem>,
):
  | { readonly ok: true; readonly partType?: string | undefined }
  | { readonly ok: false; readonly reason: string } {
  const comparableCount = versions.filter(isVersionComparable).length;
  if (comparableCount < 2) {
    return {
      ok: false,
      reason: "Сравнение доступно только для версий с номером версии (не для моментов истории)",
    };
  }
  if (pair.length < 2) {
    const hasCompatiblePair =
      findFirstCompatiblePair(versions.filter(isVersionComparable)) !== null;
    return {
      ok: false,
      reason: hasCompatiblePair ? "Выберите 2 версии" : "Нет совместимых версий одной части класса",
    };
  }
  const [from, to] = pair;
  if (!from || !to || !isVersionComparable(from) || !isVersionComparable(to)) {
    return {
      ok: false,
      reason: "Сравнение доступно только для версий с номером версии",
    };
  }
  if (from.partType && to.partType && from.partType !== to.partType) {
    return {
      ok: false,
      reason: `Разные части класса (${from.partType} и ${to.partType})`,
    };
  }
  return { ok: true, partType: from.partType ?? to.partType };
}

function renderStatusBadge(version: SapObjectVersionItem) {
  if (version.status === "active") {
    return (
      <SapBadge
        className="h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm border-transparent bg-success/12 px-1.5 font-sans font-medium text-3xs leading-none text-success-foreground dark:bg-success/18"
        variant="outline"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
        <span className="leading-none">{version.statusLabel}</span>
      </SapBadge>
    );
  }
  if (version.status === "in_request") {
    return (
      <SapBadge
        className="h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm border-transparent bg-warning-surface px-1.5 font-sans font-medium text-3xs leading-none text-warning-foreground"
        variant="outline"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
        <span className="leading-none">{version.statusLabel}</span>
      </SapBadge>
    );
  }
  return (
    <SapBadge
      className="h-4.5 shrink-0 whitespace-nowrap rounded-sm border-transparent bg-muted/70 px-1.5 font-sans font-medium text-3xs leading-none text-muted-foreground"
      variant="outline"
    >
      {version.statusLabel}
    </SapBadge>
  );
}

export function SapMcpAppVersionTimelineCard({
  payload,
  pageSize = 25,
  state = "ready",
  errorMessage,
  onRetry,
  onOpenSettings,
  onOpenDiff,
  expanded,
  onToggle,
  awaitingUser,
  onFullscreenChange,
  className,
}: SapMcpAppVersionTimelineCardProps) {
  const instanceId = useId();
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const [selection, setSelection] = useState<{
    readonly versionKey: string;
    readonly ids: ReadonlyArray<string>;
  } | null>(null);
  const visibleVersions = payload.versions.slice(0, visibleCount);
  const remainingVersions = payload.versions.length - visibleVersions.length;
  const normalizedEnv = normalizeSapMcpAppEnv(payload.env);
  const effectiveState =
    state !== "ready" ? state : payload.versions.length === 0 ? "empty" : "ready";

  const versionKey = payload.versions.map((version) => version.id).join("\0");
  const comparableById = new Set(
    payload.versions.filter(isVersionComparable).map((version) => version.id),
  );
  const effectiveSelectedIds = (() => {
    if (selection === null) return getInitialSelectedIds(payload.versions);
    if (selection.versionKey === versionKey) {
      return selection.ids.filter((id) => comparableById.has(id));
    }
    const pruned = selection.ids.filter((id) => comparableById.has(id));
    if (pruned.length > 0) return pruned;
    return selection.ids.length > 0 ? getInitialSelectedIds(payload.versions) : [];
  })();

  const handleToggleSelect = (version: SapObjectVersionItem, checked: boolean) => {
    if (!isVersionComparable(version)) return;
    setSelection(() => {
      const next = !checked
        ? effectiveSelectedIds.filter((id) => id !== version.id)
        : effectiveSelectedIds.includes(version.id)
          ? effectiveSelectedIds
          : effectiveSelectedIds.length < 2
            ? [...effectiveSelectedIds, version.id]
            : [effectiveSelectedIds[1]!, version.id];
      return { versionKey, ids: next };
    });
  };

  const selectedVersions = effectiveSelectedIds
    .map((id) => {
      const idx = payload.versions.findIndex((version) => version.id === id);
      return idx >= 0 ? { version: payload.versions[idx]!, idx } : null;
    })
    .filter(
      (entry): entry is { readonly version: SapObjectVersionItem; readonly idx: number } =>
        entry !== null,
    )
    .toSorted((a, b) => b.idx - a.idx);

  const fromVersion = selectedVersions.length === 2 ? selectedVersions[0]!.version : undefined;
  const toVersion = selectedVersions.length === 2 ? selectedVersions[1]!.version : undefined;
  const diffEligibility = resolveDiffEligibility(
    payload.versions,
    fromVersion && toVersion ? [fromVersion, toVersion] : [],
  );
  const activeVersion = payload.versions.find(
    (version) => version.status === "active" && isVersionComparable(version),
  );
  const compareWithActiveCandidate = activeVersion
    ? (selectedVersions.findLast(
        (entry) =>
          entry.version.id !== activeVersion.id &&
          isVersionComparable(entry.version) &&
          arePartsCompatible(entry.version, activeVersion),
      )?.version ??
      payload.versions.find(
        (version) =>
          version.id !== activeVersion.id &&
          isVersionComparable(version) &&
          arePartsCompatible(version, activeVersion),
      ))
    : undefined;
  const comparableVersions = payload.versions.filter(isVersionComparable);
  const comparableCount = comparableVersions.length;
  const hasAnyComparablePair = findFirstCompatiblePair(comparableVersions) !== null;

  const handleCompareWithActive = () => {
    if (!activeVersion || !compareWithActiveCandidate) return;
    const otherIdx = payload.versions.findIndex(
      (version) => version.id === compareWithActiveCandidate.id,
    );
    const activeIdx = payload.versions.findIndex((version) => version.id === activeVersion.id);
    const pair =
      otherIdx > activeIdx
        ? [compareWithActiveCandidate, activeVersion]
        : [activeVersion, compareWithActiveCandidate];
    setSelection({ versionKey, ids: [compareWithActiveCandidate.id, activeVersion.id] });
    onOpenDiff?.(pair[0]!, pair[1]!);
  };

  const canCompareWithActive = Boolean(activeVersion && compareWithActiveCandidate);
  const showCompareWithActive =
    payload.versions.length >= 2 && (activeVersion !== undefined || !hasAnyComparablePair);
  const compareWithActiveHint = canCompareWithActive
    ? undefined
    : comparableCount < 2
      ? "Сравнение доступно только для версий с номером версии (не для моментов истории)"
      : activeVersion?.partType
        ? `Нет совместимой версии для части ${activeVersion.partType}`
        : "Нет совместимой версии для сравнения с активной";
  const canOpenDiff = Boolean(diffEligibility.ok && fromVersion && toVersion && onOpenDiff);
  const openDiffDisabledHint = diffEligibility.ok ? undefined : diffEligibility.reason;

  const skeleton = (
    <div
      aria-label="Загрузка истории версий"
      className="flex flex-col divide-y divide-border/50"
      data-slot="sap-mcp-app-skeleton"
      role="status"
    >
      {[0, 1, 2, 3].map((row) => (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2.5" key={row}>
          <div className="flex items-center gap-2">
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer size-4 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-3.5 w-12 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-4 w-20 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer hidden h-3.5 w-24 rounded-sm @[440px]:block" />
          </div>
          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
          <div className="sap-shimmer h-3.5 w-20 rounded-sm" />
        </div>
      ))}
    </div>
  );

  const emptyContent = (
    <div className="flex flex-col gap-1 px-3 py-3" data-slot="sap-mcp-app-empty">
      <p className="font-medium text-foreground text-xs">
        История версий для {payload.objectName} пока пуста
      </p>
      <p className="text-muted-foreground text-xs">
        {normalizedEnv
          ? `Локальный черновик ещё не фиксировался в транспортных запросах системы ${normalizedEnv}.`
          : "Локальный черновик ещё не фиксировался в транспортных запросах."}
      </p>
    </div>
  );

  return (
    <SapMcpAppV150Shell
      awaitingUser={awaitingUser}
      className={className}
      emptyContent={emptyContent}
      env={payload.env}
      errorMessage={errorMessage}
      expanded={expanded}
      footer={
        <>
          {!diffEligibility.ok ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <div
                    className="flex min-w-0 items-center gap-2 font-mono text-2xs tabular-nums"
                    data-slot="sap-version-comparison-summary"
                  >
                    <span className="truncate font-sans text-muted-foreground">
                      {diffEligibility.reason}
                    </span>
                  </div>
                }
              />
              <TooltipPopup side="top">{diffEligibility.reason}</TooltipPopup>
            </Tooltip>
          ) : (
            <div
              className="flex min-w-0 items-center gap-2 font-mono text-2xs tabular-nums"
              data-slot="sap-version-comparison-summary"
            >
              {fromVersion && toVersion ? (
                <>
                  <span className="hidden font-sans text-muted-foreground @[440px]:inline">
                    Сравнение:
                  </span>
                  <span className="truncate font-medium text-foreground">
                    {fromVersion.label} → {toVersion.label}
                  </span>
                  {toVersion.added !== undefined || toVersion.deleted !== undefined ? (
                    <span className="flex shrink-0 items-center gap-1">
                      {toVersion.added !== undefined ? (
                        <span className="text-success-foreground">+{toVersion.added}</span>
                      ) : null}
                      {toVersion.deleted !== undefined ? (
                        <span className="text-error-foreground">-{toVersion.deleted}</span>
                      ) : null}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            {showCompareWithActive ? (
              compareWithActiveHint ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="hidden @[440px]:inline-flex">
                        <Button
                          data-slot="sap-version-compare-active"
                          disabled
                          onClick={handleCompareWithActive}
                          size="xs"
                          type="button"
                          variant="ghost"
                        >
                          Сравнить с активной
                        </Button>
                      </span>
                    }
                  />
                  <TooltipPopup side="top">{compareWithActiveHint}</TooltipPopup>
                </Tooltip>
              ) : (
                <Button
                  className="hidden @[440px]:inline-flex"
                  data-slot="sap-version-compare-active"
                  disabled={!canCompareWithActive}
                  onClick={handleCompareWithActive}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  Сравнить с активной
                </Button>
              )
            ) : null}
            {openDiffDisabledHint ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex">
                      <Button
                        data-slot="sap-version-open-diff"
                        disabled
                        onClick={() => {}}
                        size="xs"
                        type="button"
                        variant="warning-outline"
                      >
                        <span>Открыть Diff</span>
                        <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                      </Button>
                    </span>
                  }
                />
                <TooltipPopup side="top">{openDiffDisabledHint}</TooltipPopup>
              </Tooltip>
            ) : (
              <Button
                data-slot="sap-version-open-diff"
                disabled={!canOpenDiff}
                onClick={() => {
                  if (diffEligibility.ok && fromVersion && toVersion) {
                    onOpenDiff?.(fromVersion, toVersion);
                  }
                }}
                size="xs"
                type="button"
                variant="warning-outline"
              >
                <span>Открыть Diff</span>
                <ArrowUpRight aria-hidden className="size-3 shrink-0" />
              </Button>
            )}
          </div>
        </>
      }
      icon={<History aria-hidden className="size-3.5 shrink-0" />}
      kind="version-timeline"
      objectName={payload.objectName}
      onFullscreenChange={onFullscreenChange}
      onOpenSettings={onOpenSettings}
      onRetry={onRetry}
      onToggle={onToggle}
      skeleton={skeleton}
      state={effectiveState}
      title={SAP_VERSION_TIMELINE_TITLE}
    >
      <div className="divide-y divide-border/50" data-slot="sap-version-list">
        {visibleVersions.map((version) => {
          const comparable = isVersionComparable(version);
          const isSelected = comparable && effectiveSelectedIds.includes(version.id);
          const checkboxId = `${instanceId}-ver-${version.id}`.replace(/[^a-zA-Z0-9_-]/g, "-");
          const disabledHint = comparable
            ? undefined
            : "Сравнение недоступно для момента истории без номера версии";
          return (
            <div
              className={cn(
                "flex min-w-0 items-start gap-2 px-2.5 py-2 transition-colors @[440px]:items-center",
                isSelected ? "bg-accent/55" : comparable ? "hover:bg-accent/35" : "opacity-80",
              )}
              data-comparable={comparable ? "true" : "false"}
              data-part-type={version.partType}
              data-selected={isSelected ? "true" : "false"}
              data-slot="sap-version-row"
              data-version-id={version.id}
              key={version.id}
            >
              {disabledHint ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <div className="mt-0.5 shrink-0 @[440px]:mt-0">
                        <SapCheckbox
                          checked={false}
                          disabled
                          id={checkboxId}
                          onCheckedChange={() => {}}
                        />
                      </div>
                    }
                  />
                  <TooltipPopup side="right">{disabledHint}</TooltipPopup>
                </Tooltip>
              ) : (
                <div className="mt-0.5 shrink-0 @[440px]:mt-0">
                  <SapCheckbox
                    checked={isSelected}
                    id={checkboxId}
                    onCheckedChange={(checked) => handleToggleSelect(version, checked)}
                  />
                </div>
              )}

              <div className="flex min-w-0 flex-1 flex-col gap-0.5 @[440px]:flex-row @[440px]:items-center @[440px]:justify-between @[440px]:gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2 @[440px]:justify-start">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <label
                      className={cn(
                        "shrink-0 font-medium font-mono text-xs tabular-nums",
                        comparable
                          ? "cursor-pointer text-foreground"
                          : "cursor-not-allowed text-muted-foreground",
                      )}
                      htmlFor={checkboxId}
                    >
                      {version.label}
                    </label>
                    {version.partType ? (
                      <SapBadge
                        className="h-4.5 shrink-0 rounded-sm border-transparent bg-muted/70 px-1 font-mono font-medium text-3xs leading-none text-muted-foreground"
                        variant="outline"
                      >
                        {version.partType}
                      </SapBadge>
                    ) : null}
                    {renderStatusBadge(version)}
                    {version.trkorr ? (
                      <span className="truncate font-mono text-2xs text-foreground">
                        {version.trkorr}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums @[440px]:hidden">
                    {version.added !== undefined ? (
                      <span className="text-success-foreground">+{version.added}</span>
                    ) : null}
                    {version.deleted !== undefined ? (
                      <span className="text-error-foreground">-{version.deleted}</span>
                    ) : null}
                  </div>
                </div>

                <div className="flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground @[440px]:flex-1 @[440px]:justify-end @[440px]:gap-4">
                  {version.author ? (
                    <span className="min-w-0 truncate @[440px]:mr-auto">{version.author}</span>
                  ) : (
                    <span className="hidden @[440px]:mr-auto @[440px]:inline" />
                  )}
                  <div className="hidden shrink-0 items-center gap-1 font-mono tabular-nums @[440px]:flex">
                    {version.added !== undefined ? (
                      <span className="text-success-foreground">+{version.added}</span>
                    ) : null}
                    {version.deleted !== undefined ? (
                      <span className="text-error-foreground">-{version.deleted}</span>
                    ) : null}
                  </div>
                  {version.timestamp ? (
                    <span className="shrink-0 font-mono tabular-nums">{version.timestamp}</span>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
        {remainingVersions > 0 ? (
          <div
            className="flex items-center justify-between gap-2 px-2.5 py-2 text-2xs text-muted-foreground"
            data-slot="sap-version-pagination"
          >
            <span className="tabular-nums">
              Показано {visibleVersions.length} из {payload.versions.length}
            </span>
            <Button
              data-slot="sap-mcp-app-load-more"
              onClick={() => setVisibleCount((prev) => prev + pageSize)}
              size="xs"
              type="button"
              variant="outline"
            >
              Показать ещё {Math.min(pageSize, remainingVersions)}
            </Button>
          </div>
        ) : null}
      </div>
    </SapMcpAppV150Shell>
  );
}
