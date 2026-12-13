// oxlint-disable effecttsgo/node-builtin-import -- Unit tests inspect persisted JSON files in temp directories.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { classifySapContextBinding, createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];

const makeDir = (): string => {
  const dir = makeTestTempDir("sap-ade-project-settings-");
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("createSapAdeProjectSettingsStore", () => {
  it("returns defaults without creating the backing file on read", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.get({ projectId: "proj-1", workspaceRoot: root })).toEqual({
      projectId: "proj-1",
      workspaceRoot: canonicalWorkspacePath(root),
      isSapRepository: false,
      defaultProfileId: null,
      autoAttachWorktrees: false,
      updatedAt: null,
    });
    expect(NodeFS.existsSync(filePath)).toBe(false);
  });

  it("persists project settings atomically and resolves by either projectId or workspaceRoot", () => {
    const root = makeDir();
    const repoDir = NodePath.join(root, "repo-a");
    NodeFS.mkdirSync(repoDir, { recursive: true });
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    const saved = store.set({
      projectId: "proj-a",
      workspaceRoot: repoDir,
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
    expect(saved.isSapRepository).toBe(true);
    expect(saved.defaultProfileId).toBe("prof-dev-100");
    expect(saved.autoAttachWorktrees).toBe(true);
    expect(saved.updatedAt).not.toBeNull();
    expect(NodeFS.existsSync(filePath)).toBe(true);

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ projectId: "proj-a" })).toMatchObject({
      projectId: "proj-a",
      workspaceRoot: canonicalWorkspacePath(repoDir),
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
    expect(reloaded.get({ workspaceRoot: repoDir })).toMatchObject({
      projectId: "proj-a",
      workspaceRoot: canonicalWorkspacePath(repoDir),
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
  });

  it("persists and clears detached worktree markers by workspaceId and worktreePath", () => {
    const root = makeDir();
    const wtDir = NodePath.join(root, "wt-1");
    NodeFS.mkdirSync(wtDir, { recursive: true });
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.isWorktreeDetached("wt:1", wtDir)).toBe(false);
    store.markWorktreeDetached("wt:1", wtDir);
    expect(store.isWorktreeDetached("wt:1")).toBe(true);
    expect(store.isWorktreeDetached("wt:other", wtDir)).toBe(true);

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.isWorktreeDetached("wt:1", wtDir)).toBe(true);

    reloaded.clearWorktreeDetached("wt:1", wtDir);
    expect(reloaded.isWorktreeDetached("wt:1", wtDir)).toBe(false);

    const afterClear = createSapAdeProjectSettingsStore({ filePath });
    expect(afterClear.isWorktreeDetached("wt:1", wtDir)).toBe(false);
  });

  it("recovers cleanly from a corrupt JSON file", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "project-settings.json");
    NodeFS.writeFileSync(filePath, "{broken-json", "utf8");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.get({ projectId: "proj-1" }).isSapRepository).toBe(false);
    const saved = store.set({
      projectId: "proj-1",
      isSapRepository: true,
      defaultProfileId: "p1",
      autoAttachWorktrees: false,
    });
    expect(saved.isSapRepository).toBe(true);
  });

  it("matches settings across symlinked and canonical workspaceRoot paths", () => {
    const root = makeDir();
    const realRepo = NodePath.join(root, "archive", "sap-mobile-picking");
    const linkParent = NodePath.join(root, "work");
    const symlinkRepo = NodePath.join(linkParent, "sap-mobile-picking");
    NodeFS.mkdirSync(realRepo, { recursive: true });
    NodeFS.mkdirSync(linkParent, { recursive: true });
    NodeFS.symlinkSync(realRepo, symlinkRepo, "dir");

    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });
    store.set({
      projectId: "proj-sym",
      workspaceRoot: symlinkRepo,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ workspaceRoot: realRepo })).toMatchObject({
      projectId: "proj-sym",
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });
    expect(reloaded.get({ workspaceRoot: symlinkRepo })).toMatchObject({
      projectId: "proj-sym",
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });
  });
});

describe("classifySapContextBinding", () => {
  it("distinguishes bound, detached, and unbound payloads across JS and Go shapes", () => {
    expect(classifySapContextBinding(null)).toBe("unbound");
    expect(classifySapContextBinding({ bound: false, workspaceId: "wt:1" })).toBe("unbound");
    expect(classifySapContextBinding({ workspace: { id: "wt:1", kind: "worktree" } })).toBe(
      "unbound",
    );
    expect(classifySapContextBinding({ bound: true, workspaceId: "wt:1" })).toBe("bound");
    expect(classifySapContextBinding({ profile: { id: "p1" } })).toBe("bound");
    expect(classifySapContextBinding({ workspace: { profile: { id: "p1" } } })).toBe("bound");
    expect(classifySapContextBinding({ detached: true })).toBe("detached");
    expect(classifySapContextBinding({ workspace: { detached: true } })).toBe("detached");
  });
});
