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

export function formatSapPrEnv(env: string | undefined): SapPrBaseEnv {
  const u = (env ?? "DEV").trim().toUpperCase();
  return u.includes("PRD") || u.includes("PROD")
    ? "PRD"
    : u.includes("TEST") || u.includes("QAS") || u.includes("QA")
      ? "TEST"
      : "DEV";
}

export const makeCanonicalEnvProfile = (env: string | undefined) => {
  const system = formatSapPrEnv(env);
  return { id: system.toLowerCase(), system, client: "", label: system };
};

export function formatSapPrTime(iso: string | undefined): string {
  const ts = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ts)) return "";
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI wall-clock HH:MM display outside Effect runtime.
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatCommitCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const m100 = abs % 100;
  const m10 = abs % 10;
  if (m100 >= 11 && m100 <= 14) return `${abs} коммитов`;
  return m10 === 1 ? `${abs} коммит` : m10 >= 2 && m10 <= 4 ? `${abs} коммита` : `${abs} коммитов`;
}

const pluralRu = (count: number, one: string, few: string, many: string) => {
  const abs = Math.abs(Math.trunc(count));
  const m100 = abs % 100;
  const m10 = abs % 10;
  if (m100 >= 11 && m100 <= 14) return `${abs} ${many}`;
  return m10 === 1 ? `${abs} ${one}` : m10 >= 2 && m10 <= 4 ? `${abs} ${few}` : `${abs} ${many}`;
};

export const formatSapPrFilesCountRu = (count: number) =>
  pluralRu(count, "файл", "файла", "файлов");

export const formatSapPrStepsCountRu = (count: number) =>
  pluralRu(count, "операция", "операции", "операций");

export const formatSapPrAtcCountRu = (count: number) =>
  pluralRu(count, "замечание", "замечания", "замечаний");

export const formatSapPrFailuresCountRu = (count: number) =>
  pluralRu(count, "сбой", "сбоя", "сбоев");

const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_UUID_RE = /^[a-z0-9_-]{1,16}[-_][0-9a-f]{8}-[0-9a-f]{4}-/i;
const SERVICE_AUTHOR_RE =
  /^(?:bot|agent|агент|system|система|ai|assistant|takt(?:[_-].*)?|sap[_-]?ade(?:[_-].*)?|svc[_-].*|service[_-].*|automation(?:[_-].*)?)$/i;

export function formatVisiblePrAuthor(
  actor: SapPrCommit["author"] | undefined | null,
): string | null {
  if (!actor) return null;
  if (actor.kind === "agent" || actor.kind === "system" || actor.isBot === true) return null;
  const candidate = (actor.name?.trim() || actor.login?.trim() || "").trim();
  if (!candidate) return null;
  if (UUID_LIKE_RE.test(candidate) || PREFIXED_UUID_RE.test(candidate)) return null;
  if (SERVICE_AUTHOR_RE.test(candidate)) return null;
  return candidate;
}

const LEGACY_TEST_TIER_RE = new RegExp(["\\b", "QA", "S\\b"].join(""), "gi");

export function cleanProfileLabel(
  id: string | undefined | null,
  env?: SapPrBaseEnv,
): string | null {
  const cleaned = (id ?? "")
    .trim()
    .replace(/\s*\/\s*\d{3}\b/g, "")
    .replace(/\s*\(\d{3}\)/g, "")
    .replace(LEGACY_TEST_TIER_RE, "TEST")
    .trim();
  if (!cleaned) return null;
  if (UUID_LIKE_RE.test(cleaned) || PREFIXED_UUID_RE.test(cleaned)) return null;
  if (env && cleaned.toUpperCase() === env) return null;
  return cleaned;
}

