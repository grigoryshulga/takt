// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates SAP PR native UI seams in PullRequestDetailPanel, PullRequestRow, and ThreadDetailsPrRow without booting a live server.
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetail,
  type PullRequestRef,
} from "@t3tools/contracts";
import { useSapStore, type SapBackgroundJob, type SapPullRequest } from "@sap-ade/ui";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Exit from "effect/Exit";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";

const harness = vi.hoisted(() => ({
  detailAtom: null as Atom.Atom<AsyncResult.AsyncResult<PullRequestDetail, unknown>> | null,
  resumeMerge: vi.fn(),
  acceptSapState: vi.fn(),
  syncBaseline: vi.fn(),
  fixWithAgent: vi.fn(),
  openTransport: vi.fn(),
  hydrateDetail: vi.fn(),
  hydrateWorkspace: vi.fn(),
  invalidateNative: vi.fn(),
  submitReview: vi.fn(),
}));

vi.mock(import("./sapPrActions"), () => ({
  mergeSapPr: vi.fn(),
  resumeSapPrMerge: harness.resumeMerge,
  acceptSapPrState: harness.acceptSapState,
  syncSapPrBaseline: harness.syncBaseline,
  reconcileSapPr: vi.fn(),
  recheckSapPr: vi.fn(),
  detachSapPrDependency: vi.fn(),
  rebindSapPrDependency: vi.fn(),
  fixSapPrWithAgent: harness.fixWithAgent,
  openSapPrTransport: harness.openTransport,
  hydrateSapPrDetail: harness.hydrateDetail,
  hydrateWorkspaceSapPrs: harness.hydrateWorkspace,
  invalidateNativePullRequest: harness.invalidateNative,
  tryOpenSyntheticSapUrl: vi.fn(() => false),
  resetSapPrActionsCachesForTests: vi.fn(),
}));

vi.mock(import("~/hooks/useHandleNewThread"), () => ({
  useNewThreadHandler: (() => vi.fn()) as never,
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
  useAtomCommand: (() => harness.submitReview) as never,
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

import { PullRequestComposer } from "~/components/pullRequest/PullRequestComposer";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { PullRequestRow } from "~/components/pullRequest/PullRequestRow";
import {
  pullRequestReviewKey,
  usePullRequestReviewStore,
} from "~/components/pullRequest/pullRequestReviewStore";
import { toastManager } from "~/components/ui/toast";
import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import { SAP_PR_WORKSPACE_STORAGE_KEY, setSapPrWorkspaceEnabled } from "./prRendererBoundary";
import {
  buildSapPrReviewToast,
  isSapPrStaleSource,
  renderSapThreadPrRow,
  resolveSapPrStaleBannerState,
  revealDiscussions,
  SapPrStaleBanner,
} from "./sapPrSlots";

const environmentId = EnvironmentId.make("env-sap");
const projectId = ProjectId.make("proj-sap");

function makeDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("sap-ade"),
    projectId,
    projectTitle: "SAP Project",
    workspaceRoot: "/workspace",
    repository: "sap-pr/dev-main",
    number: 2,
    title: "Добавить проверку sy-subrc и fallback",
    body: "Описание SAP PR",
    url: "https://sap-pr.local/sap-pr/dev-main/pull/2",
    author: { login: "agent", name: "Агент", avatarUrl: null },
    viewer: "dev",
    state: "open",
    isDraft: false,
    headBranch: "sap-pr-2",
    baseBranch: "DEV",
    headSha: "8f3a1c2",
    changedFiles: 2,
    additions: 42,
    deletions: 8,
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:10:00.000Z",
    mergedAt: null,
    closedAt: null,
    mergeability: "mergeable",
    checks: [],
    reviewers: [],
    labels: [],
    capabilities: {
      diff: true,
      comment: true,
      search: true,
      actions: ["merge", "close"],
      mergeMethods: ["merge"],
      review: { verdicts: ["comment"], inlineComment: true, reply: true, resolve: true },
      reviewers: { request: false, listCandidates: false },
      edit: { changeRequest: true, comment: true },
      stacks: false,
      stackActions: false,
      stackAutoMerge: false,
    },
    mergeCapabilities: {
      merge: true,
      squash: false,
      rebase: false,
    },
    viewerPermissions: {
      actions: ["merge", "close"],
      comment: true,
      resolve: true,
      verdicts: ["comment"],
      requestReviewers: false,
    },
    ...overrides,
  };
}

function makeSapPr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-2",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Добавить проверку sy-subrc и fallback",
    state: "open",
    commits: [
      {
        oid: "8f3a1c2deadbeef",
        seq: 2,
        title: "Добавить fallback при отсутствии записи",
        author: { kind: "agent", name: "Агент" },
        timestamp: "2026-12-16T08:21:00.000Z",
        additions: 16,
        deletions: 2,
        changedFiles: 1,
        touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_WM_PICKING_ORDER" }],
      },
    ],
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:21:00.000Z",
    ...overrides,
  };
}

function makeMergeJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-merge-2",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev-main",
    prId: "pr-2",
    prNumber: 2,
    commitOid: "8f3a1c2",
    state: "running",
    phase: "executing",
    label: "Публикация в SAP (2 из 5)",
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    startedAt: "2026-12-16T08:20:00.000Z",
    updatedAt: "2026-12-16T08:21:00.000Z",
    ...overrides,
  };
}

