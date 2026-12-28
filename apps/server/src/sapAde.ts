import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { SecretReference as SecretReferenceSchema } from "@t3tools/contracts/secretReference";
import * as SapAdeHttp from "@sap-ade/t3-adapter";
import type {
  SapAdeAuthenticatedClient,
  SapAdeHostServicesShape,
  SapAdeThreadIssueSummary,
  SapAdeThreadRecord,
  SapAdeWorkspaceDomainEvent,
} from "@sap-ade/t3-adapter";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  getActiveSapTransportTrackerBridge,
  normalizeSapTransportKey,
  normalizeSapTransportScope,
  sapTransportIssueUrl,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import * as SecretResolverCore from "@t3tools/secret-provider-core/server/SecretResolver";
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
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "./persistence/IssueTrackerBindings.ts";
import { createSapPullRequestBridgeAdapter } from "./pullRequest/sapPullRequestBridgeAdapter.ts";
import {
  getActiveSapPullRequestThreadLinker,
  registerActiveSapPullRequestThreadLinker,
  type SapPullRequestThreadLinker,
} from "./pullRequest/sapPullRequestCoexistence.ts";
import { createSapPrAgentWakeReactor } from "./sapAde/SapPrAgentWakeReactor.ts";
import * as ServerSettings from "./serverSettings.ts";

const isoOrNull = (v: string | DateTime.Utc | null) =>
  v === null ? null : typeof v === "string" ? v : DateTime.formatIso(v);
const toClient = (s: EnvironmentAuth.AuthenticatedSession): SapAdeAuthenticatedClient => ({
  sessionId: s.sessionId,
  scopes: new Set(s.scopes),
});
const isThreadPayload = (p: OrchestrationV2DomainEvent["payload"]): p is OrchestrationV2AppThread =>
  "worktreePath" in p && "projectId" in p && "title" in p;
const decodeSecretRef = Schema.decodeUnknownOption(SecretReferenceSchema);

class SapAdeWorktreeFailure extends Schema.TaggedError<SapAdeWorktreeFailure>()(
  "SapAdeWorktreeFailure",
  {
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `SAP ADE could not create the git worktree: ${String(this.cause)}`;
  }
}

const resourcesRootFor = (p: string | undefined) => {
  if (!p) return undefined;
  const sep = p.includes("\\") ? "\\" : "/";
  const parts = p.split(sep);
  const idx = parts.lastIndexOf("resource-monitor");
  return idx <= 0 ? undefined : parts.slice(0, idx).join(sep);
};

const mapIssues = (
  issues?: ReadonlyArray<ThreadIssueLink>,
): ReadonlyArray<SapAdeThreadIssueSummary> | undefined =>
  issues?.map(({ tracker, key, displayKey, title, url, scope, host }) => ({
    tracker,
    key,
    displayKey,
    title,
    url,
    scope,
    host,
  }));

const extractJiraKeys = (text: string, scopes: ReadonlyArray<string>): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const add = (m: Iterable<RegExpMatchArray>) => {
    for (const r of m) {
      const k = r[0]?.trim().toUpperCase();
      if (k) seen.add(k);
    }
  };
  const valid = scopes.map((s) => s.trim()).filter((s) => /^[A-Za-z][A-Za-z0-9]*$/.test(s));
  if (valid.length) add(text.matchAll(new RegExp(`\\b(?:${valid.join("|")})-\\d+\\b`, "gi")));
  add(text.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/gi));
  return [...seen];
};

