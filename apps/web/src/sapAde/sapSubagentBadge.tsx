import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { normalizeSapEnvironmentTone } from "@sap-ade/ui/models";
import { useSapStore } from "@sap-ade/ui/store";
import type {
  SapEnvironmentTone,
  SapSidebarBindingSummary,
  SapSidebarTransportSummary,
} from "@sap-ade/ui/types";
import { AlertTriangleIcon, LockIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useRightPanelStore } from "../rightPanelStore";
import { formatSapRoute } from "./sapBindingsStore";

function toneDotClassName(tone: SapEnvironmentTone): string {
  switch (normalizeSapEnvironmentTone(tone)) {
    case "prd":
      return "bg-error";
    case "test":
      return "bg-warning";
    case "dev":
      return "bg-success";
  }
}

function toneDisplayLabel(tone: SapEnvironmentTone): "DEV" | "TEST" | "PRD" {
  switch (normalizeSapEnvironmentTone(tone)) {
    case "prd":
      return "PRD";
    case "test":
      return "TEST";
    case "dev":
      return "DEV";
  }
}

function primaryTransport(
  transports: readonly SapSidebarTransportSummary[],
): SapSidebarTransportSummary | null {
  return transports.find((item) => item.isPrimary) ?? transports[0] ?? null;
}

function resolveLockCount(summary: SapSidebarBindingSummary): number {
  const listedCount = summary.heldLocks?.length ?? 0;
  if (typeof summary.lockCount === "number" && Number.isFinite(summary.lockCount)) {
    return Math.max(0, Math.trunc(summary.lockCount), listedCount);
  }
  return listedCount;
}

export function SapSubagentBadgeContent(props: {
  readonly summary: SapSidebarBindingSummary;
  readonly panelRef: ScopedThreadRef;
  readonly inline?: boolean | undefined;
}) {
  const { summary } = props;
  const tone = normalizeSapEnvironmentTone(summary.environmentTone);
  const toneLabel = toneDisplayLabel(tone);
  const primary = primaryTransport(summary.transports);
  const route = formatSapRoute(summary);
  const fallbackLabel = summary.profileLabel?.trim() || route;
  const isReleased = primary !== null && primary.status === "R";
  const extraCount = summary.transports.length > 1 ? summary.transports.length - 1 : 0;
  const lockCount = resolveLockCount(summary);
  const heldLocks = summary.heldLocks ?? [];
  const showCollisions = lockCount === 0 && summary.collisionCount > 0;

  const openSapFromBadge = () => {
    useRightPanelStore.getState().open(props.panelRef, "sap");
    const store = useSapStore.getState();
    store.setActiveWorkspace(summary.workspaceId);
    store.navigateWorktreeTab(summary.workspaceId, "objects", "");
  };

  const detailParts = [`SAP ${toneLabel} ${route}`];
  if (primary) {
    detailParts.push(
      `CTS ${primary.trkorr}${isReleased ? " (выпущен)" : ""}${extraCount > 0 ? ` +${extraCount}` : ""}`,
    );
  } else {
    detailParts.push(fallbackLabel);
  }
  if (lockCount > 0) {
    detailParts.push(
      heldLocks.length > 0
        ? `Локи SAP (${lockCount}): ${heldLocks.join(", ")}`
        : `Локи SAP: ${lockCount}`,
    );
  } else if (showCollisions) {
    detailParts.push(
      summary.collisionTargets.length > 0
        ? `Коллизии SAP (${summary.collisionCount}): ${summary.collisionTargets.join(", ")}`
        : `Коллизии SAP: ${summary.collisionCount}`,
    );
  }
  if (summary.pendingApprovals > 0) {
    detailParts.push(`Ожидают подтверждения: ${summary.pendingApprovals}`);
  }
  const detailText = detailParts.join(" · ");

  const triggerClassName = props.inline
    ? "ml-1.5 inline-flex max-w-48 shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-border/80 bg-muted/70 px-1.5 py-0.5 align-middle text-2xs leading-none transition-colors hover:bg-accent/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    : "inline-flex max-w-48 shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-border/80 bg-muted/70 px-1.5 py-0.5 text-2xs leading-none transition-colors hover:bg-accent/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

  return (
    <Tooltip>
      <TooltipTrigger
        delay={250}
        render={
          <span
            role="button"
            tabIndex={0}
            data-testid="sap-subagent-badge"
            data-sap-tone={tone}
            aria-label={detailText}
            className={triggerClassName}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              openSapFromBadge();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              openSapFromBadge();
            }}
          />
        }
      >
        <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${toneDotClassName(tone)}`} />
        <span
          data-testid="sap-subagent-cts"
          className={
            primary === null
              ? "min-w-0 truncate font-mono text-muted-foreground"
              : isReleased
                ? "min-w-0 truncate font-mono text-muted-foreground"
                : "min-w-0 truncate font-mono text-foreground"
          }
        >
          {primary ? primary.trkorr : fallbackLabel}
          {isReleased ? (
            <span aria-hidden className="text-success-foreground">
              ✓
            </span>
          ) : null}
        </span>
        {extraCount > 0 ? (
          <span className="shrink-0 font-mono text-muted-foreground">+{extraCount}</span>
        ) : null}
        {lockCount > 0 ? (
          <span
            data-testid="sap-subagent-locks"
            className="inline-flex shrink-0 items-center gap-0.5 font-mono text-warning-foreground tabular-nums"
          >
            <LockIcon aria-hidden className="size-2.5 shrink-0" />
            <span>{lockCount}</span>
          </span>
        ) : showCollisions ? (
          <span
            data-testid="sap-subagent-collisions"
            className="inline-flex shrink-0 items-center gap-0.5 font-mono text-warning-foreground tabular-nums"
          >
            <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
            <span>{summary.collisionCount}</span>
          </span>
        ) : null}
        {summary.pendingApprovals > 0 ? (
          <span
            data-testid="sap-subagent-pending-approvals"
            className="inline-flex shrink-0 items-center rounded-sm bg-warning-surface px-1 py-px font-mono text-warning-foreground tabular-nums"
          >
            ●{summary.pendingApprovals}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="left">{detailText}</TooltipPopup>
    </Tooltip>
  );
}
