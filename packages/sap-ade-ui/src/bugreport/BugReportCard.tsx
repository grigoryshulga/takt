import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BugIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  Loader2Icon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";
import type { BugReportRecord, BugReportSeverity, SapEnvironment } from "../core/models";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import {
  describeBugReportFailure,
  formatBugReportIssueLabel,
  formatBugReportRedactionsSummary,
  isBugReportSettingsErrorCode,
  localizeBugReportComponent,
  localizeBugReportSeverity,
  normalizeBugReportNotConfiguredHint,
  sanitizeBugReportEnvironment,
  validateSafeIssueUrl,
} from "./bugReportModel";

export interface BugReportCardProps {
  readonly record: BugReportRecord;
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
  readonly transportConfigured?: boolean | undefined;
  readonly transportHint?: string | undefined;
  readonly busy?: boolean | undefined;
  readonly defaultMetadataOpen?: boolean | undefined;
  readonly onConfirm?: ((reportId: string) => void | Promise<void>) | undefined;
  readonly onReject?: ((reportId: string) => void | Promise<void>) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function severityPillClass(severity: BugReportSeverity): string {
  switch (severity) {
    case "critical":
      return "border-destructive/35 bg-destructive/10 text-destructive";
    case "high":
      return "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/15 dark:text-amber-300";
    case "medium":
    case "low":
      return "border-border/70 bg-muted/70 text-muted-foreground";
  }
}

function environmentPillClass(env: SapEnvironment): string {
  switch (env) {
    case "DEV":
      return "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/15 dark:text-sky-300";
    case "TEST":
      return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300";
    case "PRD":
      return "border-destructive/30 bg-destructive/10 text-destructive";
  }
}

function environmentDotClass(env: SapEnvironment): string {
  switch (env) {
    case "DEV":
      return "bg-sky-500 dark:bg-sky-400";
    case "TEST":
      return "bg-amber-500 dark:bg-amber-400";
    case "PRD":
      return "bg-destructive";
  }
}

export function BugReportCard({
  record,
  gitlabHost,
  gitlabProject,
  transportConfigured,
  transportHint,
  busy = false,
  defaultMetadataOpen = true,
  onConfirm,
  onReject,
  onOpenSettings,
  className,
}: BugReportCardProps) {
  const [metadataOpen, setMetadataOpen] = useState(defaultMetadataOpen);

  if (record.status === "rejected" || record.status === "disabled") {
    return null;
  }

  const safeIssueUrl = validateSafeIssueUrl(record.issueUrl);
  const issueLabel = formatBugReportIssueLabel(record.issueIid, gitlabProject, safeIssueUrl);

  // State B: submitted / deduplicated
  if (record.status === "submitted" || record.status === "deduplicated") {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-3.5 py-2.5 text-foreground",
          className,
        )}
        data-report-id={record.reportId}
        data-slot="sap-bug-report-card"
        data-state="submitted"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCircle2Icon
              aria-hidden
              className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            />
            <span className="font-medium text-sm text-foreground">Отчёт об ошибке отправлен</span>
            <span className="inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/15 dark:text-sky-300">
              agent-report
            </span>
          </div>
          {record.draft.title ? (
            <p className="truncate pl-6 text-muted-foreground text-xs">{record.draft.title}</p>
          ) : null}
        </div>

