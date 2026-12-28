import {
  didPullRequestActionApply,
  isUnknownPullRequestActionOutcome,
  pullRequestHostAnswer,
} from "@t3tools/client-runtime/state/pull-requests";
import {
  type AtomCommandResult,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestRef,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";
import { useRef, useState } from "react";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import { readEnvironment } from "~/state/environments";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { pullRequestActionNeedsHostRefresh } from "./pullRequestDetail.logic";

type DetailAtom = Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, unknown>>;
type ActionResult = AtomCommandResult<PullRequestSummary | undefined, unknown>;
type ActionFailure = Extract<ActionResult, { readonly _tag: "Failure" }>;

export type SettledPullRequestAction =
  | {
      readonly status: "applied";
      readonly reply: PullRequestSummary | undefined;
      readonly clarified: boolean;
    }
  | {
      readonly status: "failed";
      readonly failure: ActionFailure;
      readonly clarified: boolean;
    };

type PreviousPullRequestSnapshot = Partial<
  Pick<PullRequestSummary, "state" | "isDraft" | "autoMergeEnabled" | "mergeQueue" | "headSha"> & {
    readonly workflowApprovalsRequired?: number | undefined;
  }
>;

interface PullRequestActionSnapshot {
  readonly details: ReadonlyArray<DetailAtom>;
  readonly previousDetail: PreviousPullRequestSnapshot | null;
}

function mountedPullRequestDetailAtoms(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  reference: PullRequestRef,
): ReadonlyArray<DetailAtom> {
  const candidates = [
    pullRequestEnvironment.detail({ environmentId, input: { ...reference, allowStale: false } }),
    pullRequestEnvironment.detail({
      environmentId,
      input: { ...reference, allowStale: undefined },
    }),
  ];
  const seen = new Set<DetailAtom>();
  return candidates.filter((atom) => {
    if (seen.has(atom)) return false;
    seen.add(atom);
    return (registry.getNodes().get(atom)?.listeners.size ?? 0) > 0;
  });
}

function readLoadedPullRequestDetail(
  registry: AtomRegistry.AtomRegistry,
  atoms: ReadonlyArray<DetailAtom>,
): PullRequestDetail | null {
  for (const atom of atoms) {
    const inner = pullRequestHostAnswer(atom);
    const value = Option.getOrUndefined(
      Option.flatMap(registry.getNodes().get(inner)?.valueOption() ?? Option.none(), (result) =>
        AsyncResult.value(result as AsyncResult.AsyncResult<PullRequestDetail, unknown>),
      ),
    );
    if (value !== undefined) return value;
  }
  return null;
}

function snapDetail(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  reference: PullRequestRef,
  previousDetail?: PreviousPullRequestSnapshot | null,
): PullRequestActionSnapshot {
  const details = mountedPullRequestDetailAtoms(registry, environmentId, reference);
  return {
    details,
    previousDetail: readLoadedPullRequestDetail(registry, details) ?? previousDetail ?? null,
  };
}

async function awaitPullRequestDetails(
  registry: AtomRegistry.AtomRegistry,
  atoms: ReadonlyArray<DetailAtom>,
  options: { readonly refresh: boolean },
): Promise<ReadonlyArray<AtomCommandResult<PullRequestDetail, unknown>>> {
  const targets = options.refresh ? atoms : atoms.filter((atom) => registry.get(atom).waiting);
  if (targets.length === 0) return [];
  return Promise.all(
    targets.map((atom) =>
      executeAtomQuery(registry, atom, {
        refresh: options.refresh,
        reportFailure: false,
      }),
    ),
  );
}

/**
 * Resolves a PR mutation while keeping pending held through any required host refresh or
 * unknown-outcome clarification read. Returns `{ status: "applied" }` when confirmed done.
 */
export async function settlePullRequestActionResult({
  registry,
  environmentId,
  reference,
  action,
  result,
  previousDetail,
  needsHostRefresh,
  mountedDetails,
  invalidateHost,
  canClarifyUnmounted = readEnvironment(environmentId)?.connection.phase === "connected",
}: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly action: PullRequestAction;
  readonly result: ActionResult;
  readonly previousDetail: PreviousPullRequestSnapshot | null;
  readonly needsHostRefresh: boolean;
  readonly mountedDetails?: ReadonlyArray<DetailAtom> | undefined;
  readonly invalidateHost?: (() => Promise<unknown>) | undefined;
  readonly canClarifyUnmounted?: boolean | undefined;
}): Promise<SettledPullRequestAction> {
  const details =
    mountedDetails ?? mountedPullRequestDetailAtoms(registry, environmentId, reference);
  if (result._tag === "Success") {
    if (needsHostRefresh) {
      await invalidateHost?.();
      await awaitPullRequestDetails(registry, details, { refresh: true });
    } else {
      await awaitPullRequestDetails(registry, details, { refresh: false });
    }
    return { status: "applied", reply: result.value, clarified: needsHostRefresh };
  }
  if (!isUnknownPullRequestActionOutcome(result)) {
    return { status: "failed", failure: result, clarified: false };
  }
  const targets =
    details.length > 0
      ? details
      : canClarifyUnmounted
        ? [
            pullRequestEnvironment.detail({
              environmentId,
              input: { ...reference, allowStale: false },
            }),
          ]
        : [];
  if (targets.length === 0) {
    return { status: "failed", failure: result, clarified: false };
  }
  const invalidate =
    invalidateHost ??
    (() =>
      runAtomCommand(
        registry,
        pullRequestEnvironment.invalidate,
        { environmentId, input: { reference } },
        { reportFailure: false },
      ));
  await invalidate();
  const rechecked = await awaitPullRequestDetails(registry, targets, { refresh: true });
  return rechecked.some(
    (entry) =>
      entry._tag === "Success" && didPullRequestActionApply(action, previousDetail, entry.value),
  )
    ? { status: "applied", reply: undefined, clarified: true }
    : { status: "failed", failure: result, clarified: true };
}

