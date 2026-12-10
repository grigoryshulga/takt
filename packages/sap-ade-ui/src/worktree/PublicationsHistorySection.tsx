import {
  BugIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  CopyIcon,
  FileCode2Icon,
  FileDiffIcon,
  PackageIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { BatchStep, JsonValue, Plan, Workspace } from "../core/models";
import { batchTransport, operationName, proposalSummary, relativeTimeRu } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapPublicationHistoryEntry,
  SapPublicationHistoryStep,
  SapPublicationsHistoryResult,
  SapPublishedObjectSummary,
  SapPublishedTransportSummary,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTooltip } from "../core/ui/SapTooltip";
import { TransportStmsBadge } from "./TransportStmsBadge";
import { operationTarget, operationTransport } from "./worktreeHelpers";

type HistoryStatusFilter = "all" | "published" | "issues";

const UNSUPPORTED_HISTORY_RPC_PATTERN =
  /unknown sap ade rpc method|method not found|not_found|\b404\b/i;

const LONG_ERROR_THRESHOLD = 140;

export interface PublicationStatusMeta {
  readonly label: string;
  readonly variant: "success" | "error" | "outline" | "warning";
}

const CANONICAL_PUBLICATION_STATUS_META: Readonly<Record<string, PublicationStatusMeta>> = {
  published: { label: "Опубликовано", variant: "success" },
  confirmed: { label: "Опубликовано", variant: "success" },
  error: { label: "Ошибка", variant: "error" },
  failed: { label: "Ошибка", variant: "error" },
  failed_preflight: { label: "Ошибка", variant: "error" },
  unknown: { label: "Ошибка", variant: "error" },
  partial_stopped: { label: "Ошибка", variant: "error" },
  rejected: { label: "Отклонено", variant: "outline" },
  dismissed: { label: "Отклонено", variant: "outline" },
  skipped: { label: "Пропущен", variant: "outline" },
  unattempted: { label: "Не выполнен", variant: "outline" },
  pending: { label: "Ожидает", variant: "warning" },
  submitted: { label: "Ожидает", variant: "warning" },
};

function resolvePublicationStatusMeta(status: unknown): PublicationStatusMeta {
  const rawTrimmed = typeof status === "string" ? status.trim() : "";
  const normalized = rawTrimmed.toLowerCase();
  return (
    CANONICAL_PUBLICATION_STATUS_META[normalized] ?? {
      label: rawTrimmed || "Неизвестно",
      variant: "outline",
    }
  );
}

export function resolvePublicationEntryStatusMeta(status: unknown): PublicationStatusMeta {
  return resolvePublicationStatusMeta(status);
}

export function resolvePublicationStepStatusMeta(status: unknown): PublicationStatusMeta {
  return resolvePublicationStatusMeta(status);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessageFromJson(value: JsonValue | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    for (const key of ["message", "error", "detail", "reason"]) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
  }
  return null;
}

function formatRelativeTimestamp(raw: string): string {
  if (!raw) return "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? relativeTimeRu(parsed) : "";
}

function entrySapDate(timestamp: string): string | undefined {
  if (!timestamp) return undefined;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return undefined;
  const date = new Date(parsed);
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function entryDumpProgram(entry: SapPublicationHistoryEntry): string | undefined {
  if (entry.objectName?.trim()) return entry.objectName.trim().toUpperCase();
  const steps = Array.isArray(entry.steps) ? entry.steps : [];
  const failedStep = steps.find((step) => step.status === "error" && step.objectName?.trim());
  if (failedStep?.objectName?.trim()) return failedStep.objectName.trim().toUpperCase();
  const anyStep = steps.find((step) => step.objectName?.trim());
  return anyStep?.objectName?.trim().toUpperCase();
}

function isNavigableTransport(transport: string | null | undefined): transport is string {
  if (!transport) return false;
  const code = transport.trim();
  return code.length > 0 && code.toUpperCase() !== "$TMP";
}

function mapStepStateToHistoryStatus(
  state: BatchStep["state"],
): SapPublicationHistoryStep["status"] {
  switch (state) {
    case "confirmed":
      return "published";
    case "failed_preflight":
    case "unknown":
      return "error";
    case "unattempted":
      return "unattempted";
    case "pending":
    case "submitted":
    default:
      return "pending";
  }
}

export function isPublicationsHistoryUnsupportedError(cause: unknown): boolean {
  if (cause instanceof SapRpcError) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  if (isRecord(cause)) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : isRecord(cause) && typeof cause.message === "string"
          ? cause.message
          : "";
  return UNSUPPORTED_HISTORY_RPC_PATTERN.test(message);
}

export function normalizePublicationsHistoryResult(
  raw: unknown,
): SapPublicationsHistoryResult | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.entries) || !isRecord(raw.summary)) return null;
  if (!Array.isArray(raw.summary.objects) || !Array.isArray(raw.summary.transports)) return null;
  return raw as unknown as SapPublicationsHistoryResult;
}

