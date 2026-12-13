// oxlint-disable effecttsgo/node-builtin-import -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "../testing/tempDir.ts";

import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
} from "./workspaceT3.ts";
import type { SapAdeThreadRecordView } from "./workspaceT3.ts";

const tempDirs: string[] = [];

const makeDir = (prefix: string): string => {
  const directory = makeTestTempDir(prefix);
  tempDirs.push(directory);
  return directory;
};

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const thread = (overrides: Partial<SapAdeThreadRecordView> = {}): SapAdeThreadRecordView => ({
  id: "thread-1",
  projectId: "project-1",
  title: "Order validation",
  branch: "feature/orders",
  worktreePath: null,
  archivedAt: null,
  deletedAt: null,
  ...overrides,
});

describe("SAP ADE workspace port", () => {
  it("maps projects and thread worktrees into stable workspace refs", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const worktreePath = makeDir("sap-ade-worktree-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: {
        listActiveThreads: async () => [
          thread({ worktreePath }),
          thread({ id: "thread-2", worktreePath }),
        ],
      },
      git: { createWorktree: async () => ({ worktreePath, branch: "main" }) },
      worktreesDir: makeDir("sap-ade-worktrees-"),
    });

    const { projects } = await port.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.path).toBe(canonicalWorkspacePath(projectRoot));

    const { workspaces, truncated } = await port.listWorkspaces();
    expect(truncated).toBe(false);
    expect(workspaces).toHaveLength(2);
    const worktree = workspaces.find(
      (workspace) => workspace.path === canonicalWorkspacePath(worktreePath),
    );
    expect(worktree?.id).toBe(workspaceIdForPath(canonicalWorkspacePath(worktreePath)));
    expect(worktree?.kind).toBe("worktree");
    expect(worktree?.branch).toBe("feature/orders");
  });

  it("keeps concurrent tabs' focus separate through AsyncLocalStorage", async () => {
    const leftRoot = makeDir("sap-ade-left-");
    const rightRoot = makeDir("sap-ade-right-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "left", title: "Left", workspaceRoot: leftRoot, deletedAt: null },
          { id: "right", title: "Right", workspaceRoot: rightRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    const leftId = workspaceIdForPath(canonicalWorkspacePath(leftRoot));
    const rightId = workspaceIdForPath(canonicalWorkspacePath(rightRoot));

    const focus = (workspaceId: string) =>
      runWithSapAdeRpcCaller(
        { sessionId: "session", canOperate: true, caller: { workspaceId } },
        async () => {
          await Promise.resolve();
          return port.readFocusedContext();
        },
      );

    const [left, right] = await Promise.all([focus(leftId), focus(rightId)]);
    expect(left).toEqual({ workspaceId: leftId, hostId: "local" });
    expect(right).toEqual({ workspaceId: rightId, hostId: "local" });
  });

  it("resolves read-only focus without the operate scope and normalizes a raw path", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    const expectedId = workspaceIdForPath(canonicalWorkspacePath(projectRoot));
    const focus = await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: false, caller: { workspaceId: projectRoot } },
      () => port.readFocusedContext(),
    );
    expect(focus).toEqual({ workspaceId: expectedId, hostId: "local" });
  });

  it("fails closed for a mutation without a thread or for an unregistered workspace", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    const expectedId = workspaceIdForPath(canonicalWorkspacePath(projectRoot));
    const withoutThread = await runWithSapAdeRpcCaller(
      {
        sessionId: "session",
        canOperate: true,
        isMutating: true,
        caller: { workspaceId: expectedId },
      },
      () => port.readFocusedContext(),
    );
    expect(withoutThread).toBeNull();

    const unknown = await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: false, caller: { workspaceId: "wt-unknown" } },
      () => port.readFocusedContext(),
    );
    expect(unknown).toBeNull();
  });

  it("rejects focus when the thread moved to another worktree", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const worktreePath = makeDir("sap-ade-worktree-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [thread({ worktreePath })] },
      git: { createWorktree: async () => ({ worktreePath, branch: "main" }) },
      worktreesDir: makeDir("sap-ade-worktrees-"),
    });

    const stale = await runWithSapAdeRpcCaller(
      {
        sessionId: "session",
        canOperate: true,
        caller: { workspaceId: workspaceIdForPath(projectRoot), threadId: "thread-1" },
      },
      () => port.readFocusedContext(),
    );
    expect(stale).toBeNull();

    const expectedId = workspaceIdForPath(canonicalWorkspacePath(worktreePath));
    const current = await runWithSapAdeRpcCaller(
      {
        sessionId: "session",
        canOperate: true,
        caller: { workspaceId: expectedId, threadId: "thread-1" },
      },
      () => port.readFocusedContext(),
    );
    expect(current).toEqual({ workspaceId: expectedId, hostId: "local" });
  });

  it("hides WSL projects from local workspaces", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "local", title: "Local", workspaceRoot: projectRoot, deletedAt: null },
          {
            id: "wsl",
            title: "WSL",
            workspaceRoot: "/wsl-host/home/developer/orders",
            deletedAt: null,
          },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
      isWslUncPath: (path) => path.includes("wsl-host"),
    });
    const { projects } = await port.listProjects();
    expect(projects.find((project) => project.id === "wsl")?.hostId).toBe("wsl");
    const { workspaces } = await port.listWorkspaces();
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.projectId).toBe("local");
  });

  it("creates a sap/<slug> worktree through GitManager", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const worktreesDir = makeDir("sap-ade-worktrees-");
    const createdPath = NodePath.join(worktreesDir, "orders", "checkout-fix");
    NodeFS.mkdirSync(createdPath, { recursive: true });
    const calls: Array<Record<string, string | undefined>> = [];
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: {
        createWorktree: async (input) => {
          calls.push({ ...input });
          return { worktreePath: createdPath, branch: input.newBranch ?? "main" };
        },
      },
      worktreesDir,
    });
    const result = await port.createWorktree({
      projectId: "project-1",
      name: "Checkout fix",
      baseBranch: "refs/heads/main",
    });
    expect(calls[0]).toEqual({
      projectCwd: projectRoot,
      branch: "main",
      newBranch: "sap/checkout-fix",
      path: createdPath,
    });
    expect(result.workspaceId).toBe(workspaceIdForPath(canonicalWorkspacePath(createdPath)));
    expect(result.worktreePath).toBe(canonicalWorkspacePath(createdPath));
    expect(result.branch).toBe("sap/checkout-fix");
  });

  it("exposes a newly created worktree in listWorkspaces and openWorkspace before ProjectionStore observes it", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const worktreesDir = makeDir("sap-ade-worktrees-");
    const createdPath = NodePath.join(worktreesDir, "orders", "tr-devk900123");
    NodeFS.mkdirSync(createdPath, { recursive: true });
    let activeThreads: ReadonlyArray<SapAdeThreadRecordView> = [];
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => activeThreads },
      git: {
        createWorktree: async (input) => ({
          worktreePath: createdPath,
          branch: input.newBranch ?? "sap/tr-devk900123",
        }),
      },
      worktreesDir,
    });

    const created = await port.createWorktree({
      projectId: "project-1",
      name: "TR DEVK900123",
      baseBranch: "main",
    });
    const canonicalCreated = canonicalWorkspacePath(createdPath);
    const expectedId = workspaceIdForPath(canonicalCreated);
    expect(created).toEqual({
      workspaceId: expectedId,
      worktreePath: canonicalCreated,
      branch: "sap/tr-devk900123",
    });

    const immediate = await port.listWorkspaces();
    const pendingEntry = immediate.workspaces.find((workspace) => workspace.id === expectedId);
    expect(pendingEntry).toEqual({
      id: expectedId,
      kind: "worktree",
      path: canonicalCreated,
      hostId: "local",
      projectId: "project-1",
      name: "TR DEVK900123",
      displayName: "TR DEVK900123",
      branch: "sap/tr-devk900123",
    });
    expect(await port.openWorkspace(expectedId)).toBe(true);

    activeThreads = [
      thread({
        id: "thread-new",
        projectId: "project-1",
        title: "Observed thread title",
        branch: "sap/tr-devk900123",
        worktreePath: createdPath,
      }),
    ];
    const observed = await port.listWorkspaces();
    const observedEntry = observed.workspaces.find((workspace) => workspace.id === expectedId);
    expect(observedEntry?.name).toBe("Observed thread title");
    expect(observedEntry?.branch).toBe("sap/tr-devk900123");

    activeThreads = [];
    const afterDelete = await port.listWorkspaces();
    expect(afterDelete.workspaces.find((workspace) => workspace.id === expectedId)).toBeUndefined();
  });

  it("removes an unobserved pending worktree on emitWorkspaceRemoved", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const worktreesDir = makeDir("sap-ade-worktrees-");
    const createdPath = NodePath.join(worktreesDir, "orders", "temp-wt");
    NodeFS.mkdirSync(createdPath, { recursive: true });
    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => [] },
      git: {
        createWorktree: async (input) => ({
          worktreePath: createdPath,
          branch: input.newBranch ?? "sap/temp-wt",
        }),
      },
      worktreesDir,
    });

    const { workspaceId } = await port.createWorktree({
      projectId: "project-1",
      name: "Temp WT",
    });
    expect((await port.listWorkspaces()).workspaces.some((w) => w.id === workspaceId)).toBe(true);

    port.emitWorkspaceRemoved({ workspaceId });
    expect((await port.listWorkspaces()).workspaces.some((w) => w.id === workspaceId)).toBe(false);
  });

  it("allows mutating focus on a pending /sap/new worktree without a persisted thread while failing closed for non-pending workspaces", async () => {
    const projectRoot = makeDir("sap-ade-project-");
    const existingWtPath = makeDir("sap-ade-existing-wt-");
    const worktreesDir = makeDir("sap-ade-worktrees-");
    const createdPath = NodePath.join(worktreesDir, "orders", "sap-new-wt");
    NodeFS.mkdirSync(createdPath, { recursive: true });
    let activeThreads: ReadonlyArray<SapAdeThreadRecordView> = [
      thread({ id: "thread-live", worktreePath: existingWtPath }),
    ];

    const port = createSapAdeWorkspacePort({
      projectStore: {
        list: async () => [
          { id: "project-1", title: "Orders", workspaceRoot: projectRoot, deletedAt: null },
        ],
      },
      projectionStore: { listActiveThreads: async () => activeThreads },
      git: {
        createWorktree: async (input) => ({
          worktreePath: createdPath,
          branch: input.newBranch ?? "sap/sap-new-wt",
        }),
      },
      worktreesDir,
    });

    const { workspaceId: pendingId } = await port.createWorktree({
      projectId: "project-1",
      name: "SAP New WT",
    });
    const existingId = workspaceIdForPath(canonicalWorkspacePath(existingWtPath));
    const projectId = workspaceIdForPath(canonicalWorkspacePath(projectRoot));

    // Pending worktree: mutating focus succeeds without threadId or with an unpersisted draft threadId.
    const pendingNoThread = await runWithSapAdeRpcCaller(
      { sessionId: "s", canOperate: true, isMutating: true, caller: { workspaceId: pendingId } },
      () => port.readFocusedContext(),
    );
    expect(pendingNoThread).toEqual({ workspaceId: pendingId, hostId: "local" });

    const pendingDraftThread = await runWithSapAdeRpcCaller(
      {
        sessionId: "s",
        canOperate: true,
        isMutating: true,
        caller: { workspaceId: pendingId, threadId: "draft-thread-not-persisted" },
      },
      () => port.readFocusedContext(),
    );
    expect(pendingDraftThread).toEqual({ workspaceId: pendingId, hostId: "local" });

    // Pending worktree still requires operate scope for mutations.
    const pendingReadOnly = await runWithSapAdeRpcCaller(
      { sessionId: "s", canOperate: false, isMutating: true, caller: { workspaceId: pendingId } },
      () => port.readFocusedContext(),
    );
    expect(pendingReadOnly).toBeNull();

    // Non-pending workspaces still fail closed when threadId is missing or unknown.
    const existingNoThread = await runWithSapAdeRpcCaller(
      { sessionId: "s", canOperate: true, isMutating: true, caller: { workspaceId: existingId } },
      () => port.readFocusedContext(),
    );
    expect(existingNoThread).toBeNull();

    const projectNoThread = await runWithSapAdeRpcCaller(
      { sessionId: "s", canOperate: true, isMutating: true, caller: { workspaceId: projectId } },
      () => port.readFocusedContext(),
    );
    expect(projectNoThread).toBeNull();

    // Once the pending worktree graduates to a live thread, mutating without threadId fails closed.
    activeThreads = [
      ...activeThreads,
      thread({ id: "thread-persisted", worktreePath: createdPath }),
    ];
    const graduatedNoThread = await runWithSapAdeRpcCaller(
      { sessionId: "s", canOperate: true, isMutating: true, caller: { workspaceId: pendingId } },
      () => port.readFocusedContext(),
    );
    expect(graduatedNoThread).toBeNull();
  });

  it("decodes an Orca host identity and falls back to the context host", () => {
    const port = createSapAdeWorkspacePort({
      projectStore: { list: async () => [] },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    expect(port.resolveWorkspaceHost?.({ workspaceId: "identity:wt2:local:abc" })).toBe("local");
    expect(port.resolveWorkspaceHost?.({ workspaceId: "identity:wt2:ssh%3Adev:abc" })).toBe(
      "ssh:dev",
    );
    expect(port.resolveWorkspaceHost?.({ workspaceId: "plain", hostId: "local" })).toBe("local");
    expect(
      port.resolveWorkspaceHost?.({ workspaceId: "identity:wt2:%E0%A4%A:abc" }),
    ).toBeUndefined();
  });

  it("forwards workspace change and removal events", () => {
    const port = createSapAdeWorkspacePort({
      projectStore: { list: async () => [] },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    const changes: Array<string | undefined> = [];
    const removals: Array<string | undefined> = [];
    const offChanged = port.onWorkspaceChanged((event) => changes.push(event?.workspaceId));
    port.onWorkspaceRemoved((event) => removals.push(event.workspaceListId));
    port.emitWorkspaceChanged({ workspaceId: "wt-1" });
    port.emitWorkspaceRemoved({ workspaceListId: "thread-9" });
    offChanged();
    port.emitWorkspaceChanged({ workspaceId: "wt-2" });
    expect(changes).toEqual(["wt-1"]);
    expect(removals).toEqual(["thread-9"]);
  });
});
