/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import { ArrowRight, ArrowUpRight, Bot, Lock, RefreshCw } from "lucide-react";
import { Fragment, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SapLockQueueTransport, SapLocksQueuePayload } from "./sapMcpApps";
import { normalizeSapMcpAppEnv, pluralizeRu } from "./sapMcpAppSummary";
import {
  SAP_STMS_STAGE_BADGE_CLASSES,
  SAP_STMS_STAGE_DOT_CLASSES,
  SapMcpAppV150Shell,
} from "./SapMcpAppV150Shell";
import { preloadSapPanelsChunk } from "./sapViewRightPanelBridge";

export const SAP_LOCKS_QUEUE_TITLE = "Блокировки и очередь";
export const SAP_LOCKS_QUEUE_ERROR_FALLBACK =
  "Не удалось получить статус блокировок и очередь STMS.";

export interface SapMcpAppLocksQueueCardProps {
  readonly payload: SapLocksQueuePayload;
  readonly pageSize?: number | undefined;
  readonly state?: "ready" | "loading" | "error" | undefined;
  readonly errorMessage?: string | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly onSendMessage?: ((text: string) => Promise<void> | void) | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly awaitingUser?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

function buildLocksAgentPrompt(
  payload: SapLocksQueuePayload,
  selected: SapLockQueueTransport | undefined,
): string {
  const envPrefix = payload.env ? `[${payload.env}] ` : "";
  if (selected) {
    const lockNote = selected.isLocking ? ` (блокирует ${payload.objectName})` : "";
    return `${envPrefix}Проверь статус и очередь STMS для запроса ${selected.trkorr}${lockNote}, статус: ${selected.statusLabel}, владелец: ${selected.owner || "не указан"}.`;
  }
  return `${envPrefix}Проверь блокировки и очередь транспортов для ${payload.objectName}.`;
}

function renderStmsChain(transport: SapLockQueueTransport) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" data-slot="sap-locks-stms-route">
      {transport.stages.map((stage, idx) => (
        <Fragment key={stage.env}>
          {idx > 0 ? (
            <ArrowRight aria-hidden className="size-2.5 shrink-0 text-muted-foreground/70" />
          ) : null}
          <SapBadge
            className={cn(
              "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
              SAP_STMS_STAGE_BADGE_CLASSES[stage.status],
            )}
            data-slot="sap-locks-stms-stage"
            data-stms-env={stage.env}
            data-stms-status={stage.status}
            title={stage.tooltip}
            variant="outline"
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                SAP_STMS_STAGE_DOT_CLASSES[stage.status],
              )}
            />
            <span className="leading-none">{stage.env}</span>
          </SapBadge>
        </Fragment>
      ))}
    </span>
  );
}

