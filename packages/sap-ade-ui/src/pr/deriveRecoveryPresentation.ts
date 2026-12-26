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

const SAP_UNAVAIL_RE =
  /\b(timeout|timed out|connection refused|econnrefused|etimedout|enotfound|econnreset|http\s*50[234]|unavailable|sap_unavailable|bridge_unavailable|network_error|offline|failed to fetch)\b|обрыв связи/i;
const DOMAIN_ERR_RE =
  /\b(THREAD_REQUIRED|PROFILE_NOT_FOUND|PREFLIGHT_FAILED|SYNTAX_CHECK_FAILED|VALIDATION_FAILED|ACTIVATION_FAILED|OPERATION_UNSUPPORTED|LANDSCAPE_WRITE_FORBIDDEN|FORBIDDEN|UNAUTHORIZED)\b/i;
const INTERNAL_CODE_RE =
  /^(transport_lookup_failed|ambiguous_created_transport|transport_adopt_failed|transport_create_outcome_unknown|transport_unresolved|reconcile_unknown|reconcile_start_failed|cts_missing|cts_unknown|cts_unverified|sap_pr_pending_publication|unknown_mutation|partial_write|reconcile_required|pending_publication)$/i;

const TR_UNRES = new Set(
  "transport_lookup_failed ambiguous_created_transport transport_adopt_failed transport_create_outcome_unknown transport_unresolved".split(
    " ",
  ),
);
const REC_REQ = [
  "reconcile_start_failed",
  "reconcile_required",
  "sap_pr_pending_publication",
] as const;
const CTS_MISS = ["cts_missing", "cts_transport_mismatch"] as const;
const CTS_UNK = [
  "cts_unknown",
  "cts_transport_unverified",
  "cts_transport_missing",
  "cts_not_required_rejected",
  "cts_unverified",
] as const;

export const resolveStepCount = (
  v: SapPrReconcileReport["recordedSteps"] | number | null | undefined,
): number | undefined =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.trunc(v))
    : Array.isArray(v)
      ? v.length
      : undefined;
export const resolveStepItems = (
  v: SapPrReconcileReport["recordedSteps"] | null | undefined,
): readonly Readonly<Record<string, unknown>>[] => (Array.isArray(v) ? v : []);

const tokensOf = (raw: string | undefined): readonly string[] =>
  raw
    ? raw
        .split(";")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
    : [];
const matchPfx = (t: string, codes: readonly string[]) =>
  codes.some((c) => t === c || t.startsWith(`${c} `) || t.startsWith(`${c}:`));

export const isTransportUnresolvedReason = (raw: string | undefined) =>
  tokensOf(raw).some((t) => TR_UNRES.has(t));
export const isReconcileUnknownReason = (raw: string | undefined) =>
  tokensOf(raw).includes("reconcile_unknown");
export const isRecoveryRequiredReason = (raw: string | undefined) =>
  tokensOf(raw).some((t) => matchPfx(t, REC_REQ));
export const resolveCtsBlockKind = (
  raw: string | undefined,
): "cts_missing" | "cts_unknown" | null => {
  for (const t of tokensOf(raw)) {
    if (matchPfx(t, CTS_MISS)) return "cts_missing";
    if (matchPfx(t, CTS_UNK)) return "cts_unknown";
  }
  return null;
};

const isSuppressedOpenError = (code?: string, msg?: string) =>
  isStaleSourceError(code, msg) || isForeignLockSignal(code) || isForeignLockSignal(msg);

const selectLatestCommit = (commits: SapPullRequest["commits"]) =>
  commits.reduce<SapPullRequest["commits"][number] | undefined>((lat, cur) => {
    if (!lat) return cur;
    if (typeof lat.seq === "number" && typeof cur.seq === "number")
      return cur.seq >= lat.seq ? cur : lat;
    const [lMs, cMs] = [
      Date.parse(lat.createdAt ?? lat.timestamp ?? ""),
      Date.parse(cur.createdAt ?? cur.timestamp ?? ""),
    ];
    return Number.isFinite(lMs) && Number.isFinite(cMs) ? (cMs >= lMs ? cur : lat) : cur;
  }, undefined);