const isActiveListedThread = (
  t: Pick<
    OrchestrationV2AppThread,
    "lineage" | "delegatedFrom" | "workflowRun" | "archivedAt" | "deletedAt"
  >,
) =>
  isListedThreadLineage(t.lineage) &&
  t.delegatedFrom == null &&
  t.workflowRun == null &&
  t.archivedAt === null &&
  t.deletedAt === null;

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
    const issueBindings = yield* Effect.serviceOption(
      IssueTrackerBindings.IssueTrackerBindingsRepository,
    );

    const resourcesPath =
      (globalThis as { readonly process?: { readonly resourcesPath?: string } }).process
        ?.resourcesPath ??
      (config.mode === "desktop" ? resourcesRootFor(config.resourceMonitorPath) : undefined);

    const resolveTargetThread = Effect.fn("SapAdeHostServices.resolveTargetThread")(
      function* (input: {
        readonly threadId?: ThreadId | undefined;
        readonly worktreePath?: string | undefined;
      }) {
        if (input.threadId) {
          const d = yield* projections
            .findThread(input.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (d && d.deletedAt === null && d.archivedAt === null)
            return { id: d.id, projectId: d.projectId };
        }
        if (input.worktreePath) {
          const exp = SapAdeHttp.canonicalWorkspacePath(input.worktreePath);
          const snap = yield* projections.getShellSnapshot().pipe(Effect.orElseSucceed(() => null));
          const m = snap?.threads.find(
            (c) =>
              c.deletedAt === null &&
              c.archivedAt === null &&
              c.worktreePath !== null &&
              SapAdeHttp.canonicalWorkspacePath(c.worktreePath) === exp,
          );
          if (m) return { id: m.id, projectId: m.projectId };
        }
        return null;
      },
    );

    const autoGroupSerializer = SapAdeHttp.createSapThreadAutoGroupSerializer();

    const syncAutoGroupOnce = Effect.fn("SapAdeHostServices.syncAutoGroupOnce")(function* (
      threadId: ThreadId,
      hint?: SapAdeHttp.SapThreadAutoGroupHint,
    ) {
      const cur = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (cur?.threadGroupsEnabled !== true) return false;
      const t = yield* projections.findThread(threadId).pipe(Effect.orElseSucceed(() => null));
      if (!t || !isActiveListedThread(t)) return false;
      const snap = yield* projections.getShellSnapshot().pipe(Effect.orElseSucceed(() => null));
      const plan = SapAdeHttp.computeSapThreadAutoGroupPlan({
        thread: {
          id: t.id,
          isListedTopLevel: true,
          archivedAt: t.archivedAt,
          deletedAt: t.deletedAt,
          group: t.group ?? null,
          issues: mapIssues(t.issues),
        },
        activeThreads: snap?.threads,
        hint,
      });
      return plan
        ? yield* orchestrator
            .dispatch({
              type: "thread.group.set",
              commandId: CommandId.make(plan.commandId),
              threadId: t.id,
              group: plan.group,
              expectedGroup: plan.expectedGroup,
            })
            .pipe(Effect.isSuccess)
        : false;
    });

    const syncSapThreadAutoGroupImpl = Effect.fn("SapAdeHostServices.syncSapThreadAutoGroup")(
      function* (
        input: Parameters<NonNullable<SapAdeHostServicesShape["syncSapThreadAutoGroup"]>>[0],
      ) {
        const target = yield* resolveTargetThread(input);
        if (!target) return false;
        const hint: SapAdeHttp.SapThreadAutoGroupHint | undefined =
          input.jiraKey !== undefined ||
          input.jiraTitle !== undefined ||
          input.transportId !== undefined ||
          input.transportTitle !== undefined
            ? {
                ...(input.jiraKey !== undefined ? { jiraKey: input.jiraKey } : {}),
                ...(input.jiraTitle !== undefined ? { jiraTitle: input.jiraTitle } : {}),
                ...(input.transportId !== undefined ? { transportId: input.transportId } : {}),
                ...(input.transportTitle !== undefined
                  ? { transportTitle: input.transportTitle }
                  : {}),
              }
            : undefined;
        const ctx = yield* Effect.context<never>();
        return yield* Effect.promise(() =>
          autoGroupSerializer.run(target.id, hint, (h) =>
            Effect.runPromiseWith(ctx)(syncAutoGroupOnce(target.id, h)),
          ),
        );
      },
    );
    const syncSapThreadAutoGroup: NonNullable<SapAdeHostServicesShape["syncSapThreadAutoGroup"]> = (
      input,
    ) => syncSapThreadAutoGroupImpl(input).pipe(Effect.orElseSucceed(() => false));

    const linkTransportJiraIssueImpl = Effect.fn("SapAdeHostServices.linkTransportJiraIssue")(
      function* (
        input: Parameters<NonNullable<SapAdeHostServicesShape["linkTransportJiraIssue"]>>[0],
      ) {
        if (
          Option.isNone(issueService) ||
          Option.isNone(threadIssueService) ||
          !input.transportText.trim()
        )
          return null;
        const target = yield* resolveTargetThread(input);
        if (!target) return null;
        const scopes: Array<string> = [];
        if (Option.isSome(issueBindings)) {
          const b = (yield* issueBindings.value
            .list(target.projectId)
            .pipe(Effect.orElseSucceed(() => new Map()))).get(target.projectId);
          if (b?.tracker === "jira") scopes.push(b.scope, ...(b.additionalScopes ?? []));
        }
        for (const key of extractJiraKeys(input.transportText, scopes)) {
          const ref = yield* issueService.value
            .projectScope(target.projectId, { key })
            .pipe(Effect.orElseSucceed(() => null));
          if (ref?.tracker !== "jira") continue;
          const meta = yield* issueService.value
            .linkMetadata({
              projectId: target.projectId,
              tracker: ref.tracker,
              host: ref.host,
              scope: ref.scope,
              key,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (!meta) continue;
          yield* threadIssueService.value.link({
            threadId: target.id,
            ref: {
              projectId: target.projectId,
              tracker: ref.tracker,
              host: ref.host,
              scope: ref.scope,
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
            tracker: ref.tracker,
            key,
            displayKey: meta.displayKey,
            title: meta.title,
            url: meta.url,
            scope: ref.scope,
            host: ref.host,
          } satisfies SapAdeThreadIssueSummary;
        }
        return null;
      },
    );
    const linkTransportJiraIssue: NonNullable<SapAdeHostServicesShape["linkTransportJiraIssue"]> = (
      input,
    ) => linkTransportJiraIssueImpl(input).pipe(Effect.orElseSucceed(() => null));

    const linkSapTransportIssueImpl = Effect.fn("SapAdeHostServices.linkSapTransportIssue")(
      function* (
        input: Parameters<NonNullable<SapAdeHostServicesShape["linkSapTransportIssue"]>>[0],
      ) {
        if (Option.isNone(threadIssueService)) return null;
        const key = normalizeSapTransportKey(input.transportNumber);
        const target = key ? yield* resolveTargetThread(input) : null;
        if (!target) return null;
        let scope = input.scope ? normalizeSapTransportScope(input.scope) : "";
        if (!scope) {
          const bridge = getActiveSapTransportTrackerBridge();
          if (bridge?.getProjectScopes) {
            const proj = (yield* projects.list().pipe(Effect.orElseSucceed(() => []))).find(
              (r) => r.projectId === target.projectId,
            );
            if (proj) {
              const ps = yield* Effect.promise(() =>
                bridge.getProjectScopes!({
                  id: proj.projectId,
                  workspaceRoot: proj.workspaceRoot,
                }).catch(() => [] as ReadonlyArray<string>),
              );
              if (ps[0]) scope = normalizeSapTransportScope(ps[0]);
            }
          }
          if (!scope && bridge) {
            const all = yield* Effect.promise(() =>
              bridge.getScopes().catch(() => ({ configured: false, scopes: [] })),
            );
            if (all.scopes[0]) scope = normalizeSapTransportScope(all.scopes[0].scope);
          }
        }
        if (!scope) return null;
        const title = input.transportText?.trim() || key;
        const url = sapTransportIssueUrl(scope, key);
        yield* threadIssueService.value.link({
          threadId: target.id,
          ref: {
            projectId: target.projectId,
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope,
            key,
          },
          url,
          displayKey: key,
          title,
          source: input.source ?? "manual",
        });
        yield* syncSapThreadAutoGroup({
          threadId: target.id,
          transportId: key,
          transportTitle: title,
        });
        return {
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          key,
          displayKey: key,
          title,
          url,
          scope,
          host: SAP_TRANSPORT_TRACKER_HOST,
        } satisfies SapAdeThreadIssueSummary;
      },
    );
    const linkSapTransportIssue: NonNullable<SapAdeHostServicesShape["linkSapTransportIssue"]> = (
      input,
    ) => linkSapTransportIssueImpl(input).pipe(Effect.orElseSucceed(() => null));

    const inFlightSync = new Set<string>();
    const syncedWorktrees = new Set<string>();

    const handleDomainEvent = Effect.fn("SapAdeHostServices.handleDomainEvent")(function* (
      event: OrchestrationV2DomainEvent,
    ) {
      const p = event.payload;
      if (!isThreadPayload(p)) return null;
      if (event.type === "thread.deleted") {
        for (const k of syncedWorktrees) if (k.startsWith(`${p.id}:`)) syncedWorktrees.delete(k);
        if (p.worktreePath === null)
          return {
            type: "workspace.removed",
            threadId: p.id,
            projectId: p.projectId,
          } satisfies SapAdeWorkspaceDomainEvent;
        const path = SapAdeHttp.canonicalWorkspacePath(p.worktreePath);
        const survives = (yield* projections.getShellSnapshot().pipe(Effect.orDie)).threads.some(
          (c) =>
            c.id !== p.id &&
            c.deletedAt === null &&
            c.archivedAt === null &&
            c.worktreePath !== null &&
            SapAdeHttp.canonicalWorkspacePath(c.worktreePath) === path,
        );
        return {
          type: survives ? "workspace.changed" : "workspace.removed",
          threadId: p.id,
          projectId: p.projectId,
          path,
        } satisfies SapAdeWorkspaceDomainEvent;
      }
      if (p.deletedAt === null && p.archivedAt === null && p.issues?.length) {
        const syncFn = p.worktreePath
          ? getActiveSapTransportTrackerBridge()?.syncIssueTransportToSapWorkspace
          : undefined;
        if (syncFn && p.worktreePath) {
          const wt = SapAdeHttp.canonicalWorkspacePath(p.worktreePath);
          const direct = event.type === "thread.created" || event.type === "thread.issue-synced";
          for (const i of p.issues) {
            if (i.tracker !== SAP_TRANSPORT_TRACKER_KIND) continue;
            const scope = normalizeSapTransportScope(i.scope);
            const tr = normalizeSapTransportKey(i.key);
            const gk = `${p.id}:${scope}:${tr}`,
              wk = `${gk}:${wt}`;
            if (!scope || !tr || inFlightSync.has(gk) || (!direct && syncedWorktrees.has(wk)))
              continue;
            inFlightSync.add(gk);
            void syncFn({
              threadId: p.id,
              projectId: p.projectId,
              worktreePath: wt,
              scope,
              transportNumber: tr,
            })
              .then(() => {
                syncedWorktrees.add(wk);
              })
              .catch(() => undefined)
              .finally(() => {
                inFlightSync.delete(gk);
              });
          }
        }
        if (
          isActiveListedThread(p) &&
          p.issues.some((i) => i.tracker === "jira" || i.tracker === SAP_TRANSPORT_TRACKER_KIND)
        ) {
          yield* syncSapThreadAutoGroup({ threadId: p.id });
        }
      }
      return p.worktreePath === null
        ? ({
            type: "workspace.changed",
            threadId: p.id,
            projectId: p.projectId,
          } satisfies SapAdeWorkspaceDomainEvent)
        : ({
            type: "workspace.changed",
            threadId: p.id,
            projectId: p.projectId,
            path: SapAdeHttp.canonicalWorkspacePath(p.worktreePath),
          } satisfies SapAdeWorkspaceDomainEvent);
    });

    const logSecretFail =
      <A>(msg: string, fallback: A) =>
      (cause: { readonly _tag: string }) =>
        Effect.logWarning(msg, { errorTag: cause._tag }).pipe(Effect.as(fallback));

    const services: SapAdeHostServicesShape = {
      mode: config.mode,
      stateDir: config.stateDir,
      secretsDir: config.secretsDir,
      ...(resourcesPath !== undefined ? { resourcesPath } : {}),
      authenticateHttp: (req) =>
        auth.authenticateHttpRequest(req).pipe(
          Effect.map(toClient),
          Effect.orElseSucceed(() => null),
        ),
      authenticateWsUpgrade: (req) =>
        auth.authenticateWebSocketUpgrade(req, "media").pipe(
          Effect.map(toClient),
          Effect.orElseSucceed(() => null),
        ),
      resolveMcpSessionToken: (token) =>
        mcpSessions
          .resolve(token)
          .pipe(
            Effect.map((s) =>
              s?.thread
                ? { threadId: s.thread.threadId, providerSessionId: s.thread.providerSessionId }
                : null,
            ),
          ),
      serverSecretStore: {
        get: (n) =>
          secretStore
            .get(n)
            .pipe(
              Effect.map(Option.getOrNull),
              Effect.catch(logSecretFail("SAP ADE could not read a server secret.", null)),
            ),
        set: (n, b) =>
          secretStore
            .set(n, b)
            .pipe(
              Effect.as(true),
              Effect.catch(logSecretFail("SAP ADE could not store a server secret.", false)),
            ),
        remove: (n) =>
          secretStore
            .remove(n)
            .pipe(
              Effect.as(true),
              Effect.catch(logSecretFail("SAP ADE could not remove a server secret.", false)),
            ),
        isAvailable: () => {
          const dir = secretStore.directory;
          const dirOk =
            dir && Option.isSome(fileSystem)
              ? fileSystem.value.stat(dir).pipe(
                  Effect.flatMap((i) =>
                    i.type === "Directory"
                      ? fileSystem.value
                          .access(dir, { readable: true, writable: true })
                          .pipe(Effect.as(true))
                      : Effect.succeed(false),
                  ),
                  Effect.orElseSucceed(() => false),
                )
              : Effect.succeed(true);
          return dirOk.pipe(
            Effect.flatMap((ok) =>
              ok
                ? secretStore.get("sap-ade.health-probe").pipe(
                    Effect.as(true),
                    Effect.orElseSucceed(() => false),
                  )
                : Effect.succeed(false),
            ),
          );
        },
      },
      resolveExternalSecret: (reference) =>
        settings.getSettings.pipe(
          Effect.flatMap((cur) => {
            const cands = Object.keys(cur.secretProviders).flatMap((provider) =>
              Option.match(decodeSecretRef({ provider, reference }), {
                onNone: () => [],
                onSome: (v) => [v],
              }),
            );
            return cands.length
              ? secretResolver
                  .read(cands)
                  .pipe(Effect.map((vs) => vs.find((v): v is string => Boolean(v)) ?? null))
              : Effect.succeed(null);
          }),
          Effect.orElseSucceed(() => null),
        ),
      hasExternalSecretProviders: () =>
        settings.getSettings.pipe(
          Effect.map((c) => Object.keys(c.secretProviders).length > 0),
          Effect.orElseSucceed(() => false),
        ),
      getSourceControlWritingStyle: () =>
        settings.getSettings.pipe(
          Effect.map(({ sourceControlWritingStyle: s }) => ({
            mode: s.mode,
            customInstructions: s.customInstructions,
            followChangeRequestTemplates: s.followChangeRequestTemplates,
          })),
          Effect.orElseSucceed(() => null),
        ),
      listProjects: () =>
        projects.list().pipe(
          Effect.map((rows) =>
            rows.map((r) => ({
              id: r.projectId,
              title: r.title,
              workspaceRoot: r.workspaceRoot,
              deletedAt: isoOrNull(r.deletedAt),
            })),
          ),
          Effect.orDie,
        ),
      listActiveThreads: () =>
        projections.getShellSnapshot().pipe(
          Effect.map((s) =>
            s.threads.map((t): SapAdeThreadRecord => {
              const issues = mapIssues(t.issues);
              return {
                id: t.id,
                projectId: t.projectId,
                title: t.title,
                branch: t.branch,
                worktreePath: t.worktreePath,
                archivedAt: isoOrNull(t.archivedAt),
                deletedAt: isoOrNull(t.deletedAt),
                ...(issues ? { issues } : {}),
              };
            }),
          ),
          Effect.orDie,
        ),
      findThread: (id) =>
        projections.findThread(id).pipe(
          Effect.map((t): SapAdeThreadRecord | null => {
            if (!t) return null;
            const issues = mapIssues(t.issues);
            return {
              id: t.id,
              projectId: t.projectId,
              title: t.title,
              branch: t.branch,
              worktreePath: t.worktreePath,
              archivedAt: isoOrNull(t.archivedAt),
              deletedAt: isoOrNull(t.deletedAt),
              sapPrLinks: (t.pullRequests ?? [])
                .filter((l) => l.host === SAP_PR_HOST)
                .map((l) => ({ profileId: parseSapPrProfileId(l.repository), number: l.number })),
              ...(issues ? { issues } : {}),
            };
          }),
          Effect.orDie,
        ),
      createGitWorktree: (i) =>
        git
          .createWorktree({
            cwd: i.projectCwd,
            refName: i.branch,
            path: i.path ?? null,
            ...(i.newBranch !== undefined ? { newRefName: i.newBranch } : {}),
          })
          .pipe(
            Effect.map((r) => ({ worktreePath: r.worktree.path, branch: r.worktree.refName })),
            Effect.mapError((cause) => new SapAdeWorktreeFailure({ cause })),
          ),
      subscribeWorkspaceEvents: (listener) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.runForEach((ev) =>
            handleDomainEvent(ev).pipe(
              Effect.flatMap((we) => (we ? Effect.sync(() => listener(we)) : Effect.void)),
            ),
          ),
          Effect.orDie,
          Effect.forkScoped,
          Effect.asVoid,
        ),
      linkTransportJiraIssue,
      linkSapTransportIssue,
      syncSapThreadAutoGroup,
    };
    return services;
  }),
);

export const sapPullRequestBridgeLifecycleLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    let seq = 0;

    const linker: SapPullRequestThreadLinker = {
      linkAndSync: Effect.fn("SapAde.sapPullRequestThreadLinker.linkAndSync")(function* (i) {
        const snap = yield* projections.getShellSnapshot().pipe(Effect.orElseSucceed(() => null));
        const active =
          snap?.threads.filter((c) => c.deletedAt === null && c.archivedAt === null) ?? [];
        const expPath = i.worktreePath?.trim()
          ? SapAdeHttp.canonicalWorkspacePath(i.worktreePath)
          : null;
        let target = expPath
          ? active.find(
              (c) =>
                c.worktreePath !== null &&
                SapAdeHttp.canonicalWorkspacePath(c.worktreePath) === expPath,
            )
          : undefined;
        if (!target && i.branch?.trim()) {
          const allowed = i.projectIds?.length
            ? new Set(i.projectIds)
            : i.projectId
              ? new Set([i.projectId])
              : null;
          target = active.find(
            (c) => c.branch === i.branch!.trim() && (!allowed || allowed.has(c.projectId)),
          );
        }
        if (!target) return false;
        const h = i.host.trim().toLowerCase(),
          r = i.repository.trim().toLowerCase();
        if (
          target.pullRequests?.some(
            (l) =>
              l.source === "stack-dismissed" &&
              l.host.trim().toLowerCase() === h &&
              l.repository.trim().toLowerCase() === r &&
              l.number === i.number,
          )
        ) {
          return true;
        }
        const n = ++seq;
        const base = `sap-pr:${i.repository}:${i.number}:${target.id}`;
        const linked = yield* orchestrator
          .dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`${base}:link:${i.snapshot.syncedAt}:${n}`),
            threadId: target.id,
            host: i.host,
            repository: i.repository,
            number: i.number,
            url: i.url,
            source: "created",
          })
          .pipe(Effect.isSuccess);
        return (
          linked &&
          (yield* orchestrator
            .dispatch({
              type: "thread.pull-request-link.sync",
              commandId: CommandId.make(`${base}:sync:${i.snapshot.syncedAt}:${n}`),
              threadId: target.id,
              host: i.host,
              repository: i.repository,
              number: i.number,
              url: i.url,
              snapshot: i.snapshot,
              stack: i.stack,
            })
            .pipe(Effect.isSuccess))
        );
      }),
    };

    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const prBridge = SapAdeHttp.getActiveSapPrBridge();
        const adapter = prBridge ? createSapPullRequestBridgeAdapter({ prBridge }) : null;
        const wakeReactor = prBridge
          ? createSapPrAgentWakeReactor({
              prBridge,
              orchestrator,
              projections,
              canonicalizePath: SapAdeHttp.canonicalWorkspacePath,
            })
          : null;
        registerActiveSapPullRequestBridge(adapter);
        registerActiveSapPullRequestThreadLinker(linker);
        if (wakeReactor) yield* wakeReactor.start();
        return { adapter, wakeReactor };
      }),
      ({ adapter, wakeReactor }) =>
        Effect.sync(() => {
          wakeReactor?.dispose();
          if (getActiveSapPullRequestBridge() === adapter) registerActiveSapPullRequestBridge(null);
          if (getActiveSapPullRequestThreadLinker() === linker)
            registerActiveSapPullRequestThreadLinker(null);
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
