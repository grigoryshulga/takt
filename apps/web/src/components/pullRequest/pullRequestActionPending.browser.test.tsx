// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates PullRequestDetailPanel and action runners without booting a live server.
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  PullRequestOperationError,
  type PullRequestAction,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestStack,
  type PullRequestSummary,
} from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { act, render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { settlePullRequestActionResult } from "./pullRequestActionPending";
import { usePullRequestActionRunner, usePullRequestCloseBatch } from "./usePullRequestActions";

const harness = vi.hoisted(() => ({
  connected: false,
  runAction: vi.fn(),
  invalidate: vi.fn(),
  detailAtoms: new Map<
    string,
    {
      atom: Atom.Writable<AsyncResult.AsyncResult<PullRequestDetail, unknown>>;
      refreshCalls: number;
      setValue: (next: AsyncResult.AsyncResult<PullRequestDetail, unknown>) => void;
    }
  >(),
}));

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  readEnvironment: () =>
    harness.connected ? ({ connection: { phase: "connected" } } as never) : null,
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
vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label?: string }) =>
    command?.label?.includes("invalidate") ? harness.invalidate : harness.runAction) as never,
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    runAtomCommand: ((_registry: unknown, command: { readonly label?: string }, input: unknown) => {
      if (command?.label?.includes("invalidate")) return harness.invalidate(input);
      return harness.runAction(input);
    }) as never,
  };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  const { AsyncResult: AR, Atom: At } = await import("effect/reactivity");
  const idle = At.make(AR.initial<never, never>(false));
  const allowed = At.make(true);
  const getDetailEntry = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => {
    const key = `${target.environmentId}:${target.input.projectId}:${target.input.repository}:${target.input.number}`;
    let entry = harness.detailAtoms.get(key);
    if (entry === undefined) {
      const stateAtom = At.make<AsyncResult.AsyncResult<PullRequestDetail, unknown>>(
        AR.initial(true),
      );
      const atom = At.writable(
        (get) => get(stateAtom),
        (context, value: AsyncResult.AsyncResult<PullRequestDetail, unknown>) =>
          context.set(stateAtom, value),
        () => {
          entry!.refreshCalls += 1;
          const current = appAtomRegistry.get(stateAtom);
          appAtomRegistry.set(
            stateAtom,
            current._tag === "Success"
              ? AR.success(current.value, { waiting: true })
              : AR.initial(true),
          );
        },
      );
      entry = {
        atom,
        refreshCalls: 0,
        setValue: (next) => appAtomRegistry.set(atom, next),
      };
      harness.detailAtoms.set(key, entry);
    }
    return entry;
  };
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      detail: ((target: {
        readonly environmentId: EnvironmentId;
        readonly input: PullRequestRef;
      }) => getDetailEntry(target).atom) as never,
      activity: (() =>
        At.make<AsyncResult.AsyncResult<PullRequestActivity, unknown>>(
          AR.success({
            comments: [],
            commentCount: 0,
            commentsTruncated: false,
            reviewThreads: [],
            commits: [],
            reactions: [],
          }),
        )) as never,
      checks: (() => idle) as never,
      changeBreakdown: (() => idle) as never,
      linkedThreads: (() => idle) as never,
      invalidate: {
        ...actual.pullRequestEnvironment.invalidate,
        label: "environment-data:pull-requests:invalidate",
      },
      runAction: {
        ...actual.pullRequestEnvironment.runAction,
        permissionAtom: () => allowed,
      },
    },
  };
});

import { PullRequestDetailPanel } from "./PullRequestDetailPanel";
import { PullRequestStackMenu } from "./PullRequestStackMenu";

const environmentId = EnvironmentId.make("environment");
const projectId = ProjectId.make("project");
const baseRef: PullRequestRef = {
  projectId,
  host: "github.com",
  repository: "owner/repo",
  number: 12,
};

function makeDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    projectId,
    projectTitle: "Project",
    workspaceRoot: "/workspace",
    repository: "owner/repo",
    number: 12,
    title: "Test PR",
    body: "Body",
    url: "https://github.com/owner/repo/pull/12",
    author: { login: "author", name: null, avatarUrl: null },
    viewer: "author",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: "feature",
    baseBranch: "main",
    headSha: "head-1",
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "CI", status: "success", description: null, url: null }],
    mergeCapabilities: { merge: true, squash: false, rebase: false },
    capabilities: {
      diff: true,
      comment: false,
      search: true,
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "enable-auto-merge",
        "disable-auto-merge",
        "update-branch",
        "revert",
        "delete-branch",
        "approve-workflows",
      ],
      mergeMethods: ["merge"],
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
      edit: { changeRequest: false, comment: false },
    },
    viewerPermissions: {
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "enable-auto-merge",
        "disable-auto-merge",
        "update-branch",
        "revert",
        "delete-branch",
        "approve-workflows",
      ],
      comment: false,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    },
    ...overrides,
  };
}

function getDetailEntry(ref: PullRequestRef = baseRef) {
  const key = `${environmentId}:${ref.projectId}:${ref.repository}:${ref.number}`;
  return harness.detailAtoms.get(key)!;
}

function setup() {
  harness.connected = false;
  harness.runAction.mockReset();
  harness.invalidate.mockReset();
  harness.invalidate.mockResolvedValue({ _tag: "Success", value: undefined });
  harness.detailAtoms.clear();
}

function renderPanel(onActed = vi.fn()) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ToastProvider>
        <PullRequestDetailPanel
          environmentId={environmentId}
          reference={baseRef}
          context="page"
          onActed={onActed}
          shortcutsEnabled={false}
          getShortcutContext={() => ({
            terminalFocus: false,
            terminalOpen: false,
            previewFocus: false,
            previewOpen: false,
            isWeb: true,
            isDesktop: false,
          })}
        />
      </ToastProvider>
    </RegistryContext.Provider>
  );
}