export function buildFallbackPublicationsHistory(
  workspaceId: string,
  workspace: Workspace,
  plans: readonly Plan[],
): SapPublicationsHistoryResult {
  const entries: SapPublicationHistoryEntry[] = [];
  for (const plan of plans) {
    const rawState = String(plan.state);
    let status: SapPublicationHistoryEntry["status"] | null = null;
    if (rawState === "confirmed") status = "published";
    else if (rawState === "dismissed" || rawState === "rejected") status = "rejected";
    else if (rawState === "failed_preflight" || rawState === "partial_stopped") status = "error";
    if (status === null) continue;

    const summary = proposalSummary(plan);
    const target = operationTarget(plan);
    const transport = batchTransport(plan) ?? (operationTransport(plan) || null);
    const steps: SapPublicationHistoryStep[] = (plan.steps ?? []).map((step) => ({
      index: step.index,
      operation: step.name,
      title: operationName(step.name),
      objectType: step.target?.type ?? null,
      objectName: step.target?.name ?? null,
      method: null,
      blocks: [],
      status: mapStepStateToHistoryStatus(step.state),
      transport: step.resolvedTransport ?? step.transport ?? null,
      task: null,
      localPath: null,
      diffStats: step.diffStats
        ? { added: step.diffStats.added, deleted: step.diffStats.deleted }
        : null,
      errorMessage: errorMessageFromJson(step.error),
    }));

    entries.push({
      id: plan.id,
      kind: plan.kind === "batch" ? "batch" : "operation",
      status,
      timestamp: plan.createdAt ?? "",
      title: summary.title ?? operationName(plan.name),
      description: summary.description ?? "",
      operation: plan.name,
      objectType: target.type || null,
      objectName: target.name || null,
      method: null,
      blocks: [],
      transport,
      task: plan.createdTask ?? null,
      localPath: null,
      diffPlanId: plan.id,
      diffAvailable: false,
      diffStats: plan.diffStats
        ? {
            added: plan.diffStats.added,
            deleted: plan.diffStats.deleted,
            fileCount: plan.diffStats.fileCount ?? 1,
          }
        : null,
      errorMessage: errorMessageFromJson(plan.error),
      steps,
    });
  }

  entries.sort((left, right) => {
    const leftTime = Date.parse(left.timestamp);
    const rightTime = Date.parse(right.timestamp);
    return (
      (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0)
    );
  });

  const objectsMap = new Map<
    string,
    {
      objectType: string;
      objectName: string;
      lastOperation: string;
      actionLabel: string;
      transport: string | null;
      task: string | null;
      localPath: string | null;
      updatedAt: string;
      publishCount: number;
    }
  >();

  const recordPublishedObject = (input: {
    readonly objectType: string | null;
    readonly objectName: string | null;
    readonly operation: string;
    readonly transport: string | null;
    readonly task: string | null;
    readonly localPath: string | null;
    readonly updatedAt: string;
  }) => {
    if (!input.objectType || !input.objectName) return;
    const type = input.objectType.trim().toUpperCase();
    const name = input.objectName.trim().toUpperCase();
    if (!type || !name) return;
    const key = `${type}:${name}`;
    const existing = objectsMap.get(key);
    if (!existing) {
      objectsMap.set(key, {
        objectType: type,
        objectName: name,
        lastOperation: input.operation,
        actionLabel: operationName(input.operation),
        transport: input.transport,
        task: input.task,
        localPath: input.localPath,
        updatedAt: input.updatedAt,
        publishCount: 1,
      });
      return;
    }
    existing.publishCount += 1;
    if (!existing.transport && input.transport) existing.transport = input.transport;
    if (!existing.task && input.task) existing.task = input.task;
  };

  for (const entry of entries) {
    if (entry.status !== "published") continue;
    if (entry.steps.length > 0) {
      for (const step of entry.steps) {
        if (step.status !== "published") continue;
        recordPublishedObject({
          objectType: step.objectType,
          objectName: step.objectName,
          operation: step.operation,
          transport: step.transport ?? entry.transport,
          task: step.task ?? entry.task,
          localPath: step.localPath,
          updatedAt: entry.timestamp,
        });
      }
    } else {
      recordPublishedObject({
        objectType: entry.objectType,
        objectName: entry.objectName,
        operation: entry.operation,
        transport: entry.transport,
        task: entry.task,
        localPath: entry.localPath,
        updatedAt: entry.timestamp,
      });
    }
  }

  const objects: SapPublishedObjectSummary[] = [...objectsMap.values()].map((item) => ({
    objectType: item.objectType,
    objectName: item.objectName,
    label: `${item.objectType} ${item.objectName}`,
    lastOperation: item.lastOperation,
    actionLabel: item.actionLabel,
    sourceState: null,
    activationIssues: false,
    methods: [],
    transport: item.transport,
    task: item.task,
    localPath: item.localPath,
    updatedAt: item.updatedAt,
    publishCount: item.publishCount,
  }));

  const transportBuckets = new Map<string, { tasks: Set<string>; objectCount: number }>();
  for (const obj of objects) {
    if (!obj.transport) continue;
    const bucket = transportBuckets.get(obj.transport) ?? {
      tasks: new Set<string>(),
      objectCount: 0,
    };
    bucket.objectCount += 1;
    if (obj.task) bucket.tasks.add(obj.task);
    transportBuckets.set(obj.transport, bucket);
  }
  const transports: SapPublishedTransportSummary[] = [...transportBuckets.entries()].map(
    ([transport, bucket]) => ({
      transport,
      tasks: [...bucket.tasks],
      objectCount: bucket.objectCount,
    }),
  );

  const publishedCount = entries.filter((entry) => entry.status === "published").length;
  const errorCount = entries.filter((entry) => entry.status === "error").length;
  const rejectedCount = entries.filter((entry) => entry.status === "rejected").length;
  const system = workspace.profile.system;
  const clientNumber = workspace.profile.client;
  const branch = "";

  const markdownLines: string[] = [
    `## Итог публикаций SAP (${system}/${clientNumber})`,
    `- Публикаций: ${publishedCount}, объектов: ${objects.length}`,
  ];
  if (transports.length > 0) {
    markdownLines.push(
      `- Запросы CTS: ${transports
        .map((tr) =>
          tr.tasks.length > 0 ? `${tr.transport} (${tr.tasks.join(", ")})` : tr.transport,
        )
        .join(", ")}`,
    );
  }
  if (objects.length > 0) {
    markdownLines.push("", "### Затронутые объекты");
    for (const obj of objects) {
      const parts = [
        `\`${obj.objectType} ${obj.objectName}\``,
        obj.actionLabel,
        obj.transport ? `(${obj.transport})` : "",
      ].filter(Boolean);
      markdownLines.push(`- ${parts.join(" - ")}`);
    }
  }

  return {
    workspaceId,
    worktreeName: workspace.workspaceId || workspaceId,
    branch,
    system,
    client: clientNumber,
    summary: {
      publishedCount,
      errorCount,
      rejectedCount,
      objectCount: objects.length,
      objects,
      transports,
      markdown: markdownLines.join("\n"),
    },
    entries,
  };
}

