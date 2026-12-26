import { isFatalUnsupportedPrErrorCode } from "../core/models";
import type {
  SapBackgroundJob,
  SapPrBaseEnv,
  SapPrCheck,
  SapPrComment,
  SapPrCommit,
  SapPullRequest,
} from "../core/sapRpcTypes";

export const EMPTY_DRAFT_TRANSPORT_HINT = "Транспорт будет создан при записи в SAP";

export type SapPrCommentAnswerState = "answered" | "unanswered" | "unknown";

export interface SapPrClassifiedComment {
  readonly comment: SapPrComment;
  readonly replyToCommentId: string | null | undefined;
  readonly hasExplicitParentKey: boolean;
  readonly answerState: SapPrCommentAnswerState;
  readonly directReplies: readonly SapPrClassifiedComment[];
}

/** Normalizes any base environment label to canonical `DEV` / `TEST` / `PRD` (never QAS or mandant). */
export function formatSapPrEnv(env: string | undefined): SapPrBaseEnv {
  const upper = (env ?? "DEV").trim().toUpperCase();
  if (upper.includes("PRD") || upper.includes("PROD")) return "PRD";
  if (upper.includes("TEST") || upper.includes("QAS") || upper.includes("QA")) return "TEST";
  return "DEV";
}

export function makeCanonicalEnvProfile(env: string | undefined) {
  const canonical = formatSapPrEnv(env);
  return {
    id: canonical.toLowerCase(),
    system: canonical,
    client: "",
    label: canonical,
  };
}

export function formatSapPrTime(iso: string | undefined): string {
  if (!iso) return "";
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI wall-clock HH:MM display outside Effect runtime.
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function formatCommitCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} коммитов`;
  if (mod10 === 1) return `${abs} коммит`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} коммита`;
  return `${abs} коммитов`;
}

export function resolvePrDiffTotals(
  pr: Pick<SapPullRequest, "additions" | "deletions" | "commits">,
): {
  readonly additions: number;
  readonly deletions: number;
} {
  if (typeof pr.additions === "number" || typeof pr.deletions === "number") {
    return {
      additions: pr.additions ?? 0,
      deletions: pr.deletions ?? 0,
    };
  }
  let additions = 0;
  let deletions = 0;
  for (const commit of pr.commits) {
    additions += commit.additions ?? 0;
    deletions += commit.deletions ?? 0;
  }
  return { additions, deletions };
}

export function resolvePrTransportCode(
  pr: Pick<SapPullRequest, "resolvedTransport" | "transport" | "requestedTransport" | "mergeJob">,
  job?: SapBackgroundJob | null,
): string | undefined {
  const candidates = [
    job?.createdTransport,
    pr.resolvedTransport,
    pr.mergeJob?.createdTransport,
    pr.mergeJob?.transport,
    pr.transport,
    pr.requestedTransport,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("$")) continue;
    return trimmed;
  }
  return undefined;
}

export function isLegacyAtcPrCheck(check: Pick<SapPrCheck, "kind" | "name">): boolean {
  const key = (check.kind ?? check.name ?? "").trim().toLowerCase();
  return key === "atc_gate" || key === "atc";
}

export function visiblePrChecks(checks: readonly SapPrCheck[] | undefined): readonly SapPrCheck[] {
  return (checks ?? []).filter((check) => !isLegacyAtcPrCheck(check));
}

export function summarizePrChecks(checks: readonly SapPrCheck[] | undefined): {
  readonly total: number;
  readonly completed: number;
  readonly running: number;
  readonly failed: readonly SapPrCheck[];
  readonly hasActive: boolean;
} {
  const visible = visiblePrChecks(checks);
  if (visible.length === 0) {
    return { total: 0, completed: 0, running: 0, failed: [], hasActive: false };
  }
  let completed = 0;
  let running = 0;
  const failed: SapPrCheck[] = [];
  for (const check of visible) {
    if (check.status === "pending" || check.status === "running") {
      running += 1;
    } else {
      completed += 1;
      if (check.status === "failure" || check.status === "action-required") {
        failed.push(check);
      }
    }
  }
  return {
    total: visible.length,
    completed,
    running,
    failed,
    hasActive: running > 0,
  };
}

