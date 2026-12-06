import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  ThreadId,
} from "@t3tools/contracts";
import { SecretReference as SecretReferenceSchema } from "@t3tools/contracts";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import type {
  SapAdeAuthenticatedClient,
  SapAdeHostServicesShape,
  SapAdeThreadRecord,
  SapAdeWorkspaceDomainEvent,
} from "@sap-ade/t3-adapter";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ServerSettings from "./serverSettings.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";

const isoOrNull = (value: string | DateTime.Utc | null): string | null =>
  value === null ? null : typeof value === "string" ? value : DateTime.formatIso(value);

const toClient = (session: EnvironmentAuth.AuthenticatedSession): SapAdeAuthenticatedClient => ({
  sessionId: session.sessionId,
  scopes: new Set(session.scopes),
});

class SapAdeWorktreeFailure extends Schema.TaggedError<SapAdeWorktreeFailure>()(
  "SapAdeWorktreeFailure",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return `SAP ADE could not create the git worktree: ${String(this.cause)}`;
  }
}

const isThreadPayload = (
  payload: OrchestrationV2DomainEvent["payload"],
): payload is OrchestrationV2AppThread =>
  "worktreePath" in payload && "projectId" in payload && "title" in payload;

const decodeSecretReference = Schema.decodeUnknownOption(SecretReferenceSchema);

const desktopResourcesPath = (): string | undefined =>
  (globalThis as { readonly process?: { readonly resourcesPath?: string } }).process?.resourcesPath;

const resourcesRootFor = (resourceMonitorPath: string | undefined): string | undefined => {
  if (resourceMonitorPath === undefined) return undefined;
  const separator = resourceMonitorPath.includes("\\") ? "\\" : "/";
  const parts = resourceMonitorPath.split(separator);
  const marker = parts.lastIndexOf("resource-monitor");
  return marker <= 0 ? undefined : parts.slice(0, marker).join(separator);
};

