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
import type {
  EnvironmentId,
  PullRequestAction,
  PullRequestDetail,
  PullRequestRef,
  PullRequestSummary,
} from "@t3tools/contracts";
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

export function mountedPullRequestDetailAtoms(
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
  readonly previousDetail: PullRequestDetail | null;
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

export async function runAndSettlePullRequestAction({
  registry,
  environmentId,
  reference,
  action,
  execute,
  canClarifyUnmounted,
}: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly action: PullRequestAction;
  readonly execute: () => Promise<ActionResult>;
  readonly canClarifyUnmounted?: boolean | undefined;
}): Promise<SettledPullRequestAction> {
  const mountedDetails = mountedPullRequestDetailAtoms(registry, environmentId, reference);
  const previousDetail = readLoadedPullRequestDetail(registry, mountedDetails);
  const result = await execute();
  return settlePullRequestActionResult({
    registry,
    environmentId,
    reference,
    action,
    result,
    previousDetail,
    needsHostRefresh: pullRequestActionNeedsHostRefresh(action),
    mountedDetails,
    canClarifyUnmounted,
  });
}
