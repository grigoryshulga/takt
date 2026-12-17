// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-fetch-in-effect -- real HTTP, WebSocket, and temp filesystem boundary test.
// oxlint-disable t3code/no-mock-soup-in-tests -- SAP ADE seam test fakes orchestration services that have no in-memory layer in this repo.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  GitCommandError,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as SapTransportDriver from "@t3tools/issue-tracker-sap-transport/server/driver";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  registerActiveSapTransportTrackerBridge,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import type {
  IssueTrackerApi,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import {
  SAP_PR_HOST,
  getActiveSapPullRequestBridge,
  registerActiveSapPullRequestBridge,
} from "@t3tools/source-control-sap";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import type { SapAdeHostServicesShape, SapAdeWorkspaceDomainEvent } from "@sap-ade/t3-adapter";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { expect } from "vite-plus/test";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as IssueService from "./issue/IssueService.ts";
import * as IssueTrackerRegistry from "./issue/IssueTrackerRegistry.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import { resolveAgentTools } from "./mcp/resolveAgentTools.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "./persistence/IssueTrackerBindings.ts";
import * as SapAde from "./sapAde.ts";
import {
  getActiveSapPullRequestThreadLinker,
  registerActiveSapPullRequestThreadLinker,
} from "./pullRequest/sapPullRequestCoexistence.ts";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ServerSettingsModule from "./serverSettings.ts";

const projectId = ProjectId.make("sap-ade-seam");
const providerInstanceId = ProviderInstanceId.make("codex");

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

const makeThread = (
  id: ThreadId,
  now: DateTime.Utc,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread => ({
  id,
  projectId,
  title: `Thread ${id}`,
  createdBy: "user",
  creationSource: "web",
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "main",
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
  ...overrides,
});

const makeShell = (thread: OrchestrationV2AppThread): OrchestrationV2ThreadShell =>
  ({
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    archivedAt: thread.archivedAt,
    deletedAt: thread.deletedAt,
    ...(thread.group === undefined ? {} : { group: thread.group }),
    ...(thread.issues === undefined ? {} : { issues: thread.issues }),
  }) as unknown as OrchestrationV2ThreadShell;

const snapshotWith = (
  threads: ReadonlyArray<OrchestrationV2AppThread>,
): OrchestrationV2ThreadShellSnapshot =>
  ({
    schemaVersion: 1,
    snapshotSequence: 0,
    threads: threads.map(makeShell),
    archivedThreads: [],
  }) as unknown as OrchestrationV2ThreadShellSnapshot;

const threadEvent = (
  type: "thread.created" | "thread.deleted" | "thread.issue-synced",
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
): OrchestrationV2DomainEvent =>
  ({
    id: `event-${type}-${thread.id}`,
    type,
    threadId: thread.id,
    occurredAt: now,
    payload: thread,
  }) as unknown as OrchestrationV2DomainEvent;

const session = (
  scopes: ReadonlyArray<EnvironmentAuth.AuthenticatedSession["scopes"][number]>,
): EnvironmentAuth.AuthenticatedSession => ({
  sessionId: AuthSessionId.make("seam-test"),
  subject: "seam-test",
  method: "bearer-access-token",
  scopes,
});

const mcpScope = (threadId: ThreadId): McpInvocationContext.McpThreadInvocationScope =>
  ({
    environmentId: EnvironmentId.make("seam-environment"),
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: "seam-test",
    thread: { threadId, providerSessionId: "provider-session", providerInstanceId },
    client: undefined,
  }) as unknown as McpInvocationContext.McpThreadInvocationScope;

const projectRow = (workspaceRoot: string): ProjectStore.ProjectRow =>
  ({
    projectId,
    title: "Seam project",
    hasCustomTitle: true,
    workspaceRoot,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    trackedFolders: {},
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  }) as unknown as ProjectStore.ProjectRow;

interface HostDepsOptions {
  readonly stateDir: string;
  readonly mode?: "web" | "desktop" | undefined;
  readonly resourceMonitorPath?: string | undefined;
  readonly httpSession?: EnvironmentAuth.AuthenticatedSession | null | undefined;
  readonly wsSession?: EnvironmentAuth.AuthenticatedSession | null | undefined;
  readonly tokenScopes?: Readonly<Record<string, McpInvocationContext.McpThreadInvocationScope>>;
  readonly threads?: ReadonlyArray<OrchestrationV2AppThread> | undefined;
  readonly projects?: ReadonlyArray<ProjectStore.ProjectRow> | undefined;
  readonly events?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
  readonly secretReadError?: boolean | undefined;
  readonly secretProviders?: ServerSettings["secretProviders"] | undefined;
  readonly threadGroupsEnabled?: boolean | undefined;
  readonly onDispatch?:
    | ((command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0]) => void)
    | undefined;
  readonly gitFailure?: boolean | undefined;
}

const hostDeps = (options: HostDepsOptions) => {
  const threads = options.threads ?? [];
  return Layer.mergeAll(
    Layer.succeed(ServerConfig.ServerConfig, {
      mode: options.mode ?? "web",
      stateDir: options.stateDir,
      secretsDir: NodePath.join(options.stateDir, "secrets"),
      ...(options.resourceMonitorPath === undefined
        ? {}
        : { resourceMonitorPath: options.resourceMonitorPath }),
    } as unknown as ServerConfig.ServerConfig["Service"]),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      authenticateHttpRequest: () =>
        options.httpSession === null
          ? Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}))
          : Effect.succeed(options.httpSession ?? session([AuthOrchestrationOperateScope])),
      authenticateWebSocketUpgrade: () =>
        options.wsSession === null
          ? Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}))
          : Effect.succeed(options.wsSession ?? session([AuthOrchestrationOperateScope])),
    }),
    Layer.mock(McpSessionRegistry.McpSessionRegistry)({
      resolve: (token) => Effect.succeed(options.tokenScopes?.[token]),
    }),
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: () =>
        options.secretReadError === true
          ? Effect.fail(
              new ServerSecretStore.SecretStoreReadError({
                resource: "seam secret",
                cause: "unreadable",
              }),
            )
          : Effect.succeedNone,
      set: () =>
        options.secretReadError === true
          ? Effect.fail(
              new ServerSecretStore.SecretStorePersistError({
                resource: "seam secret",
                cause: "unwritable",
              }),
            )
          : Effect.void,
      remove: () =>
        options.secretReadError === true
          ? Effect.fail(
              new ServerSecretStore.SecretStoreRemoveError({
                resource: "seam secret",
                cause: "unremovable",
              }),
            )
          : Effect.void,
    }),
    Layer.mock(ServerSettingsModule.ServerSettingsService)({
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        ...(options.threadGroupsEnabled === undefined
          ? {}
          : { threadGroupsEnabled: options.threadGroupsEnabled }),
        secretProviders: options.secretProviders ?? {
          "one-password": { kind: "onepassword", config: {} },
        },
      } as unknown as ServerSettings),
    }),
    Layer.mock(SecretResolverCore.SecretResolver)({
      read: (references) =>
        Effect.succeed(
          references.map((reference) =>
            reference.reference === "op://vault/item/field" ? "resolved-secret" : undefined,
          ),
        ),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      list: () => Effect.succeed(options.projects ?? []),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      findThread: (threadId) =>
        Effect.succeed(threads.find((thread) => thread.id === threadId) ?? null),
      getShellSnapshot: () => Effect.succeed(snapshotWith(threads)),
      listActiveThreads: () => Effect.succeed([]),
    }),
    Layer.mock(GitManager.GitManager)({
      createWorktree: (input) =>
        options.gitFailure === true
          ? Effect.fail(
              new GitCommandError({
                operation: "createWorktree",
                command: "git worktree add",
                cwd: input.cwd,
                argumentCount: 3,
                detail: "boom",
              }),
            )
          : Effect.succeed({
              worktree: { path: `${input.cwd}/worktree`, refName: input.refName },
            }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: options.events ?? Stream.empty,
      dispatch: (command) =>
        Effect.sync(() => {
          options.onDispatch?.(command);
          return { sequence: 1 };
        }) as unknown as ReturnType<Orchestrator.OrchestratorV2["Service"]["dispatch"]>,
    }),
  );
};

const tempStateDir = (): string => {
  // node:sqlite needs a disk-backed writable location; os.tmpdir() is tmpfs on some hosts.
  const root = NodePath.resolve("node_modules/.cache/sap-ade-seam");
  NodeFS.mkdirSync(root, { recursive: true });
  return NodeFS.mkdtempSync(NodePath.join(root, "run-"));
};

const cleanupStateDir = (stateDir: string) =>
  Effect.sync(() => NodeFS.rmSync(stateDir, { recursive: true, force: true }));

const readHost = <A, E, R>(
  options: HostDepsOptions,
  run: (host: SapAdeHostServicesShape) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const host = yield* SapAdeHttp.SapAdeHostServices;
    return yield* run(host);
  }).pipe(Effect.provide(SapAde.hostServicesLayer.pipe(Layer.provide(hostDeps(options)))));

const serveRoutes = <E, R>(
  routes: Layer.Layer<never, E, R>,
  run: (baseUrl: string) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    yield* run(`http://${host}:${address.port}`);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));

const fetchStatus = (url: string, init?: Parameters<typeof fetch>[1]) =>
  Effect.promise(async () => (await fetch(url, init)).status);

const routesWith = (
  stateDir: string,
  options: { readonly sapAde: boolean } & Omit<HostDepsOptions, "stateDir">,
  projectionStore: Layer.Layer<ProjectionStore.ProjectionStoreV2, never, never> = Layer.mock(
    ProjectionStore.ProjectionStoreV2,
  )({}),
) => {
  const { sapAde, ...hostOptions } = options;
  return SapAde.makeLayer(projectionStore).pipe(
    Layer.provide(hostDeps({ ...hostOptions, stateDir })),
    Layer.provide(FeatureFlags.layerTest({ sapAde })),
  );
};

