import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  IssueTrackerAccountId,
  IssueTrackerKind,
  type IssueTrackerProjectBinding,
} from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  registerActiveSapTransportTrackerBridge,
  sapTransportIssueUrl,
  type SapTransportTrackerBridge,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import * as SapTransportDriver from "@t3tools/issue-tracker-sap-transport/server/driver";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import {
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";
import { classifyIssueKey } from "./sapIssueCoexistence.ts";

const JIRA = IssueTrackerKind.make("jira");
const GITLAB = IssueTrackerKind.make("gitlab");
const JIRA_HOST = "atlassian.net";
const JIRA_WS = "jira.example.com";

const mkProject = (id: string, repo?: string): OrchestrationProjectShell => ({
  id: id as ProjectId,
  title: id,
  workspaceRoot: `/w/${id}`,
  ...(repo
    ? {
        repositoryIdentity: {
          canonicalKey: normalizeGitRemoteUrl(`https://gitlab.example.com/${repo}.git`),
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `https://gitlab.example.com/${repo}.git`,
          },
          provider: SourceControlProviderKind.make("gitlab"),
          displayName: repo,
        },
      }
    : {}),
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
});

const mkDetail = (key: string, url: string): TrackerIssueDetail => ({
  key,
  displayKey: key,
  title: `Issue ${key}`,
  url,
  author: null,
  state: { category: "open", name: "Open" },
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-02T00:00:00Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  body: "",
  viewer: "demo",
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  states: [],
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
});

const mkJiraApi = (calls: Array<string>): StandaloneIssueTrackerApi => ({
  kind: JIRA,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: false,
    assignees: false,
    reactions: false,
    templates: false,
    linkedPullRequests: false,
    events: false,
    search: true,
    internalComments: false,
  },
  standalone: {
    tracker: JIRA,
    displayName: "Jira",
    host: JIRA_HOST,
    scopeNoun: "project",
    credential: { label: "Jira", helpUrl: null, fields: [] },
  },
  parseIssueUrl: (url) => {
    const m = /^\/browse\/([A-Z]+-\d+)$/i.exec(url.pathname);
    return m && url.hostname === JIRA_WS
      ? {
          host: JIRA_HOST,
          workspace: JIRA_WS,
          scope: m[1]!.split("-")[0]!.toUpperCase(),
          key: m[1]!.toUpperCase(),
        }
      : null;
  },
  probeCredential: () =>
    Effect.succeed({ account: "demo", workspace: JIRA_WS, scopes: [{ key: "LT", name: "LT" }] }),
  getViewer: () => Effect.succeed("demo"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
  getIssue: ({ key }) =>
    Effect.gen(function* () {
      const acct = yield* IssueTrackerAccount;
      calls.push(`jira:${acct ?? "default"}:${key}`);
      return mkDetail(key, `https://${JIRA_WS}/browse/${key}`);
    }),
  getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
});

const mkGitLabApi = (calls: Array<string>): IssueTrackerApi => ({
  kind: GITLAB,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: false,
    assignees: false,
    reactions: false,
    templates: false,
    linkedPullRequests: false,
    events: false,
    search: true,
    internalComments: false,
  },
  getViewer: () => Effect.succeed("demo"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
  getIssue: ({ scope, key }) => {
    calls.push(`gitlab:${scope}:${key}`);
    return Effect.succeed(mkDetail(key, `https://gitlab.example.com/${scope}/-/issues/${key}`));
  },
  getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
});

function makeTestLayer(opts: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly bindings: ReadonlyArray<readonly [ProjectId, IssueTrackerProjectBinding]>;
  readonly calls: Array<string>;
  readonly includeJira?: boolean;
}) {
  const sapApiEffect = SapTransportDriver.make;
  const jiraApi = mkJiraApi(opts.calls);
  const gitLabApi = mkGitLabApi(opts.calls);
  const bindingMap = new Map(opts.bindings);
  return IssueService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.effect(
          IssueTrackerRegistry.IssueTrackerRegistry,
          Effect.map(sapApiEffect, (sapApi) => {
            const all = [sapApi, gitLabApi, ...(opts.includeJira === false ? [] : [jiraApi])];
            return {
              get: (kind: IssueTrackerKind) =>
                Effect.succeed(all.find((a) => a.kind === kind) ?? null),
              standalone: Effect.succeed(
                all.filter((a): a is StandaloneIssueTrackerApi => "standalone" in a),
              ),
              list: Effect.succeed(all),
            } as unknown as IssueTrackerRegistry.IssueTrackerRegistry["Service"];
          }),
        ),
        Layer.succeed(ProjectService.ProjectService, {
          listShells: () => Effect.succeed(opts.projects),
          getShell: (id: ProjectId) =>
            Effect.succeed(Option.fromNullishOr(opts.projects.find((p) => p.id === id))),
        } as unknown as ProjectService.ProjectService["Service"]),
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed(null),
        } as unknown as RepositoryIdentityResolver.RepositoryIdentityResolver["Service"]),
        Layer.succeed(IssueTrackerBindings.IssueTrackerBindingsRepository, {
          list: (id?: ProjectId) =>
            Effect.succeed(
              id ? new Map([...bindingMap].filter(([k]) => k === id)) : new Map(bindingMap),
            ),
          set: () => Effect.void,
          remove: () => Effect.void,
        } as unknown as IssueTrackerBindings.IssueTrackerBindingsRepository["Service"]),
      ),
    ),
  );
}