function makeRowEntry(
  overrides: Partial<EnvironmentPullRequestEntry> = {},
): EnvironmentPullRequestEntry {
  return {
    environmentId,
    provider: SourceControlProviderKind.make("sap-ade"),
    projectId,
    projectTitle: "SAP Project",
    host: "sap-pr.local",
    repository: "sap-pr/dev-main",
    number: 2,
    title: "Проверка sy-subrc и fallback",
    url: "https://sap-pr.local/sap-pr/dev-main/pull/2",
    state: "open",
    isDraft: false,
    headBranch: "sap-pr-2",
    baseBranch: "DEV",
    updatedAt: "2026-12-16T08:24:00.000Z",
    author: { login: "agent", name: "Агент", avatarUrl: null },
    mergeability: "mergeable",
    additions: 42,
    deletions: 8,
    labels: [],
    visibility: "public",
    ...overrides,
  } as EnvironmentPullRequestEntry;
}

function resetHarness(): void {
  vi.clearAllMocks();
  harness.hydrateDetail.mockResolvedValue(null);
  harness.hydrateWorkspace.mockResolvedValue([]);
  harness.invalidateNative.mockResolvedValue(undefined);
  harness.submitReview.mockResolvedValue({ _tag: "Success", value: undefined });
  useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
  usePullRequestReviewStore.setState({ drafts: {}, summaries: {} });
}

function createLegacyRendererScope() {
  setSapPrWorkspaceEnabled(false);
  return {
    [Symbol.dispose]() {
      window.localStorage.removeItem(SAP_PR_WORKSPACE_STORAGE_KEY);
    },
  };
}

