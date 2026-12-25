// oxlint-disable t3code/no-mock-soup-in-tests -- end-to-end PullRequestsToolkit + PullRequestService SAP coexistence tests fake host/orchestrator layers that have no standalone in-memory testkit.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  SourceControlProviderKind,
  ThreadId,
  type OrchestrationProjectShell,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import {
  SAP_PR_HOST,
  makeSapPullRequestProvider,
  registerActiveSapPullRequestBridge,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "@t3tools/source-control-sap";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  gitManagerTestLayer,
  type PullRequestTestThread,
  v2PullRequestThread,
} from "../../testkit/PullRequestFixtures.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as PullRequestsHandlers from "../mcp/toolkits/pullRequests/handlers.ts";
import { PullRequestsToolkit } from "../mcp/toolkits/pullRequests/tools.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import { resolveTarget } from "../pullRequest/pullRequestTarget.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";

const PROJECT_ID = ProjectId.make("project-hybrid-1");
const THREAD_ID = ThreadId.make("thread-hybrid-1");
const GITLAB_HOST = "gitlab.example.com";
const GITLAB_REPO = "org/hybrid-repo";
const SAP_PROFILE_ID = "dev-erp";
const SAP_REPO = `sap-pr/${SAP_PROFILE_ID}`;

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["pull-requests"]),
  issuedAt: 1,
};

function makeGitLabProject(): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "Hybrid GitLab + SAP Project",
    workspaceRoot: "/workspace/hybrid",
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity: {
      canonicalKey: `${GITLAB_HOST}/${GITLAB_REPO}`,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `https://${GITLAB_HOST}/${GITLAB_REPO}.git`,
      },
      provider: SourceControlProviderKind.make("gitlab"),
      displayName: GITLAB_REPO,
      owner: "org",
      name: "hybrid-repo",
    },
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function makeThread(
  pullRequests: ReadonlyArray<ThreadPullRequestLink>,
  overrides: Partial<PullRequestTestThread> = {},
): PullRequestTestThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Hybrid SAP Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feat/abap-pricing",
    worktreePath: "/workspace/hybrid-wt",
    pullRequests,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeSapLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: SAP_PR_HOST,
    repository: SAP_REPO,
    number,
    url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/${number}`,
    source: "created",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot: {
      state: "open",
      title: `SAP PR #${number}`,
      headBranch: `sap-pr/${number}`,
      baseBranch: "DEV",
      isDraft: true,
      updatedAt: "2026-08-10T01:00:00.000Z",
      syncedAt: "2026-08-10T01:00:00.000Z",
    },
    stack: null,
    ...overrides,
  };
}

function makeGitLabLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: GITLAB_HOST,
    repository: GITLAB_REPO,
    number,
    url: `https://${GITLAB_HOST}/${GITLAB_REPO}/-/merge_requests/${number}`,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot: {
      state: "open",
      title: `GitLab MR !${number}`,
      headBranch: "feat/abap-pricing",
      baseBranch: "main",
      isDraft: false,
      updatedAt: "2026-08-10T01:00:00.000Z",
      syncedAt: "2026-08-10T01:00:00.000Z",
    },
    stack: null,
    ...overrides,
  };
}

