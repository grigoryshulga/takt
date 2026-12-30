/* oxlint-disable t3code/no-untranslated-copy -- Russian Datagen native MCP App widget copy is domain copy outside T3Code's English i18n catalog */
import { useDatagenScenarioTitle } from "./datagenScenarioTitles";
import { SapBadge } from "@sap-ade/ui/ui";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  ScanSearch,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { SapChatWidgetCard } from "./SapChatWidgetCard";
import { isDatagenPrdStandId } from "./sapLinks";
import {
  SapDeclarativeListWidget,
  type CommonWidgetProps,
  type SapDeclarativeListRow,
} from "./SapMcpAppWidgets";
import {
  extractSapToolResultRecord,
  parseDatagenCleanupCardPayload,
  parseDatagenInspectCardPayload,
  parseDatagenRunCardPayload,
  type DatagenCatalogCardPayload,
  type DatagenCleanupActionItem,
  type DatagenCleanupCardPayload,
  type DatagenDocumentLink,
  type DatagenInspectCardPayload,
  type DatagenRunCardPayload,
  type DatagenRunStepItem,
  type DatagenScenariosCardPayload,
} from "./sapMcpApps";
import { formatIntRu, pluralizeRu } from "./sapMcpAppSummary";

const DOC_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  SALE_ORDER: "Заказ",
  SALES_ORDER: "Заказ",
  "SALES-ORDER": "Заказ",
  VBAK: "Заказ",
  OUTBOUND_DELIVERY: "Поставка",
  DELIVERY: "Поставка",
  LIKP: "Поставка",
  INBOUND_DELIVERY: "Входящая поставка",
  "INBOUND-DELIVERY": "Входящая поставка",
  SHIPMENT: "ТТН",
  VTTK: "ТТН",
  PURCHASE_ORDER: "Заказ на закупку",
  "PURCHASE-ORDER": "Заказ на закупку",
  STO: "Перемещение",
  STOCK_TRANSFER: "Перемещение",
  "STOCK-TRANSFER": "Перемещение",
  RETURN_PO: "Возврат поставщику",
  EKKO: "Заказ на закупку",
  BILLING_DOCUMENT: "Фактура",
  BILLING: "Фактура",
  VBRK: "Фактура",
  HANDLING_UNIT: "ЕО",
  HU: "ЕО",
  VEKP: "ЕО",
  ACCEPTANCE_ACT: "Акт приёмки",
  "ACCEPTANCE-ACT": "Акт приёмки",
  ZINVOICE: "Акт приёмки",
  PAYMENT: "Оплата",
});

const DISCOVER_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  materials: "Материалы",
  customers: "Клиенты",
  ewm_warehouses: "Склады EWM",
  ship_templates: "Шаблоны ТТН",
  cash_journals: "Кассовые журналы",
});

const formatDocTypeLabel = (raw: string): string =>
  DOC_TYPE_LABELS[raw.trim().toUpperCase()] ?? raw;

const STEP_STATE_META: Readonly<
  Record<DatagenRunStepItem["state"], { readonly label: string; readonly cls: string }>
> = {
  succeeded: {
    label: "Выполнен",
    cls: "border-transparent bg-success/12 text-success-foreground",
  },
  failed: {
    label: "Ошибка",
    cls: "border-transparent bg-error-surface text-error-foreground",
  },
  running: {
    label: "Выполняется",
    cls: "border-transparent bg-warning/15 text-warning-foreground",
  },
  skipped: {
    label: "Пропущен",
    cls: "border-transparent bg-muted/70 text-muted-foreground",
  },
  unknown: {
    label: "Неизвестно",
    cls: "border-transparent bg-muted/70 text-muted-foreground",
  },
};

const CLEANUP_STATUS_META: Readonly<
  Record<DatagenCleanupActionItem["status"], { readonly label: string; readonly cls: string }>