export function resolvePrDiffTotals(
  pr: Pick<SapPullRequest, "additions" | "deletions" | "commits">,
) {
  if (typeof pr.additions === "number" || typeof pr.deletions === "number") {
    return { additions: pr.additions ?? 0, deletions: pr.deletions ?? 0 };
  }
  return pr.commits.reduce(
    (acc, c) => ({
      additions: acc.additions + (c.additions ?? 0),
      deletions: acc.deletions + (c.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );
}

export function resolvePrTransportCode(
  pr: Pick<SapPullRequest, "resolvedTransport" | "transport" | "requestedTransport" | "mergeJob">,
  job?: SapBackgroundJob | null,
): string | undefined {
  for (const raw of [
    job?.createdTransport,
    pr.resolvedTransport,
    pr.mergeJob?.createdTransport,
    pr.mergeJob?.transport,
    pr.transport,
    pr.requestedTransport,
  ]) {
    const t = raw?.trim();
    if (t && !t.startsWith("$")) return t;
  }
  return undefined;
}

export const isLegacyAtcPrCheck = (c: Pick<SapPrCheck, "kind" | "name">): boolean => {
  const k = (c.kind ?? c.name ?? "").trim().toLowerCase();
  return k === "atc_gate" || k === "atc";
};

export const visiblePrChecks = (checks: readonly SapPrCheck[] | undefined): readonly SapPrCheck[] =>
  (checks ?? []).filter((c) => !isLegacyAtcPrCheck(c));

export type SapPrCheckOverallStatus = "passed" | "failed" | "running" | "pending" | "none";

export function normalizePrCheckStatus(
  status: string | undefined,
): "success" | "running" | "pending" | "failure" | "skipped" {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "success" || s === "passed") return "success";
  if (s === "running" || s === "in_progress") return "running";
  if (s === "failure" || s === "failed" || s === "error" || s === "action-required")
    return "failure";
  if (s === "skipped" || s === "neutral") return "skipped";
  return "pending";
}

export function summarizePrChecks(checks: readonly SapPrCheck[] | undefined) {
  const visible = visiblePrChecks(checks);
  let passed = 0;
  let completed = 0;
  let running = 0;
  let pending = 0;
  let skipped = 0;
  const failed: SapPrCheck[] = [];
  for (const c of visible) {
    const st = normalizePrCheckStatus(c.status ?? c.state);
    if (st === "running") running += 1;
    else if (st === "pending") pending += 1;
    else if (st === "failure") {
      completed += 1;
      failed.push(c);
    } else if (st === "success") {
      completed += 1;
      passed += 1;
    } else {
      completed += 1;
      skipped += 1;
    }
  }
  const hasActive = running > 0 || pending > 0;
  const overallStatus: SapPrCheckOverallStatus =
    visible.length === 0
      ? "none"
      : failed.length > 0
        ? "failed"
        : running > 0
          ? "running"
          : pending > 0
            ? "pending"
            : "passed";
  return {
    total: visible.length,
    passed,
    completed,
    running,
    pending,
    skipped,
    failed,
    hasActive,
    overallStatus,
  };
}

export function formatCheckStatusLabel(status: string | undefined): string {
  const st = normalizePrCheckStatus(status);
  if (st === "success") return "Пройдена";
  if (st === "running") return "Проверяем…";
  if (st === "failure") return "Требуется действие";
  if (st === "skipped") return "Пропущена";
  return "Ожидает";
}

export function formatChecksOverallLabel(status: SapPrCheckOverallStatus): string | null {
  if (status === "failed") return "Требуется действие";
  if (status === "running") return "Проверяем…";
  if (status === "pending") return "Ожидается проверка";
  if (status === "passed") return "Пройдена";
  return null;
}

const CHECK_LABELS: Record<string, string> = {
  preflight: "Подготовка",
  syntax: "Синтаксис",
  atc: "ATC после публикации",
  atc_gate: "ATC после публикации",
  architecture: "Архитектура",
  worktree_overlap: "Пересечения",
  stack_dependency: "Порядок стека",
  transport: "Транспорт CTS",
};

export const formatCheckDisplayName = (c: SapPrCheck): string =>
  CHECK_LABELS[(c.kind ?? c.name ?? "").trim().toLowerCase()] ?? c.name ?? c.kind ?? "Проверка";

export const formatStackLayerBadge = (pr: Pick<SapPullRequest, "stack">): string | null => {
  const m = pr.stack?.membership;
  return m && m.totalInChain > 1 ? `${m.depth}/${m.totalInChain}` : null;
};

export const resolveCommitTitle = (c: SapPrCommit): string =>
  c.title?.trim() || c.message?.split("\n", 1)[0]?.trim() || `Коммит ${c.oid.slice(0, 7)}`;

export const resolveCommitBody = (c: SapPrCommit): string =>
  c.body?.trim() || (c.message ? c.message.split("\n").slice(1).join("\n").trim() : "");

export const resolveActorDisplayName = (a: SapPrCommit["author"] | undefined): string =>
  a?.name?.trim() ||
  a?.login?.trim() ||
  (!a || a.kind === "agent" || a.isBot ? "Агент" : a.kind === "system" ? "Система" : "Разработчик");

export const isForeignLockSignal = (v: unknown): boolean =>
  typeof v === "string" && /LOCKED_BY_OTHER_TRANSPORT|FOREIGN[_-]LOCK/i.test(v);

export const hasForeignLockInDetails = (
  d: Readonly<Record<string, unknown>> | undefined,
): boolean =>
  Boolean(
    d &&
    (d.foreignLock === true ||
      d.lockedByOtherTransport === true ||
      (Array.isArray(d.lockConflicts) && d.lockConflicts.length > 0) ||
      isForeignLockSignal(d.blockedReason) ||
      isForeignLockSignal(d.errorCode) ||
      isForeignLockSignal(d.code)),
  );

const BARE_LIMU_RE = /^(?:LIMU(?:\s+METH)?|METH)$/i;
const TRKORR_RE = /^[A-Z0-9]{3}K\d{6}$/;
const LIMU_TEXT_RE =
  /\bLIMU[ \t]+METH(?:[ \t]+([A-Za-z0-9_/#~]+))?(?:([ \t]+)([A-Za-z0-9_/#~]+))?\b/gi;
const NON_METHOD_TOKENS = new Set([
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

const isMethodToken = (t: string): boolean =>
  Boolean(t) &&
  !BARE_LIMU_RE.test(t) &&
  /^[A-Z0-9_/#~]+$/.test(t) &&
  !NON_METHOD_TOKENS.has(t) &&
  !TRKORR_RE.test(t);

export function normalizeAbapMethodToken(
  raw: string,
  objectName?: string,
): { readonly objectName?: string | undefined; readonly method?: string | undefined } {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  const stripped = collapsed.replace(/^(?:LIMU\s+)?METH\s+/i, "").trim();
  if (!stripped || BARE_LIMU_RE.test(collapsed) || BARE_LIMU_RE.test(stripped)) {
    return objectName ? { objectName } : {};
  }
  const [first, second] = stripped.split(" ");
  if (first && second) {
    if (objectName && first.toUpperCase() === objectName.toUpperCase()) {
      return isMethodToken(second.toUpperCase()) ? { objectName, method: second } : { objectName };
    }
    if (isMethodToken(first.toUpperCase()) && isMethodToken(second.toUpperCase())) {
      return { objectName: objectName ?? first, method: second };
    }
    return objectName ? { objectName } : { method: first };
  }
  if (objectName && stripped.toUpperCase() === objectName.toUpperCase()) return { objectName };
  return { ...(objectName ? { objectName } : {}), method: stripped };
}

export function extractLimuMethodTargetsFromText(
  text: string | undefined,
  fallbackObjectName?: string | undefined,
): readonly { readonly objectName?: string | undefined; readonly method?: string | undefined }[] {
  if (!text || !/LIMU[ \t]+METH/i.test(text)) return [];
  const out: { readonly objectName?: string | undefined; readonly method?: string | undefined }[] =
    [];
  for (const [, first, , second] of text.matchAll(LIMU_TEXT_RE)) {
    if (!first || !isMethodToken(first)) continue;
    if (second && isMethodToken(second))
      out.push({ objectName: fallbackObjectName ?? first, method: second });
    else if (fallbackObjectName && first.toUpperCase() === fallbackObjectName.toUpperCase())
      out.push({ objectName: fallbackObjectName });
    else out.push({ objectName: fallbackObjectName, method: first });
  }
  return out;
}

export const humanizeLimuMethodText = (text: string): string =>
  !/LIMU[ \t]+METH/i.test(text)
    ? text
    : text.replace(LIMU_TEXT_RE, (_m, first?: string, ws?: string, second?: string) => {
        const tail = second ? `${ws ?? " "}${second}` : "";
        if (!first || !isMethodToken(first)) return first ? `метод ${first}${tail}` : "метод";
        return second && isMethodToken(second) ? `${first} · ${second}` : `Метод ${first}${tail}`;
      });

export const isStaleSourceError = (code: string | undefined, msg: string | undefined): boolean => {
  const c = (code ?? "").trim().toUpperCase();
  if (c === "STALE_SOURCE" || c === "412") return true;
  const m = (msg ?? "").toUpperCase();
  return m.includes("STALE_SOURCE") || /\bHTTP\s*412\b/.test(m);
};

export const isPreflightEtagCheck = (c: Pick<SapPrCheck, "id" | "kind" | "name">): boolean =>
  [c.id, c.kind, c.name].some((v) => (v ?? "").trim().toLowerCase() === "preflight_etag");

export function isPreflightEtagForeignLockFailure(c: SapPrCheck | undefined): boolean {
  if (!c) return false;
  const st = String(c.status ?? "")
    .trim()
    .toLowerCase();
  if (st !== "failure" && st !== "failed") return false;
  return (
    [c.reason, c.summary, c.description].some(isForeignLockSignal) ||
    hasForeignLockInDetails(c.details)
  );
}

export const hasFatalUnsupportedPrError = (
  pr: Pick<SapPullRequest, "reconcileReport" | "lastReconcile" | "mergeJob" | "lastMergeJob">,
  activeJob?: Pick<SapBackgroundJob, "errorCode"> | null | undefined,
): boolean =>
  [
    pr.reconcileReport?.conflictReason,
    pr.lastReconcile?.conflictReason,
    pr.mergeJob?.errorCode,
    pr.lastMergeJob?.errorCode,
    activeJob?.errorCode,
  ].some(isFatalUnsupportedPrErrorCode);

export function resolvePrAttentionReason(
  pr: Pick<SapPullRequest, "reconcileReport" | "lastReconcile" | "mergeJob" | "lastMergeJob">,
  activeJob?: Pick<SapBackgroundJob, "errorCode" | "errorMessage"> | null | undefined,
  fallback = "обнаружено расхождение при публикации",
): string {
  const rep = pr.reconcileReport ?? pr.lastReconcile;
  const mj = pr.mergeJob ?? pr.lastMergeJob;
  if (hasFatalUnsupportedPrError(pr, activeJob)) {
    return (
      pr.reconcileReport?.summary ||
      pr.lastReconcile?.summary ||
      pr.mergeJob?.errorMessage ||
      pr.lastMergeJob?.errorMessage ||
      activeJob?.errorMessage ||
      rep?.conflictReason ||
      fallback
    );
  }
  return (
    rep?.conflictReason ||
    rep?.summary ||
    mj?.errorMessage ||
    pr.lastMergeJob?.errorMessage ||
    activeJob?.errorMessage ||
    fallback
  );
}

export const isSapPrDraft = (pr: Pick<SapPullRequest, "state" | "isDraft">): boolean =>
  pr.state === "open" && Boolean(pr.isDraft);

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
  > & {
    readonly objects?: readonly string[] | undefined;
  },
): boolean {
  if (!isSapPrDraft(pr) || resolvePrTransportCode(pr)) return false;
  const emptyDraft =
    (pr.objects?.length ?? 0) === 0 &&
    pr.commits.every((c) => (c.touchedObjects?.length ?? 0) === 0);
  return (
    emptyDraft || pr.requestedTransport === "$NEW_TRANSPORT" || pr.transport === "$NEW_TRANSPORT"
  );
}

const RU_MONTHS = [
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

export function formatSapPrListTimestamp(
  iso: string | undefined,
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI relative timestamp display outside Effect runtime.
  nowMs = Date.now(),
): string {
  const ts = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ts)) return "";
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const now = new Date(nowMs);
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const date = new Date(ts);
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // oxlint-disable-next-line effecttsgo/global-date -- Browser UI calendar day comparison outside Effect runtime.
  const startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startToday - startDate) / 86_400_000);
  if (days <= 0) return formatSapPrTime(iso);
  if (days === 1) return "Вчера";
  return days < 30
    ? `${days} дн. назад`
    : `${date.getDate()} ${RU_MONTHS[date.getMonth()] ?? ""}`.trim();
}

export function classifySapPrGeneralComments(comments: readonly SapPrComment[]) {
  const general = comments.filter((c) => !c.kind || c.kind === "issue-comment");
  const known = new Set(general.map((c) => c.id));
  const repliesByParent = new Map<string, SapPrComment[]>();
  const validParent = (c: SapPrComment): string | null => {
    const p = typeof c.replyToCommentId === "string" ? c.replyToCommentId.trim() : "";
    return p && p !== c.id && known.has(p) ? p : null;
  };
  for (const c of general) {
    const pid = validParent(c);
    if (!pid) continue;
    const list = repliesByParent.get(pid);
    if (list) list.push(c);
    else repliesByParent.set(pid, [c]);
  }

  let answeredCount = 0;
  let unansweredCount = 0;
  let unknownCount = 0;
  const all: SapPrClassifiedComment[] = [];
  const visited = new Set<string>();

  const build = (c: SapPrComment): SapPrClassifiedComment => {
    visited.add(c.id);
    const hasExplicitParentKey = Object.hasOwn(c, "replyToCommentId");
    const raw = c.replyToCommentId;
    const replyToCommentId =
      typeof raw === "string" && raw.trim() ? raw.trim() : raw === null ? null : undefined;
    const directReplies = (repliesByParent.get(c.id) ?? [])
      .filter((ch) => !visited.has(ch.id))
      .map(build);
    const answerState: SapPrCommentAnswerState =
      directReplies.length > 0
        ? ((answeredCount += 1), "answered")
        : !hasExplicitParentKey
          ? ((unknownCount += 1), "unknown")
          : ((unansweredCount += 1), "unanswered");
    const node: SapPrClassifiedComment = {
      comment: c,
      replyToCommentId,
      hasExplicitParentKey,
      answerState,
      directReplies,
    };
    all.push(node);
    return node;
  };

  const items: SapPrClassifiedComment[] = [];
  for (const c of general) if (!validParent(c) && !visited.has(c.id)) items.push(build(c));
  for (const c of general) if (!visited.has(c.id)) items.push(build(c));
  return { items, all, answeredCount, unansweredCount, unknownCount };
}
