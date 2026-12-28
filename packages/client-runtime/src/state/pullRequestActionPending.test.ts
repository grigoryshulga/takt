import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDetail, PullRequestSummary } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { describe, expect, it } from "@effect/vitest";

import {
  awaitPullRequestDetailsAfterAction,
  captureMountedPullRequestDetails,
  didPullRequestActionApply,
  isUnknownPullRequestActionOutcome,
} from "./pullRequestActionPending.ts";
import { pullRequestHostAnswer } from "./pullRequests.ts";

const makeDetail = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project-1"),
  projectTitle: "Project",
  workspaceRoot: "/repo",
  repository: "owner/repo",
  number: 12,
  title: "Fix pending merge state",
  body: "",
  url: "https://github.com/owner/repo/pull/12",
  author: { login: "alice", name: null, avatarUrl: null },
  viewer: "alice",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feat/fix",
  baseBranch: "main",
  headSha: "sha-1",
  createdAt: "2026-12-23T00:00:00Z",
  updatedAt: "2026-12-23T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  capabilities: {
    diff: true,
    comment: true,
    search: true,
    actions: [
      "merge",
      "ready",
      "draft",
      "close",
      "reopen",
      "enable-auto-merge",
      "disable-auto-merge",
      "update-branch",
    ],
    mergeMethods: ["merge", "squash", "rebase"],
    review: { inlineComment: true, reply: true, resolve: true, verdicts: ["approve"] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: true },
  },
  viewerPermissions: {
    actions: [
      "merge",
      "ready",
      "draft",
      "close",
      "reopen",
      "enable-auto-merge",
      "disable-auto-merge",
      "update-branch",
    ],
    comment: true,
    resolve: true,
    verdicts: ["approve"],
    requestReviewers: false,
  },
  ...overrides,
});

const makeSummary = (overrides: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project-1"),
  repository: "owner/repo",
  number: 12,
  title: "Fix pending merge state",
  url: "https://github.com/owner/repo/pull/12",
  state: "open",
  isDraft: false,
  headBranch: "feat/fix",
  baseBranch: "main",
  headSha: "sha-1",
  updatedAt: "2026-12-23T00:01:00Z",
  ...overrides,
});

function createControlledDetailAtom(initial: PullRequestDetail) {
  let refreshes = 0;
  let nextDeferred: Deferred.Deferred<PullRequestDetail> | null = null;
  let seed: PullRequestDetail | null = initial;
  const source = Atom.make(
    Effect.suspend(() => {
      if (seed !== null) {
        const value = seed;
        seed = null;
        return Effect.succeed(value);
      }
      refreshes += 1;
      const deferred = Deferred.makeUnsafe<PullRequestDetail>();
      nextDeferred = deferred;
      return Deferred.await(deferred);
    }),
  );
  const atom = Atom.writable(
    (get) => get(source) as AsyncResult.AsyncResult<PullRequestDetail, Error>,
    (context, value: AsyncResult.AsyncResult<PullRequestDetail, Error>) => context.setSelf(value),
    (refresh) => refresh(source),
  );
  return {
    atom,
    getRefreshes: () => refreshes,
    set: (
      registry: AtomRegistry.AtomRegistry,
      next: AsyncResult.AsyncResult<PullRequestDetail, Error>,
    ) => {
      registry.set(atom, next);
    },
    resolveRefresh: (next: PullRequestDetail) => {
      const deferred = nextDeferred;
      nextDeferred = null;
      return deferred === null ? Effect.void : Deferred.succeed(deferred, next).pipe(Effect.asVoid);
    },
  };
}

