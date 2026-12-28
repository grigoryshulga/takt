import type { SapInheritedWritingStyle } from "@sap-ade/core/ports";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as Scope from "effect/Scope";
import type { SapAdeThreadIssueSummary } from "./protocol.ts";

export interface SapAdeAuthenticatedClient {
  readonly sessionId: string;
  readonly scopes: ReadonlySet<AuthEnvironmentScope>;
}

export interface SapAdeThreadRecord {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly sapPrLinks?: readonly { readonly profileId: string | null; readonly number: number }[];
  readonly issues?: ReadonlyArray<SapAdeThreadIssueSummary> | undefined;
}

export interface SapAdeProjectRecord {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly deletedAt: string | null;
}

export type SapAdeWorkspaceDomainEvent =
  | {
      readonly type: "workspace.changed";
      readonly path?: string;
      readonly threadId?: string;
      readonly projectId?: string;
    }
  | {
      readonly type: "workspace.removed";
      readonly path?: string;
      readonly threadId?: string;
      readonly projectId?: string;
    };

export interface SapAdeHostServicesShape {
  readonly mode: "web" | "desktop";
  readonly stateDir: string;
  readonly secretsDir: string;
  readonly resourcesPath?: string | undefined;
  /** Standard HTTP auth (Cookie / Bearer / DPoP), falling back to media wsTicket when present. */
  readonly authenticateHttp: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<SapAdeAuthenticatedClient | null>;
  /** WebSocket upgrade auth (`EnvironmentAuth.authenticateWebSocketUpgrade(request, "media")`). */
  readonly authenticateWsUpgrade: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<SapAdeAuthenticatedClient | null>;
  /** Validates a T3 provider session MCP bearer token (`McpSessionRegistry.resolve`). */
  readonly resolveMcpSessionToken: (
    bearerToken: string,
  ) => Effect.Effect<{ readonly threadId: ThreadId; readonly providerSessionId: string } | null>;
  /** T3Code's native server secret store (`ServerSecretStore`, 0o700 dir / 0o600 atomic files). */
  readonly serverSecretStore: {
    readonly get: (name: string) => Effect.Effect<Uint8Array | null>;
    readonly set: (name: string, bytes: Uint8Array) => Effect.Effect<boolean>;
    readonly remove: (name: string) => Effect.Effect<boolean>;
    /** Verifies that T3Code's native secret store is accessible and operational. */
    readonly isAvailable?: () => Effect.Effect<boolean>;
  };
  /** Resolves a `SecretReference` or `op://` URI through the host's SecretResolver. */
  readonly resolveExternalSecret?: (reference: string) => Effect.Effect<string | null>;
  /** Reports whether at least one external secret provider is configured in T3Code settings. */
  readonly hasExternalSecretProviders?: () => Effect.Effect<boolean>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<SapAdeProjectRecord>>;
  readonly listActiveThreads: () => Effect.Effect<ReadonlyArray<SapAdeThreadRecord>>;
  readonly findThread: (threadId: ThreadId) => Effect.Effect<SapAdeThreadRecord | null>;
  readonly createGitWorktree: (input: {
    readonly projectCwd: string;
    readonly branch: string;
    readonly newBranch?: string;
    readonly path?: string;
  }) => Effect.Effect<{ readonly worktreePath: string; readonly branch: string }, Error>;
  readonly subscribeWorkspaceEvents: (
    listener: (event: SapAdeWorkspaceDomainEvent) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly linkTransportJiraIssue?: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly worktreePath?: string | undefined;
    readonly transportNumber: string;
    readonly transportText: string;
  }) => Effect.Effect<SapAdeThreadIssueSummary | null>;
  readonly linkSapTransportIssue?: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly worktreePath?: string | undefined;
    readonly scope?: string | undefined;
    readonly transportNumber: string;
    readonly transportText?: string | undefined;
    readonly source?: "manual" | "agent" | undefined;
  }) => Effect.Effect<SapAdeThreadIssueSummary | null>;
  readonly syncSapThreadAutoGroup?: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly worktreePath?: string | undefined;
    readonly jiraKey?: string | undefined;
    readonly jiraTitle?: string | undefined;
    readonly transportId?: string | undefined;
    readonly transportTitle?: string | undefined;
  }) => Effect.Effect<boolean>;
  /** Reads T3 Code's global source-control writing style for SAP PR style inheritance. */
  readonly getSourceControlWritingStyle?: () => Effect.Effect<SapInheritedWritingStyle | null>;
}

export class SapAdeHostServices extends Context.Service<
  SapAdeHostServices,
  SapAdeHostServicesShape
>()("@sap-ade/t3-adapter/hostServices/SapAdeHostServices") {}