> = {
  cleaned: {
    label: "Очищен",
    cls: "border-transparent bg-success/12 text-success-foreground",
  },
  protected: {
    label: "Защищён",
    cls: "border-transparent bg-warning/15 text-warning-foreground",
  },
  failed: {
    label: "Ошибка",
    cls: "border-transparent bg-error-surface text-error-foreground",
  },
  planned: {
    label: "Запланирован",
    cls: "border-transparent bg-muted/70 text-muted-foreground",
  },
};

function DatagenDocumentRows({
  documents,
  onOpenLink,
}: {
  readonly documents: readonly DatagenDocumentLink[];
  readonly onOpenLink: (href: string) => void;
}) {
  if (documents.length === 0) return null;
  return (
    <div className="divide-y divide-border/50 text-2xs" data-slot="datagen-documents-list">
      {documents.map((doc) => (
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1"
          key={doc.id}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <SapBadge className="h-4 shrink-0 px-1 text-3xs" variant="secondary">
              {formatDocTypeLabel(doc.type)}
            </SapBadge>
            {doc.sapTableUri ? (
              <button
                className="truncate font-mono font-medium text-foreground underline-offset-2 hover:underline"
                data-slot="datagen-doc-link"
                onClick={() => onOpenLink(doc.sapTableUri!)}
                type="button"
              >
                {doc.number}
              </button>
            ) : (
              <span className="truncate font-mono font-medium tabular-nums">{doc.number}</span>
            )}
            {doc.role ? <span className="truncate text-muted-foreground">{doc.role}</span> : null}
          </div>
          {doc.origin === "ADOPTED" ? (
            <SapBadge
              className="h-4 shrink-0 border-transparent bg-warning/15 px-1 text-3xs text-warning-foreground"
              variant="outline"
            >
              Принят
            </SapBadge>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function CopyCodeButton({
  value,
  ariaLabel,
}: {
  readonly value: string;
  readonly ariaLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={ariaLabel}
      onClick={() => {
        void navigator.clipboard?.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      size="icon-xs"
      variant="ghost"
    >
      {copied ? <Check className="size-3 text-success-foreground" /> : <Copy className="size-3" />}
    </Button>
  );
}

export function DatagenRunCardWidget(
  props: CommonWidgetProps & { readonly payload: DatagenRunCardPayload | null },
) {
  const payload = props.payload;
  const resolvedScenarioTitle = useDatagenScenarioTitle(payload?.scenarioId, props.callAppTool);
  const effectiveTitle = payload?.scenarioTitle ?? resolvedScenarioTitle;
  const effectiveSummary =
    effectiveTitle && effectiveTitle !== props.summary.title
      ? { ...props.summary, title: effectiveTitle }
      : props.summary;
  const [busyAction, setBusyAction] = useState<"cleanup" | "inspect" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [inspectSnapshot, setInspectSnapshot] = useState<DatagenInspectCardPayload | null>(null);

  const canCallRunTools = Boolean(
    props.callAppTool &&
    payload?.runId &&
    payload?.standId &&
    !isDatagenPrdStandId(payload.standId),
  );

  const handleCleanup = async () => {
    if (!props.callAppTool || !payload?.runId || !payload.standId) return;
    setBusyAction("cleanup");
    setActionError(null);
    setCleanupNotice(null);
    try {
      const res = await props.callAppTool("datagen_cleanup", {
        runId: payload.runId,
        standId: payload.standId,
        dryRun: false,
        scope: "synthetic_only",
      });
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setActionError(
          typeof rec?.message === "string" ? rec.message : "Не удалось очистить данные прогона.",
        );
      } else {
        const parsed = parseDatagenCleanupCardPayload(res, {
          runId: payload.runId,
          standId: payload.standId,
          dryRun: false,
        });
        if (parsed) {
          setCleanupNotice(
            `Очищено ${formatIntRu(parsed.summary.cleaned)}, защищено ${formatIntRu(parsed.summary.skipped)}, ошибок ${formatIntRu(parsed.summary.failed)}`,
          );
        } else {
          setCleanupNotice("Очистка данных выполнена.");
        }
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Ошибка очистки данных.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleInspect = async () => {
    if (!props.callAppTool || !payload?.runId || !payload.standId) return;
    setBusyAction("inspect");
    setActionError(null);
    try {
      const res = await props.callAppTool("datagen_inspect", {
        runId: payload.runId,
        standId: payload.standId,
      });
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setActionError(
          typeof rec?.message === "string" ? rec.message : "Не удалось проверить состояние.",
        );
      } else {
        const parsed = parseDatagenInspectCardPayload(res, {
          runId: payload.runId,
          standId: payload.standId,
        });
        if (parsed) setInspectSnapshot(parsed);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Ошибка проверки состояния.");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <SapChatWidgetCard
      emptyMessage="Нет данных прогона Datagen."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="datagen-run"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={effectiveSummary}
    >
      {payload ? (
        <div className="space-y-2 text-2xs" data-slot="datagen-run-card">
          <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
            {payload.standId ? (
              <SapBadge
                className="h-4.5 rounded-sm px-1.5 font-mono text-3xs"
                data-slot="datagen-stand-badge"
                variant="secondary"
              >
                {payload.standId}
              </SapBadge>
            ) : null}
            {payload.scenarioId && effectiveTitle && effectiveTitle !== payload.scenarioId ? (
              <span className="font-mono text-muted-foreground" data-slot="datagen-scenario-id">
                {payload.scenarioId}
              </span>
            ) : null}
            {payload.runId ? (
              <span className="font-mono text-foreground">{payload.runId.slice(0, 8)}</span>
            ) : null}
            {payload.steps.length > 0 ? (
              <span className="tabular-nums">
                {formatIntRu(payload.steps.length)}{" "}
                {pluralizeRu(payload.steps.length, "шаг", "шага", "шагов")}
              </span>
            ) : null}
            {payload.documents.length > 0 ? (
              <span className="tabular-nums">
                {formatIntRu(payload.documents.length)}{" "}
                {pluralizeRu(payload.documents.length, "документ", "документа", "документов")}
              </span>
            ) : null}
          </div>

          {payload.errorMessage ? (
            <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-error-foreground">
              {payload.errorCode ? (
                <span className="mr-1.5 font-mono font-medium">{payload.errorCode}</span>
              ) : null}
              <span>{payload.errorMessage}</span>
            </div>
          ) : null}

          <DatagenDocumentRows documents={payload.documents} onOpenLink={props.onOpenLink} />

          {payload.steps.length > 0 ? (
            <div className="max-h-48 divide-y divide-border/50 overflow-auto border-border/60 border-t pt-1">
              {payload.steps.map((step) => {
                const st = STEP_STATE_META[step.state];
                return (
                  <div
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1"
                    key={step.id}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-mono font-medium text-foreground">
                          {step.op}
                        </span>
                        {step.document ? (
                          <span className="truncate font-mono text-muted-foreground tabular-nums">
                            {step.document}
                          </span>
                        ) : null}
                      </div>
                      {step.errorMessage ? (
                        <div className="truncate text-error-foreground">{step.errorMessage}</div>
                      ) : null}
                    </div>
                    <SapBadge
                      className={cn("h-4 shrink-0 rounded-sm px-1 text-3xs", st.cls)}
                      variant="outline"
                    >
                      {st.label}
                    </SapBadge>
                  </div>
                );
              })}
            </div>
          ) : null}

          {cleanupNotice ? (
            <div
              className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-foreground"
              data-slot="datagen-run-cleanup-notice"
            >
              {cleanupNotice}
            </div>
          ) : null}

          {inspectSnapshot ? (
            <div
              className="space-y-1 border-border/60 border-t pt-1.5 text-2xs"
              data-slot="datagen-run-inspect-inline"
            >
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span>Состояние проверено</span>
                {inspectSnapshot.stateHash ? (
                  <code className="truncate font-mono text-foreground">
                    {inspectSnapshot.stateHash.slice(0, 12)}
                  </code>
                ) : null}
                <span className="tabular-nums">
                  {formatIntRu(inspectSnapshot.blockers.length)}{" "}
                  {pluralizeRu(inspectSnapshot.blockers.length, "блокер", "блокера", "блокеров")}
                </span>
                <span className="tabular-nums">
                  {formatIntRu(inspectSnapshot.availableTransitions.length)}{" "}
                  {pluralizeRu(
                    inspectSnapshot.availableTransitions.length,
                    "переход",
                    "перехода",
                    "переходов",
                  )}
                </span>
              </div>
            </div>
          ) : null}

          {actionError ? (
            <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-error-foreground">
              {actionError}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5 border-border/60 border-t pt-2">
            {canCallRunTools ? (
              <>
                <Button
                  data-slot="datagen-run-cleanup-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleCleanup()}
                  size="xs"
                  variant="outline"
                >
                  {busyAction === "cleanup" ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Trash2 className="size-3" />
                  )}
                  <span>Очистить данные</span>
                </Button>
                <Button
                  data-slot="datagen-run-inspect-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleInspect()}
                  size="xs"
                  variant="outline"
                >
                  {busyAction === "inspect" ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <ScanSearch className="size-3" />
                  )}
                  <span>Проверить состояние</span>
                </Button>
              </>
            ) : null}
            {payload.webUrl ? (
              <Button
                data-slot="datagen-run-open-btn"
                onClick={() => props.onOpenLink(payload.webUrl!)}
                size="xs"
                variant="ghost"
              >
                <ExternalLink className="size-3" />
                <span>Открыть в Datagen</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function DatagenInspectCardWidget(
  props: CommonWidgetProps & { readonly payload: DatagenInspectCardPayload | null },
) {
  const payload = props.payload;
  return (
    <SapChatWidgetCard
      emptyMessage="Нет данных инспекции Datagen."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="datagen-inspect"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {payload ? (
        <div className="space-y-2 text-2xs" data-slot="datagen-inspect-card">
          <div className="flex flex-wrap items-center gap-1.5">
            {payload.standId ? (
              <SapBadge className="h-4.5 rounded-sm px-1.5 font-mono text-3xs" variant="secondary">
                {payload.standId}
              </SapBadge>
            ) : null}
            {payload.controlPlaneMode ? (
              <SapBadge className="h-4.5 rounded-sm px-1.5 font-mono text-3xs" variant="outline">
                {payload.controlPlaneMode}
              </SapBadge>
            ) : null}
            {payload.stateHash ? (
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <code
                  className="max-w-40 truncate font-mono text-foreground"
                  data-slot="datagen-state-hash"
                >
                  {payload.stateHash}
                </code>
                <CopyCodeButton ariaLabel="Копировать хеш состояния" value={payload.stateHash} />
              </span>
            ) : null}
          </div>

          <DatagenDocumentRows documents={payload.documents} onOpenLink={props.onOpenLink} />

          {payload.markingSummary ? (
            <div
              className="flex flex-wrap items-center gap-2 border-border/60 border-t pt-1.5 text-muted-foreground"
              data-slot="datagen-marking-summary"
            >
              <span className="font-medium text-foreground">Маркировка</span>
              {payload.markingSummary.status ? (
                <SapBadge className="h-4 px-1 text-3xs" variant="secondary">
                  {payload.markingSummary.status}
                </SapBadge>
              ) : null}
              {payload.markingSummary.totalCodes !== undefined ? (
                <span className="tabular-nums">
                  Кодов {formatIntRu(payload.markingSummary.totalCodes)}
                </span>
              ) : null}
              {payload.markingSummary.scannedCodes !== undefined ? (
                <span className="tabular-nums">
                  Отсканировано {formatIntRu(payload.markingSummary.scannedCodes)}
                </span>
              ) : null}
              {payload.markingSummary.items.slice(0, 4).map((item) => (
                <span className="font-mono" key={item.label}>
                  {item.label}: {item.value}
                </span>
              ))}
            </div>
          ) : null}

          {payload.blockers.length > 0 ? (
            <div
              className="space-y-1 border-border/60 border-t pt-1.5"
              data-slot="datagen-inspect-blockers"
            >
              {payload.blockers.map((b) => (
                <div
                  className="flex flex-wrap items-start gap-1.5 rounded-md border border-error/35 bg-error-surface px-2 py-1 text-error-foreground"
                  key={`${b.code}-${b.target ?? ""}-${b.message}`}
                >
                  <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
                  <SapBadge
                    className="h-4 shrink-0 border-error/30 bg-background/60 px-1 font-mono text-3xs text-error-foreground"
                    variant="outline"
                  >
                    {b.code}
                  </SapBadge>
                  <span className="min-w-0 flex-1">{b.message}</span>
                </div>
              ))}
            </div>
          ) : null}

          {payload.availableTransitions.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1 border-border/60 border-t pt-1.5"
              data-slot="datagen-inspect-transitions"
            >
              <span className="mr-1 text-muted-foreground">Доступные переходы</span>
              {payload.availableTransitions.map((tr) => (
                <SapBadge
                  className="h-4.5 rounded-sm px-1.5 font-mono text-3xs"
                  key={tr}
                  variant="secondary"
                >
                  {tr}
                </SapBadge>
              ))}
            </div>
          ) : null}

          {payload.inspectorUrl ? (
            <div className="flex flex-wrap items-center gap-1.5 border-border/60 border-t pt-2">
              <Button
                data-slot="datagen-inspect-open-btn"
                onClick={() => props.onOpenLink(payload.inspectorUrl!)}
                size="xs"
                variant="outline"
              >
                <ExternalLink className="size-3" />
                <span>Открыть в Инспекторе</span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function DatagenCleanupCardWidget(
  props: CommonWidgetProps & { readonly payload: DatagenCleanupCardPayload | null },
) {
  const [livePayload, setLivePayload] = useState<DatagenCleanupCardPayload | null>(null);
  const [executing, setExecuting] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);
  const payload = livePayload ?? props.payload;

  const canExecute = Boolean(
    payload?.dryRun &&
    payload.runId &&
    payload.standId &&
    !isDatagenPrdStandId(payload.standId) &&
    props.callAppTool,
  );

  const handleExecuteCleanup = async () => {
    if (!props.callAppTool || !payload?.runId || !payload.standId) return;
    setExecuting(true);
    setExecError(null);
    try {
      const res = await props.callAppTool("datagen_cleanup", {
        runId: payload.runId,
        standId: payload.standId,
        dryRun: false,
        scope: "synthetic_only",
      });
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setExecError(
          typeof rec?.message === "string" ? rec.message : "Не удалось выполнить очистку.",
        );
      } else {
        const next = parseDatagenCleanupCardPayload(res, {
          runId: payload.runId,
          standId: payload.standId,
          dryRun: false,
        });
        if (next) setLivePayload(next);
      }
    } catch (err) {
      setExecError(err instanceof Error ? err.message : "Ошибка выполнения очистки.");
    } finally {
      setExecuting(false);
    }
  };

  const rows: SapDeclarativeListRow[] = (payload?.actions ?? []).map((act) => {
    const meta = CLEANUP_STATUS_META[act.status];
    return {
      key: `${act.sequence}-${act.step}-${act.documentNumber}`,
      badge: { text: formatDocTypeLabel(act.documentType) },
      title: act.documentNumber || act.step,
      titleHref: act.sapTableUri,
      inlineMeta: act.step,
      subtext: act.message ?? act.reason,
      subtextTone: act.status === "failed" ? "error" : undefined,
      right: (
        <SapBadge
          className={cn("h-4 shrink-0 rounded-sm px-1 text-3xs", meta.cls)}
          data-datagen-cleanup-status={act.status}
          variant="outline"
        >
          {meta.label}
        </SapBadge>
      ),
    };
  });

  const effectiveSummary = livePayload
    ? {
        ...props.summary,
        title: "Очистка Datagen",
        tone:
          livePayload.summary.failed > 0
            ? ("error" as const)
            : livePayload.status === "partial"
              ? ("warning" as const)
              : ("neutral" as const),
        status:
          livePayload.summary.failed > 0
            ? ({ kind: "error", label: "Ошибки" } as const)
            : livePayload.status === "partial"
              ? ({ kind: "warning", label: "Частично" } as const)
              : ({
                  kind: "faster",
                  label: `Очищено ${formatIntRu(livePayload.summary.cleaned)}`,
                } as const),
      }
    : props.summary;

  return (
    <SapDeclarativeListWidget
      {...props}
      emptyMessage="Нет действий очистки."
      footerStrip={
        execError || canExecute ? (
          <div className="space-y-1.5 border-border/60 border-t pt-2">
            {execError ? (
              <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-2xs text-error-foreground">
                {execError}
              </div>
            ) : null}
            {canExecute ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  data-slot="datagen-cleanup-execute-btn"
                  disabled={executing}
                  onClick={() => void handleExecuteCleanup()}
                  size="xs"
                  variant="default"
                >
                  {executing ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Trash2 className="size-3" />
                  )}
                  <span>Выполнить очистку</span>
                </Button>
                <span className="text-2xs text-muted-foreground">
                  Принятые и необратимые документы остаются защищены
                </span>
              </div>
            ) : null}
          </div>
        ) : null
      }
      headerStrip={
        payload ? (
          <div className="flex flex-wrap items-center gap-2 text-2xs tabular-nums text-muted-foreground">
            {payload.standId ? (
              <SapBadge className="h-4.5 rounded-sm px-1.5 font-mono text-3xs" variant="secondary">
                {payload.standId}
              </SapBadge>
            ) : null}
            <span>{payload.dryRun ? "Режим предпросмотра" : "Итог очистки"}</span>
            {payload.dryRun ? (
              <span>Запланировано {formatIntRu(payload.summary.planned)}</span>
            ) : (
              <span className="text-success-foreground">
                Очищено {formatIntRu(payload.summary.cleaned)}
              </span>
            )}
            {payload.summary.skipped > 0 ? (
              <span className="text-warning-foreground">
                Защищено {formatIntRu(payload.summary.skipped)}
              </span>
            ) : null}
            {payload.summary.failed > 0 ? (
              <span className="text-error-foreground">
                Ошибок {formatIntRu(payload.summary.failed)}
              </span>
            ) : null}
          </div>
        ) : null
      }
      kind="datagen-cleanup"
      rows={rows}
      summary={effectiveSummary}
    />
  );
}

export function DatagenCatalogCardWidget(
  props: CommonWidgetProps & { readonly payload: DatagenCatalogCardPayload | null },
) {
  const payload = props.payload;
  if (payload?.mode === "stands") {
    const rows: SapDeclarativeListRow[] = payload.stands.map((st) => ({
      key: st.id,
      title: st.id,
      titleHref: `datagen://stand/${encodeURIComponent(st.id)}`,
      inlineMeta: st.name !== st.id ? st.name : undefined,
      searchText: `${st.id} ${st.name}`,
      right: (
        <SapBadge
          className={cn(
            "h-4 shrink-0 rounded-sm px-1 text-3xs",
            st.enabled
              ? "border-transparent bg-success/12 text-success-foreground"
              : "border-transparent bg-muted/70 text-muted-foreground",
          )}
          variant="outline"
        >
          {st.enabled ? "Включён" : "Выключен"}
        </SapBadge>
      ),
    }));
    return (
      <SapDeclarativeListWidget
        {...props}
        emptyMessage="Стенды Datagen не найдены."
        filterPlaceholder="Поиск стенда…"
        kind="datagen-catalog"
        rows={rows}
      />
    );
  }

  const catalogPayload = payload?.mode === "catalog" ? payload : null;
  const rows: SapDeclarativeListRow[] = (catalogPayload?.operations ?? []).map((op) => ({
    key: op.id,
    title: op.id,
    subtext: op.description,
    searchText: `${op.id} ${op.description ?? ""} ${op.requiredFlag ?? ""}`,
    right:
      op.reversible !== undefined ? (
        <SapBadge
          className="h-4 shrink-0 rounded-sm px-1 text-3xs"
          variant={op.reversible ? "secondary" : "outline"}
        >
          {op.reversible ? "Обратима" : "Необратима"}
        </SapBadge>
      ) : null,
  }));

  return (
    <SapDeclarativeListWidget
      {...props}
      emptyMessage="Операции каталога не найдены."
      filterPlaceholder="Фильтр операций…"
      headerStrip={
        catalogPayload && catalogPayload.flags.length > 0 ? (
          <div className="space-y-1.5 pb-1" data-slot="datagen-catalog-flags">
            <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
              {catalogPayload.standId ? (
                <SapBadge
                  className="h-4.5 rounded-sm px-1.5 font-mono text-3xs"
                  variant="secondary"
                >
                  {catalogPayload.standId}
                </SapBadge>
              ) : null}
              {catalogPayload.isolated ? (
                <span className="inline-flex items-center gap-1 text-success-foreground">
                  <ShieldCheck aria-hidden className="size-3" />
                  <span>Изолированная среда</span>
                </span>
              ) : null}
              {catalogPayload.scenariosCount ? (
                <span className="tabular-nums">
                  Сценариев: {formatIntRu(catalogPayload.scenariosCount)}
                </span>
              ) : null}
              {catalogPayload.ddicExtensionsCount ? (
                <span className="tabular-nums">
                  DDIC: {formatIntRu(catalogPayload.ddicExtensionsCount)}
                </span>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
              {catalogPayload.flags.map((flag) => (
                <div
                  className="flex min-w-0 items-center justify-between gap-1.5 rounded border border-border/50 px-1.5 py-0.5 text-3xs"
                  key={flag.key}
                >
                  <span className="truncate text-foreground">{flag.label}</span>
                  <span
                    className={cn(
                      "shrink-0 font-medium",
                      flag.enabled ? "text-success-foreground" : "text-muted-foreground",
                    )}
                  >
                    {flag.enabled ? "Включено" : "Выключено"}
                  </span>
                </div>
              ))}
            </div>
            {rows.length === 0 && catalogPayload.includeOps === false ? (
              <div className="pt-0.5 text-2xs text-muted-foreground">
                Операции каталога не запрашивались.
              </div>
            ) : null}
          </div>
        ) : null
      }
      kind="datagen-catalog"
      rows={rows}
    />
  );
}

export function DatagenScenariosCardWidget(
  props: CommonWidgetProps & { readonly payload: DatagenScenariosCardPayload | null },
) {
  const payload = props.payload;
  const [runningSlug, setRunningSlug] = useState<string | null>(null);
  const [runNotice, setRunNotice] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  if (payload?.mode === "discover") {
    const kindLabel = DISCOVER_KIND_LABELS[payload.kind] ?? payload.kind;
    const rows: SapDeclarativeListRow[] = payload.items.map((it) => ({
      key: `${it.key}-${it.plant ?? ""}-${it.storage ?? ""}`,
      title: it.key,
      inlineMeta: it.label,
      subtext: [it.plant, it.storage, it.status].filter(Boolean).join(" ") || undefined,
      searchText: `${it.key} ${it.label ?? ""} ${it.plant ?? ""} ${it.storage ?? ""}`,
      right: <CopyCodeButton ariaLabel="Копировать код" value={it.key} />,
    }));
    return (
      <SapDeclarativeListWidget
        {...props}
        emptyMessage="Подходящие записи не найдены."
        filterPlaceholder="Поиск по коду или названию…"
        headerStrip={
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            {payload.standId ? (
              <SapBadge className="h-4.5 rounded-sm px-1.5 font-mono text-3xs" variant="secondary">
                {payload.standId}
              </SapBadge>
            ) : null}
            <span>{kindLabel}</span>
          </div>
        }
        kind="datagen-scenarios"
        rows={rows}
      />
    );
  }

  const scenariosPayload = payload?.mode === "scenarios" ? payload : null;

  const handleRunScenario = async (scenarioId: string) => {
    if (!props.callAppTool || !scenariosPayload?.standId) return;
    setRunningSlug(scenarioId);
    setRunError(null);
    setRunNotice(null);
    try {
      const res = await props.callAppTool("datagen_scenario_run", {
        scenarioId,
        standId: scenariosPayload.standId,
      });
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setRunError(
          typeof rec?.message === "string" ? rec.message : "Не удалось запустить сценарий.",
        );
      } else {
        const parsed = parseDatagenRunCardPayload(res, {
          scenarioId,
          standId: scenariosPayload.standId,
        });
        setRunNotice(
          parsed?.runId
            ? `Запущен прогон ${parsed.runId.slice(0, 8)}`
            : `Сценарий ${scenarioId} выполнен`,
        );
      }
    } catch (err) {
      setRunError(err instanceof Error ? err.message : "Ошибка запуска сценария.");
    } finally {
      setRunningSlug(null);
    }
  };

  const canRunOnStand = Boolean(
    props.callAppTool &&
    scenariosPayload?.standId &&
    !isDatagenPrdStandId(scenariosPayload.standId),
  );
  const safeScenarioStandId =
    scenariosPayload?.standId && !isDatagenPrdStandId(scenariosPayload.standId)
      ? scenariosPayload.standId
      : undefined;

  const rows: SapDeclarativeListRow[] = (scenariosPayload?.scenarios ?? []).map((sc) => ({
    key: `${sc.scenarioId}@${sc.version}`,
    badge: sc.domain ? { text: sc.domain } : undefined,
    title: sc.scenarioId,
    titleHref: `datagen://scenario/${encodeURIComponent(sc.scenarioId)}@${sc.version}${safeScenarioStandId ? `?stand=${encodeURIComponent(safeScenarioStandId)}` : ""}`,
    inlineMeta: sc.title !== sc.scenarioId ? sc.title : undefined,
    subtext: sc.description,
    searchText: `${sc.scenarioId} ${sc.title} ${sc.domain ?? ""} ${sc.ownerTeam ?? ""} ${sc.description ?? ""}`,
    right: (
      <div className="flex shrink-0 items-center gap-1">
        <CopyCodeButton ariaLabel="Копировать код сценария" value={sc.scenarioId} />
        {canRunOnStand ? (
          <Button
            aria-label={`Запустить ${sc.scenarioId}`}
            disabled={runningSlug !== null}
            onClick={() => void handleRunScenario(sc.scenarioId)}
            size="icon-xs"
            variant="ghost"
          >
            {runningSlug === sc.scenarioId ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Play className="size-3" />
            )}
          </Button>
        ) : null}
        <Button
          aria-label="Открыть в Datagen"
          onClick={() => props.onOpenLink(sc.webUrl)}
          size="icon-xs"
          variant="ghost"
        >
          <ExternalLink className="size-3" />
        </Button>
      </div>
    ),
  }));

  return (
    <SapDeclarativeListWidget
      {...props}
      emptyMessage="Сценарии не найдены."
      filterPlaceholder="Поиск сценария…"
      headerStrip={
        runNotice || runError ? (
          <div className="space-y-1">
            {runNotice ? (
              <div className="rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-2xs text-foreground">
                {runNotice}
              </div>
            ) : null}
            {runError ? (
              <div className="rounded-md border border-error/40 bg-error-surface px-2 py-1 text-2xs text-error-foreground">
                {runError}
              </div>
            ) : null}
          </div>
        ) : null
      }
      kind="datagen-scenarios"
      rows={rows}
    />
  );
}