export function SapMcpAppLocksQueueCard({
  payload,
  pageSize = 25,
  state = "ready",
  errorMessage,
  isRefreshing = false,
  onRetry,
  onRefresh,
  onOpenSettings,
  onOpenLink,
  onSendMessage,
  expanded,
  onToggle,
  awaitingUser,
  onFullscreenChange,
  className,
}: SapMcpAppLocksQueueCardProps) {
  const [selectedTrkorr, setSelectedTrkorr] = useState<string | undefined>(
    () => payload.lockTrkorr ?? payload.transports[0]?.trkorr,
  );
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const visibleTransports = payload.transports.slice(0, visibleCount);
  const remainingTransports = payload.transports.length - visibleTransports.length;
  const normalizedEnv = normalizeSapMcpAppEnv(payload.env);
  const effectiveState =
    state !== "ready"
      ? state
      : !payload.locked && payload.transports.length === 0
        ? "empty"
        : "ready";

  const selectedTransport =
    payload.transports.find((entry) => entry.trkorr === selectedTrkorr) ??
    payload.transports.find((entry) => entry.trkorr === payload.lockTrkorr) ??
    payload.transports[0];

  const requestCountLabel = `${payload.transports.length} ${pluralizeRu(
    payload.transports.length,
    "запрос",
    "запроса",
    "запросов",
  )}`;
  const lockCountFull =
    payload.lockObjectCount !== undefined
      ? `${payload.lockObjectCount} ${pluralizeRu(
          payload.lockObjectCount,
          "объект",
          "объекта",
          "объектов",
        )} в запросе`
      : undefined;
  const lockCountCompact =
    payload.lockObjectCount !== undefined
      ? `${payload.lockObjectCount} ${pluralizeRu(
          payload.lockObjectCount,
          "объект",
          "объекта",
          "объектов",
        )}`
      : undefined;

  const skeleton = (
    <div
      aria-label="Загрузка блокировок и очереди"
      className="flex flex-col divide-y divide-border/50"
      data-slot="sap-mcp-app-skeleton"
      role="status"
    >
      {[0, 1, 2, 3].map((row) => (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2.5" key={row}>
          <div className="flex items-center gap-2">
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-3.5 w-24 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer hidden h-4 w-20 rounded-sm @[440px]:block" />
          </div>
          <div className="flex items-center gap-1">
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-4 w-10 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-4 w-10 rounded-sm" />
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
            <div className="sap-shimmer h-4 w-10 rounded-sm" />
          </div>
        </div>
      ))}
    </div>
  );

  const emptyContent = (
    <div
      className="flex flex-wrap items-center justify-between gap-3 px-3 py-3"
      data-slot="sap-mcp-app-empty"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium text-foreground text-xs">
          Активных блокировок и запросов в очереди нет
        </p>
        <p className="text-muted-foreground text-xs">
          {normalizedEnv
            ? `Объект свободен для редактирования в системе ${normalizedEnv}.`
            : "Объект свободен для редактирования."}
        </p>
      </div>
      {onRefresh ? (
        <Button
          data-slot="sap-locks-refresh"
          disabled={isRefreshing}
          onClick={onRefresh}
          size="xs"
          type="button"
          variant="outline"
        >
          <RefreshCw
            aria-hidden
            className={cn(
              "size-3 shrink-0",
              isRefreshing && "animate-spin motion-reduce:animate-none",
            )}
          />
          <span>Обновить</span>
        </Button>
      ) : null}
    </div>
  );

  return (
    <SapMcpAppV150Shell
      className={className}
      emptyContent={emptyContent}
      env={payload.env}
      errorMessage={errorMessage}
      expanded={expanded}
      footer={
        <>
          <div
            className="hidden min-w-0 items-center gap-2 text-2xs tabular-nums @[440px]:flex"
            data-slot="sap-locks-selected-summary"
          >
            {selectedTransport ? (
              <>
                <span className="text-muted-foreground">Выбран:</span>
                <span className="font-medium font-mono text-foreground">
                  {selectedTransport.trkorr}
                </span>
              </>
            ) : null}
            <span className="text-muted-foreground">{requestCountLabel}</span>
          </div>

          <div className="flex w-full items-center justify-between gap-1.5 @[440px]:w-auto @[440px]:justify-end">
            {onRefresh ? (
              <Button
                data-slot="sap-locks-refresh"
                disabled={isRefreshing}
                onClick={onRefresh}
                size="xs"
                type="button"
                variant="outline"
              >
                <RefreshCw
                  aria-hidden
                  className={cn(
                    "size-3 shrink-0",
                    isRefreshing && "animate-spin motion-reduce:animate-none",
                  )}
                />
                <span>Обновить</span>
              </Button>
            ) : null}
            <div className="flex items-center gap-1.5">
              {selectedTransport && onOpenLink ? (
                <Button
                  data-slot="sap-locks-open-transport"
                  onClick={() =>
                    onOpenLink(`sap://transport/${encodeURIComponent(selectedTransport.trkorr)}`)
                  }
                  onFocus={preloadSapPanelsChunk}
                  onMouseEnter={preloadSapPanelsChunk}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <span className="hidden @[440px]:inline">Открыть запрос</span>
                  <span className="@[440px]:hidden">Запрос</span>
                  <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                </Button>
              ) : null}
              {onSendMessage ? (
                <Button
                  data-slot="sap-locks-send-agent"
                  onClick={() =>
                    void onSendMessage(buildLocksAgentPrompt(payload, selectedTransport))
                  }
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <Bot aria-hidden className="size-3 shrink-0" />
                  <span className="hidden @[440px]:inline">Отправить агенту</span>
                  <span className="@[440px]:hidden">Агенту</span>
                </Button>
              ) : null}
            </div>
          </div>
        </>
      }
      icon={<Lock aria-hidden className="size-3.5 shrink-0" />}
      kind="locks-queue"
      objectName={payload.objectName}
      awaitingUser={awaitingUser}
      onFullscreenChange={onFullscreenChange}
      onOpenSettings={onOpenSettings}
      onRetry={onRetry}
      onToggle={onToggle}
      skeleton={skeleton}
      state={effectiveState}
      title={SAP_LOCKS_QUEUE_TITLE}
    >
      {payload.locked ? (
        <div
          className="flex items-center justify-between gap-2 border-b border-border/60 bg-warning-surface/55 px-2.5 py-2 text-xs"
          data-slot="sap-locks-banner"
        >
          <div className="flex min-w-0 items-center gap-2">
            <SapBadge
              className="h-5 shrink-0 gap-1 rounded-sm border-warning/35 bg-warning-surface px-1.5 font-sans font-medium text-2xs text-warning-foreground"
              variant="outline"
            >
              <Lock aria-hidden className="size-3 shrink-0" />
              <span>Заблокирован</span>
            </SapBadge>
            {payload.lockOwner ? (
              <>
                <span className="hidden min-w-0 truncate text-foreground @[440px]:inline">
                  Блокировку держит {payload.lockOwner}
                </span>
                <span className="min-w-0 truncate text-foreground @[440px]:hidden">
                  {payload.lockOwner}
                </span>
              </>
            ) : null}
          </div>
          {lockCountFull && lockCountCompact ? (
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              <span className="hidden @[440px]:inline">{lockCountFull}</span>
              <span className="@[440px]:hidden">{lockCountCompact}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      {payload.transports.length > 0 ? (
        <div data-slot="sap-locks-queue-list" role="listbox" aria-label="Очередь запросов">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
            <span className="hidden @[440px]:grid @[440px]:flex-1 @[440px]:grid-cols-[minmax(110px,1fr)_minmax(150px,1.2fr)_minmax(110px,1fr)] @[440px]:gap-2">
              <span>Запрос</span>
              <span>Тип и статус</span>
              <span>Владелец</span>
            </span>
            <span className="@[440px]:hidden">Запрос и статус</span>
            <span className="shrink-0">Маршрут STMS</span>
          </div>

          <div className="divide-y divide-border/50">
            {visibleTransports.map((transport) => {
              const isSelected = selectedTransport?.trkorr === transport.trkorr;
              return (
                <div
                  aria-selected={isSelected}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isSelected ? "bg-accent/55" : "hover:bg-accent/35",
                  )}
                  data-locking={transport.isLocking ? "true" : "false"}
                  data-selected={isSelected ? "true" : "false"}
                  data-slot="sap-locks-row"
                  data-trkorr={transport.trkorr}
                  key={transport.trkorr}
                  onClick={() => setSelectedTrkorr(transport.trkorr)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelectedTrkorr(transport.trkorr);
                    }
                  }}
                  role="option"
                  tabIndex={0}
                >
                  <div className="hidden min-w-0 flex-1 grid-cols-[minmax(110px,1fr)_minmax(150px,1.2fr)_minmax(110px,1fr)] items-center gap-2 @[440px]:grid">
                    <span className="flex min-w-0 items-center gap-1 font-medium font-mono text-foreground">
                      {transport.isLocking ? (
                        <Lock
                          aria-label="Блокирующий запрос"
                          className="size-3 shrink-0 text-warning-foreground"
                        />
                      ) : null}
                      <span className="truncate">{transport.trkorr}</span>
                    </span>

                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-muted-foreground">{transport.typeLabel}</span>
                      <SapBadge
                        className={cn(
                          "h-4.5 shrink-0 rounded-sm border-transparent px-1.5 font-sans font-medium text-3xs leading-none",
                          transport.status === "released"
                            ? "bg-success/12 text-success-foreground dark:bg-success/18"
                            : "bg-info/12 text-info-foreground dark:bg-info/18",
                        )}
                        variant="outline"
                      >
                        {transport.statusLabel}
                      </SapBadge>
                    </span>

                    <span className="min-w-0 truncate text-muted-foreground">
                      {transport.owner || "-"}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 @[440px]:hidden">
                    <span className="flex min-w-0 items-center gap-1 font-medium font-mono text-xs text-foreground">
                      {transport.isLocking ? (
                        <Lock
                          aria-label="Блокирующий запрос"
                          className="size-3 shrink-0 text-warning-foreground"
                        />
                      ) : null}
                      <span className="truncate">{transport.trkorr}</span>
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 text-2xs">
                      <span
                        className={cn(
                          "shrink-0 font-medium",
                          transport.status === "released"
                            ? "text-success-foreground"
                            : "text-info-foreground",
                        )}
                      >
                        {transport.statusLabel}
                      </span>
                      {transport.owner ? (
                        <span className="min-w-0 truncate text-muted-foreground">
                          {transport.owner}
                        </span>
                      ) : null}
                    </span>
                  </div>

                  {renderStmsChain(transport)}
                </div>
              );
            })}
          </div>
          {remainingTransports > 0 ? (
            <div
              className="flex items-center justify-between gap-2 border-t border-border/50 px-2.5 py-2 text-2xs text-muted-foreground"
              data-slot="sap-locks-pagination"
            >
              <span className="tabular-nums">
                Показано {visibleTransports.length} из {payload.transports.length}
              </span>
              <Button
                data-slot="sap-mcp-app-load-more"
                onClick={() => setVisibleCount((prev) => prev + pageSize)}
                size="xs"
                type="button"
                variant="outline"
              >
                Показать ещё {Math.min(pageSize, remainingTransports)}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </SapMcpAppV150Shell>
  );
}
