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

export interface SapPrWakePrLike {
  readonly id: string;
  readonly number?: number | undefined;
  readonly title?: string | undefined;
  readonly state?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly headCommitOid?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly resolvedTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly commits?: ReadonlyArray<{ readonly oid?: string | undefined }> | undefined;
  readonly checks?: ReadonlyArray<SapPrWakePrCheckLike> | undefined;
  readonly reconcileReport?: { readonly conflictReason?: string | undefined } | undefined;
  readonly lastReconcile?: { readonly conflictReason?: string | undefined } | undefined;
  readonly mergeJob?: { readonly errorMessage?: string | undefined } | undefined;
}

export interface SapPrWakeReviewLike {
  readonly id?: string | undefined;
  readonly verdict?: string | undefined;
  readonly body?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly comments?:
    | ReadonlyArray<{
        readonly path?: string | undefined;
        readonly line?: number | undefined;
        readonly body?: string | undefined;
      }>
    | undefined;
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

function formatStateChangedMessage(input: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly state: "merged" | "closed" | "needs_attention";
  readonly title?: string | undefined;
  readonly transport?: string | undefined;
  readonly reason?: string | undefined;
}): string {
  const ref = prRefLabel(input.prId, input.prNumber);
  const titleSuffix = input.title ? ` «${input.title}»` : "";
  if (input.state === "merged") {
    const trSuffix = input.transport ? ` (транспорт ${input.transport})` : "";
    return `SAP ${ref}${titleSuffix} опубликован в SAP${trSuffix}.`;
  }
  if (input.state === "needs_attention") {
    const reasonSuffix = input.reason ? `: ${input.reason}` : "";
    return `SAP ${ref}${titleSuffix} требует внимания${reasonSuffix}.`;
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

function formatReviewSubmittedMessage(input: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly review: SapPrWakeReviewLike;
}): string {
  const ref = prRefLabel(input.prId, input.prNumber);
  const verdict = input.review.verdict;
  const verdictText =
    verdict === "approve"
      ? "одобрено"
      : verdict === "request-changes"
        ? "запрошены правки"
        : "оставлен комментарий";
  const lines: string[] = [`Ревью ${ref}: ${verdictText}.`];
  const body = asString(input.review.body);
  if (body) lines.push(body);
  if (Array.isArray(input.review.comments)) {
    for (const comment of input.review.comments) {
      const commentBody = asString(comment.body);
      if (!commentBody) continue;
      const path = asString(comment.path) ?? "";
      const line = typeof comment.line === "number" ? comment.line : 0;
      lines.push(`- ${path}:${line}: ${commentBody}`);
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

export function createSapPrAgentWakeReactor(
  deps: SapPrAgentWakeReactorDeps,
): SapPrAgentWakeReactorHandle {
  const lastStateByPrId = new Map<string, string>();
  const lastPrMetaByPrId = new Map<string, SapPrWakePrLike>();
  const seenCheckFailureKeys = new Set<string>();
  const seenStateKeys = new Set<string>();
  const seenReviewKeys = new Set<string>();
  const eventLock = Semaphore.makeUnsafe(1);
  let stateTransitionSeq = 0;
  let unsubscribeEvents: (() => void) | null = null;
  let pendingChain: Promise<void> = Promise.resolve();
  let disposed = false;

  const resolveTargetThreadId = Effect.fnUntraced(function* (input: {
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
  };

  const handlePrChanged = Effect.fnUntraced(function* (payload: Readonly<Record<string, unknown>>) {
    const rawPr = extractPrFromPayload(payload);
    const prId = asString(payload.prId) ?? rawPr?.id;
    if (!prId) return;
    const prevState = lastStateByPrId.get(prId);
    const prevMeta = lastPrMetaByPrId.get(prId);
    const nextState = asString(payload.state) ?? asString(rawPr?.state);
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

    const threadId = yield* resolveTargetThreadId({ prNumber, worktreePath, branch });
    if (threadId === null || disposed) return;

    // Only emit state_changed on a real transition relative to a previously known server snapshot.
    // Never emit on cold hydration or first sighting of an already closed/merged/needs_attention PR.
    if (
      nextState !== undefined &&
      TERMINAL_OR_ATTENTION_STATES.has(nextState) &&
      prevState !== undefined &&
      prevState !== nextState
    ) {
      const marker = asString(rawPr?.updatedAt) ?? String(++stateTransitionSeq);
      const stateKey = `${threadId}\n${prId}\nstate\n${nextState}\n${stateCommitOid}\n${marker}`;
      if (!seenStateKeys.has(stateKey)) {
        addBoundedSet(seenStateKeys, stateKey, MAX_SEEN_KEYS);
        const reason =
          asString(payload.reason) ??
          asString(rawPr?.reconcileReport?.conflictReason) ??
          asString(rawPr?.lastReconcile?.conflictReason) ??
          asString(rawPr?.mergeJob?.errorMessage);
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
        });
        yield* dispatchWake({ threadId, key: stateKey, text });
      }
    }

    // checks_failed requires a non-empty headCommitOid on the event PR and uses stable check.id signature.
    if (rawPr?.checks && rawPr.checks.length > 0 && checkCommitOid.length > 0) {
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
    const prId = asString(payload.prId);
    const rawReview = payload.review;
    if (!prId || !rawReview || typeof rawReview !== "object" || Array.isArray(rawReview)) {
      return;
    }
    const review = rawReview as SapPrWakeReviewLike;
    const prevMeta = lastPrMetaByPrId.get(prId);
    const prNumber = asNumber(payload.prNumber) ?? prevMeta?.number;
    const threadId = yield* resolveTargetThreadId({
      prNumber,
      worktreePath: asString(prevMeta?.worktreePath),
      branch: asString(prevMeta?.branch),
    });
    if (threadId === null || disposed) return;

    const reviewId =
      asString(review.id) ??
      `${asString(review.verdict) ?? "comment"}:${asString(review.createdAt) ?? ""}`;
    const reviewKey = `${threadId}\n${prId}\nreview\n${reviewId}`;
    if (seenReviewKeys.has(reviewKey)) return;
    addBoundedSet(seenReviewKeys, reviewKey, MAX_SEEN_KEYS);

    const text = formatReviewSubmittedMessage({ prId, prNumber, review });
    yield* dispatchWake({ threadId, key: reviewKey, text });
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
    seenCheckFailureKeys.clear();
    seenStateKeys.clear();
    seenReviewKeys.clear();
  };

  return { start, dispose, handleEvent, drain };
}
