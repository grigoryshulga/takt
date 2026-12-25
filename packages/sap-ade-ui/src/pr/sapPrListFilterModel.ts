// oxlint-disable effecttsgo/global-date -- SAP ADE UI computes relative dates and wall-clock timestamps in the browser renderer.
import type {
  SapPrComment,
  SapPrStatus,
  SapPullRequest,
  SapTransportStmsStage,
} from "../core/sapRpcTypes";
import {
  formatSapPrEnv,
  formatSapPrTime,
  resolvePrTransportCode,
  visiblePrChecks,
} from "./sapPrFormatting";

export const EMPTY_DRAFT_TRANSPORT_HINT = "Транспорт будет создан при записи в SAP";

export type SapPrListStateFilter = "all" | "open" | "draft" | "merged" | "closed";
export type SapPrListTransportFilterMode = "any" | "specific" | "none";
export type SapPrListChecksFilter = "all" | "passing" | "failing";
export type SapPrListSort = "updated" | "created" | "number";
export type SapPrCommentAnswerState = "answered" | "unanswered" | "unknown";

export interface SapPrListFilterState {
  readonly query: string;
  readonly state: SapPrListStateFilter;
  readonly transportMode: SapPrListTransportFilterMode;
  readonly transport?: string | undefined;
  readonly objectQuery: string;
  readonly author?: string | undefined;
  readonly checks: SapPrListChecksFilter;
  readonly sort: SapPrListSort;
}

export const DEFAULT_SAP_PR_LIST_FILTERS: SapPrListFilterState = {
  query: "",
  state: "all",
  transportMode: "any",
  objectQuery: "",
  checks: "all",
  sort: "updated",
};

export interface SapPrListItemView extends SapPullRequest {
  readonly stmsRoute?: readonly SapTransportStmsStage[] | undefined;
  readonly supersededByNumber?: number | undefined;
  readonly objects?: readonly string[] | undefined;
  readonly unitSummary?: string | undefined;
  readonly progressLabel?: string | undefined;
}

export interface SapPrListGroup {
  readonly id: "open" | "draft" | "history";
  readonly title: string;
  readonly items: readonly SapPrListItemView[];
}

export interface SapPrListFilterChip {
  readonly key: "state" | "transport" | "object" | "author" | "checks";
  readonly label: string;
  readonly value: string;
}

export interface SapPrListFacetOptions {
  readonly transports: readonly string[];
  readonly authors: readonly string[];
  readonly objects: readonly string[];
}

export interface SapPrClassifiedComment {
  readonly comment: SapPrComment;
  readonly replyToCommentId: string | null | undefined;
  readonly hasExplicitParentKey: boolean;
  readonly answerState: SapPrCommentAnswerState;
  readonly directReplies: readonly SapPrClassifiedComment[];
}

export const SAP_PR_STATE_FILTER_LABELS: Readonly<Record<SapPrListStateFilter, string>> = {
  all: "Все",
  open: "Открытые",
  draft: "Черновики",
  merged: "Записанные",
  closed: "Закрытые",
};

export const SAP_PR_CHECKS_FILTER_LABELS: Readonly<Record<SapPrListChecksFilter, string>> = {
  all: "Все",
  passing: "Пройдены",
  failing: "С ошибками",
};

export const SAP_PR_SORT_LABELS: Readonly<Record<SapPrListSort, string>> = {
  updated: "По обновлению",
  created: "По созданию",
  number: "По номеру",
};

export function isSapPrDraft(pr: Pick<SapPullRequest, "state" | "isDraft">): boolean {
  return pr.state === "open" && Boolean(pr.isDraft);
}

export function isEmptySapPrDraft(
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

function collectItemObjects(item: SapPrListItemView): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of item.objects ?? []) {
    const trimmed = name.trim();
    if (trimmed && !seen.has(trimmed.toUpperCase())) {
      seen.add(trimmed.toUpperCase());
      result.push(trimmed);
    }
  }
  for (const commit of item.commits) {
    for (const ref of commit.touchedObjects ?? []) {
      const label = [ref.objectType, ref.objectName].filter(Boolean).join(" ").trim();
      if (label && !seen.has(label.toUpperCase())) {
        seen.add(label.toUpperCase());
        result.push(label);
      }
      if (ref.objectName && !seen.has(ref.objectName.toUpperCase())) {
        seen.add(ref.objectName.toUpperCase());
        result.push(ref.objectName);
      }
    }
  }
  return result;
}

