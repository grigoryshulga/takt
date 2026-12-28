import type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { type AtomCommandResult, awaitAtomResult, isAtomCommandOutcomeUnknown } from "./runtime.ts";

export type PullRequestActionOutcomeSnapshot = Pick<
  PullRequestSummary,
  "state" | "isDraft" | "autoMergeEnabled" | "mergeQueue" | "headSha"
> & {
  readonly workflowApprovalsRequired?: number | undefined;
};

/** Whether a host snapshot confirms the requested action has already taken effect. */
export function didPullRequestActionApply(
  action: PullRequestAction,
  previous: Partial<PullRequestActionOutcomeSnapshot> | null,
  current: PullRequestActionOutcomeSnapshot,
): boolean {
  switch (action) {
    case "merge":
    case "enable-auto-merge":
      return (
        current.state === "merged" ||
        (previous?.autoMergeEnabled !== true && current.autoMergeEnabled === true) ||
        (previous?.mergeQueue === undefined && current.mergeQueue !== undefined)
      );
    case "disable-auto-merge":
      return (
        current.state === "open" &&
        current.autoMergeEnabled !== true &&
        current.mergeQueue === undefined
      );
    case "close":
      return current.state === "closed";
    case "reopen":
      return current.state === "open";
    case "ready":
      return current.state === "open" && previous?.isDraft === true && current.isDraft === false;
    case "draft":
      return current.state === "open" && previous?.isDraft === false && current.isDraft === true;
    case "update-branch":
      return (
        previous?.headSha !== undefined &&
        current.headSha !== undefined &&
        current.headSha !== previous.headSha
      );
    case "approve-workflows":
      return (
        (previous?.workflowApprovalsRequired ?? 0) > 0 &&
        (current.workflowApprovalsRequired ?? 0) === 0
      );
    case "revert":
    case "delete-branch":
      return false;
  }
}

/** Whether a failed RPC may still have applied on the host (socket drop, interrupt, or timeout). */
export function isUnknownPullRequestActionOutcome(
  result: AtomCommandResult<unknown, unknown>,
): boolean {
  if (isAtomCommandOutcomeUnknown(result)) return true;
  if (result._tag !== "Failure") return false;
  return result.cause.reasons.some(
    (reason) => reason._tag === "Fail" && Cause.isTimeoutError(reason.error),
  );
}

export interface PullRequestDetailAwaitedCandidate<E> {
  readonly reader: Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, E>>;
  readonly inner: Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, E>>;
  readonly before: PullRequestDetail | null;
}

function isAtomMounted(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>): boolean {
  return (registry.getNodes().get(atom)?.listeners.size ?? 0) > 0;
}

function readAtomValue<A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) {
  return Option.getOrUndefined(
    Option.flatMap(registry.getNodes().get(atom)?.valueOption() ?? Option.none(), (result) =>
      AsyncResult.value(result as AsyncResult.AsyncResult<A, unknown>),
    ),
  );
}

export function captureMountedPullRequestDetails<E>(
  registry: AtomRegistry.AtomRegistry,
  readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, E>>>,
  hostAnswerOf: (
    reader: Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, E>>,
  ) => Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, E>>,
): ReadonlyArray<PullRequestDetailAwaitedCandidate<E>> {
  return readers.flatMap((reader) => {
    const inner = hostAnswerOf(reader);
    if (!isAtomMounted(registry, reader) && !isAtomMounted(registry, inner)) return [];
    return [
      {
        reader,
        inner,
        before: readAtomValue<PullRequestDetail>(registry, inner) ?? null,
      },
    ];
  });
}

export function awaitPullRequestDetailsAfterAction<E>(
  registry: AtomRegistry.AtomRegistry,
  candidates: ReadonlyArray<PullRequestDetailAwaitedCandidate<E>>,
  action: PullRequestAction,
  stackNumber: number | undefined,
  reply: PullRequestSummary | undefined,
): Effect.Effect<void> {
  if (candidates.length === 0) return Effect.void;
  return Effect.forEach(
    candidates,
    ({ inner, before }) => {
      const current = registry.get(inner);
      if (reply === undefined) {
        return current.waiting ? awaitAtomResult(registry, inner).pipe(Effect.ignore) : Effect.void;
      }
      const after = readAtomValue<PullRequestDetail>(registry, inner) ?? null;
      const needsReread =
        before === null ||
        after === null ||
        (stackNumber === undefined &&
          action !== "revert" &&
          action !== "delete-branch" &&
          action !== "update-branch" &&
          action !== "approve-workflows" &&
          !didPullRequestActionApply(action, before, after));
      const waitingOnReread =
        current.waiting &&
        before !== null &&
        ((before.state === "closed" && reply.state === "open") ||
          (reply.headSha !== undefined && reply.headSha !== before.headSha));
      if (!needsReread && !waitingOnReread) return Effect.void;
      return awaitAtomResult(registry, inner, { refresh: needsReread && !current.waiting }).pipe(
        Effect.ignore,
      );
    },
    { concurrency: "unbounded", discard: true },
  );
}

export { captureMountedPullRequestDetails as capture, awaitPullRequestDetailsAfterAction as wait };
