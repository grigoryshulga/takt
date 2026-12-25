// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates PullRequestDetailPanel renderer boundary routing across entry points without booting a live server.
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  WorkflowReferenceKind,
  type PullRequestDetail,
  type PullRequestListEntry,
  type ScopedThreadRef,
  type WorkflowRunReference,
} from "@t3tools/contracts";
import { useOptionalSapHost } from "@sap-ade/ui/host";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { RightPanelSurfaceContent } from "~/components/chat/RightPanelSurfaceContent";
import { writePullRequestDetailSnapshot } from "~/components/pullRequest/pullRequestDetail.logic";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { WorkflowReferencePanel } from "~/components/workflows/WorkflowReferences";
import { act, render } from "../../test/render";
import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER,
  SAP_PR_WORKSPACE_STORAGE_KEY,
  isSapPrWorkspaceEnabled,
  registerSapPrWorkspaceRenderer,
  setSapPrWorkspaceEnabled,
  type SapPrWorkspaceRendererProps,
} from "./prRendererBoundary";

const harness = vi.hoisted(() => ({
  detailAtom: null as Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, unknown>> | null,
  projects: [] as Array<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
    readonly repositoryIdentity?: {
      readonly provider: SourceControlProviderKind;
      readonly canonicalKey: string;
      readonly locator: {
        readonly source: "git-remote";
        readonly remoteName: string;
        readonly remoteUrl: string;
      };
      readonly webUrl?: string;
    };
  }>,
  serverConfigs: new Map<EnvironmentId, unknown>(),
}));

vi.mock(import("./sapPrActions"), () => ({
  mergeSapPr: vi.fn(),
  resumeSapPrMerge: vi.fn(),
  acceptSapPrState: vi.fn(),
  syncSapPrBaseline: vi.fn(),
  reconcileSapPr: vi.fn(),
  recheckSapPr: vi.fn(),
  detachSapPrDependency: vi.fn(),
  rebindSapPrDependency: vi.fn(),
  fixSapPrWithAgent: vi.fn(),
  openSapPrTransport: vi.fn(),
  hydrateSapPrDetail: vi.fn(async () => null),
  hydrateWorkspaceSapPrs: vi.fn(async () => []),
  invalidateNativePullRequest: vi.fn(async () => undefined),
  tryOpenSyntheticSapUrl: vi.fn(() => false),
  resetSapPrActionsCachesForTests: vi.fn(),
}));
vi.mock(import("~/hooks/useHandleNewThread"), () => ({
  useNewThreadHandler: (() => vi.fn()) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => harness.projects) as never,
  useServerConfigs: (() => harness.serverConfigs) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    isAllowed: true,
    run: vi.fn(),
    error: null,
  })) as never,
}));
vi.mock(import("~/state/usePullRequestStack"), async (original) => ({
  ...(await original()),
  usePullRequestStack: (() => ({
    data: null,
    isFresh: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn(async () => ({ _tag: "Success", value: undefined }))) as never,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  const { AsyncResult: AR, Atom: At } = await import("effect/reactivity");
  const idle = At.make(AR.initial<never, never>(false));
  const allowed = At.make(true);
  const fallbackDetailAtom = At.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
    AR.initial(true),
  );
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      detail: (() => harness.detailAtom ?? fallbackDetailAtom) as never,
      activity: (() => idle) as never,
      checks: (() => idle) as never,
      diff: (() => idle) as never,
      changeBreakdown: (() => idle) as never,
      linkedThreads: (() => idle) as never,
      update: {
        ...actual.pullRequestEnvironment.update,
        permissionAtom: () => allowed,
      },
    },
  };
});

const environmentId = EnvironmentId.make("env-boundary");
const projectId = ProjectId.make("proj-boundary");
const threadRef: ScopedThreadRef = {
  environmentId,
  threadId: ThreadId.make("thread-boundary"),
};

