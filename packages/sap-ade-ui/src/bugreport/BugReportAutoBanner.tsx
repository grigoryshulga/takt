import { ArrowUpRightIcon, CheckCircle2Icon, SettingsIcon } from "lucide-react";
import type { BugReportRecord } from "../core/models";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import {
  formatBugReportIssueLabel,
  localizeBugReportComponent,
  validateSafeIssueUrl,
} from "./bugReportModel";

export interface BugReportAutoBannerProps {
  readonly record: BugReportRecord;
  readonly gitlabProject?: string | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function BugReportAutoBanner({
  record,
  gitlabProject,
  onOpenSettings,
  className,
}: BugReportAutoBannerProps) {
  const safeIssueUrl = validateSafeIssueUrl(record.issueUrl);
  const issueLabel = formatBugReportIssueLabel(record.issueIid, gitlabProject, safeIssueUrl);

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 px-3.5 py-2 text-foreground",
        className,
      )}
      data-report-id={record.reportId}
      data-slot="sap-bug-report-auto-banner"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <CheckCircle2Icon
          aria-hidden
          className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
        <span className="font-medium text-xs text-foreground">
          Отчёт об ошибке отправлен автоматически
        </span>
        <span className="inline-flex items-center rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
          {localizeBugReportComponent(record.draft.component)}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {safeIssueUrl ? (
          <a
            className="inline-flex items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-600/10 px-2 py-1 font-mono text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-600/18 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300 dark:hover:bg-emerald-400/20"
            href={safeIssueUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            <span>{issueLabel}</span>
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </a>
        ) : null}
        {onOpenSettings ? (
          <SapTooltip label="Настройки">
            <button
              aria-label="Настройки отправки отчётов об ошибках"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border/70 bg-background/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={onOpenSettings}
              type="button"
            >
              <SettingsIcon aria-hidden className="size-3.5" />
            </button>
          </SapTooltip>
        ) : null}
      </div>
    </div>
  );
}
