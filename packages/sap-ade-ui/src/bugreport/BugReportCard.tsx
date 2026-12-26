import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BugIcon,
  CheckCircle2Icon,
  Loader2Icon,
  SettingsIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";
import type { BugReportRecord, BugReportSeverity } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { cn } from "../core/ui/cn";
import * as m from "./bugReportModel";

type Opt<T> = T | undefined;
export interface BugReportAutoBannerProps {
  readonly record: BugReportRecord;
  readonly gitlabProject?: Opt<string>;
  readonly onOpenSettings?: Opt<() => void>;
  readonly className?: Opt<string>;
}
export interface BugReportCardProps extends BugReportAutoBannerProps {
  readonly gitlabHost?: Opt<string>;
  readonly transportConfigured?: Opt<boolean>;
  readonly transportHint?: Opt<string>;
  readonly busy?: Opt<boolean>;
  readonly defaultMetadataOpen?: Opt<boolean>;
  readonly onConfirm?: Opt<(reportId: string) => void | Promise<void>>;
  readonly onReject?: Opt<(reportId: string) => void | Promise<void>>;
}

const SEV_VAR: Record<BugReportSeverity, "error" | "warning" | "secondary"> = {
  critical: "error",
  high: "warning",
  medium: "secondary",
  low: "secondary",
};
const C = {
  link: "inline-flex shrink-0 items-center gap-1 rounded-md border border-success/32 bg-success/8 px-2 py-1 font-mono text-xs font-medium text-success-foreground hover:bg-success/16",
  row: "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 px-3.5 py-2",
  fail: "rounded-xl border border-destructive/40 bg-destructive/6 px-3.5 py-3 dark:bg-destructive/10",
  card: "overflow-hidden rounded-xl border border-border/70 bg-card/70 shadow-xs/5",
  head: "flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5",
  foot: "flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3.5 py-2.5",
  meta: "rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-xs",
  warn: "flex flex-col items-start gap-2 rounded-lg border border-warning/35 bg-warning-surface px-3 py-2 text-xs",
  code: "rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[11px]",
};
const UNCFG =
  "Сначала укажите хост и проект GitLab в разделе «Настройки → SAP ADE → Отчётность об ошибках»";

function IssueLink({ record, project }: { record: BugReportRecord; project?: Opt<string> }) {
  const href = m.validateSafeIssueUrl(record.issueUrl);
  return href ? (
    <a className={C.link} href={href} rel="noopener noreferrer" target="_blank">
      {m.formatBugReportIssueLabel(record.issueIid, project, href)}
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </a>
  ) : null;
}

function Actions(p: {
  id: string;
  busy: boolean;
  confirmLabel: string;
  confirmDisabled?: boolean;
  confirmVariant?: "default" | "destructive-outline";
  confirmTitle?: string;
  onSettings?: Opt<() => void>;
  onReject?: Opt<(id: string) => void | Promise<void>>;
  onConfirm?: Opt<(id: string) => void | Promise<void>>;
}) {
  const { id, busy, onSettings, onReject, onConfirm } = p;
  return (
    <>
      {onSettings && (
        <SapButton disabled={busy} onClick={onSettings} size="sm" variant="outline">
          Открыть настройки
        </SapButton>
      )}
      {onReject && (
        <SapButton disabled={busy} onClick={() => void onReject(id)} size="sm" variant="outline">
          Отклонить
        </SapButton>
      )}
      {onConfirm && (
        <SapButton
          disabled={busy || p.confirmDisabled}
          onClick={() => void onConfirm(id)}
          size="sm"
          variant={p.confirmVariant ?? "default"}
          {...(p.confirmTitle ? { title: p.confirmTitle } : {})}
        >
          {busy && <Loader2Icon aria-hidden className="size-3.5 animate-spin" />}
          {p.confirmLabel}
        </SapButton>
      )}
    </>
  );
}

export function BugReportAutoBanner(p: BugReportAutoBannerProps) {
  const { record, gitlabProject, onOpenSettings, className } = p;
  return (
    <div
      className={cn(C.row, className)}
      data-report-id={record.reportId}
      data-slot="sap-bug-report-auto-banner"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success-foreground" />
        <span className="font-medium text-xs">Отчёт об ошибке отправлен автоматически</span>
        <SapBadge size="sm" variant="secondary">
          {m.localizeBugReportComponent(record.draft.component)}
        </SapBadge>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <IssueLink project={gitlabProject} record={record} />
        {onOpenSettings && (
          <SapIconButton
            icon={SettingsIcon}
            label="Настройки отправки отчётов об ошибках"
            onClick={onOpenSettings}
            size="icon-sm"
            variant="outline"
          />
        )}
      </div>
    </div>
  );
}

