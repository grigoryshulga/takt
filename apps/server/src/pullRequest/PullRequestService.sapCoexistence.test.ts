import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";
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
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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

const isOpErr = Schema.is(PullRequestOperationError);

const mkProject = (id: string, repo?: string): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/work/${id}`,
  ...(repo
    ? {
        repositoryIdentity: {
          canonicalKey: `gitlab.example.com/${repo}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `https://gitlab.example.com/${repo}.git`,
          },
          provider: SourceControlProviderKind.make("gitlab"),
          displayName: repo,
        },
      }
    : {}),
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
});

const mkPr = (over: Partial<SapPullRequestRecord> = {}): SapPullRequestRecord => ({
  id: `pr-${over.number ?? 1}`,
  number: 1,
  repository: `sap-pr/${over.profileId ?? "dev-erp"}`,
  workspaceId: "ws-1",
  worktreePath: "/work/sap-1",
  branch: "feat/sap-1",
  baseEnv: "DEV",
  profileId: "dev-erp",
  dependsOnPrId: null,
  title: "SAP Change #1",
  body: "Desc",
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
  checks: [{ id: "syntax", name: "Syntax", status: "success" }],
  author: { login: "alice" },
  createdAt: "2026-07-01T10:00:00Z",
  updatedAt: "2026-07-02T10:00:00Z",
  ...over,
});

function makeServiceLayer(
  projects: ReadonlyArray<OrchestrationProjectShell>,
  gitLabApi?: PullRequestProviderApi,
) {
  const sapApi = makeSapPullRequestProvider();
  const providers = [sapApi, ...(gitLabApi ? [gitLabApi] : [])];
  const baseDeps = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    KeyValueStore.layerMemory,
    SourceControlRateLimit.layer,
    Layer.succeed(PullRequestFilesViewed.PullRequestFilesViewedRepository, {
      list: () => Effect.succeed({ files: [], truncated: false }),
      set: () => Effect.void,
    } as unknown as PullRequestFilesViewed.PullRequestFilesViewedRepository["Service"]),
    Layer.succeed(ProjectService.ProjectService, {
      listShells: () => Effect.succeed(projects),
      getShell: (id: ProjectId) =>
        Effect.succeed(Option.fromNullishOr(projects.find((p) => p.id === id))),
      topologyRevision: Effect.succeed(1),
    } as unknown as ProjectService.ProjectService["Service"]),
    Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
      resolve: () => Effect.succeed(null),
    } as unknown as RepositoryIdentityResolver.RepositoryIdentityResolver["Service"]),
    Layer.succeed(ServerSettingsService.ServerSettingsService, {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    } as unknown as ServerSettingsService.ServerSettingsService["Service"]),
    Layer.succeed(SourceControlProviderRegistry.SourceControlProviderRegistry, {
      get: () => Effect.succeed({} as SourceControlProvider["Service"]),
    } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]),
    Layer.succeed(PullRequestProviderRegistry.PullRequestProviderRegistry, {
      get: (kind: SourceControlProviderKind) =>
        Effect.succeed(providers.find((p) => p.kind === kind) ?? null),
      loaded: () => providers,
    }),
  );
  const cacheLayer = Layer.effect(
    PullRequestReadCache.PullRequestReadCache,
    PullRequestReadCache.make,
  ).pipe(Layer.provide(baseDeps));
  return PullRequestService.layer.pipe(Layer.provide(Layer.mergeAll(baseDeps, cacheLayer)));
}

function mkBridge(
  prs: ReadonlyArray<SapPullRequestRecord>,
  onEventSub?: (l: (e: SapPrEvent) => void) => void,
): SapPullRequestBridge {
  return {
    getViewer: async () => "alice",
    listPrs: async () => ({ items: prs, viewer: "alice" }),
    getPr: async ({ number }) => prs.find((p) => p.number === number) ?? null,
    getActivity: async () => ({ comments: [], reviewThreads: [], commits: [] }),
    getDiff: async () => ({ patch: "", truncated: false, nextCursor: null }),
    getDiffFileContents: async () => ({ oldContents: "", newContents: "" }),
    recheck: async () => ({}),
    updatePr: async () => ({}),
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
    resolveProfilesForWorkspace: async () => [{ profileId: "dev-erp" }],
    subscribePrEvents: (l) => {
      onEventSub?.(l);
      return () => undefined;
    },
  };
}

