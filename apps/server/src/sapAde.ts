import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  ProjectId,
  ThreadId,
  ThreadIssueLink,
} from "@t3tools/contracts";
import {
  CommandId,
  SecretReference as SecretReferenceSchema,
  isListedThreadLineage,
} from "@t3tools/contracts";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  getActiveSapTransportTrackerBridge,
  normalizeSapTransportKey,
  normalizeSapTransportScope,
  sapTransportIssueUrl,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import type {
  SapAdeAuthenticatedClient,
  SapAdeHostServicesShape,
  SapAdeThreadIssueSummary,
  SapAdeThreadRecord,
  SapAdeWorkspaceDomainEvent,
} from "@sap-ade/t3-adapter";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import {
  SAP_PR_HOST,
  getActiveSapPullRequestBridge,
  parseSapPrProfileId,
  registerActiveSapPullRequestBridge,
} from "@t3tools/source-control-sap";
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
import * as IssueService from "./issue/IssueService.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ServerSettings from "./serverSettings.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "./persistence/IssueTrackerBindings.ts";
import { createSapPullRequestBridgeAdapter } from "./pullRequest/sapPullRequestBridgeAdapter.ts";
import { createSapPrAgentWakeReactor } from "./sapAde/SapPrAgentWakeReactor.ts";
import {
  getActiveSapPullRequestThreadLinker,
  registerActiveSapPullRequestThreadLinker,
  type SapPullRequestThreadLinker,
} from "./pullRequest/sapPullRequestCoexistence.ts";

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

const mapThreadIssues = (
  issues: ReadonlyArray<ThreadIssueLink> | undefined,
): ReadonlyArray<SapAdeThreadIssueSummary> | undefined =>
  issues === undefined
    ? undefined
    : issues.map((link) => ({
        tracker: link.tracker,
        key: link.key,
        displayKey: link.displayKey,
        title: link.title,
        url: link.url,
        scope: link.scope,
        host: link.host,
      }));