function resolveAuthorKey(pr: Pick<SapPullRequest, "author">): string {
  const author = pr.author;
  if (!author) return "";
  return (author.name?.trim() || author.login?.trim() || "").trim();
}

function resolveChecksBucket(pr: Pick<SapPullRequest, "checks">): "passing" | "failing" | "none" {
  const checks = visiblePrChecks(pr.checks);
  if (checks.length === 0) return "none";
  if (checks.some((check) => check.status === "failure" || check.status === "action-required")) {
    return "failing";
  }
  if (
    checks.every(
      (check) =>
        check.status === "success" || check.status === "neutral" || check.status === "skipped",
    )
  ) {
    return "passing";
  }
  return "none";
}

function matchesStateFilter(item: SapPrListItemView, state: SapPrListStateFilter): boolean {
  if (state === "all") return true;
  if (state === "draft") return isSapPrDraft(item);
  if (state === "open") {
    return (
      !isSapPrDraft(item) &&
      (item.state === "open" ||
        item.state === "merging" ||
        item.state === "reconciling" ||
        item.state === "checkpoint_pending" ||
        item.state === "needs_attention")
    );
  }
  if (state === "merged") return item.state === "merged";
  return item.state === "closed" || item.supersededByNumber !== undefined;
}

function matchesTransportFilter(item: SapPrListItemView, filters: SapPrListFilterState): boolean {
  const code = resolvePrTransportCode(item)?.toUpperCase();
  if (filters.transportMode === "any") return true;
  if (filters.transportMode === "none") return !code;
  const target = filters.transport?.trim().toUpperCase();
  if (!target) return Boolean(code);
  return code === target;
}

function matchesObjectFilter(item: SapPrListItemView, objectQuery: string): boolean {
  const needle = objectQuery.trim().toLowerCase();
  if (!needle) return true;
  const objects = collectItemObjects(item);
  return objects.some((entry) => entry.toLowerCase().includes(needle));
}

function matchesSearchQuery(item: SapPrListItemView, rawQuery: string): boolean {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return true;
  const numberText = `#${item.number}`;
  const transport = resolvePrTransportCode(item) ?? "";
  const author = resolveAuthorKey(item);
  const env = formatSapPrEnv(item.baseEnv);
  const objects = collectItemObjects(item).join(" ");
  const haystack =
    `${numberText} ${item.number} ${item.title} ${transport} ${author} ${env} ${objects}`.toLowerCase();
  return haystack.includes(needle);
}

export function countActiveSapPrFilters(filters: SapPrListFilterState): number {
  let count = 0;
  if (filters.state !== "all") count += 1;
  if (
    filters.transportMode === "none" ||
    (filters.transportMode === "specific" && Boolean(filters.transport?.trim()))
  ) {
    count += 1;
  }
  if (filters.objectQuery.trim().length > 0) count += 1;
  if (filters.author?.trim()) count += 1;
  if (filters.checks !== "all") count += 1;
  return count;
}

export function getSapPrFilterChips(filters: SapPrListFilterState): readonly SapPrListFilterChip[] {
  const chips: SapPrListFilterChip[] = [];
  if (filters.state !== "all") {
    chips.push({
      key: "state",
      label: "Состояние",
      value: SAP_PR_STATE_FILTER_LABELS[filters.state],
    });
  }
  if (filters.transportMode === "none") {
    chips.push({
      key: "transport",
      label: "Транспорт",
      value: "Без транспорта",
    });
  } else if (filters.transportMode === "specific" && filters.transport?.trim()) {
    chips.push({
      key: "transport",
      label: "Транспорт",
      value: filters.transport.trim().toUpperCase(),
    });
  }
  if (filters.objectQuery.trim().length > 0) {
    chips.push({
      key: "object",
      label: "Объект",
      value: filters.objectQuery.trim(),
    });
  }
  if (filters.author?.trim()) {
    chips.push({
      key: "author",
      label: "Автор",
      value: filters.author.trim(),
    });
  }
  if (filters.checks !== "all") {
    chips.push({
      key: "checks",
      label: "Проверки",
      value: SAP_PR_CHECKS_FILTER_LABELS[filters.checks],
    });
  }
  return chips;
}