export function formatCheckDisplayName(check: SapPrCheck): string {
  const key = (check.kind ?? check.name ?? "").trim().toLowerCase();
  switch (key) {
    case "preflight":
      return "Подготовка";
    case "syntax":
      return "Синтаксис";
    case "atc":
    case "atc_gate":
      return "ATC после публикации";
    case "architecture":
      return "Архитектура";
    case "worktree_overlap":
      return "Пересечения";
    case "stack_dependency":
      return "Порядок стека";
    case "transport":
      return "Транспорт CTS";
    default:
      return check.name ?? check.kind ?? "Проверка";
  }
}

export function formatStackLayerBadge(pr: Pick<SapPullRequest, "stack">): string | null {
  const membership = pr.stack?.membership;
  if (!membership || membership.totalInChain <= 1) return null;
  return `${membership.depth}/${membership.totalInChain}`;
}

export function resolveCommitTitle(commit: SapPrCommit): string {
  const title = commit.title?.trim();
  if (title) return title;
  const firstLine = commit.message?.split("\n", 1)[0]?.trim();
  return firstLine || `Коммит ${commit.oid.slice(0, 7)}`;
}

export function resolveCommitBody(commit: SapPrCommit): string {
  if (commit.body?.trim()) return commit.body.trim();
  if (!commit.message) return "";
  const lines = commit.message.split("\n");
  if (lines.length <= 1) return "";
  return lines.slice(1).join("\n").trim();
}

export function resolveActorDisplayName(actor: SapPrCommit["author"] | undefined): string {
  if (!actor) return "Агент";
  if (actor.name?.trim()) return actor.name.trim();
  if (actor.login?.trim()) return actor.login.trim();
  if (actor.kind === "agent" || actor.isBot) return "Агент";
  if (actor.kind === "system") return "Система";
  return "Разработчик";
}

export function isForeignLockSignal(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const upper = value.trim().toUpperCase();
  return (
    upper.includes("LOCKED_BY_OTHER_TRANSPORT") ||
    upper.includes("FOREIGN_LOCK") ||
    upper.includes("FOREIGN-LOCK")
  );
}

export function hasForeignLockInDetails(
  details: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!details) return false;
  return (
    details.foreignLock === true ||
    details.lockedByOtherTransport === true ||
    (Array.isArray(details.lockConflicts) && details.lockConflicts.length > 0) ||
    isForeignLockSignal(details.blockedReason) ||
    isForeignLockSignal(details.errorCode) ||
    isForeignLockSignal(details.code)
  );
}

const BARE_LIMU_OR_METH_PATTERN = /^(?:LIMU(?:\s+METH)?|METH)$/i;
const SAP_TRANSPORT_CODE_PATTERN = /^[A-Z0-9]{3}K\d{6}$/;
const NON_METHOD_UPPER_TOKENS = new Set([
  "LOCKED",
  "LOCKED_BY_OTHER_TRANSPORT",
  "FOREIGN_LOCK",
  "BLOCKED",
  "BY",
  "IN",
  "ON",
  "AT",
  "THE",
  "TRANSPORT",
  "REQUEST",
  "OBJECT",
  "ERROR",
  "FAILED",
  "FAILURE",
  "CONFLICT",
]);