const GENERIC_JIRA_KEY_PATTERN = /\b[A-Z][A-Z0-9]+-\d+\b/gi;

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const extractCandidateJiraKeys = (
  text: string,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const ordered: Array<string> = [];
  const seen = new Set<string>();
  const addMatch = (raw: string) => {
    const normalized = raw.trim().toUpperCase();
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      ordered.push(normalized);
    }
  };
  const validScopes = scopes
    .map((scope) => scope.trim())
    .filter((scope) => /^[A-Za-z][A-Za-z0-9]*$/.test(scope));
  if (validScopes.length > 0) {
    const scopedPattern = new RegExp(
      `\\b(?:${validScopes.map(escapeRegex).join("|")})-\\d+\\b`,
      "gi",
    );
    for (const match of text.matchAll(scopedPattern)) {
      if (match[0]) addMatch(match[0]);
    }
  }
  for (const match of text.matchAll(GENERIC_JIRA_KEY_PATTERN)) {
    if (match[0]) addMatch(match[0]);
  }
  return ordered;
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
    const issueService = yield* Effect.serviceOption(IssueService.IssueService);
    const threadIssueService = yield* Effect.serviceOption(ThreadIssueService.ThreadIssueService);
    const issueTrackerBindings = yield* Effect.serviceOption(
      IssueTrackerBindings.IssueTrackerBindingsRepository,
    );

    const resourcesPath =
      desktopResourcesPath() ??
      (config.mode === "desktop" ? resourcesRootFor(config.resourceMonitorPath) : undefined);

    const findThread = (threadId: ThreadId) =>
      projections.findThread(threadId).pipe(
        Effect.map((thread): SapAdeThreadRecord | null => {
          if (thread === null) return null;
          const issues = mapThreadIssues(thread.issues);
          return {
            id: thread.id,
            projectId: thread.projectId,
            title: thread.title,
            branch: thread.branch,
            worktreePath: thread.worktreePath,
            archivedAt: isoOrNull(thread.archivedAt),
            deletedAt: isoOrNull(thread.deletedAt),
            sapPrLinks: (thread.pullRequests ?? [])
              .filter((link) => link.host === SAP_PR_HOST)
              .map((link) => ({
                profileId: parseSapPrProfileId(link.repository),
                number: link.number,
              })),
            ...(issues === undefined ? {} : { issues }),
          };
        }),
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
      const projectId = payload.projectId;
      if (event.type !== "thread.deleted") {
        if (payload.worktreePath === null)
          return Effect.succeed({ type: "workspace.changed", threadId, projectId });
        return Effect.succeed({
          type: "workspace.changed",
          threadId,
          projectId,
          path: SapAdeHttp.canonicalWorkspacePath(payload.worktreePath),
        });
      }
      if (payload.worktreePath === null) {
        return Effect.succeed({ type: "workspace.removed", threadId, projectId });
      }
      const path = SapAdeHttp.canonicalWorkspacePath(payload.worktreePath);
      return survivingThreadUsesWorktree(payload, path).pipe(
        Effect.map((survives): SapAdeWorkspaceDomainEvent => ({
          type: survives ? "workspace.changed" : "workspace.removed",
          threadId,
          projectId,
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

    const getSourceControlWritingStyle: NonNullable<
      SapAdeHostServicesShape["getSourceControlWritingStyle"]
    > = () =>
      settings.getSettings.pipe(
        Effect.map((current) => {
          const style = current.sourceControlWritingStyle;
          return {
            mode: style.mode,
            customInstructions: style.customInstructions,
            followChangeRequestTemplates: style.followChangeRequestTemplates,
          };
        }),
        Effect.orElseSucceed(() => null),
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

    const resolveTargetThread = Effect.fn("SapAdeHostServices.resolveTargetThread")(
      function* (input: {
        readonly threadId?: ThreadId | undefined;
        readonly worktreePath?: string | undefined;
      }): Effect.fn.Return<{ readonly id: ThreadId; readonly projectId: ProjectId } | null> {
        if (input.threadId !== undefined) {
          const direct = yield* projections
            .findThread(input.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (direct !== null && direct.deletedAt === null && direct.archivedAt === null) {
            return { id: direct.id, projectId: direct.projectId };
          }
        }
        if (input.worktreePath !== undefined && input.worktreePath.length > 0) {
          const expected = SapAdeHttp.canonicalWorkspacePath(input.worktreePath);
          const snapshot = yield* projections
            .getShellSnapshot()
            .pipe(Effect.orElseSucceed(() => null));
          const match = snapshot?.threads.find(
            (candidate) =>
              candidate.deletedAt === null &&
              candidate.archivedAt === null &&
              candidate.worktreePath !== null &&
              SapAdeHttp.canonicalWorkspacePath(candidate.worktreePath) === expected,
          );
          if (match !== undefined) {
            return { id: match.id, projectId: match.projectId };
          }
        }
        return null;
      },
    );

    const autoGroupSerializer = SapAdeHttp.createSapThreadAutoGroupSerializer();

    const syncSapThreadAutoGroupOnce = Effect.fn("SapAdeHostServices.syncSapThreadAutoGroupOnce")(
      function* (
        threadId: ThreadId,
        hint: SapAdeHttp.SapThreadAutoGroupHint | undefined,
      ): Effect.fn.Return<boolean> {
        const currentSettings = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (currentSettings?.threadGroupsEnabled !== true) return false;

        const thread = yield* projections
          .findThread(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (thread === null) return false;

        const isListedTopLevel =
          isListedThreadLineage(thread.lineage) &&
          thread.delegatedFrom == null &&
          thread.workflowRun == null;
        if (!isListedTopLevel || thread.archivedAt !== null || thread.deletedAt !== null) {
          return false;
        }

        const snapshot = yield* projections
          .getShellSnapshot()
          .pipe(Effect.orElseSucceed(() => null));

        const plan = SapAdeHttp.computeSapThreadAutoGroupPlan({
          thread: {
            id: thread.id,
            isListedTopLevel,
            archivedAt: thread.archivedAt,
            deletedAt: thread.deletedAt,
            group: thread.group ?? null,
            issues: mapThreadIssues(thread.issues),
          },
          activeThreads: snapshot?.threads,
          hint,
        });
        if (plan === null) return false;

        return yield* orchestrator
          .dispatch({
            type: "thread.group.set",
            commandId: CommandId.make(plan.commandId),
            threadId: thread.id,
            group: plan.group,
            expectedGroup: plan.expectedGroup,
          })
          .pipe(Effect.isSuccess);
      },
    );

    const syncSapThreadAutoGroupImpl = Effect.fn("SapAdeHostServices.syncSapThreadAutoGroup")(
      function* (input: {
        readonly threadId?: ThreadId | undefined;
        readonly worktreePath?: string | undefined;
        readonly jiraKey?: string | undefined;
        readonly jiraTitle?: string | undefined;
        readonly transportId?: string | undefined;
        readonly transportTitle?: string | undefined;
      }): Effect.fn.Return<boolean> {
        const target = yield* resolveTargetThread({
          threadId: input.threadId,
          worktreePath: input.worktreePath,
        });
        if (target === null) return false;

        const hint: SapAdeHttp.SapThreadAutoGroupHint | undefined =
          input.jiraKey !== undefined ||
          input.jiraTitle !== undefined ||
          input.transportId !== undefined ||
          input.transportTitle !== undefined
            ? {
                ...(input.jiraKey === undefined ? {} : { jiraKey: input.jiraKey }),
                ...(input.jiraTitle === undefined ? {} : { jiraTitle: input.jiraTitle }),
                ...(input.transportId === undefined ? {} : { transportId: input.transportId }),
                ...(input.transportTitle === undefined
                  ? {}
                  : { transportTitle: input.transportTitle }),
              }
            : undefined;

        const effectContext = yield* Effect.context<never>();
        return yield* Effect.promise(() =>
          autoGroupSerializer.run(target.id, hint, (effectiveHint) =>
            Effect.runPromiseWith(effectContext)(
              syncSapThreadAutoGroupOnce(target.id, effectiveHint),
            ),
          ),
        ).pipe(Effect.orElseSucceed(() => false));
      },
    );

    const syncSapThreadAutoGroup: NonNullable<SapAdeHostServicesShape["syncSapThreadAutoGroup"]> = (
      input,
    ) => syncSapThreadAutoGroupImpl(input).pipe(Effect.orElseSucceed(() => false));

    const linkTransportJiraIssueImpl = Effect.fn("SapAdeHostServices.linkTransportJiraIssue")(
      function* (input: {
        readonly threadId?: ThreadId | undefined;
        readonly projectId?: ProjectId | undefined;
        readonly worktreePath?: string | undefined;
        readonly transportNumber: string;
        readonly transportText: string;
      }) {
        if (Option.isNone(issueService) || Option.isNone(threadIssueService)) return null;
        if (input.transportText.trim().length === 0) return null;
        const target = yield* resolveTargetThread({
          threadId: input.threadId,
          worktreePath: input.worktreePath,
        });
        if (target === null) return null;

        const scopes: Array<string> = [];
        if (Option.isSome(issueTrackerBindings)) {
          const bindings = yield* issueTrackerBindings.value
            .list(target.projectId)
            .pipe(Effect.orElseSucceed(() => new Map()));
          const binding = bindings.get(target.projectId);
          if (binding !== undefined && binding.tracker === "jira") {
            scopes.push(binding.scope, ...(binding.additionalScopes ?? []));
          }
        }

        const candidateKeys = extractCandidateJiraKeys(input.transportText, scopes);
        for (const key of candidateKeys) {
          const scopeRef = yield* issueService.value
            .projectScope(target.projectId, { key })
            .pipe(Effect.orElseSucceed(() => null));
          if (scopeRef === null || scopeRef.tracker !== "jira") continue;

          const meta = yield* issueService.value
            .linkMetadata({
              projectId: target.projectId,
              tracker: scopeRef.tracker,
              host: scopeRef.host,
              scope: scopeRef.scope,
              key,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (meta === null) continue;

          yield* threadIssueService.value.link({
            threadId: target.id,
            ref: {
              projectId: target.projectId,
              tracker: scopeRef.tracker,
              host: scopeRef.host,
              scope: scopeRef.scope,
              key,
            },
            url: meta.url,
            displayKey: meta.displayKey,
            title: meta.title,
            source: "manual",
          });

          yield* syncSapThreadAutoGroup({
            threadId: target.id,
            jiraKey: meta.displayKey || key,
            jiraTitle: meta.title,
          });

          return {
            tracker: scopeRef.tracker,
            key,
            displayKey: meta.displayKey,
            title: meta.title,
            url: meta.url,
            scope: scopeRef.scope,
            host: scopeRef.host,
          } satisfies SapAdeThreadIssueSummary;
        }
        return null;
      },
    );

    const linkTransportJiraIssue: NonNullable<SapAdeHostServicesShape["linkTransportJiraIssue"]> = (
      input,
    ) => linkTransportJiraIssueImpl(input).pipe(Effect.orElseSucceed((): null => null));

    const linkSapTransportIssueImpl = Effect.fn("SapAdeHostServices.linkSapTransportIssue")(
      function* (input: {
        readonly threadId?: ThreadId | undefined;
        readonly projectId?: ProjectId | undefined;
        readonly worktreePath?: string | undefined;
        readonly scope?: string | undefined;
        readonly transportNumber: string;
        readonly transportText?: string | undefined;
        readonly source?: "manual" | "agent" | undefined;
      }) {
        if (Option.isNone(threadIssueService)) return null;
        const upperTrkorr = normalizeSapTransportKey(input.transportNumber);
        if (upperTrkorr.length === 0) return null;
        const target = yield* resolveTargetThread({
          threadId: input.threadId,
          worktreePath: input.worktreePath,
        });
        if (target === null) return null;

        let scope = input.scope === undefined ? "" : normalizeSapTransportScope(input.scope);
        if (scope.length === 0) {
          const bridge = getActiveSapTransportTrackerBridge();
          if (bridge !== null) {
            if (bridge.getProjectScopes !== undefined) {
              const project = yield* projects.list().pipe(
                Effect.map(
                  (rows) => rows.find((row) => row.projectId === target.projectId) ?? null,
                ),
                Effect.orElseSucceed(() => null),
              );
              if (project !== null) {
                const projectScopes = yield* Effect.promise(() =>
                  bridge.getProjectScopes!({
                    id: project.projectId,
                    workspaceRoot: project.workspaceRoot,
                  }).catch(() => [] as ReadonlyArray<string>),
                );
                scope = projectScopes[0] ? normalizeSapTransportScope(projectScopes[0]) : "";
              }
            }
            if (scope.length === 0) {
              const allScopes = yield* Effect.promise(() =>
                bridge.getScopes().catch(() => ({ configured: false, scopes: [] })),
              );
              scope = allScopes.scopes[0]
                ? normalizeSapTransportScope(allScopes.scopes[0].scope)
                : "";
            }
          }
        }
        if (scope.length === 0) return null;

        const title = input.transportText?.trim() || upperTrkorr;
        const url = sapTransportIssueUrl(scope, upperTrkorr);
        yield* threadIssueService.value.link({
          threadId: target.id,
          ref: {
            projectId: target.projectId,
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope,
            key: upperTrkorr,
          },
          url,
          displayKey: upperTrkorr,
          title,
          source: input.source ?? "manual",
        });

        yield* syncSapThreadAutoGroup({
          threadId: target.id,
          transportId: upperTrkorr,
          transportTitle: title,
        });

        return {
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          key: upperTrkorr,
          displayKey: upperTrkorr,
          title,
          url,
          scope,
          host: SAP_TRANSPORT_TRACKER_HOST,
        } satisfies SapAdeThreadIssueSummary;
      },
    );

    const linkSapTransportIssue: NonNullable<SapAdeHostServicesShape["linkSapTransportIssue"]> = (
      input,
    ) => linkSapTransportIssueImpl(input).pipe(Effect.orElseSucceed((): null => null));

    const inFlightTransportIssueSyncs = new Set<string>();
    const syncedTransportIssueWorktrees = new Set<string>();

    const syncSapTransportIssuesFromEvent = (event: OrchestrationV2DomainEvent) =>
      Effect.sync(() => {
        const payload = event.payload;
        if (!isThreadPayload(payload)) return;
        if (event.type === "thread.deleted") {
          const prefix = `${payload.id}:`;
          for (const key of syncedTransportIssueWorktrees) {
            if (key.startsWith(prefix)) syncedTransportIssueWorktrees.delete(key);
          }
          return;
        }
        if (
          payload.deletedAt !== null ||
          payload.archivedAt !== null ||
          payload.worktreePath === null ||
          payload.worktreePath.length === 0 ||
          payload.issues === undefined ||
          payload.issues.length === 0
        ) {
          return;
        }
        const bridge = getActiveSapTransportTrackerBridge();
        const syncTransport = bridge?.syncIssueTransportToSapWorkspace;
        if (syncTransport === undefined) return;

        const canonicalWorktree = SapAdeHttp.canonicalWorkspacePath(payload.worktreePath);
        const isDirectTrigger =
          event.type === "thread.created" || event.type === "thread.issue-synced";

        for (const issue of payload.issues) {
          if (issue.tracker !== SAP_TRANSPORT_TRACKER_KIND) continue;
          const scope = normalizeSapTransportScope(issue.scope);
          const transportNumber = normalizeSapTransportKey(issue.key);
          if (scope.length === 0 || transportNumber.length === 0) continue;
          const guardKey = `${payload.id}:${scope}:${transportNumber}`;
          const worktreeKey = `${guardKey}:${canonicalWorktree}`;
          if (inFlightTransportIssueSyncs.has(guardKey)) continue;
          if (!isDirectTrigger && syncedTransportIssueWorktrees.has(worktreeKey)) continue;

          inFlightTransportIssueSyncs.add(guardKey);
          void syncTransport({
            threadId: payload.id,
            projectId: payload.projectId,
            worktreePath: canonicalWorktree,
            scope,
            transportNumber,
          })
            .then(() => {
              syncedTransportIssueWorktrees.add(worktreeKey);
            })
            .catch(() => undefined)
            .finally(() => {
              inFlightTransportIssueSyncs.delete(guardKey);
            });
        }
      });

    const syncSapThreadAutoGroupFromEvent = Effect.fn(
      "SapAdeHostServices.syncSapThreadAutoGroupFromEvent",
    )((event: OrchestrationV2DomainEvent) => {
      const payload = event.payload;
      if (!isThreadPayload(payload) || event.type === "thread.deleted") return Effect.void;
      if (
        payload.deletedAt !== null ||
        payload.archivedAt !== null ||
        !isListedThreadLineage(payload.lineage) ||
        payload.delegatedFrom != null ||
        payload.workflowRun != null ||
        payload.issues === undefined ||
        payload.issues.length === 0
      ) {
        return Effect.void;
      }
      const hasGroupingIssue = payload.issues.some(
        (issue) => issue.tracker === "jira" || issue.tracker === SAP_TRANSPORT_TRACKER_KIND,
      );
      if (!hasGroupingIssue) return Effect.void;
      return syncSapThreadAutoGroup({ threadId: payload.id }).pipe(Effect.asVoid);
    });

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
            snapshot.threads.map((thread): SapAdeThreadRecord => {
              const issues = mapThreadIssues(thread.issues);
              return {
                id: thread.id,
                projectId: thread.projectId,
                title: thread.title,
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                archivedAt: isoOrNull(thread.archivedAt),
                deletedAt: isoOrNull(thread.deletedAt),
                ...(issues === undefined ? {} : { issues }),
              };
            }),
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
            syncSapTransportIssuesFromEvent(event).pipe(
              Effect.andThen(syncSapThreadAutoGroupFromEvent(event)),
              Effect.andThen(toThreadEvent(event)),
              Effect.flatMap((workspaceEvent) =>
                workspaceEvent === null ? Effect.void : Effect.sync(() => listener(workspaceEvent)),
              ),
            ),
          ),
          Effect.orDie,
          Effect.forkScoped,
          Effect.asVoid,
        ),
      linkTransportJiraIssue,
      linkSapTransportIssue,
      syncSapThreadAutoGroup,
      getSourceControlWritingStyle,
    };

    return services;
  }),
);

export const sapPullRequestBridgeLifecycleLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    let commandSeq = 0;

    const linker: SapPullRequestThreadLinker = {
      linkAndSync: Effect.fn("SapAde.sapPullRequestThreadLinker.linkAndSync")(function* (input) {
        const snapshot = yield* projections
          .getShellSnapshot()
          .pipe(Effect.orElseSucceed(() => null));
        if (snapshot === null) return false;

        const activeThreads = snapshot.threads.filter(
          (candidate) => candidate.deletedAt === null && candidate.archivedAt === null,
        );

        let target = undefined;
        if (input.worktreePath !== undefined && input.worktreePath.trim().length > 0) {
          const expectedPath = SapAdeHttp.canonicalWorkspacePath(input.worktreePath);
          target = activeThreads.find(
            (candidate) =>
              candidate.worktreePath !== null &&
              SapAdeHttp.canonicalWorkspacePath(candidate.worktreePath) === expectedPath,
          );
        }
        if (target === undefined && input.branch !== undefined && input.branch.trim().length > 0) {
          const expectedBranch = input.branch.trim();
          const allowedProjectIds =
            input.projectIds !== undefined && input.projectIds.length > 0
              ? new Set(input.projectIds)
              : input.projectId !== undefined
                ? new Set([input.projectId])
                : null;
          target = activeThreads.find(
            (candidate) =>
              candidate.branch === expectedBranch &&
              (allowedProjectIds === null || allowedProjectIds.has(candidate.projectId)),
          );
        }
        if (target === undefined) return false;

        const normalizedHost = input.host.trim().toLowerCase();
        const normalizedRepository = input.repository.trim().toLowerCase();
        const dismissed = target.pullRequests?.some(
          (link) =>
            link.source === "stack-dismissed" &&
            link.host.trim().toLowerCase() === normalizedHost &&
            link.repository.trim().toLowerCase() === normalizedRepository &&
            link.number === input.number,
        );
        if (dismissed === true) return true;

        const seq = ++commandSeq;
        const commandBase = `sap-pr:${input.repository}:${input.number}:${target.id}`;
        const linked = yield* orchestrator
          .dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`${commandBase}:link:${input.snapshot.syncedAt}:${seq}`),
            threadId: target.id,
            host: input.host,
            repository: input.repository,
            number: input.number,
            url: input.url,
            source: "created",
          })
          .pipe(Effect.isSuccess);
        if (!linked) return false;

        return yield* orchestrator
          .dispatch({
            type: "thread.pull-request-link.sync",
            commandId: CommandId.make(`${commandBase}:sync:${input.snapshot.syncedAt}:${seq}`),
            threadId: target.id,
            host: input.host,
            repository: input.repository,
            number: input.number,
            url: input.url,
            snapshot: input.snapshot,
            stack: input.stack,
          })
          .pipe(Effect.isSuccess);
      }),
    };

    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const prBridge = SapAdeHttp.getActiveSapPrBridge();
        const adapter = prBridge === null ? null : createSapPullRequestBridgeAdapter({ prBridge });
        const wakeReactor =
          prBridge === null
            ? null
            : createSapPrAgentWakeReactor({
                prBridge,
                orchestrator,
                projections,
                canonicalizePath: SapAdeHttp.canonicalWorkspacePath,
              });
        registerActiveSapPullRequestBridge(adapter);
        registerActiveSapPullRequestThreadLinker(linker);
        if (wakeReactor !== null) {
          yield* wakeReactor.start();
        }
        return { adapter, wakeReactor };
      }),
      ({ adapter, wakeReactor }) =>
        Effect.sync(() => {
          wakeReactor?.dispose();
          if (getActiveSapPullRequestBridge() === adapter) {
            registerActiveSapPullRequestBridge(null);
          }
          if (getActiveSapPullRequestThreadLinker() === linker) {
            registerActiveSapPullRequestThreadLinker(null);
          }
        }),
    );
  }),
);

export const makeLayer = <E, R>(
  projectionStoreLayer: Layer.Layer<ProjectionStore.ProjectionStoreV2, E, R>,
) =>
  Layer.unwrap(
    Effect.flatMap(FeatureFlags.FeatureFlags, (flags) =>
      flags.sapAde
        ? Effect.succeed(
            sapPullRequestBridgeLifecycleLayer.pipe(
              Layer.provideMerge(SapAdeHttp.layer.pipe(Layer.provide(hostServicesLayer))),
              Layer.provide(projectionStoreLayer),
            ),
          )
        : Effect.succeed(Layer.empty),
    ),
  );

export const layer = makeLayer(ProjectionStore.layer);

export const getActiveSapPrBridge = SapAdeHttp.getActiveSapPrBridge;
export const resolveSapPrWritingStyleForHost = SapAdeHttp.resolveEffectiveSapPrWritingStyle;
