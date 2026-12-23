import type {
  SapBackgroundJob,
  SapPrMergeJob,
  SapPrReconcileReport,
  SapPrRecoveryBlock,
  SapPullRequest,
} from "../core/sapRpcTypes";
import {
  hasFatalUnsupportedPrError,
  hasForeignLockInDetails,
  isForeignLockSignal,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  isStaleSourceError,
  resolvePrAttentionReason,
} from "./sapPrFormatting";

export type RecoveryKind =
  | "none"
  | "transport_unresolved"
  | "unknown_mutation"
  | "cts_blocked"
  | "recovery_blocked"
  | "fatal_unsupported"
  | "conflict"
  | "partial_write"
  | "zero_mutation_retry";

export type RecoveryTone = "info" | "warning" | "error" | "muted";

export type RecoveryActionId = "reconcile" | "resume" | "fix_with_agent" | "accept_sap_state";

export interface RecoveryBadge {
  readonly id: "recorded" | "remaining" | "unknown" | "blocked" | "transport_unresolved";
  readonly label: string;
  readonly tone: RecoveryTone;
}

export interface RecoveryPresentation {
  readonly kind: RecoveryKind;
  readonly tone: RecoveryTone;
  readonly heading: string;
  readonly description: string;
  readonly hint?: string | undefined;
  readonly badges: readonly RecoveryBadge[];
  readonly allowedActions: readonly RecoveryActionId[];
  readonly primaryAction: RecoveryActionId | null;
  readonly reconcileLabel: string;
  readonly canResume: boolean;
  readonly canAutoRetry: boolean;
  readonly requiresReconcile: boolean;
  readonly hasSafetyBlock: boolean;
  readonly isTransportUnresolved: boolean;
  readonly isSapUnavailableOpenRetry: boolean;
  readonly recordedCount: number;
  readonly remainingCount: number;
  readonly unknownCount: number;
  readonly recordedItems: readonly Readonly<Record<string, unknown>>[];
  readonly remainingItems: readonly Readonly<Record<string, unknown>>[];
  readonly activeRecoveryBlock: SapPrRecoveryBlock | null;
}

export const TRANSPORT_UNRESOLVED_HINT =
  "Сверьте состояние с SAP или проверьте запросы в SE09/SE10 и выберите конкретный существующий транспорт.";

const SAP_UNAVAILABLE_PATTERN =
  /\b(timeout|timed out|connection refused|econnrefused|etimedout|enotfound|econnreset|http\s*50[234]|unavailable|sap_unavailable|bridge_unavailable|network_error|offline|failed to fetch)\b|обрыв связи/i;

const DOMAIN_NON_NETWORK_ERROR_CODE =
  /\b(THREAD_REQUIRED|PROFILE_NOT_FOUND|PREFLIGHT_FAILED|SYNTAX_CHECK_FAILED|VALIDATION_FAILED|ACTIVATION_FAILED|OPERATION_UNSUPPORTED|LANDSCAPE_WRITE_FORBIDDEN|FORBIDDEN|UNAUTHORIZED)\b/i;

const TRANSPORT_UNRESOLVED_CODES = new Set([
  "transport_lookup_failed",
  "ambiguous_created_transport",
  "transport_adopt_failed",
  "transport_create_outcome_unknown",
  "transport_unresolved",
]);

const RECOVERY_REQUIRED_CODES = [
  "reconcile_start_failed",
  "reconcile_required",
  "sap_pr_pending_publication",
] as const;

const INTERNAL_RECOVERY_CODE_PATTERN =
  /^(transport_lookup_failed|ambiguous_created_transport|transport_adopt_failed|transport_create_outcome_unknown|transport_unresolved|reconcile_unknown|reconcile_start_failed|cts_missing|cts_unknown|cts_unverified|sap_pr_pending_publication|unknown_mutation|partial_write|reconcile_required|pending_publication)$/i;

export function resolveStepCount(
  value: SapPrReconcileReport["recordedSteps"] | number | null | undefined,
): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  return undefined;
}

export function resolveStepItems(
  value: SapPrReconcileReport["recordedSteps"] | null | undefined,
): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value) ? value : [];
}