export function collectSapPrFilterOptions(
  items: readonly SapPrListItemView[],
): SapPrListFacetOptions {
  const transports = new Set<string>();
  const authors = new Set<string>();
  const objects = new Set<string>();
  for (const item of items) {
    const code = resolvePrTransportCode(item)?.toUpperCase();
    if (code) transports.add(code);
    const author = resolveAuthorKey(item);
    if (author) authors.add(author);
    for (const objectName of collectItemObjects(item)) {
      if (!objectName.includes(" ")) objects.add(objectName.toUpperCase());
    }
  }
  return {
    transports: [...transports].sort(),
    authors: [...authors].sort(),
    objects: [...objects].sort(),
  };
}

export function filterAndSortSapPrList(
  items: readonly SapPrListItemView[],
  filters: SapPrListFilterState,
): readonly SapPrListItemView[] {
  const filtered = items.filter((item) => {
    if (!matchesStateFilter(item, filters.state)) return false;
    if (!matchesTransportFilter(item, filters)) return false;
    if (!matchesObjectFilter(item, filters.objectQuery)) return false;
    if (filters.author?.trim()) {
      if (resolveAuthorKey(item).toLowerCase() !== filters.author.trim().toLowerCase())
        return false;
    }
    if (filters.checks !== "all") {
      if (resolveChecksBucket(item) !== filters.checks) return false;
    }
    if (!matchesSearchQuery(item, filters.query)) return false;
    return true;
  });

  return [...filtered].sort((left, right) => {
    if (filters.sort === "number") return right.number - left.number;
    const leftRaw = filters.sort === "created" ? left.createdAt : left.updatedAt || left.createdAt;
    const rightRaw =
      filters.sort === "created" ? right.createdAt : right.updatedAt || right.createdAt;
    const leftMs = Date.parse(leftRaw);
    const rightMs = Date.parse(rightRaw);
    if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
      return rightMs - leftMs;
    }
    return right.number - left.number;
  });
}

export function groupSapPrList(items: readonly SapPrListItemView[]): readonly SapPrListGroup[] {
  const open: SapPrListItemView[] = [];
  const draft: SapPrListItemView[] = [];
  const history: SapPrListItemView[] = [];

  for (const item of items) {
    if (isSapPrDraft(item)) {
      draft.push(item);
    } else if (
      item.state === "merged" ||
      item.state === "closed" ||
      item.supersededByNumber !== undefined
    ) {
      history.push(item);
    } else {
      open.push(item);
    }
  }

  const groups: SapPrListGroup[] = [];
  if (open.length > 0) groups.push({ id: "open", title: "Открытые", items: open });
  if (draft.length > 0) groups.push({ id: "draft", title: "Черновики", items: draft });
  if (history.length > 0)
    groups.push({ id: "history", title: "История публикаций", items: history });
  return groups;
}

export function formatSapPrListTimestamp(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const now = new Date(nowMs);
  const date = new Date(ts);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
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

export function formatSapPrStateLabel(
  state: SapPrStatus,
  isDraft?: boolean,
  supersededByNumber?: number,
): string {
  if (supersededByNumber !== undefined) return "Замещён";
  if (state === "open" && isDraft) return "Черновик";
  if (state === "merged") return "Записан";
  if (state === "closed") return "Закрыт";
  if (state === "needs_attention") return "Требует сверки";
  if (state === "reconciling") return "Сверка";
  if (state === "checkpoint_pending") return "Ожидание чекпоинта";
  if (state === "merging") return "Запись в SAP";
  return "Открыт";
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