/** T3's Effect services, mapped onto the adapter's host port without exporting them. */
export const hostServicesLayer = Layer.effect(
  SapAdeHttp.SapAdeHostServices,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const mcpSessions = yield* McpSessionRegistry.McpSessionRegistry;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const settings = yield* ServerSettings.ServerSettingsService;
    const secretResolver = yield* SecretResolverCore.SecretResolver;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const git = yield* GitManager.GitManager;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);

    const resourcesPath =
      desktopResourcesPath() ??
      (config.mode === "desktop" ? resourcesRootFor(config.resourceMonitorPath) : undefined);

    const findThread = (threadId: ThreadId) =>
      projections.findThread(threadId).pipe(
        Effect.map((thread): SapAdeThreadRecord | null =>
          thread === null
            ? null
            : {
                id: thread.id,
                projectId: thread.projectId,
                title: thread.title,
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                archivedAt: isoOrNull(thread.archivedAt),
                deletedAt: isoOrNull(thread.deletedAt),
              },
        ),
        Effect.orDie,
      );

    const survivingThreadUsesWorktree = (thread: OrchestrationV2AppThread, path: string) =>
      projections.getShellSnapshot().pipe(
        Effect.map((snapshot) =>
          snapshot.threads.some(
            (candidate) =>
              candidate.id !== thread.id &&
              candidate.deletedAt === null &&
              candidate.archivedAt === null &&
              candidate.worktreePath !== null &&
              SapAdeHttp.canonicalWorkspacePath(candidate.worktreePath) === path,
          ),
        ),
        Effect.orDie,
      );

    const toThreadEvent = (
      event: OrchestrationV2DomainEvent,
    ): Effect.Effect<SapAdeWorkspaceDomainEvent | null> => {
      const payload = event.payload;
      if (!isThreadPayload(payload)) return Effect.succeed(null);
      const threadId = payload.id;
      if (event.type !== "thread.deleted") {
        if (payload.worktreePath === null)
          return Effect.succeed({ type: "workspace.changed", threadId });
        return Effect.succeed({
          type: "workspace.changed",
          threadId,
          path: SapAdeHttp.canonicalWorkspacePath(payload.worktreePath),
        });
      }
      if (payload.worktreePath === null) {
        return Effect.succeed({ type: "workspace.removed", threadId });
      }
      const path = SapAdeHttp.canonicalWorkspacePath(payload.worktreePath);
      return survivingThreadUsesWorktree(payload, path).pipe(
        Effect.map((survives): SapAdeWorkspaceDomainEvent => ({
          type: survives ? "workspace.changed" : "workspace.removed",
          threadId,
          path,
        })),
      );
    };

    const resolveExternalSecret = (reference: string) =>
      settings.getSettings.pipe(
        Effect.flatMap((current) => {
          const candidates = Object.keys(current.secretProviders).flatMap((provider) => {
            const decoded = decodeSecretReference({ provider, reference });
            return Option.isSome(decoded) ? [decoded.value] : [];
          });
          if (candidates.length === 0) return Effect.succeed(null);
          return secretResolver
            .read(candidates)
            .pipe(
              Effect.map(
                (values) =>
                  values.find((value): value is string => value !== undefined && value !== "") ??
                  null,
              ),
            );
        }),
        Effect.orElseSucceed((): null => null),
      );

    const hasExternalSecretProviders = () =>
      settings.getSettings.pipe(
        Effect.map((current) => Object.keys(current.secretProviders).length > 0),
        Effect.orElseSucceed(() => false),
      );

    const checkServerSecretStoreAvailable = () => {
      const directory = secretStore.directory;
      const probeDirectory =
        directory !== undefined && Option.isSome(fileSystem)
          ? fileSystem.value.stat(directory).pipe(
              Effect.flatMap((info) =>
                info.type === "Directory"
                  ? fileSystem.value
                      .access(directory, { readable: true, writable: true })
                      .pipe(Effect.as(true))
                  : Effect.succeed(false),
              ),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(true);
      return probeDirectory.pipe(
        Effect.flatMap((directoryReady) =>
          directoryReady
            ? secretStore.get("sap-ade.health-probe").pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              )
            : Effect.succeed(false),
        ),
      );
    };

    const services: SapAdeHostServicesShape = {
      mode: config.mode,
      stateDir: config.stateDir,
      secretsDir: config.secretsDir,
      ...(resourcesPath === undefined ? {} : { resourcesPath }),
      authenticateHttp: (request) =>
        auth.authenticateHttpRequest(request).pipe(
          Effect.map(toClient),
          Effect.orElseSucceed((): null => null),
        ),
      authenticateWsUpgrade: (request) =>
        auth.authenticateWebSocketUpgrade(request, "media").pipe(
          Effect.map(toClient),
          Effect.orElseSucceed((): null => null),
        ),
      resolveMcpSessionToken: (bearerToken) =>
        mcpSessions.resolve(bearerToken).pipe(
          Effect.map((scope) =>
            scope === undefined || scope.thread === undefined
              ? null
              : {
                  threadId: scope.thread.threadId,
                  providerSessionId: scope.thread.providerSessionId,
                },
          ),
        ),
      serverSecretStore: {
        get: (name) =>
          secretStore.get(name).pipe(
            Effect.map(Option.getOrNull),
            Effect.catch((cause) =>
              Effect.logWarning("SAP ADE could not read a server secret.", {
                errorTag: cause._tag,
              }).pipe(Effect.as(null)),
            ),
          ),
        set: (name, bytes) =>
          secretStore.set(name, bytes).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("SAP ADE could not store a server secret.", {
                errorTag: cause._tag,
              }).pipe(Effect.as(false)),
            ),
          ),
        remove: (name) =>
          secretStore.remove(name).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("SAP ADE could not remove a server secret.", {
                errorTag: cause._tag,
              }).pipe(Effect.as(false)),
            ),
          ),
        isAvailable: checkServerSecretStoreAvailable,
      },
      resolveExternalSecret,
      hasExternalSecretProviders,
      listProjects: () =>
        projects.list().pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              id: row.projectId,
              title: row.title,
              workspaceRoot: row.workspaceRoot,
              deletedAt: isoOrNull(row.deletedAt),
            })),
          ),
          Effect.orDie,
        ),
      listActiveThreads: () =>
        projections.getShellSnapshot().pipe(
          Effect.map((snapshot) =>
            snapshot.threads.map((thread): SapAdeThreadRecord => ({
              id: thread.id,
              projectId: thread.projectId,
              title: thread.title,
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              archivedAt: isoOrNull(thread.archivedAt),
              deletedAt: isoOrNull(thread.deletedAt),
            })),
          ),
          Effect.orDie,
        ),
      findThread,
      createGitWorktree: (input) =>
        git
          .createWorktree({
            cwd: input.projectCwd,
            refName: input.branch,
            path: input.path ?? null,
            ...(input.newBranch === undefined ? {} : { newRefName: input.newBranch }),
          })
          .pipe(
            Effect.map((result) => ({
              worktreePath: result.worktree.path,
              branch: result.worktree.refName,
            })),
            Effect.mapError((cause) => new SapAdeWorktreeFailure({ cause })),
          ),
      subscribeWorkspaceEvents: (listener) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.runForEach((event) =>
            Effect.flatMap(toThreadEvent(event), (workspaceEvent) =>
              workspaceEvent === null ? Effect.void : Effect.sync(() => listener(workspaceEvent)),
            ),
          ),
          Effect.orDie,
          Effect.forkScoped,
          Effect.asVoid,
        ),
    };

    return services;
  }),
);

export const makeLayer = <E, R>(
  projectionStoreLayer: Layer.Layer<ProjectionStore.ProjectionStoreV2, E, R>,
) =>
  Layer.unwrap(
    Effect.flatMap(FeatureFlags.FeatureFlags, (flags) =>
      flags.sapAde
        ? Effect.succeed(
            SapAdeHttp.layer.pipe(
              Layer.provide(hostServicesLayer),
              Layer.provide(projectionStoreLayer),
            ),
          )
        : Effect.succeed(Layer.empty),
    ),
  );

export const layer = makeLayer(ProjectionStore.layer);
