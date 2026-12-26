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

const SAP_UNAVAILABLE_RE =
  /\b(timeout|timed out|connection refused|econnrefused|etimedout|enotfound|econnreset|http\s*50[234]|unavailable|sap_unavailable|bridge_unavailable|network_error|offline|failed to fetch)\b|обрыв связи/i;
const DOMAIN_NON_NETWORK_RE =
  /\b(THREAD_REQUIRED|PROFILE_NOT_FOUND|PREFLIGHT_FAILED|SYNTAX_CHECK_FAILED|VALIDATION_FAILED|ACTIVATION_FAILED|OPERATION_UNSUPPORTED|LANDSCAPE_WRITE_FORBIDDEN|FORBIDDEN|UNAUTHORIZED)\b/i;
const INTERNAL_CODE_RE =
  /^(transport_lookup_failed|ambiguous_created_transport|transport_adopt_failed|transport_create_outcome_unknown|transport_unresolved|reconcile_unknown|reconcile_start_failed|cts_missing|cts_unknown|cts_unverified|sap_pr_pending_publication|unknown_mutation|partial_write|reconcile_required|pending_publication)$/i;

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
const CTS_MISSING_CODES = ["cts_missing", "cts_transport_mismatch"] as const;
const CTS_UNKNOWN_CODES = [
  "cts_unknown",
  "cts_transport_unverified",
  "cts_transport_missing",
  "cts_not_required_rejected",
  "cts_unverified",
] as const;

export const resolveStepCount = (
  value: SapPrReconcileReport["recordedSteps"] | number | null | undefined,
): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : Array.isArray(value)
      ? value.length
      : undefined;

export const resolveStepItems = (
  value: SapPrReconcileReport["recordedSteps"] | null | undefined,
): readonly Readonly<Record<string, unknown>>[] => (Array.isArray(value) ? value : []);

const tokensOf = (raw: string | undefined): readonly string[] =>
  raw
    ? raw
        .split(";")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
    : [];

const matchesPrefix = (token: string, codes: readonly string[]): boolean =>
  codes.some((c) => token === c || token.startsWith(`${c} `) || token.startsWith(`${c}:`));

export const isTransportUnresolvedReason = (raw: string | undefined): boolean =>
  tokensOf(raw).some((t) => TRANSPORT_UNRESOLVED_CODES.has(t));

export const isReconcileUnknownReason = (raw: string | undefined): boolean =>
  tokensOf(raw).includes("reconcile_unknown");

export const isRecoveryRequiredReason = (raw: string | undefined): boolean =>
  tokensOf(raw).some((t) => matchesPrefix(t, RECOVERY_REQUIRED_CODES));

export function resolveCtsBlockKind(raw: string | undefined): "cts_missing" | "cts_unknown" | null {
  for (const t of tokensOf(raw)) {
    if (matchesPrefix(t, CTS_MISSING_CODES)) return "cts_missing";
    if (matchesPrefix(t, CTS_UNKNOWN_CODES)) return "cts_unknown";
  }
  return null;
}

const isSuppressedOpenError = (code: string | undefined, msg: string | undefined) =>
  isStaleSourceError(code, msg) || isForeignLockSignal(code) || isForeignLockSignal(msg);

function selectLatestCommit(commits: SapPullRequest["commits"]) {
  return commits.reduce<SapPullRequest["commits"][number] | undefined>((latest, cur) => {
    if (!latest) return cur;
    if (typeof latest.seq === "number" && typeof cur.seq === "number")
      return cur.seq >= latest.seq ? cur : latest;
    const lMs = Date.parse(latest.createdAt ?? latest.timestamp ?? "");
    const cMs = Date.parse(cur.createdAt ?? cur.timestamp ?? "");
    if (Number.isFinite(lMs) && Number.isFinite(cMs)) return cMs >= lMs ? cur : latest;
    return cur;
  }, undefined);
}

