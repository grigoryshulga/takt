import type { SapPrBridge, SapPrBridgeEvent } from "@sap-ade/t3-adapter";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts";
import { SAP_PR_HOST } from "@t3tools/source-control-sap";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

export interface SapPrWakePrCheckLike {
  readonly id?: string | undefined;
  readonly kind?: string | undefined;
  readonly name?: string | undefined;
  readonly status?: string | undefined;
  readonly required?: boolean | undefined;
  readonly blocking?: boolean | undefined;
  readonly commitOid?: string | undefined;
  readonly summary?: string | undefined;
  readonly description?: string | undefined;
}

export interface SapPrWakeMergeJobLike {
  readonly jobId?: string | undefined;
  readonly id?: string | undefined;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly updatedAt?: string | undefined;
}

export interface SapPrWakePrLike {
  readonly id: string;
  readonly number?: number | undefined;
  readonly title?: string | undefined;
  readonly state?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly ownerThreadId?: string | undefined;
  readonly headCommitOid?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly resolvedTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly activeJobId?: string | null | undefined;
  readonly commits?: ReadonlyArray<{ readonly oid?: string | undefined }> | undefined;
  readonly checks?: ReadonlyArray<SapPrWakePrCheckLike> | undefined;
  readonly comments?:
    | ReadonlyArray<{
        readonly id?: string | undefined;
        readonly kind?: string | undefined;
      }>
    | undefined;
  readonly reconcileReport?: { readonly conflictReason?: string | undefined } | undefined;
  readonly lastReconcile?: { readonly conflictReason?: string | undefined } | undefined;
  readonly mergeJob?: SapPrWakeMergeJobLike | null | undefined;
  readonly lastMergeJob?: SapPrWakeMergeJobLike | null | undefined;
  readonly errors?: ReadonlyArray<{ readonly message?: string | null | undefined }> | undefined;
}

export interface SapPrWakeInlineCommentLike {
  readonly path?: string | undefined;
  readonly line?: number | undefined;
  readonly body?: string | undefined;
}

export interface SapPrWakeReviewLike {
  readonly id?: string | undefined;
  readonly verdict?: string | undefined;
  readonly decision?: string | undefined;
  readonly body?: string | undefined;
  readonly ownerThreadId?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly comments?: ReadonlyArray<SapPrWakeInlineCommentLike> | undefined;
}

export interface SapPrAgentWakeReactorDeps {
  readonly prBridge: Pick<SapPrBridge, "subscribePrEvents" | "listPrs">;
  readonly orchestrator: Pick<Orchestrator.OrchestratorV2["Service"], "dispatch">;
  readonly projections: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getShellSnapshot">;
  readonly canonicalizePath: (rawPath: string) => string;
  readonly onError?: (error: unknown) => void;
}

export interface SapPrAgentWakeReactorHandle {
  readonly start: () => Effect.Effect<void>;
  readonly dispose: () => void;
  readonly handleEvent: (event: SapPrBridgeEvent) => Effect.Effect<void>;
  readonly drain: () => Promise<void>;
}

const TERMINAL_OR_ATTENTION_STATES = new Set(["merged", "closed", "needs_attention"]);
const MAX_TRACKED_PRS = 1_000;
const MAX_SEEN_KEYS = 4_000;
const MAX_ATTENTION_ERROR_MESSAGE_LENGTH = 320;

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