describe("PR merge pending state across runAction and detail refresh gaps", () => {
  it("keeps Merge button in Merging... between runAction Success and delayed detail, blocks duplicate clicks, and transitions straight to Merged", async () => {
    setup();
    const actionDeferred = Promise.withResolvers<{
      _tag: "Success";
      value: PullRequestSummary | undefined;
    }>();
    harness.runAction.mockReturnValueOnce(actionDeferred.promise);

    await using screen = await render(renderPanel());
    const detailEntry = getDetailEntry();
    await act(() => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
    });

    const mergeButton = screen.getByRole("button", { name: "Merge" });
    await expect.element(mergeButton).toBeVisible();
    await userEvent.click(mergeButton);
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge?" }));

    const mergingButton = screen.getByRole("button", { name: "Merging..." });
    await expect.element(mergingButton).toBeDisabled();
    expect(harness.runAction).toHaveBeenCalledTimes(1);

    // Track whether "Merge" ever flickers back between runAction Success and detail settling.
    const sawClickableMerge = { value: false };
    const observer = new MutationObserver(() => {
      const btn = screen.container.querySelector("button[aria-label='Merge']");
      if (btn instanceof HTMLButtonElement && !btn.disabled) {
        sawClickableMerge.value = true;
      }
    });
    observer.observe(screen.container, {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    });

    try {
      // Simulate runAction finishing while detail refresh is still in flight (~0.9s gap).
      await act(async () => {
        detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" }), { waiting: true }));
        actionDeferred.resolve({ _tag: "Success", value: undefined });
        await actionDeferred.promise;
        await Promise.resolve();
      });

      await expect.element(mergingButton).toBeDisabled();
      expect(sawClickableMerge.value).toBe(false);

      // Force-attempt clicking while disabled must not fire a second runAction.
      await userEvent.click(mergingButton, { force: true });
      expect(harness.runAction).toHaveBeenCalledTimes(1);

      // Now detail arrives as merged -> straight to Merged badge with zero flicker.
      await act(async () => {
        detailEntry.setValue(
          AsyncResult.success(makeDetail({ state: "merged", mergedAt: "2026-12-23T00:05:00Z" })),
        );
        await Promise.resolve();
      });

      await expect.element(screen.getByText("Merged")).toBeVisible();
      expect(screen.container.querySelector("button[aria-label='Merge']")).toBeNull();
      expect(sawClickableMerge.value).toBe(false);
    } finally {
      observer.disconnect();
    }
  });

  it("shows error toast, refreshes detail, and re-enables Merge on confirmed host error", async () => {
    setup();
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(
        new PullRequestOperationError({
          operation: "runAction",
          detail: "Branch protection policy rejected the merge.",
        }),
      ),
    });

    await using screen = await render(renderPanel());
    const detailEntry = getDetailEntry();
    await act(() => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
    });

    await userEvent.click(screen.getByRole("button", { name: "Merge" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge?" }));

    await expect
      .element(page.getByText("Branch protection policy rejected the merge."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Merge" })).toBeEnabled();
    expect(detailEntry.refreshCalls).toBeGreaterThanOrEqual(1);
  });

  it("holds Merging... on unknown transport outcome until detail clarifies PR as merged", async () => {
    setup();
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "socket dropped",
            cause: new Error("socket dropped"),
          }),
        }),
      ),
    });

    await using screen = await render(renderPanel());
    const detailEntry = getDetailEntry();
    await act(() => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
    });

    await userEvent.click(screen.getByRole("button", { name: "Merge" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge?" }));

    // Pending stays held while clarifying detail read is in flight.
    const mergingButton = screen.getByRole("button", { name: "Merging..." });
    await expect.element(mergingButton).toBeDisabled();
    expect(harness.invalidate).toHaveBeenCalledTimes(1);
    expect(detailEntry.refreshCalls).toBeGreaterThanOrEqual(1);

    await act(async () => {
      detailEntry.setValue(
        AsyncResult.success(makeDetail({ state: "merged", mergedAt: "2026-12-23T00:05:00Z" })),
      );
      await Promise.resolve();
    });

    await expect.element(screen.getByText("Merged")).toBeVisible();
    expect(page.getByText("Could not merge this pull request").query()).toBeNull();
  });

  it("holds Merging... on unknown outcome and restores retry with error if PR is still open", async () => {
    setup();
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.interrupt(1),
    });

    await using screen = await render(renderPanel());
    const detailEntry = getDetailEntry();
    await act(() => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
    });

    await userEvent.click(screen.getByRole("button", { name: "Merge" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge?" }));

    const mergingButton = screen.getByRole("button", { name: "Merging..." });
    await expect.element(mergingButton).toBeDisabled();

    await act(async () => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
      await Promise.resolve();
    });

    await expect.element(page.getByText("Could not merge this pull request")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Merge" })).toBeEnabled();
    expect(detailEntry.refreshCalls).toBe(1);
  });

  it("holds Merging... on unknown outcome and restores retry with error if clarifying detail read fails", async () => {
    setup();
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.interrupt(1),
    });

    await using screen = await render(renderPanel());
    const detailEntry = getDetailEntry();
    await act(() => {
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
    });

    await userEvent.click(screen.getByRole("button", { name: "Merge" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge?" }));

    const mergingButton = screen.getByRole("button", { name: "Merging..." });
    await expect.element(mergingButton).toBeDisabled();

    await act(async () => {
      detailEntry.setValue(
        AsyncResult.failureWithPrevious(Cause.fail(new Error("host unreachable")), {
          previous: Option.some(AsyncResult.success(makeDetail({ state: "open" }))),
          waiting: false,
        }),
      );
      await Promise.resolve();
    });

    await expect.element(page.getByText("Could not merge this pull request")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Merge" })).toBeEnabled();
  });

  it("clarifies unknown outcome via fresh detail read even when no detail atom is mounted", async () => {
    setup();
    const detailEntry = harness.detailAtoms.get(
      `${environmentId}:${baseRef.projectId}:${baseRef.repository}:${baseRef.number}`,
    );
    expect(detailEntry).toBeUndefined();
    const failure = AsyncResult.failure<PullRequestSummary | undefined, Cause.TimeoutError>(
      Cause.fail(new Cause.TimeoutError()),
    );

    const settledPromise = settlePullRequestActionResult({
      registry: appAtomRegistry,
      environmentId,
      reference: baseRef,
      action: "merge",
      result: failure,
      previousDetail: makeDetail({ state: "open" }),
      needsHostRefresh: false,
      canClarifyUnmounted: true,
    });

    await vi.waitFor(() => {
      expect(harness.invalidate).toHaveBeenCalledTimes(1);
    });
    const createdEntry = getDetailEntry();
    expect(createdEntry.refreshCalls).toBe(0);
    await act(async () => {
      createdEntry.setValue(
        AsyncResult.success(makeDetail({ state: "merged", mergedAt: "2026-12-23T00:05:00Z" })),
      );
      await Promise.resolve();
    });

    await expect(settledPromise).resolves.toEqual({
      status: "applied",
      reply: undefined,
      clarified: true,
    });
  });
});

describe("usePullRequestActionRunner and usePullRequestCloseBatch pending guard", () => {
  function ActionButton({
    action,
    onSuccess,
  }: {
    action: PullRequestAction;
    onSuccess?: (() => Promise<void>) | undefined;
  }) {
    const { actionPending, pendingAction, perform } = usePullRequestActionRunner({
      environmentId,
      reference: baseRef,
      terminology: sourceControlClients.get(undefined).changeRequest,
      ...(onSuccess === undefined ? {} : { onSuccess }),
    });
    return (
      <button type="button" disabled={actionPending} onClick={() => void perform(action)}>
        {pendingAction === action ? `pending:${action}` : `run:${action}`}
      </button>
    );
  }

  it.each([
    "close",
    "reopen",
    "draft",
    "ready",
    "enable-auto-merge",
    "disable-auto-merge",
    "update-branch",
    "revert",
    "delete-branch",
    "approve-workflows",
  ] as const)(
    "keeps %s pending until async onSuccess and in-flight detail refresh settle",
    async (action) => {
      setup();
      const actionDeferred = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
      const onSuccessDeferred = Promise.withResolvers<void>();
      harness.runAction.mockReturnValueOnce(actionDeferred.promise);

      await using screen = await render(
        <ToastProvider>
          <ActionButton action={action} onSuccess={() => onSuccessDeferred.promise} />
        </ToastProvider>,
      );

      const button = screen.getByRole("button");
      await userEvent.click(button);
      await expect.element(button).toHaveTextContent(`pending:${action}`);
      await expect.element(button).toBeDisabled();

      await act(async () => {
        actionDeferred.resolve({ _tag: "Success", value: undefined });
        await actionDeferred.promise;
        await Promise.resolve();
      });

      // Still pending while async onSuccess has not resolved; duplicate click sends no second RPC.
      await expect.element(button).toHaveTextContent(`pending:${action}`);
      await expect.element(button).toBeDisabled();
      await userEvent.click(button, { force: true });
      expect(harness.runAction).toHaveBeenCalledTimes(1);

      await act(async () => {
        onSuccessDeferred.resolve();
        await onSuccessDeferred.promise;
      });
      await expect.element(button).toHaveTextContent(`run:${action}`);
      await expect.element(button).toBeEnabled();
    },
  );

  it("holds closingKeys in usePullRequestCloseBatch until async onClosed completes", async () => {
    setup();
    const actionDeferred = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
    const onClosedDeferred = Promise.withResolvers<void>();
    harness.runAction.mockReturnValueOnce(actionDeferred.promise);

    const entry = {
      environmentId,
      provider: SourceControlProviderKind.make("github"),
      projectId,
      projectTitle: "Project",
      host: "github.com",
      repository: "owner/repo",
      number: 12,
      title: "Batch PR",
      url: "https://github.com/owner/repo/pull/12",
      state: "open" as const,
      isDraft: false,
      headBranch: "feat",
      baseBranch: "main",
      additions: 1,
      deletions: 0,
      createdAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:00Z",
      mergeability: "mergeable" as const,
      viewerReviewRequested: false,
      labels: [],
      author: { login: "alice", name: null, avatarUrl: null },
    };

    function BatchButton() {
      const { close, closingKeys } = usePullRequestCloseBatch(() => onClosedDeferred.promise);
      return (
        <button type="button" disabled={closingKeys.size > 0} onClick={() => void close([entry])}>
          {closingKeys.size > 0 ? "Closing..." : "Close batch"}
        </button>
      );
    }

    await using screen = await render(
      <ToastProvider>
        <BatchButton />
      </ToastProvider>,
    );

    const button = screen.getByRole("button");
    await userEvent.click(button);
    await expect.element(button).toHaveTextContent("Closing...");
    await expect.element(button).toBeDisabled();

    await act(async () => {
      actionDeferred.resolve({ _tag: "Success", value: undefined });
      await actionDeferred.promise;
      await Promise.resolve();
    });

    await expect.element(button).toHaveTextContent("Closing...");
    await expect.element(button).toBeDisabled();

    await act(async () => {
      onClosedDeferred.resolve();
      await onClosedDeferred.promise;
    });

    await expect.element(button).toHaveTextContent("Close batch");
    await expect.element(button).toBeEnabled();
  });
});

describe("PullRequestStackMenu pending guard and unknown-outcome clarification", () => {
  const stackFixture: PullRequestStack = {
    id: "stack-1",
    number: 1,
    url: "https://github.com/owner/repo/stack/1",
    base: "main",
    layers: [
      {
        number: 12,
        title: "Layer 1",
        headBranch: "feat/stack-1",
        headSha: "head-12",
        state: "open",
        isDraft: false,
      },
    ],
  };

  function renderStackMenu(onActed: () => void | Promise<void>, autoMergeArmed = false) {
    return (
      <RegistryContext.Provider value={appAtomRegistry}>
        <ToastProvider>
          <PullRequestStackMenu
            hostLabel="GitHub"
            terminology={sourceControlClients.get(undefined).changeRequest}
            stack={stackFixture}
            reference={baseRef}
            environmentId={environmentId}
            shownHeadSha="head-12"
            stale={false}
            canMerge
            canRebase
            canAutoMerge
            preferAutoMerge={false}
            autoMergeArmed={autoMergeArmed}
            canCancelAutoMerge
            mergeMethod="merge"
            onActed={onActed}
          />
        </ToastProvider>
      </RegistryContext.Provider>
    );
  }

  it("holds stack Merge pending until async onActed finishes and blocks duplicate submits", async () => {
    setup();
    const actionDeferred = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
    const onActedDeferred = Promise.withResolvers<void>();
    harness.runAction.mockReturnValueOnce(actionDeferred.promise);

    await using screen = await render(renderStackMenu(() => onActedDeferred.promise));
    await userEvent.click(screen.getByRole("button", { name: "Merge stack" }));
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Merge stack" }));

    const mergeButton = screen.getByRole("button", { name: "Merge stack" });
    await expect.element(mergeButton).toBeDisabled();
    expect(harness.runAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      actionDeferred.resolve({ _tag: "Success", value: undefined });
      await actionDeferred.promise;
      await Promise.resolve();
    });

    await expect.element(mergeButton).toBeDisabled();
    await userEvent.click(mergeButton, { force: true });
    expect(harness.runAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      onActedDeferred.resolve();
      await onActedDeferred.promise;
    });

    await expect.element(page.getByText("Stack merge request completed")).toBeVisible();
    await expect.element(mergeButton).toBeEnabled();
  });

  it("clarifies unknown stack merge outcome via fresh detail and reports success when merged", async () => {
    setup();
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Cause.TimeoutError()),
    });
    const detailAtom = pullRequestEnvironment.detail({
      environmentId,
      input: { ...baseRef, allowStale: false },
    });
    const unmount = appAtomRegistry.mount(detailAtom);
    try {
      const detailEntry = getDetailEntry();
      detailEntry.setValue(AsyncResult.success(makeDetail({ state: "open" })));
      const onActed = vi.fn();

      await using screen = await render(renderStackMenu(onActed));
      await userEvent.click(screen.getByRole("button", { name: "Merge stack" }));
      await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Merge stack" }));

      const mergeButton = screen.getByRole("button", { name: "Merge stack" });
      await expect.element(mergeButton).toBeDisabled();
      await vi.waitFor(() => {
        expect(harness.invalidate).toHaveBeenCalledTimes(1);
        expect(detailEntry.refreshCalls).toBe(1);
      });

      await act(async () => {
        detailEntry.setValue(
          AsyncResult.success(makeDetail({ state: "merged", mergedAt: "2026-12-23T00:05:00Z" })),
        );
        await Promise.resolve();
      });

      await expect.element(page.getByText("Stack merge request completed")).toBeVisible();
      expect(page.getByText("Could not merge the stack").query()).toBeNull();
      expect(onActed).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it("clarifies unknown stack rebase outcome from a non-top layer using target headSha", async () => {
    setup();
    harness.connected = true;
    const twoLayerStack: PullRequestStack = {
      id: "stack-2",
      number: 1,
      url: "https://github.com/owner/repo/stack/1",
      base: "main",
      layers: [
        {
          number: 12,
          title: "Layer 1",
          headBranch: "feat/stack-1",
          headSha: "head-12",
          state: "open",
          isDraft: false,
        },
        {
          number: 13,
          title: "Layer 2",
          headBranch: "feat/stack-2",
          headSha: "head-13",
          state: "open",
          isDraft: false,
        },
      ],
    };
    const topKey = `${environmentId}:${baseRef.projectId}:${baseRef.repository}:13`;
    harness.runAction.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Cause.TimeoutError()),
    });
    const onActed = vi.fn();

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ToastProvider>
          <PullRequestStackMenu
            hostLabel="GitHub"
            terminology={sourceControlClients.get(undefined).changeRequest}
            stack={twoLayerStack}
            reference={baseRef}
            environmentId={environmentId}
            shownHeadSha="head-12"
            stale={false}
            canMerge
            canRebase
            canAutoMerge
            preferAutoMerge={false}
            autoMergeArmed={false}
            canCancelAutoMerge
            mergeMethod="merge"
            onActed={onActed}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.click(screen.getByRole("button", { name: /Stack 1, layer 1 of 2/ }));
    await userEvent.click(page.getByRole("menuitem", { name: "Rebase stack" }));
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Rebase stack" }));

    await vi.waitFor(() => {
      expect(harness.invalidate).toHaveBeenCalledTimes(1);
      expect(harness.detailAtoms.get(topKey)).toBeDefined();
    });

    await act(async () => {
      harness.detailAtoms
        .get(topKey)
        ?.setValue(
          AsyncResult.success(
            makeDetail({ number: 13, state: "open", headSha: "head-13-rebased" }),
          ),
        );
      await Promise.resolve();
    });

    await expect.element(page.getByText("Stack rebased")).toBeVisible();
    expect(page.getByText("Could not rebase the stack").query()).toBeNull();
    expect(onActed).toHaveBeenCalledTimes(1);
  });

  it("updates stack toast and releases pending even when async onActed rejects", async () => {
    setup();
    const onActedDeferred = Promise.withResolvers<void>();
    harness.runAction.mockResolvedValueOnce({ _tag: "Success", value: undefined });
    const rejected: unknown[] = [];
    const onActed = () =>
      onActedDeferred.promise.catch((err: unknown) => {
        rejected.push(err);
        throw err;
      });
    const handleRejection = (event: PromiseRejectionEvent) => {
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", handleRejection);
    try {
      await using screen = await render(renderStackMenu(onActed));
      await userEvent.click(screen.getByRole("button", { name: "Merge stack" }));
      await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Merge stack" }));

      const mergeButton = screen.getByRole("button", { name: "Merge stack" });
      await expect.element(page.getByText("Stack merge request completed")).toBeVisible();
      await expect.element(mergeButton).toBeDisabled();

      await act(async () => {
        onActedDeferred.reject(new Error("refresh boom"));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(rejected).toHaveLength(1);
      await expect.element(mergeButton).toBeEnabled();
    } finally {
      window.removeEventListener("unhandledrejection", handleRejection);
    }
  });

  it("holds stack menu disabled during cancel auto-merge until async onActed completes", async () => {
    setup();
    const actionDeferred = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
    const onActedDeferred = Promise.withResolvers<void>();
    harness.runAction.mockReturnValueOnce(actionDeferred.promise);

    await using screen = await render(renderStackMenu(() => onActedDeferred.promise, true));
    await userEvent.click(screen.getByRole("button", { name: /Stack 1, layer 1 of 1/ }));
    await userEvent.click(page.getByRole("menuitem", { name: "Cancel stack auto-merge" }));
    expect(harness.runAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      actionDeferred.resolve({ _tag: "Success", value: undefined });
      await actionDeferred.promise;
      await Promise.resolve();
    });

    await userEvent.click(screen.getByRole("button", { name: /Stack 1, layer 1 of 1/ }));
    await expect
      .element(page.getByRole("menuitem", { name: "Cancel stack auto-merge" }))
      .toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      onActedDeferred.resolve();
      await onActedDeferred.promise;
    });

    await expect
      .element(page.getByRole("menuitem", { name: "Cancel stack auto-merge" }))
      .not.toHaveAttribute("aria-disabled", "true");
  });
});
