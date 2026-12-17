import {
  batchTransport,
  operationName,
  pickProposalLifecycleFields,
  proposalSummary,
  writeDiffDocument,
  type BatchStep,
  type DiffDocumentMetadata,
  type DiffFileEntry,
  type DiffSnapshotPayload,
  type DiffSource,
  type JsonValue,
  type Plan,
  type RecoveryDiffItem,
  type RecoveryReview,
  type RecoveryStepVerdict,
  type RecoveryVerdict,
  type Workspace,
} from "../core/models";
import type { SapPublicationHistoryEntry, SapPublicationHistoryStep } from "../core/sapRpcTypes";
import { normalizeDiffPath } from "../diff/useDiffProvenance";
import { operationTarget, operationTransport } from "./worktreeHelpers";

export type PartialWriteStepTone = "success" | "warning" | "error" | "muted";

export interface PartialWriteStepRow {
  readonly index: number;
  readonly title: string;
  readonly statusLabel: string;
  readonly tone: PartialWriteStepTone;
  readonly statusKey: string;
}

export interface FallbackPlanClassification {
  readonly status: SapPublicationHistoryEntry["status"];
  readonly mutationMayHaveOccurred: boolean;
  readonly canReconcile: boolean;
  readonly canPrepareRemaining: boolean;
  readonly remainingStepCount: number;
  readonly uncertainStepIndex?: number | undefined;
  readonly failedStepIndex?: number | undefined;
  readonly cancelPhase?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly dismissedUnknown?: boolean | undefined;
  readonly errorMessage: string | null;
}

interface ExtractedErrorMeta {
  readonly message: string | null;
  readonly code?: string | undefined;
  readonly phase?: string | undefined;
  readonly mutationMayHaveOccurred?: boolean | undefined;
}

function isTrackableTransport(transport: string | null | undefined): transport is string {
  if (!transport) return false;
  const trimmed = transport.trim();
  return trimmed.length > 0 && trimmed.toUpperCase() !== "$TMP";
}

function extractErrorMeta(value: JsonValue | undefined): ExtractedErrorMeta {
  if (value === undefined || value === null) {
    return { message: null };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return { message: trimmed.length > 0 ? trimmed : null };
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    let message: string | null = null;
    for (const key of ["message", "error", "detail", "reason"]) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.trim().length > 0) {
        message = candidate.trim();
        break;
      }
    }
    const rawCode = value.code;
    const code =
      typeof rawCode === "string" && rawCode.trim().length > 0
        ? rawCode.trim().toUpperCase()
        : undefined;
    const rawPhase = value.phase;
    const phase =
      typeof rawPhase === "string" && rawPhase.trim().length > 0 ? rawPhase.trim() : undefined;
    const mutationMayHaveOccurred =
      typeof value.mutationMayHaveOccurred === "boolean"
        ? value.mutationMayHaveOccurred
        : undefined;
    return {
      message,
      ...(code ? { code } : {}),
      ...(phase ? { phase } : {}),
      ...(mutationMayHaveOccurred !== undefined ? { mutationMayHaveOccurred } : {}),
    };
  }
  return { message: null };
}

export function isPartialWriteEntry(
  entry: Pick<SapPublicationHistoryEntry, "status" | "mutationMayHaveOccurred">,
): boolean {
  return (
    entry.status === "partial_write_possible" ||
    (entry.mutationMayHaveOccurred === true && entry.status !== "published")
  );
}

export function isCancelledEntry(entry: Pick<SapPublicationHistoryEntry, "status">): boolean {
  return entry.status === "cancelled";
}

