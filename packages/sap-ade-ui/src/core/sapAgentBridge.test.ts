import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AGENT_DELIVERY_MODE_STORAGE_KEY,
  createSapAgentEventDeduplicator,
  createSapContextSynchronizer,
  deriveSapAgentActionEventKey,
  deriveSapUiModelContext,
  dispatchSapAgentActionViaNav,
  formatSapAgentActionMessage,
  normalizeSapLandscapeEnv,
  readAgentDeliveryModePreference,
  resolveSapActionRoute,
  writeAgentDeliveryModePreference,
  type SapAgentActionEvent,
} from "./sapAgentBridge";
import { AUTO_NOTIFY_CHAT_STORAGE_KEY } from "./chatBridge";
import { createSapStore } from "./sapStore";

function installMemoryStorage(): {
  readonly restore: () => void;
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
      setItem: (key: string, value: string) => {
        data.set(key, String(value));
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => {
        data.clear();
      },
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
  });
  return {
    data,
    restore: () => {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: original,
      });
    },
  };
}

describe("sapAgentBridge (Zero Human Proxying bus)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults delivery mode to immediate, persists all modes, and migrates legacy auto-notify-chat", () => {
    const storage = installMemoryStorage();
    try {
      expect(readAgentDeliveryModePreference()).toBe("immediate");

      writeAgentDeliveryModePreference("errors_only");
      expect(storage.data.get(AGENT_DELIVERY_MODE_STORAGE_KEY)).toBe("errors_only");
      expect(readAgentDeliveryModePreference()).toBe("errors_only");

      writeAgentDeliveryModePreference("draft");
      expect(storage.data.get(AGENT_DELIVERY_MODE_STORAGE_KEY)).toBe("draft");
      expect(storage.data.get(AUTO_NOTIFY_CHAT_STORAGE_KEY)).toBe("0");

      // Legacy migration when new key is absent
      storage.data.delete(AGENT_DELIVERY_MODE_STORAGE_KEY);
      expect(readAgentDeliveryModePreference()).toBe("draft");

      // Store sync
      storage.data.clear();
      const store = createSapStore();
      expect(store.getState().agentDeliveryMode).toBe("immediate");
      expect(store.getState().autoNotifyChat).toBe(true);
      store.getState().setAgentDeliveryMode("errors_only");
      expect(store.getState().agentDeliveryMode).toBe("errors_only");
      expect(store.getState().autoNotifyChat).toBe(true);
      store.getState().setAgentDeliveryMode("draft");
      expect(store.getState().agentDeliveryMode).toBe("draft");
      expect(store.getState().autoNotifyChat).toBe(false);
    } finally {
      storage.restore();
    }
  });

  it("normalizes SAP landscape tags strictly to DEV / TEST / PROD (never QAS or mandant)", () => {
    expect(normalizeSapLandscapeEnv("DEV")).toBe("DEV");
    expect(normalizeSapLandscapeEnv("QAS")).toBe("TEST");
    expect(normalizeSapLandscapeEnv("PRD")).toBe("PROD");
    expect(normalizeSapLandscapeEnv({ system: "QAS", client: "300" })).toBe("TEST");
    expect(normalizeSapLandscapeEnv({ system: "PRD", client: "100" })).toBe("PROD");
    expect(normalizeSapLandscapeEnv({ system: "DEV", client: "800" })).toBe("DEV");
  });

  it("formats compact structured messages for confirm, reject+comments, collisions, ST22, unit, and ATC", () => {
    const confirmedText = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "plan-1",
      title: "ZCL_ORDER",
      target: { type: "CLAS", name: "ZCL_ORDER" },
      createdTransport: "DEVK900777",
      syntaxErrors: ["Line 42: Field LV_FOO unknown"],
      environment: "DEV",
    });
    expect(confirmedText).toContain("[DEV]");
    expect(confirmedText).toContain("DEVK900777");
    expect(confirmedText).toContain("Синтаксис: Line 42: Field LV_FOO unknown");
    expect(confirmedText).not.toContain("QAS");

    const rejectedText = formatSapAgentActionMessage({
      kind: "batch_rejected",
      proposalId: "plan-2",
      title: "ZCL_ORDER",
      target: { type: "CLAS", name: "ZCL_ORDER" },
      transport: "DEVK900777",
      comments: [
        {
          id: "c1",
          path: "src/zcl_order.clas.abap",
          lineNumber: 18,
          side: "new",
          codeQuote: "lv_x = 1.",
          text: "Нужна проверка на sy-subrc",
        },
      ],
      environment: "TEST",
    });
    expect(rejectedText).toContain("[TEST]");
    expect(rejectedText).toContain("Отклонено без записи в SAP");
    expect(rejectedText).toContain("src/zcl_order.clas.abap:18");
    expect(rejectedText).toContain("Нужна проверка на sy-subrc");

    const collisionText = formatSapAgentActionMessage({
      kind: "worktree_collision",
      collisions: [
        {
          objectType: "CLAS",
          objectName: "ZCL_ORDER",
          methods: ["CHECK_STOCK"],
          paths: ["src/zcl_order.clas.abap"],
          siblingWorkspaceId: "wt-2",
          siblingName: "wt-other",
          siblingBranch: "feat/other",
        },
      ],
      environment: "DEV",
    });
    expect(collisionText).toContain("пересечение с другой веткой");
    expect(collisionText).toContain("[CLAS ZCL_ORDER](sap://object/CLAS/ZCL_ORDER)");
    expect(collisionText).toContain("CHECK_STOCK");
    expect(collisionText).toContain("feat/other");

    const atcText = formatSapAgentActionMessage({
      kind: "atc_fix",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      findings: [{ rule: "SLIN_SEC", message: "Missing authority check", line: 55 }],
      environment: "DEV",
    });
    expect(atcText).toContain("[DEV] ATC [CLAS ZCL_ORDER](sap://object/CLAS/ZCL_ORDER)");
    expect(atcText).toContain("[SLIN_SEC] Missing authority check (строка 55)");
  });

  it("routes events accurately across immediate, errors_only, and draft modes", () => {
    const cleanConfirm: SapAgentActionEvent = {
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "p1",
      title: "ZCL_ORDER",
    };
    const errorConfirm: SapAgentActionEvent = {
      kind: "batch_confirmed",
      state: "partial_stopped",
      proposalId: "p1",
      title: "ZCL_ORDER",
    };
    const rejectEvent: SapAgentActionEvent = {
      kind: "batch_rejected",
      proposalId: "p1",
      title: "ZCL_ORDER",
    };

    expect(resolveSapActionRoute(cleanConfirm, "immediate")).toBe("send");
    expect(resolveSapActionRoute(cleanConfirm, "errors_only")).toBe("context_only");
    expect(resolveSapActionRoute(cleanConfirm, "draft")).toBe("draft");

    expect(resolveSapActionRoute(errorConfirm, "errors_only")).toBe("send");
    expect(resolveSapActionRoute(rejectEvent, "errors_only")).toBe("send");
  });

  it("deduplicates repeated events within window and allows retry after failure", () => {
    let clock = 1000;
    const dedup = createSapAgentEventDeduplicator({ windowMs: 2500, now: () => clock });
    const event: SapAgentActionEvent = {
      kind: "batch_rejected",
      proposalId: "p-dup",
      title: "ZCL_ORDER",
    };
    const key = deriveSapAgentActionEventKey(event, formatSapAgentActionMessage(event));

    expect(dedup.tryAcquire(key)).toBe(true);
    // In-flight duplicate blocked
    expect(dedup.tryAcquire(key)).toBe(false);
    // Failure releases lock immediately for retry
    dedup.complete(key, false);
    expect(dedup.tryAcquire(key)).toBe(true);
    // Success suppresses duplicates within window
    dedup.complete(key, true);
    clock += 1000;
    expect(dedup.tryAcquire(key)).toBe(false);
    // Expired window allows dispatch again
    clock += 2000;
    expect(dedup.tryAcquire(key)).toBe(true);
  });

  it("derives compact SapUiModelContext and debounces/deduplicates silent context sync", async () => {
    vi.useFakeTimers();
    const store = createSapStore();
    store.getState().setActiveWorkspace("wt:1");
    store.setState((state) => {
      const existing = state.byWorkspaceId["wt:1"]!;
      return {
        ...state,
        byWorkspaceId: {
          ...state.byWorkspaceId,
          "wt:1": {
            ...existing,
            workspace: {
              workspaceId: "wt:1",
              profile: { id: "prof-qas", label: "Test ERP", system: "QAS", client: "300" },
              transports: ["DEVK900111"],
            },
            activeSurface: "worktree",
            worktreeTab: "approvals",
          },
        },
      };
    });

    const ctxTable = deriveSapUiModelContext({
      workspaceId: "wt:1",
      threadId: "thread-1",
      slice: store.getState().byWorkspaceId["wt:1"],
      activeViewDescriptor: {
        kind: "table",
        viewKey: "table:VBAK",
        title: "VBAK",
        tableName: "VBAK",
      },
    });

    expect(ctxTable).toMatchObject({
      workspaceId: "wt:1",
      threadId: "thread-1",
      environment: "TEST",
      transport: "DEVK900111",
      activeSurface: "view",
      activeTable: { tableName: "VBAK" },
    });
    // Ensure no client/mandant or QAS leaks
    expect(JSON.stringify(ctxTable)).not.toContain("QAS");
    expect(JSON.stringify(ctxTable)).not.toContain("300");

    const synced: unknown[] = [];
    const synchronizer = createSapContextSynchronizer({
      debounceMs: 350,
      sync: (payload) => {
        synced.push(payload);
      },
    });

    synchronizer.schedule(ctxTable);
    synchronizer.schedule(ctxTable);
    await vi.advanceTimersByTimeAsync(200);
    expect(synced).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(synced).toHaveLength(1);

    // Scheduling identical context again does not re-sync
    synchronizer.schedule({ ...ctxTable! });
    await vi.advanceTimersByTimeAsync(500);
    expect(synced).toHaveLength(1);

    synchronizer.dispose();
  });

  it("handles worktree_collision_ownership formatting, error routing, and claimed -> released -> claimed deduplication", () => {
    const claimed: SapAgentActionEvent = {
      kind: "worktree_collision_ownership",
      transition: "claimed",
      severity: "error",
      reason: "batch_prepared",
      objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      ownerBatchId: "batch-1",
      ownerName: "Расчёт НДС",
      agentSignal: "  Объект ZCL_ORDER_PROCESSOR закреплён за другим тредом.  ",
      environment: "DEV",
    };
    const released: SapAgentActionEvent = {
      ...claimed,
      transition: "released",
      severity: "warning",
      reason: "cancelled",
      agentSignal: "Подготовленная публикация отменена, объект снова доступен.",
    };
    const claimedAgain: SapAgentActionEvent = {
      ...claimed,
      ownerBatchId: "batch-2",
    };

    expect(formatSapAgentActionMessage(claimed)).toBe(
      "Объект ZCL_ORDER_PROCESSOR закреплён за другим тредом.",
    );
    expect(
      formatSapAgentActionMessage({
        ...claimed,
        agentSignal: "   ",
      }),
    ).toContain("ZCL_ORDER_PROCESSOR занят подготовленной публикацией");
    expect(
      formatSapAgentActionMessage({
        ...released,
        agentSignal: "",
      }),
    ).toContain("снята");

    expect(resolveSapActionRoute(claimed, "errors_only")).toBe("send");
    expect(resolveSapActionRoute(released, "errors_only")).toBe("send");

    const dedup = createSapAgentEventDeduplicator({ windowMs: 2500, now: () => 1000 });
    const key1 = deriveSapAgentActionEventKey(claimed, formatSapAgentActionMessage(claimed));
    const key2 = deriveSapAgentActionEventKey(released, formatSapAgentActionMessage(released));
    const key3 = deriveSapAgentActionEventKey(
      claimedAgain,
      formatSapAgentActionMessage(claimedAgain),
    );

    expect(key1).not.toBe(key2);
    expect(key2).not.toBe(key3);
    expect(dedup.tryAcquire(key1)).toBe(true);
    dedup.complete(key1, true);
    // Exact duplicate of same WS event is suppressed
    expect(dedup.tryAcquire(key1)).toBe(false);
    // Subsequent released and next claimed batch both pass through
    expect(dedup.tryAcquire(key2)).toBe(true);
    dedup.complete(key2, true);
    expect(dedup.tryAcquire(key3)).toBe(true);
    dedup.complete(key3, true);
  });

  it("dispatchSapAgentActionViaNav prefers dispatchAgentAction and falls back cleanly", async () => {
    const dispatched: SapAgentActionEvent[] = [];
    const res1 = await dispatchSapAgentActionViaNav(
      {
        insertChatReference: () => {},
        dispatchAgentAction: (event) => {
          dispatched.push(event);
          return { status: "sent", text: "ok" };
        },
      },
      { kind: "unit_fix", objectType: "CLAS", objectName: "ZCL_X", markdown: "Fix tests" },
    );
    expect(res1.status).toBe("sent");
    expect(dispatched).toHaveLength(1);

    const inserted: string[] = [];
    const res2 = await dispatchSapAgentActionViaNav(
      {
        insertChatReference: (text) => inserted.push(text),
      },
      { kind: "unit_fix", objectType: "CLAS", objectName: "ZCL_X", markdown: "Fix tests" },
      "draft",
    );
    expect(res2.status).toBe("drafted");
    expect(inserted).toEqual(["Fix tests"]);
  });
});
