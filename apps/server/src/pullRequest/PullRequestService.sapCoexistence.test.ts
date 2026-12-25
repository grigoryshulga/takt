// oxlint-disable t3code/no-mock-soup-in-tests -- PullRequestService coexistence test fakes host project/settings services without a standalone in-memory layer.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  PullRequestListResult,
  PullRequestOperationError,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
  type PullRequestRefreshEvent,
} from "@t3tools/contracts";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type {
  ProviderChangeRequest,
  PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER_KIND,
  makeSapPullRequestProvider,
  registerActiveSapPullRequestBridge,
  type SapPrEvent,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "@t3tools/source-control-sap";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";
import * as PullRequestService from "./PullRequestService.ts";
import { createSapPullRequestBridgeAdapter } from "./sapPullRequestBridgeAdapter.ts";
import {
  registerActiveSapPullRequestThreadLinker,
  type SapPullRequestThreadLinkInput,
} from "./sapPullRequestCoexistence.ts";
import { resolveTarget } from "./pullRequestTarget.ts";

const isPullRequestOperationError = Schema.is(PullRequestOperationError);
const encodePullRequestListResult = Schema.encodeEffect(PullRequestListResult);

function makeProjectShell(input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repository?: string;
  readonly provider?: string;
  readonly host?: string;
}): OrchestrationProjectShell {
  const host = input.host ?? "gitlab.example.com";
  return {
    id: ProjectId.make(input.id),
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    ...(input.repository
      ? {
          repositoryIdentity: {
            canonicalKey: `${host}/${input.repository}`,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: `https://${host}/${input.repository}.git`,
            },
            provider: SourceControlProviderKind.make(input.provider ?? "gitlab"),
            displayName: input.repository,
          },
        }
      : {}),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeSapPr(overrides: Partial<SapPullRequestRecord> = {}): SapPullRequestRecord {
  const number = overrides.number ?? 1;
  const profileId = overrides.profileId ?? "dev-erp";
  return {
    id: overrides.id ?? `pr-${number}`,
    number,
    repository: overrides.repository ?? `sap-pr/${profileId}`,
    workspaceId: overrides.workspaceId ?? "ws-sap-1",
    worktreePath: overrides.worktreePath ?? "/work/sap-wt-1",
    branch: overrides.branch ?? `feat/sap-${number}`,
    baseEnv: overrides.baseEnv ?? "DEV",
    profileId,
    dependsOnPrId: overrides.dependsOnPrId ?? null,
    title: overrides.title ?? `SAP Change #${number}`,
    body: overrides.body ?? "ABAP change description",
    state: overrides.state ?? "open",
    isDraft: overrides.isDraft ?? false,
    headCommitOid: overrides.headCommitOid ?? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    commits: overrides.commits ?? [
      {
        oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        seq: 1,
        title: "Update ZCL_PRICING",
        timestamp: "2026-07-02T10:00:00.000Z",
        author: { login: "dev_abap", name: "ABAP Dev" },
        additions: 12,
        deletions: 3,
        changedFiles: 1,
      },
    ],
    checks: overrides.checks ?? [
      {
        id: "chk-syntax",
        name: "syntax",
        status: "success",
        description: "Syntax OK",
        required: true,
      },
    ],
    comments: overrides.comments ?? [],
    reviewThreads: overrides.reviewThreads ?? [],
    author: overrides.author ?? { login: "dev_abap", name: "ABAP Dev" },
    additions: overrides.additions ?? 12,
    deletions: overrides.deletions ?? 3,
    changedFiles: overrides.changedFiles ?? 1,
    createdAt: overrides.createdAt ?? "2026-07-02T09:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-07-02T10:00:00.000Z",
  };
}

function createStubSapBridge(options: {
  readonly prs: ReadonlyArray<SapPullRequestRecord>;
  readonly profilesByProject?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly onMerge?: (number: number) => void;
}) {
  let prList = [...options.prs];
  const listeners = new Set<(event: SapPrEvent) => void>();
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;

  const bridge: SapPullRequestBridge = {
    getViewer: async () => "dev_abap",
    getAuthStatus: async () => ({ authenticated: true, account: "dev_abap" }),
    resolveProfilesForWorkspace: async ({ projectId }) => {
      const ids = projectId ? (options.profilesByProject?.[projectId] ?? []) : [];
      return ids.map((profileId) => ({ profileId }));
    },
    listPrs: async ({ repository, query }) => {
      let items = prList.filter((pr) => pr.repository.toLowerCase() === repository.toLowerCase());
      if (query) {
        const needle = query.toLowerCase();
        items = items.filter((pr) => pr.title.toLowerCase().includes(needle));
      }
      return { items, viewer: "dev_abap", truncated: false };
    },
    getPr: async ({ repository, number }) =>
      prList.find(
        (pr) => pr.repository.toLowerCase() === repository.toLowerCase() && pr.number === number,
      ) ?? null,
    getActivity: async ({ repository, number }) => {
      const pr = prList.find(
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
        "diff --git a/src/zcl_pricing.clas.abap b/src/zcl_pricing.clas.abap\n@@ -1 +1 @@\n-old\n+new\n",
      truncated: false,
      nextCursor: null,
      files: [{ oldPath: "src/zcl_pricing.clas.abap", newPath: "src/zcl_pricing.clas.abap" }],
    }),
    getDiffFileContents: async () => ({ oldContents: "old\n", newContents: "new\n" }),
    recheck: async () => ({ jobId: "job-check-1" }),
    updatePr: async () => undefined,
    comment: async () => undefined,
    submitReview: async () => undefined,
    replyThread: async () => undefined,
    resolveThread: async () => undefined,
    merge: async ({ number }) => {
      options.onMerge?.(number);
      return { jobId: `job-merge-${number}` };
    },
    reconcile: async () => ({ jobId: "job-reconcile-1" }),
    resumeMerge: async () => ({ jobId: "job-resume-1" }),
    acceptSapState: async () => undefined,
    close: async () => undefined,
    listJobs: async () => [],
    subscribePrEvents: (listener) => {
      subscribeCalls += 1;
      listeners.add(listener);
      return () => {
        unsubscribeCalls += 1;
        listeners.delete(listener);
      };
    },
  };

  return {
    bridge,
    emit: (event: SapPrEvent) => {
      for (const listener of Array.from(listeners)) {
        listener(event);
      }
    },
    setPrs: (next: ReadonlyArray<SapPullRequestRecord>) => {
      prList = [...next];
    },
    stats: () => ({
      activeListeners: listeners.size,
      subscribeCalls,
      unsubscribeCalls,
    }),
  };
}

function makePullRequestFilesViewedMemoryLayer() {
  const viewed = new Map<string, Map<string, string | null>>();
  const scopeKey = (scope: PullRequestFilesViewed.PullRequestFilesViewedScope) =>
    `${scope.provider}\0${scope.host}\0${scope.repository}\0${scope.number}\0${scope.viewer}`;

  return Layer.succeed(PullRequestFilesViewed.PullRequestFilesViewedRepository, {
    list: (input) =>
      Effect.sync(() => {
        const entries = viewed.get(scopeKey(input));
        const files = entries
          ? [...entries.entries()]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([path, revision]) => ({ path, revision }))
          : [];
        return { files, truncated: false };
      }),
    set: (input) =>
      Effect.sync(() => {
        const key = scopeKey(input);
        const entries = viewed.get(key) ?? new Map<string, string | null>();
        for (const file of input.files) {
          if (file.viewed) {
            entries.set(file.path, file.revision);
          } else {
            entries.delete(file.path);
          }
        }
        viewed.set(key, entries);
      }),
  });
}