        {safeIssueUrl ? (
          <a
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-600/10 px-2.5 py-1 font-mono text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-600/18 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300 dark:hover:bg-emerald-400/20"
            href={safeIssueUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            <span>{issueLabel}</span>
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </a>
        ) : null}
      </div>
    );
  }

  // State C: failed / rate_limited (uniform 1px red border, zero left-stripe!)
  if (record.status === "failed" || record.status === "rate_limited") {
    const failure = describeBugReportFailure(record, gitlabHost);
    const showSettingsAction =
      Boolean(onOpenSettings) && isBugReportSettingsErrorCode(record.errorCode);
    return (
      <div
        className={cn(
          "rounded-xl border border-destructive/40 bg-destructive/6 px-3.5 py-3 text-foreground dark:border-destructive/45 dark:bg-destructive/10",
          className,
        )}
        data-report-id={record.reportId}
        data-slot="sap-bug-report-card"
        data-state="failed"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="font-semibold text-destructive text-sm">Не удалось отправить отчёт</div>
            <div className="flex flex-wrap items-center gap-1.5 text-foreground/90 text-xs leading-relaxed">
              <span>{failure.prefix}</span>
              {failure.command ? (
                <code className="rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {failure.command}
                </code>
              ) : null}
              {failure.suffix ? <span>{failure.suffix}</span> : null}
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {showSettingsAction ? (
            <SapButton
              disabled={busy}
              onClick={onOpenSettings}
              size="sm"
              type="button"
              variant="outline"
            >
              Открыть настройки
            </SapButton>
          ) : null}
          {onReject ? (
            <SapButton
              disabled={busy}
              onClick={() => {
                void onReject(record.reportId);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Отклонить
            </SapButton>
          ) : null}
          {onConfirm ? (
            <SapButton
              disabled={busy}
              onClick={() => {
                void onConfirm(record.reportId);
              }}
              size="sm"
              type="button"
              variant="destructive-outline"
            >
              {busy ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : null}
              Повторить
            </SapButton>
          ) : null}
        </div>
      </div>
    );
  }

  // State A: pending_consent (uniform 1px border)
  const isUnconfigured = transportConfigured === false;
  const unconfiguredMessage = normalizeBugReportNotConfiguredHint(transportHint);
  const cleanEnv = sanitizeBugReportEnvironment(record.metadata.environment);
  const redactionsText = formatBugReportRedactionsSummary(
    record.redactionsApplied,
    record.redactionCount,
  );
  const bodyLines = (record.draft.stepsToReproduce || record.draft.summary || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const footerLabel = gitlabProject?.trim()
    ? `${gitlabProject.trim()} / agent-report`
    : "agent-report";
  const showSidecarVersion =
    Boolean(record.metadata.sidecarVersion) &&
    record.metadata.sidecarVersion !== record.metadata.taktVersion;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border/70 bg-card/70 text-foreground shadow-xs/5",
        className,
      )}
      data-report-id={record.reportId}
      data-slot="sap-bug-report-card"
      data-state="pending"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <BugIcon aria-hidden className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="font-semibold text-sm text-foreground">Отправить отчёт об ошибке?</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
            {localizeBugReportComponent(record.draft.component)}
          </span>
          <span
            className={cn(
              "inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium",
              severityPillClass(record.draft.severity),
            )}
          >
            {localizeBugReportSeverity(record.draft.severity)}
          </span>
          <span className="inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/15 dark:text-sky-300">
            agent-report
          </span>
        </div>
      </div>

      {/* Body */}
      <div className="space-y-3 px-3.5 py-3">
        <div className="space-y-1.5">
          <div className="font-semibold text-sm text-foreground">{record.draft.title}</div>
          {bodyLines.length > 0 ? (
            <p className="whitespace-pre-line text-muted-foreground text-xs leading-relaxed">
              {bodyLines.join("\n")}
            </p>
          ) : null}
        </div>

        {/* Collapsible sanitized metadata box */}
        <div className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2">
          <button
            aria-expanded={metadataOpen}
            className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 text-left text-xs font-medium text-foreground"
            onClick={() => setMetadataOpen((open) => !open)}
            type="button"
          >
            <span className="inline-flex items-center gap-1.5">
              {metadataOpen ? (
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
              )}
              <span>Санитизированные метаданные</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              <ShieldCheckIcon aria-hidden className="size-3.5" />
              <span>Секреты очищены</span>
            </span>
          </button>

          {metadataOpen ? (
            <div className="mt-2 space-y-1.5 text-xs" data-slot="bug-report-metadata">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                {record.metadata.taktVersion ? (
                  <span>
                    Takt{" "}
                    <code className="font-mono text-foreground">{record.metadata.taktVersion}</code>
                  </span>
                ) : null}
                {showSidecarVersion ? (
                  <span>
                    Sidecar{" "}
                    <code className="font-mono text-foreground">
                      {record.metadata.sidecarVersion}
                    </code>
                  </span>
                ) : null}
                {record.metadata.os ? (
                  <span>
                    ОС <code className="font-mono text-foreground">{record.metadata.os}</code>
                  </span>
                ) : null}
                {cleanEnv ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span>Среда</span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium",
                        environmentPillClass(cleanEnv),
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn("size-1.5 rounded-full", environmentDotClass(cleanEnv))}
                      />
                      {cleanEnv}
                    </span>
                  </span>
                ) : null}
              </div>
              <div className="text-muted-foreground">
                <span>Очистка </span>
                <span className="text-foreground/90">{redactionsText}</span>
              </div>
            </div>
          ) : null}
        </div>

        {isUnconfigured ? (
          <div
            className="flex flex-col items-start gap-2 rounded-lg border border-warning/35 bg-warning-surface px-3 py-2 text-foreground"
            data-slot="bug-report-transport-warning"
            role="alert"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <p className="text-xs leading-relaxed text-foreground/90">{unconfiguredMessage}</p>
            </div>
            {onOpenSettings ? (
              <SapButton
                className="shrink-0"
                disabled={busy}
                onClick={onOpenSettings}
                size="xs"
                type="button"
                variant="outline"
              >
                Открыть настройки
              </SapButton>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3.5 py-2.5">
        <span className="font-mono text-muted-foreground text-xs">{footerLabel}</span>
        <div className="flex items-center gap-2">
          {onReject ? (
            <SapButton
              disabled={busy}
              onClick={() => {
                void onReject(record.reportId);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Отклонить
            </SapButton>
          ) : null}
          {onConfirm ? (
            <SapButton
              disabled={busy || isUnconfigured}
              onClick={() => {
                void onConfirm(record.reportId);
              }}
              size="sm"
              title={
                isUnconfigured
                  ? "Сначала укажите хост и проект GitLab в разделе «Настройки → SAP ADE → Отчётность об ошибках»"
                  : undefined
              }
              type="button"
              variant="default"
            >
              {busy ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : null}
              Отправить
            </SapButton>
          ) : null}
        </div>
      </div>
    </div>
  );
}
