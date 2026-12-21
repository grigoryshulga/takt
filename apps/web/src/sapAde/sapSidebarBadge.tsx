/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { normalizeSapEnvironmentTone } from "@sap-ade/ui/models";
import type {
  SapEnvironmentTone,
  SapSidebarBindingSummary,
  SapSidebarTransportSummary,
} from "@sap-ade/ui/types";
import { AlertTriangleIcon, PackageIcon } from "lucide-react";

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

function transportStatusLabel(status: SapSidebarTransportSummary["status"]): string {
  if (status === "D") return "изменяемый";
  if (status === "R") return "выпущен";
  return "";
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