export function isAttemptOutdatedForHead(
  oid?: string,
  ts?: string,
  headOid?: string,
  headTs?: string,
): boolean {
  const o = oid?.trim();
  if (o && headOid) return o !== headOid;
  if (!o && ts && headTs) {
    const [aMs, cMs] = [Date.parse(ts), Date.parse(headTs)];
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
  return pr.pendingPublication &&
    typeof pr.pendingPublication === "object" &&
    pr.pendingPublication.active === true
    ? pr.pendingPublication
    : null;
}

function buildBadges(
  kind: RecoveryKind,
  rec: number,
  rem: number,
  unk: number,
  safety: boolean,
): readonly RecoveryBadge[] {
  const out: RecoveryBadge[] = [];
  if (kind === "transport_unresolved")
    out.push({ id: "transport_unresolved", label: "Транспорт не подтверждён", tone: "warning" });
  else if (kind === "cts_blocked")
    out.push({ id: "blocked", label: "Блокировка CTS", tone: "warning" });
  else if (kind === "recovery_blocked")
    out.push({ id: "blocked", label: "Заблокировано до сверки", tone: "warning" });
  else if (kind === "unknown_mutation" && unk === 0)
    out.push({ id: "blocked", label: "Требуется сверка", tone: "warning" });
  if (rec > 0 || (safety && (rem > 0 || unk > 0)))
    out.push({ id: "recorded", label: `Записано: ${rec}`, tone: "info" });
  if (rem > 0 || (safety && (rec > 0 || unk > 0)))
    out.push({ id: "remaining", label: `Осталось: ${rem}`, tone: "muted" });
  if (unk > 0) out.push({ id: "unknown", label: `Неизвестно: ${unk}`, tone: "warning" });
  return out;
}

const humanDetail = (raw?: string) =>
  raw?.trim() && !INTERNAL_CODE_RE.test(raw.trim()) ? raw.trim() : undefined;
const withDetail = (base: string, d?: string) => (d && !base.includes(d) ? `${base} ${d}` : base);
const hasPendingTrCreate = (
  pr: Pick<
    SapPullRequest,
    "resolvedTransport" | "pendingTransportCreate" | "transportCreateAttemptedAt"
  >,
  mj?: SapPrMergeJob,
  aj?: SapBackgroundJob,
) =>
  !pr.resolvedTransport?.trim() &&
  (pr.pendingTransportCreate === true ||
    Boolean(pr.transportCreateAttemptedAt?.trim()) ||
    mj?.pendingTransportCreate === true ||
    Boolean(mj?.transportCreateAttemptedAt?.trim()) ||
    mj?.phase?.trim().toLowerCase() === "creating_transport" ||
    aj?.phase?.trim().toLowerCase() === "creating_transport");

export function deriveRecoveryPresentation(
  pr: SapPullRequest,
  activeJob?: SapBackgroundJob | null,
): RecoveryPresentation {
  const rep = pr.reconcileReport ?? pr.lastReconcile;
  const mj = pr.mergeJob ?? pr.lastMergeJob;
  const blk = getActiveRecoveryBlock(pr);
  const latest = selectLatestCommit(pr.commits);
  const headOid = (pr.headCommitOid ?? latest?.oid)?.trim() || undefined;
  const headTs = latest?.createdAt ?? latest?.timestamp;

  const histMerged =
    Boolean(rep) &&
    pr.state !== "merged" &&
    rep!.outcome === "merged" &&
    (resolveStepCount(rep!.unknownSteps) ?? 0) === 0 &&
    Boolean(rep!.commitOid?.trim()) &&
    Boolean(headOid) &&
    rep!.commitOid!.trim() !== headOid;

  const safeRep = pr.state === "merged" || pr.state === "closed" || histMerged ? undefined : rep;
  const effRep =
    safeRep && !isAttemptOutdatedForHead(safeRep.commitOid, safeRep.checkedAt, headOid, headTs)
      ? safeRep
      : undefined;
  const effMj =
    mj && !isAttemptOutdatedForHead(mj.commitOid, mj.finishedAt ?? mj.startedAt, headOid, headTs)
      ? mj
      : undefined;
  const effAj =
    activeJob?.kind === "pr_merge" &&
    !isAttemptOutdatedForHead(
      activeJob.commitOid,
      activeJob.finishedAt ?? activeJob.updatedAt ?? activeJob.startedAt,
      headOid,
      headTs,
    )
      ? activeJob
      : undefined;
  const effFail = effAj?.state === "failed" ? effAj : undefined;

  const completed = effAj?.completedSteps ?? effMj?.completedSteps ?? 0;
  const total = effAj?.totalSteps ?? effMj?.totalSteps ?? 0;
  const recordedItems = resolveStepItems(safeRep?.recordedSteps);
  const remainingItems = resolveStepItems(safeRep?.remainingSteps);
  const [recRec, blkRec] = [
    resolveStepCount(safeRep?.recordedSteps),
    resolveStepCount(blk?.recordedSteps),
  ];
  const recordedCount = Math.max(
    recRec ?? 0,
    blkRec ?? 0,
    recRec === undefined && blkRec === undefined ? completed : 0,
  );
  const unknownCount = Math.max(
    resolveStepCount(safeRep?.unknownSteps) ?? 0,
    resolveStepCount(blk?.unknownSteps) ?? 0,
  );
  const [recRem, blkRem] = [
    resolveStepCount(safeRep?.remainingSteps),
    resolveStepCount(blk?.remainingSteps),
  ];
  const remainingCount =
    recRem !== undefined || blkRem !== undefined
      ? Math.max(recRem ?? 0, blkRem ?? 0)
      : Math.max(0, total - recordedCount - unknownCount);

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
    activeRecoveryBlock: blk,
    ...over,
  });

  if (["merging", "reconciling", "checkpoint_pending", "merged", "closed"].includes(pr.state)) {
    return make({ tone: pr.state === "closed" ? "muted" : "info" });
  }

  const codes = [safeRep?.conflictReason, blk?.errorCode, effMj?.errorCode, effFail?.errorCode];
  const safeDetail =
    humanDetail(safeRep?.summary) ??
    humanDetail(blk?.summary) ??
    humanDetail(effMj?.errorMessage) ??
    humanDetail(effFail?.errorMessage) ??
    humanDetail(safeRep?.conflictReason);

  const safety = (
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
    hasPendingTrCreate(pr, effMj, effAj) ||
    blk?.reason === "transport_unresolved" ||
    (!pr.resolvedTransport?.trim() && codes.some(isTransportUnresolvedReason))
  ) {
    return safety(
      "transport_unresolved",
      "Не удалось подтвердить создание транспорта",
      "Повторное создание транспорта заблокировано до проверки состояния в SAP.",
      {
        hint: TRANSPORT_UNRESOLVED_HINT,
        isTransportUnresolved: true,
      },
    );
  }
  if (
    unknownCount > 0 ||
    blk?.reason === "unknown_mutation" ||
    safeRep?.outcome === "unknown" ||
    codes.some(isReconcileUnknownReason)
  ) {
    return safety(
      "unknown_mutation",
      unknownCount > 0 ? "Исход части шагов неизвестен" : "Требуется сверка с SAP",
      "Автоматический повтор и продолжение заблокированы до доказательной проверки состояния в SAP.",
    );
  }
  const ctsKind =
    blk?.reason === "cts_missing" || blk?.reason === "cts_unknown"
      ? blk.reason
      : codes.reduce<"cts_missing" | "cts_unknown" | null>(
          (a, c) => a ?? resolveCtsBlockKind(c),
          null,
        );
  if (ctsKind) {
    return safety(
      "cts_blocked",
      ctsKind === "cts_missing"
        ? "Не подтверждено включение в транспорт CTS"
        : "Статус транспорта CTS неизвестен",
      "Публикация заблокирована до проверки записи в CTS/E071.",
    );
  }
  if (blk !== null || codes.some(isRecoveryRequiredReason)) {
    const isReq =
      blk?.reason === "reconcile_required" ||
      (!blk &&
        [safeRep?.conflictReason, effMj?.errorCode, effFail?.errorCode].some((r) =>
          tokensOf(r).some((t) => matchPfx(t, ["reconcile_start_failed", "reconcile_required"])),
        ));
    return safety(
      "recovery_blocked",
      isReq
        ? "Требуется сверка с SAP"
        : blk?.reason === "conflict"
          ? "Конфликт публикации"
          : "Публикация заблокирована до сверки",
      "Обнаружена незавершённая публикация. Автоповтор и слепое продолжение скрыты до сверки с SAP.",
    );
  }

  if (pr.state === "needs_attention") {
    const reason = resolvePrAttentionReason(pr, activeJob);
    const base = {
      tone: "warning" as const,
      heading: `Требует внимания: ${reason}`,
      unknownCount: 0,
      activeRecoveryBlock: null,
    };
    if (hasFatalUnsupportedPrError(pr, activeJob)) {
      return make({
        ...base,
        kind: "fatal_unsupported",
        description: reason,
        badges: buildBadges("fatal_unsupported", recordedCount, remainingCount, 0, false),
        allowedActions: ["fix_with_agent", "accept_sap_state", "reconcile"],
        primaryAction: "fix_with_agent",
        reconcileLabel: "Перепроверить SAP",
        requiresReconcile: true,
      });
    }
    if (safeRep?.outcome === "conflict") {
      return make({
        ...base,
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
    const preferFix = /активац|компиляц|синтакс|syntax|activat|compil/.test(
      `${mj?.errorCode ?? activeJob?.errorCode ?? ""} ${reason}`.toLowerCase(),
    );
    const allowedActions: RecoveryActionId[] = preferFix
      ? canResume
        ? ["fix_with_agent", "resume", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"]
      : canResume
        ? ["resume", "fix_with_agent", "accept_sap_state", "reconcile"]
        : ["fix_with_agent", "accept_sap_state", "reconcile"];
    return make({
      ...base,
      kind: "partial_write",
      description: reason,
      badges: buildBadges("partial_write", recordedCount, remainingCount, 0, false),
      allowedActions,
      primaryAction: preferFix ? "fix_with_agent" : canResume ? "resume" : "fix_with_agent",
      reconcileLabel:
        remainingCount === 0 && recordedCount === 0 ? "Сверить с SAP" : "Перепроверить SAP",
      canResume,
      requiresReconcile: remainingCount === 0,
    });
  }

  const suppressed =
    hasForeignLockInDetails(pr.reasons) ||
    isPreflightEtagForeignLockFailure((pr.checks ?? []).find(isPreflightEtagCheck)) ||
    hasForeignLockInDetails(effRep?.details) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage))) ||
    isSuppressedOpenError(effMj?.errorCode, effMj?.errorMessage) ||
    isSuppressedOpenError(effFail?.errorCode, effFail?.errorMessage) ||
    isSuppressedOpenError(effRep?.conflictReason, effRep?.summary);

  const zeroMut =
    !suppressed &&
    ((effRep &&
      (resolveStepCount(effRep.recordedSteps) ?? 0) === 0 &&
      Boolean(
        effRep.conflictReason ||
        effRep.summary ||
        effRep.outcome === "zero_mutations" ||
        effRep.outcome === "reverted_to_open",
      )) ||
      (effMj?.state === "failed" && (effMj.completedSteps ?? 0) === 0) ||
      (effFail !== undefined && effFail.completedSteps === 0));
  if (!zeroMut) return make({ unknownCount: 0, activeRecoveryBlock: null });

  const combined = [
    effMj?.errorCode,
    effMj?.errorMessage,
    effFail?.errorCode,
    effFail?.errorMessage,
    effRep?.conflictReason,
    effRep?.summary,
  ]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");
  const isSapUnavailableOpenRetry =
    !DOMAIN_ERR_RE.test(combined) &&
    (SAP_UNAVAIL_RE.test(combined) ||
      ((effRep?.outcome === "zero_mutations" || effRep?.outcome === "reverted_to_open") &&
        !(combined.length > 0 && !SAP_UNAVAIL_RE.test(combined))));
  const detail =
    effMj?.errorMessage ||
    effFail?.errorMessage ||
    effRep?.conflictReason ||
    effMj?.errorCode ||
    effFail?.errorCode ||
    effRep?.summary ||
    "обнаружено расхождение при публикации";
  const [attempt, maxAttempts] = [
    activeJob?.resumeAttempt ?? effMj?.resumeAttempt,
    activeJob?.maxResumeAttempts ?? effMj?.maxResumeAttempts,
  ];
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
