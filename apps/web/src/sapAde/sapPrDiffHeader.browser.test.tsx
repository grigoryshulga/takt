// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates PullRequestCodeTab SAP PR diff headers and testclasses toggle without booting a live server.
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestDiffResult,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  patch: "",
}));

const diffAtoms = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    diffAtom: Atom.family((patch: string) =>
      Atom.make(
        AsyncResult.success<PullRequestDiffResult>({
          patch,
          truncated: false,
          nextCursor: null,
        }),
      ),
    ),
  };
});

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn()) as never,
}));

vi.mock(import("../components/pullRequest/usePullRequestFilesViewed"), () => ({
  usePullRequestFilesViewed: () => ({
    enabled: false,
    viewedCount: 0,
    isViewed: () => false,
    isStale: () => false,
    setViewed: () => {},
    truncated: false,
    error: null,
    refresh: () => {},
  }),
}));

vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (() => diffAtoms.diffAtom(mocks.patch)) as never,
    },
  };
});

import PullRequestCodeTab from "../components/pullRequest/PullRequestCodeTab";

const filePatch = (path: string, oldPath = path) =>
  [
    `diff --git a/${oldPath} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${oldPath}`,
    `+++ b/${path}`,
    "@@ -1,2 +1,2 @@",
    "-DATA lv_old TYPE i.",
    "+DATA lv_new TYPE i.",
    " lv_new = 1.",
    "",
  ].join("\n");

const renamePatch = (oldPath: string, newPath: string) =>
  [
    `diff --git a/${oldPath} b/${newPath}`,
    "similarity index 90%",
    `rename from ${oldPath}`,
    `rename to ${newPath}`,
    "index 1111111..2222222 100644",
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
    "@@ -1,2 +1,2 @@",
    "-CLASS zcl_old_service DEFINITION PUBLIC.",
    "+CLASS zcl_new_service DEFINITION PUBLIC.",
    " ENDCLASS.",
    "",
  ].join("\n");

function makeSapDetail(changedFiles: number): PullRequestDetailView {
  return {
    provider: SourceControlProviderKind.make("sap-ade"),
    projectId: ProjectId.make("sap-project"),
    projectTitle: "SAP Project",
    workspaceRoot: "/workspace",
    repository: "sap-pr/erp-dev",
    number: 164,
    title: "SAP PR diff headers",
    body: "",
    url: "https://sap-pr.local/sap-pr/erp-dev/pull/164",
    author: { login: "dev", name: "Dev", avatarUrl: null },
    viewer: "dev",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: changedFiles,
    deletions: changedFiles,
    changedFiles,
    headBranch: "feature",
    baseBranch: "DEV",
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [],
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: [],
    mergeCapabilities: { merge: false, squash: false, rebase: false },
    capabilities: {
      diff: true,
      comment: false,
      search: true,
      actions: [],
      mergeMethods: [],
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
      edit: { changeRequest: false, comment: false },
    },
    viewerPermissions: {
      actions: [],
      comment: false,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    },
  };
}

function setup(patch: string) {
  window.localStorage.removeItem("t3code.diffHideTestFiles");
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  mocks.patch = patch;
  const environmentId = EnvironmentId.make(expect.getState().currentTestName ?? "sap-env");
  return { environmentId };
}