function makeSapPrRecord(overrides: Partial<SapPullRequestRecord> = {}): SapPullRequestRecord {
  const number = overrides.number ?? 42;
  const profileId = overrides.profileId ?? SAP_PROFILE_ID;
  return {
    id: overrides.id ?? `sap-pr-${number}`,
    number,
    repository: overrides.repository ?? `sap-pr/${profileId}`,
    workspaceId: "ws-hybrid-1",
    worktreePath: "/workspace/hybrid-wt",
    branch: "feat/abap-pricing",
    baseEnv: "DEV",
    profileId,
    dependsOnPrId: null,
    title: overrides.title ?? `SAP PR #${number} draft`,
    body: overrides.body ?? "SAP ABAP pricing fix",
    state: overrides.state ?? "open",
    isDraft: overrides.isDraft ?? true,
    headCommitOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    commits: [
      {
        oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        seq: 1,
        title: "Adjust ZCL_PRICING",
        timestamp: "2026-08-10T00:00:00.000Z",
        author: { login: "dev_abap", name: "ABAP Dev" },
        additions: 5,
        deletions: 2,
        changedFiles: 1,
      },
    ],
    checks: [
      {
        id: "chk-syntax",
        name: "ABAP Syntax",
        status: "success",
        description: "OK",
        required: true,
      },
    ],
    comments: overrides.comments ?? [
      {
        id: "sap-comment-1",
        author: { login: "reviewer_abap", name: "Reviewer" },
        body: "Please check pricing rounding.",
        createdAt: "2026-08-10T00:30:00.000Z",
      },
    ],
    reviewThreads: overrides.reviewThreads ?? [
      {
        id: "sap-thread-1",
        path: "src/zcl_pricing.clas.abap",
        line: 14,
        side: "right",
        isResolved: false,
        isOutdated: false,
        canResolve: true,
        comments: [
          {
            id: "sap-inline-1",
            author: { login: "reviewer_abap", name: "Reviewer" },
            body: "Use DECFLOAT34 here.",
            createdAt: "2026-08-10T00:45:00.000Z",
          },
        ],
      },
    ],
    author: { login: "dev_abap", name: "ABAP Dev" },
    additions: 5,
    deletions: 2,
    changedFiles: 1,
    createdAt: "2026-08-10T00:00:00.000Z",
    updatedAt: "2026-08-10T01:00:00.000Z",
  };
}

interface RecordedCalls {
  readonly sapRead: Array<{ readonly repository: string; readonly number: number }>;
  readonly sapUpdate: Array<{
    readonly repository: string;
    readonly number: number;
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly isDraft?: boolean | undefined;
  }>;
  readonly sapClose: Array<{ readonly repository: string; readonly number: number }>;
  readonly sapComment: Array<{
    readonly repository: string;
    readonly number: number;
    readonly body: string;
  }>;
  readonly sapReply: Array<{
    readonly repository: string;
    readonly number: number;
    readonly threadId: string;
    readonly body: string;
  }>;
  readonly sapResolve: Array<{
    readonly repository: string;
    readonly number: number;
    readonly threadId: string;
    readonly resolved: boolean;
  }>;
  readonly gitlab: Array<{
    readonly op: string;
    readonly host: string;
    readonly repository: string;
    readonly number: number;
  }>;
}

const baseSupportLayer = WorkspaceFolders.layer.pipe(
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "t3-sap-pr-tools-",
      name: "sap-pr-tools",
      environmentDescriptor: {
        environmentId: EnvironmentId.make("environment-1"),
        label: "Test",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      },
    }),
  ),
);

