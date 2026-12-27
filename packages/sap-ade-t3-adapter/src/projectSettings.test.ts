// oxlint-disable effecttsgo/node-builtin-import -- temp settings files in project settings tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  classifySapContextBinding,
  createSapAdeProjectSettingsStore,
  normalizeSapUiPreferences,
  normalizeSapWorkflowSettings,
} from "./projectSettings.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-ps-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("projectSettings", () => {
  it("persists project settings atomically, resolves by id or workspaceRoot, and tracks detached worktrees", () => {
    const dir = tmpDir();
    const filePath = NodePath.join(dir, "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });
    expect(store.get({ projectId: "p1" }).isSapRepository).toBe(false);

    const saved = store.set({
      projectId: "p1",
      workspaceRoot: dir,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "p2", atcGateAction: "block" },
      ui: { diffLayout: "split", se16RowLimit: 200 },
    });
    expect(saved.workflow?.atcGateThreshold).toBe("p2");
    expect(saved.ui?.diffLayout).toBe("split");

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ workspaceRoot: dir }).defaultProfileId).toBe("prof-dev");

    reloaded.markWorktreeDetached("wt:1", NodePath.join(dir, "wt-1"));
    expect(reloaded.isWorktreeDetached("wt:1")).toBe(true);
    expect(reloaded.isWorktreeDetached("other", NodePath.join(dir, "wt-1"))).toBe(true);
    reloaded.clearWorktreeDetached("wt:1");
    expect(reloaded.isWorktreeDetached("wt:1")).toBe(false);

    expect(reloaded.reassignDefaultProfile("prof-dev", "prof-next")).toBe(true);
    expect(reloaded.get({ projectId: "p1" }).defaultProfileId).toBe("prof-next");
    expect(reloaded.reassignDefaultProfile("prof-next", null)).toBe(true);
    expect(reloaded.get({ projectId: "p1" }).defaultProfileId).toBeNull();
    expect(reloaded.get({ projectId: "p1" }).autoAttachWorktrees).toBe(false);
  });

  it("classifies sap.context binding states and normalizes workflow/ui defaults", () => {
    expect(classifySapContextBinding({ detached: true })).toBe("detached");
    expect(classifySapContextBinding({ bound: true })).toBe("bound");
    expect(classifySapContextBinding({ workspace: { profile: { id: "p1" } } })).toBe("bound");
    expect(classifySapContextBinding({})).toBe("unbound");
    expect(normalizeSapWorkflowSettings({ abapUnitGateMode: "invalid" })).toEqual(
      DEFAULT_SAP_WORKFLOW_SETTINGS,
    );
    expect(normalizeSapUiPreferences({ se16RowLimit: 999 })).toEqual(DEFAULT_SAP_UI_PREFERENCES);
  });
});
