import rightPanelSurfaceContentSource from "../components/chat/RightPanelSurfaceContent.tsx?raw";
import pullRequestsPageSource from "../components/pullRequest/PullRequestsPage.tsx?raw";
import issuesPageSource from "../components/issue/IssuesPage.tsx?raw";
import workflowReferencesSource from "../components/workflows/WorkflowReferences.tsx?raw";
import {
  ProjectId,
  SourceControlProviderKind,
  type PullRequestRef,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER,
  SAP_PR_WORKSPACE_STORAGE_KEY,
  getRegisteredSapPrWorkspaceRenderer,
  isSapPrHost,
  isSapPrProvider,
  isSapPrRepository,
  isSapPrUrl,
  isSapPrWorkspaceEnabled,
  normalizeOptionalHost,
  registerSapPrWorkspaceRenderer,
  resolveBoundaryPullRequestReference,
  resolvePullRequestRenderer,
  setSapPrWorkspaceEnabled,
  type SapPrWorkspaceRenderer,
} from "./prRendererBoundary";

const projectId = ProjectId.make("proj-1");
const sapRepo = "sap-pr/dev-main";
const githubRepo = "owner/repo";

function makeRef(overrides: Partial<PullRequestRef> = {}): PullRequestRef {
  return {
    projectId,
    repository: sapRepo,
    number: 42,
    ...overrides,
  };
}

function makeIdentity(provider: string, canonicalKey: string): RepositoryIdentity {
  return {
    provider: SourceControlProviderKind.make(provider),
    canonicalKey,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://${canonicalKey}`,
    },
    webUrl: `https://${canonicalKey}`,
  };
}

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    raw: map,
  };
}