it.live(
  "resolves sap://pr targets, lists SAP PRs beside GitLab, and blocks agent merge/auto-merge",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const project = mkProject("p_hybrid", "org/repo");
        const pr = mkPr({ number: 7 });
        const listeners: Array<(e: SapPrEvent) => void> = [];
        const linked = yield* Deferred.make<SapPullRequestThreadLinkInput>();
        registerActiveSapPullRequestBridge(
          mkBridge([pr], (l) => {
            listeners.push(l);
          }),
        );
        registerActiveSapPullRequestThreadLinker({
          linkAndSync: (i) => Deferred.succeed(linked, i).pipe(Effect.as(true)),
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            registerActiveSapPullRequestBridge(null);
            registerActiveSapPullRequestThreadLinker(null);
          }),
        );

        const target = yield* resolveTarget({ url: "sap://pr/7" }, project);
        expect(target).toMatchObject({
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-erp",
          number: 7,
        });

        const gitLab = fakePullRequestProvider("gitlab");
        const ctx = yield* Layer.build(makeServiceLayer([project], gitLab));
        const svc = Context.get(ctx, PullRequestService.PullRequestService);

        const list = yield* svc.list({ projectId: project.id, state: "open" });
        expect(list.providers.some((p) => p.kind === SAP_PR_PROVIDER_KIND)).toBe(true);
        expect(list.entries.some((e) => e.host === SAP_PR_HOST && e.number === 7)).toBe(true);

        const mcpErr = yield* svc
          .runAction({
            projectId: project.id,
            host: SAP_PR_HOST,
            repository: "sap-pr/dev-erp",
            number: 7,
            action: "merge",
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("e1"),
              threadId: null,
              sessionId: "s1",
            } as unknown as McpInvocationContext.McpInvocationContext["Service"]),
            Effect.flip,
          );
        expect(isOpErr(mcpErr) && mcpErr.detail.includes("ADR-0003")).toBe(true);

        const autoErr = yield* svc
          .runAction({
            projectId: project.id,
            host: SAP_PR_HOST,
            repository: "sap-pr/dev-erp",
            number: 7,
            action: "enable-auto-merge",
          })
          .pipe(Effect.flip);
        expect(isOpErr(autoErr) && autoErr.detail.includes("ADR-0003")).toBe(true);

        for (const l of listeners) {
          l({
            type: "sap.pr.changed",
            repository: "sap-pr/dev-erp",
            profileId: "dev-erp",
            prNumber: 7,
            pr,
          });
        }
        expect((yield* Deferred.await(linked)).number).toBe(7);
      }),
    ),
);

it("adapter enforces ADR-0003 assertHumanCaller on merge/reconcile/resumeMerge/acceptSapState", async () => {
  const adapter = createSapPullRequestBridgeAdapter({
    prBridge: {
      listPrs: async () => ({ prs: [] }),
      getPr: async () => ({}),
      getActivity: async () => ({}),
      getDiff: async () => ({ patch: "" }),
      getDiffFileContents: async () => ({}),
      recheck: async () => ({}),
      updatePr: async () => ({}),
      comment: async () => ({}),
      submitReview: async () => ({}),
      replyThread: async () => ({}),
      resolveThread: async () => ({}),
      merge: async () => ({ jobId: "j1" }),
      reconcile: async () => ({}),
      resumeMerge: async () => ({ jobId: "j2" }),
      acceptSapState: async () => ({}),
      close: async () => ({}),
      listJobs: async () => ({ jobs: [] }),
      subscribePrEvents: () => () => undefined,
    } as unknown as Parameters<typeof createSapPullRequestBridgeAdapter>[0]["prBridge"],
    isMcpInvocation: () => true,
  });
  const ref = { cwd: "/w", repository: "sap-pr/dev-erp", number: 1 };
  for (const fn of [
    () => adapter.merge(ref),
    () => adapter.reconcile(ref),
    () => adapter.resumeMerge(ref),
    () => adapter.acceptSapState(ref),
  ]) {
    await expect(fn()).rejects.toThrow(/ADR-0003/);
  }
});
