import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
} from "lucide-react";
import type { MouseEvent, ReactElement } from "react";
import { formatSapTransportUri } from "../core/chatBridge";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useSapHost } from "../host/SapHostContext";
import type { SapHostDropdownMenuItem } from "../host/types";
import {
  formatSapPrAtcCountRu,
  formatSapPrFailuresCountRu,
  makeCanonicalEnvProfile,
} from "./sapPrFormatting";
import type { SapPrWorkspaceTab } from "./SapPrWorkspace";

export interface SapPrHeaderProps {
  readonly pr: SapPullRequest | null;
  readonly activeJob: SapBackgroundJob | null;
  readonly prNumber: number;
  readonly baseEnv: "DEV" | "TEST" | "PRD";
  readonly transport?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly activeTab: SapPrWorkspaceTab;
  readonly onSelectTab: (tab: SapPrWorkspaceTab) => void;
  readonly atcFindingCount: number;
  readonly failedTestCount: number;
  readonly unitFailed: boolean;
  readonly pendingDraftCount: number;
  readonly canOperate: boolean;
  readonly isPublishBusy: boolean;
  readonly publishStatus?: "idle" | "pending" | "success" | "error" | undefined;
  readonly publishDisabledReason?: string | undefined;
  readonly onPublish: () => void;
  readonly menuItems: readonly SapHostDropdownMenuItem[];
  readonly renderReviewPopover: (
    trigger: ReactElement,
    controlled?: boolean,
  ) => ReactElement | null;
  readonly closeConfirmOpen: boolean;
  readonly closePending: boolean;
  readonly onConfirmClose: () => void;
  readonly onCancelClose: () => void;
}

const TAB_ORDER: readonly SapPrWorkspaceTab[] = [
  "summary",
  "code",
  "steps",
  "commits",
  "atc",
  "tests",
];

function tabBaseLabel(tab: SapPrWorkspaceTab): string {
  switch (tab) {
    case "summary":
      return "Обзор";
    case "code":
      return "Код";
    case "steps":
      return "Шаги";
    case "commits":
      return "Коммиты";
    case "atc":
      return "ATC";
    case "tests":
      return "Тесты";
  }
}