const writeMockSeamGoHost = (
  stateDir: string,
  config: {
    readonly rpcManifest?: ReadonlyArray<{
      readonly method: string;
      readonly access: "read-only" | "operate";
      readonly stateful?: boolean;
    }>;
    readonly bindingsSummary?: Record<string, unknown>;
    readonly wsId?: string;
    readonly canonicalWt?: string;
  } = {},
): SapAdeHttp.SapAdeGoHostLaunchOverride => {
  const scriptPath = NodePath.join(
    stateDir,
    `mock-seam-go-host-${NodeCrypto.randomUUID().slice(0, 8)}.mjs`,
  );
  const manifest = config.rpcManifest ?? [
    { method: "sap.context", access: "read-only", stateful: false },
    { method: "sap.bindings.summary", access: "read-only", stateful: false },
    { method: "sap.publications.history", access: "read-only", stateful: false },
    { method: "sap.taskClose.prepare", access: "read-only", stateful: false },
    { method: "sap.taskClose.get", access: "read-only", stateful: false },
    { method: "sap.bindTransport", access: "operate", stateful: false },
    { method: "sap.createTransport", access: "operate", stateful: false },
    { method: "sap.attach", access: "operate", stateful: false },
    { method: "sap.test.emitEvent", access: "operate", stateful: false },
    { method: "sap.test.attachCalls", access: "read-only", stateful: false },
  ];
  const source = `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const cfg = ${JSON.stringify({
    manifest,
    bindingsSummary: config.bindingsSummary ?? {},
    wsId: config.wsId ?? "wt:seam",
    canonicalWt: config.canonicalWt ?? "",
  })};
const attachCalls = [];
const boundSet = new Set();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "1.0",
        coreVersion: "0.8.0-seam",
        rpcManifest: cfg.manifest,
        mcpTools: [{ name: "sap_task_context", description: "Reads the SAP task context." }],
      },
    });
    return;
  }
  if (msg.method === "settings.getAll") {
    send({ jsonrpc: "2.0", id: msg.id, result: { agentMcp: true, mcpRoleProfile: "full" } });
    return;
  }
  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    process.exit(0);
    return;
  }
  if (msg.method === "rpc.call") {
    const method = msg.params?.method;
    const params = msg.params?.params ?? {};
    const caller = msg.params?.caller ?? {};
    if (method === "sap.test.emitEvent") {
      send({
        jsonrpc: "2.0",
        method: "ui.event",
        params: { topic: params.topic, payload: params.payload ?? {} },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { emitted: true } } });
      return;
    }
    if (method === "sap.test.attachCalls") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: attachCalls } });
      return;
    }
    if (method === "sap.bindings.summary") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: cfg.bindingsSummary } });
      return;
    }
    if (method === "sap.context") {
      const wsId = params.workspaceId ?? caller.workspaceId ?? cfg.wsId;
      if (boundSet.has(wsId)) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            ok: true,
            data: {
              workspace: { id: wsId, kind: "worktree", path: cfg.canonicalWt, name: "Jira WT" },
              profile: { id: "prof-s4d-100", system: "S4D", client: "100" },
              transports: ["S4DK900555"],
            },
          },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            workspace: { id: wsId, kind: "worktree", path: cfg.canonicalWt, name: "Jira WT" },
            transports: ["S4DK900555"],
          },
        },
      });
      return;
    }
    if (method === "sap.attach") {
      const wsId = params.workspaceId ?? caller.workspaceId ?? "";
      const profileId = params.profileId ?? "";
      if (!wsId || caller.workspaceId !== wsId) {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: false, code: "rpc_error", error: "Focus mismatch" } });
        return;
      }
      attachCalls.push({ workspaceId: wsId, profileId });
      boundSet.add(wsId);
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true, data: { workspaceId: wsId, profile: { id: profileId } } },
      });
      return;
    }
    if (method === "sap.publications.history") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            workspaceId: params.workspaceId ?? cfg.wsId,
            worktreeName: "wt-jira",
            branch: "feat/lt-1234",
            system: "S4D",
            client: "100",
            summary: {
              publishedCount: 1,
              errorCount: 0,
              rejectedCount: 0,
              objectCount: 1,
              objects: [],
              transports: [{ transport: "S4DK900555", tasks: [], objectCount: 1 }],
              markdown: "## Summary\\n- S4DK900555",
            },
            entries: [],
          },
        },
      });
      return;
    }
    if (method === "sap.bindTransport") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true, data: { number: params.number ?? "S4DK900555", text: "LT-5678 Pricing hotfix", status: "D", total: 2 } },
      });
      return;
    }
    if (method === "sap.createTransport") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true, data: { number: "S4DK900556", text: "LT-5678 Follow-up", status: "D", total: 0 } },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: false, code: "not_found", error: "Unknown" } });
    return;
  }
  if (msg.method === "mcp.request") {
    const inner = msg.params?.message ?? {};
    if (inner.id === undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: { response: null } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { response: { jsonrpc: "2.0", id: inner.id, result: { serverInfo: { name: "sap-ade" } } } },
    });
  }
});
`;
  NodeFS.writeFileSync(scriptPath, source, "utf8");
  return {
    executable: process.execPath,
    args: [scriptPath],
    initializeTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
  };
};

it.effect("enables the sapAde flag by default and allows explicit opt-out", () =>
  Effect.gen(function* () {
    expect((yield* FeatureFlags.resolve(undefined)).sapAde).toBe(true);
    expect((yield* FeatureFlags.resolve("tanstack_source")).sapAde).toBe(true);
    expect((yield* FeatureFlags.resolve("sap_ade")).sapAde).toBe(true);
    expect((yield* FeatureFlags.resolve("sap_ade=0")).sapAde).toBe(false);
    expect((yield* FeatureFlags.resolve("tanstack_source,sap_ade=false")).sapAde).toBe(false);
  }),
);

it.effect("leaves agent tools untouched while no SAP MCP bridge is active", () =>
  Effect.gen(function* () {
    const names = yield* Effect.sync(() =>
      resolveAgentTools(settings, projectId).servers.map((server) => server.name),
    );
    expect(names).toEqual(["docs", "tracker"]);
  }),
);