export function mapFallbackStepToHistoryStep(step: BatchStep): SapPublicationHistoryStep {
  const errMeta = extractErrorMeta(step.error);
  let status: SapPublicationHistoryStep["status"];
  switch (step.state) {
    case "confirmed":
      status = "published";
      break;
    case "unknown":
    case "submitted":
      status = "unknown";
      break;
    case "unattempted":
      status = "unattempted";
      break;
    case "failed_preflight":
      status =
        errMeta.code === "CANCELLED" && errMeta.mutationMayHaveOccurred === false
          ? "cancelled"
          : "error";
      break;
    case "pending":
    default:
      status = "pending";
      break;
  }

  return {
    index: step.index,
    operation: step.name,
    title: operationName(step.name),
    objectType: step.target?.type ?? null,
    objectName: step.target?.name ?? null,
    method: null,
    blocks: [],
    status,
    transport: step.resolvedTransport ?? step.transport ?? null,
    task: null,
    localPath: null,
    diffStats: step.diffStats
      ? { added: step.diffStats.added, deleted: step.diffStats.deleted }
      : null,
    errorMessage: errMeta.message,
    ...(errMeta.code ? { errorCode: errMeta.code } : {}),
    ...(errMeta.phase ? { phase: errMeta.phase } : {}),
    ...(errMeta.mutationMayHaveOccurred !== undefined
      ? { mutationMayHaveOccurred: errMeta.mutationMayHaveOccurred }
      : {}),
  };
}

