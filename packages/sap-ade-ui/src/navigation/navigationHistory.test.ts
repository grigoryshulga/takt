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

  it("restores file, surface, diff (with diffKey), ddic, and view entries cleanly", () => {
    const handlers = {
      openSurface: vi.fn(),
      openLocalFile: vi.fn(),
      openDiffSurface: vi.fn(),
      openViewByKey: vi.fn(),
      openObjectDefinition: vi.fn(),
    };

    restoreSapNavigationEntry(
      {
        id: "0",
        kind: "surface",
        surface: {
          surface: "worktree",
          worktreeTab: "summary",
          worktreeObjectFilter: "ZCL_ORDER",
          worktreeOnlyChanged: true,
        },
        label: "Сводка",
        timestamp: 0,
      },
      handlers,
    );
    expect(handlers.openSurface).toHaveBeenCalledWith({
      surface: "worktree",
      worktreeTab: "summary",
      worktreeObjectFilter: "ZCL_ORDER",
      worktreeOnlyChanged: true,
    });

    restoreSapNavigationEntry(
      { id: "1", kind: "file", file: "src/zcl_a.clas.abap", line: 18, label: "a", timestamp: 1 },
      handlers,
    );
    expect(handlers.openLocalFile).toHaveBeenCalledWith("src/zcl_a.clas.abap", 18);

    restoreSapNavigationEntry(
      { id: "2", kind: "diff", diffKey: "digest:abc", label: "diff", timestamp: 2 },
      handlers,
    );
    expect(handlers.openDiffSurface).toHaveBeenCalledWith({ diffKey: "digest:abc" });

    restoreSapNavigationEntry(
      { id: "2b", kind: "diff", label: "diff-no-key", timestamp: 2 },
      handlers,
    );
    expect(handlers.openDiffSurface).toHaveBeenLastCalledWith(undefined);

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

  it("records surface -> diff -> back (restoring worktree filter) -> forward -> diff in sapStore", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-1");
    store.getState().navigateWorktreeTab("ws-1", "objects", "ZCL_ORDER", { onlyChanged: true });

    const diffA = {
      version: 1 as const,
      title: "ZCL_ORDER_PROCESSOR",
      target: { type: "CLAS", name: "ZCL_ORDER_PROCESSOR" },
      files: [
        {
          path: "src/zcl_order_processor.clas.abap",
          object: { type: "CLAS", name: "ZCL_ORDER_PROCESSOR" },
          added: 1,
          deleted: 0,
          status: "modified" as const,
        },
      ],
      warnings: [],
      rawText: "@@ -1 +1 @@\n-old\n+new\n",
      contentDigest: "digest-a",
    };

    store.getState().openDiff("ws-1", diffA);

    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(false);
    expect(selectPreviousNavigationLabel(store.getState(), "ws-1")).toBe("Объекты");

    // Step back to surface entry and restore it without mutating navigationHistory.
    const backEntry = store.getState().navigateHistoryBack("ws-1");
    expect(backEntry?.kind).toBe("surface");
    expect(backEntry?.label).toBe("Объекты");
    expect(backEntry?.surface).toEqual({
      surface: "worktree",
      worktreeTab: "objects",
      worktreeObjectFilter: "ZCL_ORDER",
      worktreeOnlyChanged: true,
    });
    store.getState().restoreNavigationSurface("ws-1", backEntry!.surface!);

    const afterBack = store.getState().byWorkspaceId["ws-1"];
    expect(afterBack?.activeSurface).toBe("worktree");
    expect(afterBack?.worktreeTab).toBe("objects");
    expect(afterBack?.worktreeObjectFilter).toBe("ZCL_ORDER");
    expect(afterBack?.worktreeOnlyChanged).toBe(true);
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(true);
    expect(selectNextNavigationLabel(store.getState(), "ws-1")).toBe("ZCL_ORDER_PROCESSOR");

    // Step forward back to diff entry and restore exact diff snapshot.
    const forwardEntry = store.getState().navigateHistoryForward("ws-1");
    expect(forwardEntry?.kind).toBe("diff");
    expect(forwardEntry?.label).toBe("ZCL_ORDER_PROCESSOR");
    store.getState().restoreNavigationDiff("ws-1", forwardEntry?.diffKey);

    const afterForward = store.getState().byWorkspaceId["ws-1"];
    expect(afterForward?.activeSurface).toBe("diff");
    expect(afterForward?.activeDiff).toEqual(diffA);
    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(false);
  });

  it("deduplicates diffOriginEntry without diffKey against the active diff entry", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-1");
    store.getState().navigateWorktreeTab("ws-1", "objects");

    const diffA = {
      version: 1 as const,
      title: "ZCL_ORDER_PROCESSOR",
      target: { type: "CLAS", name: "ZCL_ORDER_PROCESSOR" },
      files: [
        {
          path: "src/zcl_order_processor.clas.abap",
          object: { type: "CLAS", name: "ZCL_ORDER_PROCESSOR" },
          added: 1,
          deleted: 0,
          status: "modified" as const,
        },
      ],
      warnings: [],
      rawText: "@@ -1 +1 @@\n-old\n+new\n",
      contentDigest: "digest-a",
    };

    store.getState().openDiff("ws-1", diffA);
    const beforeCount = store.getState().byWorkspaceId["ws-1"]?.navigationHistory.entries.length;
    expect(beforeCount).toBe(2);

    // Simulate SapDiffCodeView pushing diffOriginEntry without diffKey before Go-to-Definition.
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      targetEnv: "DEV",
      label: "ZCL_ORDER_PROCESSOR",
    });

    const entries = store.getState().byWorkspaceId["ws-1"]?.navigationHistory.entries ?? [];
    expect(entries).toHaveLength(2);
    expect(entries[1]?.diffKey).toBe("digest:digest-a");
  });

  it("supports switching between two different diffs, evicts diff cache past 8, and records explicit leave from diff", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-1");
    store.getState().navigateRepository("ws-1", { query: "ZCL_*" });

    const diffA = {
      version: 1 as const,
      title: "ZCL_FIRST",
      target: { type: "CLAS", name: "ZCL_FIRST" },
      files: [],
      warnings: [],
      rawText: "@@ -1 +1 @@\n-a\n+b\n",
      contentDigest: "digest-1",
    };
    const diffB = {
      version: 1 as const,
      title: "ZCL_SECOND",
      target: { type: "CLAS", name: "ZCL_SECOND" },
      files: [],
      warnings: [],
      rawText: "@@ -1 +1 @@\n-c\n+d\n",
      contentDigest: "digest-2",
    };

    store.getState().openDiff("ws-1", diffA);
    expect(selectPreviousNavigationLabel(store.getState(), "ws-1")).toBe("Репозиторий");

    store.getState().openDiff("ws-1", diffB);
    expect(selectPreviousNavigationLabel(store.getState(), "ws-1")).toBe("ZCL_FIRST");

    // Step back from diffB to diffA and restore diffA from diffHistoryByKey.
    const backToA = store.getState().navigateHistoryBack("ws-1");
    expect(backToA?.label).toBe("ZCL_FIRST");
    store.getState().restoreNavigationDiff("ws-1", backToA?.diffKey);
    expect(store.getState().byWorkspaceId["ws-1"]?.activeDiff).toEqual(diffA);

    // Step forward back to diffB.
    const fwdToB = store.getState().navigateHistoryForward("ws-1");
    expect(fwdToB?.label).toBe("ZCL_SECOND");
    store.getState().restoreNavigationDiff("ws-1", fwdToB?.diffKey);
    expect(store.getState().byWorkspaceId["ws-1"]?.activeDiff).toEqual(diffB);

    // Explicit leave from diff to worktree summary pushes summary into history so Alt+Left returns to diffB.
    store.getState().navigateWorktreeTab("ws-1", "objects");
    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    expect(selectPreviousNavigationLabel(store.getState(), "ws-1")).toBe("ZCL_SECOND");

    // Verify cache eviction keeps at most 8 diffs.
    for (let i = 3; i <= 11; i += 1) {
      store.getState().openDiff("ws-1", {
        version: 1 as const,
        title: `ZCL_${i}`,
        target: { type: "CLAS", name: `ZCL_${i}` },
        files: [],
        warnings: [],
        rawText: `@@ -1 +1 @@\n-${i}\n+${i}\n`,
        contentDigest: `digest-${i}`,
      });
    }
    const cacheKeys = Object.keys(store.getState().byWorkspaceId["ws-1"]?.diffHistoryByKey ?? {});
    expect(cacheKeys).toHaveLength(8);
    expect(cacheKeys).not.toContain("digest:digest-1");
    expect(cacheKeys).toContain("digest:digest-11");

    // Restoring an evicted diffKey does not keep an unrelated activeDiff.
    store.getState().restoreNavigationDiff("ws-1", "digest:digest-1");
    expect(store.getState().byWorkspaceId["ws-1"]?.activeDiff).toBeNull();

    // clearDiffApproval prunes matching payloads from diffHistoryByKey.
    store.getState().openDiff("ws-1", {
      version: 1 as const,
      title: "ZCL_APPROVAL",
      target: { type: "CLAS", name: "ZCL_APPROVAL" },
      approval: { id: "plan-clear-1", kind: "operation", canApprove: true, systemLabel: "DEV" },
      files: [],
      warnings: [],
      rawText: "@@ -1 +1 @@\n-x\n+y\n",
      contentDigest: "digest-approval-1",
    });
    expect(
      store.getState().byWorkspaceId["ws-1"]?.diffHistoryByKey["digest:digest-approval-1"],
    ).toBeDefined();
    store.getState().clearDiffApproval("ws-1", "plan-clear-1");
    expect(store.getState().byWorkspaceId["ws-1"]?.activeDiff).toBeNull();
    expect(
      store.getState().byWorkspaceId["ws-1"]?.diffHistoryByKey["digest:digest-approval-1"],
    ).toBeUndefined();

    // Route change clears diffHistoryByKey and navigationHistory.
    store.getState().applyWorkspaceMutation("ws-1", null);
    expect(store.getState().byWorkspaceId["ws-1"]?.diffHistoryByKey).toEqual({});
    expect(store.getState().byWorkspaceId["ws-1"]?.navigationHistory.entries).toEqual([]);
  });

  it("deduplicates DDIC entries with and without viewKey and preserves viewKey on merge", () => {
    let history = createEmptyNavigationHistory();
    history = pushNavigationEntry(history, {
      kind: "ddic",
      objectType: "DTEL",
      objectName: "ZDE_ORDER_STATUS",
      label: "ZDE_ORDER_STATUS",
      timestamp: 10,
    });
    history = pushNavigationEntry(history, {
      kind: "ddic",
      viewKey: "ddic:DTEL:ZDE_ORDER_STATUS",
      objectType: "DTEL",
      objectName: "ZDE_ORDER_STATUS",
      label: "ZDE_ORDER_STATUS",
      timestamp: 20,
    });
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]?.viewKey).toBe("ddic:DTEL:ZDE_ORDER_STATUS");

    // Merging back without viewKey retains existing viewKey.
    history = pushNavigationEntry(history, {
      kind: "ddic",
      objectType: "DTEL",
      objectName: "ZDE_ORDER_STATUS",
      label: "ZDE_ORDER_STATUS",
      timestamp: 30,
    });
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]?.viewKey).toBe("ddic:DTEL:ZDE_ORDER_STATUS");
  });

  it("tracks Search -> TTYP -> STRU -> DTEL -> DOMA -> whereUsed and TABL -> SE16 with Back/Forward without losing forward stack", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-ddic");
    store.getState().navigateRepository("ws-ddic");

    store.getState().openDdicDefinition("ws-ddic", { type: "TTYP", name: "ZTT_ORDER_ITEMS" });
    store.getState().openDdicDefinition("ws-ddic", { type: "STRU", name: "ZST_ORDER_ITEM" });
    store.getState().openDdicDefinition("ws-ddic", { type: "DTEL", name: "ZDE_ORDER_STATUS" });
    store.getState().openDdicDefinition("ws-ddic", { type: "DOMA", name: "ZDO_ORDER_STATUS" });
    store.getState().openInspector("ws-ddic", {
      viewKind: "whereUsed",
      objectType: "DOMA",
      objectName: "ZDO_ORDER_STATUS",
    });

    const chainEntries = store.getState().byWorkspaceId["ws-ddic"]?.navigationHistory.entries ?? [];
    expect(chainEntries.map((e) => e.viewKey ?? e.surface?.surface)).toEqual([
      "repository",
      "ddic:TTYP:ZTT_ORDER_ITEMS",
      "ddic:STRU:ZST_ORDER_ITEM",
      "ddic:DTEL:ZDE_ORDER_STATUS",
      "ddic:DOMA:ZDO_ORDER_STATUS",
      "whereUsed:DOMA:ZDO_ORDER_STATUS",
    ]);

    // Step back twice using skipHistory on restore -> forward stack remains intact!
    const back1 = store.getState().navigateHistoryBack("ws-ddic");
    expect(back1?.viewKey).toBe("ddic:DOMA:ZDO_ORDER_STATUS");
    store
      .getState()
      .openDdicDefinition(
        "ws-ddic",
        { type: "DOMA", name: "ZDO_ORDER_STATUS" },
        { skipHistory: true },
      );
    expect(selectCanNavigateForward(store.getState(), "ws-ddic")).toBe(true);

    const back2 = store.getState().navigateHistoryBack("ws-ddic");
    expect(back2?.viewKey).toBe("ddic:DTEL:ZDE_ORDER_STATUS");
    store
      .getState()
      .openDdicDefinition(
        "ws-ddic",
        { type: "DTEL", name: "ZDE_ORDER_STATUS" },
        { skipHistory: true },
      );
    expect(selectCanNavigateForward(store.getState(), "ws-ddic")).toBe(true);

    // Step forward back to DOMA and whereUsed.
    const fwd1 = store.getState().navigateHistoryForward("ws-ddic");
    expect(fwd1?.viewKey).toBe("ddic:DOMA:ZDO_ORDER_STATUS");
    const fwd2 = store.getState().navigateHistoryForward("ws-ddic");
    expect(fwd2?.viewKey).toBe("whereUsed:DOMA:ZDO_ORDER_STATUS");
    expect(selectCanNavigateForward(store.getState(), "ws-ddic")).toBe(false);

    // TABL -> SE16 -> Back restores TABL, Forward returns to SE16.
    const store2 = createSapStore();
    store2.getState().setActiveWorkspace("ws-tabl");
    store2.getState().navigateRepository("ws-tabl");
    store2.getState().openDdicDefinition("ws-tabl", { type: "TABL", name: "ZTAKT_ORDERS" });
    store2.getState().openTable("ws-tabl", { tableName: "ZTAKT_ORDERS" });

    const tablEntries = store2.getState().byWorkspaceId["ws-tabl"]?.navigationHistory.entries ?? [];
    expect(tablEntries.map((e) => e.viewKey ?? e.surface?.surface)).toEqual([
      "repository",
      "ddic:TABL:ZTAKT_ORDERS",
      "table:ZTAKT_ORDERS",
    ]);

    const backToTabl = store2.getState().navigateHistoryBack("ws-tabl");
    expect(backToTabl?.viewKey).toBe("ddic:TABL:ZTAKT_ORDERS");
    store2
      .getState()
      .openDdicDefinition("ws-tabl", { type: "TABL", name: "ZTAKT_ORDERS" }, { skipHistory: true });
    expect(selectCanNavigateForward(store2.getState(), "ws-tabl")).toBe(true);

    const backToRepo = store2.getState().navigateHistoryBack("ws-tabl");
    expect(backToRepo?.surface?.surface).toBe("repository");
    store2.getState().restoreNavigationSurface("ws-tabl", { surface: "repository" });
    expect(store2.getState().byWorkspaceId["ws-tabl"]?.lastOpenedViewKey).toBeNull();
    expect(store2.getState().byWorkspaceId["ws-tabl"]?.inspectObjectTarget).toBeNull();
    expect(selectCanNavigateForward(store2.getState(), "ws-tabl")).toBe(true);
  });
});
