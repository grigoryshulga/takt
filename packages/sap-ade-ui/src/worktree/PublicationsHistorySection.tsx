// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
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
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Plan, TargetProfile, Workspace } from "../core/models";
import {
  formatProposalHeaderTimestamp,
  isAgentTerminalProposal,
  operationName,
  relativeTimeRu,
} from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapLocalListResult,
  SapObjectChangeEntry,
  SapPublicationHistoryEntry,
  SapPublicationsHistoryResult,
  SapPublishedObjectState,
  SapPublishedObjectSummary,
  SapPublishedTransportSummary,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { PartialWriteHistoryCard, type PartialWriteResumedEvent } from "./PartialWriteHistoryCard";
import {
  buildFallbackHistoryEntry,
  isCancelledEntry,
  isPartialWriteEntry,
} from "./partialWriteModel";
import {
  buildSummaryMarkdown,
  buildSummaryObjects,
  buildSummaryTransports,
} from "./publicationsSummaryModel";
import { TransportStmsBadge } from "./TransportStmsBadge";
import { useClampedOverflow } from "./useClampedOverflow";

const UNSUPPORTED_HISTORY_RPC_PATTERN =
  /unknown sap ade rpc method|method not found|not_found|\b404\b/i;

export interface PublicationStatusMeta {
  readonly label: string;
  readonly variant: "success" | "error" | "outline" | "warning";
}

export interface ObjectDiffRequest {
  readonly object: SapPublishedObjectSummary;
  readonly mode: "cumulative" | "step" | "from_baseline";
  readonly state?: SapPublishedObjectState | undefined;
  readonly previousState?: SapPublishedObjectState | undefined;
  readonly busyKey: string;
}

const CANONICAL_PUBLICATION_STATUS_META: Readonly<Record<string, PublicationStatusMeta>> = {
  published: { label: "Опубликовано", variant: "success" },
  confirmed: { label: "Опубликовано", variant: "success" },
  partial_write_possible: { label: "Возможна частичная запись", variant: "warning" },
  cancelled: { label: "Отменено", variant: "outline" },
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

function formatRelativeTimestamp(raw: string | undefined): string {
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

function isTrackableTransport(transport: string | null | undefined): transport is string {
  if (!transport) return false;
  const code = transport.trim();
  return code.length > 0 && code.toUpperCase() !== "$TMP";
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
    const entry = buildFallbackHistoryEntry(plan);
    if (entry) {
      entries.push(entry);
    }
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
  const partialWriteCount = entries.filter((entry) => isPartialWriteEntry(entry)).length;
  const cancelledCount = entries.filter((entry) => isCancelledEntry(entry)).length;
  const errorCount = entries.filter((entry) => entry.status === "error").length;
  const rejectedCount = entries.filter(
    (entry) => entry.status === "rejected" || entry.status === "dismissed",
  ).length;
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
      partialWriteCount,
      cancelledCount,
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
      obj.localPath,
      ...obj.methods,
      ...(obj.blocks ?? []),
    ],
    query,
  );
}