function addBoundedSet<T>(set: Set<T>, value: T, limit: number): void {
  if (set.has(value)) return;
  if (set.size >= limit) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isLegacyAtcCheck(check: SapPrWakePrCheckLike): boolean {
  const key = (
    asString(check.kind) ??
    asString(check.id) ??
    asString(check.name) ??
    ""
  ).toLowerCase();
  return key === "atc_gate" || key === "atc";
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function resolveHeadCommitOid(pr: SapPrWakePrLike | undefined): string {
  if (!pr) return "";
  const direct = asString(pr.headCommitOid);
  if (direct) return direct;
  if (Array.isArray(pr.commits) && pr.commits.length > 0) {
    return asString(pr.commits.at(-1)?.oid) ?? "";
  }
  return "";
}

function canonicalCheckId(check: SapPrWakePrCheckLike): string {
  // Prefer stable wire `check.id` over localized `check.name` so UI wording/casing never changes dedup keys.
  return (asString(check.id) ?? asString(check.kind) ?? asString(check.name) ?? "").toLowerCase();
}

function prRefLabel(prId: string, prNumber: number | undefined): string {
  return prNumber !== undefined ? `[PR#${prNumber}](sap://pr/${prNumber})` : `SAP PR (${prId})`;
}

function normalizeAttentionErrorMessage(
  rawMessage: string | undefined,
  errorCode: string | undefined,
): string | undefined {
  if (!rawMessage) return undefined;
  let normalized = rawMessage.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;

  const httpMatch = errorCode?.match(/^HTTP_(\d{3})$/u);
  if (httpMatch?.[1]) {
    normalized = normalized
      .replace(
        new RegExp(`^SAP\\s+REST\\s+request\\s+returned\\s+HTTP\\s+${httpMatch[1]}\\s*:\\s*`, "iu"),
        "",
      )
      .trim();
  }
  if (!normalized) return undefined;
  if (errorCode && normalized.toUpperCase() === errorCode.toUpperCase()) {
    return undefined;
  }
  if (normalized.length > MAX_ATTENTION_ERROR_MESSAGE_LENGTH) {
    normalized = `${normalized.slice(0, MAX_ATTENTION_ERROR_MESSAGE_LENGTH - 1).trimEnd()}…`;
  }
  return normalized;
}

function formatAttentionReason(input: {
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}): string | undefined {
  const code = asString(input.errorCode)?.toUpperCase();
  const message = normalizeAttentionErrorMessage(input.errorMessage, code);
  if (code && message) {
    // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — errorMessage" in Russian wake copy.
    return `${code} — ${message}`;
  }
  const explicitReason = normalizeAttentionErrorMessage(input.reason, code);
  if (code && explicitReason) {
    // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — reason" in Russian wake copy.
    return `${code} — ${explicitReason}`;
  }
  return explicitReason ?? message ?? code;
}

function formatStateChangedMessage(input: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly state: "merged" | "closed" | "needs_attention";
  readonly title?: string | undefined;
  readonly transport?: string | undefined;
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}): string {
  const ref = prRefLabel(input.prId, input.prNumber);
  const titleSuffix = input.title ? ` «${input.title}»` : "";
  if (input.state === "merged") {
    const trSuffix = input.transport ? ` (транспорт ${input.transport})` : "";
    return `SAP ${ref}${titleSuffix} опубликован в SAP${trSuffix}.`;
  }
  if (input.state === "needs_attention") {
    const detail = formatAttentionReason({
      reason: input.reason,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    });
    if (!detail) {
      return `SAP ${ref}${titleSuffix} требует внимания.`;
    }
    const punctuation = /[.…]$/u.test(detail) ? "" : ".";
    return `SAP ${ref}${titleSuffix} требует внимания: ${detail}${punctuation}`;
  }
  const reasonSuffix = input.reason ? `: ${input.reason}` : "";
  return `SAP ${ref}${titleSuffix} закрыт без публикации${reasonSuffix}.`;
}

function formatChecksFailedMessage(input: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly failedChecks: ReadonlyArray<{
    readonly label: string;
    readonly summary?: string | undefined;
  }>;
}): string {
  const ref = prRefLabel(input.prId, input.prNumber);
  const items = input.failedChecks
    .map((item) => (item.summary ? `${item.label} (${item.summary})` : item.label))
    .join(", ");
  return `Не пройдены обязательные проверки ${ref}: ${items}.`;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function normalizeReviewVerdict(
  rawVerdict: string | undefined,
  rawDecision: string | undefined,
): "approve" | "request-changes" | "comment" | null {
  const verdict = rawVerdict?.toLowerCase();
  if (verdict === "approve" || verdict === "approved") return "approve";
  if (
    verdict === "request-changes" ||
    verdict === "changes-requested" ||
    verdict === "changes_requested"
  ) {
    return "request-changes";
  }
  if (verdict === "comment" || verdict === "commented") return "comment";

  const decision = rawDecision?.toLowerCase();
  if (decision === "approved" || decision === "approve") return "approve";
  if (
    decision === "changes-requested" ||
    decision === "changes_requested" ||
    decision === "request-changes"
  ) {
    return "request-changes";
  }
  if (
    decision === "commented" ||
    decision === "comment" ||
    decision === "review-required" ||
    decision === "review_required"
  ) {
    return "comment";
  }
  return null;
}

function collectInlineComments(sources: ReadonlyArray<unknown>): ReadonlyArray<{
  readonly path: string;
  readonly line?: number | undefined;
  readonly body: string;
}> {
  const seen = new Set<string>();
  const collected: Array<{
    readonly path: string;
    readonly line?: number | undefined;
    readonly body: string;
  }> = [];

  const pushComment = (path: string, line: number | undefined, body: string) => {
    const key = `${path}\0${line ?? ""}\0${body}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push({ path, ...(line !== undefined ? { line } : {}), body });
  };

  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    for (const entry of source) {
      const record = asRecord(entry);
      if (!record) continue;
      const path = asString(record.path) ?? "";
      const line = asNumber(record.line);
      const directBody = asString(record.body);
      if (directBody) {
        pushComment(path, line, directBody);
      }
      if (Array.isArray(record.comments)) {
        for (const nested of record.comments) {
          const nestedRecord = asRecord(nested);
          if (!nestedRecord) continue;
          const nestedBody = asString(nestedRecord.body);
          if (!nestedBody) continue;
          pushComment(
            asString(nestedRecord.path) ?? path,
            asNumber(nestedRecord.line) ?? line,
            nestedBody,
          );
        }
      }
    }
  }

  return collected;
}

function formatReviewSubmittedMessage(input: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly verdict: "comment" | "request-changes";
  readonly body?: string | undefined;
  readonly inlineComments: ReadonlyArray<{
    readonly path: string;
    readonly line?: number | undefined;
    readonly body: string;
  }>;
}): string {
  const ref = prRefLabel(input.prId, input.prNumber);
  const verdictText =
    input.verdict === "request-changes" ? "запрошены правки" : "оставлен комментарий";
  const lines: string[] = [`Ревью ${ref}: ${verdictText}.`];
  const body = asString(input.body);
  if (body) lines.push(body);
  for (const comment of input.inlineComments) {
    if (comment.path && comment.line !== undefined) {
      lines.push(`- ${comment.path}:${comment.line}: ${comment.body}`);
    } else if (comment.path) {
      lines.push(`- ${comment.path}: ${comment.body}`);
    } else {
      lines.push(`- ${comment.body}`);
    }
  }
  return lines.join("\n");
}

function extractPrFromPayload(
  payload: Readonly<Record<string, unknown>>,
): SapPrWakePrLike | undefined {
  const raw = payload.pr;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as SapPrWakePrLike;
  return typeof record.id === "string" && record.id.trim().length > 0 ? record : undefined;
}

function asTimestampMs(value: unknown): number | undefined {
  const text = asString(value);
  if (!text) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function extractAttentionMeta(
  payload: Readonly<Record<string, unknown>>,
  pr: SapPrWakePrLike | undefined,
): {
  readonly jobId?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly updatedAtMs?: number | undefined;
} {
  const payloadMergeJob = asRecord(payload.mergeJob);
  const jobId =
    asString(payload.jobId) ??
    asString(payloadMergeJob?.jobId) ??
    asString(payloadMergeJob?.id) ??
    asString(pr?.mergeJob?.jobId) ??
    asString(pr?.mergeJob?.id) ??
    asString(pr?.lastMergeJob?.jobId) ??
    asString(pr?.lastMergeJob?.id) ??
    asString(pr?.activeJobId);
  const rawErrorCode =
    asString(payload.errorCode) ??
    asString(payloadMergeJob?.errorCode) ??
    asString(pr?.mergeJob?.errorCode) ??
    asString(pr?.lastMergeJob?.errorCode);
  const errorCode = rawErrorCode?.toUpperCase();
  const rawErrorMessage =
    asString(payload.errorMessage) ??
    asString(payloadMergeJob?.errorMessage) ??
    asString(pr?.mergeJob?.errorMessage) ??
    asString(pr?.lastMergeJob?.errorMessage) ??
    asString(pr?.errors?.[0]?.message);
  const errorMessage = normalizeAttentionErrorMessage(rawErrorMessage, errorCode);
  const updatedAtMs =
    asTimestampMs(payload.updatedAt) ??
    asTimestampMs(payloadMergeJob?.updatedAt) ??
    asTimestampMs(pr?.updatedAt) ??
    asTimestampMs(pr?.mergeJob?.updatedAt) ??
    asTimestampMs(pr?.lastMergeJob?.updatedAt);
  return { jobId, errorCode, errorMessage, updatedAtMs };
}

function attentionDedupKey(
  prId: string,
  jobId: string | undefined,
  errorCode: string | undefined,
): string | undefined {
  if (!jobId && !errorCode) return undefined;
  return `${prId}\nneeds_attention\n${jobId ?? ""}\n${errorCode ?? ""}`;
}

export function createSapPrAgentWakeReactor(
  deps: SapPrAgentWakeReactorDeps,
): SapPrAgentWakeReactorHandle {
  const lastStateByPrId = new Map<string, string>();
  const lastPrMetaByPrId = new Map<string, SapPrWakePrLike>();
  const lastAttentionByPrId = new Map<
    string,
    {
      readonly jobId?: string | undefined;
      readonly errorCode?: string | undefined;
      readonly updatedAtMs?: number | undefined;
    }
  >();
  const seenCheckFailureKeys = new Set<string>();
  const seenStateKeys = new Set<string>();
  const seenAttentionJobErrorKeys = new Set<string>();
  const seenReviewKeys = new Set<string>();
  const eventLock = Semaphore.makeUnsafe(1);
  let stateTransitionSeq = 0;
  let unsubscribeEvents: (() => void) | null = null;
  let pendingChain: Promise<void> = Promise.resolve();
  let disposed = false;

  const resolveTargetThreadId = Effect.fnUntraced(function* (input: {
    readonly ownerThreadId?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly worktreePath?: string | undefined;
    readonly branch?: string | undefined;
  }): Effect.fn.Return<ThreadId | null> {
    const snapshot = yield* deps.projections
      .getShellSnapshot()
      .pipe(Effect.orElseSucceed(() => null));
    if (snapshot === null) return null;
    const activeThreads = snapshot.threads.filter(
      (candidate) => candidate.deletedAt === null && candidate.archivedAt === null,
    );
    if (input.ownerThreadId) {
      const byOwner = activeThreads.find((candidate) => candidate.id === input.ownerThreadId);
      return byOwner !== undefined ? byOwner.id : null;
    }
    if (input.worktreePath) {
      const expected = deps.canonicalizePath(input.worktreePath);
      const byPath = activeThreads.find(
        (candidate) =>
          candidate.worktreePath !== null &&
          deps.canonicalizePath(candidate.worktreePath) === expected,
      );
      if (byPath !== undefined) return byPath.id;
    }
    if (input.prNumber !== undefined) {
      const byLink = activeThreads.find((candidate) =>
        candidate.pullRequests?.some(
          (link) =>
            link.host.trim().toLowerCase() === SAP_PR_HOST && link.number === input.prNumber,
        ),
      );
      if (byLink !== undefined) return byLink.id;
    }
    if (input.branch) {
      const byBranch = activeThreads.find((candidate) => candidate.branch === input.branch);
      if (byBranch !== undefined) return byBranch.id;
    }
    return null;
  });

  const dispatchWake = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly key: string;
    readonly text: string;
  }) {
    const idToken = stableHash(input.key);
    yield* deps.orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:sap-pr-wake:${idToken}`),
        threadId: input.threadId,
        messageId: MessageId.make(`message:sap-pr-wake:${idToken}`),
        text: input.text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) => {
          deps.onError?.(cause);
          return Effect.logWarning("SAP PR wake dispatch failed", {
            threadId: input.threadId,
            cause,
          });
        }),
      );
  });

  const seedFromPrSnapshot = (pr: SapPrWakePrLike): void => {
    const state = asString(pr.state);
    if (state) {
      setBoundedMap(lastStateByPrId, pr.id, state, MAX_TRACKED_PRS);
    }
    setBoundedMap(lastPrMetaByPrId, pr.id, pr, MAX_TRACKED_PRS);
    if (state === "needs_attention") {
      const meta = extractAttentionMeta({}, pr);
      const dedupKey = attentionDedupKey(pr.id, meta.jobId, meta.errorCode);
      if (dedupKey) {
        addBoundedSet(seenAttentionJobErrorKeys, dedupKey, MAX_SEEN_KEYS);
      }
      if (meta.jobId || meta.errorCode || meta.updatedAtMs !== undefined) {
        setBoundedMap(lastAttentionByPrId, pr.id, meta, MAX_TRACKED_PRS);
      }
    }
    const headCommitOid = resolveHeadCommitOid(pr);
    if (headCommitOid && Array.isArray(pr.checks)) {
      const failedIds = [
        ...new Set(
          pr.checks
            .filter(
              (c) =>
                !isLegacyAtcCheck(c) &&
                (c.required === true || c.blocking === true) &&
                (c.status === "failure" || c.status === "action-required"),
            )
            .map((c) => canonicalCheckId(c))
            .filter(Boolean),
        ),
      ].sort();
      if (failedIds.length > 0) {
        addBoundedSet(
          seenCheckFailureKeys,
          `${pr.id}\nchecks_failed\n${headCommitOid}\n${failedIds.join(",")}`,
          MAX_SEEN_KEYS,
        );
      }
    }
    if (Array.isArray(pr.comments)) {
      for (const comment of pr.comments) {
        if (comment.kind !== "review") continue;
        const reviewId = asString(comment.id);
        if (reviewId) {
          addBoundedSet(seenReviewKeys, `${pr.id}\nreview\n${reviewId}`, MAX_SEEN_KEYS);
        }
      }
    }
  };

  const handlePrChanged = Effect.fnUntraced(function* (payload: Readonly<Record<string, unknown>>) {
    const rawPr = extractPrFromPayload(payload);
    const prId = asString(payload.prId) ?? rawPr?.id;
    if (!prId) return;
    const prevState = lastStateByPrId.get(prId);
    const prevMeta = lastPrMetaByPrId.get(prId);
    const nextState = asString(payload.state) ?? asString(rawPr?.state);
    const actorKind = asString(payload.actorKind)?.toLowerCase();
    const prNumber = asNumber(payload.prNumber) ?? rawPr?.number ?? prevMeta?.number;
    const worktreePath = asString(rawPr?.worktreePath) ?? asString(prevMeta?.worktreePath);
    const branch = asString(rawPr?.branch) ?? asString(prevMeta?.branch);
    const stateCommitOid = resolveHeadCommitOid(rawPr) || resolveHeadCommitOid(prevMeta);
    // Strict: checks_failed must inspect only the event's own PR commit, never fall back to prevMeta.
    const checkCommitOid = resolveHeadCommitOid(rawPr);

    if (rawPr) {
      setBoundedMap(lastPrMetaByPrId, prId, rawPr, MAX_TRACKED_PRS);
    }
    if (nextState) {
      setBoundedMap(lastStateByPrId, prId, nextState, MAX_TRACKED_PRS);
    }

    const threadId = yield* resolveTargetThreadId({
      ownerThreadId: asString(rawPr?.ownerThreadId) ?? asString(prevMeta?.ownerThreadId),
      prNumber,
      worktreePath,
      branch,
    });
    if (threadId === null || disposed) return;

    // Only emit state_changed on a real transition relative to a previously known server snapshot,
    // or when a needs_attention PR reports a new (jobId, errorCode) failure pair.
    // Never emit on cold hydration or first sighting of an already closed/merged/needs_attention PR.
    const attentionMeta =
      nextState === "needs_attention" ? extractAttentionMeta(payload, rawPr) : undefined;
    const attentionKey =
      attentionMeta !== undefined
        ? attentionDedupKey(prId, attentionMeta.jobId, attentionMeta.errorCode)
        : undefined;
    const isRealTransition =
      nextState !== undefined &&
      TERMINAL_OR_ATTENTION_STATES.has(nextState) &&
      prevState !== undefined &&
      prevState !== nextState;
    const isNewAttentionJobError =
      nextState === "needs_attention" &&
      prevState === "needs_attention" &&
      attentionKey !== undefined &&
      !seenAttentionJobErrorKeys.has(attentionKey);
    if (nextState === "needs_attention" && prevState === undefined && attentionMeta !== undefined) {
      // Seed first live sighting so a later open -> needs_attention bounce for the same job/error never replays.
      if (attentionKey !== undefined) {
        addBoundedSet(seenAttentionJobErrorKeys, attentionKey, MAX_SEEN_KEYS);
      }
      if (
        attentionMeta.jobId ||
        attentionMeta.errorCode ||
        attentionMeta.updatedAtMs !== undefined
      ) {
        setBoundedMap(lastAttentionByPrId, prId, attentionMeta, MAX_TRACKED_PRS);
      }
    }
    if (isRealTransition || isNewAttentionJobError) {
      let shouldEmit = true;
      if (nextState === "closed" && actorKind === "agent") {
        shouldEmit = false;
      }
      if (nextState === "needs_attention" && attentionMeta !== undefined) {
        const lastAttention = lastAttentionByPrId.get(prId);
        // Never replay an older needs_attention error (e.g. stale STALE_SOURCE) over a newer one.
        const isStaleError =
          lastAttention?.updatedAtMs !== undefined &&
          attentionMeta.updatedAtMs !== undefined &&
          attentionMeta.updatedAtMs < lastAttention.updatedAtMs;
        if (isStaleError) {
          shouldEmit = false;
        } else if (attentionKey !== undefined && seenAttentionJobErrorKeys.has(attentionKey)) {
          shouldEmit = false;
        } else if (attentionKey !== undefined) {
          addBoundedSet(seenAttentionJobErrorKeys, attentionKey, MAX_SEEN_KEYS);
        }
        if (
          shouldEmit &&
          (attentionMeta.jobId ||
            attentionMeta.errorCode ||
            attentionMeta.updatedAtMs !== undefined)
        ) {
          setBoundedMap(lastAttentionByPrId, prId, attentionMeta, MAX_TRACKED_PRS);
        }
      }
      if (shouldEmit) {
        const marker = asString(rawPr?.updatedAt) ?? String(++stateTransitionSeq);
        const stateKey =
          attentionKey !== undefined
            ? `${threadId}\n${attentionKey}`
            : `${threadId}\n${prId}\nstate\n${nextState}\n${stateCommitOid}\n${marker}`;
        if (!seenStateKeys.has(stateKey)) {
          addBoundedSet(seenStateKeys, stateKey, MAX_SEEN_KEYS);
          const reason =
            asString(payload.reason) ??
            asString(rawPr?.reconcileReport?.conflictReason) ??
            asString(rawPr?.lastReconcile?.conflictReason);
          const transport =
            asString(rawPr?.resolvedTransport) ??
            asString(rawPr?.transport) ??
            asString(prevMeta?.resolvedTransport);
          const text = formatStateChangedMessage({
            prId,
            prNumber,
            state: nextState as "merged" | "closed" | "needs_attention",
            title: asString(rawPr?.title) ?? asString(prevMeta?.title),
            transport,
            reason,
            errorCode: attentionMeta?.errorCode,
            errorMessage: attentionMeta?.errorMessage,
          });
          yield* dispatchWake({ threadId, key: stateKey, text });
        }
      }
    }

    // checks_failed requires a non-empty headCommitOid on the event PR and uses stable check.id signature.
    // Never wake the agent for delayed checks_failed events on already closed/merged PRs.
    const effectiveState = nextState ?? lastStateByPrId.get(prId);
    if (
      effectiveState !== "closed" &&
      effectiveState !== "merged" &&
      rawPr?.checks &&
      rawPr.checks.length > 0 &&
      checkCommitOid.length > 0
    ) {
      const failingChecks = rawPr.checks.filter(
        (c) =>
          !isLegacyAtcCheck(c) &&
          (c.required === true || c.blocking === true) &&
          (c.status === "failure" || c.status === "action-required"),
      );
      if (failingChecks.length > 0) {
        const canonicalIds = [
          ...new Set(failingChecks.map((c) => canonicalCheckId(c)).filter(Boolean)),
        ].sort();
        if (canonicalIds.length > 0) {
          const checkSignature = canonicalIds.join(",");
          const prCheckKey = `${prId}\nchecks_failed\n${checkCommitOid}\n${checkSignature}`;
          const threadCheckKey = `${threadId}\n${prCheckKey}`;
          if (!seenCheckFailureKeys.has(prCheckKey) && !seenCheckFailureKeys.has(threadCheckKey)) {
            addBoundedSet(seenCheckFailureKeys, prCheckKey, MAX_SEEN_KEYS);
            addBoundedSet(seenCheckFailureKeys, threadCheckKey, MAX_SEEN_KEYS);
            const seenLabels = new Set<string>();
            const formattedChecks: Array<{
              readonly label: string;
              readonly summary?: string | undefined;
            }> = [];
            for (const c of failingChecks) {
              const id = canonicalCheckId(c);
              if (!id || seenLabels.has(id)) continue;
              seenLabels.add(id);
              formattedChecks.push({
                label: asString(c.name) ?? asString(c.kind) ?? id,
                summary: asString(c.summary) ?? asString(c.description),
              });
            }
            const text = formatChecksFailedMessage({
              prId,
              prNumber,
              failedChecks: formattedChecks,
            });
            yield* dispatchWake({ threadId, key: threadCheckKey, text });
          }
        }
      }
    }
  });

  const handleReviewSubmitted = Effect.fnUntraced(function* (
    payload: Readonly<Record<string, unknown>>,
  ) {
    const rawPr = extractPrFromPayload(payload);
    const prId = asString(payload.prId) ?? rawPr?.id;
    if (!prId) return;
    const rawReview = asRecord(payload.review) as SapPrWakeReviewLike | undefined;
    const agentSignal = asRecord(payload.agentSignal);

    const verdict = normalizeReviewVerdict(
      asString(rawReview?.verdict) ?? asString(payload.verdict) ?? asString(agentSignal?.verdict),
      asString(rawReview?.decision) ??
        asString(payload.decision) ??
        asString(agentSignal?.decision),
    );
    if (verdict !== "comment" && verdict !== "request-changes") return;

    const prevMeta = lastPrMetaByPrId.get(prId);
    const prNumber = asNumber(payload.prNumber) ?? rawPr?.number ?? prevMeta?.number;
    const ownerThreadId =
      asString(payload.ownerThreadId) ??
      asString(agentSignal?.ownerThreadId) ??
      asString(agentSignal?.threadId) ??
      asString(rawReview?.ownerThreadId) ??
      asString(rawPr?.ownerThreadId) ??
      asString(prevMeta?.ownerThreadId);
    const threadId = yield* resolveTargetThreadId({
      ownerThreadId,
      prNumber,
      worktreePath: asString(rawPr?.worktreePath) ?? asString(prevMeta?.worktreePath),
      branch: asString(rawPr?.branch) ?? asString(prevMeta?.branch),
    });
    if (threadId === null || disposed) return;

    const summaryBody =
      asString(rawReview?.body) ??
      asString(payload.body) ??
      asString(agentSignal?.summary) ??
      asString(agentSignal?.body);
    const inlineComments = collectInlineComments([
      rawReview?.comments,
      payload.inlineComments,
      payload.comments,
      payload.threads,
      payload.reviewThreads,
      agentSignal?.inlineComments,
      agentSignal?.comments,
    ]);

    const explicitReviewId =
      asString(rawReview?.id) ??
      asString(payload.reviewId) ??
      asString(agentSignal?.reviewId) ??
      asString(agentSignal?.id);
    const createdAt = asString(rawReview?.createdAt) ?? asString(payload.createdAt) ?? "";
    const contentSignature = `${summaryBody ?? ""}\n${inlineComments
      .map((c) => `${c.path}:${c.line ?? ""}:${c.body}`)
      .join("\n")}`;
    const reviewId = explicitReviewId ?? `${verdict}:${createdAt}:${stableHash(contentSignature)}`;
    const prReviewKey = `${prId}\nreview\n${reviewId}`;
    const threadReviewKey = `${threadId}\n${prReviewKey}`;
    if (seenReviewKeys.has(prReviewKey) || seenReviewKeys.has(threadReviewKey)) return;
    addBoundedSet(seenReviewKeys, prReviewKey, MAX_SEEN_KEYS);
    addBoundedSet(seenReviewKeys, threadReviewKey, MAX_SEEN_KEYS);

    const text = formatReviewSubmittedMessage({
      prId,
      prNumber,
      verdict,
      body: summaryBody,
      inlineComments,
    });
    yield* dispatchWake({ threadId, key: threadReviewKey, text });
  });

  const handleEvent = Effect.fn("SapPrAgentWakeReactor.handleEvent")(function* (
    event: SapPrBridgeEvent,
  ) {
    if (disposed) return;
    yield* eventLock.withPermit(
      Effect.suspend(() => {
        if (disposed) return Effect.void;
        if (event.topic === "sap.pr.changed") {
          return handlePrChanged(event.payload);
        }
        if (event.topic === "sap.pr.reviewSubmitted") {
          return handleReviewSubmitted(event.payload);
        }
        return Effect.void;
      }),
    );
  });

  const start = Effect.fn("SapPrAgentWakeReactor.start")(function* () {
    if (disposed || unsubscribeEvents !== null) return;
    const effectContext = yield* Effect.context<never>();
    // Seed existing PR state before processing live transitions so startup/reconnect never replays old closures/failures.
    const seeded = yield* Effect.tryPromise({
      try: () => deps.prBridge.listPrs({ includeClosed: true, limit: 100 }),
      catch: (cause) => ({
        _tag: "SapPrWakeHydrationError" as const,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    }).pipe(
      Effect.catchCause((cause) => {
        deps.onError?.(cause);
        return Effect.logWarning("SAP PR wake hydration failed", { cause }).pipe(Effect.as(null));
      }),
    );
    if (seeded !== null) {
      const items = seeded.prs ?? seeded.items ?? seeded.pullRequests ?? [];
      for (const pr of items) {
        seedFromPrSnapshot(pr as SapPrWakePrLike);
      }
    }
    if (disposed) return;
    unsubscribeEvents = deps.prBridge.subscribePrEvents((event) => {
      if (disposed) return;
      pendingChain = pendingChain
        .then(() =>
          Effect.runPromiseWith(effectContext)(
            handleEvent(event).pipe(
              Effect.catchCause((cause) => {
                deps.onError?.(cause);
                return Effect.logWarning("SAP PR wake event handling failed", {
                  topic: event.topic,
                  cause,
                });
              }),
            ),
          ),
        )
        .catch((error) => {
          deps.onError?.(error);
        });
    });
  });

  const drain = (): Promise<void> => pendingChain;

  const dispose = () => {
    disposed = true;
    if (unsubscribeEvents !== null) {
      try {
        unsubscribeEvents();
      } catch {
        // Ignore unsubscribe failures during teardown.
      }
      unsubscribeEvents = null;
    }
    lastStateByPrId.clear();
    lastPrMetaByPrId.clear();
    lastAttentionByPrId.clear();
    seenCheckFailureKeys.clear();
    seenStateKeys.clear();
    seenAttentionJobErrorKeys.clear();
    seenReviewKeys.clear();
  };

  return { start, dispose, handleEvent, drain };
}
