import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { AuthSessionId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import {
  SAP_PR_HOST,
  getActiveSapPullRequestBridge,
  registerActiveSapPullRequestBridge,
} from "@t3tools/source-control-sap";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";
import { expect } from "vite-plus/test";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import {
  getActiveSapPullRequestThreadLinker,
  registerActiveSapPullRequestThreadLinker,
} from "./pullRequest/sapPullRequestCoexistence.ts";
import * as SapAde from "./sapAde.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const PID = ProjectId.make("sap-ade-seam");
const TID = ThreadId.make("thread-sap-seam");

function makeHostDeps(opts?: {
  readonly events?: PubSub.PubSub<OrchestrationV2DomainEvent>;
  readonly dispatched?: Array<unknown>;
}) {
  const secrets = new Map<string, Uint8Array>();
  const thread = {
    id: TID,
    projectId: PID,
    title: "SAP thread",
    branch: "feat/sap",
    worktreePath: "/wt/sap",
    archivedAt: null,
    deletedAt: null,
    lineage: { kind: "top-level" as const },
    delegatedFrom: null,
    workflowRun: null,
    pullRequests: [
      {
        host: SAP_PR_HOST,
        repository: "sap-pr/dev",
        number: 4,
        url: `https://${SAP_PR_HOST}/sap-pr/dev/pull/4`,
        source: "created" as const,
        linkedAt: "2026-07-01T00:00:00Z",
      },
    ],
  };
  return Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(ServerConfig.ServerConfig, {
      mode: "web",
      stateDir: "/tmp/takt-seam-state",
      secretsDir: "/tmp/takt-seam-secrets",
    } as unknown as ServerConfig.ServerConfig["Service"]),
    Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
      authenticateHttpRequest: () =>
        Effect.succeed({
          sessionId: AuthSessionId.make("s1"),
          scopes: [AuthOrchestrationOperateScope],
        }),
      authenticateWebSocketUpgrade: () =>
        Effect.succeed({
          sessionId: AuthSessionId.make("s1"),
          scopes: [AuthOrchestrationOperateScope],
        }),
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
    Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
      resolve: (t: string) =>
        Effect.succeed(
          t === "valid" ? { thread: { threadId: TID, providerSessionId: "ps1" } } : undefined,
        ),
    } as unknown as McpSessionRegistry.McpSessionRegistry["Service"]),
    Layer.succeed(ServerSecretStore.ServerSecretStore, {
      directory: undefined,
      get: (k: string) => Effect.succeed(Option.fromNullishOr(secrets.get(k))),
      set: (k: string, v: Uint8Array) =>
        Effect.sync(() => {
          secrets.set(k, v);
        }),
      remove: (k: string) =>
        Effect.sync(() => {
          secrets.delete(k);
        }),
    } as unknown as ServerSecretStore.ServerSecretStore["Service"]),
    Layer.succeed(ServerSettingsModule.ServerSettingsService, {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        threadGroupsEnabled: true,
        secretProviders: {},
      }),
    } as unknown as ServerSettingsModule.ServerSettingsService["Service"]),
    Layer.succeed(SecretResolverCore.SecretResolver, {
      read: () => Effect.succeed([]),
    } as unknown as SecretResolverCore.SecretResolver["Service"]),
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      list: () =>
        Effect.succeed([
          { projectId: PID, title: "SAP", workspaceRoot: "/w/sap", deletedAt: null },
        ]),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      findThread: (id: ThreadId) => Effect.succeed(id === TID ? thread : null),
      getShellSnapshot: () => Effect.succeed({ projects: [], threads: [thread] }),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    Layer.succeed(GitManager.GitManager, {
      createWorktree: () => Effect.succeed({ worktree: { path: "/wt/new", refName: "feat/new" } }),
    } as unknown as GitManager.GitManager["Service"]),
    Layer.succeed(Orchestrator.OrchestratorV2, {
      dispatch: (cmd: unknown) =>
        Effect.sync(() => {
          opts?.dispatched?.push(cmd);
        }),
      streamDomainEvents: opts?.events ? Stream.fromPubSub(opts.events) : Stream.empty,
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );
}

