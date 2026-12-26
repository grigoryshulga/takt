import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { SAP_PR_HOST, SAP_PR_PROVIDER_KIND } from "../shared/definition.ts";
import { type SapPrEvent, type SapPullRequestBridge, type SapPullRequestRecord } from "./bridge.ts";
import {
  SAP_PR_CAPABILITIES,
  SapPrMcpInvocationMarker,
  makeSapPullRequestProvider,
} from "./SapPullRequestProvider.ts";

const REPO = "sap-pr/dev-erp";

const mkPr = (over: Partial<SapPullRequestRecord> = {}): SapPullRequestRecord => ({
  id: `pr-${over.number ?? 1}`,
  number: 1,
  repository: REPO,
  baseEnv: "DEV",
  profileId: "dev-erp",
  dependsOnPrId: null,
  title: "Update ZCL_PRICING",
  body: "Body",
  state: "open",
  isDraft: false,
  headCommitOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  commits: [
    {
      oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      seq: 1,
      title: "Init",
      timestamp: "2026-07-02T10:00:00Z",
      author: { login: "alice" },
      additions: 5,
      deletions: 2,
      changedFiles: 1,
    },
  ],
  checks: [
    {
      id: "syntax",
      name: "Syntax Check",
      status: "success",
      log: "line1\nline2\nline3",
      rerunnable: true,
    },
  ],
  author: { login: "alice" },
  createdAt: "2026-07-01T10:00:00Z",
  updatedAt: "2026-07-02T10:00:00Z",
  ...over,
});

function mkBridge(
  prs: ReadonlyArray<SapPullRequestRecord>,
  over: Partial<SapPullRequestBridge> = {},
): SapPullRequestBridge {
  return {
    getViewer: async () => "alice",
    listPrs: async () => ({ items: prs, viewer: "alice" }),
    getPr: async ({ number }) => prs.find((p) => p.number === number) ?? null,
    getActivity: async () => ({
      author: { login: "alice" },
      comments: [
        {
          id: "c1",
          body: "Looks good",
          author: { login: "bob" },
          createdAt: "2026-07-02T10:00:00Z",
        },
      ],
      reviewThreads: [
        {
          id: "t1",
          path: "src/zcl.abap",
          line: 10,
          side: "right",
          isResolved: false,
          isOutdated: false,
          comments: [],
        },
      ],
      commits: prs[0]?.commits ?? [],
    }),
    getDiff: async () => ({
      patch: "--- a/src/zcl.abap\n+++ b/src/zcl.abap\n@@ -1,1 +1,1 @@\n-old\n+new",
      truncated: false,
      nextCursor: null,
    }),
    getDiffFileContents: async ({ oldPath, newPath }) => ({
      oldContents: oldPath,
      newContents: newPath,
    }),
    recheck: async () => ({ jobId: "j1" }),
    updatePr: async ({ number, isDraft }) => ({
      pr: mkPr({ number, ...(isDraft !== undefined ? { isDraft } : {}) }),
    }),
    comment: async () => undefined,
    submitReview: async () => undefined,
    replyThread: async () => undefined,
    resolveThread: async () => undefined,
    merge: async ({ number }) => ({ pr: mkPr({ number, state: "merged" }) }),
    reconcile: async () => ({}),
    resumeMerge: async () => ({}),
    acceptSapState: async () => ({}),
    close: async ({ number }) => ({ pr: mkPr({ number, state: "closed" }) }),
    listJobs: async () => [],
    ...over,
  };
}