export function isAttemptOutdatedForHead(
  attemptCommitOid: string | undefined,
  attemptTimestamp: string | undefined,
  currentHeadOid: string | undefined,
  latestCommitTimestamp: string | undefined,
): boolean {
  const oid = attemptCommitOid?.trim();
  if (oid && currentHeadOid) return oid !== currentHeadOid;
  if (!oid && attemptTimestamp && latestCommitTimestamp) {
    const aMs = Date.parse(attemptTimestamp);
    const cMs = Date.parse(latestCommitTimestamp);
    if (Number.isFinite(aMs) && Number.isFinite(cMs)) return cMs > aMs;
  }
  return false;
}

export function getActiveRecoveryBlock(
  pr: Pick<SapPullRequest, "state" | "recoveryBlock" | "pendingPublication">,
): SapPrRecoveryBlock | null {
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "checkpoint_pending")
    return null;
  if (pr.recoveryBlock?.active === true) return pr.recoveryBlock;
  if (pr.pendingPublication === true) return { active: true, reason: "pending_publication" };
  if (
    pr.pendingPublication &&
    typeof pr.pendingPublication === "object" &&
    pr.pendingPublication.active === true
  ) {
    return pr.pendingPublication;
  }
  return null;
}

function buildBadges(
  kind: RecoveryKind,
  recorded: number,
  remaining: number,
  unknown: number,
  safety: boolean,
): readonly RecoveryBadge[] {
  const badges: RecoveryBadge[] = [];
  if (kind === "transport_unresolved")
    badges.push({ id: "transport_unresolved", label: "Транспорт не подтверждён", tone: "warning" });
  else if (kind === "cts_blocked")
    badges.push({ id: "blocked", label: "Блокировка CTS", tone: "warning" });
  else if (kind === "recovery_blocked")
    badges.push({ id: "blocked", label: "Заблокировано до сверки", tone: "warning" });
  else if (kind === "unknown_mutation" && unknown === 0)
    badges.push({ id: "blocked", label: "Требуется сверка", tone: "warning" });

  if (recorded > 0 || (safety && (remaining > 0 || unknown > 0))) {
    badges.push({ id: "recorded", label: `Записано: ${recorded}`, tone: "info" });
  }
  if (remaining > 0 || (safety && (recorded > 0 || unknown > 0))) {
    badges.push({ id: "remaining", label: `Осталось: ${remaining}`, tone: "muted" });
  }
  if (unknown > 0) badges.push({ id: "unknown", label: `Неизвестно: ${unknown}`, tone: "warning" });
  return badges;
}

const humanDetail = (raw: string | undefined): string | undefined => {
  const t = raw?.trim();
  return t && !INTERNAL_CODE_RE.test(t) ? t : undefined;
};

const withDetail = (base: string, detail: string | undefined): string =>
  detail && !base.includes(detail) ? `${base} ${detail}` : base;

const hasPendingTransportCreate = (
  pr: Pick<
    SapPullRequest,
    "resolvedTransport" | "pendingTransportCreate" | "transportCreateAttemptedAt"
  >,
  mj: SapPrMergeJob | undefined,
  aj: SapBackgroundJob | undefined,
): boolean =>
  !pr.resolvedTransport?.trim() &&
  (pr.pendingTransportCreate === true ||
    Boolean(pr.transportCreateAttemptedAt?.trim()) ||
    mj?.pendingTransportCreate === true ||
    Boolean(mj?.transportCreateAttemptedAt?.trim()) ||
    mj?.phase?.trim().toLowerCase() === "creating_transport" ||
    aj?.phase?.trim().toLowerCase() === "creating_transport");