describe("sapPrSlots native UI seams", () => {
  it("renders SAP PR banner states, header badge, and Commits tab in PullRequestDetailPanel without affecting GitHub PRs", async () => {
    using _legacy = createLegacyRendererScope();
    resetHarness();
    const sapPr = makeSapPr({
      state: "needs_attention",
      resolvedTransport: "DEVK904812",
      reconcileReport: {
        checkedAt: "2026-12-16T08:21:00.000Z",
        conflictReason: "ошибка активации ABAP",
        recordedSteps: [{ id: "1" }, { id: "2" }, { id: "3" }],
        remainingSteps: [{ id: "4" }, { id: "5" }],
      },
    });
    useSapStore.getState().hydratePrs([sapPr], { environmentId });
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail()),
    );

    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 2,
    };

    await using screen = await render(
      <div className="h-[720px] w-[960px]">
        <PullRequestDetailPanel
          environmentId={environmentId}
          getShortcutContext={() => ({}) as never}
          reference={reference}
          shortcutsEnabled={false}
        />
      </div>,
    );

    await expect.element(screen.getByText("Долить оставшиеся (2)")).toBeVisible();
    await expect.element(screen.getByText("Принять состояние SAP")).toBeVisible();
    await expect.element(screen.getByText("Исправить с агентом")).toBeVisible();
    expect(document.querySelector('[data-slot="sap-pr-header-progress-badge"]')).not.toBeNull();

    // Open Commits tab and verify SapPrCommitsTab renders and triggers Code tab scope on click.
    const commitsTabButton = screen.getByRole("button", { name: "Commits" });
    await expect.element(commitsTabButton).toBeVisible();
    await userEvent.click(commitsTabButton);

    await expect.element(screen.getByText("Добавить fallback при отсутствии записи")).toBeVisible();
    await expect.element(screen.getByText("ZCL_WM_PICKING_ORDER")).toBeVisible();
    await userEvent.click(screen.getByText("Diff коммита"));
    await expect
      .element(screen.getByRole("button", { name: "Code" }))
      .toHaveAttribute("aria-pressed", "true");

    // Transition to merged state with transport link.
    await act(async () => {
      useSapStore.getState().hydratePrs(
        [
          makeSapPr({
            state: "merged",
            resolvedTransport: "DEVK904812",
          }),
        ],
        { environmentId },
      );
    });
    const transportBtn = page.getByText("DEVK904812");
    await expect.element(transportBtn).toBeVisible();
    await userEvent.click(transportBtn);
    expect(harness.openTransport).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId, trkorr: "DEVK904812" }),
    );
  });

  it("does not render Commits tab or SAP PR slots for GitHub/GitLab pull requests", async () => {
    resetHarness();
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(
        makeDetail({
          provider: SourceControlProviderKind.make("github"),
          repository: "owner/repo",
          url: "https://github.com/owner/repo/pull/10",
          number: 10,
        }),
      ),
    );

    await using screen = await render(
      <PullRequestDetailPanel
        environmentId={environmentId}
        getShortcutContext={() => ({}) as never}
        reference={{ projectId, host: "github.com", repository: "owner/repo", number: 10 }}
        shortcutsEnabled={false}
      />,
    );

    await expect.element(screen.getByRole("button", { name: "Summary" })).toBeVisible();
    expect(document.querySelector('[data-slot="sap-pr-merge-status-banner"]')).toBeNull();
    expect(document.querySelector('[data-slot="sap-pr-header-progress-badge"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Commits" }).query()).toBeNull();
  });

  it("renders DEV badge, transport, and live progress pill in PullRequestRow for SAP PR and keeps GitLab MR untouched", async () => {
    resetHarness();
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          state: "merging",
          resolvedTransport: "DEVK904812",
        }),
      ],
      { environmentId },
    );
    useSapStore.getState().hydrateJobs([makeMergeJob()], { environmentId });

    const sapEntry = makeRowEntry();
    const gitlabEntry = makeRowEntry({
      provider: SourceControlProviderKind.make("gitlab"),
      host: "gitlab.example.com",
      repository: "team/warehouse",
      number: 142,
      title: "Обновить парсер маршрутов",
      url: "https://gitlab.example.com/team/warehouse/-/merge_requests/142",
    });

    await using screen = await render(
      <div>
        <PullRequestRow
          entry={sapEntry}
          hostActions={new Set()}
          onActed={vi.fn()}
          onSelect={vi.fn()}
          selected={false}
          showProjectTitle={false}
          showProvider={false}
        />
        <PullRequestRow
          entry={gitlabEntry}
          hostActions={new Set()}
          onActed={vi.fn()}
          onSelect={vi.fn()}
          selected={false}
          showProjectTitle={false}
          showProvider={false}
        />
      </div>,
    );

    await expect.element(screen.getByText("DEV")).toBeVisible();
    await expect.element(screen.getByText("DEVK904812")).toBeVisible();
    await expect.element(screen.getByText("Публикация 2/5")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="sap-pr-row-progress-pill"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="sap-pr-row-meta"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain("ZCL_WM_PICKING_ORDER");
  });

  it("renders SAP PR thread rows with stack badge and double-click-locked resume button, returning null for GitLab MR", async () => {
    resetHarness();
    let resolveResume!: () => void;
    harness.resumeMerge.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveResume = resolve;
        }),
    );

    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          id: "pr-3",
          number: 3,
          title: "Активация отчёта инвентаризации",
          state: "needs_attention",
          stack: {
            base: "DEV",
            membership: {
              prId: "pr-3",
              rootPrId: "pr-2",
              depth: 2,
              totalInChain: 2,
              parentPrNumber: 2,
              blockedByParent: false,
            },
            layers: [],
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:21:00.000Z",
            conflictReason: "ошибка активации",
            recordedSteps: [{ id: "1" }, { id: "2" }, { id: "3" }],
            remainingSteps: [{ id: "4" }, { id: "5" }],
          },
        }),
      ],
      { environmentId },
    );

    const gitlabResult = renderSapThreadPrRow({
      environmentId,
      pr: {
        number: 142,
        title: "GitLab MR",
        url: "https://gitlab.example.com/team/warehouse/-/merge_requests/142",
        baseRef: "main",
        headRef: "feat/routes",
        state: "open",
      },
      number: 142,
      reference: {
        projectId,
        host: "gitlab.example.com",
        repository: "team/warehouse",
        number: 142,
      },
      detail: null,
      onOpen: vi.fn(),
    });
    expect(gitlabResult).toBeNull();

    const onOpen = vi.fn();
    const onActed = vi.fn();
    await using screen = await render(
      <div>
        {renderSapThreadPrRow({
          environmentId,
          pr: {
            number: 3,
            title: "Активация отчёта инвентаризации",
            url: "https://sap-pr.local/sap-pr/dev-main/pull/3",
            baseRef: "DEV",
            headRef: "sap-pr-3",
            state: "open",
          },
          number: 3,
          reference: {
            projectId,
            host: "sap-pr.local",
            repository: "sap-pr/dev-main",
            number: 3,
          },
          detail: makeDetail({ number: 3, title: "Активация отчёта инвентаризации" }),
          onOpen,
          onActed,
        })}
      </div>,
    );

    await expect.element(screen.getByText("2/2")).toBeVisible();
    await expect.element(screen.getByText("DEV")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "SAP PR #3: Активация отчёта инвентаризации" }),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    const resumeBtn = screen.getByRole("button", { name: "Долить (2)" });
    await expect.element(resumeBtn).toBeVisible();

    await userEvent.click(resumeBtn);
    await expect.element(screen.getByText("Доливаем…")).toBeVisible();
    expect(harness.resumeMerge).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveResume();
    });
    expect(onActed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("ZCL_WM_PICKING_ORDER");
  });

  it("renders static Внимание (not button) and hides Долить for needs_attention with OPERATION_UNSUPPORTED (#76)", async () => {
    resetHarness();
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          id: "pr-4",
          number: 4,
          title: "Создание задачи в запросе",
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-16T08:21:00.000Z",
            conflictReason: "OPERATION_UNSUPPORTED",
            summary: "Операция не поддерживается шлюзом; создайте задачу вручную.",
            recordedSteps: [],
            remainingSteps: [{ id: "1" }, { id: "2" }],
          },
        }),
      ],
      { environmentId },
    );

    await using screen = await render(
      <div>
        {renderSapThreadPrRow({
          environmentId,
          pr: {
            number: 4,
            title: "Создание задачи в запросе",
            url: "https://sap-pr.local/sap-pr/dev-main/pull/4",
            baseRef: "DEV",
            headRef: "sap-pr-4",
            state: "open",
          },
          number: 4,
          reference: {
            projectId,
            host: "sap-pr.local",
            repository: "sap-pr/dev-main",
            number: 4,
          },
          detail: makeDetail({ number: 4, title: "Создание задачи в запросе" }),
          onOpen: vi.fn(),
        })}
      </div>,
    );

    const statusBadge = document.querySelector('[data-slot="sap-thread-pr-status"]');
    expect(statusBadge).not.toBeNull();
    expect(statusBadge?.tagName).toBe("SPAN");
    expect(statusBadge?.textContent).toContain("Внимание");
    expect(document.querySelector('[data-slot="sap-thread-pr-resume"]')).toBeNull();
    expect(screen.container.textContent).not.toContain("Долить");
  });

  it("hides Долить in thread row and HeaderBadge and shows Сверить с SAP in banner for numeric unknownSteps and transport_unresolved (#229)", async () => {
    resetHarness();
    const sapPr = makeSapPr({
      id: "pr-229",
      number: 229,
      title: "Потерян ответ при создании транспорта",
      state: "needs_attention",
      requestedTransport: "$NEW_TRANSPORT",
      resolvedTransport: undefined,
      pendingTransportCreate: true,
      reconcileReport: {
        checkedAt: "2026-12-23T06:05:00.000Z",
        outcome: "needs_attention",
        recordedSteps: 1,
        remainingSteps: 2,
        unknownSteps: 1,
        conflictReason: "transport_create_outcome_unknown",
      },
    });
    useSapStore.getState().hydratePrs([sapPr], { environmentId });
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(
        makeDetail({ number: 229, title: "Потерян ответ при создании транспорта" }),
      ),
    );

    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 229,
    };

    using _legacy = createLegacyRendererScope();
    await using screen = await render(
      <div className="flex flex-col gap-3" style={{ width: 380 }}>
        <PullRequestDetailPanel
          environmentId={environmentId}
          getShortcutContext={() => ({}) as never}
          reference={reference}
          shortcutsEnabled={false}
        />
        {renderSapThreadPrRow({
          environmentId,
          pr: {
            number: 229,
            title: "Потерян ответ при создании транспорта",
            url: "https://sap-pr.local/sap-pr/dev-main/pull/229",
            baseRef: "DEV",
            headRef: "sap-pr-229",
            state: "open",
          },
          number: 229,
          reference,
          detail: makeDetail({ number: 229, title: "Потерян ответ при создании транспорта" }),
          onOpen: vi.fn(),
        })}
      </div>,
    );

    const banner = document.querySelector('[data-banner-kind="recovery-blocked"]') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner.getAttribute("data-recovery-kind")).toBe("transport_unresolved");
    await expect.element(screen.getByText("Сверить с SAP")).toBeVisible();
    await expect.element(screen.getByText(/SE09\/SE10/)).toBeVisible();
    expect(document.querySelector('[data-slot="sap-thread-pr-resume"]')).toBeNull();
    expect(document.querySelector('[data-slot="sap-pr-header-inline-action"]')).toBeNull();
    expect(banner.textContent).not.toContain("Долить оставшиеся");
    expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth + 1);
  });

  it("shows warning indicator instead of Открыт in thread row for open PR with active recoveryBlock (#229)", async () => {
    resetHarness();
    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 230,
    };
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          id: "pr-230",
          number: 230,
          title: "Заблокированный открытый PR",
          state: "open",
          recoveryBlock: { active: true, reason: "pending_publication" },
        }),
      ],
      { environmentId },
    );

    await using screen = await render(
      <div style={{ width: 380 }}>
        {renderSapThreadPrRow({
          environmentId,
          pr: {
            number: 230,
            title: "Заблокированный открытый PR",
            url: "https://sap-pr.local/sap-pr/dev-main/pull/230",
            baseRef: "DEV",
            headRef: "sap-pr-230",
            state: "open",
          },
          number: 230,
          reference,
          detail: makeDetail({ number: 230, title: "Заблокированный открытый PR" }),
          onOpen: vi.fn(),
        })}
      </div>,
    );

    await expect.element(screen.getByText("Требуется сверка")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Открыт\n");
    expect(screen.container.querySelector('[data-slot="sap-thread-pr-resume"]')).toBeNull();
  });

  it("suppresses SapPrStaleBanner when recovery.hasSafetyBlock is true (I-05, #229)", async () => {
    resetHarness();
    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 231,
    };
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          id: "pr-231",
          number: 231,
          title: "Конфликт ETag при незавершённой публикации",
          state: "needs_attention",
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "failure" }],
          mergeJob: {
            jobId: "job-231",
            state: "failed",
            completedSteps: 1,
            totalSteps: 3,
            errorCode: "RECONCILE_START_FAILED",
          },
          reconcileReport: {
            checkedAt: "2026-12-23T08:00:00.000Z",
            outcome: "needs_attention",
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: "reconcile_start_failed",
          },
        }),
      ],
      { environmentId },
    );
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(
        makeDetail({ number: 231, title: "Конфликт ETag при незавершённой публикации" }),
      ),
    );

    using _legacy = createLegacyRendererScope();
    await using screen = await render(
      <div style={{ width: 400 }}>
        <PullRequestDetailPanel
          environmentId={environmentId}
          getShortcutContext={() => ({}) as never}
          reference={reference}
          shortcutsEnabled={false}
        />
      </div>,
    );

    expect(document.querySelector('[data-slot="sap-pr-stale-banner"]')).toBeNull();
    expect(document.querySelector('[data-banner-kind="recovery-blocked"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Синхронизировать с SAP");
    await expect.element(screen.getByRole("button", { name: "Сверить с SAP" })).toBeVisible();
  });

  it("renders SapPrStaleBanner for stale PRs with 2-click confirm, cancel, loading state, and Takt tokens", async () => {
    resetHarness();
    let resolveSync!: () => void;
    harness.syncBaseline.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSync = resolve;
        }),
    );

    expect(
      isSapPrStaleSource(
        makeSapPr({
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "failure" }],
        }),
      ),
    ).toBe(true);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          checks: [
            {
              id: "preflight_etag",
              kind: "preflight_etag",
              status: "failed" as SapPullRequest["checks"] extends readonly (infer C)[] | undefined
                ? C extends { status: infer S }
                  ? S
                  : never
                : never,
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(isSapPrStaleSource(makeSapPr({ reasons: { stale: true } }))).toBe(true);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          lastMergeJob: {
            jobId: "m-1",
            state: "failed",
            errorCode: "STALE_SOURCE",
            errorMessage: "HTTP 412 Precondition Failed",
          },
        }),
      ),
    ).toBe(true);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
        }),
      ),
    ).toBe(false);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          state: "merged",
          reasons: { stale: true },
        }),
      ),
    ).toBe(false);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
          lastMergeJob: {
            jobId: "m-1",
            state: "failed",
            errorCode: "STALE_SOURCE",
            errorMessage: "HTTP 412 Precondition Failed",
          },
        }),
      ),
    ).toBe(false);
    expect(
      isSapPrStaleSource(
        makeSapPr({
          reasons: { stale: false },
          lastMergeJob: {
            jobId: "m-1",
            state: "failed",
            errorCode: "STALE_SOURCE",
          },
        }),
      ),
    ).toBe(false);

    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "failure" }],
        }),
      ],
      { environmentId },
    );
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail()),
    );

    using _legacy = createLegacyRendererScope();
    await using screen = await render(
      <div className="h-[720px] w-[380px]">
        <PullRequestDetailPanel
          environmentId={environmentId}
          getShortcutContext={() => ({}) as never}
          reference={{ projectId, host: "sap-pr.local", repository: "sap-pr/dev-main", number: 2 }}
          shortcutsEnabled={false}
        />
      </div>,
    );

    const banner = document.querySelector('[data-slot="sap-pr-stale-banner"]');
    expect(banner).not.toBeNull();
    const className = banner?.className ?? "";
    expect(className).toContain("rounded-lg");
    expect(className).toContain("border-warning/30");
    expect(className).toContain("bg-warning/5");
    expect(className).toContain("flex-col");
    expect(className).not.toMatch(/\bborder-l-[234]\b/);
    expect(className).not.toMatch(/\b(amber|yellow)-/);

    const bannerText = banner?.textContent ?? "";
    expect(bannerText).toContain("Объект изменён в SAP");
    expect(bannerText).toContain(
      "Автоматическая синхронизация не смогла объединить правки PR с изменениями в SAP. Разберите конфликт в треде или выполните ручную синхронизацию базы с SAP. При следующем слиянии правки из PR перезапишут внешние изменения.",
    );
    expect(bannerText).not.toContain("·");
    expect(banner?.getAttribute("data-state")).toBe("sync-conflict");

    // 1st click -> inline confirm + cancel; cancel returns to initial state without calling RPC.
    const syncBtn = screen.getByRole("button", { name: "Синхронизировать с SAP" });
    await userEvent.click(syncBtn);
    await expect
      .element(screen.getByRole("button", { name: "Подтвердить синхронизацию?" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Отмена" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
    await expect
      .element(screen.getByRole("button", { name: "Синхронизировать с SAP" }))
      .toBeVisible();
    expect(harness.syncBaseline).not.toHaveBeenCalled();

    // 2nd click flow -> loading state blocks duplicates and hides cancel.
    await userEvent.click(screen.getByRole("button", { name: "Синхронизировать с SAP" }));
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить синхронизацию?" }));
    const loadingBtn = screen.getByRole("button", { name: "Синхронизация…" });
    await expect.element(loadingBtn).toBeVisible();
    await expect.element(loadingBtn).toBeDisabled();
    expect(screen.getByRole("button", { name: "Отмена" }).query()).toBeNull();
    expect(harness.syncBaseline).toHaveBeenCalledTimes(1);
    expect(harness.syncBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId,
        workspaceRoot: "/workspace",
      }),
    );

    // Resolve RPC and simulate updated PR check -> banner disappears.
    await act(async () => {
      useSapStore.getState().hydratePrs(
        [
          makeSapPr({
            checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
          }),
        ],
        { environmentId },
      );
      resolveSync();
    });
    expect(document.querySelector('[data-slot="sap-pr-stale-banner"]')).toBeNull();
  });

  it("renders foreign-lock hard block without sync button when another transport holds the lock", async () => {
    resetHarness();

    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          reasons: { foreignLock: true, stale: true },
        }),
      ),
    ).toBe("foreign-lock");
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          reasons: { lockedByOtherTransport: true },
        }),
      ),
    ).toBe("foreign-lock");
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          reasons: { blockedReason: "foreign_lock" },
        }),
      ),
    ).toBe("foreign-lock");
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          checks: [
            {
              id: "preflight_etag",
              kind: "preflight_etag",
              status: "failure",
              reason: "LOCKED_BY_OTHER_TRANSPORT",
            },
          ],
        }),
      ),
    ).toBe("foreign-lock");
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          checks: [
            {
              id: "preflight_etag",
              name: "Актуальность в SAP (ETag)",
              status: "failed",
              description: "Объект заблокирован: LOCKED_BY_OTHER_TRANSPORT",
            },
          ],
        }),
      ),
    ).toBe("foreign-lock");
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          checks: [
            {
              id: "preflight_etag",
              name: "Актуальность в SAP (ETag)",
              status: "failed",
              description: "Исходный код в SAP изменился после создания PR",
            },
          ],
        }),
      ),
    ).toBe("sync-conflict");

    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          reasons: { blockedReason: "foreign_lock", stale: true },
          lastMergeJob: {
            jobId: "m-lock",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "LOCKED_BY_OTHER_TRANSPORT",
          },
        }),
      ],
      { environmentId },
    );
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail()),
    );

    using _legacy = createLegacyRendererScope();
    await using screen = await render(
      <div className="h-[720px] w-[380px]">
        <PullRequestDetailPanel
          environmentId={environmentId}
          getShortcutContext={() => ({}) as never}
          reference={{ projectId, host: "sap-pr.local", repository: "sap-pr/dev-main", number: 2 }}
          shortcutsEnabled={false}
        />
      </div>,
    );

    const banner = document.querySelector('[data-slot="sap-pr-stale-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute("data-state")).toBe("foreign-lock");
    const className = banner?.className ?? "";
    expect(className).toContain("flex-col");
    expect(className).toContain("rounded-lg");
    expect(className).not.toMatch(/\bborder-l-[234]\b/);
    expect(className).not.toMatch(/\b(amber|yellow)-/);

    const bannerText = banner?.textContent ?? "";
    expect(bannerText).toContain("Объект заблокирован другим запросом");
    expect(bannerText).not.toContain("Синхронизировать с SAP");
    expect(screen.getByRole("button", { name: "Синхронизировать с SAP" }).query()).toBeNull();
    expect(document.querySelector('[data-banner-kind="open-retry"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Опубликовать в SAP" }).query()).toBeNull();

    // Passing preflight_etag clears historical foreign-lock error from lastMergeJob.
    expect(
      resolveSapPrStaleBannerState(
        makeSapPr({
          checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
          lastMergeJob: {
            jobId: "m-lock",
            state: "failed",
            errorCode: "LOCKED_BY_OTHER_TRANSPORT",
          },
        }),
      ),
    ).toBe("none");
  });

  it("renders resolve-in-thread action alongside sync fallback in sync-conflict banner", async () => {
    const onResolveInThread = vi.fn().mockResolvedValue(undefined);
    const onSync = vi.fn().mockResolvedValue(undefined);

    await using screen = await render(
      <div className="w-[380px]">
        <SapPrStaleBanner
          onResolveInThread={onResolveInThread}
          onSync={onSync}
          state="sync-conflict"
        />
      </div>,
    );

    const resolveBtn = screen.getByRole("button", { name: "Разобрать в треде" });
    await expect.element(resolveBtn).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Синхронизировать с SAP" }))
      .toBeVisible();
    await userEvent.click(resolveBtn);
    expect(onResolveInThread).toHaveBeenCalledTimes(1);
    expect(onSync).not.toHaveBeenCalled();
  });

  it("builds exact Russian review toast copy and plurals without middot or thread IDs (#166)", () => {
    expect(
      buildSapPrReviewToast({ verdict: "comment", hasOwnerThread: true, inlineCount: 1 }),
    ).toEqual({
      title: "Ревью отправлено",
      description: "Создано 1 замечание, передано агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "comment", hasOwnerThread: true, inlineCount: 3 }),
    ).toEqual({
      title: "Ревью отправлено",
      description: "Создано 3 замечания, переданы агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "comment", hasOwnerThread: true, inlineCount: 5 }),
    ).toEqual({
      title: "Ревью отправлено",
      description: "Создано 5 замечаний, переданы агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "comment", hasOwnerThread: true, inlineCount: 0 }),
    ).toEqual({
      title: "Ревью отправлено",
      description: "Комментарий передан агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "request-changes", hasOwnerThread: true, inlineCount: 2 }),
    ).toEqual({
      title: "Запрошены изменения",
      description: "Создано 2 замечания, переданы агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "request-changes", hasOwnerThread: true, inlineCount: 0 }),
    ).toEqual({
      title: "Запрошены изменения",
      description: "Комментарий передан агенту в тред",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "comment", hasOwnerThread: false, inlineCount: 3 }),
    ).toEqual({
      title: "Ревью сохранено в PR",
      description: "Создано 3 замечания (связанный тред агента не найден)",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "request-changes", hasOwnerThread: false, inlineCount: 0 }),
    ).toEqual({
      title: "Запрошены изменения",
      description: "Комментарий добавлен в PR",
      showDiscussionsAction: true,
    });
    expect(
      buildSapPrReviewToast({ verdict: "approve", hasOwnerThread: true, inlineCount: 3 }),
    ).toEqual({
      title: "Ревью одобрено",
      description: "Добавлено 3 замечания",
      showDiscussionsAction: false,
    });
    expect(
      buildSapPrReviewToast({ verdict: "approve", hasOwnerThread: true, inlineCount: 0 }),
    ).toEqual({
      title: "Ревью одобрено",
      showDiscussionsAction: false,
    });
  });

  it("shows passive SAP review hint without checkbox, emits outcome toast, preserves draft on failure, and keeps controls on one line at 390px (#166)", async () => {
    resetHarness();
    const toastSpy = vi.spyOn(toastManager, "add");
    const toastCloseSpy = vi.spyOn(toastManager, "close");

    const sapDetail = {
      ...makeDetail({
        capabilities: {
          diff: true,
          comment: true,
          search: true,
          actions: ["merge", "close"],
          mergeMethods: ["merge"],
          review: {
            verdicts: ["comment", "approve", "request-changes"],
            inlineComment: true,
            reply: true,
            resolve: true,
          },
          reviewers: { request: false, listCandidates: false },
          edit: { changeRequest: true, comment: true },
          stacks: false,
          stackActions: false,
          stackAutoMerge: false,
        },
        viewerPermissions: {
          actions: ["merge", "close"],
          comment: true,
          resolve: true,
          verdicts: ["comment", "approve", "request-changes"],
          requestReviewers: false,
        },
      }),
      comments: [],
      commentCount: 0,
      commentsTruncated: false,
      reviewThreads: [],
      commits: [],
      reactions: [],
    };
    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 2,
    };
    const reviewKey = pullRequestReviewKey(reference);
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
          ownerThreadId: "thr-secret-166",
        }),
      ],
      { environmentId },
    );
    usePullRequestReviewStore.setState({
      summaries: { [reviewKey]: "Проверить sy-subrc" },
      drafts: {
        [reviewKey]: [
          {
            id: "draft-1",
            path: "src/zcl.clas.abap",
            body: "Добавьте обработку пустой таблицы",
            position: { kind: "added", newLine: 12 },
          },
        ],
      },
    });

    const onRevealDiscussions = vi.fn();

    try {
      await using screen = await render(
        <div className="relative h-[500px] w-[390px]">
          <div className="absolute right-4 bottom-3">
            <PullRequestComposer
              actionPending={false}
              detail={sapDetail}
              environmentId={environmentId}
              onCommentAction={vi.fn(async () => ({ commentPosted: true }))}
              onCommented={vi.fn()}
              onRevealDiscussions={onRevealDiscussions}
              onReviewSubmitted={vi.fn()}
              openReviewRequest={0}
              reference={reference}
              shownHeadSha="8f3a1c2"
            />
          </div>
        </div>,
      );

      // Open the review popover
      await userEvent.click(screen.getByRole("button", { name: /Review pull request/i }));

      // Passive hint visible for comment when ownerThreadId exists, NO checkbox
      await expect
        .element(page.getByText("Замечания автоматически уйдут агенту в связанный тред."))
        .toBeVisible();
      expect(document.querySelector('input[type="checkbox"]')).toBeNull();
      expect(document.body.textContent).not.toContain("Отправить агенту на доработку");

      // Verdict select and Submit button sit on a single horizontal line at 390px (Light & Dark)
      const verdictBtn = page.getByRole("combobox", { name: /Review verdict|Вердикт/i });
      const submitBtn = page.getByRole("button", { name: /Submit review|Отправить ревью/i });
      await expect.element(verdictBtn).toBeVisible();
      await expect.element(submitBtn).toBeVisible();
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        const verdictRect = verdictBtn.element().getBoundingClientRect();
        const submitRect = submitBtn.element().getBoundingClientRect();
        expect(
          Math.abs(
            verdictRect.top + verdictRect.height / 2 - (submitRect.top + submitRect.height / 2),
          ),
        ).toBeLessThanOrEqual(4);
      }
      document.documentElement.classList.remove("dark");

      // Switching to approve hides passive hint
      await userEvent.click(verdictBtn);
      await userEvent.click(page.getByRole("option", { name: /Approve|Одобрить/i }));
      expect(document.querySelector('[data-slot="sap-pr-review-hint"]')).toBeNull();

      // Switching to request-changes restores passive hint
      await userEvent.click(verdictBtn);
      await userEvent.click(
        page.getByRole("option", { name: /Request changes|Запросить изменения/i }),
      );
      await expect
        .element(page.getByText("Замечания автоматически уйдут агенту в связанный тред."))
        .toBeVisible();

      // Remove ownerThreadId -> passive hint updates accordingly
      await act(async () => {
        useSapStore
          .getState()
          .hydratePrs([makeSapPr({ ownerThreadId: undefined })], { environmentId });
      });
      await expect
        .element(page.getByText("Ревью сохранится в PR. Связанного треда агента нет."))
        .toBeVisible();

      // Restore ownerThreadId and test failure preserves draft & inline comments
      await act(async () => {
        useSapStore
          .getState()
          .hydratePrs([makeSapPr({ ownerThreadId: "thr-secret-166" })], { environmentId });
      });
      harness.submitReview.mockResolvedValueOnce(
        Exit.fail({ _tag: "PullRequestOperationError", message: "host refused" }),
      );
      await userEvent.click(submitBtn);
      await vi.waitFor(() => {
        expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
      });
      expect(usePullRequestReviewStore.getState().summaries[reviewKey]).toBe("Проверить sy-subrc");
      expect(usePullRequestReviewStore.getState().drafts[reviewKey]).toHaveLength(1);

      // Success emits exact Russian toast with NO middot and NO thr-... thread id, plus action callback
      toastSpy.mockClear();
      await userEvent.click(submitBtn);
      await vi.waitFor(() => {
        expect(toastSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "success",
            title: "Запрошены изменения",
            description: "Создано 1 замечание, передано агенту в тред",
            actionProps: expect.objectContaining({ children: "К обсуждениям" }),
          }),
        );
      });
      const callArg = toastSpy.mock.calls[0]?.[0] as {
        title?: string;
        description?: string;
        actionProps?: { onClick?: () => void };
      };
      expect(`${callArg.title ?? ""} ${callArg.description ?? ""}`).not.toContain("·");
      expect(`${callArg.title ?? ""} ${callArg.description ?? ""}`).not.toContain("thr-secret-166");
      callArg.actionProps?.onClick?.();
      expect(onRevealDiscussions).toHaveBeenCalledTimes(1);
    } finally {
      toastSpy.mockRestore();
      toastCloseSpy.mockRestore();
    }
  });

  it("hides SAP review hint for non-SAP Git PRs and scrolls to Comments section via revealDiscussions (#166)", async () => {
    resetHarness();
    const gitDetail = {
      ...makeDetail({
        provider: SourceControlProviderKind.make("github"),
        repository: "owner/repo",
        url: "https://github.com/owner/repo/pull/10",
        number: 10,
        capabilities: {
          diff: true,
          comment: true,
          search: true,
          actions: [],
          mergeMethods: [],
          review: {
            verdicts: ["comment", "approve"],
            inlineComment: true,
            reply: true,
            resolve: true,
          },
          reviewers: { request: false, listCandidates: false },
          edit: { changeRequest: true, comment: true },
          stacks: false,
          stackActions: false,
          stackAutoMerge: false,
        },
        viewerPermissions: {
          actions: [],
          comment: true,
          resolve: true,
          verdicts: ["comment", "approve"],
          requestReviewers: false,
        },
      }),
      comments: [],
      commentCount: 0,
      commentsTruncated: false,
      reviewThreads: [],
      commits: [],
      reactions: [],
    };
    const reference: PullRequestRef = {
      projectId,
      host: "github.com",
      repository: "owner/repo",
      number: 10,
    };

    await using screen = await render(
      <div className="relative h-[400px] w-[420px]">
        <PullRequestComposer
          actionPending={false}
          detail={gitDetail}
          environmentId={environmentId}
          onCommentAction={vi.fn(async () => ({ commentPosted: true }))}
          onCommented={vi.fn()}
          onReviewSubmitted={vi.fn()}
          openReviewRequest={0}
          reference={reference}
          shownHeadSha="abc1234"
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /Comment on pull request/i }));
    await userEvent.click(page.getByRole("button", { name: /^Review$/i }));
    await expect
      .element(page.getByRole("button", { name: /Submit review|Отправить ревью/i }))
      .toBeVisible();
    expect(document.querySelector('[data-slot="sap-pr-review-hint"]')).toBeNull();

    // Verify revealDiscussions picks Comments (last unnamed section, even when description is in edit mode),
    // expands a collapsed collapsible-trigger, and never clicks the Filter menu-trigger.
    const scroller = document.createElement("div");
    const descSection = document.createElement("section");
    descSection.setAttribute("data-pull-request-summary-section", "");
    const checksSection = document.createElement("section");
    checksSection.setAttribute("data-pull-request-summary-section", "checks");
    const commentsSection = document.createElement("section");
    commentsSection.setAttribute("data-pull-request-summary-section", "");
    const scrollIntoViewMock = vi.fn();
    commentsSection.scrollIntoView = scrollIntoViewMock;
    const expandTrigger = document.createElement("button");
    expandTrigger.setAttribute("data-slot", "collapsible-trigger");
    expandTrigger.setAttribute("aria-expanded", "false");
    const filterMenuTrigger = document.createElement("button");
    filterMenuTrigger.setAttribute("data-slot", "menu-trigger");
    filterMenuTrigger.setAttribute("aria-expanded", "false");
    const header = document.createElement("div");
    header.append(expandTrigger, filterMenuTrigger);
    commentsSection.append(header);
    const clickSpy = vi.spyOn(expandTrigger, "click");
    const filterClickSpy = vi.spyOn(filterMenuTrigger, "click");
    scroller.append(descSection, checksSection, commentsSection);

    const selectTab = vi.fn();
    revealDiscussions(selectTab, () => scroller);
    expect(selectTab).toHaveBeenCalledWith("summary");
    await vi.waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    });
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(filterClickSpy).not.toHaveBeenCalled();

    // When Comments is already expanded, Filter menu-trigger stays untouched.
    expandTrigger.setAttribute("aria-expanded", "true");
    clickSpy.mockClear();
    scrollIntoViewMock.mockClear();
    revealDiscussions(selectTab, () => scroller);
    await vi.waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    });
    expect(clickSpy).not.toHaveBeenCalled();
    expect(filterClickSpy).not.toHaveBeenCalled();
  });

  it("aligns SAP PR header progress badge height, spacing, and active locale in EN and RU (#185)", async () => {
    resetHarness();
    const checksPr = makeSapPr({
      state: "open",
      checks: [
        { kind: "preflight", status: "success" },
        { kind: "syntax", status: "success" },
        { kind: "unit", status: "success" },
        { kind: "activation", status: "failure", summary: "error" },
      ],
    });
    useSapStore.getState().hydratePrs([checksPr], { environmentId });
    harness.detailAtom = Atom.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
      AsyncResult.success(makeDetail({ state: "open" })),
    );
    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 2,
    };

    using _legacy = createLegacyRendererScope();
    {
      await using enScreen = await render(
        <div className="h-[720px] w-[960px]">
          <PullRequestDetailPanel
            environmentId={environmentId}
            getShortcutContext={() => ({}) as never}
            reference={reference}
            shortcutsEnabled={false}
          />
        </div>,
      );

      const badge = document.querySelector<HTMLElement>(
        '[data-slot="sap-pr-header-progress-badge"]',
      );
      expect(badge).not.toBeNull();
      expect(badge?.getAttribute("data-variant")).toBe("header");
      expect(badge?.textContent).toContain("Checks 3/4");
      expect(badge?.textContent).not.toMatch(/[А-Яа-яЁё]/);
      expect(badge?.parentElement?.className).toContain("gap-1.5");

      const mergeButton = enScreen.getByRole("button", { name: /^Merge/i }).element();
      expect(badge?.getBoundingClientRect().height).toBeCloseTo(
        mergeButton.getBoundingClientRect().height,
        1,
      );
    }

    {
      await using ruScreen = await render(
        <div className="h-[720px] w-[960px]">
          <PullRequestDetailPanel
            environmentId={environmentId}
            getShortcutContext={() => ({}) as never}
            reference={reference}
            shortcutsEnabled={false}
          />
        </div>,
        { locale: "ru" },
      );

      const badge = document.querySelector<HTMLElement>(
        '[data-slot="sap-pr-header-progress-badge"]',
      );
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toContain("Проверки 3/4");
      await expect.element(ruScreen.getByRole("button", { name: /^Слияние$/i })).toBeVisible();
    }
  });
});
