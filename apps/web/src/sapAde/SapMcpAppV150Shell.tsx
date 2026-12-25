/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE v1.5.0 MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useRef, useState, type ReactNode, type ToggleEvent } from "react";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";
import { isConfirmDialogActive } from "~/confirmDialog";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { normalizeSapMcpAppEnv, type SapMcpAppEnv } from "./sapMcpAppSummary";

const ENV_BADGE_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  TEST: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/50 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_DOT_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const fullscreenSupported =
  typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;

export const SAP_STMS_STAGE_BADGE_CLASSES: Readonly<
  Record<"ok" | "warning" | "error" | "pending", string>
> = {
  ok: "border-transparent bg-success/12 text-success-foreground dark:bg-success/18",
  warning: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  error: "border-transparent bg-error-surface text-error-foreground",
  pending: "border-transparent bg-muted/70 text-muted-foreground",
};

export const SAP_STMS_STAGE_DOT_CLASSES: Readonly<
  Record<"ok" | "warning" | "error" | "pending", string>
> = {
  ok: "bg-success",
  warning: "bg-[var(--sap-env-test)]",
  error: "bg-error",
  pending: "bg-muted-foreground/50",
};

export const SAP_OBJECT_TYPE_BADGE_CLASSES: Readonly<Record<string, string>> = {
  CLAS: "bg-[var(--sap-obj-clas-surface)] text-[var(--sap-obj-clas)]",
  INTF: "bg-[color-mix(in_srgb,var(--sap-obj-intf)_14%,transparent)] text-[var(--sap-obj-intf)]",
  PROG: "bg-[color-mix(in_srgb,var(--sap-obj-prog)_14%,transparent)] text-[var(--sap-obj-prog)]",
  INCL: "bg-[color-mix(in_srgb,var(--sap-obj-prog)_14%,transparent)] text-[var(--sap-obj-prog)]",
  FUGR: "bg-[color-mix(in_srgb,var(--sap-obj-fugr)_14%,transparent)] text-[var(--sap-env-test-fg)]",
  FUNC: "bg-[color-mix(in_srgb,var(--sap-obj-fugr)_14%,transparent)] text-[var(--sap-env-test-fg)]",
  TABL: "bg-[color-mix(in_srgb,var(--sap-obj-tabl)_14%,transparent)] text-[var(--sap-obj-tabl)]",
  STRU: "bg-[color-mix(in_srgb,var(--sap-obj-tabl)_14%,transparent)] text-[var(--sap-obj-tabl)]",
  VIEW: "bg-[color-mix(in_srgb,var(--sap-obj-tabl)_14%,transparent)] text-[var(--sap-obj-tabl)]",
  BADI: "bg-[var(--sap-obj-clas-surface)] text-[var(--sap-obj-clas)]",
};

function SapV150EnvBadge({ env }: { readonly env: SapMcpAppEnv }) {
  return (
    <SapBadge
      className={cn(
        "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
        ENV_BADGE_CLASSES[env],
      )}
      data-sap-env={env.toLowerCase()}
      data-slot="sap-mcp-app-env-badge"
      variant="outline"
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[env])}
        data-slot="sap-mcp-app-env-dot"
      />
      <span className="leading-none">{env}</span>
    </SapBadge>
  );
}

function SapV150SearchInput({
  value,
  onChange,
  onClearAndClose,
  matchSummary,
  placeholder = "Фильтр...",
  autoFocus = false,
  className,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onClearAndClose?: (() => void) | undefined;
  readonly matchSummary?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <label
      className={cn("relative flex min-w-0 items-center", className)}
      data-slot="sap-mcp-app-search-box"
    >
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
      />
      <input
        aria-label={placeholder}
        autoFocus={autoFocus}
        className={cn(
          "h-6 w-full rounded-md border border-border/70 bg-background pl-6.5 text-2xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/60",
          matchSummary ? "pr-11" : "pr-2",
          value.length > 0 && "font-mono",
        )}
        data-slot="sap-mcp-app-filter-input"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            if (value.length > 0) {
              onChange("");
            } else {
              onClearAndClose?.();
            }
          }
        }}
        placeholder={placeholder}
        type="search"
        value={value}
      />
      {matchSummary ? (
        <span
          className="pointer-events-none absolute right-2 font-mono text-2xs text-muted-foreground tabular-nums"
          data-slot="sap-mcp-app-filter-count"
        >
          {matchSummary}
        </span>
      ) : null}
    </label>
  );
}