it.effect(
  "exposes hostServicesLayer auth, secret store, thread/project queries, worktree creation, and WS event bridging",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const host = yield* SapAdeHttp.SapAdeHostServices.pipe(
          Effect.provide(
            SapAde.hostServicesLayer.pipe(Layer.provide(makeHostDeps({ events: pubsub }))),
          ),
        );

        const client = yield* host.authenticateHttp({} as never);
        expect(client?.scopes.has(AuthOrchestrationOperateScope)).toBe(true);
        expect(yield* host.resolveMcpSessionToken("valid")).toEqual({
          threadId: TID,
          providerSessionId: "ps1",
        });
        expect(yield* host.resolveMcpSessionToken("bad")).toBeNull();

        expect(yield* host.serverSecretStore.set("k1", new Uint8Array([1, 2]))).toBe(true);
        expect(yield* host.serverSecretStore.get("k1")).toEqual(new Uint8Array([1, 2]));
        expect(yield* host.serverSecretStore.remove("k1")).toBe(true);
        expect(yield* host.serverSecretStore.get("k1")).toBeNull();
        expect(yield* host.serverSecretStore.isAvailable!()).toBe(true);

        const projects = yield* host.listProjects();
        expect(projects).toHaveLength(1);
        const found = yield* host.findThread(TID);
        expect(found?.sapPrLinks).toEqual([{ profileId: "dev", number: 4 }]);
        expect(yield* host.createGitWorktree({ projectCwd: "/w/sap", branch: "main" })).toEqual({
          worktreePath: "/wt/new",
          branch: "feat/new",
        });

        const events: Array<unknown> = [];
        yield* host.subscribeWorkspaceEvents((e) => {
          events.push(e);
        });
        yield* Effect.yieldNow;
        yield* PubSub.publish(pubsub, {
          type: "thread.deleted",
          payload: { id: TID, projectId: PID, title: "SAP", worktreePath: "/wt/sap" },
        } as unknown as OrchestrationV2DomainEvent);
        yield* Effect.yieldNow;
        expect(events.some((e) => (e as { type?: string }).type === "workspace.removed")).toBe(
          true,
        );
      }),
    ),
);

it.effect("makeLayer respects sapAde feature flag and registers/cleans up PR thread linker", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const emptyProjLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        findThread: () => Effect.succeed(null),
        getShellSnapshot: () => Effect.succeed({ projects: [], threads: [] }),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
      const disabledLayer = SapAde.makeLayer(emptyProjLayer).pipe(
        Layer.provide(
          Layer.mergeAll(
            makeHostDeps(),
            HttpRouter.layer,
            Layer.succeed(FeatureFlags.FeatureFlags, {
              sapAde: false,
            } as unknown as FeatureFlags.FeatureFlagValues),
          ),
        ),
      );
      const handler = yield* HttpRouter.toHttpEffect(disabledLayer);
      expect(handler).toBeDefined();
      expect(getActiveSapPullRequestBridge()).toBeNull();

      const dispatched: Array<unknown> = [];
      const lifecycleDeps = makeHostDeps({ dispatched });
      yield* Layer.build(
        SapAde.sapPullRequestBridgeLifecycleLayer.pipe(Layer.provide(lifecycleDeps)),
      );
      const linker = getActiveSapPullRequestThreadLinker();
      expect(linker).not.toBeNull();
      const ok = yield* linker!.linkAndSync({
        host: SAP_PR_HOST,
        repository: "sap-pr/dev",
        number: 9,
        url: `https://${SAP_PR_HOST}/sap-pr/dev/pull/9`,
        profileId: "dev",
        worktreePath: "/wt/sap",
        snapshot: {
          state: "open",
          title: "PR 9",
          headBranch: "sap-pr/9",
          baseBranch: "DEV",
          isDraft: false,
          updatedAt: "2026-07-01T00:00:00Z",
          syncedAt: "2026-07-01T00:00:00Z",
          closedAt: null,
          mergedAt: null,
          author: null,
          additions: 1,
          deletions: 0,
          changedFiles: 1,
          reviewDecision: null,
          checksState: null,
          mergeability: "mergeable",
        },
        stack: null,
      });
      expect(ok).toBe(true);
      expect(dispatched).toHaveLength(2);
      registerActiveSapPullRequestBridge(null);
      registerActiveSapPullRequestThreadLinker(null);
    }),
  ),
);
