import { describe, expect, it, vi } from "vite-plus/test";
import {
  createSapStore,
  selectCanNavigateBack,
  selectCanNavigateForward,
  selectNextNavigationLabel,
  selectPreviousNavigationLabel,
} from "../core/sapStore";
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
  it("supports push, back, forward, forward-tail trimming, and consecutive deduplication", () => {
    let state = createEmptyNavigationHistory();
    expect(canNavigateBack(state)).toBe(false);
    expect(canNavigateForward(state)).toBe(false);
    expect(currentNavigationEntry(state)).toBeNull();

    state = pushNavigationEntry(state, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_A",
      objectType: "CLAS",
      objectName: "ZCL_A",
      method: "EXECUTE",
      line: 12,
      label: "ZCL_A=>EXECUTE",
      timestamp: 100,
    });
    expect(state.entries).toHaveLength(1);
    expect(state.index).toBe(0);
    expect(canNavigateBack(state)).toBe(false);

    // Consecutive identical position is deduplicated (updates scrollTop/timestamp without growing stack).
    state = pushNavigationEntry(state, {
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
    expect(state.entries).toHaveLength(1);
    expect(currentNavigationEntry(state)?.scrollTop).toBe(140);

    state = pushNavigationEntry(state, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_B",
      objectType: "CLAS",
      objectName: "ZCL_B",
      method: "CHECK_ITEMS",
      line: 44,
      label: "ZCL_B=>CHECK_ITEMS",
      timestamp: 300,
    });
    state = pushNavigationEntry(state, {
      kind: "ddic",
      objectType: "TABL",
      objectName: "MARA",
      label: "MARA",
      timestamp: 400,
    });
    expect(state.entries).toHaveLength(3);
    expect(canNavigateBack(state)).toBe(true);
    expect(canNavigateForward(state)).toBe(false);

    // Step back twice.
    const step1 = navigateHistoryBack(state);
    expect(step1.entry?.label).toBe("ZCL_B=>CHECK_ITEMS");
    expect(canNavigateForward(step1.state)).toBe(true);
    expect(nextNavigationEntry(step1.state)?.label).toBe("MARA");
    expect(previousNavigationEntry(step1.state)?.label).toBe("ZCL_A=>EXECUTE");

    const step2 = navigateHistoryBack(step1.state);
    expect(step2.entry?.label).toBe("ZCL_A=>EXECUTE");
    expect(step2.entry?.scrollTop).toBe(140);
    expect(canNavigateBack(step2.state)).toBe(false);
    expect(canNavigateForward(step2.state)).toBe(true);

    // Step forward once.
    const fwd1 = navigateHistoryForward(step2.state);
    expect(fwd1.entry?.label).toBe("ZCL_B=>CHECK_ITEMS");

    // New navigation trims the forward tail (`MARA`).
    const branched = pushNavigationEntry(fwd1.state, {
      kind: "file",
      file: "src/zcl_c.clas.abap",
      line: 7,
      label: "zcl_c.clas.abap:7",
      timestamp: 500,
    });
    expect(branched.entries.map((entry) => entry.label)).toEqual([
      "ZCL_A=>EXECUTE",
      "ZCL_B=>CHECK_ITEMS",
      "zcl_c.clas.abap:7",
    ]);
    expect(canNavigateForward(branched)).toBe(false);
  });

  it("caps history length at MAX_NAVIGATION_HISTORY", () => {
    let state = createEmptyNavigationHistory();
    for (let i = 1; i <= MAX_NAVIGATION_HISTORY + 10; i += 1) {
      state = pushNavigationEntry(state, {
        kind: "file",
        file: `src/zcl_${i}.clas.abap`,
        line: i,
        label: `ZCL_${i}`,
        timestamp: i,
      });
    }
    expect(state.entries).toHaveLength(MAX_NAVIGATION_HISTORY);
    expect(state.index).toBe(MAX_NAVIGATION_HISTORY - 1);
    expect(state.entries[0]?.label).toBe("ZCL_11");
    expect(currentNavigationEntry(state)?.label).toBe(`ZCL_${MAX_NAVIGATION_HISTORY + 10}`);
  });

  it("updates current scrollTop immutably and integrates with sapStore pending scroll", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationEntry(state, {
      kind: "diff",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      label: "ZCL_ORDER_PROCESSOR",
      timestamp: 1,
    });
    const scrolled = updateCurrentNavigationScroll(state, 312.7);
    expect(scrolled).not.toBe(state);
    expect(currentNavigationEntry(scrolled)?.scrollTop).toBe(313);
    expect(updateCurrentNavigationScroll(scrolled, 313)).toBe(scrolled);

    const store = createSapStore();
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      label: "Diff: ZCL_ORDER_PROCESSOR",
    });
    store.getState().updateNavigationScroll("ws-1", 240);
    store.getState().pushNavigationHistory("ws-1", {
      kind: "view",
      viewKey: "class:CLAS:ZCL_ORDER_VALIDATOR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_VALIDATOR",
      method: "CHECK_ITEMS",
      label: "ZCL_ORDER_VALIDATOR=>CHECK_ITEMS",
    });

    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(false);
    expect(selectPreviousNavigationLabel(store.getState(), "ws-1")).toBe(
      "Diff: ZCL_ORDER_PROCESSOR",
    );

    const backEntry = store.getState().navigateHistoryBack("ws-1");
    expect(backEntry?.kind).toBe("diff");
    expect(backEntry?.scrollTop).toBe(240);
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(true);
    expect(selectNextNavigationLabel(store.getState(), "ws-1")).toBe(
      "ZCL_ORDER_VALIDATOR=>CHECK_ITEMS",
    );
    expect(store.getState().consumePendingNavigationScroll("ws-1")).toBe(240);
    expect(store.getState().consumePendingNavigationScroll("ws-1")).toBeNull();
  });

  it("handles Alt+ArrowLeft / Alt+ArrowRight and ignores input/textarea/select/contentEditable", () => {
    expect(
      resolveNavigationHistoryKeyEvent({
        key: "ArrowLeft",
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: { tagName: "DIV" } as unknown as EventTarget,
      }),
    ).toBe("back");

    expect(
      resolveNavigationHistoryKeyEvent({
        key: "ArrowRight",
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: { tagName: "DIV" } as unknown as EventTarget,
      }),
    ).toBe("forward");

    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
      {
        tagName: "SPAN",
        getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
      },
    ]) {
      expect(isEditableShortcutTarget(target as unknown as EventTarget)).toBe(true);
      expect(
        resolveNavigationHistoryKeyEvent({
          key: "ArrowLeft",
          altKey: true,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          target: target as unknown as EventTarget,
        }),
      ).toBeNull();
    }

    // Extra modifiers are ignored.
    expect(
      resolveNavigationHistoryKeyEvent({
        key: "ArrowLeft",
        altKey: true,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
      }),
    ).toBeNull();
  });

  it("restores file, diff, ddic, and view entries cleanly", () => {
    const handlers = {
      openLocalFile: vi.fn(),
      openDiffSurface: vi.fn(),
      openViewByKey: vi.fn(),
      openObjectDefinition: vi.fn(),
    };

    restoreSapNavigationEntry(
      { id: "1", kind: "file", file: "src/zcl_a.clas.abap", line: 18, label: "a", timestamp: 1 },
      handlers,
    );
    expect(handlers.openLocalFile).toHaveBeenCalledWith("src/zcl_a.clas.abap", 18);

    restoreSapNavigationEntry({ id: "2", kind: "diff", label: "diff", timestamp: 2 }, handlers);
    expect(handlers.openDiffSurface).toHaveBeenCalledTimes(1);

    restoreSapNavigationEntry(
      {
        id: "3",
        kind: "ddic",
        objectType: "DTEL",
        objectName: "MATNR",
        label: "MATNR",
        timestamp: 3,
      },
      handlers,
    );
    expect(handlers.openObjectDefinition).toHaveBeenCalledWith({ type: "DTEL", name: "MATNR" });

    restoreSapNavigationEntry(
      {
        id: "4",
        kind: "view",
        viewKey: "class:CLAS:ZCL_VAL",
        objectType: "CLAS",
        objectName: "ZCL_VAL",
        method: "CHECK_ITEMS",
        line: 25,
        scrollTop: 180,
        label: "ZCL_VAL=>CHECK_ITEMS",
        timestamp: 4,
      },
      handlers,
    );
    expect(handlers.openViewByKey).toHaveBeenCalledWith("class:CLAS:ZCL_VAL", {
      method: "CHECK_ITEMS",
      line: 25,
      scrollTop: 180,
    });
  });
});
