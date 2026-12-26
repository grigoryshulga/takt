import { describe, expect, it, vi } from "vite-plus/test";
import { createSapStore, selectCanNavigateBack, selectCanNavigateForward } from "../core/sapStore";
import {
  MAX_NAVIGATION_HISTORY,
  canNavigateBack,
  canNavigateForward,
  createEmptyNavigationHistory,
  currentNavigationEntry,
  isEditableShortcutTarget,
  navigateHistoryBack,
  navigateHistoryForward,
  nextNavigationEntry,
  previousNavigationEntry,
  pushNavigationEntry,
  resolveNavigationHistoryKeyEvent,
  restoreSapNavigationEntry,
  updateCurrentNavigationScroll,
} from "./navigationHistory";

describe("navigationHistory", () => {
  it("supports push, back, forward, tail trimming, deduplication, and cap", () => {
    let s = createEmptyNavigationHistory();
    expect(canNavigateBack(s)).toBe(false);
    expect(currentNavigationEntry(s)).toBeNull();

    s = pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_A",
      objectType: "CLAS",
      objectName: "ZCL_A",
      method: "EXECUTE",
      line: 12,
      label: "ZCL_A=>EXECUTE",
      timestamp: 100,
    });
    s = pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_A",
      objectType: "clas",
      objectName: "zcl_a",
      method: "execute",
      line: 12,
      scrollTop: 140,
      label: "ZCL_A=>EXECUTE",
      timestamp: 200,
    });
    expect(s.entries).toHaveLength(1);
    expect(currentNavigationEntry(s)?.scrollTop).toBe(140);

    s = pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_B",
      objectType: "CLAS",
      objectName: "ZCL_B",
      label: "ZCL_B",
      timestamp: 300,
    });
    s = pushNavigationEntry(s, {
      kind: "ddic",
      objectType: "TABL",
      objectName: "MARA",
      label: "MARA",
      timestamp: 400,
    });
    const b1 = navigateHistoryBack(s);
    expect(b1.entry?.label).toBe("ZCL_B");
    expect(nextNavigationEntry(b1.state)?.label).toBe("MARA");
    expect(previousNavigationEntry(b1.state)?.label).toBe("ZCL_A=>EXECUTE");
    const b2 = navigateHistoryBack(b1.state);
    expect(b2.entry?.scrollTop).toBe(140);
    const f1 = navigateHistoryForward(b2.state);
    expect(f1.entry?.label).toBe("ZCL_B");

    const branched = pushNavigationEntry(f1.state, {
      kind: "file",
      file: "src/zcl_c.clas.abap",
      line: 7,
      label: "zcl_c.clas.abap:7",
      timestamp: 500,
    });
    expect(branched.entries.map((e) => e.label)).toEqual([
      "ZCL_A=>EXECUTE",
      "ZCL_B",
      "zcl_c.clas.abap:7",
    ]);
    expect(canNavigateForward(branched)).toBe(false);

    let capped = createEmptyNavigationHistory();
    for (let i = 1; i <= MAX_NAVIGATION_HISTORY + 5; i += 1) {
      capped = pushNavigationEntry(capped, {
        kind: "file",
        file: `f${i}.abap`,
        label: `f${i}`,
        timestamp: i,
      });
    }
    expect(capped.entries).toHaveLength(MAX_NAVIGATION_HISTORY);
  });

  it("updates scrollTop immutably, handles Alt+Left/Right shortcuts, and restores all entry kinds", () => {
    let s = pushNavigationEntry(createEmptyNavigationHistory(), {
      kind: "file",
      file: "a.abap",
      label: "a",
      timestamp: 1,
    });
    const updated = updateCurrentNavigationScroll(s, 240.6);
    expect(currentNavigationEntry(updated)?.scrollTop).toBe(241);

    const key = { key: "ArrowLeft", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };
    expect(resolveNavigationHistoryKeyEvent(key)).toBe("back");
    expect(resolveNavigationHistoryKeyEvent({ ...key, key: "ArrowRight" })).toBe("forward");
    expect(resolveNavigationHistoryKeyEvent({ ...key, altKey: false })).toBeNull();
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableShortcutTarget({
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as EventTarget),
    ).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);

    const h = {
      openSurface: vi.fn(),
      openLocalFile: vi.fn(),
      openDiffSurface: vi.fn(),
      openViewByKey: vi.fn(),
      openObjectDefinition: vi.fn(),
    };
    const mk = (
      kind: "surface" | "file" | "diff" | "view" | "ddic",
      extra: Record<string, unknown>,
    ) =>
      ({ id: "1", kind, label: "L", timestamp: 1, ...extra }) as Parameters<
        typeof restoreSapNavigationEntry
      >[0];
    restoreSapNavigationEntry(
      mk("surface", { surface: { surface: "worktree", worktreeTab: "objects" } }),
      h,
    );
    restoreSapNavigationEntry(mk("file", { file: "src/a.abap", line: 9 }), h);
    restoreSapNavigationEntry(mk("diff", { diffKey: "d1" }), h);
    restoreSapNavigationEntry(
      mk("view", { viewKey: "class:CLAS:ZCL_A", method: "RUN", line: 5, scrollTop: 80 }),
      h,
    );
    restoreSapNavigationEntry(mk("ddic", { objectType: "TABL", objectName: "MARA" }), h);
    expect(h.openSurface).toHaveBeenCalledWith({ surface: "worktree", worktreeTab: "objects" });
    expect(h.openLocalFile).toHaveBeenCalledWith("src/a.abap", 9);
    expect(h.openDiffSurface).toHaveBeenCalledWith({ diffKey: "d1" });
    expect(h.openViewByKey).toHaveBeenCalledWith("class:CLAS:ZCL_A", {
      method: "RUN",
      line: 5,
      scrollTop: 80,
    });
    expect(h.openObjectDefinition).toHaveBeenCalledWith({ type: "TABL", name: "MARA" });
  });

  it("integrates surface/diff/DDIC deduplication and Back/Forward in sapStore", () => {
    const store = createSapStore();
    store.getState().pushNavigationHistory("ws-1", {
      kind: "surface",
      surface: { surface: "worktree", worktreeTab: "objects", worktreeObjectFilter: "ZCL" },
      label: "Объекты",
    });
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      diffKey: "diff-1",
      objectType: "CLAS",
      objectName: "ZCL_A",
      label: "ZCL_A",
    });
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      objectType: "CLAS",
      objectName: "ZCL_A",
      label: "ZCL_A",
    });
    expect(store.getState().byWorkspaceId["ws-1"]?.navigationHistory.entries).toHaveLength(2);
    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    const prev = store.getState().navigateHistoryBack("ws-1");
    expect(prev?.surface?.worktreeObjectFilter).toBe("ZCL");
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(true);
    const next = store.getState().navigateHistoryForward("ws-1");
    expect(next?.diffKey).toBe("diff-1");

    let ddic = pushNavigationEntry(createEmptyNavigationHistory(), {
      kind: "ddic",
      viewKey: "ddic:TABL:MARA",
      objectType: "TABL",
      objectName: "MARA",
      label: "MARA",
    });
    ddic = pushNavigationEntry(ddic, {
      kind: "ddic",
      objectType: "TABL",
      objectName: "MARA",
      label: "MARA",
    });
    expect(ddic.entries).toHaveLength(1);
    expect(ddic.entries[0]?.viewKey).toBe("ddic:TABL:MARA");
  });
});
