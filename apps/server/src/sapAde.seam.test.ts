// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off - real HTTP, WebSocket, and temp filesystem boundary test.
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
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import type { SapAdeHostServicesShape, SapAdeWorkspaceDomainEvent } from "@sap-ade/t3-adapter";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { expect } from "vite-plus/test";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as IssueService from "./issue/IssueService.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import { resolveAgentTools } from "./mcp/resolveAgentTools.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "./persistence/IssueTrackerBindings.ts";
import * as SapAde from "./sapAde.ts";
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
  type: "thread.created" | "thread.deleted",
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

const fakeCoreFactory =
  (capture: {
    postEvent: (topic: "sap.openLocalFile", payload: Record<string, unknown>) => void;
  }) =>
  (options: {
    readonly ports: {
      readonly ui: {
        postEvent(topic: "sap.openLocalFile", payload: Record<string, unknown>): void;
      };
    };
  }) => {
    capture.postEvent = (topic, payload) => options.ports.ui.postEvent(topic, payload);
    return {
      ready: Promise.resolve({ status: "seam" }),
      rpcMethods: [],
      agentMcp: {
        open: async (worktreeRoot: string) => ({
          path: worktreeRoot,
          workspaceId: "wt:seam",
          profile: null,
        }),
        call: async () => ({ ok: true }),
        timeoutMs: async () => 0,
        listTools: async () => [
          { name: "sap_task_context", description: "Reads the SAP task context." },
        ],
      },
      dispose: async () => {},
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
  const capture = {
    postEvent: (_topic: "sap.openLocalFile", _payload: Record<string, unknown>) => undefined,
  };
  const routes = SapAdeHttp.makeSapAdeHttpLayer(fakeCoreFactory(capture) as never, {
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
      capture.postEvent("sap.openLocalFile", { workspaceId: "wt:seam", relativePath: "z.abap" });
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

    const seedFactory = (options: {
      readonly ports: {
        readonly storage: { set(key: string, value: unknown): Promise<void> };
      };
    }) => {
      const ready = (async () => {
        const hash = NodeCrypto.createHash("sha256").update(wsId).digest("hex");
        await options.ports.storage.set(`workspace-${hash}`, {
          profile: {
            id: "dev-100",
            label: "S4D Dev",
            system: "S4D",
            client: "100",
            baseUrl: "https://internal.sap.local:8443",
          },
          transports: ["S4DK900111"],
        });
        return { status: "seam" };
      })();
      return {
        ready,
        rpcMethods: [],
        agentMcp: {
          open: async (worktreeRoot: string) => ({
            path: worktreeRoot,
            workspaceId: wsId,
            profile: null,
          }),
          call: async () => ({ ok: true }),
          timeoutMs: async () => 0,
          listTools: async () => [],
        },
        dispose: async () => {},
      };
    };

    return Effect.gen(function* () {
      const eventsPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const routes = SapAdeHttp.makeSapAdeHttpLayer(seedFactory as never, {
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
  "wires the 4-way Jira loop across sap.context, sap.taskClose.prepare, sap.bindTransport, and sap.taskClose.postToJira",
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
    const commentCalls: Array<{ key: string; body: string }> = [];

    const outcomeId = NodeCrypto.createHash("sha256").update(JSON.stringify(wsId)).digest("hex");
    let hasConfirmedReceipt = false;
    let activeTracker = IssueTrackerKind.make("jira");

    const jiraCoreFactory = (options: {
      readonly ports: {
        readonly storage: { set(key: string, value: unknown): Promise<void> };
        readonly ui: {
          handleRpc(
            method: string,
            handler: (input: unknown) => Promise<{ data?: unknown; error?: string }>,
          ): void;
        };
      };
    }) => {
      options.ports.ui.handleRpc("sap.context", async () => ({
        data: {
          workspace: { id: wsId, kind: "worktree", path: canonicalWt, name: "Jira WT" },
          transports: ["S4DK900555"],
        },
      }));
      options.ports.ui.handleRpc("sap.taskClose.prepare", async () => ({
        data: { id: "preview-1", blockers: [], remaining: [] },
      }));
      options.ports.ui.handleRpc("sap.taskClose.get", async (input) => {
        const requestedId =
          typeof input === "object" && input !== null && "id" in input ? input.id : undefined;
        if (!hasConfirmedReceipt || requestedId !== outcomeId) {
          return { error: "Итог SAP-задачи не найден." };
        }
        return {
          data: {
            id: outcomeId,
            issue: "LT-1234",
            markdown: "## Summary\n- S4DK900555",
          },
        };
      });
      options.ports.ui.handleRpc("sap.bindTransport", async () => ({
        data: { number: "S4DK900555", text: "LT-5678 Pricing hotfix", status: "D", total: 2 },
      }));
      options.ports.ui.handleRpc("sap.createTransport", async () => ({
        data: { number: "S4DK900556", text: "LT-5678 Follow-up", status: "D", total: 0 },
      }));
      const hash = NodeCrypto.createHash("sha256").update(wsId).digest("hex");
      const otherOutcomeId = NodeCrypto.createHash("sha256")
        .update(JSON.stringify("other-workspace"))
        .digest("hex");
      const ready = Promise.all([
        options.ports.storage.set(`workspace-${hash}`, {
          profile: { id: "dev-100", system: "S4D", client: "100", baseUrl: "https://sap.local" },
          transports: ["S4DK900555"],
        }),
        options.ports.storage.set(`sap-task-outcome-${otherOutcomeId}`, {
          id: otherOutcomeId,
          markdown: "## Other workspace",
        }),
      ]).then(() => ({ status: "seam" }));
      return {
        ready,
        rpcMethods: [],
        agentMcp: {
          open: async (worktreeRoot: string) => ({
            path: worktreeRoot,
            workspaceId: wsId,
            profile: null,
          }),
          call: async () => ({ ok: true }),
          timeoutMs: async () => 0,
          listTools: async () => [],
        },
        dispose: async () => {},
      };
    };

    const jiraServices = Layer.mergeAll(
      Layer.mock(IssueService.IssueService)({
        projectScope: (_projectId, select) =>
          Effect.succeed({
            projectId,
            tracker: activeTracker,
            host: "jira.example.com",
            scope: select?.key?.split("-")[0] ?? "LT",
          }),
        linkMetadata: (ref) =>
          Effect.succeed({
            displayKey: ref.key,
            title: `Issue ${ref.key}`,
            url: `https://jira.example.com/browse/${ref.key}`,
          }),
        comment: (input) =>
          Effect.sync(() => {
            commentCalls.push({ key: input.key, body: input.body });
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

    const routes = SapAdeHttp.makeSapAdeHttpLayer(jiraCoreFactory as never, {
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

        const prep = yield* postRpc(baseUrl, "sap.taskClose.prepare", {
          params: { workspaceId: wsId },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(prep.status).toBe(200);
        expect(prep.json).toMatchObject({
          ok: true,
          data: {
            suggestedIssue: "LT-1234",
            suggestedJiraKey: "LT-1234",
            issues: [{ tracker: "jira", displayKey: "LT-1234" }],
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

        // ADR-0003: postToJira rejects missing/false confirmed flag.
        const unconfirmed = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: { workspaceId: wsId, jiraKey: "LT-1234", markdown: "## Summary\nDone" },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(unconfirmed.status).toBe(200);
        expect(unconfirmed.json).toMatchObject({ ok: false, code: "rpc_error" });
        expect(commentCalls).toHaveLength(0);

        // ADR-0003: postToJira rejects when no confirmed receipt exists for this workspace
        // (even though a binding exists and another workspace has a stored outcome).
        const missingReceipt = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: {
            workspaceId: wsId,
            jiraKey: "LT-1234",
            markdown: "## Summary\n- S4DK900555",
            confirmed: true,
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(missingReceipt.status).toBe(200);
        expect(missingReceipt.json).toMatchObject({ ok: false, code: "rpc_error" });
        expect(commentCalls).toHaveLength(0);

        hasConfirmedReceipt = true;

        // ADR-0003: postToJira rejects when caller.threadId is missing or focused elsewhere.
        const unfocused = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: {
            workspaceId: wsId,
            threadId: thread.id,
            jiraKey: "LT-1234",
            markdown: "## Summary\n- S4DK900555",
            confirmed: true,
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
          },
        });
        expect(unfocused.status).toBe(200);
        expect(unfocused.json).toMatchObject({ ok: false, code: "rpc_error" });
        expect(commentCalls).toHaveLength(0);

        // ADR-0003: postToJira rejects tampered markdown that does not match the confirmed receipt.
        const tampered = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: {
            workspaceId: wsId,
            jiraKey: "LT-1234",
            markdown: "## Tampered summary",
            confirmed: true,
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(tampered.status).toBe(200);
        expect(tampered.json).toMatchObject({ ok: false, code: "rpc_error" });
        expect(commentCalls).toHaveLength(0);

        // Reject when the bound tracker is not Jira.
        activeTracker = IssueTrackerKind.make("github");
        const wrongTracker = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: {
            workspaceId: wsId,
            jiraKey: "LT-1234",
            markdown: "## Summary\n- S4DK900555",
            confirmed: true,
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(wrongTracker.status).toBe(200);
        expect(wrongTracker.json).toMatchObject({ ok: false, code: "rpc_error" });
        expect(commentCalls).toHaveLength(0);
        activeTracker = IssueTrackerKind.make("jira");

        // ADR-0003: confirmed: true with focus + verified receipt posts the Markdown comment to Jira.
        const confirmed = yield* postRpc(baseUrl, "sap.taskClose.postToJira", {
          params: {
            workspaceId: wsId,
            jiraKey: "LT-1234",
            markdown: "## Summary\n- S4DK900555",
            confirmed: true,
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: wsId,
            threadId: thread.id,
          },
        });
        expect(confirmed.status).toBe(200);
        expect(confirmed.json).toEqual({ ok: true, data: { posted: true, jiraKey: "LT-1234" } });
        expect(commentCalls).toEqual([{ key: "LT-1234", body: "## Summary\n- S4DK900555" }]);
      }),
    ).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);

it.live(
  "enforces operate scope on sap.taskClose.postToJira and degrades gracefully when Jira is absent",
  () => {
    const stateDir = tempStateDir();
    const worktreeDir = NodePath.join(stateDir, "wt-nojira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = SapAdeHttp.canonicalWorkspacePath(worktreeDir);
    const wsId = SapAdeHttp.workspaceIdForPath(canonicalWt);
    const now = DateTime.makeUnsafe(0);
    const thread = makeThread(ThreadId.make("nojira-thread"), now, { worktreePath: canonicalWt });

    const coreFactory = (options: {
      readonly ports: {
        readonly ui: {
          handleRpc(
            method: string,
            handler: (input: unknown) => Promise<{ data?: unknown; error?: string }>,
          ): void;
        };
      };
    }) => {
      options.ports.ui.handleRpc("sap.bindTransport", async () => ({
        data: { number: "S4DK900999", text: "LT-9999 No Jira configured", status: "D", total: 1 },
      }));
      return {
        ready: Promise.resolve({ status: "seam" }),
        rpcMethods: [],
        agentMcp: {
          open: async (worktreeRoot: string) => ({
            path: worktreeRoot,
            workspaceId: wsId,
            profile: null,
          }),
          call: async () => ({ ok: true }),
          timeoutMs: async () => 0,
          listTools: async () => [],
        },
        dispose: async () => {},
      };
    };

    const readOnlyRoutes = SapAdeHttp.makeSapAdeHttpLayer(coreFactory as never, {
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

    const operateNoJiraRoutes = SapAdeHttp.makeSapAdeHttpLayer(coreFactory as never, {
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
          const res = yield* Effect.promise(() =>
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
          expect(res.status).toBe(403);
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
  "auto-attaches new worktree threads from Orchestrator domain events, materializes sap-worktree skill, and broadcasts sap.binding.changed",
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
    const attachCalls: Array<{ readonly workspaceId: string; readonly profileId: string }> = [];

    return Effect.gen(function* () {
      const eventPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const coreFactory = (options: {
        readonly ports: {
          readonly storage: {
            set(key: string, value: unknown): Promise<void>;
          };
          readonly workspace: {
            readFocusedContext(): Promise<{ readonly workspaceId: string } | null>;
          };
          readonly ui: {
            handleRpc(
              method: string,
              handler: (input: unknown) => Promise<{ data?: unknown; error?: string }>,
            ): void;
          };
        };
      }) => {
        options.ports.ui.handleRpc("sap.attach", async (input) => {
          const params = (input ?? {}) as { workspaceId?: string; profileId?: string };
          const focused = await options.ports.workspace.readFocusedContext();
          if (focused?.workspaceId !== params.workspaceId) {
            return { error: "Focus mismatch" };
          }
          attachCalls.push({
            workspaceId: String(params.workspaceId),
            profileId: String(params.profileId),
          });
          const key = `workspace-${NodeCrypto.createHash("sha256").update(String(params.workspaceId)).digest("hex")}`;
          await options.ports.storage.set(key, {
            profile: { id: String(params.profileId), system: "S4D", client: "100" },
            transports: [],
          });
          return { data: { workspaceId: params.workspaceId, profile: { id: params.profileId } } };
        });
        return {
          ready: Promise.resolve({ status: "seam" }),
          rpcMethods: ["sap.attach"],
          agentMcp: {
            open: async (worktreeRoot: string) => ({
              path: worktreeRoot,
              workspaceId: wsId,
              profile: null,
            }),
            call: async () => ({ ok: true }),
            timeoutMs: async () => 0,
            listTools: async () => [],
          },
          dispose: async () => {},
        };
      };

      const routes = SapAdeHttp.makeSapAdeHttpLayer(coreFactory as never, {
        engine: "js",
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
          expect(attachCalls).toEqual([{ workspaceId: wsId, profileId: "prof-s4d-100" }]);
          const skillPath = NodePath.join(
            canonicalWt,
            ".agents",
            "skills",
            "sap-worktree",
            "SKILL.md",
          );
          expect(NodeFS.existsSync(skillPath)).toBe(true);

          socket.close();
        }),
      );
    }).pipe(Effect.ensuring(cleanupStateDir(stateDir)));
  },
);
