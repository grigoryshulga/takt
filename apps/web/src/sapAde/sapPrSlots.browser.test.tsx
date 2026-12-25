// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates SAP PR list and thread row UI seams in PullRequestRow and ThreadDetailsPrRow without booting a live server.
import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetail,
  type PullRequestRef,
} from "@t3tools/contracts";
import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/ui/rpc-types";
import { useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";

const harness = vi.hoisted(() => ({
  resumeMerge: vi.fn(),
  hydrateDetail: vi.fn(),
  hydrateWorkspace: vi.fn(),
}));

vi.mock(import("./sapPrActions"), () => ({
  mergeSapPr: vi.fn(),
  resumeSapPrMerge: harness.resumeMerge,
  acceptSapPrState: vi.fn(),
  syncSapPrBaseline: vi.fn(),
  reconcileSapPr: vi.fn(),
  recheckSapPr: vi.fn(),
  detachSapPrDependency: vi.fn(),
  rebindSapPrDependency: vi.fn(),
  fixSapPrWithAgent: vi.fn(),
  openSapPrTransport: vi.fn(),
  hydrateSapPrDetail: harness.hydrateDetail,
  hydrateWorkspaceSapPrs: harness.hydrateWorkspace,
  invalidateNativePullRequest: vi.fn(),
  tryOpenSyntheticSapUrl: vi.fn(() => false),
  resetSapPrActionsCachesForTests: vi.fn(),
}));

import { PullRequestRow } from "~/components/pullRequest/PullRequestRow";
import { renderSapThreadPrRow } from "./sapPrSlots";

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
  useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
}

describe("sapPrSlots row and thread-row UI seams", () => {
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

  it("hides Долить in thread row for numeric unknownSteps and transport_unresolved (#229)", async () => {
    resetHarness();
    const reference: PullRequestRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 229,
    };
    useSapStore.getState().hydratePrs(
      [
        makeSapPr({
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
        }),
      ],
      { environmentId },
    );

    await using screen = await render(
      <div style={{ width: 380 }}>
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

    const statusBadge = document.querySelector('[data-slot="sap-thread-pr-status"]');
    expect(statusBadge?.textContent).toContain("Внимание");
    expect(document.querySelector('[data-slot="sap-thread-pr-resume"]')).toBeNull();
    expect(screen.container.textContent).not.toContain("Долить");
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
});