export function deriveRecoveryPresentation(
  pr: SapPullRequest,
  activeJob?: SapBackgroundJob | null | undefined,
): RecoveryPresentation {
  const reconcileReport = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const activeRecoveryBlock = getActiveRecoveryBlock(pr);

  const latestCommit = selectLatestCommit(pr.commits);
  const headOid = (pr.headCommitOid ?? latestCommit?.oid)?.trim() || undefined;
  const headTs = latestCommit?.createdAt ?? latestCommit?.timestamp;

  const historicalMerged =
    Boolean(reconcileReport) &&
    pr.state !== "merged" &&
    reconcileReport!.outcome === "merged" &&
    (resolveStepCount(reconcileReport!.unknownSteps) ?? 0) === 0 &&
    Boolean(reconcileReport!.commitOid?.trim()) &&
    Boolean(headOid) &&
    reconcileReport!.commitOid!.trim() !== headOid;

  const safetyReconcile =
    pr.state === "merged" || pr.state === "closed" || historicalMerged
      ? undefined
      : reconcileReport;
  const effReconcile =
    safetyReconcile &&
    !isAttemptOutdatedForHead(safetyReconcile.commitOid, safetyReconcile.checkedAt, headOid, headTs)
      ? safetyReconcile
      : undefined;
  const effMergeJob =
    mergeJob &&
    !isAttemptOutdatedForHead(
      mergeJob.commitOid,
      mergeJob.finishedAt ?? mergeJob.startedAt,
      headOid,
      headTs,
    )
      ? mergeJob
      : undefined;
  const effActiveJob =
    activeJob?.kind === "pr_merge" &&
    !isAttemptOutdatedForHead(
      activeJob.commitOid,
      activeJob.finishedAt ?? activeJob.updatedAt ?? activeJob.startedAt,
      headOid,
      headTs,
    )
      ? activeJob
      : undefined;
  const effFailedJob = effActiveJob?.state === "failed" ? effActiveJob : undefined;

  const completedSteps = effActiveJob?.completedSteps ?? effMergeJob?.completedSteps ?? 0;
  const totalSteps = effActiveJob?.totalSteps ?? effMergeJob?.totalSteps ?? 0;
  const recordedItems = resolveStepItems(safetyReconcile?.recordedSteps);
  const remainingItems = resolveStepItems(safetyReconcile?.remainingSteps);

  const recRec = resolveStepCount(safetyReconcile?.recordedSteps);
  const blkRec = resolveStepCount(activeRecoveryBlock?.recordedSteps);
  const recordedCount = Math.max(
    recRec ?? 0,
    blkRec ?? 0,
    recRec === undefined && blkRec === undefined ? completedSteps : 0,
  );
  const unknownCount = Math.max(
    resolveStepCount(safetyReconcile?.unknownSteps) ?? 0,
    resolveStepCount(activeRecoveryBlock?.unknownSteps) ?? 0,
  );
  const recRem = resolveStepCount(safetyReconcile?.remainingSteps);
  const blkRem = resolveStepCount(activeRecoveryBlock?.remainingSteps);
  const remainingCount =
    recRem !== undefined || blkRem !== undefined
      ? Math.max(recRem ?? 0, blkRem ?? 0)
      : Math.max(0, totalSteps - recordedCount - unknownCount);

  const make = (over: Partial<RecoveryPresentation>): RecoveryPresentation => ({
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
    unknownCount,
    recordedItems,
    remainingItems,
    activeRecoveryBlock,
    ...over,
  });

  if (
    pr.state === "merging" ||
    pr.state === "reconciling" ||
    pr.state === "checkpoint_pending" ||
    pr.state === "merged" ||
    pr.state === "closed"
  ) {
    return make({ tone: pr.state === "closed" ? "muted" : "info" });
  }

  const codes = [
    safetyReconcile?.conflictReason,
    activeRecoveryBlock?.errorCode,
    effMergeJob?.errorCode,
    effFailedJob?.errorCode,
  ];
  const safeDetail =
    humanDetail(safetyReconcile?.summary) ??
    humanDetail(activeRecoveryBlock?.summary) ??
    humanDetail(effMergeJob?.errorMessage) ??
    humanDetail(effFailedJob?.errorMessage) ??
    humanDetail(safetyReconcile?.conflictReason);

  const safetyBlock = (
    kind: RecoveryKind,
    heading: string,
    desc: string,
    extra?: Partial<RecoveryPresentation>,
  ) =>
    make({
      kind,
      tone: "warning",
      heading,
      description: withDetail(desc, safeDetail),
      badges: buildBadges(kind, recordedCount, remainingCount, unknownCount, true),
      allowedActions: ["reconcile", "accept_sap_state"],
      primaryAction: "reconcile",
      requiresReconcile: true,
      hasSafetyBlock: true,
      ...extra,
    });

  if (
    hasPendingTransportCreate(pr, effMergeJob, effActiveJob) ||
    activeRecoveryBlock?.reason === "transport_unresolved" ||
    (!pr.resolvedTransport?.trim() && codes.some(isTransportUnresolvedReason))
  ) {
    return safetyBlock(
      "transport_unresolved",
      "Не удалось подтвердить создание транспорта",
      "Повторное создание транспорта заблокировано до проверки состояния в SAP.",
      { hint: TRANSPORT_UNRESOLVED_HINT, isTransportUnresolved: true },
    );
  }

  if (
    unknownCount > 0 ||
    activeRecoveryBlock?.reason === "unknown_mutation" ||
    safetyReconcile?.outcome === "unknown" ||
    codes.some(isReconcileUnknownReason)
  ) {
    return safetyBlock(
      "unknown_mutation",
      unknownCount > 0 ? "Исход части шагов неизвестен" : "Требуется сверка с SAP",
      "Автоматический повтор и продолжение заблокированы до доказательной проверки состояния в SAP.",
    );
  }

  const ctsKind =
    activeRecoveryBlock?.reason === "cts_missing" || activeRecoveryBlock?.reason === "cts_unknown"
      ? activeRecoveryBlock.reason
      : codes.reduce<"cts_missing" | "cts_unknown" | null>(
          (acc, c) => acc ?? resolveCtsBlockKind(c),
          null,
        );
  if (ctsKind) {
    return safetyBlock(
      "cts_blocked",
      ctsKind === "cts_missing"
        ? "Не подтверждено включение в транспорт CTS"
        : "Статус транспорта CTS неизвестен",
      "Публикация заблокирована до проверки записи в CTS/E071.",
    );
  }

  if (activeRecoveryBlock !== null || codes.some(isRecoveryRequiredReason)) {
    const isReq =
      activeRecoveryBlock?.reason === "reconcile_required" ||
      (!activeRecoveryBlock &&
        [safetyReconcile?.conflictReason, effMergeJob?.errorCode, effFailedJob?.errorCode].some(
          (r) =>
            tokensOf(r).some((t) =>
              matchesPrefix(t, ["reconcile_start_failed", "reconcile_required"]),
            ),
        ));
    const heading = isReq
      ? "Требуется сверка с SAP"
      : activeRecoveryBlock?.reason === "conflict"
        ? "Конфликт публикации"
        : "Публикация заблокирована до сверки";
    return safetyBlock(
      "recovery_blocked",
      heading,
      "Обнаружена незавершённая публикация. Автоповтор и слепое продолжение скрыты до сверки с SAP.",
    );
  }

  if (pr.state === "needs_attention") {
    const reason = resolvePrAttentionReason(pr, activeJob);
    const attentionBase = {
      tone: "warning" as const,
      heading: `Требует внимания: ${reason}`,
      unknownCount: 0,
      activeRecoveryBlock: null,
    };
    if (hasFatalUnsupportedPrError(pr, activeJob)) {
      return make({
        ...attentionBase,
        kind: "fatal_unsupported",
        description: reason,
        badges: buildBadges("fatal_unsupported", recordedCount, remainingCount, 0, false),
        allowedActions: ["fix_with_agent", "accept_sap_state", "reconcile"],
        primaryAction: "fix_with_agent",
        reconcileLabel: "Перепроверить SAP",
        requiresReconcile: true,
      });
    }
    if (safetyReconcile?.outcome === "conflict") {
      return make({
        ...attentionBase,
        kind: "conflict",
        description: withDetail(
          "Обнаружен конфликт состояния в SAP. Продолжение остатка скрыто до сверки.",
          safeDetail,
        ),
        badges: buildBadges("conflict", recordedCount, remainingCount, 0, false),
        allowedActions: ["reconcile", "fix_with_agent", "accept_sap_state"],
        primaryAction: "reconcile",
        requiresReconcile: true,
      });
    }
    const canResume = remainingCount > 0;
    const preferAgentFix = /активац|компиляц|синтакс|syntax|activat|compil/.test(
      `${mergeJob?.errorCode ?? activeJob?.errorCode ?? ""} ${reason}`.toLowerCase(),
    );
    const allowedActions: RecoveryActionId[] = preferAgentFix
      ? canResume
        ? ["fix_with_agent", "resume", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"]
      : canResume
        ? ["resume", "fix_with_agent", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"];
    return make({
      ...attentionBase,
      kind: "partial_write",
      description: reason,
      badges: buildBadges("partial_write", recordedCount, remainingCount, 0, false),
      allowedActions,
      primaryAction: preferAgentFix ? "fix_with_agent" : canResume ? "resume" : "fix_with_agent",
      reconcileLabel:
        remainingCount === 0 && recordedCount === 0 ? "Сверить с SAP" : "Перепроверить SAP",
      canResume,
      requiresReconcile: remainingCount === 0,
    });
  }

  // pr.state === "open" without safety blocks: check safe zero-mutation retry state.
  const suppressed =
    hasForeignLockInDetails(pr.reasons) ||
    isPreflightEtagForeignLockFailure((pr.checks ?? []).find(isPreflightEtagCheck)) ||
    hasForeignLockInDetails(effReconcile?.details) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage))) ||
    isSuppressedOpenError(effMergeJob?.errorCode, effMergeJob?.errorMessage) ||
    isSuppressedOpenError(effFailedJob?.errorCode, effFailedJob?.errorMessage) ||
    isSuppressedOpenError(effReconcile?.conflictReason, effReconcile?.summary);

  const zeroMutationRetry =
    !suppressed &&
    ((effReconcile &&
      (resolveStepCount(effReconcile.recordedSteps) ?? 0) === 0 &&
      Boolean(
        effReconcile.conflictReason ||
        effReconcile.summary ||
        effReconcile.outcome === "zero_mutations" ||
        effReconcile.outcome === "reverted_to_open",
      )) ||
      (effMergeJob?.state === "failed" && (effMergeJob.completedSteps ?? 0) === 0) ||
      (effFailedJob !== undefined && effFailedJob.completedSteps === 0));

  if (!zeroMutationRetry) return make({ unknownCount: 0, activeRecoveryBlock: null });

  const combined = [
    effMergeJob?.errorCode,
    effMergeJob?.errorMessage,
    effFailedJob?.errorCode,
    effFailedJob?.errorMessage,
    effReconcile?.conflictReason,
    effReconcile?.summary,
  ]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");

  const isSapUnavailableOpenRetry =
    !DOMAIN_NON_NETWORK_RE.test(combined) &&
    (SAP_UNAVAILABLE_RE.test(combined) ||
      ((effReconcile?.outcome === "zero_mutations" ||
        effReconcile?.outcome === "reverted_to_open") &&
        !(combined.length > 0 && !SAP_UNAVAILABLE_RE.test(combined))));

  const detail =
    effMergeJob?.errorMessage ||
    effFailedJob?.errorMessage ||
    effReconcile?.conflictReason ||
    effMergeJob?.errorCode ||
    effFailedJob?.errorCode ||
    effReconcile?.summary ||
    "обнаружено расхождение при публикации";

  const attempt = activeJob?.resumeAttempt ?? effMergeJob?.resumeAttempt;
  const maxAttempts = activeJob?.maxResumeAttempts ?? effMergeJob?.maxResumeAttempts;
  const suffix = attempt && maxAttempts ? ` (попытки ${attempt}/${maxAttempts})` : "";

  return make({
    kind: "zero_mutation_retry",
    heading: pr.blockedByPostAtc
      ? `Публикация заблокирована ATC${suffix}`
      : isSapUnavailableOpenRetry
        ? `SAP недоступен${suffix}`
        : `Публикация не выполнена${suffix}`,
    description: pr.blockedByPostAtc
      ? ""
      : isSapUnavailableOpenRetry
        ? "В SAP ничего не записано. Можно безопасно повторить публикацию."
        : detail,
    canAutoRetry: isSapUnavailableOpenRetry && !pr.blockedByPostAtc,
    isSapUnavailableOpenRetry,
    unknownCount: 0,
    activeRecoveryBlock: null,
  });
}