function matchesQuery(fields: readonly (string | null | undefined)[], query: string): boolean {
  if (!query) return true;
  return fields.filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
}

function matchesObjectFilter(obj: SapPublishedObjectSummary, query: string): boolean {
  return matchesQuery(
    [
      obj.objectType,
      obj.objectName,
      obj.label,
      obj.actionLabel,
      obj.lastOperation,
      obj.transport,
      obj.task,
      obj.localPath,
      ...obj.methods,
    ],
    query,
  );
}

function matchesEntryFilter(entry: SapPublicationHistoryEntry, query: string): boolean {
  const entryBlocks = Array.isArray(entry.blocks) ? entry.blocks : [];
  const entrySteps = Array.isArray(entry.steps) ? entry.steps : [];
  return matchesQuery(
    [
      entry.title,
      entry.description,
      entry.operation,
      entry.objectType,
      entry.objectName,
      entry.method,
      entry.transport,
      entry.task,
      entry.localPath,
      entry.errorMessage,
      ...entryBlocks,
      ...entrySteps.flatMap((step) => [
        step.title,
        step.operation,
        step.objectType,
        step.objectName,
        step.method,
        step.transport,
        step.task,
        step.localPath,
        step.errorMessage,
        ...(Array.isArray(step.blocks) ? step.blocks : []),
      ]),
    ],
    query,
  );
}