describe("prRendererBoundary helpers", () => {
  it("normalizes SAP PR providers, hosts, and URLs while rejecting spoofed hosts", () => {
    expect(isSapPrProvider(SAP_PR_PROVIDER)).toBe(true);
    expect(isSapPrProvider(" SAP-ADE ")).toBe(true);
    expect(isSapPrProvider("github")).toBe(false);
    expect(isSapPrProvider(null)).toBe(false);

    expect(normalizeOptionalHost(" SAP-PR.LOCAL ")).toBe(SAP_PR_HOST);
    expect(normalizeOptionalHost("   ")).toBeUndefined();
    expect(normalizeOptionalHost("")).toBeUndefined();
    expect(normalizeOptionalHost(undefined)).toBeUndefined();

    expect(isSapPrHost("sap-pr.local")).toBe(true);
    expect(isSapPrHost(" SAP-PR.LOCAL ")).toBe(true);
    expect(isSapPrHost("github.com")).toBe(false);
    expect(isSapPrHost("sap-pr.local.evil.test")).toBe(false);

    expect(isSapPrRepository("sap-pr/dev-main")).toBe(true);
    expect(isSapPrRepository(" SAP-PR/ERP ")).toBe(true);
    expect(isSapPrRepository("sap-pr/")).toBe(false);
    expect(isSapPrRepository("owner/repo")).toBe(false);
    expect(isSapPrRepository(null)).toBe(false);

    expect(isSapPrUrl("https://sap-pr.local/sap-pr/dev-main/pull/42")).toBe(true);
    expect(isSapPrUrl("  HTTP://SAP-PR.LOCAL/sap-pr/dev-main/pull/42#issuecomment-1  ")).toBe(true);
    expect(isSapPrUrl("https://sap-pr.local.evil.test/sap-pr/dev-main/pull/42")).toBe(false);
    expect(isSapPrUrl("ftp://sap-pr.local/sap-pr/dev-main/pull/42")).toBe(false);
    expect(isSapPrUrl("https://github.com/owner/repo/pull/42")).toBe(false);
    expect(isSapPrUrl("not-a-url")).toBe(false);
  });

  it("keeps the workspace flag on by default with explicit opt-out and symmetric switching", () => {
    const storage = makeMemoryStorage();
    expect(isSapPrWorkspaceEnabled(storage)).toBe(true);

    setSapPrWorkspaceEnabled(false, storage);
    expect(storage.raw.get(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("0");
    expect(isSapPrWorkspaceEnabled(storage)).toBe(false);

    setSapPrWorkspaceEnabled(true, storage);
    expect(storage.raw.get(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("1");
    expect(isSapPrWorkspaceEnabled(storage)).toBe(true);

    expect(isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: "" }))).toBe(
      true,
    );
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: "   " })),
    ).toBe(true);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: " true " })),
    ).toBe(true);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: "invalid" })),
    ).toBe(true);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: "0" })),
    ).toBe(false);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: " 0 " })),
    ).toBe(false);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: "false" })),
    ).toBe(false);
    expect(
      isSapPrWorkspaceEnabled(makeMemoryStorage({ [SAP_PR_WORKSPACE_STORAGE_KEY]: " FALSE " })),
    ).toBe(false);

    const throwingStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(isSapPrWorkspaceEnabled(throwingStorage)).toBe(true);
    expect(() => setSapPrWorkspaceEnabled(false, throwingStorage)).not.toThrow();
    expect(() => setSapPrWorkspaceEnabled(true, throwingStorage)).not.toThrow();
    expect(isSapPrWorkspaceEnabled(null)).toBe(true);
  });

  it("restores active workspace renderer safely on out-of-order and idempotent unsubscribe", () => {
    const first = vi.fn(() => null) as unknown as SapPrWorkspaceRenderer;
    const second = vi.fn(() => null) as unknown as SapPrWorkspaceRenderer;
    expect(getRegisteredSapPrWorkspaceRenderer()).toBeNull();
    const undoFirst = registerSapPrWorkspaceRenderer(first);
    const undoSecond = registerSapPrWorkspaceRenderer(second);
    try {
      expect(getRegisteredSapPrWorkspaceRenderer()).toBe(second);
      undoFirst();
      expect(getRegisteredSapPrWorkspaceRenderer()).toBe(second);
      undoFirst();
      expect(getRegisteredSapPrWorkspaceRenderer()).toBe(second);
      undoSecond();
      expect(getRegisteredSapPrWorkspaceRenderer()).toBeNull();
    } finally {
      undoSecond();
      undoFirst();
    }
  });
});

describe("resolvePullRequestRenderer", () => {
  it("always selects upstream when the workspace flag is disabled while still classifying SAP", () => {
    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: false,
        reference: makeRef({ host: SAP_PR_HOST }),
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: true,
      reason: "flag-disabled",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: false,
        reference: makeRef({ host: "github.com", repository: githubRepo }),
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "flag-disabled",
    });
  });

  it("prioritizes explicit reference.host over conflicting secondary signals", () => {
    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ host: " SAP-PR.LOCAL " }),
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "reference-host",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ host: "github.com", repository: sapRepo }),
        listEntry: {
          projectId,
          host: SAP_PR_HOST,
          repository: sapRepo,
          number: 42,
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
        repositoryIdentity: makeIdentity(SAP_PR_PROVIDER, "sap-pr.local/sap-pr/dev-main"),
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "non-sap-reference-host",
    });
  });

  it("resolves host-less and whitespace-host legacy references across fallback signals in order", () => {
    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ host: "   " }),
        listEntry: {
          projectId,
          host: SAP_PR_HOST,
          repository: sapRepo,
          number: 42,
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "list-entry",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        listEntry: {
          projectId,
          host: SAP_PR_HOST,
          repository: sapRepo,
          number: 99,
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/99",
        },
        revealUrl: "https://sap-pr.local/sap-pr/dev-main/pull/42#issuecomment-5",
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "reveal-url",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        revealUrl: "https://github.com/owner/repo/pull/42",
        detail: {
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "non-sap-reveal-url",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        detail: {
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "detail",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        sharedSummary: {
          projectId,
          repository: "SAP-PR/DEV-MAIN",
          number: 42,
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "summary",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        sharedSummary: {
          projectId,
          repository: sapRepo,
          number: 7,
          provider: SourceControlProviderKind.make("github"),
          url: "https://github.com/sap-pr/dev-main/pull/7",
        },
        snapshotDetail: {
          projectId,
          repository: sapRepo,
          number: 42,
          provider: SourceControlProviderKind.make(SAP_PR_PROVIDER),
          url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
        },
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "snapshot",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ repository: "owner/repo" }),
        repositoryIdentity: makeIdentity(SAP_PR_PROVIDER, "sap-pr.local/sap-pr/dev-main"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "project-provider",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef(),
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "sap-workspace",
      isSap: true,
      reason: "sap-repository",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ repository: "owner/repo" }),
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "non-sap-project-provider",
    });

    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ repository: "owner/repo" }),
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "unresolved",
    });
  });

  it("handles list entries with non-SAP host or URL when reference.host is omitted", () => {
    expect(
      resolvePullRequestRenderer({
        workspaceEnabled: true,
        reference: makeRef({ repository: githubRepo }),
        listEntry: {
          projectId,
          host: "gitlab.example.test",
          repository: githubRepo,
          number: 42,
          provider: SourceControlProviderKind.make("gitlab"),
          url: "https://gitlab.example.test/owner/repo/-/merge_requests/42",
        },
      }),
    ).toEqual({
      renderer: "upstream",
      isSap: false,
      reason: "non-sap-list-entry",
    });
  });
});