describe("didPullRequestActionApply", () => {
  it("evaluates merge and neighboring pull request actions accurately", () => {
    const open = makeDetail({
      state: "open",
      isDraft: false,
      autoMergeEnabled: false,
      headSha: "sha-1",
    });
    const draft = makeDetail({ state: "open", isDraft: true });
    const closed = makeDetail({ state: "closed", isDraft: false });
    const merged = makeDetail({ state: "merged", isDraft: false });
    const armed = makeDetail({ state: "open", autoMergeEnabled: true });
    const queued = makeDetail({ state: "open", mergeQueue: { position: 2, state: "queued" } });

    expect(didPullRequestActionApply("merge", open, merged)).toBe(true);
    expect(didPullRequestActionApply("merge", open, armed)).toBe(true);
    expect(didPullRequestActionApply("merge", open, queued)).toBe(true);
    expect(didPullRequestActionApply("merge", open, open)).toBe(false);
    expect(didPullRequestActionApply("merge", armed, armed)).toBe(false);
    expect(didPullRequestActionApply("merge", armed, merged)).toBe(true);
    expect(didPullRequestActionApply("merge", queued, queued)).toBe(false);

    expect(didPullRequestActionApply("enable-auto-merge", open, armed)).toBe(true);
    expect(didPullRequestActionApply("enable-auto-merge", open, merged)).toBe(true);
    expect(didPullRequestActionApply("enable-auto-merge", open, open)).toBe(false);

    expect(didPullRequestActionApply("disable-auto-merge", armed, open)).toBe(true);
    expect(didPullRequestActionApply("disable-auto-merge", armed, armed)).toBe(false);
    expect(didPullRequestActionApply("disable-auto-merge", armed, merged)).toBe(false);

    expect(didPullRequestActionApply("close", open, closed)).toBe(true);
    expect(didPullRequestActionApply("close", open, open)).toBe(false);
    expect(didPullRequestActionApply("reopen", closed, open)).toBe(true);
    expect(didPullRequestActionApply("reopen", closed, closed)).toBe(false);

    expect(didPullRequestActionApply("ready", draft, open)).toBe(true);
    expect(didPullRequestActionApply("ready", open, open)).toBe(false);
    expect(didPullRequestActionApply("draft", open, draft)).toBe(true);
    expect(didPullRequestActionApply("draft", draft, draft)).toBe(false);

    expect(didPullRequestActionApply("update-branch", open, makeDetail({ headSha: "sha-2" }))).toBe(
      true,
    );
    expect(didPullRequestActionApply("update-branch", open, makeDetail({ headSha: "sha-1" }))).toBe(
      false,
    );

    expect(
      didPullRequestActionApply(
        "approve-workflows",
        makeDetail({ workflowApprovalsRequired: 2 }),
        makeDetail({ workflowApprovalsRequired: 0 }),
      ),
    ).toBe(true);
    expect(
      didPullRequestActionApply(
        "approve-workflows",
        makeDetail({ workflowApprovalsRequired: 2 }),
        makeDetail({ workflowApprovalsRequired: 1 }),
      ),
    ).toBe(false);

    expect(didPullRequestActionApply("revert", merged, merged)).toBe(false);
    expect(didPullRequestActionApply("delete-branch", merged, merged)).toBe(false);
  });
});

describe("isUnknownPullRequestActionOutcome", () => {
  it("distinguishes transport/interrupt/timeout failures from confirmed host errors", () => {
    const rpcDrop = AsyncResult.failure(
      Cause.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "socket closed",
            cause: new Error("socket closed"),
          }),
        }),
      ),
    );
    const interrupted = AsyncResult.failure(Cause.interrupt(1));
    const timeout = AsyncResult.failure(Cause.fail(new Cause.TimeoutError()));
    const refused = AsyncResult.failure(Cause.fail(new Error("Merge conflict")));

    expect(isUnknownPullRequestActionOutcome(rpcDrop)).toBe(true);
    expect(isUnknownPullRequestActionOutcome(interrupted)).toBe(true);
    expect(isUnknownPullRequestActionOutcome(timeout)).toBe(true);
    expect(isUnknownPullRequestActionOutcome(refused)).toBe(false);
    expect(isUnknownPullRequestActionOutcome(AsyncResult.success(undefined))).toBe(false);
  });
});