export function SapPrHeader(p: SapPrHeaderProps) {
  const host = useSapHost();
  const { pr, baseEnv, transport } = p;
  const transportHref = transport ? formatSapTransportUri(transport) : undefined;
  const openTransportLink = (e: MouseEvent) => {
    if (transportHref && host.navigation.openLink) {
      e.preventDefault();
      void host.navigation.openLink(transportHref);
    }
  };

  const showPublishButton =
    pr !== null && (pr.state === "open" || pr.state === "merging" || pr.state === "reconciling");

  const publishBtn = (
    <SapButton
      actionStatus={p.publishDisabledReason ? undefined : p.publishStatus}
      data-slot="sap-pr-publish-button"
      disabled={Boolean(p.publishDisabledReason) || p.isPublishBusy}
      onClick={p.publishDisabledReason ? undefined : p.onPublish}
      pending={p.isPublishBusy}
      pendingLabel={pr?.state === "reconciling" ? "Сверка…" : "Публикация…"}
      size="xs"
      variant="default"
    >
      <span>Опубликовать</span>
    </SapButton>
  );

  const renderStatePill = () => {
    if (!pr) return null;
    if (pr.state === "merged") {
      return (
        <span
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-success/30 bg-success/10 px-2 font-medium text-2xs text-success-foreground leading-none"
          data-pr-state="merged"
          data-slot="sap-pr-state-pill"
        >
          <CheckIcon aria-hidden className="size-3 shrink-0" />
          <span>
            Опубликовано
            <span className="sr-only">{` в ${baseEnv}`}</span>
          </span>
        </span>
      );
    }
    if (pr.state === "merging" || pr.state === "reconciling" || pr.state === "checkpoint_pending") {
      return (
        <span
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-info/30 bg-info/10 px-2 font-medium text-2xs text-info-foreground leading-none"
          data-pr-state={pr.state}
          data-slot="sap-pr-state-pill"
        >
          <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
          <span>
            {pr.state === "reconciling"
              ? "Сверка…"
              : pr.state === "checkpoint_pending"
                ? "Чекпоинт…"
                : "Публикация…"}
          </span>
        </span>
      );
    }
    if (pr.state === "needs_attention") {
      return (
        <span
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-warning/35 bg-warning/10 px-2 font-medium text-2xs text-warning-foreground leading-none"
          data-pr-state="needs_attention"
          data-slot="sap-pr-state-pill"
        >
          <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
          <span>Внимание</span>
        </span>
      );
    }
    if (pr.state === "closed") {
      return (
        <span
          className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-md border border-border/60 bg-muted/50 px-2 font-medium text-2xs text-muted-foreground leading-none"
          data-pr-state="closed"
          data-slot="sap-pr-state-pill"
        >
          Закрыт
        </span>
      );
    }
    return null;
  };

  const isMerged = pr?.state === "merged";
  const selectOptions = TAB_ORDER.map((id) => {
    if (id === "atc" && p.atcFindingCount > 0) {
      return { value: id, label: `ATC  ${formatSapPrAtcCountRu(p.atcFindingCount)}` };
    }
    if (id === "tests" && (p.failedTestCount > 0 || p.unitFailed)) {
      return {
        value: id,
        label:
          p.failedTestCount > 0
            ? `Тесты  ${formatSapPrFailuresCountRu(p.failedTestCount)}`
            : "Тесты  сбой",
      };
    }
    return { value: id, label: tabBaseLabel(id) };
  });

  const reviewTrigger = (
    <SapTooltip label={p.pendingDraftCount ? `Ревью (${p.pendingDraftCount})` : "Оставить ревью"}>
      <SapButton
        aria-label={p.pendingDraftCount ? `Ревью (${p.pendingDraftCount})` : "Ревью"}
        className="shrink-0"
        data-slot="sap-pr-review-trigger"
        disabled={!p.canOperate}
        size="xs"
        variant={p.pendingDraftCount ? "secondary" : "outline"}
      >
        <MessageSquareTextIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="hidden tabular-nums @[520px]/pr-workspace:inline">
          {p.pendingDraftCount ? `Ревью (${p.pendingDraftCount})` : "Ревью"}
        </span>
        {p.pendingDraftCount > 0 && (
          <span
            className="font-mono text-2xs tabular-nums @[520px]/pr-workspace:hidden"
            data-slot="sap-pr-review-draft-count"
          >
            {p.pendingDraftCount}
          </span>
        )}
      </SapButton>
    </SapTooltip>
  );

  return (
    <>
      <header
        className="@container/pr-header flex h-9 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2 border-border/60 border-b px-2.5"
        data-slot="sap-pr-zone-a"
      >
        <div
          className="flex min-w-0 flex-1 flex-nowrap items-center justify-between gap-2"
          data-pr-number={isMerged ? pr.number : undefined}
          data-pr-state={isMerged ? "merged" : undefined}
          data-slot={isMerged ? "sap-pr-merge-status-banner" : undefined}
        >
          <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
            {p.onBack && (
              <SapIconButton
                aria-label="Назад к списку PR"
                className="shrink-0"
                icon={ArrowLeftIcon}
                label="Назад к списку PR"
                onClick={p.onBack}
                size="icon-xs"
              />
            )}
            <SapLogoIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span
              className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums"
              data-slot="sap-pr-number"
            >{`#${p.prNumber}`}</span>
            <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
            {transport && transportHref && (
              <SapTooltip label={`Открыть транспорт ${transport}`}>
                <a
                  className="min-w-0 truncate font-mono text-xs text-muted-foreground tabular-nums hover:text-foreground hover:underline"
                  data-slot="sap-pr-header-transport-link"
                  href={transportHref}
                  onClick={openTransportLink}
                >
                  <span data-slot="sap-pr-transport-link">{transport}</span>
                </a>
              </SapTooltip>
            )}
          </div>
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
            {showPublishButton ? (
              pr?.state === "open" ? (
                p.publishDisabledReason ? (
                  <SapTooltip label={p.publishDisabledReason}>
                    <span className="inline-flex">{publishBtn}</span>
                  </SapTooltip>
                ) : (
                  publishBtn
                )
              ) : (
                renderStatePill()
              )
            ) : (
              renderStatePill()
            )}
          </div>
        </div>
        <host.controls.DropdownMenu
          align="end"
          data-slot="sap-pr-overflow-menu"
          items={p.menuItems}
          side="bottom"
          trigger={
            <SapIconButton
              aria-label="Действия с PR"
              className="shrink-0"
              data-slot="sap-pr-overflow-trigger"
              icon={MoreHorizontalIcon}
              label="Действия с PR"
              size="icon-xs"
            />
          }
        />
      </header>

      {p.closeConfirmOpen && pr && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-error-surface px-3 py-1.5 text-xs"
          data-slot="sap-pr-close-confirm"
          role="alert"
        >
          <span className="min-w-0 text-error-foreground">{`Закрыть PR #${pr.number} без публикации в SAP?`}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <SapButton
              data-slot="sap-pr-close-confirm-submit"
              onClick={p.onConfirmClose}
              pending={p.closePending}
              pendingLabel="Закрытие…"
              size="xs"
              variant="destructive"
            >
              Подтвердить закрытие
            </SapButton>
            <SapButton
              disabled={p.closePending}
              onClick={p.onCancelClose}
              size="xs"
              variant="ghost"
            >
              Отмена
            </SapButton>
          </div>
        </div>
      )}

      <div
        className="flex min-w-0 shrink-0 items-center border-border/60 border-b px-3 py-1.5"
        data-slot="sap-pr-zone-b"
      >
        <h2 className="line-clamp-2 min-w-0 flex-1 font-semibold text-foreground text-sm leading-tight @[760px]/pr-workspace:line-clamp-1 @[760px]/pr-workspace:truncate">
          {pr?.title ?? `SAP PR #${p.prNumber}`}
        </h2>
      </div>

      <nav
        aria-label="Навигация SAP PR"
        className="flex h-9 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-border/60 border-b px-2.5"
        data-slot="sap-pr-workspace-tabs"
      >
        <div className="min-w-0 flex-1 @[395px]/pr-workspace:hidden" data-slot="sap-pr-tab-select">
          <SapSelect
            ariaLabel="Разделы SAP PR"
            className="w-full"
            onValueChange={(next) => {
              if (TAB_ORDER.includes(next as SapPrWorkspaceTab)) {
                p.onSelectTab(next as SapPrWorkspaceTab);
              }
            }}
            options={selectOptions}
            size="compact"
            value={p.activeTab}
          />
        </div>
        <div
          aria-label="Разделы SAP PR"
          className="hidden min-w-0 flex-1 flex-nowrap items-center gap-0.5 @[395px]/pr-workspace:flex"
          role="tablist"
        >
          {TAB_ORDER.map((id) => {
            const active = p.activeTab === id;
            const showAtcBadge = id === "atc" && p.atcFindingCount > 0;
            const showTestBadge = id === "tests" && (p.failedTestCount > 0 || p.unitFailed);
            return (
              <button
                aria-selected={active}
                className={cn(
                  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-1.5 font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @[460px]/pr-workspace:px-2",
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
                data-slot={`sap-pr-tab-${id}`}
                key={id}
                onClick={() => p.onSelectTab(id)}
                role="tab"
                type="button"
              >
                <span>{tabBaseLabel(id)}</span>
                {showAtcBadge && (
                  <span
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-warning-surface px-1 font-mono font-semibold text-3xs text-warning-foreground leading-none tabular-nums"
                    data-slot="sap-pr-tab-atc-badge"
                  >
                    {p.atcFindingCount}
                  </span>
                )}
                {showTestBadge && (
                  <span
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-error-surface px-1 font-mono font-semibold text-3xs text-error-foreground leading-none tabular-nums"
                    data-slot="sap-pr-tab-tests-failed-badge"
                  >
                    {p.failedTestCount > 0 ? p.failedTestCount : "!"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {p.renderReviewPopover(reviewTrigger, true)}
      </nav>
    </>
  );
}