function splitReasonCodes(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return raw
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function isTransportUnresolvedReason(raw: string | undefined): boolean {
  return splitReasonCodes(raw).some((token) => TRANSPORT_UNRESOLVED_CODES.has(token.toLowerCase()));
}

export function isReconcileUnknownReason(raw: string | undefined): boolean {
  return splitReasonCodes(raw).some((token) => token.toLowerCase() === "reconcile_unknown");
}

export function isRecoveryRequiredReason(raw: string | undefined): boolean {
  return splitReasonCodes(raw).some((token) => {
    const lower = token.toLowerCase();
    return RECOVERY_REQUIRED_CODES.some(
      (code) => lower === code || lower.startsWith(`${code} `) || lower.startsWith(`${code}:`),
    );
  });
}

export function resolveCtsBlockKind(raw: string | undefined): "cts_missing" | "cts_unknown" | null {
  for (const token of splitReasonCodes(raw)) {
    const lower = token.toLowerCase();
    if (
      lower === "cts_missing" ||
      lower.startsWith("cts_missing ") ||
      lower === "cts_transport_mismatch" ||
      lower.startsWith("cts_transport_mismatch ")
    ) {
      return "cts_missing";
    }
    if (
      lower === "cts_unknown" ||
      lower.startsWith("cts_unknown ") ||
      lower === "cts_transport_unverified" ||
      lower.startsWith("cts_transport_unverified ") ||
      lower === "cts_transport_missing" ||
      lower.startsWith("cts_transport_missing ") ||
      lower === "cts_not_required_rejected" ||
      lower.startsWith("cts_not_required_rejected ") ||
      lower === "cts_unverified" ||
      lower.startsWith("cts_unverified ")
    ) {
      return "cts_unknown";
    }
  }
  return null;
}

function isOpenRetrySuppressedFailure(
  errorCode: string | undefined,
  errorMessage: string | undefined,
): boolean {
  return (
    isStaleSourceError(errorCode, errorMessage) ||
    isForeignLockSignal(errorCode) ||
    isForeignLockSignal(errorMessage)
  );
}

function isActivationOrCompileError(
  reason: string | undefined,
  errorCode: string | undefined,
): boolean {
  const combined = `${errorCode ?? ""} ${reason ?? ""}`.toLowerCase();
  return /активац|компиляц|синтакс|syntax|activat|compil/.test(combined);
}

function selectLatestCommit(
  commits: SapPullRequest["commits"],
): SapPullRequest["commits"][number] | undefined {
  if (commits.length === 0) return undefined;
  let latest = commits[0]!;
  for (let i = 1; i < commits.length; i += 1) {
    const candidate = commits[i]!;
    const latestSeq = typeof latest.seq === "number" ? latest.seq : undefined;
    const candidateSeq = typeof candidate.seq === "number" ? candidate.seq : undefined;
    if (latestSeq !== undefined && candidateSeq !== undefined) {
      if (candidateSeq >= latestSeq) latest = candidate;
      continue;
    }
    const latestMs = Date.parse(latest.createdAt ?? latest.timestamp ?? "");
    const candidateMs = Date.parse(candidate.createdAt ?? candidate.timestamp ?? "");
    if (Number.isFinite(latestMs) && Number.isFinite(candidateMs)) {
      if (candidateMs >= latestMs) latest = candidate;
      continue;
    }
    latest = candidate;
  }
  return latest;
}

export function isAttemptOutdatedForHead(
  attemptCommitOid: string | undefined,
  attemptTimestamp: string | undefined,
  currentHeadOid: string | undefined,
  latestCommitTimestamp: string | undefined,
): boolean {
  const trimmedAttemptOid = attemptCommitOid?.trim();
  if (trimmedAttemptOid && currentHeadOid) {
    return trimmedAttemptOid !== currentHeadOid;
  }
  if (!trimmedAttemptOid && attemptTimestamp && latestCommitTimestamp) {
    const attemptMs = Date.parse(attemptTimestamp);
    const commitMs = Date.parse(latestCommitTimestamp);
    if (Number.isFinite(attemptMs) && Number.isFinite(commitMs)) {
      return commitMs > attemptMs;
    }
  }
  return false;
}

export function getActiveRecoveryBlock(
  pr: Pick<SapPullRequest, "state" | "recoveryBlock" | "pendingPublication">,
): SapPrRecoveryBlock | null {
  if (pr.state === "merged" || pr.state === "closed") return null;
  if (pr.recoveryBlock?.active === true) return pr.recoveryBlock;
  if (pr.pendingPublication === true) {
    return { active: true, reason: "pending_publication" };
  }
  if (
    pr.pendingPublication &&
    typeof pr.pendingPublication === "object" &&
    pr.pendingPublication.active === true
  ) {
    return pr.pendingPublication;
  }
  return null;
}

function isHistoricalMergedReport(
  pr: Pick<SapPullRequest, "state">,
  report: SapPrReconcileReport | undefined,
  currentHeadOid: string | undefined,
): boolean {
  if (!report || pr.state === "merged") return false;
  const reportOid = report.commitOid?.trim();
  const unknown = resolveStepCount(report.unknownSteps) ?? 0;
  return (
    report.outcome === "merged" &&
    unknown === 0 &&
    Boolean(reportOid) &&
    Boolean(currentHeadOid) &&
    reportOid !== currentHeadOid
  );
}

function hasPendingTransportCreateSignal(
  pr: Pick<
    SapPullRequest,
    "resolvedTransport" | "pendingTransportCreate" | "transportCreateAttemptedAt"
  >,
  effectiveMergeJob: SapPrMergeJob | undefined,
  effectiveActiveJob: SapBackgroundJob | undefined,
): boolean {
  if (pr.resolvedTransport?.trim()) return false;
  if (pr.pendingTransportCreate === true || Boolean(pr.transportCreateAttemptedAt?.trim())) {
    return true;
  }
  if (
    effectiveMergeJob?.pendingTransportCreate === true ||
    Boolean(effectiveMergeJob?.transportCreateAttemptedAt?.trim()) ||
    effectiveMergeJob?.phase?.trim().toLowerCase() === "creating_transport"
  ) {
    return true;
  }
  return effectiveActiveJob?.phase?.trim().toLowerCase() === "creating_transport";
}

function buildRecoveryBadges(
  kind: RecoveryKind,
  recordedCount: number,
  remainingCount: number,
  unknownCount: number,
  hasSafetyBlock: boolean,
): readonly RecoveryBadge[] {
  const badges: RecoveryBadge[] = [];
  if (kind === "transport_unresolved") {
    badges.push({
      id: "transport_unresolved",
      label: "Транспорт не подтверждён",
      tone: "warning",
    });
  } else if (kind === "cts_blocked") {
    badges.push({ id: "blocked", label: "Блокировка CTS", tone: "warning" });
  } else if (kind === "recovery_blocked") {
    badges.push({ id: "blocked", label: "Заблокировано до сверки", tone: "warning" });
  } else if (kind === "unknown_mutation" && unknownCount === 0) {
    badges.push({ id: "blocked", label: "Требуется сверка", tone: "warning" });
  }

  if (recordedCount > 0 || (hasSafetyBlock && (remainingCount > 0 || unknownCount > 0))) {
    badges.push({ id: "recorded", label: `Записано: ${recordedCount}`, tone: "info" });
  }
  if (remainingCount > 0 || (hasSafetyBlock && (recordedCount > 0 || unknownCount > 0))) {
    badges.push({ id: "remaining", label: `Осталось: ${remainingCount}`, tone: "muted" });
  }
  if (unknownCount > 0) {
    badges.push({ id: "unknown", label: `Неизвестно: ${unknownCount}`, tone: "warning" });
  }
  return badges;
}

function humanizeDetail(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (INTERNAL_RECOVERY_CODE_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function appendDetail(base: string, detail: string | undefined): string {
  if (!detail) return base;
  return base.includes(detail) ? base : `${base} ${detail}`;
}

export function deriveRecoveryPresentation(
  pr: SapPullRequest,
  activeJob?: SapBackgroundJob | null | undefined,
): RecoveryPresentation {
  const reconcileReport = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const activeRecoveryBlock = getActiveRecoveryBlock(pr);

  const latestCommit = selectLatestCommit(pr.commits);
  const currentHeadOid = (pr.headCommitOid ?? latestCommit?.oid)?.trim() || undefined;
  const latestCommitTimestamp = latestCommit?.createdAt ?? latestCommit?.timestamp;

  const historicalMerged = isHistoricalMergedReport(pr, reconcileReport, currentHeadOid);
  const safetyReconcile =
    pr.state === "merged" || pr.state === "closed" || historicalMerged
      ? undefined
      : reconcileReport;

  const effectiveReconcileReport =
    safetyReconcile &&
    !isAttemptOutdatedForHead(
      safetyReconcile.commitOid,
      safetyReconcile.checkedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? safetyReconcile
      : undefined;

  const effectiveMergeJob =
    mergeJob &&
    !isAttemptOutdatedForHead(
      mergeJob.commitOid,
      mergeJob.finishedAt ?? mergeJob.startedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? mergeJob
      : undefined;

  const effectiveActiveJob =
    activeJob &&
    activeJob.kind === "pr_merge" &&
    !isAttemptOutdatedForHead(
      activeJob.commitOid,
      activeJob.finishedAt ?? activeJob.updatedAt ?? activeJob.startedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? activeJob
      : undefined;

  const completedSteps =
    effectiveActiveJob?.completedSteps ?? effectiveMergeJob?.completedSteps ?? 0;
  const totalSteps = effectiveActiveJob?.totalSteps ?? effectiveMergeJob?.totalSteps ?? 0;

  const effectiveFailedActiveJob =
    effectiveActiveJob?.state === "failed" ? effectiveActiveJob : undefined;

  const recordedItems = resolveStepItems(safetyReconcile?.recordedSteps);
  const remainingItems = resolveStepItems(safetyReconcile?.remainingSteps);

  const reconcileRecorded = resolveStepCount(safetyReconcile?.recordedSteps);
  const blockRecorded = resolveStepCount(activeRecoveryBlock?.recordedSteps);
  const recordedCount = Math.max(
    reconcileRecorded ?? 0,
    blockRecorded ?? 0,
    reconcileRecorded === undefined && blockRecorded === undefined ? completedSteps : 0,
  );

  const reconcileUnknown = resolveStepCount(safetyReconcile?.unknownSteps);
  const blockUnknown = resolveStepCount(activeRecoveryBlock?.unknownSteps);
  const unknownCount = Math.max(reconcileUnknown ?? 0, blockUnknown ?? 0);

  const reconcileRemaining = resolveStepCount(safetyReconcile?.remainingSteps);
  const blockRemaining = resolveStepCount(activeRecoveryBlock?.remainingSteps);
  const remainingCount =
    reconcileRemaining !== undefined || blockRemaining !== undefined
      ? Math.max(reconcileRemaining ?? 0, blockRemaining ?? 0)
      : Math.max(0, totalSteps - recordedCount - unknownCount);

  if (
    pr.state === "merging" ||
    pr.state === "reconciling" ||
    pr.state === "merged" ||
    pr.state === "closed"
  ) {
    return {
      kind: "none",
      tone: pr.state === "closed" ? "muted" : "info",
      heading: "",
      description: "",
      badges: [],
      allowedActions: [],
      primaryAction: null,
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: false,
      hasSafetyBlock: false,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount,
      recordedItems,
      remainingItems,
      activeRecoveryBlock,
    };
  }

  const pendingTransportCreate = hasPendingTransportCreateSignal(
    pr,
    effectiveMergeJob,
    effectiveActiveJob,
  );
  const hasResolvedTransport = Boolean(pr.resolvedTransport?.trim());
  const isTransportUnresolved =
    pendingTransportCreate ||
    activeRecoveryBlock?.reason === "transport_unresolved" ||
    (!hasResolvedTransport &&
      (isTransportUnresolvedReason(safetyReconcile?.conflictReason) ||
        isTransportUnresolvedReason(activeRecoveryBlock?.errorCode) ||
        isTransportUnresolvedReason(effectiveMergeJob?.errorCode) ||
        isTransportUnresolvedReason(effectiveFailedActiveJob?.errorCode)));

  const ctsBlockFromReason =
    resolveCtsBlockKind(safetyReconcile?.conflictReason) ??
    resolveCtsBlockKind(activeRecoveryBlock?.errorCode) ??
    resolveCtsBlockKind(effectiveMergeJob?.errorCode) ??
    resolveCtsBlockKind(effectiveFailedActiveJob?.errorCode);
  const ctsBlockKind =
    activeRecoveryBlock?.reason === "cts_missing"
      ? "cts_missing"
      : activeRecoveryBlock?.reason === "cts_unknown"
        ? "cts_unknown"
        : ctsBlockFromReason;

  const hasUnknownSignal =
    unknownCount > 0 ||
    activeRecoveryBlock?.reason === "unknown_mutation" ||
    safetyReconcile?.outcome === "unknown" ||
    isReconcileUnknownReason(safetyReconcile?.conflictReason) ||
    isReconcileUnknownReason(activeRecoveryBlock?.errorCode) ||
    isReconcileUnknownReason(effectiveMergeJob?.errorCode) ||
    isReconcileUnknownReason(effectiveFailedActiveJob?.errorCode);

  const hasRecoveryRequiredSignal =
    isRecoveryRequiredReason(safetyReconcile?.conflictReason) ||
    isRecoveryRequiredReason(activeRecoveryBlock?.errorCode) ||
    isRecoveryRequiredReason(effectiveMergeJob?.errorCode) ||
    isRecoveryRequiredReason(effectiveFailedActiveJob?.errorCode);

  const safeDetail =
    humanizeDetail(safetyReconcile?.summary) ??
    humanizeDetail(activeRecoveryBlock?.summary) ??
    humanizeDetail(effectiveMergeJob?.errorMessage) ??
    humanizeDetail(effectiveFailedActiveJob?.errorMessage) ??
    humanizeDetail(safetyReconcile?.conflictReason);

  if (isTransportUnresolved) {
    return {
      kind: "transport_unresolved",
      tone: "warning",
      heading: "Не удалось подтвердить создание транспорта",
      description: appendDetail(
        "Повторное создание транспорта заблокировано до проверки состояния в SAP.",
        safeDetail,
      ),
      hint: TRANSPORT_UNRESOLVED_HINT,
      badges: buildRecoveryBadges(
        "transport_unresolved",
        recordedCount,
        remainingCount,
        unknownCount,
        true,
      ),
      allowedActions: ["reconcile", "accept_sap_state"],
      primaryAction: "reconcile",
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: true,
      hasSafetyBlock: true,
      isTransportUnresolved: true,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount,
      recordedItems,
      remainingItems,
      activeRecoveryBlock,
    };
  }

  if (hasUnknownSignal) {
    return {
      kind: "unknown_mutation",
      tone: "warning",
      heading: unknownCount > 0 ? "Исход части шагов неизвестен" : "Требуется сверка с SAP",
      description: appendDetail(
        "Автоматический повтор и продолжение заблокированы до доказательной проверки состояния в SAP.",
        safeDetail,
      ),
      badges: buildRecoveryBadges(
        "unknown_mutation",
        recordedCount,
        remainingCount,
        unknownCount,
        true,
      ),
      allowedActions: ["reconcile", "accept_sap_state"],
      primaryAction: "reconcile",
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: true,
      hasSafetyBlock: true,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount,
      recordedItems,
      remainingItems,
      activeRecoveryBlock,
    };
  }

  if (ctsBlockKind !== null) {
    return {
      kind: "cts_blocked",
      tone: "warning",
      heading:
        ctsBlockKind === "cts_missing"
          ? "Не подтверждено включение в транспорт CTS"
          : "Статус транспорта CTS неизвестен",
      description: appendDetail(
        "Публикация заблокирована до проверки записи в CTS/E071.",
        safeDetail,
      ),
      badges: buildRecoveryBadges("cts_blocked", recordedCount, remainingCount, unknownCount, true),
      allowedActions: ["reconcile", "accept_sap_state"],
      primaryAction: "reconcile",
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: true,
      hasSafetyBlock: true,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount,
      recordedItems,
      remainingItems,
      activeRecoveryBlock,
    };
  }

  if (activeRecoveryBlock !== null || hasRecoveryRequiredSignal) {
    const heading =
      activeRecoveryBlock?.reason === "reconcile_required" ||
      (!activeRecoveryBlock &&
        [
          safetyReconcile?.conflictReason,
          effectiveMergeJob?.errorCode,
          effectiveFailedActiveJob?.errorCode,
        ].some((raw) =>
          splitReasonCodes(raw).some((tok) => {
            const lower = tok.toLowerCase();
            return (
              lower === "reconcile_start_failed" ||
              lower.startsWith("reconcile_start_failed ") ||
              lower.startsWith("reconcile_start_failed:") ||
              lower === "reconcile_required" ||
              lower.startsWith("reconcile_required ") ||
              lower.startsWith("reconcile_required:")
            );
          }),
        ))
        ? "Требуется сверка с SAP"
        : activeRecoveryBlock?.reason === "conflict"
          ? "Конфликт публикации"
          : "Публикация заблокирована до сверки";
    return {
      kind: "recovery_blocked",
      tone: "warning",
      heading,
      description: appendDetail(
        "Обнаружена незавершённая публикация. Автоповтор и слепое продолжение скрыты до сверки с SAP.",
        safeDetail,
      ),
      badges: buildRecoveryBadges(
        "recovery_blocked",
        recordedCount,
        remainingCount,
        unknownCount,
        true,
      ),
      allowedActions: ["reconcile", "accept_sap_state"],
      primaryAction: "reconcile",
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: true,
      hasSafetyBlock: true,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount,
      recordedItems,
      remainingItems,
      activeRecoveryBlock,
    };
  }

  if (pr.state === "needs_attention") {
    const fatalUnsupported = hasFatalUnsupportedPrError(pr, activeJob);
    const reason = resolvePrAttentionReason(pr, activeJob);
    const preferAgentFix = isActivationOrCompileError(
      reason,
      mergeJob?.errorCode ?? activeJob?.errorCode,
    );

    if (fatalUnsupported) {
      return {
        kind: "fatal_unsupported",
        tone: "warning",
        heading: `Требует внимания: ${reason}`,
        description: reason,
        badges: buildRecoveryBadges("fatal_unsupported", recordedCount, remainingCount, 0, false),
        allowedActions: ["fix_with_agent", "accept_sap_state", "reconcile"],
        primaryAction: "fix_with_agent",
        reconcileLabel: "Перепроверить SAP",
        canResume: false,
        canAutoRetry: false,
        requiresReconcile: true,
        hasSafetyBlock: false,
        isTransportUnresolved: false,
        isSapUnavailableOpenRetry: false,
        recordedCount,
        remainingCount,
        unknownCount: 0,
        recordedItems,
        remainingItems,
        activeRecoveryBlock: null,
      };
    }

    if (safetyReconcile?.outcome === "conflict") {
      return {
        kind: "conflict",
        tone: "warning",
        heading: `Требует внимания: ${reason}`,
        description: appendDetail(
          "Обнаружен конфликт состояния в SAP. Продолжение остатка скрыто до сверки.",
          safeDetail,
        ),
        badges: buildRecoveryBadges("conflict", recordedCount, remainingCount, 0, false),
        allowedActions: ["reconcile", "fix_with_agent", "accept_sap_state"],
        primaryAction: "reconcile",
        reconcileLabel: "Сверить с SAP",
        canResume: false,
        canAutoRetry: false,
        requiresReconcile: true,
        hasSafetyBlock: false,
        isTransportUnresolved: false,
        isSapUnavailableOpenRetry: false,
        recordedCount,
        remainingCount,
        unknownCount: 0,
        recordedItems,
        remainingItems,
        activeRecoveryBlock: null,
      };
    }

    const canResume = remainingCount > 0;
    const allowedActions: RecoveryActionId[] = preferAgentFix
      ? canResume
        ? ["fix_with_agent", "resume", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"]
      : canResume
        ? ["resume", "fix_with_agent", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"];

    return {
      kind: "partial_write",
      tone: "warning",
      heading: `Требует внимания: ${reason}`,
      description: reason,
      badges: buildRecoveryBadges("partial_write", recordedCount, remainingCount, 0, false),
      allowedActions,
      primaryAction: preferAgentFix ? "fix_with_agent" : canResume ? "resume" : "fix_with_agent",
      reconcileLabel:
        remainingCount === 0 && recordedCount === 0 ? "Сверить с SAP" : "Перепроверить SAP",
      canResume,
      canAutoRetry: false,
      requiresReconcile: remainingCount === 0,
      hasSafetyBlock: false,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount: 0,
      recordedItems,
      remainingItems,
      activeRecoveryBlock: null,
    };
  }

  // pr.state === "open" without safety blocks: check safe zero-mutation retry state.
  const effectiveRecordedCount = resolveStepCount(effectiveReconcileReport?.recordedSteps) ?? 0;
  const preflightEtagCheck = (pr.checks ?? []).find(isPreflightEtagCheck);
  const isPreflightEtagForeignLock = isPreflightEtagForeignLockFailure(preflightEtagCheck);
  const isForeignLockOpenRetry =
    pr.reasons?.foreignLock === true ||
    pr.reasons?.lockedByOtherTransport === true ||
    isForeignLockSignal(pr.reasons?.blockedReason) ||
    isPreflightEtagForeignLock ||
    hasForeignLockInDetails(effectiveReconcileReport?.details) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage)));

  const isSuppressedOpenRetry =
    isForeignLockOpenRetry ||
    isOpenRetrySuppressedFailure(effectiveMergeJob?.errorCode, effectiveMergeJob?.errorMessage) ||
    isOpenRetrySuppressedFailure(
      effectiveFailedActiveJob?.errorCode,
      effectiveFailedActiveJob?.errorMessage,
    ) ||
    isOpenRetrySuppressedFailure(
      effectiveReconcileReport?.conflictReason,
      effectiveReconcileReport?.summary,
    );

  const hasZeroMutationOpenRetry =
    !isSuppressedOpenRetry &&
    ((effectiveReconcileReport &&
      effectiveRecordedCount === 0 &&
      Boolean(
        effectiveReconcileReport.conflictReason ||
        effectiveReconcileReport.summary ||
        effectiveReconcileReport.outcome === "zero_mutations" ||
        effectiveReconcileReport.outcome === "reverted_to_open",
      )) ||
      (effectiveMergeJob?.state === "failed" && (effectiveMergeJob.completedSteps ?? 0) === 0) ||
      (effectiveFailedActiveJob !== undefined && effectiveFailedActiveJob.completedSteps === 0));

  if (!hasZeroMutationOpenRetry) {
    return {
      kind: "none",
      tone: "muted",
      heading: "",
      description: "",
      badges: [],
      allowedActions: [],
      primaryAction: null,
      reconcileLabel: "Сверить с SAP",
      canResume: false,
      canAutoRetry: false,
      requiresReconcile: false,
      hasSafetyBlock: false,
      isTransportUnresolved: false,
      isSapUnavailableOpenRetry: false,
      recordedCount,
      remainingCount,
      unknownCount: 0,
      recordedItems,
      remainingItems,
      activeRecoveryBlock: null,
    };
  }

  const combinedRetryErrorText = [
    effectiveMergeJob?.errorCode,
    effectiveMergeJob?.errorMessage,
    effectiveFailedActiveJob?.errorCode,
    effectiveFailedActiveJob?.errorMessage,
    effectiveReconcileReport?.conflictReason,
    effectiveReconcileReport?.summary,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const hasDomainNonNetworkError = DOMAIN_NON_NETWORK_ERROR_CODE.test(combinedRetryErrorText);
  const hasExplicitNonNetworkError =
    combinedRetryErrorText.length > 0 && !SAP_UNAVAILABLE_PATTERN.test(combinedRetryErrorText);
  const isSapUnavailableOpenRetry =
    !hasDomainNonNetworkError &&
    (SAP_UNAVAILABLE_PATTERN.test(combinedRetryErrorText) ||
      ((effectiveReconcileReport?.outcome === "zero_mutations" ||
        effectiveReconcileReport?.outcome === "reverted_to_open") &&
        !hasExplicitNonNetworkError));
  const openRetryFailureDetail =
    effectiveMergeJob?.errorMessage ||
    effectiveFailedActiveJob?.errorMessage ||
    effectiveReconcileReport?.conflictReason ||
    effectiveMergeJob?.errorCode ||
    effectiveFailedActiveJob?.errorCode ||
    effectiveReconcileReport?.summary ||
    "обнаружено расхождение при публикации";

  const retryAttempt = activeJob?.resumeAttempt ?? effectiveMergeJob?.resumeAttempt;
  const retryMaxAttempts = activeJob?.maxResumeAttempts ?? effectiveMergeJob?.maxResumeAttempts;
  const attemptSuffix =
    retryAttempt && retryMaxAttempts ? ` (попытки ${retryAttempt}/${retryMaxAttempts})` : "";

  return {
    kind: "zero_mutation_retry",
    tone: "muted",
    heading: pr.blockedByPostAtc
      ? `Публикация заблокирована ATC${attemptSuffix}`
      : isSapUnavailableOpenRetry
        ? `SAP недоступен${attemptSuffix}`
        : `Публикация не выполнена${attemptSuffix}`,
    description: pr.blockedByPostAtc
      ? ""
      : isSapUnavailableOpenRetry
        ? "В SAP ничего не записано. Можно безопасно повторить публикацию."
        : openRetryFailureDetail,
    badges: [],
    allowedActions: [],
    primaryAction: null,
    reconcileLabel: "Сверить с SAP",
    canResume: false,
    canAutoRetry: isSapUnavailableOpenRetry && !pr.blockedByPostAtc,
    requiresReconcile: false,
    hasSafetyBlock: false,
    isTransportUnresolved: false,
    isSapUnavailableOpenRetry,
    recordedCount,
    remainingCount,
    unknownCount: 0,
    recordedItems,
    remainingItems,
    activeRecoveryBlock: null,
  };
}
