// oxlint-disable t3code/no-mock-soup-in-tests -- isolated IssueService and IssuesToolkit coexistence tests fake persistence and orchestrator layers that have no in-memory testkit.
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";
import {
  EnvironmentId,
  IssueTrackerAccountId,
  IssueTrackerKind,
  type IssueTrackerProjectBinding,
  ProviderInstanceId,
  SourceControlProviderKind,
  ThreadId,
  type OrchestrationProjectShell,
  type ProjectId,
} from "@t3tools/contracts";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  parseSapTransportIssueUrl,
  registerActiveSapTransportTrackerBridge,
  sapTransportIssueUrl,
  type SapTransportTrackerBridge,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import * as SapTransportDriver from "@t3tools/issue-tracker-sap-transport/server/driver";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import {
  IssueTrackerError,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import { v2PullRequestThread } from "../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as IssuesHandlers from "../mcp/toolkits/issues/handlers.ts";
import { IssuesToolkit } from "../mcp/toolkits/issues/tools.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

const JIRA = IssueTrackerKind.make("jira");
const GITLAB = IssueTrackerKind.make("gitlab");
const JIRA_HOST = "atlassian.net";
const JIRA_WORKSPACE = "jira.example.com";

function project(input: {
  readonly id: string;
  readonly repository?: string;
  readonly provider?: string;
  readonly host?: string;
}): OrchestrationProjectShell {
  const host = input.host ?? "gitlab.example.com";
  return {
    id: input.id as ProjectId,
    title: input.id,
    workspaceRoot: `/w/${input.id}`,
    ...(input.repository
      ? {
          repositoryIdentity: {
            canonicalKey: normalizeGitRemoteUrl(`https://${host}/${input.repository}.git`),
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
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

function fakeDetail(input: {
  readonly key: string;
  readonly displayKey?: string;
  readonly url: string;
  readonly title?: string;
}): TrackerIssueDetail {
  return {
    key: input.key,
    displayKey: input.displayKey ?? input.key,
    title: input.title ?? `Issue ${input.key}`,
    url: input.url,
    author: null,
    state: { category: "open", name: "Open" },
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-02T00:00:00Z",
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    body: "",
    viewer: "demo-user",
    viewerPermissions: {
      setState: true,
      comment: true,
      edit: true,
      labels: true,
      assignees: true,
    },
    states: [],
    comments: [],
    commentsCursor: null,
    events: [],
    linkedPullRequests: [],
  };
}

function fakeGitLabTracker(overrides: Partial<IssueTrackerApi> = {}): IssueTrackerApi {
  return {
    kind: GITLAB,
    capabilities: {
      create: true,
      edit: true,
      comment: true,
      labels: true,
      assignees: true,
      reactions: false,
      templates: false,
      linkedPullRequests: true,
      events: true,
      search: true,
    },
    getViewer: () => Effect.succeed("demo-user"),
    listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
    getIssue: (input) =>
      Effect.succeed(
        fakeDetail({
          key: input.key,
          displayKey: `#${input.key}`,
          url: `https://gitlab.example.com/${input.scope}/-/issues/${input.key}`,
        }),
      ),
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    ...overrides,
  };
}

function fakeJiraTracker(overrides: Partial<IssueTrackerApi> = {}): StandaloneIssueTrackerApi {
  const defaultGetIssue: IssueTrackerApi["getIssue"] = (input) =>
    Effect.succeed(
      fakeDetail({
        key: input.key,
        url: `https://${JIRA_WORKSPACE}/browse/${input.key}`,
        title: `Jira ${input.key}`,
      }),
    );
  return {
    kind: JIRA,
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
      tracker: JIRA,
      displayName: "Jira",
      host: JIRA_HOST,
      scopeNoun: "project",
      credential: { label: "API token", helpUrl: null },
    },
    parseIssueUrl: (url) => {
      const match = /^\/browse\/([A-Z][A-Z0-9_]*-[1-9][0-9]*)\/?$/iu.exec(url.pathname);
      if (match === null) return null;
      const key = match[1]!.toUpperCase();
      const scope = key.split("-")[0]!;
      return {
        host: JIRA_HOST,
        workspace: url.hostname.toLowerCase(),
        scope,
        key,
      };
    },
    probeCredential: () => Effect.succeed({ account: "demo-user", scopes: [] }),
    getViewer: () => Effect.succeed("demo-user"),
    listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
    getIssue: defaultGetIssue,
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    ...overrides,
  };
}

function registerSapBridge(input: {
  readonly projectScopes: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly onGetTransport?: (req: { readonly scope: string; readonly key: string }) => void;
}) {
  const bridge: SapTransportTrackerBridge = {
    getScopes: async () => ({
      configured: true,
      scopes: [
        {
          scope: "dev_100",
          profileId: "prof-dev-100",
          system: "DEV",
          client: "100",
          label: "DEV (100)",
          user: "DEMOUSER",
          env: "DEV",
          writable: true,
        },
      ],
    }),
    getProjectScopes: async (proj) => input.projectScopes[proj.id] ?? [],
    isReadOnlyMode: () => false,
    listTransports: async () => ({
      viewer: "DEMOUSER",
      items: [],
      nextCursor: null,
    }),
    getTransport: async (req) => {
      input.onGetTransport?.(req);
      return {
        viewer: "DEMOUSER",
        writable: true,
        key: req.key,
        title: `Transport ${req.key}`,
        status: "D",
        requestType: "K",
        requestTypeLabel: "Workbench",
        owner: "DEMOUSER",
        targetSystem: "TEST",
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-02T00:00:00Z",
        tasks: [],
        objects: [],
        importHistory: null,
      };
    },
    createTransport: async (req) => ({
      key: "DEVK900999",
      title: req.title,
      status: "D",
      owner: "DEMOUSER",
    }),
  };
  registerActiveSapTransportTrackerBridge(bridge);
}

function makeService(input: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly trackers: ReadonlyArray<IssueTrackerApi>;
  readonly bindings?: Record<string, IssueTrackerProjectBinding>;
}) {
  const byId = new Map(input.projects.map((p) => [p.id, p]));
  const bound = new Map(
    Object.entries(input.bindings ?? {}).map(([id, binding]) => [id as ProjectId, binding]),
  );
  const deps = Layer.mergeAll(
    Layer.succeed(
      IssueTrackerRegistry.IssueTrackerRegistry,
      IssueTrackerRegistry.fromTrackers(input.trackers),
    ),
    Layer.mock(ProjectService.ProjectService)({
      listShells: () => Effect.succeed(input.projects),
      getShell: (id) => Effect.succeed(Option.fromNullishOr(byId.get(id))),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () => Effect.succeed(null),
    }),
    Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
      list: (projectId) =>
        Effect.succeed(
          projectId === undefined
            ? bound
            : bound.has(projectId)
              ? new Map([[projectId, bound.get(projectId)!]])
              : new Map(),
        ),
    }),
  );
  return IssueService.IssueService.pipe(
    Effect.provide(IssueService.layer.pipe(Layer.provide(deps))),
  );
}

afterEach(() => {
  registerActiveSapTransportTrackerBridge(null);
});

describe("IssueService SAP CTS + Jira + GitLab coexistence", () => {
  it.effect(
    "routes Jira keys from an unbound SAP project to Jira via default-account binding without calling sap-transport",
    () =>
      Effect.gen(function* () {
        const sapTransportCalls: Array<string> = [];
        registerSapBridge({
          projectScopes: { p_sap: ["dev_100"] },
          onGetTransport: (req) => sapTransportCalls.push(`${req.scope}:${req.key}`),
        });
        const sapTracker = yield* SapTransportDriver.make;
        const service = yield* makeService({
          projects: [project({ id: "p_sap" }), project({ id: "p_other" })],
          trackers: [fakeJiraTracker(), sapTracker],
          bindings: {
            p_other: { tracker: JIRA, scope: "DEMO" },
          },
        });

        const scope = yield* service.projectScope("p_sap" as ProjectId, { key: "DEMO-1496" });
        expect(scope).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEMO",
        });

        const detail = yield* service.detail({ ...scope, key: "DEMO-1496" });
        expect(detail).toMatchObject({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEMO",
          key: "DEMO-1496",
          writable: true,
        });

        const link = yield* service.linkMetadata({ ...scope, key: "DEMO-1496" });
        expect(link).toEqual({
          title: "Jira DEMO-1496",
          url: `https://${JIRA_WORKSPACE}/browse/DEMO-1496`,
          displayKey: "DEMO-1496",
        });
        expect(sapTransportCalls).toEqual([]);
      }),
  );

  it.effect(
    "routes Jira, GitLab, and CTS keys cleanly on a SAP project with GitLab + sap-transport and no explicit Jira binding",
    () =>
      Effect.gen(function* () {
        const sapTransportCalls: Array<string> = [];
        registerSapBridge({
          projectScopes: { p_sap: ["dev_100"] },
          onGetTransport: (req) => sapTransportCalls.push(`${req.scope}:${req.key}`),
        });
        const sapTracker = yield* SapTransportDriver.make;
        const service = yield* makeService({
          projects: [
            project({
              id: "p_sap",
              repository: "org/sap-repo",
              provider: "gitlab",
              host: "gitlab.example.com",
            }),
            project({ id: "p_other" }),
          ],
          trackers: [fakeGitLabTracker(), fakeJiraTracker(), sapTracker],
          bindings: {
            p_other: { tracker: JIRA, scope: "DEMO" },
          },
        });

        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "DEMO-1496" })).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEMO",
        });
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "#74" })).toEqual({
          projectId: "p_sap",
          tracker: GITLAB,
          host: "gitlab.example.com",
          scope: "org/sap-repo",
        });
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "74" })).toEqual({
          projectId: "p_sap",
          tracker: GITLAB,
          host: "gitlab.example.com",
          scope: "org/sap-repo",
        });
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "DEVK900123" })).toEqual({
          projectId: "p_sap",
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev_100",
        });
        expect(sapTransportCalls).toEqual([]);
      }),
  );

  it.effect(
    "routes CTS, Jira, and GitLab keys cleanly when a SAP project has Jira + sap-transport + GitLab",
    () =>
      Effect.gen(function* () {
        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const service = yield* makeService({
          projects: [
            project({
              id: "p_sap",
              repository: "org/sap-repo",
              provider: "gitlab",
              host: "gitlab.example.com",
            }),
          ],
          trackers: [fakeGitLabTracker(), fakeJiraTracker(), sapTracker],
          bindings: {
            p_sap: { tracker: JIRA, scope: "DEMO" },
          },
        });

        for (const ctsKey of ["DEVK900123", "devk900123", "sap://transport/DEVK900123"]) {
          expect(yield* service.projectScope("p_sap" as ProjectId, { key: ctsKey })).toEqual({
            projectId: "p_sap",
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "dev_100",
          });
        }
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "DEMO-1496" })).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEMO",
        });
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "#74" })).toEqual({
          projectId: "p_sap",
          tracker: GITLAB,
          host: "gitlab.example.com",
          scope: "org/sap-repo",
        });
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "74" })).toEqual({
          projectId: "p_sap",
          tracker: GITLAB,
          host: "gitlab.example.com",
          scope: "org/sap-repo",
        });
      }),
  );

  it.effect(
    "rebinds resolveUrl for a Jira URL to the preferred SAP project when the lender uses the default account",
    () =>
      Effect.gen(function* () {
        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const service = yield* makeService({
          projects: [project({ id: "p_sap" }), project({ id: "p_other" })],
          trackers: [fakeJiraTracker(), sapTracker],
          bindings: {
            p_other: { tracker: JIRA, scope: "DEMO" },
          },
        });

        const resolved = yield* service.resolveUrl(
          `https://${JIRA_WORKSPACE}/browse/DEMO-1496`,
          "p_sap" as ProjectId,
        );
        expect(resolved).toMatchObject({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEMO",
          key: "DEMO-1496",
          writable: true,
          issue: {
            projectId: "p_sap",
            projectTitle: "p_sap",
            writable: true,
          },
        });
      }),
  );

  it.effect(
    "does not rebind resolveUrl across conflicting Jira accounts on preferred or lender project",
    () =>
      Effect.gen(function* () {
        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const multiAccountJira = fakeJiraTracker({
          getIssue: (input) =>
            Effect.serviceOption(IssueTrackerAccount).pipe(
              Effect.map((account) =>
                fakeDetail({
                  key: input.key,
                  url: `https://${JIRA_WORKSPACE}/browse/${input.key}`,
                  title: `account:${Option.getOrElse(account, () => "default")}`,
                }),
              ),
            ),
        });

        const lenderSecondAccount = yield* makeService({
          projects: [project({ id: "p_sap" }), project({ id: "p_other" })],
          trackers: [multiAccountJira, sapTracker],
          bindings: {
            p_other: {
              tracker: JIRA,
              scope: "DEMO",
              accountId: IssueTrackerAccountId.make("second"),
            },
          },
        });
        expect(
          yield* lenderSecondAccount.resolveUrl(
            `https://${JIRA_WORKSPACE}/browse/DEMO-1496`,
            "p_sap" as ProjectId,
          ),
        ).toMatchObject({
          projectId: "p_other",
          issue: { projectId: "p_other", title: "account:second" },
        });

        const preferredOtherAccount = yield* makeService({
          projects: [project({ id: "p_sap" }), project({ id: "p_other" })],
          trackers: [multiAccountJira, sapTracker],
          bindings: {
            p_sap: {
              tracker: JIRA,
              scope: "PROJ",
              accountId: IssueTrackerAccountId.make("first"),
            },
            p_other: {
              tracker: JIRA,
              scope: "DEMO",
            },
          },
        });
        expect(
          yield* preferredOtherAccount.resolveUrl(
            `https://${JIRA_WORKSPACE}/browse/DEMO-1496`,
            "p_sap" as ProjectId,
          ),
        ).toMatchObject({
          projectId: "p_other",
          issue: { projectId: "p_other" },
        });
      }),
  );

  it.effect("resolves sap://transport/DEVK900123 through sap-transport for the SAP project", () =>
    Effect.gen(function* () {
      registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
      const sapTracker = yield* SapTransportDriver.make;
      const service = yield* makeService({
        projects: [project({ id: "p_sap" })],
        trackers: [sapTracker],
      });

      const resolved = yield* service.resolveUrl(
        "sap://transport/DEVK900123",
        "p_sap" as ProjectId,
      );
      expect(resolved).toMatchObject({
        projectId: "p_sap",
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "dev_100",
        key: "DEVK900123",
        writable: true,
        issue: {
          projectId: "p_sap",
          key: "DEVK900123",
          url: sapTransportIssueUrl("dev_100", "DEVK900123"),
        },
      });
      expect(parseSapTransportIssueUrl(new URL(resolved.issue!.url))).toMatchObject({
        scope: "dev_100",
        key: "DEVK900123",
      });
    }),
  );

  it.effect(
    "returns IssueOperationError and never calls sap-transport when no Jira tracker is connected",
    () =>
      Effect.gen(function* () {
        const sapTransportCalls: Array<string> = [];
        registerSapBridge({
          projectScopes: { p_sap: ["dev_100"] },
          onGetTransport: (req) => sapTransportCalls.push(`${req.scope}:${req.key}`),
        });
        const sapTracker = yield* SapTransportDriver.make;
        const unauthenticatedJira = fakeJiraTracker({
          getViewer: () =>
            Effect.fail(
              new IssueTrackerError({
                tracker: JIRA,
                operation: "getViewer",
                reason: "unauthenticated",
                detail: "Jira is not connected.",
              }),
            ),
        });
        const service = yield* makeService({
          projects: [project({ id: "p_sap" })],
          trackers: [unauthenticatedJira, sapTracker],
        });

        const err = yield* Effect.flip(
          service.projectScope("p_sap" as ProjectId, { key: "DEMO-1496" }),
        );
        expect(err).toMatchObject({
          _tag: "IssueOperationError",
          operation: "scope",
          reason: "not-found",
        });

        const specialErr = yield* Effect.flip(
          service.projectScope("p_sap" as ProjectId, { key: "$NEW_TRANSPORT" }),
        );
        expect(specialErr).toMatchObject({
          _tag: "IssueOperationError",
          operation: "scope",
          reason: "not-found",
        });

        const gitNumErr = yield* Effect.flip(
          service.projectScope("p_sap" as ProjectId, { key: "#74" }),
        );
        expect(gitNumErr).toMatchObject({
          _tag: "IssueOperationError",
          operation: "scope",
          reason: "not-found",
        });
        expect(sapTransportCalls).toEqual([]);
      }),
  );

  it.effect(
    "routes prefixed keys to a connected default-account standalone tracker even when no project has a Jira binding",
    () =>
      Effect.gen(function* () {
        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const service = yield* makeService({
          projects: [project({ id: "p_sap" })],
          trackers: [fakeJiraTracker(), sapTracker],
        });

        const scope = yield* service.projectScope("p_sap" as ProjectId, { key: "PROJ-123" });
        expect(scope).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "PROJ",
        });
      }),
  );

  it.effect(
    "supports end-to-end IssuesToolkit read_issue and link_issue for Jira key/URL and SAP CTS key/URL in a SAP project",
    () =>
      Effect.gen(function* () {
        const sapProjectId = "p_sap" as ProjectId;
        const otherProjectId = "p_other" as ProjectId;
        const threadId = ThreadId.make("thread-sap-1");
        const linkedInputs = yield* Ref.make<
          ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>
        >([]);

        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const projects = [project({ id: "p_sap" }), project({ id: "p_other" })];
        const byId = new Map(projects.map((p) => [p.id, p]));
        const bound = new Map<ProjectId, IssueTrackerProjectBinding>([
          [otherProjectId, { tracker: JIRA, scope: "DEMO" }],
        ]);

        const issueLayer = IssueService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(
                IssueTrackerRegistry.IssueTrackerRegistry,
                IssueTrackerRegistry.fromTrackers([fakeJiraTracker(), sapTracker]),
              ),
              Layer.mock(ProjectService.ProjectService)({
                listShells: () => Effect.succeed(projects),
                getShell: (id) => Effect.succeed(Option.fromNullishOr(byId.get(id))),
              }),
              Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
                resolve: () => Effect.succeed(null),
              }),
              Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                list: (projectId) =>
                  Effect.succeed(
                    projectId === undefined
                      ? bound
                      : bound.has(projectId)
                        ? new Map([[projectId, bound.get(projectId)!]])
                        : new Map(),
                  ),
              }),
            ),
          ),
        );

        const threadShell = {
          ...v2PullRequestThread({
            id: threadId,
            projectId: sapProjectId,
            title: "SAP thread",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            pullRequests: [],
            createdAt: "2026-08-01T00:00:00.000Z",
            updatedAt: "2026-08-20T00:00:00.000Z",
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            latestUserMessageAt: "2026-08-20T00:00:00.000Z",
          }),
          issues: [],
        };

        const layerDependencies = Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({
            listShells: () => Effect.succeed(projects),
            getShell: (id) => Effect.succeed(Option.fromNullishOr(byId.get(id))),
          }),
          issueLayer,
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadShell: (id) => Effect.succeed(id === threadId ? threadShell : null),
          }),
          Layer.mock(ThreadIssueService.ThreadIssueService)({
            link: (input) =>
              Ref.update(linkedInputs, (items) => [...items, input]).pipe(
                Effect.as({ alreadyLinked: false }),
              ),
          }),
          McpToolAccessTestkit.liveThreadsLayer,
        );

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env-1"),
          requestNamespace: "provider-session-1",
          thread: {
            threadId,
            providerSessionId: "provider-session-1",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["issues"]),
          issuedAt: 1,
        };

        const toolkit = yield* IssuesToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
              Layer.provide(layerDependencies),
            ),
          ),
        );
        const call = <Name extends keyof typeof IssuesToolkit.tools>(
          name: Name,
          params: Parameters<typeof toolkit.handle<Name>>[1],
        ) =>
          toolkit.handle(name, params).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map(
              (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
            ),
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provide(layerDependencies),
          );

        const readJira = yield* call("read_issue", { key: "DEMO-1496" });
        expect(readJira).toMatchObject({
          projectId: sapProjectId,
          tracker: JIRA,
          scope: "DEMO",
          key: "DEMO-1496",
          writable: true,
        });

        const linkJiraByUrl = yield* call("link_issue", {
          url: `https://${JIRA_WORKSPACE}/browse/DEMO-1496`,
        });
        expect(linkJiraByUrl).toMatchObject({
          projectId: sapProjectId,
          tracker: JIRA,
          scope: "DEMO",
          key: "DEMO-1496",
        });

        const readCts = yield* call("read_issue", { key: "DEVK900123" });
        expect(readCts).toMatchObject({
          projectId: sapProjectId,
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          scope: "dev_100",
          key: "DEVK900123",
        });

        const linkCtsByUrl = yield* call("link_issue", {
          url: "sap://transport/DEVK900123",
        });
        expect(linkCtsByUrl).toMatchObject({
          projectId: sapProjectId,
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          scope: "dev_100",
          key: "DEVK900123",
        });

        const recorded = yield* Ref.get(linkedInputs);
        expect(
          recorded.map((item) => [item.ref.projectId, item.ref.tracker, item.ref.key]),
        ).toEqual([
          [sapProjectId, JIRA, "DEMO-1496"],
          [sapProjectId, SAP_TRANSPORT_TRACKER_KIND, "DEVK900123"],
        ]);
      }),
  );
});