describe("SAP PR diff headers and testclasses toggle", () => {
  it("renders flat SAP object headers, rename arrow, clean non-abapGit paths, and toggles testclasses", async () => {
    const patch =
      filePatch("src/zcl_demo_price_service.clas.abap") +
      filePatch("src/zcl_demo_price_service.clas.testclasses.abap") +
      filePatch("src/zdemo_recalc_job.prog.abap") +
      renamePatch("src/zcl_old_service.clas.abap", "src/zcl_new_service.clas.abap") +
      filePatch("README.md");
    const { environmentId } = setup(patch);
    const detail = makeSapDetail(5);
    const container = document.createElement("div");
    container.style.cssText = "display:block;height:900px;width:900px;";

    await using screen = await render(
      <PullRequestCodeTab
        environmentId={environmentId}
        detail={detail}
        onRefresh={() => {}}
        onSelectedCommitChange={() => {}}
        reference={detail}
        scrollerRef={() => {}}
        selectedCommitOid={null}
      />,
      { container },
    );

    await vi.waitFor(
      () => {
        const titles = container.querySelectorAll('[data-slot="sap-pr-diff-object-title"]');
        expect(titles.length, `html=${container.innerHTML.slice(0, 1200)}`).toBeGreaterThanOrEqual(
          4,
        );
      },
      { timeout: 10000 },
    );

    const mainClass = container.querySelector(
      '[data-slot="sap-pr-diff-object-title"][data-sap-diff-tooltip="src/zcl_demo_price_service.clas.abap"]',
    );
    expect(mainClass).toBeTruthy();
    expect(mainClass?.querySelector('[data-slot="sap-pr-diff-type-badge"]')?.textContent).toBe(
      "CLAS",
    );
    expect(mainClass?.querySelector('[data-slot="sap-pr-diff-object-name"]')?.textContent).toBe(
      "ZCL_DEMO_PRICE_SERVICE",
    );
    expect(mainClass?.querySelector('[data-slot="sap-pr-diff-part-badge"]')).toBeNull();
    expect(mainClass?.textContent).not.toContain("→");
    expect(mainClass?.textContent).not.toContain(".clas.abap");

    const testClass = container.querySelector(
      '[data-slot="sap-pr-diff-object-title"][data-sap-diff-tooltip="src/zcl_demo_price_service.clas.testclasses.abap"]',
    );
    expect(testClass?.querySelector('[data-slot="sap-pr-diff-part-badge"]')?.textContent).toBe(
      "TESTCLASSES",
    );

    const renamed = container.querySelector(
      '[data-slot="sap-pr-diff-object-title"][data-sap-diff-tooltip="src/zcl_old_service.clas.abap → src/zcl_new_service.clas.abap"]',
    );
    expect(renamed?.querySelector('[data-slot="sap-pr-diff-object-name"]')?.textContent).toBe(
      "ZCL_OLD_SERVICE → ZCL_NEW_SERVICE",
    );

    const nonAbap = container.querySelector('[data-slot="sap-pr-diff-file-title"]');
    expect(nonAbap?.textContent).toBe("README.md");
    expect(nonAbap?.getAttribute("data-sap-diff-tooltip")).toBe("README.md");

    const toggle = screen.getByRole("button", { name: "Скрыть тест-классы (1)" });
    await expect.element(toggle).toBeVisible();
    await userEvent.click(toggle);

    await expect
      .element(screen.getByRole("button", { name: "Показать тест-классы (1)" }))
      .toBeVisible();
    await vi.waitFor(() => {
      expect(
        container.querySelector(
          '[data-slot="sap-pr-diff-object-title"][data-sap-diff-tooltip="src/zcl_demo_price_service.clas.testclasses.abap"]',
        ),
      ).toBeNull();
    });

    await userEvent.click(screen.getByRole("button", { name: "Показать тест-классы (1)" }));
    await vi.waitFor(() => {
      expect(
        container.querySelector(
          '[data-slot="sap-pr-diff-object-title"][data-sap-diff-tooltip="src/zcl_demo_price_service.clas.testclasses.abap"]',
        ),
      ).toBeTruthy();
    });
  });

  it("shows compact inline empty state when all files are hidden testclasses", async () => {
    const { environmentId } = setup(filePatch("src/zcl_only_tests.clas.testclasses.abap"));
    const detail = makeSapDetail(1);
    const container = document.createElement("div");
    container.style.cssText = "display:block;height:500px;width:700px;";

    await using screen = await render(
      <PullRequestCodeTab
        environmentId={environmentId}
        detail={detail}
        onRefresh={() => {}}
        onSelectedCommitChange={() => {}}
        reference={detail}
        scrollerRef={() => {}}
        selectedCommitOid={null}
      />,
      { container },
    );

    const toggle = screen.getByRole("button", { name: "Скрыть тест-классы (1)" });
    await expect.element(toggle).toBeVisible();
    await toggle.click();
    await vi.waitFor(
      () => {
        const empty = container.querySelector('[data-slot="sap-pr-hidden-tests-empty"]');
        expect(empty?.textContent, container.textContent ?? "").toContain("Скрыто тест-классов: 1");
      },
      { timeout: 10000 },
    );

    await userEvent.click(screen.getByRole("button", { name: "Показать", exact: true }));
    await vi.waitFor(() => {
      expect(container.querySelector('[data-slot="sap-pr-diff-part-badge"]')?.textContent).toBe(
        "TESTCLASSES",
      );
    });
  });

  it("keeps badges and diff counters unclipped at 390px narrow width", async () => {
    await page.viewport(390, 844);
    const { environmentId } = setup(
      filePatch("src/zcl_very_long_price_calculation_service.clas.testclasses.abap"),
    );
    const detail = makeSapDetail(1);
    const container = document.createElement("div");
    container.style.cssText = "display:block;height:600px;width:390px;";

    await using _screen = await render(
      <PullRequestCodeTab
        environmentId={environmentId}
        detail={detail}
        onRefresh={() => {}}
        onSelectedCommitChange={() => {}}
        reference={detail}
        scrollerRef={() => {}}
        selectedCommitOid={null}
      />,
      { container },
    );

    await vi.waitFor(
      () => {
        const title = container.querySelector(
          '[data-slot="sap-pr-diff-object-title"]',
        ) as HTMLElement | null;
        expect(title, `rendered: ${container.innerHTML.slice(0, 800)}`).toBeTruthy();
        const diffContainer = container.querySelector("diffs-container");
        const header = diffContainer?.shadowRoot?.querySelector(
          "[data-diffs-header]",
        ) as HTMLElement | null;
        expect(header).toBeTruthy();
        expect(header!.scrollWidth).toBeLessThanOrEqual(header!.clientWidth + 1);
        const partBadge = title!.querySelector(
          '[data-slot="sap-pr-diff-part-badge"]',
        ) as HTMLElement;
        expect(partBadge.textContent).toBe("TESTCLASSES");
        expect(partBadge.getBoundingClientRect().height).toBeLessThanOrEqual(22);
      },
      { timeout: 10000 },
    );
  });
});