function makePullRequestTestLayer(
  shells: ReadonlyArray<OrchestrationProjectShell>,
  providers: ReadonlyArray<PullRequestProviderApi>,
) {
  const byKind = new Map(providers.map((provider) => [provider.kind, provider]));
  const baseDeps = Layer.mergeAll(
    KeyValueStore.layerMemory,
    NodeCrypto.layer,
    NodeServices.layer,
    SourceControlRateLimit.layer,
    Layer.mock(ServerSettingsService.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    }),
    Layer.mock(ProjectService.ProjectService)({
      listShells: (filter) =>
        Effect.succeed(
          filter?.projectIds === undefined
            ? shells
            : shells.filter((shell) => filter.projectIds!.includes(shell.id)),
        ),
      getShell: (projectId) =>
        Effect.succeed(Option.fromNullishOr(shells.find((shell) => shell.id === projectId))),
      topologyRevision: Effect.succeed(1),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () => Effect.succeed(null),
    }),
    Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
      get: () => Effect.succeed({} as SourceControlProvider["Service"]),
    }),
    Layer.succeed(PullRequestProviderRegistry.PullRequestProviderRegistry, {
      get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
      loaded: () => providers,
    }),
  );

  const readCacheLayer = Layer.effect(
    PullRequestReadCache.PullRequestReadCache,
    PullRequestReadCache.make,
  ).pipe(
    Layer.provide(KeyValueStore.layerMemory),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return PullRequestService.layer.pipe(
    Layer.provide(makePullRequestFilesViewedMemoryLayer()),
    Layer.provide(readCacheLayer),
    Layer.provide(baseDeps),
  );
}

const cleanupGlobals = Effect.sync(() => {
  registerActiveSapPullRequestBridge(null);
  registerActiveSapPullRequestThreadLinker(null);
});

