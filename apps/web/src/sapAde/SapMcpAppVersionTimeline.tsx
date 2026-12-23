/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge, SapCheckbox } from "@sap-ade/ui";
import { ArrowUpRight, History } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SapObjectVersionItem, SapVersionTimelinePayload } from "./sapMcpApps";
import { normalizeSapMcpAppEnv } from "./sapMcpAppSummary";
import { SapMcpAppV150Shell } from "./SapMcpAppV150Shell";

export const SAP_VERSION_TIMELINE_TITLE = "История версий";
export const SAP_VERSION_TIMELINE_ERROR_FALLBACK = "Не удалось загрузить историю версий.";

export interface SapMcpAppVersionTimelineCardProps {
  readonly payload: SapVersionTimelinePayload;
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

function getInitialSelectedIds(
  versions: ReadonlyArray<SapObjectVersionItem>,
): ReadonlyArray<string> {
  if (versions.length >= 3 && versions[0]?.status === "active") {
    return [versions[2]!.id, versions[1]!.id];
  }
  if (versions.length >= 2) {
    return [versions[1]!.id, versions[0]!.id];
  }
  if (versions.length === 1) {
    return [versions[0]!.id];
  }
  return [];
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
  const [selection, setSelection] = useState<{
    readonly versionKey: string;
    readonly ids: ReadonlyArray<string>;
  } | null>(null);
  const normalizedEnv = normalizeSapMcpAppEnv(payload.env);
  const effectiveState =
    state !== "ready" ? state : payload.versions.length === 0 ? "empty" : "ready";

  const versionKey = payload.versions.map((version) => version.id).join("\0");
  const validVersionIds = new Set(payload.versions.map((version) => version.id));
  const effectiveSelectedIds = (() => {
    if (selection === null) return getInitialSelectedIds(payload.versions);
    if (selection.versionKey === versionKey) return selection.ids;
    const pruned = selection.ids.filter((id) => validVersionIds.has(id));
    if (pruned.length > 0) return pruned;
    return selection.ids.length > 0 ? getInitialSelectedIds(payload.versions) : [];
  })();

  const handleToggleSelect = (versionId: string, checked: boolean) => {
    setSelection(() => {
      const next = !checked
        ? effectiveSelectedIds.filter((id) => id !== versionId)
        : effectiveSelectedIds.includes(versionId)
          ? effectiveSelectedIds
          : effectiveSelectedIds.length < 2
            ? [...effectiveSelectedIds, versionId]
            : [effectiveSelectedIds[1]!, versionId];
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
  const activeVersion = payload.versions.find((version) => version.status === "active");

  const handleCompareWithActive = () => {
    if (!activeVersion || payload.versions.length < 2) return;
    const other =
      selectedVersions.findLast((entry) => entry.version.id !== activeVersion.id)?.version ??
      payload.versions.find((version) => version.id !== activeVersion.id);
    if (!other) return;
    const otherIdx = payload.versions.findIndex((version) => version.id === other.id);
    const activeIdx = payload.versions.findIndex((version) => version.id === activeVersion.id);
    const pair = otherIdx > activeIdx ? [other, activeVersion] : [activeVersion, other];
    setSelection({ versionKey, ids: [other.id, activeVersion.id] });
    onOpenDiff?.(pair[0]!, pair[1]!);
  };

  const canCompareWithActive = Boolean(activeVersion && payload.versions.length >= 2);
  const canOpenDiff = Boolean(fromVersion && toVersion && onOpenDiff);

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
            ) : (
              <span className="font-sans text-muted-foreground">Выберите 2 версии</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {canCompareWithActive ? (
              <Button
                className="hidden @[440px]:inline-flex"
                data-slot="sap-version-compare-active"
                onClick={handleCompareWithActive}
                size="xs"
                type="button"
                variant="ghost"
              >
                Сравнить с активной
              </Button>
            ) : null}
            <Button
              data-slot="sap-version-open-diff"
              disabled={!canOpenDiff}
              onClick={() => {
                if (fromVersion && toVersion) {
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
        {payload.versions.map((version) => {
          const isSelected = effectiveSelectedIds.includes(version.id);
          const checkboxId = `${instanceId}-ver-${version.id}`.replace(/[^a-zA-Z0-9_-]/g, "-");
          return (
            <div
              className={cn(
                "flex min-w-0 items-start gap-2 px-2.5 py-2 transition-colors @[440px]:items-center",
                isSelected ? "bg-accent/55" : "hover:bg-accent/35",
              )}
              data-selected={isSelected ? "true" : "false"}
              data-slot="sap-version-row"
              data-version-id={version.id}
              key={version.id}
            >
              <div className="mt-0.5 shrink-0 @[440px]:mt-0">
                <SapCheckbox
                  checked={isSelected}
                  id={checkboxId}
                  onCheckedChange={(checked) => handleToggleSelect(version.id, checked)}
                />
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-0.5 @[440px]:flex-row @[440px]:items-center @[440px]:justify-between @[440px]:gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2 @[440px]:justify-start">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <label
                      className="shrink-0 cursor-pointer font-medium font-mono text-xs text-foreground tabular-nums"
                      htmlFor={checkboxId}
                    >
                      {version.label}
                    </label>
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
      </div>
    </SapMcpAppV150Shell>
  );
}
