import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  ThreadId,
} from "@t3tools/contracts";
import { SapAdeHttp } from "@sap-ade/t3-adapter";
import {
  SapAdeHostServices,
  type SapAdeAuthenticatedClient,
  type SapAdeHostServicesShape,
  type SapAdeThreadRecord,
  type SapAdeWorkspaceDomainEvent,
} from "@sap-ade/t3-adapter/host-services";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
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
) {}

const isThreadPayload = (
  payload: OrchestrationV2DomainEvent["payload"],
): payload is OrchestrationV2AppThread =>
  "worktreePath" in payload && "projectId" in payload && "title" in payload;

const toThreadEvent = (event: OrchestrationV2DomainEvent): SapAdeWorkspaceDomainEvent | null => {
  const payload = event.payload;
  if (!isThreadPayload(payload)) return null;
  const threadId = payload.id;
  if (event.type === "thread.deleted") return { type: "workspace.removed", threadId };
  if (payload.worktreePath === null) return { type: "workspace.changed", threadId };
  return { type: "workspace.changed", threadId, path: payload.worktreePath };
};

/** T3's Effect services, mapped onto the adapter's host port without exporting them. */
const hostServicesLayer = Layer.effect(
  SapAdeHostServices,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const mcpSessions = yield* McpSessionRegistry.McpSessionRegistry;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const git = yield* GitManager.GitManager;
    const orchestrator = yield* Orchestrator.OrchestratorV2;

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
                deletedAt: null,
              },
        ),
        Effect.orDie,
      );

    const services: SapAdeHostServicesShape = {
      mode: config.mode,
      stateDir: config.stateDir,
      secretsDir: config.secretsDir,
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
        get: (name) => secretStore.get(name).pipe(Effect.map(Option.getOrNull), Effect.orDie),
        set: (name, bytes) => secretStore.set(name, bytes).pipe(Effect.as(true), Effect.orDie),
        remove: (name) => secretStore.remove(name).pipe(Effect.as(true), Effect.orDie),
      },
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
            Effect.sync(() => {
              const workspaceEvent = toThreadEvent(event);
              if (workspaceEvent !== null) listener(workspaceEvent);
            }),
          ),
          Effect.orDie,
          Effect.forkScoped,
          Effect.asVoid,
        ),
    };

    return services;
  }),
);

export const layer = SapAdeHttp.layer.pipe(
  Layer.provide(hostServicesLayer),
  Layer.provide(ProjectionStore.layer),
);
