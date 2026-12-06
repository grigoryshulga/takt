// @effect-diagnostics nodeBuiltinImport:off -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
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
    const port = createSapAdeWorkspacePort({
      projectStore: { list: async () => [] },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });

    const focus = (workspaceId: string) =>
      runWithSapAdeRpcCaller(
        { sessionId: "session", canOperate: true, caller: { workspaceId } },
        async () => {
          await Promise.resolve();
          return port.readFocusedContext();
        },
      );

    const [left, right] = await Promise.all([focus("wt-left"), focus("wt-right")]);
    expect(left).toEqual({ workspaceId: "wt-left", hostId: "local" });
    expect(right).toEqual({ workspaceId: "wt-right", hostId: "local" });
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

  it("requires the operate scope for focus", async () => {
    const port = createSapAdeWorkspacePort({
      projectStore: { list: async () => [] },
      projectionStore: { listActiveThreads: async () => [] },
      git: { createWorktree: async () => ({ worktreePath: "/tmp", branch: "main" }) },
      worktreesDir: "/tmp",
    });
    const focus = await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: false, caller: { workspaceId: "wt-read-only" } },
      () => port.readFocusedContext(),
    );
    expect(focus).toBeNull();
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
