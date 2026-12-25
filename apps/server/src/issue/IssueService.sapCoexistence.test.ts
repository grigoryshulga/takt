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
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { v2PullRequestThread } from "../../testkit/PullRequestFixtures.ts";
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

function fakeJiraTracker(
  overrides: Partial<StandaloneIssueTrackerApi> = {},
): StandaloneIssueTrackerApi {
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

function makeIssueLayer(input: {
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
  return IssueService.layer.pipe(Layer.provide(deps));
}

const lightLiveThreadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(threadId)),
});

function makeService(input: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly trackers: ReadonlyArray<IssueTrackerApi>;
  readonly bindings?: Record<string, IssueTrackerProjectBinding>;
}) {
  return IssueService.IssueService.pipe(Effect.provide(makeIssueLayer(input)));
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
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "DEV_100-42" })).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEV_100",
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
        expect(yield* service.projectScope("p_sap" as ProjectId, { key: "DEV_100-42" })).toEqual({
          projectId: "p_sap",
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "DEV_100",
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
        const threadId = ThreadId.make("thread-sap-1");
        const linkedInputs = yield* Ref.make<
          ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>
        >([]);

        registerSapBridge({ projectScopes: { p_sap: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const projects = [project({ id: "p_sap" }), project({ id: "p_other" })];
        const byId = new Map(projects.map((p) => [p.id, p]));
        const issueLayer = makeIssueLayer({
          projects,
          trackers: [fakeJiraTracker(), sapTracker],
          bindings: { p_other: { tracker: JIRA, scope: "DEMO" } },
        });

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
          lightLiveThreadsLayer,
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

  it.effect(
    "resolves and links a self-hosted GitLab issue when upstream is GitHub, origin is SSH on a different host, and sap-transport is active",
    () =>
      Effect.gen(function* () {
        const sapProjectId = "p_sap_fork" as ProjectId;
        const threadId = ThreadId.make("thread-sap-gitlab-fork-1");
        const linkedInputs = yield* Ref.make<
          ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>
        >([]);

        registerSapBridge({ projectScopes: { p_sap_fork: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const forkProject: OrchestrationProjectShell = {
          id: sapProjectId,
          title: "SAP Fork",
          workspaceRoot: "/w/p_sap_fork",
          repositoryIdentity: {
            canonicalKey: "github.com/upstream-org/upstream-repo",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/upstream-org/upstream-repo.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "upstream-org/upstream-repo",
            origin: {
              canonicalKey: "gl.example.test/team/app",
              remoteUrl: "ssh://git@gl.example.test:1251/team/app.git",
              displayName: "team/app",
            },
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const projects = [forkProject];
        const byId = new Map(projects.map((p) => [p.id, p]));
        const issueLayer = makeIssueLayer({
          projects,
          trackers: [
            fakeGitLabTracker({
              getIssue: (input) =>
                Effect.succeed(
                  fakeDetail({
                    key: input.key,
                    displayKey: `#${input.key}`,
                    url: `https://${input.host}/${input.scope}/-/issues/${input.key}`,
                    title: `GitLab issue #${input.key}`,
                  }),
                ),
            }),
            sapTracker,
          ],
          bindings: {
            p_sap_fork: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
          },
        });

        const threadShell = {
          ...v2PullRequestThread({
            id: threadId,
            projectId: sapProjectId,
            title: "SAP fork thread",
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
          lightLiveThreadsLayer,
        );

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env-1"),
          requestNamespace: "provider-session-gl-fork",
          thread: {
            threadId,
            providerSessionId: "provider-session-gl-fork",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["issues"]),
          issuedAt: 1,
        };

        const service = yield* IssueService.IssueService.pipe(Effect.provide(layerDependencies));
        const resolved = yield* service.resolveUrl(
          "https://gl.example.test/team/app/-/issues/118",
          sapProjectId,
        );
        expect(resolved).toMatchObject({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "118",
          writable: true,
        });

        const detail = yield* service.detail({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "118",
        });
        expect(detail).toMatchObject({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "118",
          title: "GitLab issue #118",
          writable: true,
        });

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

        const linkedGitLab = yield* call("link_issue", {
          url: "https://gl.example.test/team/app/-/issues/118",
        });
        expect(linkedGitLab).toMatchObject({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "118",
        });

        const linkedCts = yield* call("link_issue", {
          url: "sap://transport/DEVK900123",
        });
        expect(linkedCts).toMatchObject({
          projectId: sapProjectId,
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          scope: "dev_100",
          key: "DEVK900123",
        });

        const recorded = yield* Ref.get(linkedInputs);
        expect(
          recorded.map((item) => [item.ref.projectId, item.ref.tracker, item.ref.key]),
        ).toEqual([
          [sapProjectId, GITLAB, "118"],
          [sapProjectId, SAP_TRANSPORT_TRACKER_KIND, "DEVK900123"],
        ]);
      }),
  );

  it.effect(
    "resolves a self-hosted GitLab issue when origin is the primary remote without a recognized provider",
    () =>
      Effect.gen(function* () {
        const sapProjectId = "p_sap_gl" as ProjectId;
        registerSapBridge({ projectScopes: { p_sap_gl: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const unrecognizedProject: OrchestrationProjectShell = {
          id: sapProjectId,
          title: "SAP Self-Hosted GL",
          workspaceRoot: "/w/p_sap_gl",
          repositoryIdentity: {
            canonicalKey: "gl.example.test/team/app",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "ssh://git@gl.example.test:1251/team/app.git",
            },
            displayName: "team/app",
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const service = yield* IssueService.IssueService.pipe(
          Effect.provide(
            makeIssueLayer({
              projects: [unrecognizedProject],
              trackers: [fakeGitLabTracker(), sapTracker],
              bindings: {
                p_sap_gl: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
              },
            }),
          ),
        );

        const resolved = yield* service.resolveUrl(
          "https://gl.example.test/team/app/-/issues/42",
          sapProjectId,
        );
        expect(resolved).toMatchObject({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "42",
          writable: true,
        });

        const metadata = yield* service.linkMetadata({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "42",
        });
        expect(metadata).toMatchObject({ displayKey: "#42" });

        const wrongHost = yield* service
          .resolveUrl("https://other.example.test/team/app/-/issues/42", sapProjectId)
          .pipe(Effect.result);
        expect(wrongHost).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueOperationError",
            operation: "resolveUrl",
            detail:
              "No project in T3 Code is on other.example.test. Add any other.example.test project to read its issues.",
          },
        });
      }),
  );

  it.effect(
    "matches explicit HTTP ports on origin and reports a clear error when the GitLab tracker is unavailable",
    () =>
      Effect.gen(function* () {
        const portedProject: OrchestrationProjectShell = {
          id: "p_ported" as ProjectId,
          title: "Ported GL",
          workspaceRoot: "/w/p_ported",
          repositoryIdentity: {
            canonicalKey: "github.com/upstream-org/upstream-repo",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/upstream-org/upstream-repo.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "upstream-org/upstream-repo",
            origin: {
              canonicalKey: "gl.example.test/team/app",
              remoteUrl: "https://gl.example.test:8443/team/app.git",
              displayName: "team/app",
            },
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const service = yield* IssueService.IssueService.pipe(
          Effect.provide(
            makeIssueLayer({
              projects: [portedProject],
              trackers: [fakeGitLabTracker()],
            }),
          ),
        );

        expect(
          yield* service.resolveUrl(
            "https://gl.example.test:8443/team/app/-/issues/9",
            "p_ported" as ProjectId,
          ),
        ).toMatchObject({
          projectId: "p_ported",
          tracker: GITLAB,
          host: "gl.example.test:8443",
          scope: "team/app",
          key: "9",
          writable: true,
        });

        const wrongPort = yield* service
          .resolveUrl("https://gl.example.test/team/app/-/issues/9", "p_ported" as ProjectId)
          .pipe(Effect.result);
        expect(wrongPort).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "IssueOperationError", operation: "resolveUrl" },
        });

        const withoutGitLab = yield* IssueService.IssueService.pipe(
          Effect.provide(
            makeIssueLayer({
              projects: [portedProject],
              trackers: [],
            }),
          ),
        );
        const missingTracker = yield* withoutGitLab
          .resolveUrl("https://gl.example.test:8443/team/app/-/issues/9", "p_ported" as ProjectId)
          .pipe(Effect.result);
        expect(missingTracker).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueOperationError",
            operation: "resolveUrl",
            detail: expect.stringContaining("GitLab"),
          },
        });
      }),
  );

  it.effect(
    "prefers the current cross-host fork over another GitLab project on the same host for cross-repo link_issue, supports comments/writes, and surfaces unauthenticated errors",
    () =>
      Effect.gen(function* () {
        const sapProjectId = "p_sap_fork_multi" as ProjectId;
        const otherGitLabProjectId = "p_other_gl" as ProjectId;
        const threadId = ThreadId.make("thread-sap-gitlab-cross-repo");
        const linkedInputs = yield* Ref.make<
          ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>
        >([]);
        const commentedKeys = yield* Ref.make<ReadonlyArray<string>>([]);

        registerSapBridge({ projectScopes: { p_sap_fork_multi: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const otherGitLabProject: OrchestrationProjectShell = {
          id: otherGitLabProjectId,
          title: "Other GL",
          workspaceRoot: "/w/p_other_gl",
          repositoryIdentity: {
            canonicalKey: "gl.example.test/other/repo",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "https://gl.example.test/other/repo.git",
            },
            provider: SourceControlProviderKind.make("gitlab"),
            displayName: "other/repo",
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const forkProject: OrchestrationProjectShell = {
          id: sapProjectId,
          title: "SAP Fork",
          workspaceRoot: "/w/p_sap_fork_multi",
          repositoryIdentity: {
            canonicalKey: "github.com/upstream-org/upstream-repo",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/upstream-org/upstream-repo.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "upstream-org/upstream-repo",
            origin: {
              canonicalKey: "gl.example.test/team/app",
              remoteUrl: "ssh://git@gl.example.test:1251/team/app.git",
              displayName: "team/app",
            },
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const projects = [otherGitLabProject, forkProject];
        const byId = new Map(projects.map((p) => [p.id, p]));
        const issueLayer = makeIssueLayer({
          projects,
          trackers: [
            fakeGitLabTracker({
              getIssue: (input) =>
                Effect.succeed(
                  fakeDetail({
                    key: input.key,
                    displayKey: `#${input.key}`,
                    url: `https://${input.host}/${input.scope}/-/issues/${input.key}`,
                    title: `GitLab ${input.scope}#${input.key}`,
                  }),
                ),
              comment: (input) =>
                Ref.update(commentedKeys, (items) => [...items, `${input.scope}#${input.key}`]),
            }),
            sapTracker,
          ],
          bindings: {
            p_sap_fork_multi: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
          },
        });

        const threadShell = {
          ...v2PullRequestThread({
            id: threadId,
            projectId: sapProjectId,
            title: "SAP cross-repo thread",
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
          lightLiveThreadsLayer,
        );

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env-1"),
          requestNamespace: "provider-session-gl-cross-repo",
          thread: {
            threadId,
            providerSessionId: "provider-session-gl-cross-repo",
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

        const linkedCrossRepo = yield* call("link_issue", {
          url: "https://gl.example.test/sap-agent-tools/takt/-/issues/118",
        });
        expect(linkedCrossRepo).toMatchObject({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "sap-agent-tools/takt",
          key: "118",
        });

        const service = yield* IssueService.IssueService.pipe(Effect.provide(layerDependencies));

        expect(
          yield* service.detail({
            projectId: sapProjectId,
            tracker: GITLAB,
            scope: "team/app",
            key: "7",
          }),
        ).toMatchObject({
          projectId: sapProjectId,
          host: "gl.example.test",
          scope: "team/app",
          writable: true,
        });

        expect(
          yield* service.comments({
            projectId: sapProjectId,
            tracker: GITLAB,
            host: "gl.example.test",
            scope: "sap-agent-tools/takt",
            key: "118",
            cursor: "2",
          }),
        ).toEqual({ comments: [], nextCursor: null });

        const crossRepoWrite = yield* service
          .comment({
            projectId: sapProjectId,
            tracker: GITLAB,
            host: "gl.example.test",
            scope: "sap-agent-tools/takt",
            key: "118",
            body: "cannot write",
          })
          .pipe(Effect.result);
        expect(crossRepoWrite).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueOperationError",
            operation: "comment",
            reason: "read-only",
          },
        });

        yield* service.comment({
          projectId: sapProjectId,
          tracker: GITLAB,
          host: "gl.example.test",
          scope: "team/app",
          key: "7",
          body: "own origin comment",
        });
        expect(yield* Ref.get(commentedKeys)).toEqual(["team/app#7"]);

        const unauthService = yield* IssueService.IssueService.pipe(
          Effect.provide(
            makeIssueLayer({
              projects: [forkProject],
              trackers: [
                fakeGitLabTracker({
                  getIssue: () =>
                    Effect.fail(
                      new IssueTrackerError({
                        tracker: GITLAB,
                        operation: "getIssue",
                        reason: "unauthenticated",
                        detail: "Run glab auth login --hostname gl.example.test",
                      }),
                    ),
                }),
              ],
            }),
          ),
        );
        const unauthResult = yield* unauthService
          .linkMetadata({
            projectId: sapProjectId,
            tracker: GITLAB,
            host: "gl.example.test",
            scope: "sap-agent-tools/takt",
            key: "118",
          })
          .pipe(Effect.result);
        expect(unauthResult).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueUnavailableError",
            reason: "unauthenticated",
            tracker: GITLAB,
          },
        });
      }),
  );

  it.effect(
    "does not treat a same-host GitHub fork origin as GitLab and preserves exact-port authority matches for cross-repo links",
    () =>
      Effect.gen(function* () {
        const ghForkId = "p_gh_fork" as ProjectId;
        const portedGlId = "p_ported_gl" as ProjectId;
        const sshForkId = "p_ssh_fork" as ProjectId;
        const ghForkProject: OrchestrationProjectShell = {
          id: ghForkId,
          title: "GH Fork",
          workspaceRoot: "/w/p_gh_fork",
          repositoryIdentity: {
            canonicalKey: "github.com/upstream/repo",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/upstream/repo.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "upstream/repo",
            origin: {
              canonicalKey: "github.com/me/repo",
              remoteUrl: "https://github.com/me/repo.git",
              displayName: "me/repo",
            },
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const portedGlProject: OrchestrationProjectShell = {
          id: portedGlId,
          title: "Ported GL",
          workspaceRoot: "/w/p_ported_gl",
          repositoryIdentity: {
            canonicalKey: "gl.example.test:8443/other/repo",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "https://gl.example.test:8443/other/repo.git",
            },
            provider: SourceControlProviderKind.make("gitlab"),
            displayName: "other/repo",
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };
        const sshForkProject: OrchestrationProjectShell = {
          id: sshForkId,
          title: "SSH Fork",
          workspaceRoot: "/w/p_ssh_fork",
          repositoryIdentity: {
            canonicalKey: "github.com/upstream/repo",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/upstream/repo.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "upstream/repo",
            origin: {
              canonicalKey: "gl.example.test/team/app",
              remoteUrl: "ssh://git@gl.example.test:1251/team/app.git",
              displayName: "team/app",
            },
          },
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
        };

        const service = yield* makeService({
          projects: [ghForkProject, portedGlProject, sshForkProject],
          trackers: [fakeGitLabTracker()],
        });

        expect(
          yield* service
            .detail({
              projectId: ghForkId,
              tracker: GITLAB,
              scope: "me/repo",
              key: "1",
            })
            .pipe(Effect.result),
        ).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueUnavailableError",
            reason: "tracker-unsupported",
          },
        });

        expect(
          yield* service
            .resolveUrl("https://github.com/me/repo/-/issues/1", ghForkId)
            .pipe(Effect.result),
        ).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "IssueOperationError",
            operation: "resolveUrl",
          },
        });

        expect(
          yield* service.resolveUrl(
            "https://gl.example.test:8443/third/repo/-/issues/9",
            sshForkId,
          ),
        ).toMatchObject({
          projectId: portedGlId,
          tracker: GITLAB,
          host: "gl.example.test:8443",
          scope: "third/repo",
          key: "9",
          writable: false,
        });
      }),
  );

  it.effect(
    "lists issues, creates issues with scope, and resolves self-hosted Jira URLs with contextPath on mcp:* SAP projects without SAP profile",
    () =>
      Effect.gen(function* () {
        const mcpProjectId = "mcp:sap-demo" as ProjectId;
        const otherProjectId = "p_jira_home" as ProjectId;
        const threadId = ThreadId.make("thread-mcp-jira-1");
        const linkedInputs = yield* Ref.make<
          ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>
        >([]);
        const createdCalls = yield* Ref.make<ReadonlyArray<{ scope: string; title: string }>>([]);
        const listedScopes = yield* Ref.make<ReadonlyArray<string>>([]);

        const unconfiguredSapBridge: SapTransportTrackerBridge = {
          getScopes: async () => ({ configured: false, scopes: [] }),
          getProjectScopes: async () => [],
          isReadOnlyMode: () => false,
          listTransports: async () => {
            throw new Error("Подключите профиль SAP в настройках SAP ADE.");
          },
          getTransport: async () => null,
          createTransport: async () => {
            throw new Error("Подключите профиль SAP в настройках SAP ADE.");
          },
        };
        registerActiveSapTransportTrackerBridge(unconfiguredSapBridge);
        const sapTracker = yield* SapTransportDriver.make;
        const selfHostedJiraUrl = "https://jira.example.com/jira/browse/LT-42";
        const jiraTracker = fakeJiraTracker({
          parseIssueUrl: (url) => {
            const match = /(?:^|\/)browse\/(([A-Z][A-Z0-9_]*)-[1-9][0-9]*)\/?$/u.exec(url.pathname);
            if (match === null) return null;
            const contextPath = url.pathname.slice(0, match.index).replace(/\/+$/u, "");
            return {
              host: JIRA_HOST,
              workspace: `${url.host}${contextPath}`,
              scope: match[2]!,
              key: match[1]!,
            };
          },
          listIssues: (input) =>
            Ref.update(listedScopes, (items) => [...items, input.scope]).pipe(
              Effect.as({
                items: [
                  {
                    key: `${input.scope}-1`,
                    displayKey: `${input.scope}-1`,
                    title: `Task in ${input.scope}`,
                    url: `https://jira.example.com/jira/browse/${input.scope}-1`,
                    author: null,
                    state: { category: "open", name: "Open" },
                    createdAt: "2026-07-01T00:00:00Z",
                    updatedAt: "2026-07-02T00:00:00Z",
                    closedAt: null,
                    assignees: [],
                    labels: [],
                    commentCount: 0,
                  },
                ],
                nextCursor: null,
              }),
            ),
          getIssue: (input) =>
            Effect.succeed(
              fakeDetail({
                key: input.key,
                url: `https://jira.example.com/jira/browse/${input.key}`,
                title: `Self-hosted ${input.key}`,
              }),
            ),
          create: (input) =>
            Ref.update(createdCalls, (items) => [
              ...items,
              { scope: input.scope, title: input.title },
            ]).pipe(
              Effect.as({
                key: `${input.scope}-99`,
                displayKey: `${input.scope}-99`,
                url: `https://jira.example.com/jira/browse/${input.scope}-99`,
              }),
            ),
        });

        const projects = [project({ id: mcpProjectId }), project({ id: otherProjectId })];
        const byId = new Map(projects.map((p) => [p.id, p]));
        const issueLayer = makeIssueLayer({
          projects,
          trackers: [jiraTracker, sapTracker],
          bindings: {
            [mcpProjectId]: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
            [otherProjectId]: { tracker: JIRA, scope: "LT" },
          },
        });

        const threadShell = {
          ...v2PullRequestThread({
            id: threadId,
            projectId: mcpProjectId,
            title: "MCP SAP thread",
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
          lightLiveThreadsLayer,
        );

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env-1"),
          requestNamespace: "provider-session-mcp-jira",
          thread: {
            threadId,
            providerSessionId: "provider-session-mcp-jira",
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

        const listed = yield* call("list_issues", { projectId: mcpProjectId });
        expect(listed.errors).toEqual([]);
        expect(listed.issues).toMatchObject([
          { projectId: mcpProjectId, tracker: JIRA, scope: "LT", key: "LT-1" },
        ]);
        expect(yield* Ref.get(listedScopes)).toEqual(["LT"]);

        const created = yield* call("create_issue", {
          projectId: mcpProjectId,
          scope: "LT",
          title: "Bug from MCP SAP project",
        });
        expect(created).toMatchObject({
          projectId: mcpProjectId,
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "LT",
          key: "LT-99",
        });
        expect(yield* Ref.get(createdCalls)).toEqual([
          { scope: "LT", title: "Bug from MCP SAP project" },
        ]);

        const readByUrl = yield* call("read_issue", {
          projectId: mcpProjectId,
          url: selfHostedJiraUrl,
        });
        expect(readByUrl).toMatchObject({
          projectId: mcpProjectId,
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "LT",
          key: "LT-42",
          writable: true,
        });

        const linkedByUrl = yield* call("link_issue", {
          projectId: mcpProjectId,
          url: selfHostedJiraUrl,
        });
        expect(linkedByUrl).toMatchObject({
          projectId: mcpProjectId,
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "LT",
          key: "LT-42",
        });
      }),
  );

  it.effect(
    "resolves list_issues and create_issue(scope: LT) on an unbound mcp:* project and falls back to default Jira account when only a non-default account is bound elsewhere",
    () =>
      Effect.gen(function* () {
        const mcpProjectId = "mcp:sap-unbound" as ProjectId;
        const otherProjectId = "p_second_acc" as ProjectId;
        const defaultUrl = "https://jira.example.com/Jira/browse/LT-7";
        const jiraTracker = fakeJiraTracker({
          parseIssueUrl: (url) => {
            const match = /(?:^|\/)browse\/(([A-Z][A-Z0-9_]*)-[1-9][0-9]*)\/?$/u.exec(url.pathname);
            if (match === null) return null;
            const contextPath = url.pathname.slice(0, match.index).replace(/\/+$/u, "");
            return {
              host: JIRA_HOST,
              workspace: `${url.host}${contextPath}`,
              scope: match[2]!,
              key: match[1]!,
            };
          },
          getIssue: (input) =>
            Effect.serviceOption(IssueTrackerAccount).pipe(
              Effect.flatMap((account) =>
                Option.getOrNull(account) !== null
                  ? Effect.fail(
                      new IssueTrackerError({
                        tracker: JIRA,
                        operation: "getIssue",
                        reason: "not-found",
                        detail: "Not found on second account",
                      }),
                    )
                  : Effect.succeed(
                      fakeDetail({
                        key: input.key,
                        url: `https://jira.example.com/jira/browse/${input.key}`,
                        title: `Default ${input.key}`,
                      }),
                    ),
              ),
            ),
        });

        const service = yield* makeService({
          projects: [project({ id: mcpProjectId }), project({ id: otherProjectId })],
          trackers: [jiraTracker],
          bindings: {
            [otherProjectId]: {
              tracker: JIRA,
              scope: "OTHER",
              accountId: IssueTrackerAccountId.make("second"),
            },
          },
        });

        const createScope = yield* service.projectScope(mcpProjectId, { scope: "lt" });
        expect(createScope).toEqual({
          projectId: mcpProjectId,
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "LT",
        });

        const listScopeErr = yield* Effect.flip(service.projectScope(mcpProjectId));
        expect(listScopeErr).toMatchObject({
          _tag: "IssueOperationError",
          operation: "scope",
          reason: "not-found",
        });

        const listUnbound = yield* service.list({ projectId: mcpProjectId, state: "open" });
        expect(listUnbound.trackers).toMatchObject([
          { tracker: JIRA, host: JIRA_HOST, configured: true },
        ]);
        expect(listUnbound.errors).toEqual([
          expect.objectContaining({
            projectId: mcpProjectId,
            message: expect.stringContaining("no project scope is bound"),
          }),
        ]);

        const resolved = yield* service.resolveUrl(defaultUrl, mcpProjectId);
        expect(resolved).toMatchObject({
          projectId: mcpProjectId,
          tracker: JIRA,
          host: JIRA_HOST,
          scope: "LT",
          key: "LT-7",
          writable: true,
          issue: {
            projectId: mcpProjectId,
            title: "Default LT-7",
            writable: true,
          },
        });
      }),
  );

  it.effect(
    "paginates SAP-to-Jira list fallback by cursor, preserves configured on transient getViewer errors, and keeps foreign scopes read-only on URL fallback",
    () =>
      Effect.gen(function* () {
        const mcpProjectId = "mcp:sap-paged" as ProjectId;
        const jiraHomeId = "p_jira_lt" as ProjectId;
        const seenCursors = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
        const seenViewers = yield* Ref.make<ReadonlyArray<string | undefined>>([]);

        registerSapBridge({ projectScopes: { [mcpProjectId]: ["dev_100"] } });
        const sapTracker = yield* SapTransportDriver.make;
        const jiraTracker = fakeJiraTracker({
          parseIssueUrl: (url) => {
            const match = /(?:^|\/)browse\/(([A-Z][A-Z0-9_]*)-[1-9][0-9]*)\/?$/u.exec(url.pathname);
            if (match === null) return null;
            const contextPath = url.pathname.slice(0, match.index).replace(/\/+$/u, "");
            return {
              host: JIRA_HOST,
              workspace: `${url.host}${contextPath}`,
              scope: match[2]!,
              key: match[1]!,
            };
          },
          getIssue: (input) =>
            Effect.succeed(
              fakeDetail({
                key: input.key,
                url: `https://jira.example.com/jira/browse/${input.key}`,
                title: `Issue ${input.key}`,
              }),
            ),
          listIssues: (input) =>
            Effect.all([
              Ref.update(seenCursors, (items) => [...items, input.cursor]),
              Ref.update(seenViewers, (items) => [
                ...items,
                input.involvement === "all" ? undefined : input.viewer,
              ]),
            ]).pipe(
              Effect.as({
                items: [
                  {
                    key: `${input.scope}-${input.cursor ?? "1"}`,
                    displayKey: `${input.scope}-${input.cursor ?? "1"}`,
                    title: "Paged Jira task",
                    url: `https://jira.example.com/jira/browse/${input.scope}-2`,
                    author: null,
                    state: { category: "open", name: "Open" },
                    createdAt: "2026-07-01T00:00:00Z",
                    updatedAt: "2026-07-02T00:00:00Z",
                    closedAt: null,
                    assignees: [],
                    labels: [],
                    commentCount: 0,
                  },
                ],
                nextCursor: null,
              }),
            ),
        });

        const service = yield* makeService({
          projects: [project({ id: mcpProjectId }), project({ id: jiraHomeId })],
          trackers: [jiraTracker, sapTracker],
          bindings: {
            [mcpProjectId]: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
            [jiraHomeId]: { tracker: JIRA, scope: "LT" },
          },
        });

        // Page 2 cursor without `host` still routes through the Jira fallback and drops SAP scope.
        const page2 = yield* service.list({
          projectId: mcpProjectId,
          state: "open",
          involvement: "assigned",
          cursors: { "atlassian.net lt": "page2" },
        });
        expect(page2.entries).toMatchObject([
          { projectId: mcpProjectId, tracker: JIRA, scope: "LT", key: "LT-page2" },
        ]);
        expect(page2.trackers).toMatchObject([
          { tracker: JIRA, host: JIRA_HOST, configured: true },
        ]);
        expect(page2.scopes).toEqual([
          { projectId: mcpProjectId, tracker: JIRA, host: JIRA_HOST, scope: "LT" },
        ]);
        expect(page2.viewers).toEqual({ [JIRA_HOST]: "demo-user" });
        expect(yield* Ref.get(seenCursors)).toEqual(["page2"]);
        expect(yield* Ref.get(seenViewers)).toEqual(["demo-user"]);

        // Transient rate-limit error in getViewer keeps configured=true and omits stale SAP scopes.
        const unconfiguredSap: SapTransportTrackerBridge = {
          getScopes: async () => ({ configured: false, scopes: [] }),
          getProjectScopes: async () => [],
          isReadOnlyMode: () => false,
          listTransports: async () => {
            throw new Error("Подключите профиль SAP в настройках SAP ADE.");
          },
          getTransport: async () => null,
          createTransport: async () => {
            throw new Error("Подключите профиль SAP в настройках SAP ADE.");
          },
        };
        registerActiveSapTransportTrackerBridge(unconfiguredSap);
        const rateLimitedJira = fakeJiraTracker({
          getViewer: () =>
            Effect.fail(
              new IssueTrackerError({
                tracker: JIRA,
                operation: "getViewer",
                reason: "rate-limited",
                detail: "Slow down",
              }),
            ),
        });
        const rateLimitedService = yield* makeService({
          projects: [project({ id: mcpProjectId }), project({ id: jiraHomeId })],
          trackers: [rateLimitedJira, sapTracker],
          bindings: {
            [mcpProjectId]: { tracker: SAP_TRANSPORT_TRACKER_KIND, scope: "dev_100" },
            [jiraHomeId]: { tracker: JIRA, scope: "LT" },
          },
        });
        const limitedList = yield* rateLimitedService.list({
          projectId: mcpProjectId,
          state: "open",
          involvement: "assigned",
        });
        expect(limitedList.trackers).toMatchObject([
          { tracker: JIRA, host: JIRA_HOST, configured: true, detail: null },
        ]);
        expect(limitedList.scopes).toEqual([]);
        expect(limitedList.errors).toMatchObject([
          { projectId: mcpProjectId, message: "Slow down" },
        ]);

        // Explicit default-account Jira binding keeps unbound foreign scope read-only on fallback.
        const foreignScopeResolved = yield* service.resolveUrl(
          "https://jira.example.com/Jira/browse/OTHER-42",
          jiraHomeId,
        );
        expect(foreignScopeResolved).toMatchObject({
          projectId: jiraHomeId,
          tracker: JIRA,
          scope: "OTHER",
          key: "OTHER-42",
          writable: false,
          issue: {
            projectId: jiraHomeId,
            writable: false,
          },
        });
      }),
  );
});
