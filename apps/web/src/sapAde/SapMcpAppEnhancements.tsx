/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import {
  ArrowUpRight,
  Ban,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Puzzle,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SapBadiNode, SapEnhancementImplItem, SapEnhancementsPayload } from "./sapMcpApps";
import { normalizeSapMcpAppEnv, pluralizeRu } from "./sapMcpAppSummary";
import { SAP_OBJECT_TYPE_BADGE_CLASSES, SapMcpAppV150Shell } from "./SapMcpAppV150Shell";
import { preloadSapPanelsChunk } from "./sapViewRightPanelBridge";

export const SAP_ENHANCEMENTS_TITLE = "Точки расширения и BAdI";
export const SAP_ENHANCEMENTS_COMPACT_TITLE = "BAdI и расширения";
export const SAP_ENHANCEMENTS_ERROR_FALLBACK = "Не удалось получить список реализаций BAdI.";

export interface SapMcpAppEnhancementsCardProps {
  readonly payload: SapEnhancementsPayload;
  readonly pageSize?: number | undefined;
  readonly state?: "ready" | "loading" | "error" | undefined;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly onSendMessage?: ((text: string) => Promise<void> | void) | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly awaitingUser?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

function buildImplHref(impl: SapEnhancementImplItem, env?: string | undefined): string {
  if (impl.href) return impl.href;
  const targetType = impl.className ? "CLAS" : impl.objectType || "ENHO";
  const targetName = impl.className ?? impl.name;
  const envQuery = env ? `?env=${encodeURIComponent(env)}` : "";
  return `sap://object/${encodeURIComponent(targetType)}/${encodeURIComponent(targetName)}${envQuery}`;
}

function buildSpotPanelHref(payload: SapEnhancementsPayload): string {
  if (payload.openHref) return payload.openHref;
  const type = payload.objectType || "ENHS";
  const envQuery = payload.env ? `?env=${encodeURIComponent(payload.env)}` : "";
  return `sap://object/${encodeURIComponent(type)}/${encodeURIComponent(payload.spotName)}${envQuery}`;
}

function buildImplAgentPrompt(
  payload: SapEnhancementsPayload,
  badi: SapBadiNode,
  impl: SapEnhancementImplItem,
): string {
  const statusText = impl.active ? "активна" : "отключена";
  const envPrefix = payload.env ? `[${payload.env}] ` : "";
  return `${envPrefix}Проанализируй реализацию BAdI ${impl.name} (${statusText}) для ${badi.name} в точке расширения ${payload.spotName}.`;
}

function formatActiveCountLabel(count: number): string {
  if (count === 0) return "нет активных";
  return `${count} ${pluralizeRu(count, "активна", "активны", "активных")}`;
}

export function SapMcpAppEnhancementsCard({
  payload,
  pageSize = 25,
  state = "ready",
  errorMessage,
  onRetry,
  onOpenSettings,
  onOpenLink,
  onSendMessage,
  expanded,
  onToggle,
  awaitingUser,
  onFullscreenChange,
  className,
}: SapMcpAppEnhancementsCardProps) {
  const [query, setQuery] = useState("");
  const [showDisabled, setShowDisabled] = useState(false);
  const [collapsedById, setCollapsedById] = useState<Readonly<Record<string, boolean>>>({});
  const [visibleBadiCount, setVisibleBadiCount] = useState(pageSize);
  const [visibleImplsByBadiId, setVisibleImplsByBadiId] = useState<
    Readonly<Record<string, number>>
  >({});

  const normalizedEnv = normalizeSapMcpAppEnv(payload.env);
  const trimmedQuery = query.trim().toLowerCase();

  const totalImpls = payload.badis.reduce((sum, badi) => sum + badi.implementations.length, 0);
  const activeCount = payload.badis.reduce(
    (sum, badi) => sum + badi.implementations.filter((impl) => impl.active).length,
    0,
  );
  const inactiveCount = totalImpls - activeCount;

  const isOnlyInactiveEmpty =
    state === "ready" &&
    totalImpls > 0 &&
    activeCount === 0 &&
    inactiveCount > 0 &&
    !showDisabled &&
    trimmedQuery === "";

  const filteredBadis: SapBadiNode[] = [];
  for (const badi of payload.badis) {
    if (trimmedQuery === "") {
      filteredBadis.push(badi);
      continue;
    }
    const badiMatches = [badi.name, badi.packageName ?? "", badi.description ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(trimmedQuery);
    const matchingImpls = badiMatches
      ? badi.implementations
      : badi.implementations.filter((impl) =>
          [impl.name, impl.packageName ?? "", impl.description ?? ""]
            .join(" ")
            .toLowerCase()
            .includes(trimmedQuery),
        );
    if (badiMatches || matchingImpls.length > 0) {
      filteredBadis.push({ ...badi, implementations: matchingImpls });
    }
  }

  const visibleBadis = filteredBadis.slice(0, visibleBadiCount);
  const remainingBadis = filteredBadis.length - visibleBadis.length;
  const matchedImplCount = filteredBadis.reduce(
    (sum, badi) => sum + badi.implementations.length,
    0,
  );
  const effectiveState =
    state !== "ready"
      ? state
      : payload.badis.length === 0 || isOnlyInactiveEmpty
        ? "empty"
        : "ready";

  const toggleBadi = (badiId: string, defaultCollapsed: boolean) => {
    setCollapsedById((prev) => ({
      ...prev,
      [badiId]: !(prev[badiId] ?? defaultCollapsed),
    }));
  };

  const skeleton = (
    <div
      aria-label="Загрузка BAdI и расширений"
      className="flex flex-col divide-y divide-border/50"
      data-slot="sap-mcp-app-skeleton"
      role="status"
    >
      {[0, 1, 2].map((row) => (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2.5" key={row}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer size-3.5 shrink-0 rounded-full" />
            <div className="flex flex-col gap-1">
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
              <div className="sap-shimmer h-3.5 w-44 rounded-sm" />
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
              <div className="sap-shimmer h-2.5 w-32 rounded-sm" />
            </div>
          </div>
          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
          <div className="sap-shimmer h-3.5 w-16 rounded-sm" />
        </div>
      ))}
    </div>
  );

  const emptyContent = isOnlyInactiveEmpty ? (
    <div
      className="flex flex-wrap items-center justify-between gap-3 px-3 py-3"
      data-slot="sap-mcp-app-empty"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium text-foreground text-xs">Активные реализации BAdI не найдены</p>
        <p className="text-muted-foreground text-xs">
          {normalizedEnv
            ? `Для ${payload.spotName} в системе ${normalizedEnv} сейчас нет активных реализаций.`
            : `Для ${payload.spotName} сейчас нет активных реализаций.`}
        </p>
      </div>
      <Button
        data-slot="sap-enhancements-show-disabled"
        onClick={() => {
          setShowDisabled(true);
          setCollapsedById(Object.fromEntries(payload.badis.map((badi) => [badi.id, false])));
        }}
        size="xs"
        type="button"
        variant="outline"
      >
        Показать отключённые ({inactiveCount})
      </Button>
    </div>
  ) : (
    <div className="flex flex-col gap-1 px-3 py-3" data-slot="sap-mcp-app-empty">
      <p className="font-medium text-foreground text-xs">Реализации BAdI не найдены</p>
      <p className="text-muted-foreground text-xs">
        {normalizedEnv
          ? `Для ${payload.spotName} в системе ${normalizedEnv} точки расширения отсутствуют.`
          : `Для ${payload.spotName} точки расширения отсутствуют.`}
      </p>
    </div>
  );

  const implWordFull = pluralizeRu(totalImpls, "реализация", "реализации", "реализаций");

  return (
    <SapMcpAppV150Shell
      awaitingUser={awaitingUser}
      className={className}
      compactTitle={SAP_ENHANCEMENTS_COMPACT_TITLE}
      emptyContent={emptyContent}
      env={payload.env}
      errorMessage={errorMessage}
      expanded={expanded}
      footer={
        <>
          <span
            className="flex flex-wrap items-center gap-3 tabular-nums"
            data-slot="sap-enhancements-stats"
          >
            <span>{payload.badis.length} BAdI</span>
            <span className="hidden @[440px]:inline">
              {totalImpls} {implWordFull}
            </span>
            <span className="@[440px]:hidden">{totalImpls} реал.</span>
            <span className={cn(activeCount > 0 && "text-success-foreground")}>
              {formatActiveCountLabel(activeCount)}
            </span>
          </span>
          {onOpenLink ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-xs text-foreground transition-colors hover:text-warning-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="sap-enhancements-open-panel"
              onClick={() => onOpenLink(buildSpotPanelHref(payload))}
              onFocus={preloadSapPanelsChunk}
              onMouseEnter={preloadSapPanelsChunk}
              type="button"
            >
              <span className="hidden @[440px]:inline">Открыть в панели</span>
              <span className="@[440px]:hidden">В панель</span>
              <ArrowUpRight aria-hidden className="size-3 shrink-0" />
            </button>
          ) : null}
        </>
      }
      icon={<Puzzle aria-hidden className="size-3.5 shrink-0" />}
      kind="enhancements"
      objectName={payload.spotName}
      onFullscreenChange={onFullscreenChange}
      onOpenSettings={onOpenSettings}
      onRetry={onRetry}
      onSearchChange={(next) => {
        setQuery(next);
        setVisibleBadiCount(pageSize);
      }}
      onToggle={onToggle}
      searchable
      searchMatchSummary={
        totalImpls > 0 && trimmedQuery !== "" ? `${matchedImplCount}/${totalImpls}` : undefined
      }
      searchPlaceholder="Фильтр..."
      searchQuery={query}
      skeleton={skeleton}
      state={effectiveState}
      title={SAP_ENHANCEMENTS_TITLE}
    >
      {filteredBadis.length === 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs"
          data-slot="sap-enhancements-filter-empty"
        >
          <span className="text-muted-foreground">По фильтру ничего не найдено.</span>
          <Button
            data-slot="sap-enhancements-reset-filter"
            onClick={() => setQuery("")}
            size="xs"
            type="button"
            variant="outline"
          >
            Сбросить фильтр
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-border/50" data-slot="sap-enhancements-tree">
          {visibleBadis.map((badi, badiIdx) => {
            const badiActiveCount = badi.implementations.filter((impl) => impl.active).length;
            const defaultCollapsed = badiIdx > 0;
            const isExpanded = trimmedQuery !== "" || !(collapsedById[badi.id] ?? defaultCollapsed);
            const badiImplLimit = visibleImplsByBadiId[badi.id] ?? pageSize;
            const visibleImpls = badi.implementations.slice(0, badiImplLimit);
            const remainingImpls = badi.implementations.length - visibleImpls.length;
            return (
              <div data-badi-name={badi.name} data-slot="sap-enhancements-badi" key={badi.id}>
                <button
                  aria-expanded={isExpanded}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-slot="sap-enhancements-badi-toggle"
                  onClick={() => toggleBadi(badi.id, defaultCollapsed)}
                  type="button"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-1.5">
                    {isExpanded ? (
                      <ChevronDown
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : (
                      <ChevronRight
                        aria-hidden
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                    <SapBadge
                      className={cn(
                        "mt-0.5 h-4.5 shrink-0 rounded-sm border-transparent px-1.5 font-mono font-medium text-3xs leading-none",
                        SAP_OBJECT_TYPE_BADGE_CLASSES.BADI,
                      )}
                      variant="outline"
                    >
                      BAdI
                    </SapBadge>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium font-mono text-xs text-foreground">
                          {badi.name}
                        </span>
                        {badi.packageName ? (
                          <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground @[440px]:inline">
                            {badi.packageName}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate text-2xs text-muted-foreground">
                        {badi.packageName ? (
                          <span className="mr-1.5 font-mono @[440px]:hidden">
                            {badi.packageName}
                          </span>
                        ) : null}
                        <span>{badi.description ?? ""}</span>
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    {formatActiveCountLabel(badiActiveCount)}
                  </span>
                </button>

                {isExpanded && badi.implementations.length > 0 ? (
                  <div className="divide-y divide-border/40 border-t border-border/40">
                    {visibleImpls.map((impl) => {
                      const href = buildImplHref(impl, normalizedEnv);
                      return (
                        <div
                          className="group flex items-center justify-between gap-2 py-2 pr-2.5 pl-4 transition-colors hover:bg-accent/50 focus-within:bg-accent/50"
                          data-impl-active={impl.active ? "true" : "false"}
                          data-impl-name={impl.name}
                          data-slot="sap-enhancements-impl-row"
                          key={impl.id}
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <span aria-hidden className="mt-0.5 h-7 w-px shrink-0 bg-border/70" />
                            {impl.active ? (
                              <CheckCircle2
                                aria-label="Активна"
                                className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
                              />
                            ) : (
                              <Ban
                                aria-label="Отключена"
                                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className={cn(
                                    "truncate font-medium font-mono text-xs",
                                    impl.active ? "text-foreground" : "text-muted-foreground",
                                  )}
                                >
                                  {impl.name}
                                </span>
                                {impl.packageName ? (
                                  <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground @[440px]:inline">
                                    {impl.packageName}
                                  </span>
                                ) : null}
                              </div>
                              <div className="truncate text-2xs text-muted-foreground">
                                {impl.packageName ? (
                                  <span className="mr-1.5 font-mono @[440px]:hidden">
                                    {impl.packageName}
                                  </span>
                                ) : null}
                                <span>{impl.description ?? ""}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={cn(
                                "hidden text-2xs @[440px]:inline",
                                impl.active
                                  ? "font-medium text-success-foreground"
                                  : "text-muted-foreground",
                              )}
                            >
                              {impl.active ? "Активна" : "Отключена"}
                            </span>
                            {onOpenLink || onSendMessage ? (
                              <span className="hidden w-0 items-center gap-1 overflow-hidden opacity-0 pointer-events-none @[440px]:inline-flex @[440px]:group-hover:w-auto @[440px]:group-hover:overflow-visible @[440px]:group-hover:opacity-100 @[440px]:group-hover:pointer-events-auto @[440px]:group-focus-within:w-auto @[440px]:group-focus-within:overflow-visible @[440px]:group-focus-within:opacity-100 @[440px]:group-focus-within:pointer-events-auto">
                                {onOpenLink ? (
                                  <Button
                                    data-slot="sap-enhancements-open-impl"
                                    onClick={() => onOpenLink(href)}
                                    onFocus={preloadSapPanelsChunk}
                                    onMouseEnter={preloadSapPanelsChunk}
                                    size="micro"
                                    type="button"
                                    variant="warning-outline"
                                  >
                                    <span>Открыть</span>
                                    <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                                  </Button>
                                ) : null}
                                {onSendMessage ? (
                                  <Button
                                    data-slot="sap-enhancements-send-agent"
                                    onClick={() =>
                                      void onSendMessage(buildImplAgentPrompt(payload, badi, impl))
                                    }
                                    size="micro"
                                    type="button"
                                    variant="outline"
                                  >
                                    <Bot aria-hidden className="size-3 shrink-0" />
                                    <span>Агенту</span>
                                  </Button>
                                ) : null}
                              </span>
                            ) : null}
                            {onOpenLink ? (
                              <>
                                <span
                                  aria-hidden
                                  className="hidden text-muted-foreground @[440px]:inline-flex @[440px]:group-hover:hidden @[440px]:group-focus-within:hidden"
                                >
                                  <ArrowUpRight className="size-3.5 shrink-0" />
                                </span>
                                <button
                                  aria-label={`Открыть ${impl.name}`}
                                  className="inline-flex cursor-pointer items-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @[440px]:hidden"
                                  data-slot="sap-enhancements-open-arrow"
                                  onClick={() => onOpenLink(href)}
                                  onFocus={preloadSapPanelsChunk}
                                  onMouseEnter={preloadSapPanelsChunk}
                                  type="button"
                                >
                                  <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
                                </button>
                              </>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                    {remainingImpls > 0 ? (
                      <div
                        className="flex items-center justify-between gap-2 py-2 pr-2.5 pl-6 text-2xs text-muted-foreground"
                        data-slot="sap-enhancements-impl-pagination"
                      >
                        <span className="tabular-nums">
                          Показано {visibleImpls.length} из {badi.implementations.length}
                        </span>
                        <Button
                          data-slot="sap-mcp-app-load-more"
                          onClick={() =>
                            setVisibleImplsByBadiId((prev) => ({
                              ...prev,
                              [badi.id]: (prev[badi.id] ?? pageSize) + pageSize,
                            }))
                          }
                          size="xs"
                          type="button"
                          variant="outline"
                        >
                          Показать ещё {Math.min(pageSize, remainingImpls)}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {remainingBadis > 0 ? (
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-2 text-2xs text-muted-foreground"
              data-slot="sap-enhancements-pagination"
            >
              <span className="tabular-nums">
                Показано {visibleBadis.length} из {filteredBadis.length}
              </span>
              <Button
                data-slot="sap-mcp-app-load-more"
                onClick={() => setVisibleBadiCount((prev) => prev + pageSize)}
                size="xs"
                type="button"
                variant="outline"
              >
                Показать ещё {Math.min(pageSize, remainingBadis)}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </SapMcpAppV150Shell>
  );
}