describe("resolveBoundaryPullRequestReference", () => {
  it("normalizes explicit hosts, fills sap-pr.local for host-less SAP refs, and respects server support", () => {
    expect(
      resolveBoundaryPullRequestReference({
        reference: makeRef({
          host: " SAP-PR.LOCAL ",
          expectedAccountId: "acct-1",
          allowStale: true,
        }),
        isSap: true,
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
        supportsThreadPullRequests: false,
      }),
    ).toEqual({
      projectId,
      repository: sapRepo,
      number: 42,
      host: SAP_PR_HOST,
      expectedAccountId: "acct-1",
      allowStale: true,
    });

    expect(
      resolveBoundaryPullRequestReference({
        reference: makeRef({ host: "   " }),
        isSap: true,
        repositoryIdentity: undefined,
        supportsThreadPullRequests: false,
      }),
    ).toEqual({
      projectId,
      repository: sapRepo,
      number: 42,
      host: SAP_PR_HOST,
    });

    expect(
      resolveBoundaryPullRequestReference({
        reference: makeRef({ repository: githubRepo }),
        isSap: false,
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
        supportsThreadPullRequests: true,
      }),
    ).toEqual({
      projectId,
      repository: githubRepo,
      number: 42,
      host: "github.com",
    });

    expect(
      resolveBoundaryPullRequestReference({
        reference: makeRef({ repository: githubRepo }),
        isSap: false,
        repositoryIdentity: makeIdentity("github", "github.com/owner/repo"),
        supportsThreadPullRequests: false,
      }),
    ).toEqual({
      projectId,
      repository: githubRepo,
      number: 42,
    });
  });
});

describe("all four PR entry points share PullRequestDetailPanel", () => {
  const entryPoints = [
    ["src/components/chat/RightPanelSurfaceContent.tsx", rightPanelSurfaceContentSource],
    ["src/components/pullRequest/PullRequestsPage.tsx", pullRequestsPageSource],
    ["src/components/issue/IssuesPage.tsx", issuesPageSource],
    ["src/components/workflows/WorkflowReferences.tsx", workflowReferencesSource],
  ] as const;

  it("routes all entry points through PullRequestDetailPanel without direct renderer switching", () => {
    for (const [relPath, source] of entryPoints) {
      expect(source, relPath).toContain("<PullRequestDetailPanel");
      expect(source, relPath).not.toContain("prRendererBoundary");
      expect(source, relPath).not.toContain("registerSapPrWorkspaceRenderer");
    }
  });
});
