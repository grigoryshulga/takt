/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import { ArrowUpRight, Bot, GitFork } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SapWhereUsedItem, SapWhereUsedPayload } from "./sapMcpApps";
import { normalizeSapMcpAppEnv, pluralizeRu } from "./sapMcpAppSummary";
import { SAP_OBJECT_TYPE_BADGE_CLASSES, SapMcpAppV150Shell } from "./SapMcpAppV150Shell";
import { preloadSapPanelsChunk } from "./sapViewRightPanelBridge";

export const SAP_WHERE_USED_TITLE = "Где используется";
export const SAP_WHERE_USED_ERROR_FALLBACK = "Не удалось загрузить список использований.";

export interface SapMcpAppWhereUsedCardProps {
  readonly payload: SapWhereUsedPayload;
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

function buildWhereUsedItemHref(item: SapWhereUsedItem, env?: string | undefined): string {
  if (item.href) return item.href;
  const envQuery = env ? `?env=${encodeURIComponent(env)}` : "";
  const lineHash = item.line ? `#L${item.line}` : "";
  return `sap://object/${encodeURIComponent(item.objectType)}/${encodeURIComponent(item.objectName)}${envQuery}${lineHash}`;
}

function buildWhereUsedPanelHref(payload: SapWhereUsedPayload): string {
  if (payload.openHref) return payload.openHref;
  const prefix = payload.objectType
    ? `${encodeURIComponent(payload.objectType)}/${encodeURIComponent(payload.objectName)}`
    : encodeURIComponent(payload.objectName);
  const envQuery = payload.env ? `?env=${encodeURIComponent(payload.env)}` : "";
  return `sap://where-used/${prefix}${envQuery}`;
}

function buildWhereUsedAgentPrompt(payload: SapWhereUsedPayload, item: SapWhereUsedItem): string {
  const lineSuffix = item.line ? `:${item.line}` : "";
  const memberSuffix = item.member ? ` (${item.member})` : "";
  const envPrefix = payload.env ? `[${payload.env}] ` : "";
  return `${envPrefix}Проанализируй использование ${payload.objectName} в ${item.objectType} ${item.objectName}${memberSuffix}${lineSuffix}: ${item.snippet}`.trim();
}

export function SapMcpAppWhereUsedCard({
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
}: SapMcpAppWhereUsedCardProps) {
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const normalizedEnv = normalizeSapMcpAppEnv(payload.env);
  const trimmedQuery = query.trim().toLowerCase();

  const filteredItems =
    trimmedQuery === ""
      ? payload.items
      : payload.items.filter((item) => {
          const haystack = [
            item.objectType,
            item.objectName,
            item.member ?? "",
            item.snippet,
            item.line ? String(item.line) : "",
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(trimmedQuery);
        });

  const visibleItems = filteredItems.slice(0, visibleCount);
  const remainingItems = filteredItems.length - visibleItems.length;
  const typeCount = new Set(payload.items.map((item) => item.objectType)).size;
  const effectiveState = state !== "ready" ? state : payload.items.length === 0 ? "empty" : "ready";
  const matchSummary =
    payload.items.length > 0 && trimmedQuery !== ""
      ? `${filteredItems.length}/${payload.items.length}`
      : undefined;

  const skeleton = (
    <div
      aria-label="Загрузка использований"
      className="flex flex-col divide-y divide-border/50"
      data-slot="sap-mcp-app-skeleton"
      role="status"
    >
      {[0, 1, 2].map((row) => (
        <div className="flex flex-col gap-1.5 px-2.5 py-2.5" key={row}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
              <div className="sap-shimmer h-4 w-10 rounded-sm" />
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
              <div className="sap-shimmer h-3.5 w-36 rounded-sm" />
            </div>
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-3 w-8 rounded-sm" />
          </div>
          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
          <div className="sap-shimmer h-3 w-4/5 rounded-sm" />
        </div>
      ))}
    </div>
  );

  const emptyContent = (
    <div className="flex flex-col gap-1 px-3 py-3" data-slot="sap-mcp-app-empty">
      <p className="font-medium text-foreground text-xs">
        Использования {payload.objectName} не найдены
      </p>
      <p className="text-muted-foreground text-xs">
        {normalizedEnv
          ? `В системе ${normalizedEnv} не найдено ссылок на этот объект.`
          : "Ссылок на этот объект не найдено."}
      </p>
    </div>
  );

  const usageLabel = `${payload.totalCount} ${pluralizeRu(
    payload.totalCount,
    "использование",
    "использования",
    "использований",
  )}`;
  const typesLabel = `${typeCount} ${pluralizeRu(typeCount, "тип", "типа", "типов")}`;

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
          <span className="flex items-center gap-3 tabular-nums" data-slot="sap-where-used-stats">
            <span>{usageLabel}</span>
            <span>{typesLabel}</span>
          </span>
          {onOpenLink ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-xs text-foreground transition-colors hover:text-warning-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="sap-where-used-open-panel"
              onClick={() => onOpenLink(buildWhereUsedPanelHref(payload))}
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
      icon={<GitFork aria-hidden className="size-3.5 shrink-0" />}
      kind="where-used"
      objectName={payload.objectName}
      onFullscreenChange={onFullscreenChange}
      onOpenSettings={onOpenSettings}
      onRetry={onRetry}
      onSearchChange={(next) => {
        setQuery(next);
        setVisibleCount(pageSize);
      }}
      onToggle={onToggle}
      searchable
      searchMatchSummary={matchSummary}
      searchPlaceholder="Фильтр..."
      searchQuery={query}
      skeleton={skeleton}
      state={effectiveState}
      title={SAP_WHERE_USED_TITLE}
    >
      {filteredItems.length === 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs"
          data-slot="sap-where-used-filter-empty"
        >
          <span className="text-muted-foreground">По фильтру ничего не найдено.</span>
          <Button
            data-slot="sap-where-used-reset-filter"
            onClick={() => setQuery("")}
            size="xs"
            type="button"
            variant="outline"
          >
            Сбросить фильтр
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-border/50" data-slot="sap-where-used-list">
          {visibleItems.map((item) => {
            const href = buildWhereUsedItemHref(item, normalizedEnv);
            const typeBadgeClass =
              SAP_OBJECT_TYPE_BADGE_CLASSES[item.objectType] ?? "bg-muted/70 text-muted-foreground";
            return (
              <div
                className="group flex flex-col gap-1 px-2.5 py-2 transition-colors hover:bg-accent/50 focus-within:bg-accent/50"
                data-object-name={item.objectName}
                data-object-type={item.objectType}
                data-slot="sap-where-used-row"
                key={item.id}
              >
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <SapBadge
                      className={cn(
                        "h-4.5 shrink-0 rounded-sm border-transparent px-1.5 font-mono font-medium text-3xs leading-none",
                        typeBadgeClass,
                      )}
                      variant="outline"
                    >
                      {item.objectType}
                    </SapBadge>
                    <span className="min-w-0 truncate font-medium font-mono text-xs text-foreground">
                      {item.objectName}
                    </span>
                    {item.member ? (
                      <span className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground @[440px]:inline">
                        {item.member}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.line ? (
                      <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                        :{item.line}
                      </span>
                    ) : null}
                    {onOpenLink || onSendMessage ? (
                      <span className="hidden w-0 items-center gap-1 overflow-hidden opacity-0 pointer-events-none @[440px]:inline-flex @[440px]:group-hover:w-auto @[440px]:group-hover:overflow-visible @[440px]:group-hover:opacity-100 @[440px]:group-hover:pointer-events-auto @[440px]:group-focus-within:w-auto @[440px]:group-focus-within:overflow-visible @[440px]:group-focus-within:opacity-100 @[440px]:group-focus-within:pointer-events-auto">
                        {onOpenLink ? (
                          <Button
                            data-slot="sap-where-used-open-item"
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
                            data-slot="sap-where-used-send-agent"
                            onClick={() =>
                              void onSendMessage(buildWhereUsedAgentPrompt(payload, item))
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
                          aria-label={`Открыть ${item.objectName}`}
                          className="inline-flex cursor-pointer items-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @[440px]:hidden"
                          data-slot="sap-where-used-open-arrow"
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

                {item.snippet ? (
                  <div className="truncate rounded-sm bg-muted/50 px-2 py-1 font-mono text-2xs text-foreground/90 @[440px]:rounded-none @[440px]:bg-transparent @[440px]:px-0 @[440px]:py-0 @[440px]:text-muted-foreground">
                    {item.snippet}
                  </div>
                ) : null}
              </div>
            );
          })}
          {remainingItems > 0 ? (
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-2 text-2xs text-muted-foreground"
              data-slot="sap-where-used-pagination"
            >
              <span className="tabular-nums">
                Показано {visibleItems.length} из {filteredItems.length}
              </span>
              <Button
                data-slot="sap-mcp-app-load-more"
                onClick={() => setVisibleCount((prev) => prev + pageSize)}
                size="xs"
                type="button"
                variant="outline"
              >
                Показать ещё {Math.min(pageSize, remainingItems)}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </SapMcpAppV150Shell>
  );
}