export function BugReportCard(p: BugReportCardProps) {
  const { record, busy = false, onConfirm, onReject, onOpenSettings } = p;
  const [metaOpen, setMetaOpen] = useState(p.defaultMetadataOpen ?? true);
  if (record.status === "rejected" || record.status === "disabled") return null;

  if (record.status === "submitted" || record.status === "deduplicated") {
    return (
      <div
        className={cn(C.row, "py-2.5", p.className)}
        data-report-id={record.reportId}
        data-slot="sap-bug-report-card"
        data-state="submitted"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success-foreground" />
            <span className="font-medium text-sm">Отчёт об ошибке отправлен</span>
            <SapBadge size="sm" variant="info">
              agent-report
            </SapBadge>
          </div>
          {record.draft.title && (
            <p className="truncate pl-6 text-muted-foreground text-xs">{record.draft.title}</p>
          )}
        </div>
        <IssueLink project={p.gitlabProject} record={record} />
      </div>
    );
  }

  if (record.status === "failed" || record.status === "rate_limited") {
    const f = m.describeBugReportFailure(record, p.gitlabHost);
    return (
      <div
        className={cn(C.fail, p.className)}
        data-report-id={record.reportId}
        data-slot="sap-bug-report-card"
        data-state="failed"
      >
        <div className="flex items-start gap-2.5 text-xs">
          <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="font-semibold text-destructive text-sm">Не удалось отправить отчёт</div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span>{f.prefix}</span>
              {f.command && <code className={C.code}>{f.command}</code>}
              {f.suffix && <span>{f.suffix}</span>}
            </div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Actions
            busy={busy}
            confirmLabel="Повторить"
            confirmVariant="destructive-outline"
            id={record.reportId}
            onConfirm={onConfirm}
            onReject={onReject}
            onSettings={
              m.isBugReportSettingsErrorCode(record.errorCode) ? onOpenSettings : undefined
            }
          />
        </div>
      </div>
    );
  }

  const uncfg = p.transportConfigured === false;
  const env = m.sanitizeBugReportEnvironment(record.metadata.environment);
  const body = (record.draft.stepsToReproduce || record.draft.summary || "").trim();
  const { taktVersion, sidecarVersion, os } = record.metadata;
  const meta = [
    taktVersion && ["Takt", taktVersion],
    sidecarVersion && sidecarVersion !== taktVersion && ["Sidecar", sidecarVersion],
    os && ["ОС", os],
  ].filter(Boolean) as [string, string][];
  const proj = p.gitlabProject?.trim();

  return (
    <div
      className={cn(C.card, p.className)}
      data-report-id={record.reportId}
      data-slot="sap-bug-report-card"
      data-state="pending"
    >
      <div className={C.head}>
        <div className="flex items-center gap-2 font-semibold text-sm">
          <BugIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
          Отправить отчёт об ошибке?
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <SapBadge size="sm" variant="secondary">
            {m.localizeBugReportComponent(record.draft.component)}
          </SapBadge>
          <SapBadge size="sm" variant={SEV_VAR[record.draft.severity]}>
            {m.localizeBugReportSeverity(record.draft.severity)}
          </SapBadge>
          <SapBadge size="sm" variant="info">
            agent-report
          </SapBadge>
        </div>
      </div>
      <div className="space-y-3 px-3.5 py-3">
        <div className="space-y-1.5">
          <div className="font-semibold text-sm">{record.draft.title}</div>
          {body && <p className="whitespace-pre-line text-muted-foreground text-xs">{body}</p>}
        </div>
        <div className={C.meta}>
          <button
            aria-expanded={metaOpen}
            className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 text-left font-medium"
            onClick={() => setMetaOpen((o) => !o)}
            type="button"
          >
            <span>{metaOpen ? "▾" : "▸"} Санитизированные метаданные</span>
            <span className="inline-flex items-center gap-1 text-[11px] text-success-foreground">
              <ShieldCheckIcon aria-hidden className="size-3.5" />
              Секреты очищены
            </span>
          </button>
          {metaOpen && (
            <div className="mt-2 space-y-1.5 text-muted-foreground" data-slot="bug-report-metadata">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {meta.map(([k, v]) => (
                  <span key={k}>
                    {k} <code className="font-mono text-foreground">{v}</code>
                  </span>
                ))}
                {env && (
                  <span className="inline-flex items-center gap-1.5">
                    Среда <SapContourBadge env={env} size="sm" />
                  </span>
                )}
              </div>
              <div>
                Очистка{" "}
                <span className="text-foreground/90">
                  {m.formatBugReportRedactionsSummary(
                    record.redactionsApplied,
                    record.redactionCount,
                  )}
                </span>
              </div>
            </div>
          )}
        </div>
        {uncfg && (
          <div className={C.warn} data-slot="bug-report-transport-warning" role="alert">
            <div className="flex items-start gap-2">
              <AlertCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <p className="text-foreground/90">
                {m.normalizeBugReportNotConfiguredHint(p.transportHint)}
              </p>
            </div>
            {onOpenSettings && (
              <SapButton disabled={busy} onClick={onOpenSettings} size="xs" variant="outline">
                Открыть настройки
              </SapButton>
            )}
          </div>
        )}
      </div>
      <div className={C.foot}>
        <span className="font-mono text-muted-foreground text-xs">
          {proj ? `${proj} / agent-report` : "agent-report"}
        </span>
        <div className="flex items-center gap-2">
          <Actions
            busy={busy}
            confirmDisabled={uncfg}
            confirmLabel="Отправить"
            {...(uncfg ? { confirmTitle: UNCFG } : {})}
            id={record.reportId}
            onConfirm={onConfirm}
            onReject={onReject}
          />
        </div>
      </div>
    </div>
  );
}