it.effect(
  "coexists GitLab MR and SAP PR in the same project across list, host filter, search, detail, and diff",
  () =>
    Effect.gen(function* () {
      const project = makeProjectShell({
        id: "proj-coexist",
        title: "Hybrid ERP",
        workspaceRoot: "/work/hybrid-erp",
        repository: "team/hybrid-erp",
        provider: "gitlab",
        host: "gitlab.example.com",
      });

      const gitlabPr: ProviderChangeRequest = {
        number: 77,
        title: "GitLab MR for API gateway",
        url: "https://gitlab.example.com/team/hybrid-erp/-/merge_requests/77",
        author: { login: "alice", name: null, avatarUrl: null },
        headBranch: "feat/api-gateway",
        baseBranch: "main",
        state: "open",
        isDraft: false,
        mergeability: "mergeable",
        additions: 20,
        deletions: 4,
        createdAt: "2026-07-02T08:00:00.000Z",
        updatedAt: "2026-07-02T11:00:00.000Z",
        reviewRequestLogins: [],
        labels: [],
      };

      const gitlabProvider = fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
        listChangeRequests: (input) =>
          Effect.succeed({
            items: input.query
              ? [gitlabPr].filter((item) =>
                  item.title.toLowerCase().includes(input.query!.toLowerCase()),
                )
              : [gitlabPr],
            nextCursor: null,
            truncated: false,
            continues: false,
          }),
        getChangeRequest: () =>
          Effect.succeed({
            ...gitlabPr,
            body: "GitLab MR body",
            changedFiles: 2,
            mergedAt: null,
            closedAt: null,
            reviewers: [],
            checks: [],
            mergeCapabilities: { merge: true, squash: true, rebase: false },
            viewerPermissions: {
              actions: ["merge"],
              comment: true,
              resolve: true,
              verdicts: ["comment", "approve"],
              requestReviewers: false,
            },
          }),
      });

      const sapPr = makeSapPr({
        number: 12,
        profileId: "dev-erp",
        title: "SAP PR for ZCL_PRICING",
      });
      const stub = createStubSapBridge({
        prs: [sapPr],
        profilesByProject: { "proj-coexist": ["dev-erp"] },
      });
      registerActiveSapPullRequestBridge(stub.bridge);

      const sapProvider = makeSapPullRequestProvider();
      yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;

        const combined = yield* service.list({ projectId: project.id, state: "open" });
        expect(combined.entries.map((item) => `${item.host}:${item.number}`)).toEqual([
          "gitlab.example.com:77",
          `${SAP_PR_HOST}:12`,
        ]);

        const sapOnly = yield* service.list({
          projectId: project.id,
          host: SAP_PR_HOST,
          state: "open",
        });
        expect(sapOnly.entries).toHaveLength(1);
        expect(sapOnly.entries[0]?.provider).toBe(SAP_PR_PROVIDER_KIND);
        expect(sapOnly.entries[0]?.number).toBe(12);

        const gitlabOnly = yield* service.list({
          projectId: project.id,
          host: "gitlab.example.com",
          state: "open",
        });
        expect(gitlabOnly.entries).toHaveLength(1);
        expect(gitlabOnly.entries[0]?.number).toBe(77);

        const searched = yield* service.list({
          projectId: project.id,
          query: "ZCL_PRICING",
          state: "open",
        });
        expect(searched.entries.map((item) => item.number)).toEqual([12]);

        const sapDetail = yield* service.detail({
          projectId: project.id,
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-erp",
          number: 12,
        });
        expect(sapDetail.title).toBe("SAP PR for ZCL_PRICING");
        expect(sapDetail.provider).toBe(SAP_PR_PROVIDER_KIND);

        const sapDiff = yield* service.diff({
          projectId: project.id,
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-erp",
          number: 12,
        });
        expect(sapDiff.patch).toContain("zcl_pricing.clas.abap");
      }).pipe(Effect.provide(makePullRequestTestLayer([project], [gitlabProvider, sapProvider])));
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "serves worktree-only SAP projects without git remote across list, detail, checks, and activity",
  () =>
    Effect.gen(function* () {
      const sapOnlyProject = makeProjectShell({
        id: "proj-sap-no-git",
        title: "Pure SAP ABAP",
        workspaceRoot: "/work/pure-sap",
      });

      const sapPr = makeSapPr({
        number: 5,
        profileId: "dev-ewm",
        title: "EWM RF Screen Fix",
      });
      const stub = createStubSapBridge({
        prs: [sapPr],
        profilesByProject: { "proj-sap-no-git": ["dev-ewm"] },
      });
      registerActiveSapPullRequestBridge(stub.bridge);

      yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;

        expect(yield* service.servesProject(sapOnlyProject.id)).toBe(true);

        const listed = yield* service.list({ projectId: sapOnlyProject.id, state: "open" });
        expect(listed.entries).toHaveLength(1);
        expect(listed.entries[0]?.repository).toBe("sap-pr/dev-ewm");

        const ref = {
          projectId: sapOnlyProject.id,
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-ewm",
          number: 5,
        };
        const detail = yield* service.detail(ref);
        expect(detail.title).toBe("EWM RF Screen Fix");

        const checks = yield* service.checks(ref);
        expect(checks?.checks).toHaveLength(1);
        expect(checks?.checks[0]?.name).toBe("syntax");

        const activity = yield* service.activity(ref);
        expect(activity.commits).toHaveLength(1);
      }).pipe(
        Effect.provide(makePullRequestTestLayer([sapOnlyProject], [makeSapPullRequestProvider()])),
      );
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "auto-links SAP PR to thread and syncs ThreadPullRequestStack for stacked and single PRs",
  () =>
    Effect.gen(function* () {
      const project = makeProjectShell({
        id: "proj-stack",
        title: "SAP Stack",
        workspaceRoot: "/work/sap-stack",
      });

      const pr1 = makeSapPr({
        id: "pr-1",
        number: 1,
        profileId: "dev-erp",
        worktreePath: "/work/wt-1",
        title: "Base DDIC structure",
      });
      const pr2 = makeSapPr({
        id: "pr-2",
        number: 2,
        profileId: "dev-erp",
        dependsOnPrId: "pr-1",
        worktreePath: "/work/wt-2",
        title: "Pricing class depending on DDIC",
      });
      const singlePr = makeSapPr({
        id: "pr-9",
        number: 9,
        profileId: "dev-erp",
        worktreePath: "/work/wt-9",
        title: "Standalone report fix",
      });

      const stub = createStubSapBridge({
        prs: [pr1, pr2, singlePr],
        profilesByProject: { "proj-stack": ["dev-erp"] },
      });

      const synced: Array<SapPullRequestThreadLinkInput> = [];
      const stackLinked = yield* Deferred.make<SapPullRequestThreadLinkInput>();
      const singleLinked = yield* Deferred.make<SapPullRequestThreadLinkInput>();

      registerActiveSapPullRequestThreadLinker({
        linkAndSync: (input) =>
          Effect.gen(function* () {
            synced.push(input);
            if (input.number === 2) {
              yield* Deferred.succeed(stackLinked, input);
            }
            if (input.number === 9) {
              yield* Deferred.succeed(singleLinked, input);
            }
            return true;
          }),
      });

      // Build PullRequestService BEFORE registering bridge to also test late bridge registration!
      const serviceScope = yield* Scope.make();
      const serviceContext = yield* Layer.buildWithScope(
        makePullRequestTestLayer([project], [makeSapPullRequestProvider()]),
        serviceScope,
      );
      const service = Context.get(serviceContext, PullRequestService.PullRequestService);

      const refreshReceived = yield* Deferred.make<PullRequestRefreshEvent>();
      const refreshFiber = yield* service.subscribeRefreshEvents.pipe(
        Stream.runHead,
        Effect.flatMap((event) =>
          Option.isSome(event) ? Deferred.succeed(refreshReceived, event.value) : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;

      // Register bridge AFTER PullRequestService is already running.
      registerActiveSapPullRequestBridge(stub.bridge);

      stub.emit({
        type: "sap.pr.changed",
        repository: "sap-pr/dev-erp",
        profileId: "dev-erp",
        prId: "pr-2",
        prNumber: 2,
        state: "open",
      });

      const stackedEvent = yield* Deferred.await(stackLinked);
      expect(stackedEvent.number).toBe(2);
      expect(stackedEvent.worktreePath).toBe("/work/wt-2");
      expect(stackedEvent.snapshot.headBranch).toBe("sap-pr/2");
      expect(stackedEvent.snapshot.baseBranch).toBe("sap-pr/1");
      expect(stackedEvent.stack).toEqual({
        kind: "native",
        id: "sap-stack:pr-1",
        number: 1,
        url: `https://${SAP_PR_HOST}/sap-pr/dev-erp/pull/1`,
        base: "DEV",
        layers: [
          { number: 1, headBranch: "sap-pr/1", state: "open" },
          { number: 2, headBranch: "sap-pr/2", state: "open" },
        ],
      });

      const refresh = yield* Deferred.await(refreshReceived);
      expect(refresh.revision).toBeGreaterThan(0);
      yield* Fiber.await(refreshFiber);

      stub.emit({
        type: "sap.pr.changed",
        repository: "sap-pr/dev-erp",
        profileId: "dev-erp",
        prId: "pr-9",
        prNumber: 9,
        state: "open",
      });

      const singleEvent = yield* Deferred.await(singleLinked);
      expect(singleEvent.number).toBe(9);
      expect(singleEvent.stack).toBeNull();
      expect(singleEvent.snapshot.baseBranch).toBe("DEV");

      // Teardown: closing scope cleanly unsubscribes bridge event listener.
      expect(stub.stats().activeListeners).toBe(1);
      yield* Scope.close(serviceScope, Exit.void);
      expect(stub.stats().activeListeners).toBe(0);
      expect(stub.stats().unsubscribeCalls).toBe(1);

      // Subsequent events after teardown do not trigger linker or throw.
      const countBefore = synced.length;
      stub.emit({
        type: "sap.pr.mergeProgress",
        repository: "sap-pr/dev-erp",
        profileId: "dev-erp",
        prId: "pr-2",
        prNumber: 2,
        jobId: "job-1",
        phase: "executing",
        pct: 50,
      });
      expect(synced.length).toBe(countBefore);
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "enforces ADR-0003 guard on PullRequestService.runAction for MCP callers while allowing human merge",
  () =>
    Effect.gen(function* () {
      const project = makeProjectShell({
        id: "proj-adr",
        title: "SAP Guard",
        workspaceRoot: "/work/sap-guard",
      });

      let mergeCalls = 0;
      const sapPr = makeSapPr({ number: 3, profileId: "dev-erp" });
      const stub = createStubSapBridge({
        prs: [sapPr],
        profilesByProject: { "proj-adr": ["dev-erp"] },
        onMerge: () => {
          mergeCalls += 1;
        },
      });
      registerActiveSapPullRequestBridge(stub.bridge);

      yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;

        const mcpScope = {
          environmentId: EnvironmentId.make("env-test"),
          capabilities: new Set(["pull-requests"] as const),
          issuedAt: 1,
          requestNamespace: "mcp-test",
          thread: undefined,
          client: undefined,
        };

        const mcpMergeExit = yield* service
          .runAction({
            projectId: project.id,
            host: SAP_PR_HOST,
            repository: "sap-pr/dev-erp",
            number: 3,
            action: "merge",
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, mcpScope),
            Effect.exit,
          );

        expect(Exit.isFailure(mcpMergeExit)).toBe(true);
        if (Exit.isFailure(mcpMergeExit)) {
          const error = mcpMergeExit.cause.reasons[0];
          expect(error?._tag).toBe("Fail");
          if (error?._tag === "Fail") {
            expect(isPullRequestOperationError(error.error)).toBe(true);
            if (isPullRequestOperationError(error.error)) {
              expect(error.error.operation).toBe("runAction");
              expect(error.error.detail).toContain("ADR-0003");
            }
          }
        }
        expect(mergeCalls).toBe(0);

        const mcpAutoMergeExit = yield* service
          .runAction({
            projectId: project.id,
            host: SAP_PR_HOST,
            repository: "sap-pr/dev-erp",
            number: 3,
            action: "enable-auto-merge",
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, mcpScope),
            Effect.exit,
          );
        expect(Exit.isFailure(mcpAutoMergeExit)).toBe(true);
        expect(mergeCalls).toBe(0);

        // Human UI caller (no McpInvocationContext) is allowed to merge.
        yield* service.runAction({
          projectId: project.id,
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-erp",
          number: 3,
          action: "merge",
        });
        expect(mergeCalls).toBe(1);

        // Human UI caller still cannot enable auto-merge (unsupported by SAP PR policy).
        const humanAutoMergeExit = yield* service
          .runAction({
            projectId: project.id,
            host: SAP_PR_HOST,
            repository: "sap-pr/dev-erp",
            number: 3,
            action: "enable-auto-merge",
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(humanAutoMergeExit)).toBe(true);
      }).pipe(Effect.provide(makePullRequestTestLayer([project], [makeSapPullRequestProvider()])));
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "normalizes items-only listPrs, diffFileContents, submitReview positions, and sap.pr.reviewSubmitted in adapter",
  () =>
    Effect.gen(function* () {
      let submittedComments: unknown = null;
      let emittedListener: ((event: unknown) => void) | null = null;
      const adapter = createSapPullRequestBridgeAdapter({
        prBridge: {
          listPrs: async () =>
            ({
              items: [
                {
                  id: "pr-21",
                  number: 21,
                  workspaceId: "ws-21",
                  profileId: "DEV_ERP",
                  baseEnv: "DEV",
                  title: "Items-only PR",
                  state: "open",
                  commits: [],
                  createdAt: "2026-07-02T09:00:00.000Z",
                  updatedAt: "2026-07-02T10:00:00.000Z",
                },
              ],
            }) as unknown as Awaited<
              ReturnType<import("@sap-ade/t3-adapter").SapPrBridge["listPrs"]>
            >,
          getPr: async () =>
            ({
              pullRequest: {
                id: "pr-21",
                number: 21,
                workspaceId: "ws-21",
                profileId: "DEV_ERP",
                baseEnv: "DEV",
                title: "Items-only PR",
                state: "open",
                commits: [],
                createdAt: "2026-07-02T09:00:00.000Z",
                updatedAt: "2026-07-02T10:00:00.000Z",
              },
            }) as unknown as Awaited<
              ReturnType<import("@sap-ade/t3-adapter").SapPrBridge["getPr"]>
            >,
          getActivity: async () => ({ entries: [] }),
          getDiff: async () => ({ patch: "", unifiedDiff: "diff --git a/x b/x\n" }),
          getDiffFileContents: async () => ({
            path: "src/zcl.clas.abap",
            beforeContent: "OLD",
            afterContent: "NEW",
          }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async (params) => {
            submittedComments = params.comments;
            return { review: { verdict: "comment" } };
          },
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => ({ jobId: "j-m" }),
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: (listener) => {
            emittedListener = listener as (event: unknown) => void;
            return () => {
              emittedListener = null;
            };
          },
        },
      });

      const listed = yield* Effect.promise(() =>
        adapter.listPrs({ cwd: "", repository: "sap-pr/dev_erp" }),
      );
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]?.number).toBe(21);

      const fetched = yield* Effect.promise(() =>
        adapter.getPr({ cwd: "", repository: "sap-pr/dev_erp", number: 21 }),
      );
      expect(fetched?.title).toBe("Items-only PR");

      const diff = yield* Effect.promise(() =>
        adapter.getDiff({ cwd: "", repository: "sap-pr/dev_erp", number: 21 }),
      );
      expect(diff.patch).toContain("diff --git a/x b/x");

      const contents = yield* Effect.promise(() =>
        adapter.getDiffFileContents({
          cwd: "",
          repository: "sap-pr/dev_erp",
          number: 21,
          changeType: "change",
          oldPath: "src/zcl.clas.abap",
          newPath: "src/zcl.clas.abap",
        }),
      );
      expect(contents).toEqual({ oldContents: "OLD", newContents: "NEW" });

      const truncatedAdapter = createSapPullRequestBridgeAdapter({
        prBridge: {
          listPrs: async () => ({ prs: [] }),
          getPr: async () => {
            throw new Error("unused");
          },
          getActivity: async () => ({ entries: [] }),
          getDiff: async () => ({ patch: "" }),
          getDiffFileContents: async () => ({
            path: "src/zcl_big.clas.abap",
            beforeContent: "OLD_PARTIAL",
            afterContent: "NEW_PARTIAL",
            truncated: true,
          }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async () => {
            throw new Error("unused");
          },
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => ({ jobId: "j-m" }),
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: () => () => {},
        },
      });
      yield* Effect.promise(() =>
        expect(
          truncatedAdapter.getDiffFileContents({
            cwd: "",
            repository: "sap-pr/dev_erp",
            number: 21,
            changeType: "change",
            oldPath: "src/zcl_big.clas.abap",
            newPath: "src/zcl_big.clas.abap",
          }),
        ).rejects.toThrow("усечён"),
      );

      const binaryAdapter = createSapPullRequestBridgeAdapter({
        prBridge: {
          listPrs: async () => ({ prs: [] }),
          getPr: async () => {
            throw new Error("unused");
          },
          getActivity: async () => ({ entries: [] }),
          getDiff: async () => ({ patch: "" }),
          getDiffFileContents: async () => ({
            path: "src/mime.png",
            beforeContent: "",
            afterContent: "",
            binary: true,
          }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async () => {
            throw new Error("unused");
          },
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => ({ jobId: "j-m" }),
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: () => () => {},
        },
      });
      yield* Effect.promise(() =>
        expect(
          binaryAdapter.getDiffFileContents({
            cwd: "",
            repository: "sap-pr/dev_erp",
            number: 21,
            changeType: "change",
            oldPath: "src/mime.png",
            newPath: "src/mime.png",
          }),
        ).rejects.toThrow("бинарного"),
      );

      yield* Effect.promise(() =>
        adapter.submitReview({
          cwd: "",
          repository: "sap-pr/dev_erp",
          number: 21,
          verdict: "comment",
          body: "Review body",
          comments: [
            { path: "a.abap", body: "added", position: { kind: "added", newLine: 10 } },
            { path: "a.abap", body: "deleted", position: { kind: "deleted", oldLine: 4 } },
            {
              path: "a.abap",
              body: "ctx",
              position: { kind: "context", oldLine: 2, newLine: 3, side: "left" },
            },
          ],
        }),
      );
      expect(submittedComments).toMatchObject([
        { path: "a.abap", line: 10, side: "right", body: "added" },
        { path: "a.abap", line: 4, side: "left", body: "deleted" },
        { path: "a.abap", line: 2, side: "left", body: "ctx" },
      ]);

      const received: Array<SapPrEvent> = [];
      const unsub = adapter.subscribePrEvents!((event) => {
        received.push(event);
      });
      emittedListener!({
        topic: "sap.pr.reviewSubmitted",
        payload: {
          repository: "sap-pr/dev_erp",
          profileId: "DEV_ERP",
          prId: "pr-21",
          prNumber: 21,
        },
      });
      expect(received).toHaveLength(1);
      expect(received[0]?.type).toBe("sap.pr.changed");
      unsub();
    }),
);

it.effect(
  "invalidates cached PullRequestService.list entries when sap.pr.changed reports a newly created SAP PR",
  () =>
    Effect.gen(function* () {
      const projectA = makeProjectShell({
        id: "proj-list-a",
        title: "SAP List A",
        workspaceRoot: "/work/sap-list-a",
      });
      const projectB = makeProjectShell({
        id: "proj-list-b",
        title: "SAP List B",
        workspaceRoot: "/work/sap-list-b",
      });

      const prA = makeSapPr({
        id: "pr-a-1",
        number: 1,
        profileId: "prof-a",
        title: "Existing PR A",
      });
      const prB = makeSapPr({
        id: "pr-b-1",
        number: 1,
        profileId: "prof-b",
        title: "Fresh PR B",
      });

      const stub = createStubSapBridge({
        prs: [prA],
        profilesByProject: {
          "proj-list-a": ["prof-a"],
          "proj-list-b": ["prof-b"],
        },
      });
      registerActiveSapPullRequestBridge(stub.bridge);

      yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;

        // Prime PullRequestService.listCache with only PR A.
        const before = yield* service.list({ state: "open" });
        expect(before.entries.map((entry) => entry.repository)).toEqual(["sap-pr/prof-a"]);

        // Subscribe to refresh events, then create PR B and emit sap.pr.changed.
        const refreshReceived = yield* Deferred.make<PullRequestRefreshEvent>();
        const refreshFiber = yield* service.subscribeRefreshEvents.pipe(
          Stream.runHead,
          Effect.flatMap((event) =>
            Option.isSome(event) ? Deferred.succeed(refreshReceived, event.value) : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        stub.setPrs([prA, prB]);
        stub.emit({
          type: "sap.pr.changed",
          repository: "sap-pr/prof-b",
          profileId: "prof-b",
          prId: "pr-b-1",
          prNumber: 1,
          state: "open",
          pr: prB,
        });

        yield* Deferred.await(refreshReceived);
        yield* Fiber.await(refreshFiber);

        // Immediately re-listing within LIST_CACHE_TTL must return PR B (listingsEpoch bumped).
        const after = yield* service.list({ state: "open" });
        expect(after.entries.map((entry) => entry.repository).toSorted()).toEqual([
          "sap-pr/prof-a",
          "sap-pr/prof-b",
        ]);
      }).pipe(
        Effect.provide(
          makePullRequestTestLayer([projectA, projectB], [makeSapPullRequestProvider()]),
        ),
      );
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect("resolves sap://pr/<profileId>/<n> and sap://pr/<n> targets for link_pull_request", () =>
  Effect.gen(function* () {
    const projectSingle = makeProjectShell({
      id: "proj-uri-single",
      title: "SAP URI Single",
      workspaceRoot: "/work/sap-uri-single",
    });
    const projectMulti = makeProjectShell({
      id: "proj-uri-multi",
      title: "SAP URI Multi",
      workspaceRoot: "/work/sap-uri-multi",
    });

    const pr10 = makeSapPr({
      id: "pr-uri-10",
      number: 10,
      profileId: "prof-beta",
      title: "Unique PR #10",
      worktreePath: "/work/sap-uri-multi",
      state: "open",
    });
    const prAmbiguousA = makeSapPr({
      id: "pr-uri-20-a",
      number: 20,
      profileId: "prof-alpha",
      title: "Ambiguous A",
      state: "open",
    });
    const prAmbiguousB = makeSapPr({
      id: "pr-uri-20-b",
      number: 20,
      profileId: "prof-beta",
      title: "Ambiguous B",
      state: "open",
    });

    const stub = createStubSapBridge({
      prs: [pr10, prAmbiguousA, prAmbiguousB],
      profilesByProject: {
        "proj-uri-single": ["prof-only"],
        "proj-uri-multi": ["prof-alpha", "prof-beta"],
      },
    });
    registerActiveSapPullRequestBridge(stub.bridge);

    // Explicit profileId in URI works without bridge profile lookup.
    const explicit = yield* resolveTarget({ url: "sap://pr/dev-erp/42" }, projectSingle);
    expect(explicit).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-erp",
      number: 42,
      url: "https://sap-pr.local/sap-pr/dev-erp/pull/42",
    });

    // Short sap://pr/<n> resolves to the single bound profile of the project.
    const single = yield* resolveTarget({ url: "sap://pr/7" }, projectSingle);
    expect(single).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/prof-only",
      number: 7,
      url: "https://sap-pr.local/sap-pr/prof-only/pull/7",
    });

    // Multi-profile project resolves unambiguous open PR #10 via bridge.listPrs.
    const multiUnambiguous = yield* resolveTarget({ url: "sap://pr/10" }, projectMulti);
    expect(multiUnambiguous).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/prof-beta",
      number: 10,
      url: "https://sap-pr.local/sap-pr/prof-beta/pull/10",
    });

    // Ambiguous PR #20 across two profiles fails with PullRequestUrlInvalidError.
    const ambiguousExit = yield* Effect.exit(resolveTarget({ url: "sap://pr/20" }, projectMulti));
    expect(Exit.isFailure(ambiguousExit)).toBe(true);

    // Invalid sap://pr/0 fails with PullRequestUrlInvalidError.
    const invalidExit = yield* Effect.exit(resolveTarget({ url: "sap://pr/0" }, projectSingle));
    expect(Exit.isFailure(invalidExit)).toBe(true);
  }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "exposes sap-pr.local in PullRequestService.list providers when host=sap-pr.local or bridge is active with 0 SAP profiles",
  () =>
    Effect.gen(function* () {
      const shell = makeProjectShell({
        id: "proj-zero-sap",
        title: "Zero SAP Profiles Project",
        workspaceRoot: "/work/zero-sap",
        provider: "gitlab",
        host: "gl.example.com",
        repository: "org/repo",
      });
      const stub = createStubSapBridge({
        prs: [],
        profilesByProject: {},
      });
      registerActiveSapPullRequestBridge(stub.bridge);
      const layer = makePullRequestTestLayer([shell], [makeSapPullRequestProvider()]);

      const filtered = yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;
        return yield* service.list({
          involvement: "all",
          state: "open",
          host: SAP_PR_HOST,
        });
      }).pipe(Effect.provide(layer));

      const encodedFiltered = yield* encodePullRequestListResult(filtered);
      expect(encodedFiltered.providers).toEqual([
        expect.objectContaining({
          host: SAP_PR_HOST,
          kind: SAP_PR_PROVIDER_KIND,
          projectCount: 1,
          configured: true,
        }),
      ]);

      const unfiltered = yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;
        return yield* service.list({
          involvement: "all",
          state: "open",
        });
      }).pipe(Effect.provide(layer));

      const encodedUnfiltered = yield* encodePullRequestListResult(unfiltered);
      expect(encodedUnfiltered.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            host: SAP_PR_HOST,
            kind: SAP_PR_PROVIDER_KIND,
            projectCount: 1,
            configured: true,
          }),
        ]),
      );

      const nonSapFiltered = yield* Effect.gen(function* () {
        const service = yield* PullRequestService.PullRequestService;
        return yield* service.list({
          involvement: "all",
          state: "open",
          host: "gl.example.com",
        });
      }).pipe(Effect.provide(layer));

      expect(nonSapFiltered.providers.some((provider) => provider.host === SAP_PR_HOST)).toBe(
        false,
      );
    }).pipe(Effect.ensuring(cleanupGlobals)),
);

