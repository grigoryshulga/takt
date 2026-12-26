// oxlint-disable effecttsgo/node-builtin-import -- temp workspace directories in workspace port tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  defaultIsWslUncPath,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
} from "./workspaceT3.ts";
import { makeTestTempDir } from "../testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-ws-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("workspaceT3", () => {
  it("enforces fail-closed readFocusedContext for mutations, WSL UNC rejection, and pending worktrees", async () => {
    const repo = tmpDir();
    const wt = tmpDir();
    const canWt = canonicalWorkspacePath(wt);
    const wtId = workspaceIdForPath(canWt);
    const port = createSapAdeWorkspacePort({
      projectStore: { list: async () => [{ id: "p1", title: "Demo", workspaceRoot: repo }] },
      projectionStore: {
        listActiveThreads: async () => [
          { id: "t1", projectId: "p1", title: "T1", branch: "feat", worktreePath: wt },
        ],
      },
      git: {
        createWorktree: async ({ path }) => {
          NodeFS.mkdirSync(path!, { recursive: true });
          return { worktreePath: path!, branch: "sap/new" };
        },
      },
      worktreesDir: NodePath.join(repo, ".wt"),
    });

    expect(defaultIsWslUncPath("\\\\wsl$\\Ubuntu\\repo")).toBe(true);
    expect(defaultIsWslUncPath(repo)).toBe(false);
    expect(await port.readFocusedContext()).toBeNull();

    expect(
      await runWithSapAdeRpcCaller(
        {
          sessionId: "s1",
          canOperate: true,
          isMutating: true,
          caller: { workspaceId: wtId, threadId: "t1" },
        },
        () => port.readFocusedContext(),
      ),
    ).toEqual({ workspaceId: wtId, hostId: "local" });
    expect(
      await runWithSapAdeRpcCaller(
        {
          sessionId: "s1",
          canOperate: false,
          isMutating: true,
          caller: { workspaceId: wtId, threadId: "t1" },
        },
        () => port.readFocusedContext(),
      ),
    ).toBeNull();
    expect(
      await runWithSapAdeRpcCaller(
        { sessionId: "s1", canOperate: true, isMutating: true, caller: { workspaceId: wtId } },
        () => port.readFocusedContext(),
      ),
    ).toBeNull();
    expect(
      await runWithSapAdeRpcCaller(
        { sessionId: "s1", canOperate: false, isMutating: false, caller: { workspaceId: wtId } },
        () => port.readFocusedContext(),
      ),
    ).toEqual({ workspaceId: wtId, hostId: "local" });

    const created = await port.createWorktree({
      projectId: "p1",
      name: "Task 1",
      baseBranch: "refs/heads/main",
    });
    expect(created.workspaceId).toMatch(/^wt:/);
    expect(await port.openWorkspace(created.workspaceId)).toBe(true);
    expect(
      await runWithSapAdeRpcCaller(
        {
          sessionId: "s1",
          canOperate: true,
          isMutating: true,
          caller: { workspaceId: created.workspaceId },
        },
        () => port.readFocusedContext(),
      ),
    ).toEqual({ workspaceId: created.workspaceId, hostId: "local" });
  });
});