it.effect("preserves deleted and archived thread state in the host records", () => {
  const stateDir = tempStateDir();
  return Effect.gen(function* () {
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("deleted"), now, { deletedAt: now });
    const archived = makeThread(ThreadId.make("archived"), now, { archivedAt: now });
    yield* readHost({ stateDir, threads: [deleted, archived] }, (host) =>
      Effect.gen(function* () {
        const found = yield* host.findThread(deleted.id);
        expect(found?.deletedAt).toBe(DateTime.formatIso(now));
        expect(found?.archivedAt).toBeNull();
        const listed = yield* host.listActiveThreads();
        expect(listed.map((thread) => [thread.id, thread.deletedAt, thread.archivedAt])).toEqual([
          [deleted.id, DateTime.formatIso(now), null],
          [archived.id, null, DateTime.formatIso(now)],
        ]);
      }),
    );
  }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.effect("maps thread deletion onto workspace events with the surviving-worktree check", () => {
  const stateDir = tempStateDir();
  return Effect.gen(function* () {
    const now = yield* DateTime.now;
    const shared = "/tmp/sap-ade-seam-shared";
    const survivor = makeThread(ThreadId.make("survivor"), now, { worktreePath: shared });
    const deleted = makeThread(ThreadId.make("deleted"), now, { worktreePath: shared });
    const orphan = makeThread(ThreadId.make("orphan"), now, {
      worktreePath: "/tmp/sap-ade-seam-orphan",
    });
    const recorded: Array<SapAdeWorkspaceDomainEvent> = [];
    const finished = Promise.withResolvers<void>();
    const domain = Stream.make(
      threadEvent("thread.created", orphan, now),
      threadEvent("thread.deleted", deleted, now),
      threadEvent("thread.deleted", orphan, now),
    );
    yield* readHost({ stateDir, threads: [survivor, deleted, orphan], events: domain }, (host) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* host.subscribeWorkspaceEvents((event) => {
            recorded.push(event);
            if (recorded.length === 3) finished.resolve();
          });
          yield* Effect.promise(() => finished.promise);
          const canonical = (path: string) => {
            try {
              return NodeFS.realpathSync.native(path);
            } catch {
              return NodePath.resolve(path);
            }
          };
          expect(recorded).toEqual([
            {
              type: "workspace.changed",
              threadId: orphan.id,
              projectId,
              path: canonical("/tmp/sap-ade-seam-orphan"),
            },
            {
              type: "workspace.changed",
              threadId: deleted.id,
              projectId,
              path: canonical(shared),
            },
            {
              type: "workspace.removed",
              threadId: orphan.id,
              projectId,
              path: canonical("/tmp/sap-ade-seam-orphan"),
            },
          ]);
        }),
      ),
    );
  }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.effect(
  "reports secret store failures instead of dying, marks availability false, and never logs secret bytes",
  () => {
    const stateDir = tempStateDir();
    const logged: Array<string> = [];
    const captureLogger = Logger.layer([
      Logger.make(({ message }) => {
        logged.push(JSON.stringify(message));
      }),
    ]);
    return readHost({ stateDir, secretReadError: true, secretProviders: {} }, (host) =>
      Effect.gen(function* () {
        expect(yield* host.serverSecretStore.get("sap-ade.test")).toBeNull();
        expect(
          yield* host.serverSecretStore.set(
            "sap-ade.test",
            new TextEncoder().encode("super-secret-sap-password"),
          ),
        ).toBe(false);
        expect(yield* host.serverSecretStore.remove("sap-ade.test")).toBe(false);
        expect(yield* host.serverSecretStore.isAvailable?.() ?? Effect.succeed(true)).toBe(false);
        expect(yield* host.hasExternalSecretProviders?.() ?? Effect.succeed(true)).toBe(false);
        expect(logged.length).toBeGreaterThan(0);
        expect(logged.join("\n")).not.toContain("super-secret-sap-password");
      }),
    ).pipe(Effect.provide(captureLogger), Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "roundtrips secrets through real T3Code ServerSecretStore and exposes safeStorage protection on health",
  () => {
    const stateDir = tempStateDir();
    const realConfig = Layer.succeed(ServerConfig.ServerConfig, {
      mode: "desktop",
      stateDir,
      secretsDir: NodePath.join(stateDir, "secrets"),
    } as unknown as ServerConfig.ServerConfig["Service"]);
    const realSecretStore = ServerSecretStore.layer.pipe(
      Layer.provide(realConfig),
      Layer.provide(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer)),
    );
    const deps = Layer.mergeAll(
      hostDeps({ stateDir, mode: "desktop", secretProviders: {} }),
      realSecretStore,
      NodeServices.layer,
    );
    const routes = SapAde.makeLayer(Layer.mock(ProjectionStore.ProjectionStoreV2)({})).pipe(
      Layer.provide(deps),
      Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
    );
    return Effect.gen(function* () {
      // 1. Direct roundtrip through hostServicesLayer -> real ServerSecretStore on disk (0o600)
      const host = yield* SapAdeHttp.SapAdeHostServices.pipe(
        Effect.provide(SapAde.hostServicesLayer.pipe(Layer.provide(deps))),
      );
      expect(yield* host.serverSecretStore.isAvailable?.() ?? Effect.succeed(false)).toBe(true);
      expect(yield* host.hasExternalSecretProviders?.() ?? Effect.succeed(true)).toBe(false);
      const payload = new TextEncoder().encode(
        JSON.stringify({ user: "DEV", password: "native-secret-value" }),
      );
      expect(yield* host.serverSecretStore.set("sap-ade.seam-roundtrip", payload)).toBe(true);
      const readBack = yield* host.serverSecretStore.get("sap-ade.seam-roundtrip");
      expect(readBack).not.toBeNull();
      expect(new TextDecoder().decode(readBack ?? new Uint8Array())).toBe(
        JSON.stringify({ user: "DEV", password: "native-secret-value" }),
      );
      expect(yield* host.serverSecretStore.remove("sap-ade.seam-roundtrip")).toBe(true);
      expect(yield* host.serverSecretStore.get("sap-ade.seam-roundtrip")).toBeNull();

      // 2. /api/sap-ade/health reports T3Code native secret storage as protected without keyring errors
      yield* serveRoutes(routes, (baseUrl) =>
        Effect.gen(function* () {
          const response = yield* Effect.promise(() => fetch(`${baseUrl}/api/sap-ade/health`));
          expect(response.status).toBe(200);
          const body = (yield* Effect.promise(() => response.json())) as Record<string, unknown>;
          expect(body.secretProtection).toMatchObject({
            protected: true,
            backend: "safeStorage",
          });
        }),
      );
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "fails closed on /api/sap-ade/health when T3Code ServerSecretStore is unavailable and no external provider is configured",
  () => {
    const stateDir = tempStateDir();
    return serveRoutes(
      routesWith(stateDir, { sapAde: true, secretReadError: true, secretProviders: {} }),
      (baseUrl) =>
        Effect.gen(function* () {
          const response = yield* Effect.promise(() => fetch(`${baseUrl}/api/sap-ade/health`));
          expect(response.status).toBe(200);
          const body = (yield* Effect.promise(() => response.json())) as Record<string, unknown>;
          expect(body.secretProtection).toMatchObject({
            protected: false,
            backend: "none",
          });
        }),
    ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.effect("resolves external secret references and derives the desktop resources root", () => {
  const stateDir = tempStateDir();
  return readHost(
    {
      stateDir,
      mode: "desktop",
      resourceMonitorPath: "/opt/t3/resources/resource-monitor/t3-resource-monitor",
    },
    (host) =>
      Effect.gen(function* () {
        expect(host.resourcesPath).toBe("/opt/t3/resources");
        expect(
          yield* host.resolveExternalSecret?.("op://vault/item/field") ?? Effect.succeed(null),
        ).toBe("resolved-secret");
        expect(
          yield* host.resolveExternalSecret?.("not-a-reference") ?? Effect.succeed(null),
        ).toBeNull();
      }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.effect("maps authenticated sessions, MCP tokens, and worktree calls", () => {
  const stateDir = tempStateDir();
  const now = DateTime.makeUnsafe(0);
  const thread = makeThread(ThreadId.make("thread"), now);
  return readHost(
    {
      stateDir,
      threads: [thread],
      tokenScopes: { "provider-token": mcpScope(thread.id) },
    },
    (host) =>
      Effect.gen(function* () {
        const client = yield* host.authenticateHttp({} as never);
        expect(client?.scopes.has(AuthOrchestrationOperateScope)).toBe(true);
        expect(yield* host.resolveMcpSessionToken("provider-token")).toEqual({
          threadId: thread.id,
          providerSessionId: "provider-session",
        });
        expect(yield* host.resolveMcpSessionToken("other-token")).toBeNull();
        expect(
          yield* host.createGitWorktree({ projectCwd: "/tmp/project", branch: "main" }),
        ).toEqual({ worktreePath: "/tmp/project/worktree", branch: "main" });
        expect(yield* host.listProjects()).toEqual([]);
      }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.effect("maps git failures onto plain errors and hides unauthorized sessions", () => {
  const stateDir = tempStateDir();
  return readHost({ stateDir, gitFailure: true, httpSession: null }, (host) =>
    Effect.gen(function* () {
      expect(yield* host.authenticateHttp({} as never)).toBeNull();
      const error = yield* host
        .createGitWorktree({ projectCwd: "/tmp/project", branch: "main" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("SAP ADE");
    }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.live("serves no SAP route when the flag is off", () => {
  const stateDir = tempStateDir();
  return serveRoutes(routesWith(stateDir, { sapAde: false }), (baseUrl) =>
    Effect.gen(function* () {
      expect(yield* fetchStatus(`${baseUrl}/api/sap-ade/health`)).toBe(404);
    }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.live("authenticates the SAP health route through the T3 host", () => {
  const stateDir = tempStateDir();
  return serveRoutes(routesWith(stateDir, { sapAde: true }), (baseUrl) =>
    Effect.gen(function* () {
      expect(yield* fetchStatus(`${baseUrl}/api/sap-ade/health`)).toBe(200);
    }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.live("opens /ws/sap-ade and pushes routed events", () => {
  const stateDir = tempStateDir();
  const goHost = writeMockSeamGoHost(stateDir);
  const routes = SapAdeHttp.makeSapAdeHttpLayer({
    goHost,
    wsPingIntervalMs: 60_000,
  }).pipe(
    Layer.provide(SapAde.hostServicesLayer),
    Layer.provide(hostDeps({ stateDir })),
    Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
  );
  return serveRoutes(routes, (baseUrl) =>
    Effect.gen(function* () {
      const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws/sap-ade`);
      const frames: Array<Record<string, unknown>> = [];
      const waiters: Array<(frame: Record<string, unknown>) => void> = [];
      socket.addEventListener("message", ({ data }) => {
        const frame = JSON.parse(String(data)) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) waiter(frame);
        else frames.push(frame);
      });
      const nextFrame = () =>
        Effect.promise(
          () =>
            new Promise<Record<string, unknown>>((resolve) => {
              const frame = frames.shift();
              if (frame) resolve(frame);
              else waiters.push(resolve);
            }),
        );
      expect((yield* nextFrame()).type).toBe("ready");
      yield* Effect.promise(() =>
        fetch(`${baseUrl}/api/sap-ade/rpc/sap.test.emitEvent`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            params: {
              topic: "sap.openLocalFile",
              payload: { workspaceId: "wt:seam", relativePath: "z.abap" },
            },
          }),
        }),
      );
      const event = yield* nextFrame();
      expect(event).toMatchObject({
        type: "event",
        topic: "sap.openLocalFile",
        payload: { relativePath: "z.abap" },
      });
      socket.close();
    }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.live("pins /mcp/sap-ade calls to live worktrees and rejects deleted threads", () => {
  const stateDir = tempStateDir();
  const now = DateTime.makeUnsafe(0);
  const thread = makeThread(ThreadId.make("mcp-thread"), now, { worktreePath: stateDir });
  const deleted = makeThread(ThreadId.make("mcp-deleted"), now, {
    worktreePath: "/missing",
    deletedAt: now,
  });
  const projectionStore = Layer.mock(ProjectionStore.ProjectionStoreV2)({
    findThread: (threadId) => {
      if (threadId === thread.id) return Effect.succeed(thread);
      if (threadId === deleted.id) return Effect.succeed(deleted);
      return Effect.succeed(null);
    },
  });
  const routes = routesWith(
    stateDir,
    {
      sapAde: true,
      threads: [thread, deleted],
      projects: [projectRow(stateDir)],
      tokenScopes: {
        "provider-token": mcpScope(thread.id),
        "provider-token-deleted": mcpScope(deleted.id),
      },
    },
    projectionStore,
  );
  const callMcp = (baseUrl: string, token: string) =>
    Effect.promise(async () => {
      const response = await fetch(`${baseUrl}/mcp/sap-ade`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        }),
      });
      return response.status;
    });
  return serveRoutes(routes, (baseUrl) =>
    Effect.gen(function* () {
      expect(yield* callMcp(baseUrl, "provider-token")).toBe(200);
      expect(yield* callMcp(baseUrl, "provider-token-deleted")).toBe(403);
    }),
  ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.live("injects the SAP MCP server once the adapter layer registers the bridge", () => {
  const stateDir = tempStateDir();
  const routes = routesWith(stateDir, { sapAde: true });
  return serveRoutes(routes, () =>
    Effect.sync(() => {
      const names = resolveAgentTools(settings, projectId).servers.map((server) => server.name);
      expect(names).toContain("sap-ade");
    }),
  ).pipe(
    Effect.ensuring(Effect.sync(() => SapAdeHttp.registerActiveSapAdeMcpBridge(undefined))),
    Effect.ensuring(cleanupStateDir(stateDir)),
  );
});

it.live(
  "serves sap.bindings.summary over HTTP and pushes sap.binding.changed on global /ws/sap-ade",
  () => {
    const stateDir = tempStateDir();
    const worktreeDir = NodePath.join(stateDir, "wt-orders");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const thread = makeThread(ThreadId.make("summary-thread"), now, { worktreePath: canonicalWt });

    const goHost = writeMockSeamGoHost(stateDir, {
      wsId,
      canonicalWt,
      bindingsSummary: {
        [canonicalWt]: {
          workspaceId: wsId,
          systemId: "S4D",
          client: "100",
          transports: [{ trkorr: "S4DK900111" }],
        },
      },
    });

    return Effect.gen(function* () {
      const eventsPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const routes = SapAdeHttp.makeSapAdeHttpLayer({
        goHost,
        wsPingIntervalMs: 60_000,
      }).pipe(
        Layer.provide(SapAde.hostServicesLayer),
        Layer.provide(
          hostDeps({
            stateDir,
            threads: [thread],
            projects: [projectRow(stateDir)],
            events: Stream.fromPubSub(eventsPubSub),
            httpSession: session([]),
          }),
        ),
        Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
      );

      yield* serveRoutes(routes, (baseUrl) =>
        Effect.gen(function* () {
          const res = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.bindings.summary`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ params: {} }),
            }),
          );
          expect(res.status).toBe(200);
          const body = (yield* Effect.promise(() => res.json())) as {
            ok: boolean;
            data: Record<
              string,
              { workspaceId: string; systemId: string; transports: Array<{ trkorr: string }> }
            >;
          };
          expect(body.ok).toBe(true);
          expect(body.data[canonicalWt]?.workspaceId).toBe(wsId);
          expect(body.data[canonicalWt]?.systemId).toBe("S4D");
          expect(body.data[canonicalWt]?.transports[0]?.trkorr).toBe("S4DK900111");
          expect(JSON.stringify(body.data)).not.toContain("internal.sap.local");

          const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws/sap-ade`);
          const frames: Array<Record<string, unknown>> = [];
          const waiters: Array<(frame: Record<string, unknown>) => void> = [];
          socket.addEventListener("message", ({ data }) => {
            const frame = JSON.parse(String(data)) as Record<string, unknown>;
            const waiter = waiters.shift();
            if (waiter) waiter(frame);
            else frames.push(frame);
          });
          const nextFrame = () =>
            Effect.promise(
              () =>
                new Promise<Record<string, unknown>>((resolve) => {
                  const frame = frames.shift();
                  if (frame) resolve(frame);
                  else waiters.push(resolve);
                }),
            );
          expect((yield* nextFrame()).type).toBe("ready");
          yield* PubSub.publish(eventsPubSub, threadEvent("thread.created", thread, now));
          const bindingEvent = yield* nextFrame();
          expect(bindingEvent).toMatchObject({
            type: "event",
            topic: "sap.binding.changed",
            payload: { workspaceId: wsId, worktreePath: canonicalWt, threadId: thread.id },
          });
          socket.close();
        }),
      );
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "wires Jira context/transport linking, serves sap.publications.history as read-only, and returns 404 for removed sap.taskClose.* RPCs",
  () => {
    const stateDir = tempStateDir();
    const worktreeDir = NodePath.join(stateDir, "wt-jira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const linkedIssue = {
      projectId,
      tracker: IssueTrackerKind.make("jira"),
      host: "jira.example.com",
      scope: "LT",
      key: "LT-1234",
      displayKey: "LT-1234",
      title: "Fix sales order pricing",
      url: "https://jira.example.com/browse/LT-1234",
      source: "manual" as const,
      linkedAt: DateTime.formatIso(now),
    };
    const thread = makeThread(ThreadId.make("jira-thread"), now, {
      worktreePath: canonicalWt,
      issues: [linkedIssue],
    });

    const linkedCalls: Array<{ threadId: string; key: string; source: string }> = [];

    const goHost = writeMockSeamGoHost(stateDir, {
      wsId,
      canonicalWt,
    });

    const jiraServices = Layer.mergeAll(
      Layer.mock(IssueService.IssueService)({
        projectScope: (_projectId, select) =>
          Effect.succeed({
            projectId,
            tracker: IssueTrackerKind.make("jira"),
            host: "jira.example.com",
            scope: select?.key?.split("-")[0] ?? "LT",
          }),
        linkMetadata: (ref) =>
          Effect.succeed({
            displayKey: ref.key,
            title: `Issue ${ref.key}`,
            url: `https://jira.example.com/browse/${ref.key}`,
          }),
      }),
      Layer.mock(ThreadIssueService.ThreadIssueService)({
        link: (input) =>
          Effect.sync(() => {
            linkedCalls.push({
              threadId: input.threadId,
              key: input.ref.key,
              source: input.source,
            });
            return { alreadyLinked: false };
          }),
      }),
      Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
        list: () =>
          Effect.succeed(
            new Map([
              [
                projectId,
                {
                  tracker: IssueTrackerKind.make("jira"),
                  scope: "LT",
                  additionalScopes: [],
                },
              ],
            ]),
          ),
      }),
    );

    const routes = SapAdeHttp.makeSapAdeHttpLayer({
      goHost,
      wsPingIntervalMs: 60_000,
    }).pipe(
      Layer.provide(SapAde.hostServicesLayer),
      Layer.provide(
        Layer.mergeAll(
          hostDeps({
            stateDir,
            threads: [thread],
            projects: [projectRow(stateDir)],
          }),
          jiraServices,
        ),
      ),
      Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
    );

    const postRpc = (baseUrl: string, method: string, body: Record<string, unknown>) =>
      Effect.promise(async () => {
        const res = await fetch(`${baseUrl}/api/sap-ade/rpc/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: (await res.json()) as Record<string, unknown> };
      });

    return serveRoutes(routes, (baseUrl) =>
      Effect.gen(function* () {
        const ctx = yield* postRpc(baseUrl, "sap.context", {
          params: { workspaceId: wsId },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(ctx.status).toBe(200);
        expect(ctx.json).toMatchObject({
          ok: true,
          data: {
            issues: [{ tracker: "jira", displayKey: "LT-1234" }],
            workspace: { issues: [{ tracker: "jira", displayKey: "LT-1234" }] },
          },
        });

        const bind = yield* postRpc(baseUrl, "sap.bindTransport", {
          params: { workspaceId: wsId, number: "S4DK900555" },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(bind.status).toBe(200);
        expect(linkedCalls).toContainEqual({
          threadId: thread.id,
          key: "LT-5678",
          source: "manual",
        });

        const history = yield* postRpc(baseUrl, "sap.publications.history", {
          params: { workspaceId: wsId },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(history.status).toBe(200);
        expect(history.json).toMatchObject({
          ok: true,
          data: {
            workspaceId: wsId,
            summary: { publishedCount: 1 },
          },
        });

        for (const removedMethod of [
          "sap.taskClose.prepare",
          "sap.taskClose.confirm",
          "sap.taskClose.list",
          "sap.taskClose.get",
          "sap.taskClose.postToJira",
        ]) {
          const res = yield* postRpc(baseUrl, removedMethod, {
            params: { workspaceId: wsId },
          });
          expect(res.status).toBe(404);
        }
      }),
    ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "allows read-only sessions to read sap.publications.history and degrades bindTransport gracefully when Jira is absent",
  () => {
    const stateDir = tempStateDir();
    const worktreeDir = NodePath.join(stateDir, "wt-nojira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const thread = makeThread(ThreadId.make("nojira-thread"), now, { worktreePath: canonicalWt });

    const goHost = writeMockSeamGoHost(stateDir, { wsId, canonicalWt });

    const readOnlyRoutes = SapAdeHttp.makeSapAdeHttpLayer({
      goHost,
      wsPingIntervalMs: 60_000,
    }).pipe(
      Layer.provide(SapAde.hostServicesLayer),
      Layer.provide(
        hostDeps({
          stateDir,
          threads: [thread],
          projects: [projectRow(stateDir)],
          httpSession: session([]),
        }),
      ),
      Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
    );

    const operateNoJiraRoutes = SapAdeHttp.makeSapAdeHttpLayer({
      goHost,
      wsPingIntervalMs: 60_000,
    }).pipe(
      Layer.provide(SapAde.hostServicesLayer),
      Layer.provide(
        hostDeps({
          stateDir,
          threads: [thread],
          projects: [projectRow(stateDir)],
        }),
      ),
      Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
    );

    return Effect.gen(function* () {
      yield* serveRoutes(readOnlyRoutes, (baseUrl) =>
        Effect.gen(function* () {
          const historyRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.publications.history`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ params: { workspaceId: wsId } }),
            }),
          );
          expect(historyRes.status).toBe(200);

          const removedRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.taskClose.postToJira`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: {
                  workspaceId: wsId,
                  jiraKey: "LT-9999",
                  markdown: "Done",
                  confirmed: true,
                },
              }),
            }),
          );
          expect(removedRes.status).toBe(404);
        }),
      );

      yield* serveRoutes(operateNoJiraRoutes, (baseUrl) =>
        Effect.gen(function* () {
          const bindRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.bindTransport`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: { workspaceId: wsId, number: "S4DK900999" },
                caller: {
                  surface: "panel",
                  contributionId: "sap",
                  workspaceId: wsId,
                  threadId: thread.id,
                },
              }),
            }),
          );
          expect(bindRes.status).toBe(200);
          const bindJson = (yield* Effect.promise(() => bindRes.json())) as { ok: boolean };
          expect(bindJson.ok).toBe(true);
        }),
      );
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "auto-attaches new worktree threads from Orchestrator domain events, materializes takt-worktree skill, and broadcasts sap.binding.changed",
  () => {
    const stateDir = tempStateDir();
    const repoDir = NodePath.join(stateDir, "repo");
    const worktreeDir = NodePath.join(stateDir, "wt-seam-auto");
    NodeFS.mkdirSync(repoDir, { recursive: true });
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const createdThread = makeThread(ThreadId.make("auto-attach-thread"), now, {
      worktreePath: canonicalWt,
    });
    const threads: Array<OrchestrationV2AppThread> = [];

    return Effect.gen(function* () {
      const eventPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const goHost = writeMockSeamGoHost(stateDir, { wsId, canonicalWt });

      const routes = SapAdeHttp.makeSapAdeHttpLayer({
        goHost,
        wsPingIntervalMs: 60_000,
      }).pipe(
        Layer.provide(SapAde.hostServicesLayer),
        Layer.provide(
          hostDeps({
            stateDir,
            threads,
            projects: [projectRow(repoDir)],
            events: Stream.fromPubSub(eventPubSub),
          }),
        ),
        Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
      );

      yield* serveRoutes(routes, (baseUrl) =>
        Effect.gen(function* () {
          const setRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.projectSettings.set`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: {
                  projectId,
                  workspaceRoot: repoDir,
                  isSapRepository: true,
                  defaultProfileId: "prof-s4d-100",
                  autoAttachWorktrees: true,
                },
              }),
            }),
          );
          expect(setRes.status).toBe(200);

          const wsUrl = `${baseUrl.replace(/^http/i, "ws")}/ws/sap-ade`;
          const socket = new WebSocket(wsUrl);
          const frames: Array<Record<string, unknown>> = [];
          const waiters: Array<(frame: Record<string, unknown>) => void> = [];
          socket.addEventListener("message", (event) => {
            const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
            const waiter = waiters.shift();
            if (waiter === undefined) frames.push(frame);
            else waiter(frame);
          });
          const nextFrame = () => {
            const frame = frames.shift();
            if (frame !== undefined) return Promise.resolve(frame);
            return new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
          };
          const opened = Promise.withResolvers<void>();
          socket.addEventListener("open", () => opened.resolve());
          socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed")));

          yield* Effect.promise(() => opened.promise).pipe(
            Effect.timeout("5 seconds"),
            Effect.orDie,
          );
          expect(
            (yield* Effect.promise(nextFrame).pipe(Effect.timeout("5 seconds"), Effect.orDie)).type,
          ).toBe("ready");

          threads.push(createdThread);
          yield* PubSub.publish(eventPubSub, threadEvent("thread.created", createdThread, now));

          let autoAttachedEvent: Record<string, unknown> | undefined;
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const frame = yield* Effect.promise(nextFrame).pipe(
              Effect.timeout("5 seconds"),
              Effect.orDie,
            );
            if (
              frame.type === "event" &&
              frame.topic === "sap.binding.changed" &&
              (frame.payload as Record<string, unknown>)?.autoAttached === true
            ) {
              autoAttachedEvent = frame;
              break;
            }
          }

          expect(autoAttachedEvent).toMatchObject({
            type: "event",
            topic: "sap.binding.changed",
            payload: {
              workspaceId: wsId,
              worktreePath: canonicalWt,
              threadId: createdThread.id,
              profileId: "prof-s4d-100",
              autoAttached: true,
            },
          });
          const callsRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.test.attachCalls`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ params: {} }),
            }),
          );
          const callsBody = (yield* Effect.promise(() => callsRes.json())) as {
            ok: boolean;
            data: Array<{ workspaceId: string; profileId: string }>;
          };
          expect(callsBody).toEqual({
            ok: true,
            data: [{ workspaceId: wsId, profileId: "prof-s4d-100" }],
          });
          const skillPath = NodePath.join(
            canonicalWt,
            ".agents",
            "skills",
            "takt-worktree",
            "SKILL.md",
          );
          const abapSkillPath = NodePath.join(
            canonicalWt,
            ".agents",
            "skills",
            "takt-abap-coding",
            "SKILL.md",
          );
          expect(NodeFS.existsSync(skillPath)).toBe(true);
          expect(NodeFS.existsSync(abapSkillPath)).toBe(true);

          socket.close();
        }),
      );
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "syncs sap-transport issues bidirectionally with SAP ADE (SAP->Issue via RPC & MCP, Issue->SAP for D only, skips R, idempotent, coexists with Jira/GitHub)",
  () => {
    const stateDir = tempStateDir();
    const repoDir = NodePath.join(stateDir, "repo-sync");
    const worktreeDir = NodePath.join(stateDir, "wt-sync");
    NodeFS.mkdirSync(repoDir, { recursive: true });
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const thread = makeThread(ThreadId.make("sap-sync-thread"), now, {
      worktreePath: canonicalWt,
    });
    const threads: Array<OrchestrationV2AppThread> = [thread];

    const scriptPath = NodePath.join(
      stateDir,
      `mock-transport-sync-${NodeCrypto.randomUUID().slice(0, 8)}.mjs`,
    );
    const scriptSource = `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const wsId = ${JSON.stringify(wsId)};
const canonicalWt = ${JSON.stringify(canonicalWt)};
const state = {
  attached: false,
  profileId: null,
  transports: [],
  attachCalls: [],
  bindCalls: [],
  getCalls: [],
};
const manifest = [
  { method: "sap.context", access: "read-only", stateful: false },
  { method: "sap.bindings.summary", access: "read-only", stateful: false },
  { method: "sap.attach", access: "operate", stateful: false },
  { method: "sap.bindTransport", access: "operate", stateful: false },
  { method: "sap.createTransport", access: "operate", stateful: false },
  { method: "sap.operations.confirm", access: "operate", stateful: true },
  { method: "sap.publish.submit", access: "operate", stateful: true },
  { method: "sap.transports.trackerScopes", access: "read-only", stateful: false },
  { method: "sap.transports.trackerList", access: "read-only", stateful: false },
  { method: "sap.transports.trackerGet", access: "read-only", stateful: false },
  { method: "sap.transports.trackerCreate", access: "operate", stateful: false },
  { method: "sap.test.state", access: "read-only", stateful: false },
];
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "1.0",
        coreVersion: "0.10.0-sync-test",
        rpcManifest: manifest,
        mcpTools: [{ name: "sap_bind_transport", description: "Binds a transport" }],
      },
    });
    return;
  }
  if (msg.method === "settings.getAll") {
    send({ jsonrpc: "2.0", id: msg.id, result: { agentMcp: true, mcpRoleProfile: "full" } });
    return;
  }
  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    process.exit(0);
    return;
  }
  if (msg.method === "rpc.call") {
    const method = msg.params?.method;
    const params = msg.params?.params ?? {};
    if (method === "sap.test.state") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: state } });
      return;
    }
    if (method === "sap.transports.trackerScopes") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            configured: true,
            scopes: [
              {
                scope: "erp-dev-100",
                profileId: "prof-erp-dev-100",
                system: "erp-dev-100",
                client: "100",
                label: "ERP DEV (100)",
                user: "GSHULGA",
                env: "DEV",
                writable: true,
              },
            ],
          },
        },
      });
      return;
    }
    if (method === "sap.transports.trackerList") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            viewer: "GSHULGA",
            items: [
              {
                key: "RD0K9A4WTT",
                title: "Pricing order enhancement",
                status: "D",
                requestType: "K",
                requestTypeLabel: "Workbench",
                owner: "GSHULGA",
                targetSystem: "TEST",
                updatedAt: "2026-10-12T10:00:00Z",
                createdAt: "2026-10-10T10:00:00Z",
                taskCount: 1,
                objectCount: 2,
              },
            ],
            nextCursor: null,
          },
        },
      });
      return;
    }
    if (method === "sap.transports.trackerGet") {
      const key = String(params.key ?? "").toUpperCase();
      state.getCalls.push(key);
      if (key === "RD0K9A4WTT") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            ok: true,
            data: {
              viewer: "GSHULGA",
              writable: true,
              key: "RD0K9A4WTT",
              title: "Pricing order enhancement",
              status: "D",
              requestType: "K",
              requestTypeLabel: "Workbench",
              owner: "GSHULGA",
              targetSystem: "TEST",
              updatedAt: "2026-10-12T10:00:00Z",
              createdAt: "2026-10-10T10:00:00Z",
              tasks: [],
              objects: [],
              importHistory: null,
            },
          },
        });
        return;
      }
      if (key === "RD0K9A000R") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            ok: true,
            data: {
              viewer: "GSHULGA",
              writable: false,
              key: "RD0K9A000R",
              title: "Released transport reference",
              status: "R",
              requestType: "K",
              requestTypeLabel: "Workbench",
              owner: "GSHULGA",
              targetSystem: "PRD",
              updatedAt: "2026-10-01T10:00:00Z",
              createdAt: "2026-09-20T10:00:00Z",
              tasks: [],
              objects: [],
              importHistory: null,
            },
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: false, code: "not_found", error: "Not found" } });
      return;
    }
    if (method === "sap.bindings.summary") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: state.attached
            ? {
                [canonicalWt]: {
                  workspaceId: wsId,
                  profileId: state.profileId,
                  systemId: "erp-dev-100",
                },
              }
            : {},
        },
      });
      return;
    }
    if (method === "sap.context") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            workspace: { id: wsId, kind: "worktree", path: canonicalWt, name: "Sync WT" },
            ...(state.attached
              ? { profile: { id: state.profileId, system: "erp-dev-100", client: "100" } }
              : {}),
            transports: state.transports,
          },
        },
      });
      return;
    }
    if (method === "sap.attach") {
      state.attached = true;
      state.profileId = params.profileId;
      state.attachCalls.push(params.profileId);
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { workspaceId: wsId, profile: { id: params.profileId, system: "erp-dev-100" } } } });
      return;
    }
    if (method === "sap.bindTransport") {
      const tr = String(params.number ?? "").toUpperCase();
      if (!state.transports.includes(tr)) state.transports.push(tr);
      state.bindCalls.push(tr);
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { number: tr, text: "Bound " + tr, status: "D", profile: { system: "erp-dev-100" } } } });
      return;
    }
    if (method === "sap.operations.confirm") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { state: "confirmed", createdTransport: "RD0K9B0001", text: "Batch transport", profile: { system: "erp-dev-100" } } } });
      return;
    }
    if (method === "sap.publish.submit") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { state: "confirmed", transport: "RD0K9B0002", profile: { system: "erp-dev-100" } } } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: false, code: "not_found", error: "Unknown" } });
    return;
  }
  if (msg.method === "mcp.request") {
    const inner = msg.params?.message ?? {};
    if (inner.method === "tools/call" && inner.params?.name === "sap_bind_transport") {
      const tr = String(inner.params?.arguments?.number ?? "RD0K9C0003").toUpperCase();
      if (!state.transports.includes(tr)) state.transports.push(tr);
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          response: {
            jsonrpc: "2.0",
            id: inner.id,
            result: {
              structuredContent: { number: tr, text: "MCP bound transport" },
              content: [{ type: "text", text: JSON.stringify({ number: tr, text: "MCP bound transport" }) }],
            },
          },
        },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, result: {} } } });
  }
});
`;
    NodeFS.writeFileSync(scriptPath, scriptSource, "utf8");
    const goHost: SapAdeHttp.SapAdeGoHostLaunchOverride = {
      executable: process.execPath,
      args: [scriptPath],
      initializeTimeoutMs: 5_000,
      requestTimeoutMs: 5_000,
      shutdownGraceMs: 1_000,
    };

    const linkedIssues: Array<{
      readonly threadId: ThreadId;
      readonly tracker: string;
      readonly host: string;
      readonly scope: string;
      readonly key: string;
      readonly title: string;
      readonly url: string;
    }> = [];

    return Effect.gen(function* () {
      const eventPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const subscribed = yield* Deferred.make<void>();
      const events = Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(eventPubSub);
          yield* Deferred.succeed(subscribed, undefined);
          return Stream.fromSubscription(subscription);
        }),
      );
      const threadIssueLayer = Layer.mock(ThreadIssueService.ThreadIssueService)({
        link: (input) =>
          Effect.sync(() => {
            const exists = linkedIssues.some(
              (entry) =>
                entry.threadId === input.threadId &&
                entry.tracker === input.ref.tracker &&
                entry.scope === input.ref.scope &&
                entry.key === input.ref.key,
            );
            if (exists) return { alreadyLinked: true };
            linkedIssues.push({
              threadId: input.threadId,
              tracker: input.ref.tracker,
              host: input.ref.host,
              scope: input.ref.scope,
              key: input.ref.key,
              title: input.title,
              url: input.url,
            });
            return { alreadyLinked: false };
          }),
        linkedThreads: (key) =>
          Effect.succeed({
            threads: linkedIssues
              .filter(
                (entry) =>
                  entry.tracker === key.tracker &&
                  entry.scope === key.scope &&
                  entry.key === key.key,
              )
              .map((entry) => ({
                id: entry.threadId,
                projectId,
                title: thread.title,
                archivedAt: null,
                settled: false,
              })),
          }),
      });

      const routes = SapAdeHttp.makeSapAdeHttpLayer({
        goHost,
        wsPingIntervalMs: 60_000,
      }).pipe(
        Layer.provide(SapAde.hostServicesLayer),
        Layer.provide(
          Layer.mergeAll(
            hostDeps({
              stateDir,
              threads,
              projects: [projectRow(repoDir)],
              events,
              tokenScopes: { "mcp-token-sync": mcpScope(thread.id) },
            }),
            threadIssueLayer,
          ),
        ),
        Layer.provide(FeatureFlags.layerTest({ sapAde: true })),
      );

      yield* serveRoutes(routes, (baseUrl) =>
        Effect.gen(function* () {
          const postRpc = (method: string, body: Record<string, unknown>) =>
            Effect.promise(async () => {
              const res = await fetch(`${baseUrl}/api/sap-ade/rpc/${method}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              });
              return {
                status: res.status,
                json: (await res.json()) as { ok: boolean; data?: unknown },
              };
            });

          const fetchMockState = async () => {
            const res = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.test.state`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ params: {} }),
            });
            const body = (await res.json()) as {
              ok: boolean;
              data: {
                attached: boolean;
                profileId: string | null;
                transports: Array<string>;
                attachCalls: Array<string>;
                bindCalls: Array<string>;
                getCalls: Array<string>;
              };
            };
            return body.data;
          };

          // 1. Issue -> SAP ADE for open transport D attaches profile & binds transport.
          yield* Deferred.await(subscribed);
          const openIssue = {
            projectId,
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "erp-dev-100",
            key: "RD0K9A4WTT",
            displayKey: "RD0K9A4WTT",
            title: "Pricing order enhancement",
            url: "https://sap-transport.local/transport/erp-dev-100/RD0K9A4WTT",
            source: "manual" as const,
            linkedAt: DateTime.formatIso(now),
          };
          const updatedWithOpen = { ...thread, issues: [openIssue] };
          threads[0] = updatedWithOpen;
          yield* PubSub.publish(
            eventPubSub,
            threadEvent("thread.issue-synced", updatedWithOpen, now),
          );

          yield* Effect.promise(() =>
            expect.poll(async () => (await fetchMockState()).bindCalls).toEqual(["RD0K9A4WTT"]),
          );
          let synced = yield* Effect.promise(fetchMockState);
          expect(synced.attached).toBe(true);
          expect(synced.profileId).toBe("prof-erp-dev-100");
          expect(synced.attachCalls).toEqual(["prof-erp-dev-100"]);
          expect(synced.bindCalls).toEqual(["RD0K9A4WTT"]);

          // 2. Repeated thread.issue-synced for already-bound transport is strictly idempotent.
          const getCallsBeforeRepeat = synced.getCalls.length;
          yield* PubSub.publish(
            eventPubSub,
            threadEvent("thread.issue-synced", updatedWithOpen, now),
          );
          yield* Effect.promise(() =>
            expect
              .poll(async () => (await fetchMockState()).getCalls.length)
              .toBeGreaterThan(getCallsBeforeRepeat),
          );
          synced = yield* Effect.promise(fetchMockState);
          expect(synced.attachCalls).toEqual(["prof-erp-dev-100"]);
          expect(synced.bindCalls).toEqual(["RD0K9A4WTT"]);

          // 3. Issue -> SAP ADE for released transport R stays reference-only and does NOT bind.
          const releasedIssue = {
            projectId,
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "erp-dev-100",
            key: "RD0K9A000R",
            displayKey: "RD0K9A000R",
            title: "Released transport reference",
            url: "https://sap-transport.local/transport/erp-dev-100/RD0K9A000R",
            source: "manual" as const,
            linkedAt: DateTime.formatIso(now),
          };
          const updatedWithReleased = { ...thread, issues: [openIssue, releasedIssue] };
          threads[0] = updatedWithReleased;
          yield* PubSub.publish(
            eventPubSub,
            threadEvent("thread.issue-synced", updatedWithReleased, now),
          );
          yield* Effect.promise(() =>
            expect.poll(async () => (await fetchMockState()).getCalls).toContain("RD0K9A000R"),
          );
          synced = yield* Effect.promise(fetchMockState);
          expect(synced.getCalls).toContain("RD0K9A000R");
          expect(synced.transports).toEqual(["RD0K9A4WTT"]);
          expect(synced.bindCalls).toEqual(["RD0K9A4WTT"]);

          // 4. SAP ADE -> Issue via sap.bindTransport, sap.operations.confirm, sap.publish.submit, and MCP sap_bind_transport.
          yield* postRpc("sap.bindTransport", {
            params: { workspaceId: wsId, number: "RD0K9B0000" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: wsId,
              threadId: thread.id,
            },
          });
          yield* postRpc("sap.operations.confirm", {
            params: { workspaceId: wsId, planId: "plan-1" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: wsId,
              threadId: thread.id,
            },
          });
          yield* postRpc("sap.publish.submit", {
            params: { workspaceId: wsId, previewId: "prev-1" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: wsId,
              threadId: thread.id,
            },
          });
          const mcpRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/mcp/sap-ade`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: "Bearer mcp-token-sync",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "sap_bind_transport", arguments: { number: "RD0K9C0003" } },
              }),
            }),
          );
          expect(mcpRes.status).toBe(200);

          expect(
            linkedIssues.map((entry) => `${entry.tracker}:${entry.scope}:${entry.key}`),
          ).toEqual([
            "sap-transport:erp-dev-100:RD0K9B0000",
            "sap-transport:erp-dev-100:RD0K9B0001",
            "sap-transport:erp-dev-100:RD0K9B0002",
            "sap-transport:erp-dev-100:RD0K9C0003",
          ]);
          const linked = yield* ThreadIssueService.ThreadIssueService.pipe(
            Effect.flatMap((svc) =>
              svc.linkedThreads({
                tracker: SAP_TRANSPORT_TRACKER_KIND,
                host: SAP_TRANSPORT_TRACKER_HOST,
                scope: "erp-dev-100",
                key: "RD0K9C0003",
              }),
            ),
            Effect.provide(threadIssueLayer),
            Effect.orDie,
          );
          expect(linked.threads).toEqual([expect.objectContaining({ id: thread.id, projectId })]);

          // 5. IssueService.list shows sap-transport alongside Jira and GitHub without displacing Jira.
          const sapTrackerApi = yield* SapTransportDriver.make;
          const jiraKind = IssueTrackerKind.make("jira");
          const githubKind = IssueTrackerKind.make("github");
          const fakeJira = {
            kind: jiraKind,
            capabilities: {
              create: true,
              edit: true,
              comment: true,
              labels: true,
              assignees: true,
              reactions: false,
              templates: false,
              linkedPullRequests: false,
              events: false,
              search: true,
            },
            standalone: {
              tracker: jiraKind,
              displayName: "Jira",
              host: "atlassian.net",
              scopeNoun: "project",
              credential: { label: "API token", helpUrl: null },
            },
            parseIssueUrl: () => null,
            probeCredential: () => Effect.succeed({ account: "jira-user", scopes: [] }),
            getViewer: () => Effect.succeed("jira-user"),
            listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
            getIssue: () => Effect.die("unused"),
            getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          } as unknown as StandaloneIssueTrackerApi;
          const fakeGithub = {
            kind: githubKind,
            capabilities: fakeJira.capabilities,
            getViewer: () => Effect.succeed("gh-user"),
            listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
            getIssue: () => Effect.die("unused"),
            getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          } as unknown as IssueTrackerApi;
          const shell: OrchestrationProjectShell = {
            id: projectId,
            title: "Seam project",
            workspaceRoot: repoDir,
            repositoryIdentity: {
              canonicalKey: normalizeGitRemoteUrl("https://github.com/acme/sap.git"),
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: "https://github.com/acme/sap.git",
              },
              provider: SourceControlProviderKind.make("github"),
              displayName: "acme/sap",
            },
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-07-01T00:00:00Z",
            updatedAt: "2026-07-01T00:00:00Z",
          };
          const issueService = yield* IssueService.IssueService.pipe(
            Effect.provide(
              IssueService.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                      list: () =>
                        Effect.succeed(new Map([[projectId, { tracker: jiraKind, scope: "LT" }]])),
                    }),
                    Layer.succeed(
                      IssueTrackerRegistry.IssueTrackerRegistry,
                      IssueTrackerRegistry.fromTrackers([fakeJira, fakeGithub, sapTrackerApi]),
                    ),
                    Layer.mock(ProjectService.ProjectService)({
                      listShells: () => Effect.succeed([shell]),
                      getShell: () => Effect.succeedSome(shell),
                    }),
                    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
                      resolve: () => Effect.succeed(null),
                    }),
                  ),
                ),
              ),
            ),
          );
          const listed = yield* issueService.list({ state: "all" }).pipe(Effect.orDie);
          expect(listed.trackers.map((t) => t.tracker).sort()).toEqual([
            "github",
            "jira",
            "sap-transport",
          ]);
          expect(listed.entries).toContainEqual(
            expect.objectContaining({
              tracker: "sap-transport",
              scope: "erp-dev-100",
              key: "RD0K9A4WTT",
            }),
          );
        }),
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          registerActiveSapTransportTrackerBridge(null);
        }).pipe(Effect.andThen(cleanupStateDir(stateDir))),
      ),
    );
  },
);

it.effect(
  "auto-groups threads on thread.issue-synced (CTS fallback -> Jira upgrade, cross-project reuse, manual group preservation, and disabled no-op)",
  () => {
    const stateDir = tempStateDir();
    return Effect.gen(function* () {
      const now = yield* DateTime.now;
      const erpThreadId = ThreadId.make("thread-erp-auto");
      const ewmThreadId = ThreadId.make("thread-ewm-auto");
      const manualThreadId = ThreadId.make("thread-manual-auto");
      const ewmProjectId = ProjectId.make("sap-ade-ewm");

      const ctsIssue = {
        projectId,
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "erp-dev-100",
        key: "ED1K900123",
        displayKey: "ED1K900123",
        title: "Pricing hotfix",
        url: "https://sap-transport.local/transport/erp-dev-100/ED1K900123",
        source: "manual" as const,
        linkedAt: DateTime.formatIso(now),
      };
      const jiraIssue = {
        projectId,
        tracker: IssueTrackerKind.make("jira"),
        host: "jira.local",
        scope: "LT",
        key: "LT-1234",
        displayKey: "LT-1234",
        title: "Order Pricing Engine",
        url: "https://jira.local/browse/LT-1234",
        source: "manual" as const,
        linkedAt: DateTime.formatIso(now),
      };

      // 1. Disabled setting -> quiet no-op.
      const disabledDispatches: Array<unknown> = [];
      const threadWithCts = makeThread(erpThreadId, now, { issues: [ctsIssue] });
      const disabledDone = Promise.withResolvers<void>();
      yield* readHost(
        {
          stateDir,
          threadGroupsEnabled: false,
          threads: [threadWithCts],
          events: Stream.make(threadEvent("thread.issue-synced", threadWithCts, now)),
          onDispatch: (command) => {
            disabledDispatches.push(command);
          },
        },
        (host) =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* host.subscribeWorkspaceEvents(() => {
                disabledDone.resolve();
              });
              yield* Effect.promise(() => disabledDone.promise);
            }),
          ),
      );
      expect(disabledDispatches).toEqual([]);

      // 2. Enabled: CTS fallback -> Jira upgrade -> EWM cross-project reuse -> manual group untouched.
      const dispatched: Array<Record<string, unknown>> = [];
      const liveThreads = new Map<ThreadId, OrchestrationV2AppThread>([
        [erpThreadId, makeThread(erpThreadId, now, { issues: [ctsIssue] })],
        [
          ewmThreadId,
          makeThread(ewmThreadId, now, { projectId: ewmProjectId, issues: [jiraIssue] }),
        ],
        [
          manualThreadId,
          makeThread(manualThreadId, now, {
            group: { id: "user-manual-group", name: "User Group" },
            issues: [jiraIssue],
          }),
        ],
      ]);

      const queue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const deps = Layer.mergeAll(
        hostDeps({ stateDir, threadGroupsEnabled: true }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: (id) => Effect.succeed(liveThreads.get(id) ?? null),
          getShellSnapshot: () => Effect.succeed(snapshotWith([...liveThreads.values()])),
          listActiveThreads: () => Effect.succeed([]),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromQueue(queue),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command as unknown as Record<string, unknown>);
              if (command.type === "thread.group.set") {
                const current = liveThreads.get(command.threadId);
                if (current !== undefined) {
                  liveThreads.set(command.threadId, {
                    ...current,
                    group: command.group,
                  });
                }
              }
              return { sequence: dispatched.length };
            }) as unknown as ReturnType<Orchestrator.OrchestratorV2["Service"]["dispatch"]>,
        }),
      );

      yield* Effect.gen(function* () {
        const host = yield* SapAdeHttp.SapAdeHostServices;
        let seenEvents = 0;
        const waitForCount = (target: number) => {
          const waiter = Promise.withResolvers<void>();
          return { waiter, target };
        };
        let activeWaiter: { waiter: PromiseWithResolvers<void>; target: number } | null = null;
        yield* host.subscribeWorkspaceEvents(() => {
          seenEvents += 1;
          if (activeWaiter !== null && seenEvents >= activeWaiter.target) {
            activeWaiter.waiter.resolve();
            activeWaiter = null;
          }
        });

        // Step A: CTS only -> sap-ade_cts_ED1K900123
        activeWaiter = waitForCount(1);
        yield* Queue.offer(
          queue,
          threadEvent("thread.issue-synced", liveThreads.get(erpThreadId)!, now),
        );
        yield* Effect.promise(() => activeWaiter!.waiter.promise);

        // Step B: Jira linked to ERP thread -> upgrades cts -> jira with expectedGroup
        liveThreads.set(erpThreadId, {
          ...liveThreads.get(erpThreadId)!,
          issues: [ctsIssue, jiraIssue],
        });
        activeWaiter = waitForCount(2);
        yield* Queue.offer(
          queue,
          threadEvent("thread.issue-synced", liveThreads.get(erpThreadId)!, now),
        );
        yield* Effect.promise(() => activeWaiter!.waiter.promise);

        // Step C: EWM thread (different project) with same LT-1234 joins same group id & name
        activeWaiter = waitForCount(3);
        yield* Queue.offer(
          queue,
          threadEvent("thread.issue-synced", liveThreads.get(ewmThreadId)!, now),
        );
        yield* Effect.promise(() => activeWaiter!.waiter.promise);

        // Step D: Manual group thread with LT-1234 is never overwritten
        activeWaiter = waitForCount(4);
        yield* Queue.offer(
          queue,
          threadEvent("thread.issue-synced", liveThreads.get(manualThreadId)!, now),
        );
        yield* Effect.promise(() => activeWaiter!.waiter.promise);
      }).pipe(Effect.scoped, Effect.provide(SapAde.hostServicesLayer.pipe(Layer.provide(deps))));

      expect(dispatched).toEqual([
        {
          type: "thread.group.set",
          commandId: `sap-ade-auto-group:${erpThreadId}:sap-ade_cts_ED1K900123`,
          threadId: erpThreadId,
          group: { id: "sap-ade_cts_ED1K900123", name: "ED1K900123 · Pricing hotfix" },
          expectedGroup: null,
        },
        {
          type: "thread.group.set",
          commandId: `sap-ade-auto-group:${erpThreadId}:sap-ade_jira_LT-1234`,
          threadId: erpThreadId,
          group: { id: "sap-ade_jira_LT-1234", name: "LT-1234 · Order Pricing Engine" },
          expectedGroup: { id: "sap-ade_cts_ED1K900123", name: "ED1K900123 · Pricing hotfix" },
        },
        {
          type: "thread.group.set",
          commandId: `sap-ade-auto-group:${ewmThreadId}:sap-ade_jira_LT-1234`,
          threadId: ewmThreadId,
          group: { id: "sap-ade_jira_LT-1234", name: "LT-1234 · Order Pricing Engine" },
          expectedGroup: null,
        },
      ]);
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.effect("triggers auto-grouping from linkSapTransportIssue and linkTransportJiraIssue", () => {
  const stateDir = tempStateDir();
  return Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread-link-auto");
    const liveThread: { current: OrchestrationV2AppThread } = {
      current: makeThread(threadId, now, { issues: [] }),
    };
    const dispatched: Array<Record<string, unknown>> = [];

    const deps = Layer.mergeAll(
      hostDeps({ stateDir, threadGroupsEnabled: true }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: (id) => Effect.succeed(id === threadId ? liveThread.current : null),
        getShellSnapshot: () => Effect.succeed(snapshotWith([liveThread.current])),
        listActiveThreads: () => Effect.succeed([]),
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents: Stream.empty,
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command as unknown as Record<string, unknown>);
            if (command.type === "thread.group.set") {
              liveThread.current = { ...liveThread.current, group: command.group };
            }
            return { sequence: dispatched.length };
          }) as unknown as ReturnType<Orchestrator.OrchestratorV2["Service"]["dispatch"]>,
      }),
      Layer.mock(IssueService.IssueService)({
        projectScope: () =>
          Effect.succeed({
            projectId,
            tracker: IssueTrackerKind.make("jira"),
            host: "jira.local",
            scope: "LT",
          }),
        linkMetadata: () =>
          Effect.succeed({
            url: "https://jira.local/browse/LT-5678",
            displayKey: "LT-5678",
            title: "Pricing hotfix",
          }),
      }),
      Layer.mock(ThreadIssueService.ThreadIssueService)({
        link: (input) =>
          Effect.sync(() => {
            liveThread.current = {
              ...liveThread.current,
              issues: [
                ...(liveThread.current.issues ?? []),
                {
                  projectId: input.ref.projectId,
                  tracker: input.ref.tracker,
                  host: input.ref.host,
                  scope: input.ref.scope,
                  key: input.ref.key,
                  displayKey: input.displayKey,
                  title: input.title,
                  url: input.url,
                  source: input.source,
                  linkedAt: DateTime.formatIso(now),
                },
              ],
            };
            return { linked: true };
          }) as unknown as ReturnType<ThreadIssueService.ThreadIssueService["Service"]["link"]>,
      }),
    );

    yield* Effect.gen(function* () {
      const host = yield* SapAdeHttp.SapAdeHostServices;
      yield* host.linkSapTransportIssue!({
        threadId,
        scope: "s4d",
        transportNumber: "S4DK900555",
        transportText: "LT-5678 Pricing hotfix",
      });
      yield* host.linkTransportJiraIssue!({
        threadId,
        transportNumber: "S4DK900555",
        transportText: "LT-5678 Pricing hotfix",
      });
    }).pipe(Effect.provide(SapAde.hostServicesLayer.pipe(Layer.provide(deps))));

    expect(dispatched).toEqual([
      {
        type: "thread.group.set",
        commandId: `sap-ade-auto-group:${threadId}:sap-ade_cts_S4DK900555`,
        threadId,
        group: { id: "sap-ade_cts_S4DK900555", name: "S4DK900555 · LT-5678 Pricing hotfix" },
        expectedGroup: null,
      },
      {
        type: "thread.group.set",
        commandId: `sap-ade-auto-group:${threadId}:sap-ade_jira_LT-5678`,
        threadId,
        group: { id: "sap-ade_jira_LT-5678", name: "LT-5678 · Pricing hotfix" },
        expectedGroup: {
          id: "sap-ade_cts_S4DK900555",
          name: "S4DK900555 · LT-5678 Pricing hotfix",
        },
      },
    ]);
  }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
});

it.effect(
  "reads sourceControlWritingStyle from ServerSettingsService, resolves inherit/custom/fallback styles, and exposes SapPrBridge seam",
  () => {
    const stateDir = tempStateDir();
    return Effect.gen(function* () {
      const customServerSettings: ServerSettings = {
        ...settings,
        sourceControlWritingStyle: {
          mode: "custom",
          customInstructions: "Write PR bodies in Russian with a Verification section.",
          followChangeRequestTemplates: true,
        },
      };
      const deps = Layer.mergeAll(
        hostDeps({ stateDir }),
        Layer.mock(ServerSettingsModule.ServerSettingsService)({
          getSettings: Effect.succeed(customServerSettings),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: () => Effect.succeed(null),
          getShellSnapshot: () => Effect.succeed(snapshotWith([])),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.empty,
        }),
      );

      const inherited = yield* Effect.gen(function* () {
        const host = yield* SapAdeHttp.SapAdeHostServices;
        return yield* host.getSourceControlWritingStyle!();
      }).pipe(Effect.provide(SapAde.hostServicesLayer.pipe(Layer.provide(deps))));

      expect(inherited).toEqual({
        mode: "custom",
        customInstructions: "Write PR bodies in Russian with a Verification section.",
        followChangeRequestTemplates: true,
      });

      expect(
        SapAde.resolveSapPrWritingStyleForHost(
          { mode: "inherit", customInstructions: "" },
          inherited,
        ),
      ).toEqual({
        mode: "inherit",
        source: "inherited",
        instructions: "Write PR bodies in Russian with a Verification section.",
        customInstructions: "",
        inheritedMode: "custom",
      });

      expect(
        SapAde.resolveSapPrWritingStyleForHost(
          { mode: "custom", customInstructions: "SAP-only custom style" },
          inherited,
        ),
      ).toEqual({
        mode: "custom",
        source: "custom",
        instructions: "SAP-only custom style",
        customInstructions: "SAP-only custom style",
      });

      expect(
        SapAde.resolveSapPrWritingStyleForHost({ mode: "inherit", customInstructions: "" }, null),
      ).toEqual({
        mode: "inherit",
        source: "none",
        instructions: "",
        customInstructions: "",
      });

      expect(typeof SapAde.getActiveSapPrBridge).toBe("function");
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.effect(
  "bridges SapPrBridge lifecycle into SapPullRequestBridge, auto-links PR to thread by worktreePath, and cleans up on teardown",
  () => {
    const stateDir = tempStateDir();
    return Effect.gen(function* () {
      const dispatched: Array<unknown> = [];
      const threadId = ThreadId.make("thread-sap-pr-link");
      const projectId = ProjectId.make("proj-sap-pr-link");
      const worktreePath = NodePath.join(stateDir, "wt-sap-pr");
      NodeFS.mkdirSync(worktreePath, { recursive: true });

      const thread = {
        id: threadId,
        projectId,
        title: "SAP PR thread",
        branch: "feat/sap-pr-1",
        worktreePath,
        createdAt: "2026-07-02T09:00:00.000Z",
        updatedAt: "2026-07-02T09:00:00.000Z",
        archivedAt: null,
        deletedAt: null,
        lastVisitedAt: null,
        lineage: "root",
        latestTurn: null,
        modelSelection: null,
        runtimeMode: "auto",
        interactionMode: "default",
        session: null,
        activities: [],
        proposedPlans: [],
        checkpoints: [],
      } as unknown as OrchestrationV2AppThread;

      let emittedToBridge: ((event: SapAdeHttp.SapPrBridgeEvent) => void) | null = null;
      const fakeSapPrBridge: SapAdeHttp.SapPrBridge = {
        listPrs: async () => ({
          prs: [
            {
              id: "pr-10",
              number: 10,
              repository: "sap-pr/dev-erp",
              workspaceId: "ws-10",
              worktreePath,
              profileId: "dev-erp",
              baseEnv: "DEV",
              title: "SAP PR #10",
              body: "Fix ABAP FM",
              state: "open",
              isDraft: false,
              headCommitOid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
              commits: [],
              checks: [],
              createdAt: "2026-07-02T09:00:00.000Z",
              updatedAt: "2026-07-02T10:00:00.000Z",
            },
          ],
          items: [
            {
              id: "pr-10",
              number: 10,
              repository: "sap-pr/dev-erp",
              workspaceId: "ws-10",
              worktreePath,
              profileId: "dev-erp",
              baseEnv: "DEV",
              title: "SAP PR #10",
              body: "Fix ABAP FM",
              state: "open",
              isDraft: false,
              headCommitOid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
              commits: [],
              checks: [],
              createdAt: "2026-07-02T09:00:00.000Z",
              updatedAt: "2026-07-02T10:00:00.000Z",
            },
          ],
        }),
        getPr: async () => ({
          pr: {
            id: "pr-10",
            number: 10,
            repository: "sap-pr/dev-erp",
            workspaceId: "ws-10",
            worktreePath,
            profileId: "dev-erp",
            baseEnv: "DEV",
            title: "SAP PR #10",
            body: "Fix ABAP FM",
            state: "open",
            isDraft: false,
            headCommitOid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            commits: [],
            checks: [],
            createdAt: "2026-07-02T09:00:00.000Z",
            updatedAt: "2026-07-02T10:00:00.000Z",
          },
        }),
        getActivity: async () => ({ entries: [] }),
        getDiff: async () => ({ patch: "" }),
        getDiffFileContents: async () => ({
          path: "src/zcl.clas.abap",
          beforeContent: "",
          afterContent: "",
        }),
        listJobs: async () => ({ jobs: [] }),
        recheck: async () => ({ jobId: "job-1" }),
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
        merge: async () => ({ jobId: "job-merge-10" }),
        reconcile: async () => ({ jobId: "job-rec-10" }),
        resumeMerge: async () => ({ jobId: "job-res-10" }),
        acceptSapState: async () => {
          throw new Error("unused");
        },
        subscribePrEvents: (listener) => {
          emittedToBridge = listener;
          return () => {
            emittedToBridge = null;
          };
        },
      };

      SapAdeHttp.registerActiveSapPrBridge(fakeSapPrBridge);

      const deps = Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: () => Effect.succeed(null),
          getShellSnapshot: () => Effect.succeed(snapshotWith([thread])),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.empty,
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: dispatched.length, storedEvents: [] };
            }),
        }),
      );

      const lifecycleScope = yield* Scope.make();
      yield* Layer.buildWithScope(
        SapAde.sapPullRequestBridgeLifecycleLayer.pipe(Layer.provide(deps)),
        lifecycleScope,
      );

      const activeBridge = getActiveSapPullRequestBridge();
      expect(activeBridge).not.toBeNull();
      const listed = yield* Effect.promise(() =>
        activeBridge!.listPrs({ cwd: "", repository: "sap-pr/dev-erp" }),
      );
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]?.number).toBe(10);

      let receivedEventType: string | null = null;
      const unsub = activeBridge!.subscribePrEvents!((ev) => {
        receivedEventType = ev.type;
      });
      expect(emittedToBridge).not.toBeNull();
      emittedToBridge!({
        topic: "sap.pr.changed",
        payload: {
          repository: "sap-pr/dev-erp",
          profileId: "dev-erp",
          prId: "pr-10",
          prNumber: 10,
          state: "open",
        },
      });
      expect(receivedEventType).toBe("sap.pr.changed");
      unsub();

      const linker = getActiveSapPullRequestThreadLinker();
      expect(linker).not.toBeNull();
      yield* linker!.linkAndSync({
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-erp",
        number: 10,
        url: `https://${SAP_PR_HOST}/sap-pr/dev-erp/pull/10`,
        profileId: "dev-erp",
        projectId,
        worktreePath,
        snapshot: {
          state: "open",
          title: "SAP PR #10",
          headBranch: "sap-pr/10",
          baseBranch: "DEV",
          isDraft: false,
          updatedAt: "2026-07-02T10:00:00.000Z",
          syncedAt: "2026-07-02T10:01:00.000Z",
        },
        stack: null,
      });

      expect(dispatched).toHaveLength(2);
      expect(dispatched[0]).toMatchObject({
        type: "thread.pull-request.link",
        threadId,
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-erp",
        number: 10,
        source: "created",
      });
      expect(dispatched[1]).toMatchObject({
        type: "thread.pull-request-link.sync",
        threadId,
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-erp",
        number: 10,
        stack: null,
      });

      yield* Scope.close(lifecycleScope, Exit.void);
      expect(getActiveSapPullRequestBridge()).toBeNull();
      expect(getActiveSapPullRequestThreadLinker()).toBeNull();
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          SapAdeHttp.registerActiveSapPrBridge(null);
          registerActiveSapPullRequestBridge(null);
          registerActiveSapPullRequestThreadLinker(null);
        }).pipe(Effect.andThen(cleanupStateDir(stateDir))),
      ),
    );
  },
);