function makeHybridHarness(options: {
  readonly thread: PullRequestTestThread;
  readonly sapPrs?: ReadonlyArray<SapPullRequestRecord>;
}) {
  return Effect.gen(function* () {
    const project = makeGitLabProject();
    const prs = [...(options.sapPrs ?? [makeSapPrRecord()])];
    const calls: RecordedCalls = {
      sapRead: [],
      sapUpdate: [],
      sapClose: [],
      sapComment: [],
      sapReply: [],
      sapResolve: [],
      gitlab: [],
    };

    const bridge: SapPullRequestBridge = {
      getViewer: async () => "dev_abap",
      getAuthStatus: async () => ({ authenticated: true, account: "dev_abap" }),
      resolveProfilesForWorkspace: async ({ projectId }) =>
        projectId === PROJECT_ID ? [{ profileId: SAP_PROFILE_ID }] : [],
      listPrs: async ({ repository }) => ({
        items: prs.filter((item) => item.repository.toLowerCase() === repository.toLowerCase()),
        viewer: "dev_abap",
        truncated: false,
      }),
      getPr: async ({ repository, number }) => {
        calls.sapRead.push({ repository, number });
        return (
          prs.find(
            (item) =>
              item.repository.toLowerCase() === repository.toLowerCase() && item.number === number,
          ) ?? null
        );
      },
      getActivity: async ({ repository, number }) => {
        const pr = prs.find(
          (item) =>
            item.repository.toLowerCase() === repository.toLowerCase() && item.number === number,
        );
        return {
          author: pr?.author ?? null,
          comments: pr?.comments ?? [],
          commentCount: pr?.comments?.length ?? 0,
          commentsTruncated: false,
          reviewThreads: pr?.reviewThreads ?? [],
          commits: pr?.commits ?? [],
        };
      },
      getDiff: async () => ({
        patch:
          "diff --git a/src/zcl_pricing.clas.abap b/src/zcl_pricing.clas.abap\n@@ -1 +1 @@\n-DATA lv_x TYPE p.\n+DATA lv_x TYPE decfloat34.\n",
        truncated: false,
        nextCursor: null,
      }),
      getDiffFileContents: async () => ({ oldContents: "", newContents: "" }),
      recheck: async () => ({ jobId: "job-1" }),
      updatePr: async (input) => {
        calls.sapUpdate.push({
          repository: input.repository,
          number: input.number,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.isDraft !== undefined ? { isDraft: input.isDraft } : {}),
        });
        const idx = prs.findIndex(
          (item) =>
            item.repository.toLowerCase() === input.repository.toLowerCase() &&
            item.number === input.number,
        );
        if (idx !== -1) {
          const current = prs[idx]!;
          prs[idx] = {
            ...current,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.isDraft !== undefined ? { isDraft: input.isDraft } : {}),
          };
          return { pr: prs[idx]! };
        }
        return undefined;
      },
      comment: async ({ repository, number, body }) => {
        calls.sapComment.push({ repository, number, body });
      },
      submitReview: async () => undefined,
      replyThread: async ({ repository, number, threadId, body }) => {
        calls.sapReply.push({ repository, number, threadId, body });
      },
      resolveThread: async ({ repository, number, threadId, resolved }) => {
        calls.sapResolve.push({ repository, number, threadId, resolved });
      },
      merge: async () => ({ jobId: "job-merge" }),
      reconcile: async () => ({ jobId: "job-reconcile" }),
      resumeMerge: async () => ({ jobId: "job-resume" }),
      acceptSapState: async () => undefined,
      close: async ({ repository, number }) => {
        calls.sapClose.push({ repository, number });
        const idx = prs.findIndex(
          (item) =>
            item.repository.toLowerCase() === repository.toLowerCase() && item.number === number,
        );
        if (idx !== -1) {
          prs[idx] = { ...prs[idx]!, state: "closed" };
          return { pr: prs[idx]! };
        }
        return undefined;
      },
      listJobs: async () => [],
      subscribePrEvents: () => () => undefined,
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => registerActiveSapPullRequestBridge(bridge)),
      () => Effect.sync(() => registerActiveSapPullRequestBridge(null)),
    );

    const gitlabProvider: PullRequestProviderApi = fakePullRequestProvider("gitlab", {
      capabilities: {
        diff: true,
        comment: true,
        actions: ["merge", "close", "reopen", "ready", "draft"],
        mergeMethods: ["merge", "squash", "rebase"],
        search: true,
        review: {
          inlineComment: true,
          rangeComment: false,
          reply: true,
          resolve: true,
          verdicts: ["comment", "approve", "request-changes"],
        },
        reviewers: { request: false, listCandidates: false },
        edit: { changeRequest: true, comment: false },
      },
      getViewer: () => Effect.succeed("gitlab-user"),
      getChangeRequest: (input) => {
        calls.gitlab.push({
          op: "getChangeRequest",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        if (input.repository.toLowerCase().startsWith("sap-pr/")) {
          return Effect.fail(
            new PullRequestProviderError({
              provider: SourceControlProviderKind.make("gitlab"),
              operation: "getChangeRequest",
              reason: "failed",
              detail: `GitLab CLI command failed: invalid project ${input.repository}`,
            }),
          );
        }
        return Effect.succeed({
          number: input.number,
          title: `GitLab MR !${input.number}`,
          body: "GitLab MR body",
          url: `https://${input.host}/${input.repository}/-/merge_requests/${input.number}`,
          author: { login: "gitlab-user", name: "GitLab User", avatarUrl: null },
          headBranch: "feat/abap-pricing",
          baseBranch: "main",
          headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          state: "open",
          isDraft: true,
          mergeability: "mergeable",
          additions: 1,
          deletions: 0,
          changedFiles: 1,
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-02T00:00:00.000Z",
          mergedAt: null,
          mergedBy: null,
          closedAt: null,
          reviewRequestLogins: [],
          reviewers: [],
          labels: [],
          checks: [],
          mergeCapabilities: { merge: true, squash: true, rebase: true },
          viewerPermissions: {
            actions: ["merge", "close", "reopen", "ready", "draft"],
            comment: true,
            resolve: true,
            verdicts: ["comment", "approve", "request-changes"],
            requestReviewers: false,
            labels: false,
            editChangeRequest: true,
          },
        });
      },
      getChangeRequestActivity: (input) => {
        calls.gitlab.push({
          op: "getChangeRequestActivity",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.succeed({
          comments: [],
          commentCount: 0,
          commentsTruncated: false,
          reviewThreads: [],
          commits: [],
        });
      },
      getViewerPermissions: () =>
        Effect.succeed({
          actions: ["merge", "close", "reopen", "ready", "draft"],
          comment: true,
          resolve: true,
          verdicts: ["comment", "approve", "request-changes"],
          requestReviewers: false,
          labels: false,
          editChangeRequest: true,
        }),
      updateChangeRequest: (input) => {
        calls.gitlab.push({
          op: "updateChangeRequest",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.void;
      },
      runAction: (input) => {
        calls.gitlab.push({
          op: `runAction:${input.action}`,
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.undefined;
      },
      comment: (input) => {
        calls.gitlab.push({
          op: "comment",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.void;
      },
      replyToThread: (input) => {
        calls.gitlab.push({
          op: "replyToThread",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.void;
      },
      setThreadResolution: (input) => {
        calls.gitlab.push({
          op: "setThreadResolution",
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
        return Effect.void;
      },
    });

    const sapProvider = makeSapPullRequestProvider({ getBridge: () => bridge });
    const realProjects = yield* ProjectService.ProjectService;
    const realOrchestrator = yield* Orchestrator.OrchestratorV2;
    const realThreads = yield* ThreadManagement.ThreadManagementService;
    const realWorkspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;

    const projectLayer = Layer.succeed(
      ProjectService.ProjectService,
      ProjectService.ProjectService.of({
        ...realProjects,
        getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
        listShells: () => Effect.succeed([project]),
        topologyRevision: Effect.succeed(1),
      }),
    );

    const prServiceDeps = Layer.mergeAll(
      projectLayer,
      ServerSettings.layerTest(DEFAULT_SERVER_SETTINGS),
      PullRequestFilesViewed.layer,
      PullRequestReadCache.layer,
      SourceControlRateLimit.layer,
      Layer.succeed(
        RepositoryIdentityResolver.RepositoryIdentityResolver,
        RepositoryIdentityResolver.RepositoryIdentityResolver.of({
          resolve: () => Effect.succeed(project.repositoryIdentity ?? null),
        }),
      ),
      Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
        get: () => Effect.succeed({} as SourceControlProvider["Service"]),
      }),
      Layer.succeed(PullRequestProviderRegistry.PullRequestProviderRegistry, {
        get: (kind) =>
          Effect.succeed(
            kind === gitlabProvider.kind
              ? gitlabProvider
              : kind === sapProvider.kind
                ? sapProvider
                : null,
          ),
        loaded: () => [gitlabProvider, sapProvider],
      }),
    ).pipe(
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provideMerge(KeyValueStore.layerMemory),
      Layer.provideMerge(NodeCrypto.layer),
      Layer.provideMerge(NodeServices.layer),
    );

    const prServiceLayer = PullRequestService.layer.pipe(Layer.provide(prServiceDeps));

    const prService = yield* PullRequestService.PullRequestService.pipe(
      Effect.provide(prServiceLayer),
    );

    const toolkitDeps = Layer.mergeAll(
      projectLayer,
      Layer.succeed(PullRequestService.PullRequestService, prService),
      Layer.succeed(
        PullRequestSyncReactor.PullRequestSyncReactor,
        PullRequestSyncReactor.PullRequestSyncReactor.of({
          start: () => Effect.die("unused"),
          drain: Effect.void,
          requestSync: () => Effect.void,
        }),
      ),
      Layer.succeed(
        PullRequestWatchService.PullRequestWatchService,
        PullRequestWatchService.PullRequestWatchService.of({
          setWatching: () => Effect.die("unused"),
        }),
      ),
      Layer.succeed(
        PullRequestReviewGuideService.PullRequestReviewGuideService,
        PullRequestReviewGuideService.PullRequestReviewGuideService.of({
          get: () => Effect.die("unused"),
          generate: () => Effect.die("unused"),
        }),
      ),
      Layer.succeed(
        Orchestrator.OrchestratorV2,
        Orchestrator.OrchestratorV2.of({
          ...realOrchestrator,
          getThreadShell: (id) =>
            Effect.succeed(id === options.thread.id ? v2PullRequestThread(options.thread) : null),
          dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        }),
      ),
      gitManagerTestLayer({
        pullRequestRead: ({ reference, diff }) =>
          Effect.gen(function* () {
            const detail = yield* prService.detail({ ...reference, allowStale: false });
            const activity = yield* prService.activity(reference, "conversation");
            const diffResult =
              diff === undefined
                ? Option.none()
                : Option.some(
                    yield* prService.diff({
                      ...reference,
                      ...(diff.cursor === undefined ? {} : { cursor: diff.cursor }),
                    }),
                  );
            return { detail, activity, diff: diffResult };
          }),
      }),
      Layer.succeed(
        WorkspaceFolders.WorkspaceFolders,
        WorkspaceFolders.WorkspaceFolders.of({
          ...realWorkspaceFolders,
          forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
        }),
      ),
      NodeServices.layer,
      ServerSettings.layerTest(DEFAULT_SERVER_SETTINGS),
      Layer.succeed(
        ThreadManagement.ThreadManagementService,
        ThreadManagement.ThreadManagementService.of({
          ...realThreads,
          getThreadShell: (id) =>
            Effect.succeed(
              id === options.thread.id
                ? {
                    ...v2PullRequestThread(options.thread),
                    activeRunId: RunId.make("run:sap-pr-test"),
                    status: "running",
                  }
                : McpToolAccessTestkit.liveThreadShell(id),
            ),
        }),
      ),
    );

    const toolkit = yield* PullRequestsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer).pipe(
          Layer.provide(toolkitDeps),
        ),
      ),
    );

    const call = <Name extends keyof typeof PullRequestsToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map(
          (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof PullRequestsToolkit.tools)[Name]>,
        ),
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provide(toolkitDeps),
      );

    return { call, calls, prs, project };
  });
}

it.layer(baseSupportLayer)("SAP PR MCP tool routing in hybrid Git+SAP projects (#275)", (it) => {
  describe("explicit sap-pr/<profileId> routing", () => {
    it.effect(
      "routes pull_request_read, pull_request_update, and pull_request_respond for sap-pr/<profileId> to SAP PR backend without calling glab",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42)]),
          });

          const read = yield* harness.call("pull_request_read", {
            repository: SAP_REPO,
            number: 42,
            include: ["body", "threads", "comments", "diff"],
          });
          expect(read).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
            url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
            title: "SAP PR #42 draft",
            isDraft: true,
            body: "SAP ABAP pricing fix",
            unresolvedThreads: 1,
          });
          expect(read.conversation?.reviewThreads?.map((t) => t.id)).toEqual(["sap-thread-1"]);
          expect(read.diff?.patch).toContain("DECFLOAT34".toLowerCase());

          const updated = yield* harness.call("pull_request_update", {
            repository: SAP_REPO,
            number: 42,
            title: "SAP PR #42 ready",
            body: "Updated SAP description",
            ready: true,
          });
          expect(updated).toEqual({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
            url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
          });
          expect(harness.calls.sapUpdate).toEqual([
            {
              repository: SAP_REPO,
              number: 42,
              title: "SAP PR #42 ready",
              body: "Updated SAP description",
            },
            {
              repository: SAP_REPO,
              number: 42,
              isDraft: false,
            },
          ]);

          const responded = yield* harness.call("pull_request_respond", {
            repository: SAP_REPO,
            number: 42,
            reviewThreadId: "sap-thread-1",
            body: "Switched to DECFLOAT34.",
            resolved: true,
          });
          expect(responded).toEqual({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
            url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
            replied: true,
            resolved: true,
          });
          expect(harness.calls.sapReply).toEqual([
            {
              repository: SAP_REPO,
              number: 42,
              threadId: "sap-thread-1",
              body: "Switched to DECFLOAT34.",
            },
          ]);
          expect(harness.calls.sapResolve).toEqual([
            {
              repository: SAP_REPO,
              number: 42,
              threadId: "sap-thread-1",
              resolved: true,
            },
          ]);

          yield* harness.call("pull_request_update", {
            repository: SAP_REPO,
            number: 42,
            state: "closed",
          });
          expect(harness.calls.sapClose).toEqual([{ repository: SAP_REPO, number: 42 }]);
          expect(harness.calls.gitlab).toEqual([]);
        }),
    );

    it.effect(
      "routes explicit sap-pr/<profileId> to SAP PR backend even when the SAP PR is not yet linked on the thread",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHybridHarness({
            thread: makeThread([]),
          });

          const read = yield* harness.call("pull_request_read", {
            repository: "SAP-PR/Dev-Erp",
            number: 42,
          });
          expect(read).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
            url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
          });
          expect(harness.calls.gitlab).toEqual([]);
        }),
    );
  });

  describe("linked sap-pr.local routing and GitLab coexistence", () => {
    it.effect(
      "routes number-only calls to a linked sap-pr.local PR when no GitLab MR with that number is linked",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42)]),
          });

          const read = yield* harness.call("pull_request_read", { number: 42 });
          expect(read).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
          });

          yield* harness.call("pull_request_respond", {
            number: 42,
            body: "General comment on linked SAP PR",
          });
          expect(harness.calls.sapComment).toEqual([
            {
              repository: SAP_REPO,
              number: 42,
              body: "General comment on linked SAP PR",
            },
          ]);
          expect(harness.calls.gitlab).toEqual([]);
        }),
    );

    it.effect(
      "routes default (no number/repo) calls to a linked SAP PR even when unsynced (snapshot: null)",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42, { snapshot: null })]),
          });

          const read = yield* harness.call("pull_request_read", {});
          expect(read).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
          });
          expect(harness.calls.gitlab).toEqual([]);
        }),
    );

    it.effect("keeps ordinary GitLab MRs routed to GitLab in the same hybrid project", () =>
      Effect.gen(function* () {
        const harness = yield* makeHybridHarness({
          thread: makeThread([makeSapLink(42), makeGitLabLink(99)]),
        });

        const glRead = yield* harness.call("pull_request_read", { number: 99 });
        expect(glRead).toMatchObject({
          host: GITLAB_HOST,
          repository: GITLAB_REPO,
          number: 99,
          title: "GitLab MR !99",
        });

        yield* harness.call("pull_request_update", {
          repository: GITLAB_REPO,
          number: 99,
          ready: true,
        });

        yield* harness.call("pull_request_respond", {
          repository: GITLAB_REPO,
          number: 99,
          reviewThreadId: "gl-thread-1",
          body: "Done on GitLab",
          resolved: true,
        });

        expect(harness.calls.gitlab.map((c) => `${c.op}:${c.repository}#${c.number}`)).toEqual(
          expect.arrayContaining([
            `getChangeRequest:${GITLAB_REPO}#99`,
            `runAction:ready:${GITLAB_REPO}#99`,
            `replyToThread:${GITLAB_REPO}#99`,
            `setThreadResolution:${GITLAB_REPO}#99`,
          ]),
        );
        expect(harness.calls.sapRead).toEqual([]);
        expect(harness.calls.sapUpdate).toEqual([]);
        expect(harness.calls.sapReply).toEqual([]);
      }),
    );

    it.effect("resolves sap-pr/<profileId> and host=sap-pr.local via resolveTarget", () =>
      Effect.gen(function* () {
        const project = makeGitLabProject();
        expect(yield* resolveTarget({ repository: SAP_REPO, number: 42 }, project)).toEqual({
          host: SAP_PR_HOST,
          repository: SAP_REPO,
          number: 42,
          url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
        });
        expect(
          yield* resolveTarget({ host: SAP_PR_HOST, repository: SAP_REPO, number: 42 }, project),
        ).toEqual({
          host: SAP_PR_HOST,
          repository: SAP_REPO,
          number: 42,
          url: `https://${SAP_PR_HOST}/${SAP_REPO}/pull/42`,
        });
        // Explicit non-SAP host must not be hijacked even if the repository path starts with sap-pr/.
        expect(
          yield* resolveTarget({ host: GITLAB_HOST, repository: SAP_REPO, number: 42 }, project),
        ).toEqual({
          host: GITLAB_HOST,
          repository: SAP_REPO,
          number: 42,
          url: `https://${GITLAB_HOST}/${SAP_REPO}/-/merge_requests/42`,
        });
      }),
    );

    it.effect(
      "disambiguates colliding GitLab and SAP PR numbers on the same thread and enforces ADR-0003 on SAP PR merge",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42), makeGitLabLink(42)]),
          });

          // Explicit sap-pr/<profileId> picks SAP PR #42 even when GitLab MR !42 is also linked.
          const sapRead = yield* harness.call("pull_request_read", {
            repository: SAP_REPO,
            number: 42,
          });
          expect(sapRead).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
          });

          // Explicit GitLab repository picks GitLab MR !42.
          const glExplicit = yield* harness.call("pull_request_read", {
            repository: GITLAB_REPO,
            number: 42,
          });
          expect(glExplicit).toMatchObject({
            host: GITLAB_HOST,
            repository: GITLAB_REPO,
            number: 42,
          });

          // Number-only prefers the project's own linked GitLab MR !42 over SAP PR #42.
          const glByNumber = yield* harness.call("pull_request_read", { number: 42 });
          expect(glByNumber).toMatchObject({
            host: GITLAB_HOST,
            repository: GITLAB_REPO,
            number: 42,
          });

          // SAP PR merge through MCP routes to SAP PR backend and is blocked by ADR-0003 (not sent to GitLab).
          const mergeErr = yield* harness
            .call("pull_request_merge", {
              repository: SAP_REPO,
              number: 42,
              expectedHeadSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            })
            .pipe(Effect.flip);
          expect(mergeErr.message).toContain("ADR-0003");
          expect(harness.calls.gitlab.filter((c) => c.op.startsWith("runAction:"))).toEqual([]);
        }),
    );

    it.effect(
      "ignores stack-dismissed SAP PR links for number-only lookup and resolves repository-only SAP PR calls",
      () =>
        Effect.gen(function* () {
          const dismissedHarness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42, { source: "stack-dismissed" })]),
          });
          const glFallback = yield* dismissedHarness.call("pull_request_read", { number: 42 });
          expect(glFallback).toMatchObject({
            host: GITLAB_HOST,
            repository: GITLAB_REPO,
            number: 42,
          });

          const repoOnlyHarness = yield* makeHybridHarness({
            thread: makeThread([makeSapLink(42)]),
          });
          const repoOnly = yield* repoOnlyHarness.call("pull_request_read", {
            repository: SAP_REPO,
          });
          expect(repoOnly).toMatchObject({
            host: SAP_PR_HOST,
            repository: SAP_REPO,
            number: 42,
          });
          expect(repoOnlyHarness.calls.gitlab).toEqual([]);
        }),
    );
  });
});