function settleResult(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  reference: PullRequestRef,
  action: PullRequestAction,
  result: ActionResult,
  snap: PullRequestActionSnapshot,
  invalidateHost?: () => Promise<unknown>,
): Promise<SettledPullRequestAction> {
  return settlePullRequestActionResult({
    registry,
    environmentId,
    reference,
    action,
    result,
    previousDetail: snap.previousDetail,
    needsHostRefresh: pullRequestActionNeedsHostRefresh(action),
    mountedDetails: snap.details,
    invalidateHost,
  });
}

async function runWithCallbackFinally<T>(
  callback: (() => T) | undefined,
  release: () => void,
): Promise<void> {
  try {
    await callback?.();
  } finally {
    release();
  }
}

export function usePendingState<T>(initial: T) {
  const ref = useRef(initial);
  const [value, setValue] = useState(initial);
  const set = (next: T) => {
    ref.current = next;
    setValue(next);
  };
  return [value, set, ref] as const;
}

export function guardPendingFlag(
  ref: { current: boolean },
  set: (next: boolean) => void,
  task: () => Promise<void>,
): void {
  if (ref.current) return;
  void task().catch((err) => {
    if (ref.current) {
      ref.current = false;
      set(false);
    }
    throw err;
  });
}

export function runPendingMapKey<V>(
  ref: { current: Map<string, V> },
  key: string | null,
  set: (next: Map<string, V>) => void,
  task: () => Promise<void>,
): Promise<void> {
  if (key === null || ref.current.has(key)) return Promise.resolve();
  return task().catch((err) => {
    if (ref.current.delete(key)) set(new Map(ref.current));
    throw err;
  });
}

export function beginAction(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  reference: PullRequestRef,
  action: PullRequestAction,
  release?: () => void,
  previousDetail?: PreviousPullRequestSnapshot | null,
  invalidateHost?: () => Promise<unknown>,
) {
  const snap = snapDetail(registry, environmentId, reference, previousDetail);
  let released = false;
  const releaseOnce = () => {
    if (released || !release) return;
    released = true;
    release();
  };
  const settle = async (result: ActionResult) => {
    try {
      return await settleResult(
        registry,
        environmentId,
        reference,
        action,
        result,
        snap,
        invalidateHost,
      );
    } catch (err) {
      releaseOnce();
      throw err;
    }
  };
  return {
    settle,
    async exec(task: () => Promise<ActionResult>) {
      let result: ActionResult;
      try {
        result = await task();
      } catch (err) {
        releaseOnce();
        throw err;
      }
      return settle(result);
    },
    release(callback?: () => void | Promise<void>) {
      return runWithCallbackFinally(callback, releaseOnce);
    },
  };
}
