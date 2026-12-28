import type { SapPrBridge, SapPrBridgeEvent } from "@sap-ade/t3-adapter";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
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
    | ReadonlyArray<{ readonly id?: string | undefined; readonly kind?: string | undefined }>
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

const TERMINAL_OR_ATTENTION = new Set(["merged", "closed", "needs_attention"]);
const MAX_PRS = 1_000;
const MAX_KEYS = 4_000;

function setBounded<K, V>(map: Map<K, V>, key: K, val: V) {
  map.delete(key);
  if (map.size >= MAX_PRS) {
    const old = map.keys().next().value;
    if (old !== undefined) map.delete(old);
  }
  map.set(key, val);
}
function addBounded(set: Set<string>, val: string) {
  if (set.has(val)) return;
  if (set.size >= MAX_KEYS) {
    const old = set.values().next().value;
    if (old !== undefined) set.delete(old);
  }
  set.add(val);
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const rec = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Readonly<Record<string, unknown>>)
    : undefined;
const tsMs = (v: unknown) => {
  const s = str(v);
  const p = s ? Date.parse(s) : Number.NaN;
  return Number.isFinite(p) ? p : undefined;
};
const isLegacyAtc = (c: SapPrWakePrCheckLike) => {
  const k = (str(c.kind) ?? str(c.id) ?? str(c.name) ?? "").toLowerCase();
  return k === "atc_gate" || k === "atc";
};
const checkId = (c: SapPrWakePrCheckLike) =>
  (str(c.id) ?? str(c.kind) ?? str(c.name) ?? "").toLowerCase();
const headOid = (pr?: SapPrWakePrLike) =>
  pr
    ? (str(pr.headCommitOid) ??
      (Array.isArray(pr.commits) ? str(pr.commits.at(-1)?.oid) : undefined) ??
      "")
    : "";
const prRef = (id: string, n?: number) =>
  n !== undefined ? `[PR#${n}](sap://pr/${n})` : `SAP PR (${id})`;
const isFailingRequired = (c: SapPrWakePrCheckLike) =>
  !isLegacyAtc(c) &&
  (c.required || c.blocking) &&
  (c.status === "failure" || c.status === "action-required");

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function normAttentionMsg(raw?: string, code?: string) {
  if (!raw) return undefined;
  let m = raw.replace(/\s+/gu, " ").trim();
  const http = code?.match(/^HTTP_(\d{3})$/u)?.[1];
  if (http)
    m = m
      .replace(
        new RegExp(`^SAP\\s+REST\\s+request\\s+returned\\s+HTTP\\s+${http}\\s*:\\s*`, "iu"),
        "",
      )
      .trim();
  if (!m || (code && m.toUpperCase() === code.toUpperCase())) return undefined;
  return m.length > 320 ? `${m.slice(0, 319).trimEnd()}…` : m;
}

function formatStateMsg(i: {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly state: "merged" | "closed" | "needs_attention";
  readonly title?: string | undefined;
  readonly transport?: string | undefined;
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}) {
  const ref = prRef(i.prId, i.prNumber);
  const title = i.title ? ` «${i.title}»` : "";
  if (i.state === "merged")
    return `SAP ${ref}${title} опубликован в SAP${i.transport ? ` (транспорт ${i.transport})` : ""}.`;
  if (i.state === "closed")
    return `SAP ${ref}${title} закрыт без публикации${i.reason ? `: ${i.reason}` : ""}.`;
  const code = str(i.errorCode)?.toUpperCase();
  const msg = normAttentionMsg(i.errorMessage, code);
  const exp = normAttentionMsg(i.reason, code);
  // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — errorMessage" in Russian wake copy.
  const detail = code && (msg ?? exp) ? `${code} — ${msg ?? exp}` : (exp ?? msg ?? code);
  return detail
    ? `SAP ${ref}${title} требует внимания: ${detail}${/[.…]$/u.test(detail) ? "" : "."}`
    : `SAP ${ref}${title} требует внимания.`;
}