describe("awaitPullRequestDetailsAfterAction", () => {
  it.effect("waits for an in-flight detail refresh when runAction returns without a reply", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const detail = createControlledDetailAtom(makeDetail({ state: "open" }));
      const unmount = registry.mount(detail.atom);
      try {
        const candidates = captureMountedPullRequestDetails(
          registry,
          [detail.atom],
          pullRequestHostAnswer,
        );
        detail.set(registry, AsyncResult.success(makeDetail({ state: "open" }), { waiting: true }));

        let settled = false;
        const fiber = yield* awaitPullRequestDetailsAfterAction(
          registry,
          candidates,
          "merge",
          undefined,
          undefined,
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              settled = true;
            }),
          ),
          Effect.forkChild,
        );

        yield* Effect.yieldNow;
        expect(settled).toBe(false);

        detail.set(registry, AsyncResult.success(makeDetail({ state: "merged" })));
        yield* Fiber.await(fiber);
        expect(settled).toBe(true);
        expect(detail.getRefreshes()).toBe(0);
      } finally {
        unmount();
      }
    }),
  );

  it.effect(
    "refreshes and awaits detail when a merge reply is stale or still open without queue",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        const detail = createControlledDetailAtom(
          makeDetail({ state: "open", updatedAt: "2026-12-23T00:05:00Z" }),
        );
        const unmount = registry.mount(detail.atom);
        try {
          const candidates = captureMountedPullRequestDetails(
            registry,
            [detail.atom],
            pullRequestHostAnswer,
          );
          let settled = false;
          const fiber = yield* awaitPullRequestDetailsAfterAction(
            registry,
            candidates,
            "merge",
            undefined,
            makeSummary({ state: "open", autoMergeEnabled: false }),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                settled = true;
              }),
            ),
            Effect.forkChild,
          );

          yield* Effect.yieldNow;
          expect(settled).toBe(false);
          expect(detail.getRefreshes()).toBe(1);

          yield* detail.resolveRefresh(makeDetail({ state: "merged" }));
          yield* Fiber.await(fiber);
          expect(settled).toBe(true);
        } finally {
          unmount();
        }
      }),
  );

  it.effect("returns immediately without extra refreshes when reply already applied merge", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const detail = createControlledDetailAtom(makeDetail({ state: "open" }));
      const unmount = registry.mount(detail.atom);
      try {
        const candidates = captureMountedPullRequestDetails(
          registry,
          [detail.atom],
          pullRequestHostAnswer,
        );
        detail.set(registry, AsyncResult.success(makeDetail({ state: "merged" })));
        yield* awaitPullRequestDetailsAfterAction(
          registry,
          candidates,
          "merge",
          undefined,
          makeSummary({ state: "merged" }),
        );
        expect(detail.getRefreshes()).toBe(0);
      } finally {
        unmount();
      }
    }),
  );

  it.effect("awaits detail refresh for reopen and update-branch when reply lacks full data", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const detail = createControlledDetailAtom(makeDetail({ state: "closed", headSha: "sha-1" }));
      const unmount = registry.mount(detail.atom);
      try {
        const candidates = captureMountedPullRequestDetails(
          registry,
          [detail.atom],
          pullRequestHostAnswer,
        );
        detail.set(
          registry,
          AsyncResult.success(makeDetail({ state: "open", headSha: "sha-1" }), { waiting: true }),
        );
        let settled = false;
        const fiber = yield* awaitPullRequestDetailsAfterAction(
          registry,
          candidates,
          "reopen",
          undefined,
          makeSummary({ state: "open", headSha: "sha-1" }),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              settled = true;
            }),
          ),
          Effect.forkChild,
        );

        yield* Effect.yieldNow;
        expect(settled).toBe(false);

        detail.set(registry, AsyncResult.success(makeDetail({ state: "open", headSha: "sha-1" })));
        yield* Fiber.await(fiber);
        expect(settled).toBe(true);
      } finally {
        unmount();
      }
    }),
  );
});