describe("SapPullRequestProvider", () => {
  it("declares expected capabilities and host matching", () => {
    const api = makeSapPullRequestProvider({ getBridge: () => null });
    expect(api.kind).toBe(SAP_PR_PROVIDER_KIND);
    expect(api.capabilities).toEqual(SAP_PR_CAPABILITIES);
    expect(api.servesHost?.(SAP_PR_HOST)).toBe(true);
  });

  it.effect(
    "lists, filters, paginates, enriches stacks, and reads detail/activity/diff/checks",
    () =>
      Effect.gen(function* () {
        const parent = mkPr({ id: "pr-1", number: 1, updatedAt: "2026-07-02T12:00:00Z" });
        const child = mkPr({
          id: "pr-2",
          number: 2,
          dependsOnPrId: "pr-1",
          isDraft: true,
          author: { login: "bob" },
          updatedAt: "2026-07-02T11:00:00Z",
        });
        const api = makeSapPullRequestProvider({ getBridge: () => mkBridge([parent, child]) });
        const ref = { cwd: "/w", host: SAP_PR_HOST, repository: REPO };

        expect(yield* api.getViewer({ cwd: "/w", host: SAP_PR_HOST })).toBe("alice");
        const page = yield* api.listChangeRequests({
          ...ref,
          viewer: "alice",
          state: "open",
          involvement: "all",
          limit: 1,
        });
        expect(page.items.map((i) => i.number)).toEqual([1]);
        expect(page.continues).toBe(true);
        expect(page.items[0]?.stack).toMatchObject({ number: 1, position: 1, size: 2 });

        const detail = yield* api.getChangeRequest({ ...ref, number: 1 });
        expect(detail.viewerPermissions.actions).toContain("merge");
        expect(detail.mergeCapabilities.merge).toBe(true);

        const diff = yield* api.getDiff({ ...ref, number: 1 });
        expect(diff.patch).toContain("diff --git a/src/zcl.abap b/src/zcl.abap");
        const paths = yield* api.getDiffFilePaths!({ ...ref, number: 1 });
        expect(paths.files).toEqual([{ oldPath: "src/zcl.abap", newPath: "src/zcl.abap" }]);
        const contents = yield* api.getDiffFileContents!({
          ...ref,
          number: 1,
          changeType: "change",
          oldPath: "a/src/zcl.abap",
          newPath: "b/src/zcl.abap",
        });
        expect(contents).toEqual({ oldContents: "src/zcl.abap", newContents: "src/zcl.abap" });

        const logs = yield* api.getCheckLogs!({
          ...ref,
          tailLines: 2,
          checks: [{ name: "Syntax Check", url: null, nativeId: "syntax" }],
        });
        expect(logs[0]?.log).toBe("line2\nline3");
        const rerun = yield* api.rerunChecks!({
          ...ref,
          checks: [{ name: "Syntax Check", url: null, nativeId: "syntax" }],
        });
        expect(rerun[0]?.rerun).toBe(true);
      }),
  );

  it.effect(
    "enforces ADR-0003 Fiber Guard on merge/auto-merge and gates merge on safety/parent blocks",
    () =>
      Effect.gen(function* () {
        let mergeCalled = 0;
        const parent = mkPr({ id: "pr-1", number: 1, state: "open" });
        const child = mkPr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1", state: "open" });
        const blocked = mkPr({
          id: "pr-3",
          number: 3,
          state: "open",
          recoveryBlock: { active: true, reason: "reconcile_required" },
        });
        const api = makeSapPullRequestProvider({
          getBridge: () =>
            mkBridge([parent, child, blocked], {
              merge: async ({ number }) => {
                mergeCalled += 1;
                return { pr: mkPr({ number, state: "merged" }) };
              },
            }),
        });
        const ref = { cwd: "/w", host: SAP_PR_HOST, repository: REPO };

        const mcpMerge = yield* api
          .runAction({ ...ref, number: 1, action: "merge" })
          .pipe(Effect.provideService(SapPrMcpInvocationMarker, { tool: "pr_merge" }), Effect.flip);
        expect(mcpMerge.reason).toBe("forbidden");
        expect(mcpMerge.detail).toContain("ADR-0003");
        expect(mergeCalled).toBe(0);

        const autoMerge = yield* api
          .runAction({ ...ref, number: 1, action: "enable-auto-merge" })
          .pipe(Effect.flip);
        expect(autoMerge.reason).toBe("forbidden");

        const parentBlocked = yield* api
          .runAction({ ...ref, number: 2, action: "merge" })
          .pipe(Effect.flip);
        expect(parentBlocked.reason).toBe("forbidden");

        const safetyDetail = yield* api.getChangeRequest({ ...ref, number: 3 });
        expect(safetyDetail.mergeability).toBe("conflicting");
        expect(safetyDetail.viewerPermissions.actions).not.toContain("merge");
        const safetyBlocked = yield* api
          .runAction({ ...ref, number: 3, action: "merge" })
          .pipe(Effect.flip);
        expect(safetyBlocked.reason).toBe("forbidden");

        const humanMerge = yield* api.runAction({ ...ref, number: 1, action: "merge" });
        expect(humanMerge?.state).toBe("merged");
        expect(mergeCalled).toBe(1);
      }),
  );

  it.effect("maps bridge error codes and streams filtered changeRequestEvents", () =>
    Effect.gen(function* () {
      const listeners: Array<(ev: SapPrEvent) => void> = [];
      let unsubscribed = false;
      const api = makeSapPullRequestProvider({
        getBridge: () =>
          mkBridge([mkPr()], {
            getPr: async () => {
              throw Object.assign(new Error("boom"), { code: "SAP_PR_BINARY_FILE" });
            },
            subscribePrEvents: (l) => {
              listeners.push(l);
              return () => {
                unsubscribed = true;
              };
            },
          }),
      });
      const ref = { cwd: "/w", host: SAP_PR_HOST, repository: REPO, number: 1 };

      const err = yield* api.getChangeRequest(ref).pipe(Effect.flip);
      expect(err.reason).toBe("failed");

      const fiber = yield* Stream.runCollect(
        api.changeRequestEvents!(ref).pipe(Stream.take(2)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      for (const l of listeners) {
        l({ type: "sap.pr.changed", repository: "sap-pr/other", prNumber: 1 });
        l({ type: "sap.pr.changed", repository: REPO, prNumber: 1 });
      }
      const items = yield* Fiber.join(fiber);
      expect(items).toHaveLength(2);
      expect(unsubscribed).toBe(true);
    }),
  );
});