export function classifyFallbackPlanOutcome(plan: Plan): FallbackPlanClassification | null {
  const rawState = String(plan.state);
  const steps = plan.steps ?? [];
  const planErr = extractErrorMeta(plan.error);

  let stepErrorCode: string | undefined;
  let stepCancelPhase: string | undefined;
  let stepErrorMutation: boolean | undefined;
  let hasUncertainStep = false;
  let hasConfirmedStep = false;
  let firstUncertainIndex: number | undefined;
  let firstFailedIndex: number | undefined;

  for (const step of steps) {
    if (step.state === "confirmed") {
      hasConfirmedStep = true;
    }
    if (step.state === "unknown" || step.state === "submitted") {
      hasUncertainStep = true;
      if (firstUncertainIndex === undefined) {
        firstUncertainIndex = step.index;
      }
    }
    if (step.state === "failed_preflight" && firstFailedIndex === undefined) {
      firstFailedIndex = step.index;
    }
    const meta = extractErrorMeta(step.error);
    if (!stepErrorCode && meta.code) stepErrorCode = meta.code;
    if (!stepCancelPhase && meta.phase) stepCancelPhase = meta.phase;
    if (meta.mutationMayHaveOccurred === true) {
      stepErrorMutation = true;
    } else if (stepErrorMutation === undefined && meta.mutationMayHaveOccurred === false) {
      stepErrorMutation = false;
    }
  }

  const errorCode = planErr.code ?? stepErrorCode;
  const cancelPhase = planErr.phase ?? stepCancelPhase;
  const mutationFlag =
    planErr.mutationMayHaveOccurred !== undefined
      ? planErr.mutationMayHaveOccurred
      : stepErrorMutation;

  const uncertainStepIndex =
    typeof plan.uncertainStepIndex === "number" ? plan.uncertainStepIndex : firstUncertainIndex;
  const failedStepIndex =
    typeof plan.failedStepIndex === "number" ? plan.failedStepIndex : firstFailedIndex;
  const remainingStepCount =
    steps.length > 0 ? steps.filter((step) => step.state !== "confirmed").length : 1;

  if (rawState === "confirmed") {
    return {
      status: "published",
      mutationMayHaveOccurred: false,
      canReconcile: false,
      canPrepareRemaining: false,
      remainingStepCount: 0,
      errorMessage: null,
    };
  }

  const isPartialWrite =
    rawState === "unknown" ||
    plan.dismissedUnknown === true ||
    typeof plan.uncertainStepIndex === "number" ||
    hasUncertainStep ||
    mutationFlag === true;

  if (isPartialWrite) {
    const defaultMessage =
      errorCode === "CANCELLED"
        ? "Отменено на этапе записи. Нужна сверка с SAP и CTS."
        : "Возможна частичная запись в SAP. Нужна сверка с SAP и CTS.";
    return {
      status: "partial_write_possible",
      mutationMayHaveOccurred: true,
      canReconcile: true,
      canPrepareRemaining: Boolean(plan.canPrepareRemaining),
      remainingStepCount,
      ...(uncertainStepIndex !== undefined ? { uncertainStepIndex } : {}),
      ...(failedStepIndex !== undefined ? { failedStepIndex } : {}),
      ...(cancelPhase ? { cancelPhase } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(plan.dismissedUnknown !== undefined ? { dismissedUnknown: plan.dismissedUnknown } : {}),
      errorMessage: planErr.message || defaultMessage,
    };
  }

  const isCleanCancel = errorCode === "CANCELLED" && mutationFlag === false && !hasConfirmedStep;

  if (isCleanCancel) {
    return {
      status: "cancelled",
      mutationMayHaveOccurred: false,
      canReconcile: false,
      canPrepareRemaining: false,
      remainingStepCount: 0,
      ...(failedStepIndex !== undefined ? { failedStepIndex } : {}),
      ...(cancelPhase ? { cancelPhase } : {}),
      errorCode: "CANCELLED",
      errorMessage: planErr.message || "Отменено до начала записи в SAP. Изменений в системе нет.",
    };
  }

  if (rawState === "failed_preflight" || rawState === "partial_stopped") {
    return {
      status: "error",
      mutationMayHaveOccurred: false,
      canReconcile: false,
      canPrepareRemaining: Boolean(plan.canPrepareRemaining),
      remainingStepCount: steps.length > 0 ? remainingStepCount : 0,
      ...(failedStepIndex !== undefined ? { failedStepIndex } : {}),
      ...(cancelPhase ? { cancelPhase } : {}),
      ...(errorCode ? { errorCode } : {}),
      errorMessage: planErr.message,
    };
  }

  if (
    rawState === "dismissed" ||
    rawState === "rejected" ||
    rawState === "superseded" ||
    rawState === "withdrawn"
  ) {
    return {
      status: "rejected",
      mutationMayHaveOccurred: false,
      canReconcile: false,
      canPrepareRemaining: false,
      remainingStepCount: 0,
      errorMessage: planErr.message,
    };
  }

  return null;
}

export function buildFallbackHistoryEntry(plan: Plan): SapPublicationHistoryEntry | null {
  const outcome = classifyFallbackPlanOutcome(plan);
  if (!outcome) return null;

  const summary = proposalSummary(plan);
  const target = operationTarget(plan);
  const transport = batchTransport(plan) ?? (operationTransport(plan) || null);
  const steps = (plan.steps ?? []).map(mapFallbackStepToHistoryStep);

  return {
    id: plan.id,
    kind: plan.kind === "batch" ? "batch" : "operation",
    status: outcome.status,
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
    errorMessage: outcome.errorMessage,
    mutationMayHaveOccurred: outcome.mutationMayHaveOccurred,
    canReconcile: outcome.canReconcile,
    canPrepareRemaining: outcome.canPrepareRemaining,
    remainingStepCount: outcome.remainingStepCount,
    ...(outcome.uncertainStepIndex !== undefined
      ? { uncertainStepIndex: outcome.uncertainStepIndex }
      : {}),
    ...(outcome.failedStepIndex !== undefined ? { failedStepIndex: outcome.failedStepIndex } : {}),
    ...(outcome.cancelPhase ? { cancelPhase: outcome.cancelPhase } : {}),
    ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
    ...(outcome.dismissedUnknown !== undefined
      ? { dismissedUnknown: outcome.dismissedUnknown }
      : {}),
    steps,
    ...pickProposalLifecycleFields(plan),
  };
}

function verdictStepMeta(status: RecoveryStepVerdict["status"]): {
  readonly label: string;
  readonly tone: PartialWriteStepTone;
} {
  switch (status) {
    case "confirmed":
      return { label: "Выполнен", tone: "success" };
    case "matched":
      return { label: "Подтверждён", tone: "success" };
    case "diverged":
      return { label: "Расхождение", tone: "warning" };
    case "not_applied":
      return { label: "Не применено", tone: "muted" };
    case "unattempted":
      return { label: "Не выполнен", tone: "muted" };
    case "error":
    default:
      return { label: "Ошибка", tone: "error" };
  }
}

function historyStepMeta(status: SapPublicationHistoryStep["status"]): {
  readonly label: string;
  readonly tone: PartialWriteStepTone;
} {
  switch (status) {
    case "published":
      return { label: "Выполнен", tone: "success" };
    case "unknown":
      return { label: "Не определено", tone: "warning" };
    case "error":
      return { label: "Ошибка", tone: "error" };
    case "cancelled":
      return { label: "Отменён", tone: "muted" };
    case "rejected":
      return { label: "Отклонён", tone: "muted" };
    case "pending":
      return { label: "Ожидает", tone: "muted" };
    case "skipped":
    case "unattempted":
    default:
      return { label: "Не выполнен", tone: "muted" };
  }
}

function formatPartialWriteStepTitle(input: {
  readonly operation: string;
  readonly title?: string | null | undefined;
  readonly transport?: string | null | undefined;
}): string {
  if (input.operation === "sap_create_transport") {
    return isTrackableTransport(input.transport)
      ? `Создать транспорт ${input.transport.trim()}`
      : "Создать транспорт";
  }
  const explicit = input.title?.trim();
  if (explicit) return explicit;
  return operationName(input.operation);
}

export function resolvePartialWriteStepRows(
  entry: SapPublicationHistoryEntry,
  review: RecoveryReview | null | undefined,
): readonly PartialWriteStepRow[] {
  const verdictByIndex = new Map<number, RecoveryStepVerdict>();
  for (const step of review?.steps ?? []) {
    verdictByIndex.set(step.index, step);
  }

  const entrySteps = Array.isArray(entry.steps) ? entry.steps : [];
  const fallbackTransport = review?.reconciledTransport || entry.transport;

  if (entrySteps.length > 0) {
    return entrySteps.map((step) => {
      const verdict = verdictByIndex.get(step.index);
      const statusMeta = verdict ? verdictStepMeta(verdict.status) : historyStepMeta(step.status);
      const transport = verdict?.transport ?? step.transport ?? fallbackTransport;
      return {
        index: step.index,
        title: formatPartialWriteStepTitle({
          operation: verdict?.operation || step.operation,
          title: verdict?.title || step.title,
          transport,
        }),
        statusLabel: statusMeta.label,
        tone: statusMeta.tone,
        statusKey: verdict?.status ?? step.status,
      };
    });
  }

  if ((review?.steps?.length ?? 0) > 0) {
    return review!.steps!.map((verdict) => {
      const statusMeta = verdictStepMeta(verdict.status);
      const transport = verdict.transport ?? fallbackTransport;
      return {
        index: verdict.index,
        title: formatPartialWriteStepTitle({
          operation: verdict.operation,
          title: verdict.title,
          transport,
        }),
        statusLabel: statusMeta.label,
        tone: statusMeta.tone,
        statusKey: verdict.status,
      };
    });
  }

  const singleStatus: SapPublicationHistoryStep["status"] =
    entry.status === "published"
      ? "published"
      : entry.status === "cancelled"
        ? "cancelled"
        : entry.status === "error"
          ? "error"
          : "unknown";
  const singleMeta = historyStepMeta(singleStatus);

  return [
    {
      index: 0,
      title: formatPartialWriteStepTitle({
        operation: entry.operation,
        title: entry.title,
        transport: fallbackTransport,
      }),
      statusLabel: singleMeta.label,
      tone: singleMeta.tone,
      statusKey: singleStatus,
    },
  ];
}

export function resolveReconcileVerdict(review: RecoveryReview): RecoveryVerdict {
  if (review.verdict === "matched" || review.verdict === "diverged" || review.verdict === "error") {
    return review.verdict;
  }
  if (review.errorMessage?.trim()) return "error";
  if ((review.diffs?.length ?? 0) > 0) return "diverged";
  if (review.complete === false) return "error";
  return "matched";
}

export function pluralizeChangedFilesRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod10 === 1 && mod100 !== 11) {
    return `${abs} файл изменён`;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${abs} файла изменены`;
  }
  return `${abs} файлов изменены`;
}

export function resolveReconcileSummaryText(
  entry: SapPublicationHistoryEntry,
  review: RecoveryReview,
): string {
  const verdict = resolveReconcileVerdict(review);
  if (verdict === "error") {
    return review.errorMessage?.trim() || "Не удалось сверить состояние с SAP и CTS.";
  }

  if (verdict === "diverged") {
    const diffCount = review.diffs?.length ?? 0;
    if (diffCount > 0) {
      return `В DEV обнаружены расхождения (${pluralizeChangedFilesRu(diffCount)}). Проверьте Diff перед продолжением.`;
    }
    return "В DEV обнаружены расхождения. Проверьте Diff перед продолжением.";
  }

  const transport = isTrackableTransport(review.reconciledTransport)
    ? review.reconciledTransport.trim()
    : isTrackableTransport(entry.transport)
      ? entry.transport.trim()
      : "";
  const remainingCount = resolveReconcileRemainingCount(entry, review);
  const hasNotApplied = (review.steps ?? []).some((step) => step.status === "not_applied");
  if (remainingCount === 0) {
    return "Сверка завершена: состояние в SAP совпадает, дополнительные шаги не требуются.";
  }
  if (transport && hasNotApplied) {
    return `Сверка завершена: транспорт ${transport} создан, запись изменений не применена. Можно продолжить в этот же транспорт.`;
  }
  if (transport) {
    return `Сверка завершена: состояние в SAP совпадает. Можно продолжить оставшиеся шаги в транспорт ${transport}.`;
  }
  return "Сверка завершена: состояние в SAP совпадает. Можно продолжить оставшиеся шаги.";
}

export function resolveReconcileRemainingCount(
  entry: SapPublicationHistoryEntry,
  review: RecoveryReview | null | undefined,
): number {
  if (review) {
    if (review.canResumeAfterReconcile !== true) return 0;
    if (typeof review.remainingStepCount === "number") {
      return Math.max(0, review.remainingStepCount);
    }
    if (typeof review.resumeStepCount === "number") {
      return Math.max(0, review.resumeStepCount);
    }
    if (review.steps) {
      return review.steps.filter((step) => step.willResume).length;
    }
    return 0;
  }
  if (typeof entry.remainingStepCount === "number") {
    return Math.max(0, entry.remainingStepCount);
  }
  return 0;
}

function extractHeaderPath(unifiedDiff: string): string | null {
  const lines = unifiedDiff.split(/\r?\n/u);
  let fromMinus: string | null = null;
  for (const line of lines) {
    if (line.startsWith("+++ ")) {
      const raw = line.slice(4).split("\t")[0]?.trim() ?? "";
      if (raw && raw !== "/dev/null") {
        const normalized = normalizeDiffPath(raw);
        if (normalized) return normalized;
      }
    } else if (line.startsWith("--- ") && !fromMinus) {
      const raw = line.slice(4).split("\t")[0]?.trim() ?? "";
      if (raw && raw !== "/dev/null") {
        const normalized = normalizeDiffPath(raw);
        if (normalized) fromMinus = normalized;
      }
    }
  }
  return fromMinus;
}

function hasValidUnifiedDiffStructure(unifiedDiff: string): boolean {
  const trimmed = unifiedDiff.trim();
  if (!trimmed) return false;
  return (
    /^--- /m.test(trimmed) &&
    /^\+\+\+ /m.test(trimmed) &&
    /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(trimmed)
  );
}

function splitLinesForPatch(source: string): readonly string[] {
  if (source.length === 0) return [];
  const normalized = source.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function synthesizeUnifiedDiff(path: string, sapSource: string, localSource: string): string {
  const oldLines = splitLinesForPatch(sapSource);
  const newLines = splitLinesForPatch(localSource);
  const oldStart = oldLines.length > 0 ? 1 : 0;
  const newStart = newLines.length > 0 ? 1 : 0;
  const body = [...oldLines.map((line) => `-${line}`), ...newLines.map((line) => `+${line}`)];
  if (body.length === 0) {
    return `--- a/${path}\n+++ b/${path}\n@@ -0,0 +0,0 @@\n`;
  }
  return `--- a/${path}\n+++ b/${path}\n@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@\n${body.join("\n")}\n`;
}

function rewritePatchHeaders(unifiedDiff: string, path: string): string {
  let replacedMinus = false;
  let replacedPlus = false;
  const rewritten = unifiedDiff
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => {
      if (!replacedMinus && line.startsWith("--- ")) {
        replacedMinus = true;
        return line.includes("/dev/null") ? "--- /dev/null" : `--- a/${path}`;
      }
      if (!replacedPlus && line.startsWith("+++ ")) {
        replacedPlus = true;
        return line.includes("/dev/null") ? "+++ /dev/null" : `+++ b/${path}`;
      }
      return line;
    })
    .join("\n");
  return rewritten.endsWith("\n") ? rewritten : `${rewritten}\n`;
}

function inferDiffFileStatus(item: RecoveryDiffItem): DiffFileEntry["status"] {
  if (!item.sapSource && item.localSource) return "added";
  if (item.sapSource && !item.localSource) return "deleted";
  return "modified";
}

function fallbackPathForDiffItem(item: RecoveryDiffItem): string {
  if (item.localPath?.trim()) {
    const normalized = normalizeDiffPath(item.localPath);
    if (normalized) return normalized;
  }
  const baseName = (item.objectName || `step_${item.stepIndex}`).trim().toLowerCase();
  const suffix = item.method?.trim()
    ? `.${item.method.trim().toLowerCase()}`
    : item.part?.trim()
      ? `.${item.part.trim().toLowerCase()}`
      : "";
  return normalizeDiffPath(`${baseName}${suffix}.abap`);
}

export function buildRecoveryDiffPayload(
  entry: SapPublicationHistoryEntry,
  review: RecoveryReview,
  workspace?: Workspace | null | undefined,
): DiffSnapshotPayload | null {
  const diffs = review.diffs ?? [];
  if (diffs.length === 0) return null;

  const usedPaths = new Set<string>();
  const files: DiffFileEntry[] = [];
  const sources: DiffSource[] = [];
  const patchChunks: string[] = [];

  for (const item of diffs) {
    const validUnified = hasValidUnifiedDiffStructure(item.unifiedDiff);
    const extractedPath = validUnified ? extractHeaderPath(item.unifiedDiff) : null;
    const basePath = extractedPath || fallbackPathForDiffItem(item);

    let path = basePath;
    let disambiguated = false;
    if (usedPaths.has(path)) {
      disambiguated = true;
      const qualifier = (item.method || item.part || `step-${item.stepIndex}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/gu, "_");
      let candidate = `${basePath}.${qualifier}`;
      let seq = 2;
      while (usedPaths.has(candidate)) {
        candidate = `${basePath}.${qualifier}-${seq++}`;
      }
      path = candidate;
    }
    usedPaths.add(path);

    const chunk = validUnified
      ? disambiguated || !extractedPath
        ? rewritePatchHeaders(item.unifiedDiff, path)
        : item.unifiedDiff.endsWith("\n")
          ? item.unifiedDiff
          : `${item.unifiedDiff}\n`
      : synthesizeUnifiedDiff(path, item.sapSource, item.localSource);

    patchChunks.push(chunk);
    sources.push([path, item.sapSource, item.localSource]);
    files.push({
      path,
      status: inferDiffFileStatus(item),
      added: Math.max(0, item.added),
      deleted: Math.max(0, item.deleted),
      object: {
        type: item.objectType,
        name: item.objectName,
      },
    });
  }

  const patch = patchChunks.join("\n");
  const metadata: DiffDocumentMetadata = {
    version: 1,
    files,
    warnings: [],
    ...(workspace?.workspaceId ? { workspaceId: workspace.workspaceId } : {}),
    title: `Сверка расхождений: ${entry.title}`,
    description: resolveReconcileSummaryText(entry, review),
    before: "SAP (DEV)",
    after: "Локальная версия",
  };
  const rawText = writeDiffDocument(metadata, patch, sources);

  return {
    ...metadata,
    sources,
    rawText,
    viewKind: "diff",
    viewId: `recovery-diff:${entry.id}`,
  };
}
