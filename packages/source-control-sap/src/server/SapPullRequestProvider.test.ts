import { describe, expect, it, vi } from "@effect/vitest";
import {
  diffFileSection,
  parseDiffFilePaths as parseGitDiffFilePaths,
} from "@t3tools/source-control-core/server/diffFileRevisions";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { SAP_PR_HOST } from "../shared/definition.ts";
import type {
  SapBackgroundJob,
  SapPrEvent,
  SapPrState,
  SapPullRequestBridge,
  SapPullRequestRecord,
} from "./bridge.ts";
import { SAP_PR_CAPABILITIES, makeSapPullRequestProvider } from "./SapPullRequestProvider.ts";

class TestMcpInvocationContext extends Context.Service<
  TestMcpInvocationContext,
  { readonly requestNamespace: string }
>()(
  // oxlint-disable-next-line effecttsgo/deterministic-keys -- Mirrors apps/server McpInvocationContext key to test real fiber detection.
  "t3/mcp/McpInvocationContext",
) {}

const REPO = "sap-pr/dev-main";
const BASE_REF = { cwd: "/workspace/sap", repository: REPO, host: SAP_PR_HOST } as const;
const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";

function makeRecord(
  overrides: Partial<SapPullRequestRecord> & { readonly id: string; readonly number: number },
): SapPullRequestRecord {
  return {
    repository: REPO,
    baseEnv: "DEV",
    profileId: "dev-main",
    title: `SAP Change #${overrides.number}`,
    body: `Description for #${overrides.number}`,
    state: "open",
    isDraft: false,
    headCommitOid: COMMIT_2,
    commits: [
      {
        oid: COMMIT_1,
        seq: 1,
        title: "Initial ABAP class",
        timestamp: "2026-01-01T09:00:00.000Z",
        author: { login: "alice", name: "Alice", avatarUrl: null },
        additions: 10,
        deletions: 2,
        changedFiles: 1,
      },
      {
        oid: COMMIT_2,
        seq: 2,
        parentOid: COMMIT_1,
        title: "Add unit test",
        timestamp: "2026-01-01T10:00:00.000Z",
        author: { login: "alice", name: "Alice", avatarUrl: null },
        additions: 5,
        deletions: 1,
        changedFiles: 1,
      },
    ],
    checks: [
      {
        id: "chk-atc",
        name: "ATC Check",
        status: "success",
        description: "0 findings",
        url: `https://${SAP_PR_HOST}/${REPO}/pull/${overrides.number}`,
        required: true,
        log: "line-1\nline-2\nline-3\nline-4",
      },
    ],
    author: { login: "alice", name: "Alice", avatarUrl: null },
    createdAt: "2026-01-01T09:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

function makeStubBridge(
  records: ReadonlyArray<SapPullRequestRecord>,
  overrides?: Partial<SapPullRequestBridge>,
): {
  readonly bridge: SapPullRequestBridge;
  readonly spies: {
    readonly merge: ReturnType<typeof vi.fn>;
    readonly close: ReturnType<typeof vi.fn>;
    readonly updatePr: ReturnType<typeof vi.fn>;
    readonly getDiff: ReturnType<typeof vi.fn>;
    readonly getDiffFileContents: ReturnType<typeof vi.fn>;
    readonly recheck: ReturnType<typeof vi.fn>;
    readonly comment: ReturnType<typeof vi.fn>;
    readonly submitReview: ReturnType<typeof vi.fn>;
    readonly replyThread: ReturnType<typeof vi.fn>;
    readonly resolveThread: ReturnType<typeof vi.fn>;
  };
} {
  const merge = vi.fn(async () => ({
    pr: records[0] ? { ...records[0], state: "merging" as const } : undefined,
    jobId: "job-merge-1",
  }));
  const close = vi.fn(async ({ number }: { readonly number: number }) => {
    const found = records.find((item) => item.number === number);
    return found ? { pr: { ...found, state: "closed" as const } } : undefined;
  });
  const updatePr = vi.fn(async () => undefined);
  const getDiff = vi.fn(async (input: { readonly commit?: string | undefined }) => ({
    patch:
      input.commit === COMMIT_1
        ? "diff --git a/src/zcl_one.clas.abap b/src/zcl_one.clas.abap\n--- a/src/zcl_one.clas.abap\n+++ b/src/zcl_one.clas.abap\n@@ -1 +1 @@\n-old\n+commit1"
        : "diff --git a/src/zcl_one.clas.abap b/src/zcl_one.clas.abap\n--- a/src/zcl_one.clas.abap\n+++ b/src/zcl_one.clas.abap\n@@ -1 +1 @@\n-old\n+full\ndiff --git a/src/zcl_two.clas.abap b/src/zcl_two.clas.abap\n--- a/src/zcl_two.clas.abap\n+++ b/src/zcl_two.clas.abap\n@@ -1 +1 @@\n-a\n+b",
    truncated: false,
    nextCursor: null,
  }));
  const getDiffFileContents = vi.fn(
    async (input: { readonly commit?: string | undefined; readonly newPath: string }) => ({
      oldContents: input.commit ? `old@${input.commit}` : "old@pr",
      newContents: input.commit
        ? `new@${input.commit}:${input.newPath}`
        : `new@pr:${input.newPath}`,
    }),
  );
  const recheck = vi.fn(async () => ({ jobId: "job-check-1" }));
  const comment = vi.fn(async () => undefined);
  const submitReview = vi.fn(async () => undefined);
  const replyThread = vi.fn(async () => undefined);
  const resolveThread = vi.fn(async () => undefined);

  const bridge: SapPullRequestBridge = {
    getViewer: async () => "alice",
    listPrs: async () => ({ items: records, viewer: "alice", truncated: false }),
    getPr: async ({ number }) => records.find((item) => item.number === number) ?? null,
    getActivity: async ({ number }) => {
      const pr = records.find((item) => item.number === number);
      return {
        author: pr?.author ?? null,
        comments: [
          {
            id: "c-1",
            kind: "issue-comment",
            author: { login: "bob", name: "Bob", avatarUrl: null },
            body: "Looks good",
            createdAt: "2026-01-01T10:05:00.000Z",
          },
        ],
        reviewThreads: [
          {
            id: "t-1",
            path: "src/zcl_one.clas.abap",
            line: 12,
            side: "right",
            isResolved: false,
            isOutdated: false,
            comments: [
              {
                id: "tc-1",
                author: { login: "bob", name: "Bob", avatarUrl: null },
                body: "Consider checking sy-subrc",
                createdAt: "2026-01-01T10:06:00.000Z",
              },
            ],
            canResolve: true,
          },
        ],
        commits: pr?.commits ?? [],
      };
    },
    getDiff,
    getDiffFileContents,
    recheck,
    updatePr,
    comment,
    submitReview,
    replyThread,
    resolveThread,
    merge,
    reconcile: async () => undefined,
    resumeMerge: async () => undefined,
    acceptSapState: async () => undefined,
    close,
    listJobs: async () => [],
    ...overrides,
  };

  return {
    bridge,
    spies: {
      merge,
      close,
      updatePr,
      getDiff,
      getDiffFileContents,
      recheck,
      comment,
      submitReview,
      replyThread,
      resolveThread,
    },
  };
}

describe("SapPullRequestProvider", () => {
  it("declares expected capabilities", () => {
    const provider = makeSapPullRequestProvider({ getBridge: () => null });
    expect(provider.capabilities).toEqual(SAP_PR_CAPABILITIES);
    expect(provider.capabilities.stacks).toBe(true);
    expect(provider.capabilities.stackActions).toBe(false);
    expect(provider.capabilities.stackAutoMerge).toBe(false);
    expect(provider.capabilities.deleteBranch).toBe(false);
    expect(provider.capabilities.review.inlineComment).toBe(true);
    expect(provider.capabilities.review.verdicts).toEqual([
      "comment",
      "approve",
      "request-changes",
    ]);
    expect(provider.servesHost?.(SAP_PR_HOST)).toBe(true);
    expect(provider.servesHost?.("github.com")).toBe(false);
  });

  it.effect("lists, filters, paginates, and enriches SAP PRs with stack membership", () =>
    Effect.gen(function* () {
      const pr1 = makeRecord({
        id: "pr-1",
        number: 1,
        title: "Base change",
        updatedAt: "2026-01-03T10:00:00.000Z",
      });
      const pr2 = makeRecord({
        id: "pr-2",
        number: 2,
        dependsOnPrId: "pr-1",
        isDraft: true,
        author: { login: "bob", name: "Bob", avatarUrl: null },
        title: "Stacked draft",
        updatedAt: "2026-01-02T10:00:00.000Z",
      });
      const pr3 = makeRecord({
        id: "pr-3",
        number: 3,
        state: "merged",
        title: "Merged change",
        updatedAt: "2026-01-01T10:00:00.000Z",
      });
      const { bridge } = makeStubBridge([pr1, pr2, pr3]);
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const openPage = yield* provider.listChangeRequests({
        ...BASE_REF,
        state: "open",
        involvement: "all",
        viewer: "alice",
        limit: 1,
      });
      expect(openPage.items.map((item) => item.number)).toEqual([1]);
      expect(openPage.items[0]!.stack).toEqual({ number: 1, position: 1, size: 2, base: "DEV" });
      expect(openPage.continues).toBe(true);

      const secondPage = yield* provider.listChangeRequests({
        ...BASE_REF,
        state: "open",
        involvement: "all",
        viewer: "alice",
        limit: 5,
        cursor: {
          updatedBefore: openPage.items[0]!.updatedAt,
          delivered: 1,
          seenAt: [1],
        },
      });
      expect(secondPage.items.map((item) => item.number)).toEqual([2]);
      expect(secondPage.items[0]!.baseBranch).toBe("sap-pr/1");
      expect(secondPage.continues).toBe(false);

      const draftOnly = yield* provider.listChangeRequests({
        ...BASE_REF,
        state: "all",
        involvement: "reviewing",
        viewer: "alice",
        limit: 10,
        filters: { draft: "only" },
        query: "stacked",
      });
      expect(draftOnly.items.map((item) => item.number)).toEqual([2]);
    }),
  );

  it.effect("reads detail, summary, checks, activity, and stack", () =>
    Effect.gen(function* () {
      const pr1 = makeRecord({ id: "pr-1", number: 1 });
      const pr2 = makeRecord({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
      const pr3 = makeRecord({ id: "pr-3", number: 3, dependsOnPrId: "pr-1" });
      const standalone = makeRecord({ id: "pr-4", number: 4 });
      const { bridge } = makeStubBridge([pr1, pr2, pr3, standalone]);
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const detail = yield* provider.getChangeRequest({ ...BASE_REF, number: 1 });
      expect(detail.number).toBe(1);
      expect(detail.additions).toBe(15);
      expect(detail.deletions).toBe(3);
      expect(detail.changedFiles).toBe(2);
      expect(detail.viewerPermissions.actions).toEqual(["merge", "draft", "close"]);
      expect(detail.mergeCapabilities).toEqual({
        merge: true,
        squash: false,
        rebase: false,
        "fast-forward": false,
      });

      const summary = yield* provider.getChangeRequestSummary!({ ...BASE_REF, number: 2 });
      expect(summary.baseBranch).toBe("sap-pr/1");
      expect(summary.stack).toEqual({ number: 1, position: 2, size: 2, base: "DEV" });

      const checks = yield* provider.getChangeRequestChecks!({ ...BASE_REF, number: 1 });
      expect(checks.checks).toHaveLength(1);
      expect(checks.checks[0]!.nativeId).toBe("chk-atc");

      const activity = yield* provider.getChangeRequestActivity({ ...BASE_REF, number: 1 });
      expect(activity.commits).toHaveLength(2);
      expect(activity.comments).toHaveLength(1);
      expect(activity.reviewThreads).toHaveLength(1);

      const standaloneStack = yield* provider.getChangeRequestStack!({ ...BASE_REF, number: 4 });
      expect(standaloneStack).toBeNull();

      const branchStack = yield* provider.getChangeRequestStack!({ ...BASE_REF, number: 2 });
      expect(branchStack?.layers.map((layer) => layer.number)).toEqual([1, 2]);
    }),
  );

  it.effect("reads full PR diff and single-commit diff, file paths, and file contents", () =>
    Effect.gen(function* () {
      const pr = makeRecord({ id: "pr-1", number: 1 });
      const { bridge, spies } = makeStubBridge([pr]);
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const fullDiff = yield* provider.getDiff({ ...BASE_REF, number: 1 });
      expect(fullDiff.patch).toContain("+full");

      const commitDiff = yield* provider.getDiff({ ...BASE_REF, number: 1, commit: COMMIT_1 });
      expect(commitDiff.patch).toContain("+commit1");
      expect(spies.getDiff).toHaveBeenCalledWith(expect.objectContaining({ commit: COMMIT_1 }));

      const fullPaths = yield* provider.getDiffFilePaths!({ ...BASE_REF, number: 1 });
      expect(fullPaths.files).toEqual([
        { oldPath: "src/zcl_one.clas.abap", newPath: "src/zcl_one.clas.abap" },
        { oldPath: "src/zcl_two.clas.abap", newPath: "src/zcl_two.clas.abap" },
      ]);

      const commitPaths = yield* provider.getDiffFilePaths!({
        ...BASE_REF,
        number: 1,
        commit: COMMIT_1,
      });
      expect(commitPaths.files).toEqual([
        { oldPath: "src/zcl_one.clas.abap", newPath: "src/zcl_one.clas.abap" },
      ]);

      const fullContents = yield* provider.getDiffFileContents!({
        ...BASE_REF,
        number: 1,
        changeType: "change",
        oldPath: "src/zcl_one.clas.abap",
        newPath: "src/zcl_one.clas.abap",
      });
      expect(fullContents.oldContents).toBe("old@pr");

      const commitContents = yield* provider.getDiffFileContents!({
        ...BASE_REF,
        number: 1,
        commit: COMMIT_1,
        changeType: "change",
        oldPath: "src/zcl_one.clas.abap",
        newPath: "src/zcl_one.clas.abap",
      });
      expect(commitContents.oldContents).toBe(`old@${COMMIT_1}`);
      expect(spies.getDiffFileContents).toHaveBeenCalledWith(
        expect.objectContaining({ commit: COMMIT_1 }),
      );
    }),
  );

  it.effect("falls back to parsing diff.patch when getDiff returns an empty files array", () =>
    Effect.gen(function* () {
      const record = makeRecord({ id: "pr-1", number: 1 });
      const { bridge } = makeStubBridge([record]);
      const emptyFilesBridge = {
        ...bridge,
        getDiff: vi.fn(async () => ({
          patch: [
            "diff --git a/src/zcl_one.clas.abap b/src/zcl_one.clas.abap",
            "--- a/src/zcl_one.clas.abap",
            "+++ b/src/zcl_one.clas.abap",
            "@@ -1,1 +1,1 @@",
            "-old",
            "+new",
            "",
          ].join("\n"),
          truncated: false,
          nextCursor: null,
          files: [],
        })),
      };
      const provider = makeSapPullRequestProvider({ getBridge: () => emptyFilesBridge });

      const result = yield* provider.getDiffFilePaths!({ ...BASE_REF, number: 1 });
      expect(result.files).toEqual([
        { oldPath: "src/zcl_one.clas.abap", newPath: "src/zcl_one.clas.abap" },
      ]);
    }),
  );

  it.effect(
    "parses all files in multi-file unified diff without diff --git headers across hunks",
    () =>
      Effect.gen(function* () {
        const record = makeRecord({ id: "pr-1", number: 1 });
        const { bridge } = makeStubBridge([record]);
        const multiFileBridge = {
          ...bridge,
          getDiff: vi.fn(async () => ({
            patch: [
              "--- a/src/zcl_first.clas.abap",
              "+++ b/src/zcl_first.clas.abap",
              "@@ -1,3 +1,3 @@",
              " line 1",
              "--- fake header inside hunk",
              "+++ also inside hunk",
              "-line 2",
              "+line 2 updated",
              "\\ No newline at end of file",
              "--- a/src/zcl_second.clas.abap",
              "+++ b/src/zcl_second.clas.abap",
              "@@ -1 +1 @@",
              "-old value",
              "+new value",
              "",
            ].join("\n"),
            truncated: false,
            nextCursor: null,
            files: [],
          })),
        };
        const provider = makeSapPullRequestProvider({ getBridge: () => multiFileBridge });

        const result = yield* provider.getDiffFilePaths!({ ...BASE_REF, number: 1 });
        expect(result.files).toEqual([
          { oldPath: "src/zcl_first.clas.abap", newPath: "src/zcl_first.clas.abap" },
          { oldPath: "src/zcl_second.clas.abap", newPath: "src/zcl_second.clas.abap" },
        ]);
      }),
  );

  it.effect(
    "normalizes legacy SAP PR patches and strips a/ b/ prefixes across getDiff, getDiffFilePaths, and getDiffFileContents (#184)",
    () =>
      Effect.gen(function* () {
        const record = makeRecord({ id: "pr-184", number: 184 });
        const legacyPatch = [
          "--- a/src/zcl_mp_document_service.clas.abap",
          "+++ b/src/zcl_mp_document_service.clas.abap",
          "@@ -10,3 +10,2 @@",
          " METHOD process.",
          "--- comment inside hunk",
          "-  rv_ok = abap_false.",
          "+  rv_ok = abap_true.",
          "--- a/src/zcl_mob_pick_task_service.clas.testclasses.abap",
          "+++ b/src/zcl_mob_pick_task_service.clas.testclasses.abap",
          "@@ -1,1 +1,1 @@",
          "-  cl_abap_unit_assert=>fail( ).",
          "+  cl_abap_unit_assert=>assert_true( abap_true ).",
          "--- /dev/null",
          "+++ b/src/zcl_added.clas.abap",
          "@@ -0,0 +1,1 @@",
          "+CLASS zcl_added DEFINITION.",
          "--- a/src/zcl_deleted.clas.abap",
          "+++ /dev/null",
          "@@ -1,1 +0,0 @@",
          "-CLASS zcl_deleted DEFINITION.",
          "",
        ].join("\n");

        const { bridge, spies } = makeStubBridge([record], {
          getDiff: vi.fn(async () => ({
            patch: legacyPatch,
            truncated: false,
            nextCursor: null,
            files: [
              {
                oldPath: "a/src/zcl_mp_document_service.clas.abap",
                newPath: "b/src/zcl_mp_document_service.clas.abap",
              },
              {
                oldPath: "a/src/zcl_mob_pick_task_service.clas.testclasses.abap",
                newPath: "b/src/zcl_mob_pick_task_service.clas.testclasses.abap",
              },
              {
                oldPath: "/dev/null",
                newPath: "b/src/zcl_added.clas.abap",
              },
              {
                oldPath: "a/src/zcl_deleted.clas.abap",
                newPath: "/dev/null",
              },
            ],
          })),
        });
        const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

        const diff = yield* provider.getDiff({ ...BASE_REF, number: 184 });
        expect(diff.patch).toContain(
          "diff --git a/src/zcl_mp_document_service.clas.abap b/src/zcl_mp_document_service.clas.abap\n--- a/src/zcl_mp_document_service.clas.abap",
        );
        expect(diff.patch).toContain(
          "diff --git a/src/zcl_mob_pick_task_service.clas.testclasses.abap b/src/zcl_mob_pick_task_service.clas.testclasses.abap\n--- a/src/zcl_mob_pick_task_service.clas.testclasses.abap",
        );
        expect(diff.patch).toContain(
          "diff --git a/src/zcl_added.clas.abap b/src/zcl_added.clas.abap\nnew file mode 100644\n--- /dev/null",
        );
        expect(diff.patch).toContain(
          "diff --git a/src/zcl_deleted.clas.abap b/src/zcl_deleted.clas.abap\ndeleted file mode 100644\n--- a/src/zcl_deleted.clas.abap",
        );
        expect(diff.patch).not.toContain("diff --git a/comment");

        const parsedFromUpstream = parseGitDiffFilePaths(diff.patch).map(
          ({ oldPath, newPath }) => ({
            oldPath: oldPath ?? newPath ?? "",
            newPath: newPath ?? oldPath ?? "",
          }),
        );
        const providerPaths = yield* provider.getDiffFilePaths!({ ...BASE_REF, number: 184 });
        const expectedFiles = [
          {
            oldPath: "src/zcl_mp_document_service.clas.abap",
            newPath: "src/zcl_mp_document_service.clas.abap",
          },
          {
            oldPath: "src/zcl_mob_pick_task_service.clas.testclasses.abap",
            newPath: "src/zcl_mob_pick_task_service.clas.testclasses.abap",
          },
          {
            oldPath: "src/zcl_added.clas.abap",
            newPath: "src/zcl_added.clas.abap",
          },
          {
            oldPath: "src/zcl_deleted.clas.abap",
            newPath: "src/zcl_deleted.clas.abap",
          },
        ];
        expect(parsedFromUpstream).toEqual(expectedFiles);
        expect(providerPaths.files).toEqual(expectedFiles);

        const section = diffFileSection(diff.patch, "src/zcl_mp_document_service.clas.abap");
        expect(section).not.toBeNull();
        expect(section).toContain("rv_ok = abap_true.");
        expect(section).toContain("--- comment inside hunk");

        const fileKey = (oldPath: string, newPath: string) => `${oldPath}\0${newPath}`;
        const knownKeys = new Set(providerPaths.files.map((f) => fileKey(f.oldPath, f.newPath)));
        for (const entry of parsedFromUpstream) {
          expect(knownKeys.has(fileKey(entry.oldPath, entry.newPath))).toBe(true);
        }

        const contents = yield* provider.getDiffFileContents!({
          ...BASE_REF,
          number: 184,
          changeType: "change",
          oldPath: "a/src/zcl_mp_document_service.clas.abap",
          newPath: "b/src/zcl_mp_document_service.clas.abap",
        });
        expect(contents.oldContents).toBe("old@pr");
        expect(spies.getDiffFileContents).toHaveBeenCalledWith(
          expect.objectContaining({
            oldPath: "src/zcl_mp_document_service.clas.abap",
            newPath: "src/zcl_mp_document_service.clas.abap",
          }),
        );

        // Idempotency: patch that already contains `diff --git ` headers must not be duplicated.
        const alreadyNormalized = diff.patch;
        const { bridge: modernBridge } = makeStubBridge([record], {
          getDiff: vi.fn(async () => ({
            patch: alreadyNormalized,
            truncated: false,
            nextCursor: null,
          })),
        });
        const modernProvider = makeSapPullRequestProvider({ getBridge: () => modernBridge });
        const modernDiff = yield* modernProvider.getDiff({ ...BASE_REF, number: 184 });
        expect(modernDiff.patch).toBe(alreadyNormalized);

        // Headerless section with an explicit mode line keeps `diff --git ` first.
        const modeBeforeHeader = [
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/zcl_mode_only.clas.abap",
          "@@ -0,0 +1,1 @@",
          "+CLASS zcl_mode_only DEFINITION.",
          "",
        ].join("\n");
        const { bridge: modeBridge } = makeStubBridge([record], {
          getDiff: vi.fn(async () => ({
            patch: modeBeforeHeader,
            truncated: false,
            nextCursor: null,
          })),
        });
        const modeProvider = makeSapPullRequestProvider({ getBridge: () => modeBridge });
        const modeDiff = yield* modeProvider.getDiff({ ...BASE_REF, number: 184 });
        expect(modeDiff.patch).toContain(
          "diff --git a/src/zcl_mode_only.clas.abap b/src/zcl_mode_only.clas.abap\nnew file mode 100644\n--- /dev/null",
        );
        expect(diffFileSection(modeDiff.patch, "src/zcl_mode_only.clas.abap")).toContain(
          "new file mode 100644",
        );
      }),
  );

  it.effect("preserves binary and truncated file error details in mapBridgeError", () =>
    Effect.gen(function* () {
      const record = makeRecord({ id: "pr-1", number: 1 });
      const { bridge } = makeStubBridge([record]);
      const binaryBridge = {
        ...bridge,
        getDiffFileContents: vi.fn(async () => {
          throw { code: "SAP_PR_BINARY_FILE", message: "binary" };
        }),
      };
      const binaryProvider = makeSapPullRequestProvider({ getBridge: () => binaryBridge });
      const binaryExit = yield* Effect.exit(
        binaryProvider.getDiffFileContents!({
          ...BASE_REF,
          number: 1,
          changeType: "change",
          oldPath: "src/icon.png",
          newPath: "src/icon.png",
        }),
      );
      expect(Exit.isFailure(binaryExit)).toBe(true);
      expect(String(binaryExit)).toContain("бинарного");

      const truncatedBridge = {
        ...bridge,
        getDiffFileContents: vi.fn(async () => {
          throw { code: "SAP_PR_CONTENT_TRUNCATED", message: "truncated" };
        }),
      };
      const truncatedProvider = makeSapPullRequestProvider({ getBridge: () => truncatedBridge });
      const truncatedExit = yield* Effect.exit(
        truncatedProvider.getDiffFileContents!({
          ...BASE_REF,
          number: 1,
          changeType: "change",
          oldPath: "src/zcl_big.clas.abap",
          newPath: "src/zcl_big.clas.abap",
        }),
      );
      expect(Exit.isFailure(truncatedExit)).toBe(true);
      expect(String(truncatedExit)).toContain("усечён");
    }),
  );

  it.effect("gates merge on parent dependsOn state and PR lifecycle state", () =>
    Effect.gen(function* () {
      const parentStates: ReadonlyArray<SapPrState> = [
        "open",
        "closed",
        "merging",
        "reconciling",
        "needs_attention",
      ];

      for (const parentState of parentStates) {
        const parent = makeRecord({ id: "pr-1", number: 1, state: parentState });
        const child = makeRecord({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
        const { bridge, spies } = makeStubBridge([parent, child]);
        const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

        const perms = yield* provider.getViewerPermissions({ ...BASE_REF, number: 2 });
        expect(perms.actions).not.toContain("merge");

        const exit = yield* Effect.exit(
          provider.runAction({ ...BASE_REF, number: 2, action: "merge" }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(spies.merge).not.toHaveBeenCalled();
      }

      const blockedSelfStates: ReadonlyArray<{
        readonly state: SapPrState;
        readonly isDraft: boolean;
        readonly expectedActions: ReadonlyArray<string>;
      }> = [
        { state: "merging", isDraft: false, expectedActions: [] },
        { state: "reconciling", isDraft: false, expectedActions: [] },
        { state: "needs_attention", isDraft: false, expectedActions: ["close"] },
        { state: "merged", isDraft: false, expectedActions: [] },
        { state: "closed", isDraft: false, expectedActions: [] },
        { state: "open", isDraft: true, expectedActions: ["ready", "close"] },
      ];

      for (const scenario of blockedSelfStates) {
        const pr = makeRecord({
          id: "pr-10",
          number: 10,
          state: scenario.state,
          isDraft: scenario.isDraft,
        });
        const { bridge, spies } = makeStubBridge([pr]);
        const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

        const perms = yield* provider.getViewerPermissions({ ...BASE_REF, number: 10 });
        expect(perms.actions).toEqual(scenario.expectedActions);

        const exit = yield* Effect.exit(
          provider.runAction({ ...BASE_REF, number: 10, action: "merge" }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(spies.merge).not.toHaveBeenCalled();
      }
    }),
  );

  it.effect("enforces ADR-0003 Fiber Guard on real Effect fiber with McpInvocationContext", () =>
    Effect.gen(function* () {
      const pr = makeRecord({ id: "pr-1", number: 1 });
      const getPrSpy = vi.fn(async () => pr);
      const listPrsSpy = vi.fn(async () => ({ items: [pr], viewer: "alice", truncated: false }));
      const { bridge, spies } = makeStubBridge([pr], {
        getPr: getPrSpy,
        listPrs: listPrsSpy,
      });
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const mcpMergeExit = yield* provider
        .runAction({ ...BASE_REF, number: 1, action: "merge" })
        .pipe(
          Effect.provideService(TestMcpInvocationContext, { requestNamespace: "mcp-test" }),
          Effect.exit,
        );
      expect(Exit.isFailure(mcpMergeExit)).toBe(true);
      if (Exit.isFailure(mcpMergeExit)) {
        const error = mcpMergeExit.cause.reasons[0];
        expect(error?._tag).toBe("Fail");
        if (error?._tag === "Fail") {
          expect(error.error).toBeInstanceOf(PullRequestProviderError);
          expect(error.error.reason).toBe("forbidden");
          expect(error.error.detail).toContain("ADR-0003");
        }
      }
      expect(spies.merge).not.toHaveBeenCalled();
      expect(getPrSpy).not.toHaveBeenCalled();
      expect(listPrsSpy).not.toHaveBeenCalled();

      const mcpAutoMergeExit = yield* provider
        .runAction({ ...BASE_REF, number: 1, action: "enable-auto-merge" })
        .pipe(
          Effect.provideService(TestMcpInvocationContext, { requestNamespace: "mcp-test" }),
          Effect.exit,
        );
      expect(Exit.isFailure(mcpAutoMergeExit)).toBe(true);
      expect(spies.merge).not.toHaveBeenCalled();
      expect(getPrSpy).not.toHaveBeenCalled();

      const humanAutoMergeExit = yield* Effect.exit(
        provider.runAction({ ...BASE_REF, number: 1, action: "enable-auto-merge" }),
      );
      expect(Exit.isFailure(humanAutoMergeExit)).toBe(true);
      if (
        Exit.isFailure(humanAutoMergeExit) &&
        humanAutoMergeExit.cause.reasons[0]?._tag === "Fail"
      ) {
        expect(humanAutoMergeExit.cause.reasons[0].error.reason).toBe("forbidden");
        expect(humanAutoMergeExit.cause.reasons[0].error.detail).toContain("ADR-0003");
      }
      expect(getPrSpy).not.toHaveBeenCalled();

      const mcpPerms = yield* provider
        .getViewerPermissions({ ...BASE_REF, number: 1 })
        .pipe(Effect.provideService(TestMcpInvocationContext, { requestNamespace: "mcp-test" }));
      expect(mcpPerms.actions).not.toContain("merge");

      const humanResult = yield* provider.runAction({
        ...BASE_REF,
        number: 1,
        action: "merge",
        expectedHeadSha: COMMIT_2,
      });
      expect(spies.merge).toHaveBeenCalledTimes(1);
      expect(humanResult?.number).toBe(1);
    }),
  );

  it.effect("streams changeRequestEvents, filters foreign repos, and unsubscribes on close", () =>
    Effect.gen(function* () {
      const providerNoBridge = makeSapPullRequestProvider({ getBridge: () => null });
      const emptyEvents = yield* Stream.runCollect(
        providerNoBridge.changeRequestEvents!({ ...BASE_REF, number: 1 }),
      );
      expect(emptyEvents).toHaveLength(0);

      let activeListener: ((event: SapPrEvent) => void) | null = null;
      const unsubscribe = vi.fn(() => {
        activeListener = null;
      });
      const { bridge } = makeStubBridge([makeRecord({ id: "pr-1", number: 1 })], {
        subscribePrEvents: (listener) => {
          activeListener = listener;
          return unsubscribe;
        },
      });
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const collectorFiber = yield* provider.changeRequestEvents!({ ...BASE_REF, number: 1 }).pipe(
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* Effect.yieldNow;
      expect(activeListener).not.toBeNull();

      // Foreign repo event must be ignored.
      activeListener!({ type: "sap.pr.changed", repository: "sap-pr/other-profile", prNumber: 1 });
      // Matching events (3 + 1 initial = 4).
      activeListener!({ type: "sap.pr.changed", repository: REPO, prNumber: 2 });
      const job: SapBackgroundJob = {
        id: "job-1",
        kind: "pr_merge",
        workspaceId: "ws-1",
        profileId: "dev-main",
        prId: "pr-1",
        prNumber: 1,
        commitOid: COMMIT_2,
        state: "running",
        phase: "activating",
        label: "Activating",
        completedSteps: 1,
        totalSteps: 3,
        pct: 33,
        startedAt: "2026-01-01T10:00:00.000Z",
        updatedAt: "2026-01-01T10:00:05.000Z",
      };
      activeListener!({ type: "sap.job.changed", job });
      activeListener!({ type: "sap.pr.mergeProgress", repository: REPO, prNumber: 1, pct: 80 });

      const collected = yield* Fiber.join(collectorFiber);
      expect(collected).toHaveLength(4);
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("handles check logs, rerun, edits, comments, reviews, and thread operations", () =>
    Effect.gen(function* () {
      const pr = makeRecord({ id: "pr-1", number: 1 });
      const { bridge, spies } = makeStubBridge([pr]);
      const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

      const logs = yield* provider.getCheckLogs!({
        ...BASE_REF,
        checks: [
          { name: "ATC Check", url: null, nativeId: "chk-atc" },
          { name: "Missing Check", url: null },
        ],
        tailLines: 2,
      });
      expect(logs[0]).toEqual({
        name: "ATC Check",
        url: `https://${SAP_PR_HOST}/${REPO}/pull/1`,
        log: "line-3\nline-4",
        truncated: true,
        detail: null,
      });
      expect(logs[1]!.log).toBeNull();
      expect(logs[1]!.detail).not.toBeNull();

      const reruns = yield* provider.rerunChecks!({
        ...BASE_REF,
        checks: [{ name: "ATC Check", url: `https://${SAP_PR_HOST}/${REPO}/pull/1` }],
      });
      expect(reruns).toEqual([{ name: "ATC Check", rerun: true, detail: null }]);
      expect(spies.recheck).toHaveBeenCalledWith(
        expect.objectContaining({ number: 1, checkNames: ["ATC Check"] }),
      );

      const pr2 = makeRecord({
        id: "pr-2",
        number: 2,
        checks: [
          {
            id: "chk-atc-pr2",
            name: "ATC Check",
            status: "failure",
            rerunnable: true,
          },
          {
            id: "chk-static",
            name: "Manual Gate",
            status: "pending",
            rerunnable: false,
          },
        ],
      });
      const { bridge: multiBridge, spies: multiSpies } = makeStubBridge([pr, pr2]);
      const multiProvider = makeSapPullRequestProvider({ getBridge: () => multiBridge });
      const multiReruns = yield* multiProvider.rerunChecks!({
        ...BASE_REF,
        checks: [
          { name: "ATC Check", url: null, nativeId: "chk-atc-pr2" },
          { name: "Manual Gate", url: null, nativeId: "chk-static" },
        ],
      });
      expect(multiReruns).toEqual([
        { name: "ATC Check", rerun: true, detail: null },
        { name: "Manual Gate", rerun: false, detail: "Перезапуск этой проверки недоступен." },
      ]);
      expect(multiSpies.recheck).toHaveBeenCalledTimes(1);
      expect(multiSpies.recheck).toHaveBeenCalledWith(
        expect.objectContaining({ number: 2, checkNames: ["ATC Check"] }),
      );

      yield* provider.updateChangeRequest!({ ...BASE_REF, number: 1, title: "Updated" });
      yield* provider.runAction({ ...BASE_REF, number: 1, action: "close" });
      const reopen = yield* provider
        .runAction({ ...BASE_REF, number: 1, action: "reopen" })
        .pipe(Effect.flip);
      expect(reopen.detail).toContain("PR_CLOSED_CREATE_NEW");
      yield* provider.comment({ ...BASE_REF, number: 1, body: "Nice!" });
      yield* provider.submitReview({
        ...BASE_REF,
        number: 1,
        verdict: "approve",
        body: "LGTM",
        comments: [],
      });
      yield* provider.replyToThread({ ...BASE_REF, number: 1, threadId: "t-1", body: "Fixed" });
      yield* provider.setThreadResolution({
        ...BASE_REF,
        number: 1,
        threadId: "t-1",
        resolved: true,
      });

      expect(spies.updatePr).toHaveBeenCalledWith(expect.objectContaining({ title: "Updated" }));
      expect(spies.close).toHaveBeenCalledWith(expect.objectContaining({ number: 1 }));
      expect(spies.comment).toHaveBeenCalledWith(expect.objectContaining({ body: "Nice!" }));
      expect(spies.submitReview).toHaveBeenCalledWith(
        expect.objectContaining({ verdict: "approve" }),
      );
      expect(spies.replyThread).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "t-1", body: "Fixed" }),
      );
      expect(spies.resolveThread).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "t-1", resolved: true }),
      );
    }),
  );

  it.effect("maps bridge errors to typed PullRequestProviderError reasons", () =>
    Effect.gen(function* () {
      const noBridgeProvider = makeSapPullRequestProvider({ getBridge: () => null });
      const unauthExit = yield* Effect.exit(noBridgeProvider.getViewer({ cwd: "/workspace/sap" }));
      expect(Exit.isFailure(unauthExit)).toBe(true);
      if (Exit.isFailure(unauthExit) && unauthExit.cause.reasons[0]?._tag === "Fail") {
        expect(unauthExit.cause.reasons[0].error.reason).toBe("unauthenticated");
      }

      const cases: ReadonlyArray<{
        readonly code: string;
        readonly expected: PullRequestProviderError["reason"];
        readonly retryAt?: number;
      }> = [
        { code: "SAP_PR_NOT_FOUND", expected: "not-found" },
        { code: "ADR_0003_BLOCKED", expected: "forbidden" },
        { code: "SAP_NOT_CONFIGURED", expected: "unauthenticated" },
        { code: "RATE_LIMITED", expected: "rate-limited", retryAt: 1_700_000_000_000 },
        { code: "UNEXPECTED", expected: "failed" },
      ];

      for (const item of cases) {
        const { bridge } = makeStubBridge([], {
          getPr: async () => {
            const err = Object.assign(new Error(`boom ${item.code}`), {
              code: item.code,
              ...(item.retryAt === undefined ? {} : { retryAt: item.retryAt }),
            });
            throw err;
          },
        });
        const provider = makeSapPullRequestProvider({ getBridge: () => bridge });
        const exit = yield* Effect.exit(provider.getChangeRequest({ ...BASE_REF, number: 99 }));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
          expect(exit.cause.reasons[0].error.reason).toBe(item.expected);
          if (item.retryAt !== undefined) {
            expect(exit.cause.reasons[0].error.retryAt).toBe(item.retryAt);
          }
        }
      }
    }),
  );

  it.effect(
    "marks open PR conflicting, blocks merge action on safety block, and keeps merging/reconciling unknown (#229)",
    () =>
      Effect.gen(function* () {
        const blocked = makeRecord({
          id: "pr-229",
          number: 229,
          state: "open",
          isDraft: false,
          recoveryBlock: { active: true, reason: "pending_publication" },
        });
        const pendingCreate = makeRecord({
          id: "pr-230",
          number: 230,
          state: "open",
          isDraft: false,
          resolvedTransport: null,
          pendingTransportCreate: true,
        });
        const ctsReason = makeRecord({
          id: "pr-231",
          number: 231,
          state: "open",
          isDraft: false,
          reconcileReport: { conflictReason: "cts_missing (E071 empty)" },
        });
        const transportJobErr = makeRecord({
          id: "pr-232",
          number: 232,
          state: "open",
          isDraft: false,
          resolvedTransport: null,
          mergeJob: {
            jobId: "job-tr-err",
            state: "failed",
            errorCode: "transport_create_outcome_unknown",
          },
        });
        const mergingCreating = makeRecord({
          id: "pr-233",
          number: 233,
          state: "merging",
          isDraft: false,
          resolvedTransport: null,
          mergeJob: { jobId: "job-merging", state: "running", phase: "creating_transport" },
        });
        const reconcilingBlocked = makeRecord({
          id: "pr-234",
          number: 234,
          state: "reconciling",
          isDraft: false,
          recoveryBlock: { active: true, reason: "reconcile_required" },
        });
        const v149ReconcileStartFailed = makeRecord({
          id: "pr-235",
          number: 235,
          state: "open",
          isDraft: false,
          reconcileReport: { conflictReason: "RECONCILE_START_FAILED" },
        });
        const v149PendingPubMergeJob = makeRecord({
          id: "pr-236",
          number: 236,
          state: "open",
          isDraft: false,
          mergeJob: {
            jobId: "job-pending-pub",
            state: "failed",
            completedSteps: 1,
            totalSteps: 3,
            errorCode: "SAP_PR_PENDING_PUBLICATION",
          },
        });
        const v149ReconcileRequired = makeRecord({
          id: "pr-237",
          number: 237,
          state: "open",
          isDraft: false,
          reconcileReport: { conflictReason: "reconcile_required: restart" },
        });
        const { bridge, spies } = makeStubBridge([
          blocked,
          pendingCreate,
          ctsReason,
          transportJobErr,
          mergingCreating,
          reconcilingBlocked,
          v149ReconcileStartFailed,
          v149PendingPubMergeJob,
          v149ReconcileRequired,
        ]);
        const provider = makeSapPullRequestProvider({ getBridge: () => bridge });

        for (const num of [229, 230, 231, 232, 235, 236, 237]) {
          const detail = yield* provider.getChangeRequest({ ...BASE_REF, number: num });
          const perms = yield* provider.getViewerPermissions({ ...BASE_REF, number: num });
          expect(detail.mergeability, `PR #${num}`).toBe("conflicting");
          expect(perms.actions, `PR #${num}`).not.toContain("merge");

          const exit = yield* Effect.exit(
            provider.runAction({ ...BASE_REF, number: num, action: "merge" }),
          );
          expect(Exit.isFailure(exit), `runAction PR #${num}`).toBe(true);
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            expect(exit.cause.reasons[0].error.reason).toBe("forbidden");
          }
        }
        expect(spies.merge).not.toHaveBeenCalled();

        const mergingDetail = yield* provider.getChangeRequest({ ...BASE_REF, number: 233 });
        const reconcilingDetail = yield* provider.getChangeRequest({ ...BASE_REF, number: 234 });
        expect(mergingDetail.mergeability).toBe("unknown");
        expect(reconcilingDetail.mergeability).toBe("unknown");
      }),
  );
});