export interface SapMcpAppV150ShellProps {
  readonly kind: string;
  readonly title: string;
  readonly compactTitle?: string | undefined;
  readonly objectName?: string | undefined;
  readonly env?: string | undefined;
  readonly icon: ReactNode;
  readonly state?: "ready" | "loading" | "empty" | "error";
  readonly skeleton?: ReactNode;
  readonly emptyContent?: ReactNode;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly searchable?: boolean | undefined;
  readonly searchQuery?: string | undefined;
  readonly onSearchChange?: ((query: string) => void) | undefined;
  readonly searchMatchSummary?: string | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly awaitingUser?: boolean | undefined;
  readonly onFullscreenChange?: ((fullscreen: boolean) => void) | undefined;
  readonly footer?: ReactNode;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}

export function SapMcpAppV150Shell({
  kind,
  title,
  compactTitle,
  objectName,
  env,
  icon,
  state = "ready",
  skeleton,
  emptyContent,
  errorMessage = "Не удалось загрузить данные.",
  onRetry,
  onOpenSettings,
  searchable = false,
  searchQuery = "",
  onSearchChange,
  searchMatchSummary,
  searchPlaceholder = "Фильтр...",
  expanded: expandedProp,
  onToggle,
  awaitingUser,
  onFullscreenChange,
  footer,
  className,
  children,
}: SapMcpAppV150ShellProps) {
  const [internalExpanded, setInternalExpanded] = useState(true);
  const [closed, setClosed] = useState(false);
  const [narrowSearchOpen, setNarrowSearchOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [prevAwaitingUser, setPrevAwaitingUser] = useState(awaitingUser);
  const fullscreenActiveRef = useRef(false);

  const expanded = expandedProp ?? internalExpanded;
  const normalizedEnv = normalizeSapMcpAppEnv(env);
  const isError = state === "error";
  const isLoading = state === "loading";
  const showBody = expanded || fullscreen;

  if (prevAwaitingUser !== awaitingUser) {
    setPrevAwaitingUser(awaitingUser);
    if (awaitingUser === true && fullscreen) {
      setFullscreen(false);
    }
  }

  const handleToggle = () => {
    if (onToggle) {
      onToggle();
      return;
    }
    setInternalExpanded((prev) => !prev);
  };

  const emitFullscreenChange = useStableCallback((next: boolean) => {
    if (fullscreenActiveRef.current === next) return;
    fullscreenActiveRef.current = next;
    onFullscreenChange?.(next);
  });

  const attachFullscreenRef = useStableCallback((marker: HTMLSpanElement) => {
    const box = marker.parentElement;
    if (fullscreenSupported && box && !box.matches(":popover-open")) {
      box.showPopover();
    }
    emitFullscreenChange(true);
    return () => {
      if (fullscreenSupported && box && box.matches(":popover-open")) {
        box.hidePopover();
      }
      emitFullscreenChange(false);
    };
  });

  const showFullscreenButton = awaitingUser !== true;

  const setFullscreenSync = (next: boolean) => {
    if (next && (awaitingUser === true || isConfirmDialogActive())) return;
    if (!next) {
      flushSync(() => setFullscreen(false));
      return;
    }
    flushSync(() => setFullscreen(true));
  };

  const handlePopoverToggle = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.newState === "closed" && fullscreen) {
      setFullscreen(false);
    }
  };

  const handleCloseNarrowSearch = () => {
    setNarrowSearchOpen(false);
    onSearchChange?.("");
  };

  if (closed) {
    return (
      <T3SapHostProvider reuseIfPresent>
        <div
          className={cn(
            "flex h-9 items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-2.5 text-muted-foreground text-xs",
            className,
          )}
          data-sap-mcp-app-closed="true"
          data-sap-mcp-app-kind={kind}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {icon}
            <span className="truncate">{title}</span>
            {objectName ? (
              <span className="truncate font-mono text-foreground">{objectName}</span>
            ) : null}
          </span>
          <Button
            data-slot="sap-mcp-app-restore"
            onClick={() => setClosed(false)}
            size="xs"
            type="button"
            variant="ghost"
          >
            Показать
          </Button>
        </div>
      </T3SapHostProvider>
    );
  }

  return (
    <T3SapHostProvider reuseIfPresent>
      <div
        className={cn(
          "@container overflow-hidden rounded-lg border bg-card",
          isError ? "border-error/50" : "border-border/70",
          fullscreen &&
            "fixed inset-0 z-50 m-0 flex h-dvh max-h-none w-dvw max-w-none flex-col rounded-none border-0 bg-background",
          className,
        )}
        data-mcp-app-fullscreen={fullscreen ? "" : undefined}
        data-sap-mcp-app-expanded={expanded ? "true" : "false"}
        data-sap-mcp-app-frame="v150"
        data-sap-mcp-app-kind={kind}
        data-sap-mcp-app-state={state}
        onToggle={fullscreenSupported ? handlePopoverToggle : undefined}
        popover={fullscreenSupported && fullscreen ? "auto" : undefined}
      >
        {fullscreen ? <span aria-hidden className="hidden" ref={attachFullscreenRef} /> : null}
        <div
          className={cn(
            "relative flex h-9 shrink-0 min-w-0 items-center justify-between gap-1.5 px-2.5 select-none",
            showBody &&
              (isError ? "border-b border-error/25 bg-card" : "border-b border-border/60 bg-card"),
          )}
          data-sap-mcp-app-header=""
          data-sap-mcp-app-search-open={narrowSearchOpen ? "true" : "false"}
        >
          {narrowSearchOpen && searchable && onSearchChange ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5"
              data-slot="sap-mcp-app-narrow-search"
            >
              <span className="shrink-0 text-muted-foreground">{icon}</span>
              <SapV150SearchInput
                autoFocus
                className="flex-1"
                matchSummary={searchMatchSummary}
                onChange={onSearchChange}
                onClearAndClose={handleCloseNarrowSearch}
                placeholder={searchPlaceholder}
                value={searchQuery}
              />
              <Button
                aria-label="Закрыть поиск"
                data-slot="sap-mcp-app-search-close"
                onClick={handleCloseNarrowSearch}
                size="icon-xs"
                type="button"
                variant="ghost-muted"
              >
                <X aria-hidden className="size-3.5" />
              </Button>
            </div>
          ) : (
            <>
              <button
                aria-expanded={expanded}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                data-slot="sap-mcp-app-toggle"
                onClick={handleToggle}
                type="button"
              >
                {expanded ? (
                  <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="shrink-0 text-muted-foreground">{icon}</span>
                {compactTitle ? (
                  <>
                    <span className="hidden shrink-0 font-medium text-xs text-foreground @[440px]:inline">
                      {title}
                    </span>
                    <span className="shrink-0 font-medium text-xs text-foreground @[440px]:hidden">
                      {compactTitle}
                    </span>
                  </>
                ) : (
                  <span className="shrink-0 font-medium text-xs text-foreground">{title}</span>
                )}
                {objectName ? (
                  <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                    {objectName}
                  </span>
                ) : null}
                {normalizedEnv ? <SapV150EnvBadge env={normalizedEnv} /> : null}
              </button>

              <div className="flex shrink-0 items-center gap-1">
                {isLoading ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-1.5 font-medium text-xs text-info-foreground"
                    data-slot="sap-mcp-app-status"
                    data-status-kind="loading"
                  >
                    {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css with prefers-reduced-motion support */}
                    <Loader2 aria-hidden className="sap-spinner size-3.5 shrink-0" />
                    <span className="hidden @[440px]:inline">Загрузка...</span>
                  </span>
                ) : isError ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-xs text-error-foreground"
                    data-slot="sap-mcp-app-status"
                    data-status-kind="error"
                  >
                    <CircleAlert aria-hidden className="size-3.5 shrink-0" />
                    <span>Ошибка</span>
                  </span>
                ) : (
                  <>
                    {searchable && onSearchChange ? (
                      <>
                        <SapV150SearchInput
                          className="hidden w-36 @[440px]:flex"
                          matchSummary={searchQuery.trim() ? searchMatchSummary : undefined}
                          onChange={onSearchChange}
                          placeholder={searchPlaceholder}
                          value={searchQuery}
                        />
                        <Button
                          aria-label="Поиск"
                          className="@[440px]:hidden"
                          data-slot="sap-mcp-app-search-toggle"
                          onClick={() => setNarrowSearchOpen(true)}
                          size="icon-xs"
                          type="button"
                          variant="ghost-muted"
                        >
                          <Search aria-hidden className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                    {fullscreen ? (
                      <Button
                        aria-label="Свернуть с полного экрана"
                        data-slot="sap-mcp-app-exit-fullscreen"
                        onClick={() => setFullscreenSync(false)}
                        size="icon-xs"
                        type="button"
                        variant="ghost-muted"
                      >
                        <Minimize2 aria-hidden className="size-3.5" />
                      </Button>
                    ) : showFullscreenButton ? (
                      <Button
                        aria-label="На весь экран"
                        data-slot="sap-mcp-app-fullscreen"
                        onClick={() => setFullscreenSync(true)}
                        size="icon-xs"
                        type="button"
                        variant="ghost-muted"
                      >
                        <Maximize2 aria-hidden className="size-3.5" />
                      </Button>
                    ) : null}
                  </>
                )}

                {!fullscreen ? (
                  <Button
                    aria-label="Скрыть карточку"
                    data-slot="sap-mcp-app-close"
                    onClick={() => setClosed(true)}
                    size="icon-xs"
                    type="button"
                    variant="ghost-muted"
                  >
                    <X aria-hidden className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </>
          )}

          {isLoading ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-border/60"
              data-slot="sap-mcp-app-loading-bar"
            >
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css with prefers-reduced-motion support */}
              <span className="sap-card-progress-indeterminate block h-full bg-info" />
            </span>
          ) : null}
        </div>

        {showBody ? (
          <div className={cn("min-h-0", fullscreen && "flex-1 overflow-y-auto")}>
            {isLoading ? (
              (skeleton ?? (
                <div
                  aria-label="Загрузка"
                  className="flex flex-col gap-2.5 px-3 py-3"
                  data-slot="sap-mcp-app-skeleton"
                  role="status"
                >
                  {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
                  <div className="sap-shimmer h-3 w-3/4 rounded-sm" />
                  {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
                  <div className="sap-shimmer h-3 w-1/2 rounded-sm" />
                  {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
                  <div className="sap-shimmer h-3 w-2/3 rounded-sm" />
                </div>
              ))
            ) : isError ? (
              <div
                className="flex flex-col gap-2.5 px-3 py-2.5"
                data-slot="sap-mcp-app-error"
                role="alert"
              >
                <p className="text-foreground text-xs leading-relaxed">{errorMessage}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {onRetry ? (
                    <Button
                      data-slot="sap-mcp-app-retry"
                      onClick={onRetry}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <RefreshCw aria-hidden className="size-3 shrink-0" />
                      <span>Повторить</span>
                    </Button>
                  ) : null}
                  {onOpenSettings ? (
                    <Button
                      data-slot="sap-mcp-app-open-settings"
                      onClick={onOpenSettings}
                      size="xs"
                      type="button"
                      variant="ghost-muted"
                    >
                      <span>
                        {normalizedEnv ? `Настройки профиля ${normalizedEnv}` : "Настройки профиля"}
                      </span>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : state === "empty" ? (
              emptyContent
            ) : (
              children
            )}
          </div>
        ) : null}

        {showBody && !isLoading && !isError && state !== "empty" && footer ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-card px-2.5 py-1.5 text-2xs text-muted-foreground"
            data-slot="sap-mcp-app-footer"
          >
            {footer}
          </div>
        ) : null}
      </div>
    </T3SapHostProvider>
  );
}
