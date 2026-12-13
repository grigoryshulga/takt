// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoxIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  MessageSquareShareIcon,
  PackageIcon,
  RefreshCwIcon,
  ServerIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { formatReconciliationChatMessage } from "../core/chatBridge";
import type { Plan, RecoveryReview, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapModal } from "../core/ui/SapModal";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import {
  buildReconciliationSummary,
  reconciliationCompactSummary,
  reconciliationStatusLabel,
  type ReconciliationItem,
  type ReconciliationItemKind,
  type ReconciliationStatus,
  type ReconciliationSummary,
} from "./reconciliationModel";

function statusVariant(status: ReconciliationStatus): "success" | "warning" | "error" {
  if (status === "match") return "success";
  if (status === "mismatch") return "warning";
  return "error";
}

function StatusIcon({
  status,
  className,
}: {
  readonly status: ReconciliationStatus;
  readonly className?: string;
}) {
  if (status === "match") return <CheckCircle2Icon aria-hidden className={className} />;
  if (status === "mismatch") return <AlertTriangleIcon aria-hidden className={className} />;
  return <XCircleIcon aria-hidden className={className} />;
}

function ItemKindIcon({ kind }: { readonly kind: ReconciliationItemKind }) {
  if (kind === "transport")
    return <PackageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  if (kind === "source")
    return <FileCode2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  if (kind === "system")
    return <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  return <BoxIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

function StatusBadge({ status }: { readonly status: ReconciliationStatus }) {
  return (
    <SapBadge variant={statusVariant(status)}>
      <StatusIcon status={status} />
      {reconciliationStatusLabel(status)}
    </SapBadge>
  );
}

function summaryHeadline(summary: ReconciliationSummary): string {
  if (summary.errorCount > 0 || !summary.canResolve) {
    return "Часть проверок не удалось прочитать из SAP или CTS. Устраните причину ошибки и повторите сверку.";
  }
  if (summary.mismatchCount > 0) {
    return "Обнаружены расхождения между ожидаемым результатом и фактическим состоянием в SAP / CTS. Проверьте выделенные поля перед завершением сверки.";
  }
  return "Фактическое состояние в SAP и CTS соответствует ожидаемому результату операции.";
}

function FieldValue({
  display,
  raw,
}: {
  readonly display: string;
  readonly raw?: string | undefined;
}) {
  if (raw && raw !== display) {
    return (
      <SapTooltip className="break-all font-mono text-2xs" label={raw}>
        <span className="underline decoration-border decoration-dotted underline-offset-2">
          {display}
        </span>
      </SapTooltip>
    );
  }
  return <>{display}</>;
}

function ReconciliationCheckCard({ item }: { readonly item: ReconciliationItem }) {
  const cardBorder =
    item.status === "error"
      ? "border-error/40 bg-error-surface/20"
      : item.status === "mismatch"
        ? "border-warning/40 bg-warning-surface/20"
        : "border-border/60 bg-card/60 dark:bg-card";

  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-[var(--control-radius)] border p-3 shadow-xs/5",
        cardBorder,
      )}
      data-reconciliation-item={item.toolName ?? item.id}
      data-reconciliation-status={item.status}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span className="mt-0.5 shrink-0">
            <ItemKindIcon kind={item.kind} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <h3 className="font-semibold text-foreground text-xs">{item.title}</h3>
              {item.subtitle ? (
                <span className="truncate font-mono text-2xs text-foreground">{item.subtitle}</span>
              ) : null}
            </div>
            {item.toolName || item.summaryText ? (
              <p className="mt-0.5 text-2xs text-muted-foreground">
                {item.summaryText}
                {item.summaryText && item.toolName ? " · " : ""}
                {item.toolName ? <span className="font-mono">{item.toolName}</span> : null}
              </p>
            ) : null}
          </div>
        </div>
        <StatusBadge status={item.status} />
      </div>

      {item.error ? (
        <SapAlert
          title={item.error.code ? `Ошибка чтения (${item.error.code})` : "Ошибка чтения"}
          tone="danger"
        >
          <div className="flex flex-col gap-1">
            <span>{item.error.message}</span>
            {item.error.phase || item.error.httpStatus !== undefined ? (
              <span className="font-mono text-2xs opacity-85">
                {[
                  item.error.phase ? `этап: ${item.error.phase}` : "",
                  item.error.httpStatus !== undefined ? `HTTP ${item.error.httpStatus}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ) : null}
            {item.error.evidence?.length ? (
              <ul className="mt-0.5 flex flex-col gap-0.5 border-error/25 border-t pt-1 font-mono text-2xs">
                {item.error.evidence.map((entry) => (
                  <li key={entry.label}>
                    <span className="opacity-75">{entry.label}:</span> {entry.value}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </SapAlert>
      ) : null}

      {item.fields.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border/50 bg-background/70">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-border/50 border-b bg-muted/40 text-2xs text-muted-foreground">
                <th className="w-[30%] px-2.5 py-1.5 font-medium">Поле</th>
                <th className="w-[35%] px-2.5 py-1.5 font-medium">Ожидалось</th>
                <th className="w-[35%] px-2.5 py-1.5 font-medium">Фактически в SAP / CTS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {item.fields.map((field) => {
                const isMismatch = field.status === "mismatch";
                const isMatch = field.status === "match";
                return (
                  <tr
                    className={cn(
                      isMismatch ? "bg-warning-surface/75 dark:bg-warning/14" : undefined,
                    )}
                    data-field-key={field.key}
                    data-field-status={field.status}
                    key={`${item.id}:${field.key}`}
                  >
                    <td className="px-2.5 py-1.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isMatch ? (
                          <CheckIcon
                            aria-hidden
                            className="size-3 shrink-0 text-success-foreground"
                          />
                        ) : isMismatch ? (
                          <AlertTriangleIcon
                            aria-hidden
                            className="size-3 shrink-0 text-warning-foreground"
                          />
                        ) : null}
                        <span className="font-medium text-foreground text-xs">{field.label}</span>
                        {isMismatch ? (
                          <SapBadge size="sm" variant="warning">
                            Расхождение
                          </SapBadge>
                        ) : null}
                      </div>
                      {field.key !== field.label ? (
                        <div className="mt-0.5 font-mono text-3xs text-muted-foreground">
                          {field.key}
                        </div>
                      ) : null}
                    </td>
                    <td
                      className={cn(
                        "break-all px-2.5 py-1.5 align-top",
                        field.mono ? "font-mono text-2xs tabular-nums" : "text-xs",
                        isMismatch ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      <FieldValue display={field.expected} raw={field.rawExpected} />
                    </td>
                    <td
                      className={cn(
                        "break-all px-2.5 py-1.5 align-top",
                        field.mono ? "font-mono text-2xs tabular-nums" : "text-xs",
                        isMismatch ? "font-semibold text-warning-foreground" : "text-foreground",
                      )}
                    >
                      <FieldValue display={field.actual} raw={field.rawActual} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export interface ReconciliationContentProps {
  readonly summary: ReconciliationSummary;
}

export function ReconciliationContent({ summary }: ReconciliationContentProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyJson = async () => {
    const ok = await copyToClipboard(summary.rawJson);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="sap-reconciliation-content">
      <div
        className={cn(
          "flex flex-col gap-2 rounded-[var(--control-radius)] border p-3",
          summary.status === "error"
            ? "border-error/36 bg-error-surface/35"
            : summary.status === "mismatch"
              ? "border-warning/36 bg-warning-surface/40"
              : "border-success/32 bg-success/8 dark:bg-success/16",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={summary.status} />
            <SapBadge variant="outline">Проверок: {summary.totalItems}</SapBadge>
            {summary.matchCount > 0 ? (
              <SapBadge variant="success">Совпадает: {summary.matchCount}</SapBadge>
            ) : null}
            {summary.mismatchCount > 0 ? (
              <SapBadge variant="warning">Расхождений: {summary.mismatchCount}</SapBadge>
            ) : null}
            {summary.errorCount > 0 ? (
              <SapBadge variant="error">Ошибок чтения: {summary.errorCount}</SapBadge>
            ) : null}
          </div>
          {summary.transportLabel ? (
            <span className="inline-flex items-center gap-1 rounded-sm border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-2xs text-foreground">
              <PackageIcon aria-hidden className="size-3 text-muted-foreground" />
              {summary.transportLabel}
            </span>
          ) : null}
        </div>
        <p className="text-foreground text-xs leading-relaxed">{summaryHeadline(summary)}</p>
        {summary.batchStepLabel ? (
          <p className="font-mono text-2xs text-muted-foreground">
            Неподтверждённый шаг: {summary.batchStepLabel}
          </p>
        ) : null}
      </div>

      {summary.planDiagnostic ? (
        <SapAlert title="Причина перехода в сверку" tone="warning">
          <span className="font-mono text-2xs">{summary.planDiagnostic}</span>
        </SapAlert>
      ) : null}

      {summary.items.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {summary.items.map((item) => (
            <ReconciliationCheckCard item={item} key={item.id} />
          ))}
        </div>
      ) : (
        <SapAlert title="Нет данных проверок" tone="warning">
          SAP не вернул записей сверки для этой операции. Проверьте сырой ответ ниже или повторите
          запрос.
        </SapAlert>
      )}

      <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2">
        <SapCollapsible defaultOpen={false} title="Показать JSON">
          <div className="flex flex-col gap-1.5 pt-1">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-2xs text-muted-foreground">
                Сырой ответ сверки SAP / CTS (для отладки)
              </span>
              <SapButton onClick={() => void handleCopyJson()} size="xs" variant="outline">
                <CopyIcon aria-hidden />
                {copied ? "Скопировано" : "Копировать JSON"}
              </SapButton>
            </div>
            <pre className="max-h-64 overflow-auto scrollbar-gutter-both rounded-lg border border-border/60 bg-code p-3 font-mono text-2xs leading-5 tabular-nums">
              {summary.rawJson}
            </pre>
          </div>
        </SapCollapsible>
      </div>
    </div>
  );
}

export interface ReconciliationFooterProps {
  readonly summary: ReconciliationSummary;
  readonly checked: boolean;
  readonly busy: boolean;
  readonly onSendToChat?: (() => void) | undefined;
  readonly sentToChat?: boolean | undefined;
  readonly onResumeBatch?: (() => void) | undefined;
  onCheckedChange(checked: boolean): void;
  onRetry(): void;
  onResolve(): void;
  onClose(): void;
}

export function ReconciliationFooter({
  summary,
  checked,
  busy,
  onSendToChat,
  sentToChat = false,
  onResumeBatch,
  onCheckedChange,
  onRetry,
  onResolve,
  onClose,
}: ReconciliationFooterProps) {
  const showResumeBatch =
    summary.canResumeAfterReconcile &&
    typeof summary.resumeFromStepIndex === "number" &&
    Boolean(onResumeBatch);

  return (
    <div className="flex w-full flex-col gap-2.5 border-border/60 border-t pt-3">
      {summary.canResolve ? (
        <SapCheckbox
          checked={checked}
          disabled={busy}
          label="Результат сверен в SAP и CTS"
          onCheckedChange={onCheckedChange}
        />
      ) : (
        <p className="text-warning-foreground text-xs">
          Сверка не завершена. Повторите чтение после устранения ошибок.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <SapButton disabled={busy} onClick={onRetry} size="sm" variant="outline">
            <RefreshCwIcon aria-hidden className={busy ? "animate-spin" : undefined} />
            Повторить сверку
          </SapButton>
          {onSendToChat ? (
            <SapButton disabled={busy} onClick={onSendToChat} size="sm" variant="outline">
              {sentToChat ? (
                <>
                  <CheckIcon aria-hidden />
                  Отправлено в чат
                </>
              ) : (
                <>
                  <MessageSquareShareIcon aria-hidden />
                  Отправить сводку агенту
                </>
              )}
            </SapButton>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SapButton disabled={busy} onClick={onClose} size="sm" variant="ghost">
            Закрыть
          </SapButton>
          {summary.canResolve ? (
            <SapButton
              disabled={busy || !checked}
              onClick={onResolve}
              size="sm"
              variant={showResumeBatch ? "outline" : "default"}
            >
              Завершить сверку
            </SapButton>
          ) : null}
          {showResumeBatch ? (
            <SapButton
              disabled={busy || !checked}
              loading={busy}
              onClick={onResumeBatch}
              size="sm"
              variant="default"
            >
              <ArrowRightIcon aria-hidden className="size-3.5" />
              {`Продолжить батч с шага ${summary.resumeFromStepIndex! + 1}`}
            </SapButton>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export interface ReconciliationModalProps {
  readonly open: boolean;
  readonly plan: Plan | null;
  readonly inspection: RecoveryReview | null;
  readonly profile: TargetProfile;
  readonly checked: boolean;
  readonly busy: boolean;
  readonly onSendToChat?: ((text: string) => void) | undefined;
  readonly onResumeBatch?: (() => void) | undefined;
  onOpenChange(open: boolean): void;
  onCheckedChange(checked: boolean): void;
  onRetry(): void;
  onResolve(): void;
}

export function ReconciliationModal({
  open,
  plan,
  inspection,
  profile,
  checked,
  busy,
  onSendToChat,
  onResumeBatch,
  onOpenChange,
  onCheckedChange,
  onRetry,
  onResolve,
}: ReconciliationModalProps) {
  const [sentToChat, setSentToChat] = useState(false);
  if (!plan || !inspection) return null;
  const summary = buildReconciliationSummary(plan, inspection);

  const handleSendToChat = onSendToChat
    ? () => {
        onSendToChat(formatReconciliationChatMessage(summary, plan.id));
        setSentToChat(true);
        setTimeout(() => setSentToChat(false), 1800);
      }
    : undefined;

  return (
    <SapModal
      badge={<SapTargetBadge emphasizePrd profile={profile} />}
      footer={
        <ReconciliationFooter
          busy={busy}
          checked={checked}
          onCheckedChange={onCheckedChange}
          onClose={() => onOpenChange(false)}
          onResolve={onResolve}
          onResumeBatch={onResumeBatch}
          onRetry={onRetry}
          onSendToChat={handleSendToChat}
          sentToChat={sentToChat}
          summary={summary}
        />
      }
      maxWidth="xl"
      onOpenChange={onOpenChange}
      open={open}
      subtitle={
        <span className="flex flex-wrap items-center gap-1.5">
          <span>{summary.operationTitle}</span>
          {summary.targetLabel ? (
            <span className="font-mono text-2xs">· {summary.targetLabel}</span>
          ) : null}
          {summary.operationCode && summary.operationCode !== summary.operationTitle ? (
            <span className="font-mono text-2xs">· {summary.operationCode}</span>
          ) : null}
        </span>
      }
      title="Сверка с SAP и CTS"
    >
      <ReconciliationContent summary={summary} />
    </SapModal>
  );
}

export interface ReconciliationCardSummaryProps {
  readonly plan: Plan;
  readonly inspection: RecoveryReview;
  readonly busy: boolean;
  onOpenModal?: (() => void) | undefined;
  onRetry: () => void;
}

export function ReconciliationCardSummary({
  plan,
  inspection,
  busy,
  onOpenModal,
  onRetry,
}: ReconciliationCardSummaryProps) {
  const summary = buildReconciliationSummary(plan, inspection);
  const compactText = reconciliationCompactSummary(summary);
  const boxTone =
    summary.status === "error"
      ? "border-error/32 bg-error-surface/30"
      : summary.status === "mismatch"
        ? "border-warning/36 bg-warning-surface/35"
        : "border-success/32 bg-success/8 dark:bg-success/16";

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-1.5 rounded-lg border px-2.5 py-2", boxTone)}
      data-slot="sap-reconciliation-card-summary"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <StatusBadge status={summary.status} />
        <span className="text-2xs text-muted-foreground tabular-nums">{compactText}</span>
      </div>
      {!summary.canResolve ? (
        <p className="text-2xs text-warning-foreground">
          Сверка не завершена. Проверьте результаты чтения.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <SapButton disabled={busy} onClick={onRetry} size="xs" variant="ghost">
          <RefreshCwIcon aria-hidden className={busy ? "animate-spin" : undefined} />
          Повторить
        </SapButton>
        {onOpenModal ? (
          <SapButton disabled={busy} onClick={onOpenModal} size="xs" variant="outline">
            <ExternalLinkIcon aria-hidden />
            Открыть сверку
          </SapButton>
        ) : null}
      </div>
    </div>
  );
}