function isLikelyAbapMethodToken(token: string): boolean {
  if (!token || BARE_LIMU_OR_METH_PATTERN.test(token)) return false;
  if (!/^[A-Z0-9_/#~]+$/.test(token)) return false;
  if (NON_METHOD_UPPER_TOKENS.has(token)) return false;
  if (SAP_TRANSPORT_CODE_PATTERN.test(token)) return false;
  return true;
}

/** Normalizes a structured method or `LIMU METH` part descriptor without dropping object names. */
export function normalizeAbapMethodToken(
  raw: string,
  objectName?: string,
): { readonly objectName?: string | undefined; readonly method?: string | undefined } {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed || BARE_LIMU_OR_METH_PATTERN.test(collapsed)) {
    return objectName ? { objectName } : {};
  }
  const stripped = collapsed.replace(/^(?:LIMU\s+)?METH\s+/i, "").trim();
  if (!stripped || BARE_LIMU_OR_METH_PATTERN.test(stripped)) {
    return objectName ? { objectName } : {};
  }
  const parts = stripped.split(" ");
  if (parts.length >= 2 && parts[0] && parts[1]) {
    const first = parts[0];
    const second = parts[1];
    if (objectName && first.toUpperCase() === objectName.toUpperCase()) {
      return isLikelyAbapMethodToken(second.toUpperCase())
        ? { objectName, method: second }
        : { objectName };
    }
    if (
      isLikelyAbapMethodToken(first.toUpperCase()) &&
      isLikelyAbapMethodToken(second.toUpperCase())
    ) {
      return { objectName: objectName ?? first, method: second };
    }
    return objectName ? { objectName } : { method: first };
  }
  if (objectName && stripped.toUpperCase() === objectName.toUpperCase()) {
    return { objectName };
  }
  return {
    ...(objectName ? { objectName } : {}),
    method: stripped,
  };
}

const LIMU_METH_TEXT_PATTERN =
  /\bLIMU[ \t]+METH(?:[ \t]+([A-Za-z0-9_/#~]+))?(?:([ \t]+)([A-Za-z0-9_/#~]+))?\b/gi;

/** Extracts object/method targets from free-text `LIMU METH ...` mentions while ignoring prose and TRKORRs. */
export function extractLimuMethodTargetsFromText(
  text: string | undefined,
  fallbackObjectName?: string | undefined,
): readonly { readonly objectName?: string | undefined; readonly method?: string | undefined }[] {
  if (!text || !/LIMU[ \t]+METH/i.test(text)) return [];
  const results: {
    readonly objectName?: string | undefined;
    readonly method?: string | undefined;
  }[] = [];
  for (const match of text.matchAll(LIMU_METH_TEXT_PATTERN)) {
    const first = match[1];
    const second = match[3];
    if (!first || !isLikelyAbapMethodToken(first)) continue;
    if (second && isLikelyAbapMethodToken(second)) {
      results.push({ objectName: fallbackObjectName ?? first, method: second });
    } else if (fallbackObjectName && first.toUpperCase() === fallbackObjectName.toUpperCase()) {
      results.push({ objectName: fallbackObjectName });
    } else {
      results.push({ objectName: fallbackObjectName, method: first });
    }
  }
  return results;
}

/** Replaces raw ABAP `LIMU METH ...` lock tokens with human-readable labels. */
export function humanizeLimuMethodText(text: string): string {
  if (!/LIMU[ \t]+METH/i.test(text)) return text;
  return text.replace(
    LIMU_METH_TEXT_PATTERN,
    (_match, first?: string, ws?: string, second?: string) => {
      const trailing = second ? `${ws ?? " "}${second}` : "";
      if (!first || !isLikelyAbapMethodToken(first)) {
        return first ? `метод ${first}${trailing}` : "метод";
      }
      if (second && isLikelyAbapMethodToken(second)) {
        return `${first} · ${second}`;
      }
      return `Метод ${first}${trailing}`;
    },
  );
}

export function isStaleSourceError(
  errorCode: string | undefined,
  errorMessage: string | undefined,
): boolean {
  const code = (errorCode ?? "").trim().toUpperCase();
  if (code === "STALE_SOURCE" || code === "412") return true;
  const message = (errorMessage ?? "").toUpperCase();
  return message.includes("STALE_SOURCE") || /\bHTTP\s*412\b/.test(message);
}

export function isPreflightEtagCheck(check: Pick<SapPrCheck, "id" | "kind" | "name">): boolean {
  return [check.id, check.kind, check.name].some(
    (value) => (value ?? "").trim().toLowerCase() === "preflight_etag",
  );
}

export function isPreflightEtagForeignLockFailure(check: SapPrCheck | undefined): boolean {
  if (!check) return false;
  const status = String(check.status ?? "")
    .trim()
    .toLowerCase();
  if (status !== "failure" && status !== "failed") return false;
  return (
    isForeignLockSignal(check.reason) ||
    isForeignLockSignal(check.summary) ||
    isForeignLockSignal(check.description) ||
    hasForeignLockInDetails(check.details)
  );
}

export function hasFatalUnsupportedPrError(
  pr: Pick<SapPullRequest, "reconcileReport" | "lastReconcile" | "mergeJob" | "lastMergeJob">,
  activeJob?: Pick<SapBackgroundJob, "errorCode"> | null | undefined,
): boolean {
  return (
    isFatalUnsupportedPrErrorCode(pr.reconcileReport?.conflictReason) ||
    isFatalUnsupportedPrErrorCode(pr.lastReconcile?.conflictReason) ||
    isFatalUnsupportedPrErrorCode(pr.mergeJob?.errorCode) ||
    isFatalUnsupportedPrErrorCode(pr.lastMergeJob?.errorCode) ||
    isFatalUnsupportedPrErrorCode(activeJob?.errorCode)
  );
}

export function resolvePrAttentionReason(
  pr: Pick<SapPullRequest, "reconcileReport" | "lastReconcile" | "mergeJob" | "lastMergeJob">,
  activeJob?: Pick<SapBackgroundJob, "errorCode" | "errorMessage"> | null | undefined,
  fallback = "обнаружено расхождение при публикации",
): string {
  const reconcileReport = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  if (hasFatalUnsupportedPrError(pr, activeJob)) {
    return (
      pr.reconcileReport?.summary ||
      pr.lastReconcile?.summary ||
      pr.mergeJob?.errorMessage ||
      pr.lastMergeJob?.errorMessage ||
      activeJob?.errorMessage ||
      reconcileReport?.conflictReason ||
      fallback
    );
  }
  return (
    reconcileReport?.conflictReason ||
    reconcileReport?.summary ||
    mergeJob?.errorMessage ||
    pr.lastMergeJob?.errorMessage ||
    activeJob?.errorMessage ||
    fallback
  );
}

export function isSapPrDraft(pr: Pick<SapPullRequest, "state" | "isDraft">): boolean {
  return pr.state === "open" && Boolean(pr.isDraft);
}

function isEmptySapPrDraft(
  pr: Pick<SapPullRequest, "state" | "isDraft" | "commits"> & {
    readonly objects?: readonly string[] | undefined;
  },
): boolean {
  if (!isSapPrDraft(pr)) return false;
  if ((pr.objects?.length ?? 0) > 0) return false;
  return pr.commits.every((commit) => (commit.touchedObjects?.length ?? 0) === 0);
}

export function shouldShowPendingTransportHint(
  pr: Pick<
    SapPullRequest,
    | "state"
    | "isDraft"
    | "commits"
    | "transport"
    | "resolvedTransport"
    | "requestedTransport"
    | "mergeJob"
  > & { readonly objects?: readonly string[] | undefined },
): boolean {
  if (!isSapPrDraft(pr)) return false;
  const transportCode = resolvePrTransportCode(pr);
  if (transportCode) return false;
  return (
    isEmptySapPrDraft(pr) ||
    pr.requestedTransport === "$NEW_TRANSPORT" ||
    pr.transport === "$NEW_TRANSPORT"
  );
}

export function formatSapPrListTimestamp(
  iso: string | undefined,
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI relative timestamp display outside Effect runtime.
  nowMs = Date.now(),
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const now = new Date(nowMs);
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const date = new Date(ts);
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (diffDays <= 0) return formatSapPrTime(iso);
  if (diffDays === 1) return "Вчера";
  if (diffDays < 30) return `${diffDays} дн. назад`;
  const months = [
    "янв",
    "фев",
    "мар",
    "апр",
    "май",
    "июн",
    "июл",
    "авг",
    "сен",
    "окт",
    "ноя",
    "дек",
  ];
  return `${date.getDate()} ${months[date.getMonth()] ?? ""}`.trim();
}

/**
 * Classifies general PR comments strictly by explicit `replyToCommentId` (Decision #7).
 * Omitted key means legacy `unknown` — never marked `unanswered` unless explicitly replied to.
 */
export function classifySapPrGeneralComments(comments: readonly SapPrComment[]): {
  readonly items: readonly SapPrClassifiedComment[];
  readonly all: readonly SapPrClassifiedComment[];
  readonly answeredCount: number;
  readonly unansweredCount: number;
  readonly unknownCount: number;
} {
  const general = comments.filter((comment) => !comment.kind || comment.kind === "issue-comment");
  const knownIds = new Set(general.map((comment) => comment.id));
  const repliesByParent = new Map<string, SapPrComment[]>();

  for (const comment of general) {
    const parentId =
      typeof comment.replyToCommentId === "string" && comment.replyToCommentId.trim().length > 0
        ? comment.replyToCommentId.trim()
        : null;
    if (!parentId || parentId === comment.id || !knownIds.has(parentId)) continue;
    const list = repliesByParent.get(parentId);
    if (list) list.push(comment);
    else repliesByParent.set(parentId, [comment]);
  }

  let answeredCount = 0;
  let unansweredCount = 0;
  let unknownCount = 0;
  const all: SapPrClassifiedComment[] = [];
  const visited = new Set<string>();

  const buildNode = (comment: SapPrComment): SapPrClassifiedComment => {
    visited.add(comment.id);
    const hasExplicitParentKey = Object.hasOwn(comment, "replyToCommentId");
    const rawParent = comment.replyToCommentId;
    const replyToCommentId =
      typeof rawParent === "string" && rawParent.trim().length > 0
        ? rawParent.trim()
        : rawParent === null
          ? null
          : undefined;

    const rawChildren = (repliesByParent.get(comment.id) ?? []).filter(
      (child) => !visited.has(child.id),
    );
    const directReplies = rawChildren.map((child) => buildNode(child));

    let answerState: SapPrCommentAnswerState;
    if (directReplies.length > 0) {
      answerState = "answered";
      answeredCount += 1;
    } else if (!hasExplicitParentKey) {
      answerState = "unknown";
      unknownCount += 1;
    } else {
      answerState = "unanswered";
      unansweredCount += 1;
    }

    const node: SapPrClassifiedComment = {
      comment,
      replyToCommentId,
      hasExplicitParentKey,
      answerState,
      directReplies,
    };
    all.push(node);
    return node;
  };

  const items: SapPrClassifiedComment[] = [];
  for (const comment of general) {
    const parentId =
      typeof comment.replyToCommentId === "string" && comment.replyToCommentId.trim().length > 0
        ? comment.replyToCommentId.trim()
        : null;
    if (parentId && parentId !== comment.id && knownIds.has(parentId)) continue;
    if (visited.has(comment.id)) continue;
    items.push(buildNode(comment));
  }

  // Include any cyclic comments that were skipped as roots so nothing is silently dropped.
  for (const comment of general) {
    if (!visited.has(comment.id)) {
      items.push(buildNode(comment));
    }
  }

  return { items, all, answeredCount, unansweredCount, unknownCount };
}
