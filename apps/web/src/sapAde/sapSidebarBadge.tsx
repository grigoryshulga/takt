/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  normalizeSapEnvironmentTone,
  useSapStore,
  type SapEnvironmentTone,
  type SapSidebarBindingSummary,
  type SapSidebarTransportSummary,
} from "@sap-ade/ui";
import { AlertTriangleIcon, PackageIcon } from "lucide-react";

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

function primaryTransport(
  transports: readonly SapSidebarTransportSummary[],
): SapSidebarTransportSummary | null {
  return transports.find((item) => item.isPrimary) ?? transports[0] ?? null;
}

function transportStatusLabel(status: SapSidebarTransportSummary["status"]): string {
  if (status === "D") return "изменяемый";
  if (status === "R") return "выпущен";
  return "";
}

function collisionAriaLabel(summary: SapSidebarBindingSummary): string {
  if (summary.collisionTargets.length > 0) {
    return `Коллизии SAP (${summary.collisionCount}): ${summary.collisionTargets.join(", ")}`;
  }
  return `Коллизии SAP: ${summary.collisionCount}`;
}

export function SapSidebarThreadBadge(props: {
  readonly summary: SapSidebarBindingSummary;
  readonly threadRef: ScopedThreadRef;
  readonly multiline: boolean;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const { summary } = props;
  const tone = normalizeSapEnvironmentTone(summary.environmentTone);
  const primary = primaryTransport(summary.transports);
  const route = formatSapRoute(summary);
  const badgeLabel = summary.profileLabel?.trim() || route;
  const isReleased = primary !== null && primary.status === "R";
  const extraCount = summary.transports.length > 1 ? summary.transports.length - 1 : 0;

  const openSapFromBadge = () => {
    props.onThreadActivate(props.threadRef);
    useRightPanelStore.getState().open(props.threadRef, "sap");
    const store = useSapStore.getState();
    store.setActiveWorkspace(summary.workspaceId);
    store.navigateWorktreeTab(
      summary.workspaceId,
      summary.pendingApprovals > 0 ? "approvals" : "transports",
      "",
    );
  };

  const ariaLabelParts = [`SAP ${route}`];
  if (primary) ariaLabelParts.push(`CTS ${primary.trkorr}`);
  if (summary.pendingApprovals > 0) {
    ariaLabelParts.push(`публикаций: ${summary.pendingApprovals}`);
  }
  if (summary.collisionCount > 0) {
    ariaLabelParts.push(`коллизий: ${summary.collisionCount}`);
  }

  return (
    <button
      type="button"
      data-testid="sap-sidebar-badge"
      data-sap-tone={tone}
      aria-label={ariaLabelParts.join(" · ")}
      className={
        props.multiline
          ? "inline-flex max-w-44 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs leading-tight transition-colors hover:bg-accent/70"
          : "inline-flex max-w-28 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-2xs leading-tight transition-colors hover:bg-accent/70"
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        openSapFromBadge();
      }}
    >
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${toneDotClassName(tone)}`} />
      {props.multiline ? (
        <>
          <span className="min-w-0 truncate font-medium text-muted-foreground">{badgeLabel}</span>
          {primary ? (
            <>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <span
                className={
                  isReleased
                    ? "truncate font-mono text-muted-foreground"
                    : primary.status === "D"
                      ? "truncate font-mono text-success-foreground"
                      : "truncate font-mono text-foreground"
                }
              >
                {primary.trkorr}
                {isReleased ? "✓" : ""}
              </span>
              {extraCount > 0 ? (
                <span className="shrink-0 font-mono text-muted-foreground">+{extraCount}</span>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <span
          className={
            primary && isReleased
              ? "truncate font-mono text-2xs text-muted-foreground"
              : primary && primary.status === "D"
                ? "truncate font-mono text-2xs text-success-foreground"
                : "truncate font-mono text-2xs text-foreground"
          }
        >
          {primary ? `${primary.trkorr}${isReleased ? "✓" : ""}` : badgeLabel}
        </span>
      )}
      {summary.pendingApprovals > 0 ? (
        <span
          data-testid="sap-sidebar-pending-approvals"
          className="shrink-0 font-mono text-warning-foreground tabular-nums"
        >
          ●{summary.pendingApprovals}
        </span>
      ) : null}
      {summary.collisionCount > 0 ? (
        <AlertTriangleIcon
          data-testid="sap-sidebar-collision-icon"
          aria-label={collisionAriaLabel(summary)}
          className="size-3 shrink-0 text-warning-foreground"
        />
      ) : null}
    </button>
  );
}

export function SapSidebarHoverRowsContent(props: { readonly summary: SapSidebarBindingSummary }) {
  const { summary } = props;
  const tone = normalizeSapEnvironmentTone(summary.environmentTone);
  const route = formatSapRoute(summary);
  return (
    <>
      <div
        data-testid="sap-hover-route"
        className="flex min-w-0 items-center gap-2 text-xs text-foreground"
      >
        <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${toneDotClassName(tone)}`} />
        <span className="min-w-0 truncate font-mono">
          {summary.profileLabel} · {route}
          {summary.readOnly ? " (только чтение)" : ""}
        </span>
      </div>
      {summary.transports.map((transport) => {
        const statusLabel = transportStatusLabel(transport.status);
        return (
          <div
            key={transport.trkorr}
            data-testid={`sap-hover-transport-${transport.trkorr}`}
            className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          >
            <PackageIcon aria-hidden className="size-3 shrink-0 stroke-muted-foreground" />
            <span className="shrink-0 font-mono text-foreground">{transport.trkorr}</span>
            {statusLabel ? <span className="shrink-0">{statusLabel}</span> : null}
            <span className="shrink-0 tabular-nums">{transport.objectCount} об.</span>
            {transport.description ? (
              <span className="min-w-0 truncate">{transport.description}</span>
            ) : null}
          </div>
        );
      })}
      {summary.pendingApprovals > 0 || summary.collisionCount > 0 ? (
        <div
          data-testid="sap-hover-alerts"
          className="flex min-w-0 items-start gap-2 text-xs text-warning-foreground"
        >
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
          <div className="min-w-0 flex-1 wrap-break-word">
            {summary.pendingApprovals > 0 ? (
              <span>Ожидают публикации: {summary.pendingApprovals}</span>
            ) : null}
            {summary.pendingApprovals > 0 && summary.collisionCount > 0 ? <span> · </span> : null}
            {summary.collisionCount > 0 ? (
              <span>
                Коллизии ({summary.collisionCount})
                {summary.collisionTargets.length > 0
                  ? `: ${summary.collisionTargets.join(", ")}`
                  : ""}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