function makeDetail(
  overrides: {
    readonly provider?: SourceControlProviderKind;
    readonly repository?: string;
    readonly number?: number;
    readonly url?: string;
  } = {},
): PullRequestDetail {
  return {
    provider: overrides.provider ?? SourceControlProviderKind.make(SAP_PR_PROVIDER),
    projectId,
    projectTitle: "SAP Project",
    workspaceRoot: "/workspace",
    repository: overrides.repository ?? "sap-pr/dev-main",
    number: overrides.number ?? 42,
    title: "Boundary SAP PR",
    body: "Boundary test body",
    url: overrides.url ?? "https://sap-pr.local/sap-pr/dev-main/pull/42",
    author: { login: "agent", name: "Agent", avatarUrl: null },
    viewer: "dev",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    headBranch: "sap-pr-42",
    baseBranch: "DEV",
    headSha: "abc1234",
    changedFiles: 1,
    additions: 10,
    deletions: 2,
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-20T08:10:00.000Z",
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [],
    mergeCapabilities: { merge: false, squash: false, rebase: false },
    capabilities: {
      diff: true,
      comment: true,
      search: true,
      actions: [],
      mergeMethods: [],
      review: { inlineComment: true, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
      edit: { changeRequest: false, comment: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    },
  };
}

function makeListEntry(overrides: {
  readonly number: number;
  readonly url: string;
}): PullRequestListEntry {
  return {
    provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
    projectId,
    projectTitle: "SAP Project",
    host: SAP_PR_HOST,
    repository: "sap-pr/dev-main",
    number: overrides.number,
    title: "Boundary SAP PR",
    url: overrides.url,
    author: { login: "agent", name: "Agent", avatarUrl: null },
    state: "open",
    isDraft: false,
    headBranch: "sap-pr-42",
    baseBranch: "DEV",
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-20T08:10:00.000Z",
    viewerReviewRequested: false,
    mergeability: "mergeable",
    additions: 10,
    deletions: 2,
    labels: [],
  };
}

function StubSapWorkspace({
  decision,
  initialTab,
  onFallbackToUpstream,
  resolvedReference,
}: SapPrWorkspaceRendererProps) {
  const host = useOptionalSapHost();
  return (
    <div
      data-host-availability={host?.environment.availability ?? "missing"}
      data-initial-tab={initialTab ?? "summary"}
      data-reason={decision.reason}
      data-resolved-host={resolvedReference.host ?? ""}
      data-slot="stub-sap-pr-workspace"
    >
      <span>{`SAP Workspace #${resolvedReference.number}`}</span>
      <button onClick={onFallbackToUpstream} type="button">
        Fallback to upstream
      </button>
    </div>
  );
}

const shortcutContext = () => ({
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
});

function createBoundaryScope() {
  window.localStorage.clear();
  harness.projects = [];
  harness.serverConfigs = new Map();
  harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
    AsyncResult.success(makeDetail()),
  );
  let unregister: (() => void) | null = null;
  return {
    register(renderer: typeof StubSapWorkspace) {
      unregister?.();
      unregister = registerSapPrWorkspaceRenderer(renderer);
    },
    unregister() {
      unregister?.();
      unregister = null;
    },
    [Symbol.dispose]() {
      unregister?.();
      unregister = null;
      window.localStorage.clear();
    },
  };
}

describe("PullRequestDetailPanel renderer boundary", () => {
  it("routes SAP PRs to SapPrWorkspace by default, respects explicit opt-out and storage events, and guards missing renderer", async () => {
    using scope = createBoundaryScope();
    expect(window.localStorage.getItem(SAP_PR_WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(isSapPrWorkspaceEnabled()).toBe(true);
    scope.register(StubSapWorkspace);
    await using screen = await render(
      <PullRequestDetailPanel
        environmentId={environmentId}
        getShortcutContext={shortcutContext}
        reference={{
          projectId,
          host: SAP_PR_HOST,
          repository: "sap-pr/dev-main",
          number: 42,
        }}
        shortcutsEnabled={false}
      />,
    );

    await expect.element(screen.getByText("SAP Workspace #42")).toBeVisible();
    expect(document.querySelector('[data-slot="stub-sap-pr-workspace"]')).not.toBeNull();

    // Explicit opt-out writes "0" and falls back to plain upstream UI (no legacy SAP slots).
    await act(async () => {
      setSapPrWorkspaceEnabled(false);
    });
    expect(window.localStorage.getItem(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("0");
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
    expect(document.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();
    expect(document.querySelector('[data-slot="sap-pr-merge-status-banner"]')).toBeNull();
    expect(document.querySelector('[data-slot="sap-pr-header-progress-badge"]')).toBeNull();

    // Re-enabling writes "1" and restores SapPrWorkspace.
    await act(async () => {
      setSapPrWorkspaceEnabled(true);
    });
    expect(window.localStorage.getItem(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("1");
    await expect.element(screen.getByText("SAP Workspace #42")).toBeVisible();

    // Cross-tab storage event with "false" triggers opt-out reactively.
    await act(async () => {
      window.localStorage.setItem(SAP_PR_WORKSPACE_STORAGE_KEY, " FALSE ");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SAP_PR_WORKSPACE_STORAGE_KEY,
          newValue: " FALSE ",
          oldValue: "1",
        }),
      );
    });
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
    expect(document.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();

    // Removing the key via storage event returns to default-ON.
    await act(async () => {
      window.localStorage.removeItem(SAP_PR_WORKSPACE_STORAGE_KEY);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SAP_PR_WORKSPACE_STORAGE_KEY,
          newValue: null,
          oldValue: " FALSE ",
        }),
      );
    });
    await expect.element(screen.getByText("SAP Workspace #42")).toBeVisible();

    // Even with default-ON, missing registered workspace safely falls back to upstream.
    await act(async () => {
      scope.unregister();
    });
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
    expect(document.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();
  });

  it("routes RightPanelSurfaceContent SAP tabs under default-ON while keeping GitHub and GitLab upstream", async () => {
    using scope = createBoundaryScope();
    scope.register(StubSapWorkspace);
    harness.projects = [
      {
        environmentId,
        id: projectId,
        title: "GitHub Workspace",
        workspaceRoot: "/workspace",
        repositoryIdentity: {
          provider: SourceControlProviderKind.make("github"),
          canonicalKey: "github.com/owner/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://github.com/owner/repo",
          },
          webUrl: "https://github.com/owner/repo",
        },
      },
    ];
    harness.serverConfigs = new Map([[environmentId, { environment: { capabilities: {} } }]]);

    // Legacy tab persisted without host, backed by a host-keyed sap-pr.local snapshot inside a GitHub project.
    writePullRequestDetailSnapshot(
      window.localStorage,
      environmentId,
      { projectId, host: SAP_PR_HOST, repository: "sap-pr/dev-main", number: 42 },
      makeDetail(),
    );

    const commonProps = {
      activeSurfaceId: "pull-request:legacy",
      composerDraftTarget: threadRef,
      environmentId,
      files: {
        availableEditors: [],
        onOpenFile: () => {},
        onPendingChange: () => {},
        pendingSurfaceIds: new Set<string>(),
        projectName: "GitHub Workspace",
        workspaceRoot: "/workspace",
      },
      getShortcutContext: shortcutContext,
      issuesSupported: false,
      keybindings: [] as never,
      onCloseSurface: () => {},
      onSendAnnotation: () => {},
      previewScripts: undefined,
      pullRequest: {
        branchPullRequest: null,
        capabilityKnown: true,
        linkedPullRequest: null,
        onBack: undefined,
        projectId,
        pullRequests: [],
        supported: true,
      },
      serverThreadRef: threadRef,
      sideChatParentPanel: {
        hostRef: threadRef,
        openToolDiff: () => {},
        runShellCommand: () => {},
      },
      terminal: {} as never,
      threadRef,
      visible: true,
      workspaceMutationId: null,
      workspaceRevision: null,
    };

    await using screen = await render(
      <RightPanelSurfaceContent
        {...commonProps}
        surface={{
          id: "pull-request:legacy",
          kind: "pull-request",
          projectId,
          repository: "sap-pr/dev-main",
          number: 42,
          detailTab: "commits",
        }}
      />,
    );

    await expect.element(screen.getByText("SAP Workspace #42")).toBeVisible();
    const stub = screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]');
    expect(stub).not.toBeNull();
    // On a clean cold load, the host-keyed sap-pr.local snapshot resolves through snapshotDetail.
    expect(stub?.getAttribute("data-reason")).toBe("snapshot");
    expect(stub?.getAttribute("data-resolved-host")).toBe(SAP_PR_HOST);
    expect(stub?.getAttribute("data-initial-tab")).toBe("commits");
    expect(stub?.getAttribute("data-host-availability")).toBe("enabled");

    // Flipping the flag off reverts the mounted panel back to plain upstream UI immediately.
    await act(async () => {
      setSapPrWorkspaceEnabled(false);
    });
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
    expect(screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();

    // Non-SAP GitHub PR stays on upstream when back on default-ON.
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(
        makeDetail({
          provider: SourceControlProviderKind.make("github"),
          repository: "owner/repo",
          number: 7,
          url: "https://github.com/owner/repo/pull/7",
        }),
      ),
    );
    await act(async () => {
      setSapPrWorkspaceEnabled(true);
    });
    await screen.rerender(
      <RightPanelSurfaceContent
        {...commonProps}
        activeSurfaceId="pull-request:gh"
        surface={{
          id: "pull-request:gh",
          kind: "pull-request",
          projectId,
          host: "github.com",
          repository: "owner/repo",
          number: 7,
        }}
      />,
    );
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();

    // Non-SAP GitLab MR also stays untouched on upstream under default-ON.
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(
        makeDetail({
          provider: SourceControlProviderKind.make("gitlab"),
          repository: "group/project",
          number: 18,
          url: "https://gitlab.example.test/group/project/-/merge_requests/18",
        }),
      ),
    );
    await screen.rerender(
      <RightPanelSurfaceContent
        {...commonProps}
        activeSurfaceId="pull-request:gl"
        surface={{
          id: "pull-request:gl",
          kind: "pull-request",
          projectId,
          host: "gitlab.example.test",
          repository: "group/project",
          number: 18,
        }}
      />,
    );
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();
  });

  it("routes WorkflowReferencePanel and PullRequestDetailPanel fallback/listEntry cases under default-ON", async () => {
    using scope = createBoundaryScope();
    scope.register(StubSapWorkspace);

    const workflowRef: WorkflowRunReference = {
      kind: WorkflowReferenceKind.pullRequest,
      key: `${projectId}:${SAP_PR_HOST}:sap-pr/dev-main#42`,
      address: {
        projectId,
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-main",
        number: 42,
      },
      title: "Workflow SAP PR",
      url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
      state: "open",
      steps: ["review"],
      origin: "step",
    };

    await using screen = await render(
      <WorkflowReferencePanel environmentId={environmentId} reference={workflowRef} />,
    );

    await expect.element(screen.getByText("SAP Workspace #42")).toBeVisible();

    // Triggering per-PR fallback switches this PR back to plain upstream UI without affecting another PR.
    await userEvent.click(screen.getByRole("button", { name: "Fallback to upstream" }));
    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
    expect(screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]')).toBeNull();

    // Switching to another PR with host-less reference + matching listEntry routes back to workspace.
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail({ number: 43 })),
    );
    await screen.rerender(
      <PullRequestDetailPanel
        environmentId={environmentId}
        getShortcutContext={shortcutContext}
        listEntry={makeListEntry({
          number: 43,
          url: "https://sap-pr.local/sap-pr/dev-main/pull/43",
        })}
        reference={{
          projectId,
          host: "   ",
          repository: "sap-pr/dev-main",
          number: 43,
        }}
        shortcutsEnabled={false}
      />,
    );

    const stub = screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]');
    expect(stub?.getAttribute("data-reason")).toBe("list-entry");
    expect(stub?.getAttribute("data-resolved-host")).toBe(SAP_PR_HOST);
    await expect.element(screen.getByText("SAP Workspace #43")).toBeVisible();

    // Cold-loaded legacy host-less sap-pr/<profile> tab with no snapshot or list entry still resolves to SAP.
    harness.projects = [
      {
        environmentId,
        id: projectId,
        title: "Hybrid GitHub Repo",
        workspaceRoot: "/workspace",
        repositoryIdentity: {
          provider: SourceControlProviderKind.make("github"),
          canonicalKey: "github.com/owner/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://github.com/owner/repo",
          },
          webUrl: "https://github.com/owner/repo",
        },
      },
    ];
    harness.serverConfigs = new Map([[environmentId, { environment: { capabilities: {} } }]]);
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail({ number: 44 })),
    );
    await screen.rerender(
      <PullRequestDetailPanel
        environmentId={environmentId}
        getShortcutContext={shortcutContext}
        reference={{
          projectId,
          repository: "sap-pr/dev-main",
          number: 44,
        }}
        shortcutsEnabled={false}
      />,
    );
    const coldStub = screen.container.querySelector('[data-slot="stub-sap-pr-workspace"]');
    expect(coldStub?.getAttribute("data-reason")).toBe("sap-repository");
    expect(coldStub?.getAttribute("data-resolved-host")).toBe(SAP_PR_HOST);
    await expect.element(screen.getByText("SAP Workspace #44")).toBeVisible();
  });
});