it.effect(
  "normalizes sidecar panel/user review actors to viewer login in getActivity without rewriting PR author or bots",
  () =>
    Effect.gen(function* () {
      const adapter = createSapPullRequestBridgeAdapter({
        getViewerLogin: async () => "sap-reviewer",
        prBridge: {
          listPrs: async () => ({ prs: [] }),
          getPr: async () => {
            throw new Error("unused");
          },
          getActivity: async () => ({
            entries: [],
            author: { login: "panel", name: "panel", isBot: false },
            comments: [
              {
                id: "rev-panel",
                kind: "review",
                author: { login: "panel", name: "panel", isBot: false },
                body: "",
                createdAt: "2026-07-02T10:00:00.000Z",
                reviewState: "APPROVED",
              },
              {
                id: "rev-user",
                kind: "issue-comment",
                author: { login: "user", name: "User" },
                body: "LGTM",
                createdAt: "2026-07-02T10:01:00.000Z",
              },
              {
                id: "rev-bot",
                kind: "review",
                author: { login: "panel", name: "panel-bot", isBot: true },
                body: "Automated check",
                createdAt: "2026-07-02T10:02:00.000Z",
                reviewState: "COMMENTED",
              },
            ],
            reviewThreads: [
              {
                id: "th-1",
                path: "src/zcl.clas.abap",
                line: 5,
                side: "right",
                isResolved: false,
                comments: [
                  {
                    id: "tc-panel",
                    author: { login: "panel", name: "panel", isBot: false },
                    body: "Reply from UI",
                    createdAt: "2026-07-02T10:03:00.000Z",
                  },
                ],
              },
            ],
            commits: [
              {
                oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                contentHash: "hash-initial",
                title: "Initial commit",
                timestamp: "2026-07-02T10:00:00.000Z",
                author: { login: "agent", name: "Agent", isBot: true },
                additions: 0,
                deletions: 0,
                changedFiles: 0,
              },
            ],
          }),
          getDiff: async () => ({ patch: "" }),
          getDiffFileContents: async () => ({
            path: "src/zcl.clas.abap",
            beforeContent: "",
            afterContent: "",
          }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async () => ({ review: { verdict: "approve" } }),
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => ({ jobId: "j-m" }),
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: () => () => undefined,
        },
      });

      const viewer = yield* Effect.promise(() =>
        adapter.getViewer({ cwd: "", repository: "sap-pr/dev" }),
      );
      const activity = yield* Effect.promise(() =>
        adapter.getActivity({ cwd: "", repository: "sap-pr/dev", number: 1 }),
      );

      expect(viewer).toBe("sap-reviewer");
      // PR author must NOT be rewritten to viewer (otherwise Approve button hides itself).
      expect(activity.author?.login).toBe("panel");
      expect(activity.comments[0]?.author?.login).toBe("sap-reviewer");
      expect(activity.comments[1]?.author?.login).toBe("sap-reviewer");
      // Bot accounts keep their original login.
      expect(activity.comments[2]?.author?.login).toBe("panel");
      expect(activity.reviewThreads[0]?.comments[0]?.author?.login).toBe("sap-reviewer");
    }),
);

it.effect(
  "synthesizes viewer APPROVED review comment when sidecar sets reviewDecision without comments",
  () =>
    Effect.gen(function* () {
      const adapter = createSapPullRequestBridgeAdapter({
        getViewerLogin: async () => "sap-reviewer",
        prBridge: {
          listPrs: async () => ({ prs: [] }),
          getPr: async () => {
            throw new Error("unused");
          },
          getActivity: async () => ({
            entries: [],
            pr: {
              id: "pr-approved",
              number: 7,
              workspaceId: "ws-7",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Approved PR",
              state: "open",
              reviewDecision: "approved",
              comments: [],
              commits: [],
              createdAt: "2026-07-02T11:00:00.000Z",
              updatedAt: "2026-07-02T12:00:00.000Z",
            },
            comments: [],
            reviewThreads: [],
            commits: [],
          }),
          getDiff: async () => ({ patch: "" }),
          getDiffFileContents: async () => ({
            path: "src/zcl.clas.abap",
            beforeContent: "",
            afterContent: "",
          }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async () => ({ review: { verdict: "approve" } }),
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => ({ jobId: "j-m" }),
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: () => () => undefined,
        },
      });

      const activity = yield* Effect.promise(() =>
        adapter.getActivity({ cwd: "", repository: "sap-pr/dev", number: 7 }),
      );
      expect(activity.comments).toEqual([
        {
          id: "sap-pr-approval-pr-approved",
          kind: "review",
          author: { login: "sap-reviewer", name: "sap-reviewer", isBot: false },
          body: "",
          createdAt: "2026-07-02T12:00:00.000Z",
          reviewState: "APPROVED",
        },
      ]);
    }),
);

it.effect(
  "preserves recovery safety fields through createSapPullRequestBridgeAdapter into SapPullRequestProvider (#229)",
  () =>
    Effect.gen(function* () {
      let mergeCalls = 0;
      const baseWire = {
        workspaceId: "ws-229",
        profileId: "dev",
        baseEnv: "DEV" as const,
        title: "Recovery guard",
        state: "open" as const,
        isDraft: false,
        headCommitOid: "head-229",
        commits: [],
        checks: [],
        createdAt: "2026-12-23T08:00:00.000Z",
        updatedAt: "2026-12-23T08:05:00.000Z",
      };
      const records = [
        {
          ...baseWire,
          id: "pr-unknown",
          number: 2291,
          reconcileReport: {
            checkedAt: "2026-12-23T08:05:00.000Z",
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 1,
          },
        },
        {
          ...baseWire,
          id: "pr-pending-tr",
          number: 2292,
          pendingTransportCreate: true,
          transportCreateAttemptedAt: "2026-12-23T08:04:00.000Z",
          mergeJob: {
            jobId: "j-tr",
            state: "failed",
            pendingTransportCreate: true,
            transportCreateAttemptedAt: "2026-12-23T08:04:00.000Z",
          },
        },
        {
          ...baseWire,
          id: "pr-block",
          number: 2293,
          recoveryBlock: {
            active: true,
            reason: "pending_publication" as const,
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 0,
            blockedAt: "2026-12-23T08:04:00.000Z",
          },
        },
        {
          ...baseWire,
          id: "pr-pending-pub",
          number: 2294,
          pendingPublication: true,
        },
        {
          ...baseWire,
          id: "pr-v149",
          number: 2295,
          mergeJob: {
            jobId: "j-v149",
            state: "failed",
            completedSteps: 1,
            totalSteps: 3,
          },
          reconcileReport: {
            checkedAt: "2026-12-23T08:05:00.000Z",
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: "RECONCILE_START_FAILED",
          },
        },
      ];

      const adapter = createSapPullRequestBridgeAdapter({
        prBridge: {
          listPrs: async () => ({ prs: records }),
          getPr: async ({ prNumber }) => {
            const pr = records.find((entry) => entry.number === prNumber);
            if (!pr) throw new Error(`missing PR ${prNumber}`);
            return { pr };
          },
          getActivity: async () => ({ entries: [], comments: [], reviewThreads: [], commits: [] }),
          getDiff: async () => ({ patch: "" }),
          getDiffFileContents: async () => ({ path: "", beforeContent: "", afterContent: "" }),
          listJobs: async () => ({ jobs: [] }),
          recheck: async () => ({ jobId: "j-1" }),
          updatePr: async () => {
            throw new Error("unused");
          },
          comment: async () => {
            throw new Error("unused");
          },
          submitReview: async () => {
            throw new Error("unused");
          },
          replyThread: async () => {
            throw new Error("unused");
          },
          resolveThread: async () => {
            throw new Error("unused");
          },
          close: async () => {
            throw new Error("unused");
          },
          merge: async () => {
            mergeCalls += 1;
            return { jobId: "j-m" };
          },
          reconcile: async () => ({ jobId: "j-r" }),
          resumeMerge: async () => ({ jobId: "j-rm" }),
          acceptSapState: async () => {
            throw new Error("unused");
          },
          subscribePrEvents: () => () => undefined,
        },
      });

      const mappedPendingTr = yield* Effect.promise(() =>
        adapter.getPr({ cwd: "", repository: "sap-pr/dev", number: 2292 }),
      );
      expect(mappedPendingTr?.pendingTransportCreate).toBe(true);
      expect(mappedPendingTr?.transportCreateAttemptedAt).toBe("2026-12-23T08:04:00.000Z");
      expect(mappedPendingTr?.mergeJob?.pendingTransportCreate).toBe(true);
      expect(mappedPendingTr?.mergeJob?.transportCreateAttemptedAt).toBe(
        "2026-12-23T08:04:00.000Z",
      );

      const mappedUnknown = yield* Effect.promise(() =>
        adapter.getPr({ cwd: "", repository: "sap-pr/dev", number: 2291 }),
      );
      expect(mappedUnknown?.reconcileReport?.unknownSteps).toBe(1);

      const mappedBlock = yield* Effect.promise(() =>
        adapter.getPr({ cwd: "", repository: "sap-pr/dev", number: 2293 }),
      );
      expect(mappedBlock?.recoveryBlock?.active).toBe(true);

      const mappedPendingPub = yield* Effect.promise(() =>
        adapter.getPr({ cwd: "", repository: "sap-pr/dev", number: 2294 }),
      );
      expect(mappedPendingPub?.pendingPublication).toBe(true);

      const provider = makeSapPullRequestProvider({ getBridge: () => adapter });
      for (const number of [2291, 2292, 2293, 2294, 2295]) {
        const detail = yield* provider.getChangeRequest({
          cwd: "",
          repository: "sap-pr/dev",
          host: SAP_PR_HOST,
          number,
        });
        const perms = yield* provider.getViewerPermissions({
          cwd: "",
          repository: "sap-pr/dev",
          host: SAP_PR_HOST,
          number,
        });
        expect(detail.mergeability, `PR #${number}`).toBe("conflicting");
        expect(perms.actions, `PR #${number}`).not.toContain("merge");

        const exit = yield* Effect.exit(
          provider.runAction({
            cwd: "",
            repository: "sap-pr/dev",
            host: SAP_PR_HOST,
            number,
            action: "merge",
          }),
        );
        expect(Exit.isFailure(exit), `runAction PR #${number}`).toBe(true);
        if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
          expect(exit.cause.reasons[0].error.reason).toBe("forbidden");
        }
      }
      expect(mergeCalls).toBe(0);
    }),
);