const registerSapBridge = (
  sapCalls: Array<string>,
  scopesByProject: Record<string, ReadonlyArray<string>>,
) => {
  const bridge: SapTransportTrackerBridge = {
    getScopes: async () => ({
      configured: true,
      scopes: [
        {
          scope: "dev-100",
          profileId: "dev",
          system: "DEV",
          client: "100",
          label: "DEV",
          user: "ABAP",
          env: "DEV",
          writable: true,
        },
      ],
    }),
    getProjectScopes: async (p) => scopesByProject[p.id] ?? [],
    listTransports: async () => ({ viewer: "ABAP", items: [], nextCursor: null }),
    getTransport: async ({ scope, key }) => {
      sapCalls.push(`${scope}:${key}`);
      return {
        viewer: "ABAP",
        writable: true,
        key,
        title: `TR ${key}`,
        status: "D",
        requestType: "K",
        requestTypeLabel: "Workbench",
        owner: "ABAP",
        targetSystem: "TST",
        updatedAt: "2026-07-02T00:00:00Z",
        createdAt: "2026-07-01T00:00:00Z",
        tasks: [],
        objects: [],
        importHistory: null,
      };
    },
    createTransport: async ({ title }) => ({
      key: "DEVK900999",
      title,
      status: "D",
      owner: "ABAP",
    }),
  };
  registerActiveSapTransportTrackerBridge(bridge);
};

afterEach(() => {
  registerActiveSapTransportTrackerBridge(null);
});

describe("IssueService SAP CTS + Jira + GitLab coexistence", () => {
  it("classifies SAP CTS, Jira/Linear prefixed, git-host, and unknown keys", () => {
    expect(classifyIssueKey("DEVK900123")).toEqual({ kind: "sap-transport", key: "DEVK900123" });
    expect(classifyIssueKey("sap://transport/devk900123")).toEqual({
      kind: "sap-transport",
      key: "DEVK900123",
    });
    expect(classifyIssueKey("LT-42")).toEqual({ kind: "prefixed-standalone", prefix: "LT" });
    expect(classifyIssueKey("#123")).toEqual({ kind: "git-host" });
    expect(classifyIssueKey("random-text")).toEqual({ kind: "other" });
  });

  it.effect("routes SAP CTS, Jira, and GitLab keys cleanly without cross-tracker leakage", () => {
    const calls: Array<string> = [];
    const sapCalls: Array<string> = [];
    registerSapBridge(sapCalls, { p_sap: ["dev-100"] });
    const layer = makeTestLayer({
      projects: [mkProject("p_sap", "org/sap"), mkProject("p_jira")],
      bindings: [["p_jira" as ProjectId, { tracker: JIRA, scope: "LT" }]],
      calls,
    });
    return Effect.gen(function* () {
      const svc = yield* IssueService.IssueService;
      const cts = yield* svc.projectScope("p_sap" as ProjectId, { key: "DEVK900123" });
      expect(cts).toMatchObject({
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "dev-100",
      });
      const jira = yield* svc.projectScope("p_sap" as ProjectId, { key: "LT-101" });
      expect(jira).toMatchObject({ tracker: JIRA, host: JIRA_HOST, scope: "LT" });
      const gl = yield* svc.projectScope("p_sap" as ProjectId, { key: "#77" });
      expect(gl).toMatchObject({ tracker: GITLAB, scope: "org/sap" });
      expect(sapCalls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("resolves sap://transport/ URLs and rebinds default-account Jira URLs safely", () => {
    const calls: Array<string> = [];
    const sapCalls: Array<string> = [];
    registerSapBridge(sapCalls, { p_sap: ["dev-100"] });
    const layer = makeTestLayer({
      projects: [mkProject("p_sap"), mkProject("p_lender"), mkProject("p_other_acct")],
      bindings: [
        ["p_lender" as ProjectId, { tracker: JIRA, scope: "LT" }],
        [
          "p_other_acct" as ProjectId,
          {
            tracker: JIRA,
            scope: "OTHER",
            accountId: IssueTrackerAccountId.make("acct-2"),
          },
        ],
      ],
      calls,
    });
    return Effect.gen(function* () {
      const svc = yield* IssueService.IssueService;
      const resolvedSap = yield* svc.resolveUrl("sap://transport/DEVK900123", "p_sap" as ProjectId);
      expect(resolvedSap).toMatchObject({
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        scope: "dev-100",
        key: "DEVK900123",
      });
      expect(sapTransportIssueUrl("dev-100", "DEVK900123")).toContain("sap-transport.local");

      const rebound = yield* svc.resolveUrl(
        `https://${JIRA_WS}/browse/LT-55`,
        "p_sap" as ProjectId,
      );
      expect(rebound).toMatchObject({
        projectId: "p_sap",
        tracker: JIRA,
        key: "LT-55",
        writable: true,
      });

      const notRebound = yield* svc.resolveUrl(
        `https://${JIRA_WS}/browse/OTHER-9`,
        "p_other_acct" as ProjectId,
      );
      expect(notRebound.projectId).toBe("p_other_acct");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "fails with IssueOperationError when no Jira tracker is connected and rejects invalid SAP keys",
    () => {
      const calls: Array<string> = [];
      registerSapBridge([], { p_sap: ["dev-100"] });
      const layer = makeTestLayer({
        projects: [mkProject("p_sap")],
        bindings: [],
        calls,
        includeJira: false,
      });
      return Effect.gen(function* () {
        const svc = yield* IssueService.IssueService;
        const err = yield* svc
          .projectScope("p_sap" as ProjectId, { key: "LT-99" })
          .pipe(Effect.flip);
        expect(err._tag).toBe("IssueOperationError");
        const bad = yield* svc
          .projectScope("p_sap" as ProjectId, { key: "not-a-tr" })
          .pipe(Effect.flip);
        expect(bad._tag).toBe("IssueOperationError");
      }).pipe(Effect.provide(layer));
    },
  );
});