function normVerdict(v?: string, d?: string): "approve" | "request-changes" | "comment" | null {
  for (const raw of [v, d]) {
    const l = raw?.toLowerCase();
    if (l === "approve" || l === "approved") return "approve";
    if (l === "request-changes" || l === "changes-requested" || l === "changes_requested")
      return "request-changes";
    if (l === "comment" || l === "commented" || l === "review-required" || l === "review_required")
      return "comment";
  }
  return null;
}

function collectInline(sources: ReadonlyArray<unknown>) {
  const seen = new Set<string>();
  const out: Array<{
    readonly path: string;
    readonly line?: number | undefined;
    readonly body: string;
  }> = [];
  const push = (path: string, line: number | undefined, body: string) => {
    const k = `${path}\0${line ?? ""}\0${body}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ path, ...(line !== undefined ? { line } : {}), body });
    }
  };
  for (const s of sources) {
    if (!Array.isArray(s)) continue;
    for (const e of s) {
      const r = rec(e);
      if (!r) continue;
      const p = str(r.path) ?? "",
        l = num(r.line),
        b = str(r.body);
      if (b) push(p, l, b);
      if (Array.isArray(r.comments)) {
        for (const n of r.comments) {
          const nr = rec(n);
          const nb = str(nr?.body);
          if (nb) push(str(nr?.path) ?? p, num(nr?.line) ?? l, nb);
        }
      }
    }
  }
  return out;
}

function extractAttention(payload: Readonly<Record<string, unknown>>, pr?: SapPrWakePrLike) {
  const pmj = rec(payload.mergeJob);
  const jobId =
    str(payload.jobId) ??
    str(pmj?.jobId) ??
    str(pmj?.id) ??
    str(pr?.mergeJob?.jobId) ??
    str(pr?.mergeJob?.id) ??
    str(pr?.lastMergeJob?.jobId) ??
    str(pr?.lastMergeJob?.id) ??
    str(pr?.activeJobId);
  const errorCode = (
    str(payload.errorCode) ??
    str(pmj?.errorCode) ??
    str(pr?.mergeJob?.errorCode) ??
    str(pr?.lastMergeJob?.errorCode)
  )?.toUpperCase();
  const errorMessage = normAttentionMsg(
    str(payload.errorMessage) ??
      str(pmj?.errorMessage) ??
      str(pr?.mergeJob?.errorMessage) ??
      str(pr?.lastMergeJob?.errorMessage) ??
      str(pr?.errors?.[0]?.message),
    errorCode,
  );
  const updatedAtMs =
    tsMs(payload.updatedAt) ??
    tsMs(pmj?.updatedAt) ??
    tsMs(pr?.updatedAt) ??
    tsMs(pr?.mergeJob?.updatedAt) ??
    tsMs(pr?.lastMergeJob?.updatedAt);
  return { jobId, errorCode, errorMessage, updatedAtMs };
}

const attKey = (prId: string, jobId?: string, code?: string) =>
  jobId || code ? `${prId}\nneeds_attention\n${jobId ?? ""}\n${code ?? ""}` : undefined;

export function createSapPrAgentWakeReactor(
  deps: SapPrAgentWakeReactorDeps,
): SapPrAgentWakeReactorHandle {
  const lastState = new Map<string, string>();
  const lastMeta = new Map<string, SapPrWakePrLike>();
  const lastAtt = new Map<
    string,
    {
      readonly jobId?: string | undefined;
      readonly errorCode?: string | undefined;
      readonly updatedAtMs?: number | undefined;
    }
  >();
  const seenChecks = new Set<string>(),
    seenStates = new Set<string>(),
    seenAtt = new Set<string>(),
    seenReviews = new Set<string>();
  const lock = Semaphore.makeUnsafe(1);
  let seq = 0,
    unsub: (() => void) | null = null,
    chain: Promise<void> = Promise.resolve(),
    disposed = false;

  const resolveThread = Effect.fnUntraced(function* (i: {
    readonly ownerThreadId?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly worktreePath?: string | undefined;
    readonly branch?: string | undefined;
  }): Effect.fn.Return<ThreadId | null> {
    const snap = yield* deps.projections.getShellSnapshot().pipe(Effect.orElseSucceed(() => null));
    const active = snap?.threads.filter((c) => c.deletedAt === null && c.archivedAt === null) ?? [];
    if (i.ownerThreadId) return active.find((c) => c.id === i.ownerThreadId)?.id ?? null;
    if (i.worktreePath) {
      const exp = deps.canonicalizePath(i.worktreePath);
      const m = active.find(
        (c) => c.worktreePath !== null && deps.canonicalizePath(c.worktreePath) === exp,
      );
      if (m) return m.id;
    }
    if (i.prNumber !== undefined) {
      const m = active.find((c) =>
        c.pullRequests?.some(
          (l) => l.host.trim().toLowerCase() === SAP_PR_HOST && l.number === i.prNumber,
        ),
      );
      if (m) return m.id;
    }
    return i.branch ? (active.find((c) => c.branch === i.branch)?.id ?? null) : null;
  });

  const dispatchWake = (threadId: ThreadId, key: string, text: string) => {
    const tok = stableHash(key);
    return deps.orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:sap-pr-wake:${tok}`),
        threadId,
        messageId: MessageId.make(`message:sap-pr-wake:${tok}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) => {
          deps.onError?.(cause);
          return Effect.logWarning("SAP PR wake dispatch failed", { threadId, cause });
        }),
      );
  };

  const seed = (pr: SapPrWakePrLike) => {
    const st = str(pr.state);
    if (st) setBounded(lastState, pr.id, st);
    setBounded(lastMeta, pr.id, pr);
    if (st === "needs_attention") {
      const m = extractAttention({}, pr);
      const k = attKey(pr.id, m.jobId, m.errorCode);
      if (k) addBounded(seenAtt, k);
      if (m.jobId || m.errorCode || m.updatedAtMs !== undefined) setBounded(lastAtt, pr.id, m);
    }
    const oid = headOid(pr);
    if (oid && Array.isArray(pr.checks)) {
      const ids = [
        ...new Set(pr.checks.filter(isFailingRequired).map(checkId).filter(Boolean)),
      ].sort();
      if (ids.length) addBounded(seenChecks, `${pr.id}\nchecks_failed\n${oid}\n${ids.join(",")}`);
    }
    for (const c of pr.comments ?? []) {
      const id = c.kind === "review" ? str(c.id) : undefined;
      if (id) addBounded(seenReviews, `${pr.id}\nreview\n${id}`);
    }
  };

  const handlePrChanged = Effect.fnUntraced(function* (payload: Readonly<Record<string, unknown>>) {
    const rawRec = rec(payload.pr);
    const rawPr = rawRec && str(rawRec.id) ? (rawRec as unknown as SapPrWakePrLike) : undefined;
    const prId = str(payload.prId) ?? rawPr?.id;
    if (!prId) return;
    const prevState = lastState.get(prId),
      prevMeta = lastMeta.get(prId);
    const nextState = str(payload.state) ?? str(rawPr?.state);
    const prNumber = num(payload.prNumber) ?? rawPr?.number ?? prevMeta?.number;
    const checkOid = headOid(rawPr);
    if (rawPr) setBounded(lastMeta, prId, rawPr);
    if (nextState) setBounded(lastState, prId, nextState);

    const threadId = yield* resolveThread({
      ownerThreadId: str(rawPr?.ownerThreadId) ?? str(prevMeta?.ownerThreadId),
      prNumber,
      worktreePath: str(rawPr?.worktreePath) ?? str(prevMeta?.worktreePath),
      branch: str(rawPr?.branch) ?? str(prevMeta?.branch),
    });
    if (!threadId || disposed) return;

    const att = nextState === "needs_attention" ? extractAttention(payload, rawPr) : undefined;
    const ak = att ? attKey(prId, att.jobId, att.errorCode) : undefined;
    if (nextState === "needs_attention" && prevState === undefined && att) {
      if (ak) addBounded(seenAtt, ak);
      if (att.jobId || att.errorCode || att.updatedAtMs !== undefined)
        setBounded(lastAtt, prId, att);
    }
    const isTransition = Boolean(
      nextState && TERMINAL_OR_ATTENTION.has(nextState) && prevState && prevState !== nextState,
    );
    const isNewAtt = Boolean(
      nextState === "needs_attention" && prevState === "needs_attention" && ak && !seenAtt.has(ak),
    );
    if (isTransition || isNewAtt) {
      let emit = !(nextState === "closed" && str(payload.actorKind)?.toLowerCase() === "agent");
      if (emit && nextState === "needs_attention" && att) {
        const prev = lastAtt.get(prId);
        if (
          (prev?.updatedAtMs !== undefined &&
            att.updatedAtMs !== undefined &&
            att.updatedAtMs < prev.updatedAtMs) ||
          (ak && seenAtt.has(ak))
        )
          emit = false;
        else {
          if (ak) addBounded(seenAtt, ak);
          if (att.jobId || att.errorCode || att.updatedAtMs !== undefined)
            setBounded(lastAtt, prId, att);
        }
      }
      if (emit) {
        const key = ak
          ? `${threadId}\n${ak}`
          : `${threadId}\n${prId}\nstate\n${nextState}\n${checkOid || headOid(prevMeta)}\n${str(rawPr?.updatedAt) ?? String(++seq)}`;
        if (!seenStates.has(key)) {
          addBounded(seenStates, key);
          yield* dispatchWake(
            threadId,
            key,
            formatStateMsg({
              prId,
              prNumber,
              state: nextState as "merged" | "closed" | "needs_attention",
              title: str(rawPr?.title) ?? str(prevMeta?.title),
              transport:
                str(rawPr?.resolvedTransport) ??
                str(rawPr?.transport) ??
                str(prevMeta?.resolvedTransport),
              reason:
                str(payload.reason) ??
                str(rawPr?.reconcileReport?.conflictReason) ??
                str(rawPr?.lastReconcile?.conflictReason),
              errorCode: att?.errorCode,
              errorMessage: att?.errorMessage,
            }),
          );
        }
      }
    }

    const effState = nextState ?? lastState.get(prId);
    if (effState !== "closed" && effState !== "merged" && rawPr?.checks?.length && checkOid) {
      const failing = rawPr.checks.filter(isFailingRequired);
      const ids = [...new Set(failing.map(checkId).filter(Boolean))].sort();
      if (ids.length) {
        const pk = `${prId}\nchecks_failed\n${checkOid}\n${ids.join(",")}`,
          tk = `${threadId}\n${pk}`;
        if (!seenChecks.has(pk) && !seenChecks.has(tk)) {
          addBounded(seenChecks, pk);
          addBounded(seenChecks, tk);
          const seenL = new Set<string>();
          const items = failing.flatMap((c) => {
            const id = checkId(c);
            if (!id || seenL.has(id)) return [];
            seenL.add(id);
            const s = str(c.summary) ?? str(c.description);
            const l = str(c.name) ?? str(c.kind) ?? id;
            return [s ? `${l} (${s})` : l];
          });
          yield* dispatchWake(
            threadId,
            tk,
            `Не пройдены обязательные проверки ${prRef(prId, prNumber)}: ${items.join(", ")}.`,
          );
        }
      }
    }
  });

  const handleReview = Effect.fnUntraced(function* (payload: Readonly<Record<string, unknown>>) {
    const rawRec = rec(payload.pr);
    const rawPr = rawRec && str(rawRec.id) ? (rawRec as unknown as SapPrWakePrLike) : undefined;
    const prId = str(payload.prId) ?? rawPr?.id;
    if (!prId) return;
    const rev = rec(payload.review) as SapPrWakeReviewLike | undefined;
    const sig = rec(payload.agentSignal);
    const verdict = normVerdict(
      str(rev?.verdict) ?? str(payload.verdict) ?? str(sig?.verdict),
      str(rev?.decision) ?? str(payload.decision) ?? str(sig?.decision),
    );
    if (verdict !== "comment" && verdict !== "request-changes") return;

    const prevMeta = lastMeta.get(prId);
    const prNumber = num(payload.prNumber) ?? rawPr?.number ?? prevMeta?.number;
    const threadId = yield* resolveThread({
      ownerThreadId:
        str(payload.ownerThreadId) ??
        str(sig?.ownerThreadId) ??
        str(sig?.threadId) ??
        str(rev?.ownerThreadId) ??
        str(rawPr?.ownerThreadId) ??
        str(prevMeta?.ownerThreadId),
      prNumber,
      worktreePath: str(rawPr?.worktreePath) ?? str(prevMeta?.worktreePath),
      branch: str(rawPr?.branch) ?? str(prevMeta?.branch),
    });
    if (!threadId || disposed) return;

    const body = str(rev?.body) ?? str(payload.body) ?? str(sig?.summary) ?? str(sig?.body);
    const inline = collectInline([
      rev?.comments,
      payload.inlineComments,
      payload.comments,
      payload.threads,
      payload.reviewThreads,
      sig?.inlineComments,
      sig?.comments,
    ]);
    const revId =
      str(rev?.id) ??
      str(payload.reviewId) ??
      str(sig?.reviewId) ??
      str(sig?.id) ??
      `${verdict}:${str(rev?.createdAt) ?? str(payload.createdAt) ?? ""}:${stableHash(`${body ?? ""}\n${inline.map((c) => `${c.path}:${c.line ?? ""}:${c.body}`).join("\n")}`)}`;
    const pk = `${prId}\nreview\n${revId}`,
      tk = `${threadId}\n${pk}`;
    if (seenReviews.has(pk) || seenReviews.has(tk)) return;
    addBounded(seenReviews, pk);
    addBounded(seenReviews, tk);

    const lines = [
      `Ревью ${prRef(prId, prNumber)}: ${verdict === "request-changes" ? "запрошены правки" : "оставлен комментарий"}.`,
      ...(body ? [body] : []),
      ...inline.map((c) =>
        c.path && c.line !== undefined
          ? `- ${c.path}:${c.line}: ${c.body}`
          : c.path
            ? `- ${c.path}: ${c.body}`
            : `- ${c.body}`,
      ),
    ];
    yield* dispatchWake(threadId, tk, lines.join("\n"));
  });

  const handleEvent = Effect.fn("SapPrAgentWakeReactor.handleEvent")(function* (
    ev: SapPrBridgeEvent,
  ) {
    if (disposed) return;
    yield* lock.withPermit(
      Effect.suspend(() =>
        disposed
          ? Effect.void
          : ev.topic === "sap.pr.changed"
            ? handlePrChanged(ev.payload)
            : ev.topic === "sap.pr.reviewSubmitted"
              ? handleReview(ev.payload)
              : Effect.void,
      ),
    );
  });

  return {
    handleEvent,
    drain: () => chain,
    start: Effect.fn("SapPrAgentWakeReactor.start")(function* () {
      if (disposed || unsub) return;
      const ctx = yield* Effect.context<never>();
      const seeded = yield* Effect.tryPromise({
        try: () => deps.prBridge.listPrs({ includeClosed: true, limit: 100 }),
        catch: (c) => ({
          _tag: "SapPrWakeHydrationError" as const,
          message: c instanceof Error ? c.message : String(c),
        }),
      }).pipe(
        Effect.catchCause((cause) => {
          deps.onError?.(cause);
          return Effect.logWarning("SAP PR wake hydration failed", { cause }).pipe(Effect.as(null));
        }),
      );
      for (const pr of seeded?.prs ?? seeded?.items ?? seeded?.pullRequests ?? [])
        seed(pr as SapPrWakePrLike);
      if (disposed) return;
      unsub = deps.prBridge.subscribePrEvents((ev) => {
        if (disposed) return;
        chain = chain
          .then(() =>
            Effect.runPromiseWith(ctx)(
              handleEvent(ev).pipe(
                Effect.catchCause((cause) => {
                  deps.onError?.(cause);
                  return Effect.logWarning("SAP PR wake event handling failed", {
                    topic: ev.topic,
                    cause,
                  });
                }),
              ),
            ),
          )
          .catch((e) => deps.onError?.(e));
      });
    }),
    dispose: () => {
      disposed = true;
      try {
        unsub?.();
      } catch {
        /* noop */
      }
      unsub = null;
      lastState.clear();
      lastMeta.clear();
      lastAtt.clear();
      seenChecks.clear();
      seenStates.clear();
      seenAtt.clear();
      seenReviews.clear();
    },
  };
}