function formatDiffStatsInline(
  stats: { readonly added: number; readonly deleted: number } | null | undefined,
) {
  if (!stats || (stats.added === 0 && stats.deleted === 0)) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{stats.added}</span>
      <span className="text-rose-600 dark:text-rose-400">−{stats.deleted}</span>
    </span>
  );
}

export interface PublicationsHistorySectionProps {
  readonly history: SapPublicationsHistoryResult | null;
  readonly error?: string | undefined;
  readonly filter: string;
  readonly busyDiffPlanId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav: SapLaneNavigation;
  readonly onOpenDiff: (diffPlanId: string) => void;
  readonly onRetry?: (() => void) | undefined;
  readonly initialExpandedStepIds?: readonly string[] | undefined;
}

export function PublicationsHistorySection({
  history,
  error,
  filter,
  busyDiffPlanId = "",
  workspaceId,
  client,
  nav,
  onOpenDiff,
  onRetry,
  initialExpandedStepIds,
}: PublicationsHistorySectionProps) {
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [copied, setCopied] = useState(false);
  const [showMarkdownFallback, setShowMarkdownFallback] = useState(false);
  const [expandedStepIds, setExpandedStepIds] = useState<ReadonlySet<string>>(
    () => new Set(initialExpandedStepIds ?? []),
  );
  const [expandedErrorIds, setExpandedErrorIds] = useState<ReadonlySet<string>>(() => new Set());
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears clipboard confirmation timeout on unmount
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  if (!history && !error) return null;

  const summary = history?.summary;
  const entries = history?.entries ?? [];
  const query = filter.trim().toLocaleLowerCase();

  const filteredObjects = (summary?.objects ?? []).filter((obj) => matchesObjectFilter(obj, query));
  const publishedEntriesCount = entries.filter((entry) => entry.status === "published").length;
  const issueEntriesCount = entries.filter((entry) => entry.status !== "published").length;
  const filteredEntries = entries.filter((entry) => {
    if (statusFilter === "published" && entry.status !== "published") return false;
    if (statusFilter === "issues" && entry.status === "published") return false;
    return matchesEntryFilter(entry, query);
  });

  const handleCopySummary = async () => {
    const markdown = summary?.markdown ?? "";
    if (!markdown) return;
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard?.writeText) {
        setShowMarkdownFallback(true);
        return;
      }
      await clipboard.writeText(markdown);
      setShowMarkdownFallback(false);
      setCopied(true);
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
      nav.notify?.({ title: "Итог публикаций скопирован", tone: "success" });
    } catch {
      setShowMarkdownFallback(true);
    }
  };

  const toggleSteps = (entryId: string) => {
    setExpandedStepIds((current) => {
      const next = new Set(current);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  const toggleError = (entryId: string) => {
    setExpandedErrorIds((current) => {
      const next = new Set(current);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-3" data-slot="sap-publications-history">
      {error ? (
        <SapAlert
          action={
            onRetry ? (
              <SapIconButton
                icon={RefreshCwIcon}
                label="Повторить загрузку истории публикаций"
                onClick={onRetry}
                size="icon-sm"
              />
            ) : undefined
          }
          title="История публикаций"
          tone="warning"
        >
          {error}
        </SapAlert>
      ) : null}

      {summary ? (
        <section className="flex flex-col gap-2" data-slot="sap-publications-summary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h3 className="font-semibold text-foreground text-xs">Сводка по задаче</h3>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {`Публикаций: ${summary.publishedCount} · Объектов: ${summary.objectCount}`}
                {summary.errorCount > 0 ? ` · Ошибок: ${summary.errorCount}` : ""}
                {summary.rejectedCount > 0 ? ` · Отклонено: ${summary.rejectedCount}` : ""}
              </span>
            </div>
            {summary.markdown ? (
              <SapButton onClick={() => void handleCopySummary()} size="xs" variant="outline">
                {copied ? (
                  <>
                    <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                    Скопировано
                  </>
                ) : (
                  <>
                    <CopyIcon aria-hidden className="size-3" />
                    Скопировать итог
                  </>
                )}
              </SapButton>
            ) : null}
          </div>

          {showMarkdownFallback && summary.markdown ? (
            <div
              className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-code p-2.5"
              data-slot="sap-publications-markdown-fallback"
            >
              <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>Скопируйте Markdown вручную:</span>
                <SapIconButton
                  icon={XIcon}
                  label="Закрыть текст итога"
                  onClick={() => setShowMarkdownFallback(false)}
                  size="icon-sm"
                />
              </div>
              <pre className="max-h-40 select-all overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-foreground">
                {summary.markdown}
              </pre>
            </div>
          ) : null}

          {summary.transports.length > 0 ? (
            <div className="flex flex-col gap-1.5" data-slot="sap-summary-transports">
              {summary.transports.map((tr) => {
                const label =
                  tr.tasks.length > 0 ? `${tr.transport} · ${tr.tasks.join(", ")}` : tr.transport;
                const navigable = isNavigableTransport(tr.transport);
                const resolvedWorkspaceId = workspaceId ?? history?.workspaceId ?? "";
                return (
                  <div
                    className="flex flex-wrap items-start gap-1.5"
                    data-slot="sap-summary-transport-row"
                    key={tr.transport}
                  >
                    {navigable ? (
                      <SapTooltip label={`Открыть запрос ${tr.transport}`}>
                        <button
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-2xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          onClick={() => nav.openWorktreeTab("transports", tr.transport)}
                          type="button"
                        >
                          <PackageIcon
                            aria-hidden
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                          <span>{label}</span>
                          {tr.objectCount > 0 ? (
                            <span className="text-muted-foreground tabular-nums">
                              ({tr.objectCount})
                            </span>
                          ) : null}
                        </button>
                      </SapTooltip>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
                        <PackageIcon aria-hidden className="size-3 shrink-0" />
                        <span>{label}</span>
                        {tr.objectCount > 0 ? (
                          <span className="tabular-nums">({tr.objectCount})</span>
                        ) : null}
                      </span>
                    )}
                    {navigable && client && resolvedWorkspaceId ? (
                      <TransportStmsBadge
                        client={client}
                        transport={tr.transport}
                        workspaceId={resolvedWorkspaceId}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {summary.objects.length > 0 ? (
            <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/50">
              {filteredObjects.length === 0 ? (
                <div className="px-3 py-2 text-2xs text-muted-foreground">
                  Нет затронутых объектов по фильтру
                </div>
              ) : (
                filteredObjects.map((obj) => {
                  const key = `${obj.objectType}:${obj.objectName}`;
                  const objectTitle = `${obj.objectType} ${obj.objectName}`;
                  const transportNavigable = isNavigableTransport(obj.transport);
                  return (
                    <div
                      className="flex min-w-0 items-start justify-between gap-2 px-2.5 py-2 transition-colors hover:bg-accent/40"
                      data-slot="sap-published-object-row"
                      key={key}
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <SapObjectIcon type={obj.objectType} />
                          <button
                            className="min-w-0 cursor-pointer truncate text-left font-medium font-mono text-foreground text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() =>
                              nav.openObjectDefinition({
                                type: obj.objectType,
                                name: obj.objectName,
                              })
                            }
                            type="button"
                          >
                            {objectTitle}
                          </button>
                          {obj.publishCount > 1 ? (
                            <SapBadge size="sm" variant="secondary">
                              {`×${obj.publishCount}`}
                            </SapBadge>
                          ) : null}
                          {obj.sourceState === "INACTIVE" ? (
                            <SapBadge size="sm" variant="warning">
                              Черновик
                            </SapBadge>
                          ) : null}
                          {obj.sourceState === "REVERTED" ? (
                            <SapBadge size="sm" variant="outline">
                              Сброшен
                            </SapBadge>
                          ) : null}
                          {obj.activationIssues ? (
                            <SapBadge size="sm" variant="error">
                              Ошибки активации
                            </SapBadge>
                          ) : null}
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 text-2xs text-muted-foreground">
                          {obj.actionLabel ? <span>{obj.actionLabel}</span> : null}
                          {obj.methods.length > 0 ? (
                            <span className="truncate font-mono text-foreground/80">
                              {obj.methods.join(", ")}
                            </span>
                          ) : null}
                          {obj.transport ? (
                            transportNavigable ? (
                              <button
                                className="cursor-pointer font-mono text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                                onClick={() => nav.openWorktreeTab("transports", obj.transport!)}
                                type="button"
                              >
                                {obj.task ? `${obj.transport} · ${obj.task}` : obj.transport}
                              </button>
                            ) : (
                              <span className="font-mono">{obj.transport}</span>
                            )
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <SapIconButton
                          icon={Code2Icon}
                          label={`Открыть объект ${objectTitle}`}
                          onClick={() =>
                            nav.openObjectDefinition({
                              type: obj.objectType,
                              name: obj.objectName,
                            })
                          }
                          size="icon-sm"
                        />
                        {obj.localPath ? (
                          <SapIconButton
                            icon={FileCode2Icon}
                            label={`Открыть локальный файл ${obj.localPath}`}
                            onClick={() => nav.openLocalFile(obj.localPath!)}
                            size="icon-sm"
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      {entries.length > 0 ? (
        <section className="flex flex-col gap-2" data-slot="sap-publications-feed">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-foreground text-xs">История публикаций</h3>
            <SapTabs
              ariaLabel="Фильтр истории публикаций"
              items={[
                { id: "all", label: "Все", badge: entries.length },
                {
                  id: "published",
                  label: "Опубликовано",
                  ...(publishedEntriesCount > 0 ? { badge: publishedEntriesCount } : {}),
                },
                {
                  id: "issues",
                  label: "Ошибки и отклонённые",
                  ...(issueEntriesCount > 0
                    ? { badge: issueEntriesCount, badgeTone: "warning" as const }
                    : {}),
                },
              ]}
              onValueChange={(value) => setStatusFilter(value as HistoryStatusFilter)}
              size="sm"
              value={statusFilter}
            />
          </div>

          <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/50">
            {filteredEntries.length === 0 ? (
              <div className="px-3 py-3 text-center text-2xs text-muted-foreground">
                Нет записей по выбранному фильтру
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const statusMeta = resolvePublicationEntryStatusMeta(entry.status);
                const entrySteps = Array.isArray(entry.steps) ? entry.steps : [];
                const entryBlocks = Array.isArray(entry.blocks) ? entry.blocks : [];
                const age = formatRelativeTimestamp(entry.timestamp);
                const objectLabel =
                  entry.objectType && entry.objectName
                    ? `${entry.objectType} ${entry.objectName}`
                    : "";
                const hasTransport = Boolean(entry.transport);
                const transportNavigable = isNavigableTransport(entry.transport);
                const transportLabel = entry.task
                  ? `${entry.transport} · ${entry.task}`
                  : (entry.transport ?? "");
                const hasSteps = entrySteps.length > 0;
                const stepsExpanded = expandedStepIds.has(entry.id);
                const errorMessage = entry.errorMessage?.trim() ?? "";
                const isLongError =
                  errorMessage.length > LONG_ERROR_THRESHOLD || errorMessage.includes("\n");
                const errorExpanded = expandedErrorIds.has(entry.id);
                const diffBusy = busyDiffPlanId === entry.diffPlanId;
                const firstStepIndexZero = entrySteps[0]?.index === 0;

                return (
                  <article
                    className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5"
                    data-slot="sap-publication-entry"
                    data-status={entry.status}
                    key={entry.id}
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <SapBadge size="sm" variant={statusMeta.variant}>
                          {statusMeta.label}
                        </SapBadge>
                        <span className="min-w-0 truncate font-medium text-foreground text-xs">
                          {entry.title}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {formatDiffStatsInline(entry.diffStats)}
                        {age ? (
                          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                            {age}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {entry.description && entry.description !== entry.title ? (
                      <p className="break-words text-2xs text-muted-foreground leading-relaxed">
                        {entry.description}
                      </p>
                    ) : null}

                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {objectLabel ? (
                          <span className="inline-flex items-center gap-1 font-mono text-foreground/90">
                            <SapObjectIcon className="size-3" type={entry.objectType!} />
                            <span>{objectLabel}</span>
                          </span>
                        ) : null}
                        {entry.method ? (
                          <span className="rounded-sm bg-muted/60 px-1 py-0.5 font-mono text-3xs text-foreground">
                            {entry.method}
                          </span>
                        ) : null}
                        {entryBlocks.length > 0 ? (
                          <span className="font-mono text-3xs text-muted-foreground">
                            {entryBlocks.join(", ")}
                          </span>
                        ) : null}
                        {hasTransport ? (
                          transportNavigable ? (
                            <button
                              className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-foreground transition-colors hover:bg-accent"
                              onClick={() => nav.openWorktreeTab("transports", entry.transport!)}
                              type="button"
                            >
                              <PackageIcon aria-hidden className="size-2.5 text-muted-foreground" />
                              <span>{transportLabel}</span>
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                              <PackageIcon aria-hidden className="size-2.5" />
                              <span>{transportLabel}</span>
                            </span>
                          )
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {entry.status === "error" && nav.openDumpsList ? (
                          <SapButton
                            data-slot="sap-publication-check-st22"
                            onClick={() => {
                              const date = entrySapDate(entry.timestamp);
                              const program = entryDumpProgram(entry);
                              nav.openDumpsList?.({
                                ...(date ? { date } : {}),
                                ...(program ? { program } : {}),
                              });
                            }}
                            size="xs"
                            variant="outline"
                          >
                            <BugIcon aria-hidden className="size-3" />
                            Проверить ST22
                          </SapButton>
                        ) : null}
                        {entry.objectType && entry.objectName ? (
                          <SapButton
                            onClick={() =>
                              nav.openObjectDefinition({
                                type: entry.objectType!,
                                name: entry.objectName!,
                              })
                            }
                            size="xs"
                            variant="ghost"
                          >
                            <Code2Icon aria-hidden className="size-3" />
                            Объект
                          </SapButton>
                        ) : null}
                        {entry.localPath ? (
                          <SapButton
                            onClick={() => nav.openLocalFile(entry.localPath!)}
                            size="xs"
                            variant="ghost"
                          >
                            <FileCode2Icon aria-hidden className="size-3" />
                            Файл
                          </SapButton>
                        ) : null}
                        {entry.diffAvailable && entry.diffPlanId ? (
                          <SapButton
                            disabled={diffBusy}
                            onClick={() => onOpenDiff(entry.diffPlanId!)}
                            size="xs"
                            variant="outline"
                          >
                            <FileDiffIcon aria-hidden className="size-3" />
                            Diff
                          </SapButton>
                        ) : null}
                      </div>
                    </div>

                    {errorMessage ? (
                      <div
                        className="rounded-md border border-error/28 bg-error-surface/70 px-2 py-1.5 text-2xs text-destructive-foreground"
                        data-slot="sap-publication-error"
                      >
                        {isLongError && !errorExpanded ? (
                          <div className="flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 truncate">
                              {errorMessage.split("\n")[0]?.slice(0, LONG_ERROR_THRESHOLD)}…
                            </span>
                            <button
                              className="shrink-0 cursor-pointer font-medium underline underline-offset-2"
                              onClick={() => toggleError(entry.id)}
                              type="button"
                            >
                              Подробнее
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-1">
                            <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-2xs">
                              {errorMessage}
                            </pre>
                            {isLongError ? (
                              <button
                                className="self-start cursor-pointer font-medium underline underline-offset-2"
                                onClick={() => toggleError(entry.id)}
                                type="button"
                              >
                                Свернуть ошибку
                              </button>
                            ) : null}
                          </div>
                        )}
                      </div>
                    ) : null}

                    {hasSteps ? (
                      <div className="flex flex-col gap-1 pt-0.5">
                        <button
                          aria-expanded={stepsExpanded}
                          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 font-medium text-2xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                          onClick={() => toggleSteps(entry.id)}
                          type="button"
                        >
                          {stepsExpanded ? (
                            <ChevronDownIcon aria-hidden className="size-3" />
                          ) : (
                            <ChevronRightIcon aria-hidden className="size-3" />
                          )}
                          <span>{`Шаги (${entrySteps.length})`}</span>
                        </button>
                        {stepsExpanded ? (
                          <div
                            className="divide-y divide-border/40 rounded-lg border border-border/50 bg-background/60"
                            data-slot="sap-publication-steps"
                          >
                            {entrySteps.map((step) => {
                              const stepMeta = resolvePublicationStepStatusMeta(step.status);
                              const stepBlocks = Array.isArray(step.blocks) ? step.blocks : [];
                              const stepNumber = firstStepIndexZero ? step.index + 1 : step.index;
                              const stepObject =
                                step.objectType && step.objectName
                                  ? `${step.objectType} ${step.objectName}`
                                  : "";
                              return (
                                <div
                                  className="flex flex-col gap-1 px-2.5 py-1.5 text-2xs"
                                  key={`${entry.id}:step:${step.index}`}
                                >
                                  <div className="flex min-w-0 items-center justify-between gap-2">
                                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                                      <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                                        {`#${stepNumber}`}
                                      </span>
                                      <SapBadge size="sm" variant={stepMeta.variant}>
                                        {stepMeta.label}
                                      </SapBadge>
                                      <span className="min-w-0 truncate text-foreground">
                                        {step.title}
                                      </span>
                                      {stepObject ? (
                                        <span className="font-mono text-muted-foreground">
                                          {stepObject}
                                        </span>
                                      ) : null}
                                      {step.method ? (
                                        <span className="font-mono text-3xs text-muted-foreground">
                                          {step.method}
                                        </span>
                                      ) : null}
                                      {stepBlocks.length > 0 ? (
                                        <span className="font-mono text-3xs text-muted-foreground">
                                          {stepBlocks.join(", ")}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {formatDiffStatsInline(step.diffStats)}
                                      {step.transport ? (
                                        <span className="font-mono text-3xs text-muted-foreground">
                                          {step.task
                                            ? `${step.transport} · ${step.task}`
                                            : step.transport}
                                        </span>
                                      ) : null}
                                      {step.objectType && step.objectName ? (
                                        <SapIconButton
                                          icon={Code2Icon}
                                          label={`Открыть объект ${stepObject}`}
                                          onClick={() =>
                                            nav.openObjectDefinition({
                                              type: step.objectType!,
                                              name: step.objectName!,
                                            })
                                          }
                                          size="icon-sm"
                                        />
                                      ) : null}
                                      {step.localPath ? (
                                        <SapIconButton
                                          icon={FileCode2Icon}
                                          label={`Открыть файл ${step.localPath}`}
                                          onClick={() => nav.openLocalFile(step.localPath!)}
                                          size="icon-sm"
                                        />
                                      ) : null}
                                    </div>
                                  </div>
                                  {step.errorMessage ? (
                                    <p className="break-words pl-5 font-mono text-3xs text-destructive-foreground">
                                      {step.errorMessage}
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