function matchesEntryFilter(entry: SapPublicationHistoryEntry, query: string): boolean {
  const entryBlocks = Array.isArray(entry.blocks) ? entry.blocks : [];
  const entrySteps = Array.isArray(entry.steps) ? entry.steps : [];
  return matchesQuery(
    [
      entry.displayRef,
      entry.supersededByRef,
      entry.withdrawReason,
      entry.title,
      entry.description,
      entry.operation,
      entry.objectType,
      entry.objectName,
      entry.method,
      entry.localPath,
      entry.errorMessage,
      ...entryBlocks,
      ...entrySteps.flatMap((step) => [
        step.title,
        step.operation,
        step.objectType,
        step.objectName,
        step.method,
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
      <span className="text-diff-addition-foreground">+{stats.added}</span>
      <span className="text-diff-deletion-foreground">−{stats.deleted}</span>
    </span>
  );
}

function PublicationErrorMessage({ message }: { readonly message: string }) {
  const [expanded, setExpanded] = useState(false);
  const handleOverflowCleared = useCallback(() => {
    setExpanded(false);
  }, []);
  const { ref, isOverflowing } = useClampedOverflow<HTMLParagraphElement>({
    text: message,
    expanded,
    clampClassName: "line-clamp-2",
    onOverflowCleared: handleOverflowCleared,
  });

  return (
    <div
      className="my-0.5 rounded-md border border-error/40 px-2.5 py-1.5 font-mono text-2xs text-destructive-foreground leading-relaxed"
      data-slot="sap-publication-error"
    >
      <p className={cn("whitespace-pre-wrap break-words", !expanded && "line-clamp-2")} ref={ref}>
        {message}
      </p>
      {isOverflowing ? (
        <button
          aria-expanded={expanded}
          className="mt-1 cursor-pointer font-sans font-medium text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          {expanded ? "Свернуть" : "Подробнее"}
        </button>
      ) : null}
    </div>
  );
}

export interface PublicationsHistorySectionProps {
  readonly view?: "all" | "confirmed" | "summary" | undefined;
  readonly history: SapPublicationsHistoryResult | null;
  readonly workspace?: Workspace | null | undefined;
  readonly objectChanges?: Readonly<Record<string, SapObjectChangeEntry>> | undefined;
  readonly localList?: SapLocalListResult | null | undefined;
  readonly error?: string | undefined;
  readonly filter: string;
  readonly onFilterChange?: ((value: string) => void) | undefined;
  readonly busyDiffPlanId?: string | undefined;
  readonly busyObjectDiffKey?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav: SapLaneNavigation;
  readonly onOpenDiff: (diffPlanId: string) => void;
  readonly onOpenObjectDiff?: ((request: ObjectDiffRequest) => void) | undefined;
  readonly onOpenObjectSource?: ((object: SapPublishedObjectSummary) => void) | undefined;
  readonly onResumed?: ((event: PartialWriteResumedEvent) => void | Promise<void>) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly initialExpandedStepIds?: readonly string[] | undefined;
  readonly initialExpandedObjectKeys?: readonly string[] | undefined;
}

export function PublicationsHistorySection({
  view = "all",
  history,
  workspace,
  objectChanges,
  localList,
  error,
  filter,
  onFilterChange,
  busyDiffPlanId = "",
  busyObjectDiffKey = "",
  workspaceId,
  client,
  nav,
  onOpenDiff,
  onOpenObjectDiff,
  onOpenObjectSource,
  onResumed,
  onRetry,
  initialExpandedStepIds,
  initialExpandedObjectKeys,
}: PublicationsHistorySectionProps) {
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showMarkdownFallback, setShowMarkdownFallback] = useState(false);
  const [expandedStepIds, setExpandedStepIds] = useState<ReadonlySet<string>>(
    () => new Set(initialExpandedStepIds ?? []),
  );
  const [expandedDescIds, setExpandedDescIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedObjectKeys, setExpandedObjectKeys] = useState<ReadonlySet<string>>(
    () => new Set(initialExpandedObjectKeys ?? []),
  );
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears clipboard confirmation timeout on unmount
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const summaryObjects = buildSummaryObjects({ history, objectChanges, localList });
  const summaryTransports = buildSummaryTransports({ history, workspace });
  const summaryMarkdown = buildSummaryMarkdown({
    history,
    workspace,
    objects: summaryObjects,
    transports: summaryTransports,
  });

  const entries = history?.entries ?? [];
  const query = filter.trim().toLocaleLowerCase();

  const showSummary = view === "all" || view === "summary";
  const showConfirmed = view === "all" || view === "confirmed";

  if (!history && !error && summaryObjects.length === 0 && summaryTransports.length === 0) {
    if (view === "confirmed") {
      return <SapEmptyState compact title="Нет подтверждённых публикаций" />;
    }
    if (view === "summary") {
      return <SapEmptyState compact title="Нет изменённых объектов" />;
    }
    return null;
  }

  const confirmedEntries = entries.filter(
    (entry) =>
      entry.status === "published" ||
      isPartialWriteEntry(entry) ||
      isCancelledEntry(entry) ||
      entry.status === "error",
  );
  const errorEntriesCount = confirmedEntries.filter(
    (entry) => entry.status === "error" || isPartialWriteEntry(entry),
  ).length;
  const rejectedEntriesCount = entries.filter(
    (entry) =>
      (entry.status === "rejected" || entry.status === "dismissed") &&
      !isPartialWriteEntry(entry) &&
      !isAgentTerminalProposal(entry),
  ).length;
  const publishedCount =
    history?.summary.publishedCount ??
    entries.filter((entry) => entry.status === "published").length;

  const filteredEntries = entries.filter((entry) => {
    if (
      (entry.status === "rejected" || entry.status === "dismissed") &&
      !isPartialWriteEntry(entry) &&
      !isAgentTerminalProposal(entry) &&
      !showRejected
    ) {
      return false;
    }
    if (onlyErrors && entry.status !== "error" && !isPartialWriteEntry(entry)) return false;
    return matchesEntryFilter(entry, query);
  });

  const envBadgeProfile: TargetProfile | null = workspace?.profile
    ? {
        system: workspace.profile.system,
        client: "",
        ...(workspace.profile.label ? { label: workspace.profile.label } : {}),
      }
    : history?.system
      ? { system: history.system, client: "" }
      : null;

  const filteredObjects = summaryObjects.filter((obj) => matchesObjectFilter(obj, query));
  const resolvedWorkspaceId = workspaceId ?? history?.workspaceId ?? workspace?.workspaceId ?? "";

  const handleCopySummary = async () => {
    if (!summaryMarkdown) return;
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard?.writeText) {
        setShowMarkdownFallback(true);
        return;
      }
      await clipboard.writeText(summaryMarkdown);
      setShowMarkdownFallback(false);
      setCopied(true);
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } catch {
      setShowMarkdownFallback(true);
    }
  };

  const toggleId = (
    setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
    id: string,
  ) => {
    setter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showFeedSearch = Boolean(
    onFilterChange && (confirmedEntries.length >= 3 || filter.trim().length > 0),
  );
  const showSummarySearch = Boolean(
    onFilterChange && (summaryObjects.length >= 3 || filter.trim().length > 0),
  );

  return (
    <div className="flex flex-col gap-2.5" data-slot="sap-publications-history">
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
          size="compact"
          title="История публикаций"
          tone="warning"
        >
          {error}
        </SapAlert>
      ) : null}

      {showSummary ? (
        <section className="flex flex-col gap-2" data-slot="sap-publications-summary">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate text-2xs text-muted-foreground tabular-nums">
              {`Объектов: ${summaryObjects.length} · Публикаций: ${publishedCount}`}
            </span>
            {summaryMarkdown ? (
              <SapButton
                className="h-6 px-2 text-2xs"
                onClick={() => void handleCopySummary()}
                size="xs"
                variant="outline"
              >
                {copied ? (
                  <>
                    <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                    Скопировано
                  </>
                ) : (
                  <>
                    <CopyIcon aria-hidden className="size-3" />
                    Скопировать сводку
                  </>
                )}
              </SapButton>
            ) : null}
          </div>

          {showMarkdownFallback && summaryMarkdown ? (
            <div
              className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-code p-2.5"
              data-slot="sap-publications-markdown-fallback"
            >
              <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>Скопируйте Markdown вручную:</span>
                <SapIconButton
                  icon={XIcon}
                  label="Закрыть текст сводки"
                  onClick={() => setShowMarkdownFallback(false)}
                  size="icon-sm"
                />
              </div>
              <pre className="max-h-40 select-all overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-foreground">
                {summaryMarkdown}
              </pre>
            </div>
          ) : null}

          {summaryTransports.length > 0 ? (
            <div className="flex flex-col gap-1" data-slot="sap-summary-transports">
              {summaryTransports.map((tr) => {
                const label =
                  tr.tasks.length > 0 ? `${tr.transport} · ${tr.tasks.join(", ")}` : tr.transport;
                const trackable = isTrackableTransport(tr.transport);
                return (
                  <div
                    className="flex flex-wrap items-center gap-1.5"
                    data-slot="sap-summary-transport-row"
                    key={tr.transport}
                  >
                    {trackable ? (
                      <button
                        aria-label={`Открыть CTS-запрос ${tr.transport}`}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-foreground/90 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        data-slot="sap-summary-transport-chip"
                        onClick={() =>
                          nav.openTransport
                            ? nav.openTransport({ trkorr: tr.transport })
                            : nav.openWorktreeTab("transports", tr.transport)
                        }
                        type="button"
                      >
                        <PackageIcon
                          aria-hidden
                          className="size-2.5 shrink-0 text-muted-foreground"
                        />
                        <span>{label}</span>
                        {tr.objectCount > 0 ? (
                          <span className="text-muted-foreground tabular-nums">
                            ({tr.objectCount})
                          </span>
                        ) : null}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-foreground/90">
                        <PackageIcon
                          aria-hidden
                          className="size-2.5 shrink-0 text-muted-foreground"
                        />
                        <span>{label}</span>
                        {tr.objectCount > 0 ? (
                          <span className="text-muted-foreground tabular-nums">
                            ({tr.objectCount})
                          </span>
                        ) : null}
                      </span>
                    )}
                    {trackable && client && resolvedWorkspaceId ? (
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

          {showSummarySearch && onFilterChange ? (
            <SapSearchInput
              aria-label="Фильтр объектов сводки"
              className="h-7 rounded-md text-xs sm:h-7"
              onChange={(event) => onFilterChange(event.currentTarget.value)}
              placeholder="Фильтр по объекту…"
              value={filter}
            />
          ) : null}

          {summaryObjects.length === 0 ? (
            <SapEmptyState compact title="Нет изменённых объектов" />
          ) : (
            <div className="divide-y divide-border/50 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40">
              {filteredObjects.length === 0 ? (
                <div className="px-3 py-2 text-2xs text-muted-foreground">
                  Нет изменённых объектов по фильтру
                </div>
              ) : (
                filteredObjects.map((obj) => {
                  const key = `${obj.objectType}:${obj.objectName}`;
                  const objectTitle = `${obj.objectType} ${obj.objectName}`;
                  const states = obj.states ?? [];
                  const hasStates = states.length > 0;
                  const chainExpanded = expandedObjectKeys.has(key);
                  const cumulativeKey = `cumulative:${key}`;
                  const cumulativeBusy = busyObjectDiffKey === cumulativeKey;
                  const showCumulativeDiff = Boolean(
                    onOpenObjectDiff &&
                    (obj.cumulativeDiffAvailable ||
                      obj.hasLocalChanges ||
                      states.some((state) => state.kind !== "baseline" && state.diffAvailable)),
                  );
                  const latestState = states[states.length - 1];
                  const stateCount = states.filter((state) => state.kind !== "baseline").length;

                  return (
                    <div className="flex min-w-0 flex-col" key={key}>
                      <div
                        className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5 transition-colors hover:bg-accent/35"
                        data-slot="sap-published-object-row"
                      >
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            {hasStates ? (
                              <button
                                aria-expanded={chainExpanded}
                                aria-label={`Состояния ${objectTitle}`}
                                className="inline-flex shrink-0 cursor-pointer items-center rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                                data-slot="sap-object-chain-toggle"
                                onClick={() => toggleId(setExpandedObjectKeys, key)}
                                type="button"
                              >
                                {chainExpanded ? (
                                  <ChevronDownIcon aria-hidden className="size-3.5" />
                                ) : (
                                  <ChevronRightIcon aria-hidden className="size-3.5" />
                                )}
                              </button>
                            ) : null}
                            <SapObjectIcon className="size-3.5 shrink-0" type={obj.objectType} />
                            <button
                              className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium font-mono text-foreground text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={() =>
                                hasStates
                                  ? toggleId(setExpandedObjectKeys, key)
                                  : nav.openObjectDefinition({
                                      type: obj.objectType,
                                      name: obj.objectName,
                                    })
                              }
                              type="button"
                            >
                              {objectTitle}
                            </button>
                          </div>
                          {formatDiffStatsInline(obj.diffStats)}
                        </div>

                        <div className="flex min-w-0 items-center justify-between gap-2 pl-6">
                          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                            {obj.publishCount > 1 ? (
                              <SapBadge className="shrink-0" size="sm" variant="secondary">
                                {`×${obj.publishCount}`}
                              </SapBadge>
                            ) : null}
                            {obj.hasLocalChanges ? (
                              <SapBadge className="shrink-0" size="sm" variant="info">
                                Локально
                              </SapBadge>
                            ) : null}
                            {obj.sourceState === "INACTIVE" ? (
                              <SapBadge className="shrink-0" size="sm" variant="warning">
                                Черновик
                              </SapBadge>
                            ) : null}
                            {obj.sourceState === "REVERTED" ? (
                              <SapBadge className="shrink-0" size="sm" variant="outline">
                                Сброшен
                              </SapBadge>
                            ) : null}
                            {obj.activationIssues ? (
                              <SapBadge className="shrink-0" size="sm" variant="error">
                                Ошибки активации
                              </SapBadge>
                            ) : null}
                            {stateCount > 1 ? (
                              <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                                {`${stateCount} ш.`}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5">
                            {obj.localPath || onOpenObjectSource ? (
                              <SapButton
                                className="h-5 px-1.5 text-2xs"
                                onClick={() => {
                                  if (obj.localPath) {
                                    nav.openLocalFile(obj.localPath);
                                  } else {
                                    onOpenObjectSource?.(obj);
                                  }
                                }}
                                size="xs"
                                variant="ghost"
                              >
                                <FileCode2Icon aria-hidden className="size-3" />
                                Код
                              </SapButton>
                            ) : null}
                            <SapButton
                              className="h-5 px-1.5 text-2xs"
                              onClick={() =>
                                nav.openObjectDefinition({
                                  type: obj.objectType,
                                  name: obj.objectName,
                                })
                              }
                              size="xs"
                              variant="ghost"
                            >
                              <Code2Icon aria-hidden className="size-3" />
                              Обзор
                            </SapButton>
                            {showCumulativeDiff ? (
                              <SapButton
                                className="h-5 px-1.5 text-2xs"
                                onClick={() =>
                                  onOpenObjectDiff?.({
                                    object: obj,
                                    mode: "cumulative",
                                    state: latestState,
                                    busyKey: cumulativeKey,
                                  })
                                }
                                pending={cumulativeBusy}
                                size="xs"
                                variant="outline"
                              >
                                <FileDiffIcon aria-hidden className="size-3" />
                                Diff
                              </SapButton>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {chainExpanded && hasStates ? (
                        <div
                          className="mb-2.5 ml-4 flex flex-col gap-2.5 border-border/50 border-l py-1.5 pr-3 pl-3.5"
                          data-slot="sap-object-state-chain"
                        >
                          {states.map((state, index) => {
                            const prevState = index > 0 ? states[index - 1] : undefined;
                            const stepDiffKey = `step:${key}:${state.id}`;
                            const baselineDiffKey = `baseline:${key}:${state.id}`;
                            const currentCumulativeKey = `current-cumulative:${key}`;
                            const age = formatRelativeTimestamp(state.timestamp);
                            const diffStats = formatDiffStatsInline(state.diffStats);
                            const canStepDiff = Boolean(
                              onOpenObjectDiff &&
                              (state.diffAvailable ||
                                Boolean(state.entryId) ||
                                state.kind === "current"),
                            );

                            if (state.kind === "baseline") {
                              return (
                                <div
                                  className="flex min-w-0 items-center text-2xs text-muted-foreground"
                                  data-slot="sap-object-state-node"
                                  data-state-id={state.id}
                                  data-state-kind={state.kind}
                                  key={state.id}
                                >
                                  <span className="truncate">{state.label}</span>
                                </div>
                              );
                            }

                            if (state.kind === "current") {
                              const hasPublishedBefore = states.some(
                                (candidate) => candidate.kind === "publication",
                              );
                              return (
                                <div
                                  className="flex min-w-0 flex-col gap-1"
                                  data-slot="sap-object-state-node"
                                  data-state-id={state.id}
                                  data-state-kind={state.kind}
                                  key={state.id}
                                >
                                  <div className="flex min-w-0 items-center justify-between gap-2">
                                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                      <span className="truncate font-medium text-2xs text-foreground">
                                        {state.label}
                                      </span>
                                      <SapBadge className="shrink-0" size="sm" variant="secondary">
                                        Не опубликовано
                                      </SapBadge>
                                    </div>
                                  </div>
                                  {diffStats || canStepDiff ? (
                                    <div className="flex min-w-0 items-center justify-between gap-2">
                                      <div className="flex min-w-0 items-center">{diffStats}</div>
                                      {canStepDiff ? (
                                        <div className="ml-auto flex shrink-0 items-center gap-1">
                                          {hasPublishedBefore ? (
                                            <SapButton
                                              className="h-5 px-1.5 text-2xs"
                                              data-slot="sap-state-cumulative-diff"
                                              disabled={busyObjectDiffKey === currentCumulativeKey}
                                              onClick={() =>
                                                onOpenObjectDiff?.({
                                                  object: obj,
                                                  mode: "cumulative",
                                                  state,
                                                  busyKey: currentCumulativeKey,
                                                })
                                              }
                                              size="xs"
                                              variant="ghost"
                                            >
                                              Суммарный Diff
                                            </SapButton>
                                          ) : null}
                                          <SapButton
                                            className="h-5 px-1.5 text-2xs"
                                            data-slot="sap-state-step-diff"
                                            disabled={busyObjectDiffKey === stepDiffKey}
                                            onClick={() =>
                                              onOpenObjectDiff?.({
                                                object: obj,
                                                mode: "step",
                                                state,
                                                previousState: prevState,
                                                busyKey: stepDiffKey,
                                              })
                                            }
                                            size="xs"
                                            variant="outline"
                                          >
                                            Diff шага
                                          </SapButton>
                                        </div>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            }

                            return (
                              <div
                                className="flex min-w-0 flex-col gap-1"
                                data-slot="sap-object-state-node"
                                data-state-id={state.id}
                                data-state-kind={state.kind}
                                key={state.id}
                              >
                                <div className="flex min-w-0 items-center justify-between gap-2">
                                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                    <span className="truncate font-medium text-2xs text-foreground">
                                      {state.label}
                                    </span>
                                    {state.isCurrent ? (
                                      <SapBadge className="shrink-0" size="sm" variant="secondary">
                                        Текущее
                                      </SapBadge>
                                    ) : null}
                                  </div>
                                  {age ? (
                                    <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
                                      {age}
                                    </span>
                                  ) : null}
                                </div>
                                {diffStats || canStepDiff ? (
                                  <div className="flex min-w-0 items-center justify-between gap-2">
                                    <div className="flex min-w-0 items-center">{diffStats}</div>
                                    {canStepDiff ? (
                                      <div className="ml-auto flex shrink-0 items-center gap-1">
                                        {state.stepNumber > 1 ? (
                                          <SapButton
                                            className="h-5 px-1.5 text-2xs"
                                            data-slot="sap-state-baseline-diff"
                                            onClick={() =>
                                              onOpenObjectDiff?.({
                                                object: obj,
                                                mode: "from_baseline",
                                                state,
                                                busyKey: baselineDiffKey,
                                              })
                                            }
                                            pending={busyObjectDiffKey === baselineDiffKey}
                                            size="xs"
                                            variant="ghost"
                                          >
                                            С начала
                                          </SapButton>
                                        ) : null}
                                        <SapButton
                                          className="h-5 px-1.5 text-2xs"
                                          data-slot="sap-state-step-diff"
                                          onClick={() =>
                                            onOpenObjectDiff?.({
                                              object: obj,
                                              mode: "step",
                                              state,
                                              previousState: prevState,
                                              busyKey: stepDiffKey,
                                            })
                                          }
                                          pending={busyObjectDiffKey === stepDiffKey}
                                          size="xs"
                                          variant="outline"
                                        >
                                          Diff шага
                                        </SapButton>
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>
      ) : null}

      {showConfirmed ? (
        <section className="flex flex-col gap-2" data-slot="sap-publications-feed">
          {showFeedSearch || errorEntriesCount > 0 || rejectedEntriesCount > 0 ? (
            <div className="flex min-w-0 items-center gap-1.5">
              {showFeedSearch && onFilterChange ? (
                <SapSearchInput
                  aria-label="Фильтр подтверждённых публикаций"
                  className="h-7 min-w-0 flex-1 rounded-md text-xs sm:h-7"
                  onChange={(event) => onFilterChange(event.currentTarget.value)}
                  placeholder="Фильтр…"
                  value={filter}
                />
              ) : null}
              <div className="ml-auto flex shrink-0 items-center gap-0.5">
                {errorEntriesCount > 0 ? (
                  <SapButton
                    aria-pressed={onlyErrors}
                    className="h-6 px-1.5 text-2xs"
                    data-slot="sap-publications-errors-toggle"
                    onClick={() => setOnlyErrors((current) => !current)}
                    size="xs"
                    variant={onlyErrors ? "secondary" : "ghost"}
                  >
                    {`Ошибки (${errorEntriesCount})`}
                  </SapButton>
                ) : null}
                {rejectedEntriesCount > 0 ? (
                  <SapButton
                    aria-pressed={showRejected}
                    className="h-6 px-1.5 text-2xs"
                    data-slot="sap-publications-rejected-toggle"
                    onClick={() => setShowRejected((current) => !current)}
                    size="xs"
                    variant={showRejected ? "secondary" : "ghost"}
                  >
                    {`Отклонённые (${rejectedEntriesCount})`}
                  </SapButton>
                ) : null}
              </div>
            </div>
          ) : null}

          {filteredEntries.length === 0 ? (
            entries.length === 0 ? (
              <SapEmptyState compact title="Нет подтверждённых публикаций" />
            ) : (
              <div className="rounded-[var(--control-radius)] border border-border/50 bg-card/40 px-3 py-3 text-center text-2xs text-muted-foreground">
                Нет записей по выбранному фильтру
              </div>
            )
          ) : (
            <div className="divide-y divide-border/50 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40">
              {filteredEntries.map((entry) => {
                const isAgentTerminal = isAgentTerminalProposal(entry);

                if (isPartialWriteEntry(entry) && !isAgentTerminal) {
                  return (
                    <PartialWriteHistoryCard
                      busyDiffPlanId={busyDiffPlanId}
                      client={client}
                      entry={entry}
                      envBadgeProfile={envBadgeProfile}
                      initialExpanded={expandedStepIds.has(entry.id)}
                      key={`${resolvedWorkspaceId}:${entry.id}`}
                      nav={nav}
                      onOpenDiff={onOpenDiff}
                      onResumed={onResumed}
                      workspace={workspace}
                      workspaceId={resolvedWorkspaceId}
                    />
                  );
                }

                if (isCancelledEntry(entry) && !isAgentTerminal) {
                  const headerTime = formatProposalHeaderTimestamp({
                    withdrawnAt: entry.withdrawnAt,
                    updatedAt: entry.updatedAt,
                    timestamp: entry.timestamp,
                    supersedes: entry.supersedes,
                  });
                  const cancelledHint =
                    entry.errorMessage?.trim() ||
                    "Отменено до начала записи в SAP. Изменений в системе нет.";
                  return (
                    <article
                      className="flex min-w-0 flex-col gap-2 px-3 py-3"
                      data-slot="sap-publication-entry"
                      data-status="cancelled"
                      key={entry.id}
                    >
                      <div
                        className="flex min-w-0 items-center justify-between gap-2"
                        data-slot="sap-publication-header"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs leading-4">
                          {entry.title}
                        </span>
                        {headerTime ? (
                          <SapTooltip label={headerTime.title}>
                            <span
                              className="shrink-0 text-2xs text-muted-foreground leading-none tabular-nums"
                              data-slot="sap-publication-header-time"
                            >
                              {headerTime.label}
                            </span>
                          </SapTooltip>
                        ) : null}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <SapBadge
                          className="shrink-0"
                          data-slot="sap-publication-status-badge"
                          size="sm"
                          variant="outline"
                        >
                          Отменено
                        </SapBadge>
                        {envBadgeProfile ? <SapTargetBadge profile={envBadgeProfile} /> : null}
                      </div>
                      <p
                        className="min-w-0 break-words text-[11.5px] text-muted-foreground leading-4"
                        data-slot="sap-publication-cancelled-hint"
                      >
                        {cancelledHint}
                      </p>
                    </article>
                  );
                }

                const statusMeta = resolvePublicationEntryStatusMeta(entry.status);
                const entrySteps = Array.isArray(entry.steps) ? entry.steps : [];
                const displayRef = entry.displayRef?.trim() ?? "";
                const supersededBy = entry.supersededBy?.trim() ?? "";
                const supersededByRef = entry.supersededByRef?.trim() ?? "";
                const withdrawnByAgent = !supersededBy && isAgentTerminal;
                const withdrawReason = entry.withdrawReason?.trim() ?? "";
                const headerTime = formatProposalHeaderTimestamp({
                  withdrawnAt: entry.withdrawnAt,
                  updatedAt: entry.updatedAt,
                  timestamp: entry.timestamp,
                  supersedes: isAgentTerminal ? undefined : entry.supersedes,
                });
                const hasSteps = entrySteps.length > 0 && !isAgentTerminal;
                const stepsExpanded = expandedStepIds.has(entry.id);
                const errorMessage = entry.errorMessage?.trim() ?? "";
                const descExpanded = expandedDescIds.has(entry.id);
                const diffBusy = busyDiffPlanId === entry.diffPlanId;
                const supersededBusy = Boolean(supersededBy && busyDiffPlanId === supersededBy);
                const firstStepIndexZero = entrySteps[0]?.index === 0;
                const hasActionRow = Boolean(
                  hasSteps ||
                  Boolean(supersededBy) ||
                  (entry.status === "error" && nav.openDumpsList) ||
                  entry.localPath ||
                  (entry.diffAvailable && entry.diffPlanId),
                );

                return (
                  <article
                    className="flex min-w-0 flex-col gap-2 px-3 py-2.5"
                    data-slot="sap-publication-entry"
                    data-status={
                      supersededBy ? "superseded" : withdrawnByAgent ? "withdrawn" : entry.status
                    }
                    key={entry.id}
                  >
                    <div
                      className="flex min-w-0 flex-wrap items-center justify-between gap-2"
                      data-slot="sap-publication-header"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {displayRef ? (
                          <SapBadge
                            className="shrink-0 border border-border/70 bg-muted/50 font-mono text-foreground"
                            data-slot="sap-publication-display-ref"
                            size="sm"
                            variant="outline"
                          >
                            {displayRef}
                          </SapBadge>
                        ) : null}
                        {supersededBy ? (
                          <SapBadge
                            className="shrink-0"
                            data-slot="sap-publication-status-badge"
                            size="sm"
                            variant="info"
                          >
                            {supersededByRef
                              ? `Заменён на ${supersededByRef}`
                              : "Заменён на новую версию"}
                          </SapBadge>
                        ) : withdrawnByAgent ? (
                          <SapBadge
                            className="shrink-0"
                            data-slot="sap-publication-status-badge"
                            size="sm"
                            variant="warning"
                          >
                            Отозван агентом
                          </SapBadge>
                        ) : (
                          <SapBadge
                            className="shrink-0"
                            data-slot="sap-publication-status-badge"
                            size="sm"
                            variant={statusMeta.variant}
                          >
                            {statusMeta.label}
                          </SapBadge>
                        )}
                      </div>
                      <div
                        className="ml-auto flex shrink-0 items-center gap-1.5"
                        data-slot="sap-publication-header-meta"
                      >
                        {envBadgeProfile ? <SapTargetBadge profile={envBadgeProfile} /> : null}
                        {formatDiffStatsInline(entry.diffStats)}
                        {headerTime ? (
                          <SapTooltip label={headerTime.title}>
                            <span
                              className="shrink-0 text-2xs text-muted-foreground leading-none tabular-nums"
                              data-slot="sap-publication-header-time"
                            >
                              {headerTime.label}
                            </span>
                          </SapTooltip>
                        ) : null}
                      </div>
                    </div>

                    <div className="min-w-0 truncate font-medium text-foreground text-xs leading-snug">
                      {entry.title}
                    </div>

                    {withdrawReason ? (
                      <p
                        className="line-clamp-2 break-words text-2xs text-muted-foreground leading-relaxed"
                        data-slot="sap-publication-withdraw-reason"
                      >
                        {withdrawReason}
                      </p>
                    ) : entry.description && entry.description !== entry.title ? (
                      <button
                        className={cn(
                          "min-w-0 cursor-pointer text-left text-2xs text-muted-foreground leading-relaxed transition-colors hover:text-foreground/80",
                          descExpanded ? "whitespace-normal break-words" : "line-clamp-1",
                        )}
                        data-slot="sap-publication-description"
                        onClick={() => toggleId(setExpandedDescIds, entry.id)}
                        type="button"
                      >
                        {entry.description}
                      </button>
                    ) : null}

                    {errorMessage ? (
                      <PublicationErrorMessage key={errorMessage} message={errorMessage} />
                    ) : null}

                    {hasActionRow ? (
                      <div className="flex min-w-0 items-center justify-between gap-2 border-border/40 border-t pt-2">
                        <div className="flex min-w-0 items-center gap-1">
                          {hasSteps ? (
                            <button
                              aria-expanded={stepsExpanded}
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-2xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                              data-slot="sap-publication-steps-trigger"
                              onClick={() => toggleId(setExpandedStepIds, entry.id)}
                              type="button"
                            >
                              {stepsExpanded ? (
                                <ChevronDownIcon aria-hidden className="size-3.5" />
                              ) : (
                                <ChevronRightIcon aria-hidden className="size-3.5" />
                              )}
                              <span>{`Шаги (${entrySteps.length})`}</span>
                            </button>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {entry.status === "error" && nav.openDumpsList ? (
                            <SapButton
                              className="h-6 px-2 text-2xs"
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
                              ST22
                            </SapButton>
                          ) : null}
                          {entry.localPath ? (
                            <SapButton
                              className="h-6 px-2 text-2xs"
                              onClick={() => nav.openLocalFile(entry.localPath!)}
                              size="xs"
                              variant="ghost"
                            >
                              <FileCode2Icon aria-hidden className="size-3" />
                              Код
                            </SapButton>
                          ) : null}
                          {entry.diffAvailable && entry.diffPlanId ? (
                            <SapButton
                              className="h-6 px-2 text-2xs"
                              onClick={() => onOpenDiff(entry.diffPlanId!)}
                              pending={diffBusy}
                              pendingLabel="Diff…"
                              size="xs"
                              variant="outline"
                            >
                              <FileDiffIcon aria-hidden className="size-3" />
                              Diff
                            </SapButton>
                          ) : null}
                          {supersededBy ? (
                            <SapButton
                              className="h-6 px-2 text-2xs"
                              data-slot="sap-publication-open-superseded"
                              onClick={() => onOpenDiff(supersededBy)}
                              pending={supersededBusy}
                              pendingLabel="Открываем…"
                              size="xs"
                              variant="outline"
                            >
                              {supersededByRef
                                ? `Открыть ${supersededByRef} →`
                                : "Открыть новую версию →"}
                            </SapButton>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {hasSteps && stepsExpanded ? (
                      <div
                        className="flex flex-col divide-y divide-border/30 border-border/40 border-t pt-1.5"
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
                              className="flex flex-col gap-1 py-1.5 text-2xs"
                              key={`${entry.id}:step:${step.index}`}
                            >
                              <div className="flex min-w-0 items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                                  <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                                    {`#${stepNumber}`}
                                  </span>
                                  <SapBadge
                                    className="shrink-0"
                                    size="sm"
                                    variant={stepMeta.variant}
                                  >
                                    {stepMeta.label}
                                  </SapBadge>
                                  <span className="min-w-0 truncate text-foreground">
                                    {stepObject || step.title}
                                  </span>
                                  {step.method ? (
                                    <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                                      {step.method}
                                    </span>
                                  ) : null}
                                  {stepBlocks.length > 0 ? (
                                    <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                                      {stepBlocks.join(" ")}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  {formatDiffStatsInline(step.diffStats)}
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
                                <p className="ml-4 break-words rounded-sm border border-error/40 px-2 py-1 font-mono text-3xs text-destructive-foreground">
                                  {step.errorMessage}
                                </p>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
