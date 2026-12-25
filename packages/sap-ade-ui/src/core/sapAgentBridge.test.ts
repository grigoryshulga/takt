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

  it("normalizes SAP landscape tags strictly to DEV / TEST / PRD (never QAS, PROD, or mandant)", () => {
    expect(normalizeSapLandscapeEnv("DEV")).toBe("DEV");
    expect(normalizeSapLandscapeEnv("QAS")).toBe("TEST");
    expect(normalizeSapLandscapeEnv("PRD")).toBe("PRD");
    expect(normalizeSapLandscapeEnv("PROD")).toBe("PRD");
    expect(normalizeSapLandscapeEnv({ system: "QAS", client: "300" })).toBe("TEST");
    expect(normalizeSapLandscapeEnv({ system: "PRD", client: "100" })).toBe("PRD");
    expect(normalizeSapLandscapeEnv({ system: "DEV", client: "800" })).toBe("DEV");
  });

  it("formats bug_report_decision via agentSignal and derives a deterministic dedup key", () => {
    const submittedEvent: SapAgentActionEvent = {
      kind: "bug_report_decision",
      reportId: "rep-42",
      status: "submitted",
      title: "Таймаут активации",
      issueIid: 74,
      issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
      agentSignal: "Разработчик отправил отчёт об ошибке (issue #74). Продолжай работу.",
      explicit: true,
    };
    expect(formatSapAgentActionMessage(submittedEvent)).toBe(
      "Разработчик отправил отчёт об ошибке (issue #74). Продолжай работу.",
    );
    expect(resolveSapActionRoute(submittedEvent, "draft")).toBe("send");
    expect(resolveSapActionRoute({ ...submittedEvent, explicit: false }, "errors_only")).toBe(
      "send",
    );
    const key1 = deriveSapAgentActionEventKey(submittedEvent, "text-a");
    const key2 = deriveSapAgentActionEventKey(submittedEvent, "text-b");
    expect(key1).toBe("bug_report_decision:rep-42:submitted:74");
    expect(key2).toBe(key1);

    const rejectedEvent: SapAgentActionEvent = {
      kind: "bug_report_decision",
      reportId: "rep-42",
      status: "rejected",
      reason: "Не актуально",
      agentSignal: "Разработчик отклонил отчёт об ошибке.",
      explicit: true,
    };
    expect(deriveSapAgentActionEventKey(rejectedEvent, "")).toBe(
      "bug_report_decision:rep-42:rejected:",
    );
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

    const failedPreflightEvent: SapAgentActionEvent = {
      kind: "batch_confirmed",
      state: "failed_preflight",
      proposalId: "p2",
      title: "Создание задачи",
      detail: "[OPERATION_UNSUPPORTED] Операция не поддерживается.",
      environment: "DEV",
    };
    expect(resolveSapActionRoute(failedPreflightEvent, "errors_only")).toBe("send");
    const preflightText = formatSapAgentActionMessage(failedPreflightEvent);
    expect(preflightText).toContain("[DEV] Ошибка проверки до записи в SAP:");
    expect(preflightText).toContain("[OPERATION_UNSUPPORTED]");
    expect(preflightText).not.toContain("Подтверждено в SAP");
    expect(preflightText).not.toContain("Загрузка остановлена (частично)");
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

  it("formats batch_confirmed and batch_rejected without $NEW_TRANSPORT, synthetic objects, or duplicate created-transport tails", () => {
    const batchWithPr = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "plan-7",
      displayRef: "PR#7",
      title: "Пакетная загрузка (3)",
      target: { type: "batch", name: "Пакетная загрузка" },
      transport: "$NEW_TRANSPORT",
      createdTransport: "DEVK900123",
      diffKind: "operation",
      environment: "DEV",
    });
    expect(batchWithPr).toBe(
      "[DEV] Подтверждено в SAP: [PR#7](sap://diff/plan-7?kind=operation) · запрос [DEVK900123](sap://transport/DEVK900123)",
    );
    expect(batchWithPr).not.toContain("$NEW_TRANSPORT");
    expect(batchWithPr).not.toContain("sap://object/BATCH/");
    expect(batchWithPr).not.toContain("создан запрос");

    const batchWithoutPr = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "plan-8",
      title: "Пакетная загрузка (2)",
      target: { type: "BATCH", name: "Пакетная загрузка" },
      transport: "$NEW_TRANSPORT",
      diffKind: "operation",
      environment: "DEV",
    });
    expect(batchWithoutPr).toBe(
      "[DEV] Подтверждено в SAP: [Публикация](sap://diff/plan-8?kind=operation)",
    );
    expect(batchWithoutPr).not.toContain("$NEW_TRANSPORT");
    expect(batchWithoutPr).not.toContain("запрос");

    const singleOperation = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "op-9",
      title: "Активация программы",
      target: { type: "operation", name: "op-9" },
      transport: "$TMP",
      diffKind: "operation",
      environment: "DEV",
    });
    expect(singleOperation).toBe(
      "[DEV] Подтверждено в SAP: [Активация программы](sap://diff/op-9?kind=operation)",
    );
    expect(singleOperation).not.toContain("sap://object/OPERATION/");
    expect(singleOperation).not.toContain("$TMP");

    const reviewConfirmed = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      proposalId: "rev-11",
      displayRef: "PR#11",
      title: "Обновление метода SAVE",
      target: { type: "CLAS", name: "ZCL_DEMO_SERVICE" },
      transport: "DEVK900123",
      diffKind: "review",
      environment: "DEV",
    });
    expect(reviewConfirmed).toBe(
      "[DEV] Подтверждено в SAP: [PR#11](sap://diff/rev-11?kind=review) · запрос [DEVK900123](sap://transport/DEVK900123)",
    );

    const reviewRejectedSentinel = formatSapAgentActionMessage({
      kind: "batch_rejected",
      proposalId: "rev-12",
      title: "Обновление метода SAVE",
      target: { type: "publish", name: "rev-12" },
      transport: "$NEW_TRANSPORT",
      diffKind: "publish",
      environment: "TEST",
    });
    expect(reviewRejectedSentinel).toBe(
      "[TEST] Отклонено без записи в SAP: [Обновление метода SAVE](sap://diff/rev-12?kind=publish)",
    );
    expect(reviewRejectedSentinel).not.toContain("sap://object/PUBLISH/");
    expect(reviewRejectedSentinel).not.toContain("$NEW_TRANSPORT");

    const reviewWithoutProposal = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      target: { type: "CLAS", name: "ZCL_DEMO_SERVICE" },
      transport: "$TMP",
      diffKind: "review",
      environment: "DEV",
    });
    expect(reviewWithoutProposal).toBe(
      "[DEV] Подтверждено в SAP: [CLAS ZCL_DEMO_SERVICE](sap://object/CLAS/ZCL_DEMO_SERVICE)",
    );

    const operationWithoutProposal = formatSapAgentActionMessage({
      kind: "batch_confirmed",
      state: "confirmed",
      target: { type: "CLAS", name: "ZCL_DEMO_SERVICE" },
      transport: "DEVK900123",
      diffKind: "operation",
      environment: "DEV",
    });
    expect(operationWithoutProposal).toBe(
      "[DEV] Подтверждено в SAP: Публикация · запрос [DEVK900123](sap://transport/DEVK900123)",
    );
    expect(operationWithoutProposal).not.toContain("ZCL_DEMO_SERVICE");
  });

  it("handles worktree_collision_ownership structured formatting, sanitization fallback, and 60s deduplication", () => {
    const hexBatchId = "a1b2c3d4".repeat(8);
    const claimed: SapAgentActionEvent = {
      kind: "worktree_collision_ownership",
      transition: "claimed",
      severity: "error",
      reason: "batch_prepared",
      objectKey: "CLASS:ZCL_DEMO_SERVICE",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_SERVICE",
      ownerWorkspaceId: "ws-owner",
      ownerBatchId: hexBatchId,
      ownerDisplayRef: "PR#3",
      ownerBranch: "feat/a",
      ownerWorktreePath: "/home/dev/worktrees/feat-a",
      agentSignal: `Батч ${hexBatchId} в /home/dev/worktrees/feat-a занял ZCL_DEMO_SERVICE`,
      environment: "DEV",
    };

    const claimedText = formatSapAgentActionMessage(claimed);
    expect(claimedText).toContain("[DEV]");
    expect(claimedText).toContain("[CLAS ZCL_DEMO_SERVICE](sap://object/CLAS/ZCL_DEMO_SERVICE)");
    expect(claimedText).toContain("PR#3");
    expect(claimedText).toContain("feat/a");
    expect(claimedText).not.toContain(hexBatchId);
    expect(claimedText).not.toContain("/home/dev/worktrees/feat-a");

    const claimedNoPrWindows = formatSapAgentActionMessage({
      ...claimed,
      ownerDisplayRef: undefined,
      ownerBranch: undefined,
      ownerName: undefined,
      ownerWorktreePath: "C:\\Users\\dev\\worktrees\\feat-win\\",
    });
    expect(claimedNoPrWindows).toContain("подготовленной публикацией");
    expect(claimedNoPrWindows).toContain("feat-win");
    expect(claimedNoPrWindows).not.toContain(hexBatchId);
    expect(claimedNoPrWindows).not.toContain("C:\\Users\\dev");

    const fallbackSanitized = formatSapAgentActionMessage({
      ...claimed,
      objectType: "BATCH",
      objectName: "ignored",
      agentSignal: `Объект занят батчем ${hexBatchId} (550e8400-e29b-41d4-a716-446655440000) в /home/dev/worktrees/feat-a и C:\\work\\wt-b`,
    });
    expect(fallbackSanitized).not.toContain(hexBatchId);
    expect(fallbackSanitized).not.toContain("550e8400-e29b-41d4-a716-446655440000");
    expect(fallbackSanitized).not.toContain("/home/dev/worktrees/feat-a");
    expect(fallbackSanitized).not.toContain("C:\\work\\wt-b");

    const released: SapAgentActionEvent = {
      ...claimed,
      transition: "released",
      severity: "warning",
      reason: "cancelled",
      agentSignal: "Подготовленная публикация отменена, объект снова доступен.",
    };
    const releasedText = formatSapAgentActionMessage(released);
    expect(releasedText).toContain("[DEV]");
    expect(releasedText).toContain("PR#3");
    expect(releasedText).toContain("снята");

    expect(resolveSapActionRoute(claimed, "errors_only")).toBe("send");
    expect(resolveSapActionRoute(released, "errors_only")).toBe("send");

    // Different reason and severity must produce the same dedup key
    const claimedDifferentReason: SapAgentActionEvent = {
      ...claimed,
      severity: "warning",
      reason: "published",
    };
    const key1 = deriveSapAgentActionEventKey(claimed, claimedText);
    const key1Same = deriveSapAgentActionEventKey(
      claimedDifferentReason,
      formatSapAgentActionMessage(claimedDifferentReason),
    );
    const key2 = deriveSapAgentActionEventKey(released, releasedText);
    const key3 = deriveSapAgentActionEventKey(
      { ...claimed, ownerWorkspaceId: "ws-owner-2", ownerBatchId: "batch-2" },
      claimedText,
    );

    expect(key1).toBe(key1Same);
    expect(key1).not.toBe(key2);
    expect(key2).not.toBe(key3);

    let clock = 1_000;
    const dedup = createSapAgentEventDeduplicator({ now: () => clock });
    expect(dedup.tryAcquire(key1)).toBe(true);
    dedup.complete(key1, true);
    // Still suppressed at 30s (within 60s collision window)
    clock += 30_000;
    expect(dedup.tryAcquire(key1)).toBe(false);
    // Allowed after 60s
    clock += 30_000;
    expect(dedup.tryAcquire(key1)).toBe(true);
    dedup.complete(key1, true);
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

  it("deduplicates sap_pr_checks_failed by (prId, commitId, sorted check names) across summary changes and 60s window", () => {
    const first: SapAgentActionEvent = {
      kind: "sap_pr_checks_failed",
      prId: "pr-148",
      prNumber: 148,
      commitId: "commit-abc",
      failedChecks: [{ name: "syntax_arch", summary: "Тип ZFOO неизвестен" }],
      explicit: true,
    };
    const sameCommitDifferentSummary: SapAgentActionEvent = {
      kind: "sap_pr_checks_failed",
      prId: "pr-148",
      prNumber: 148,
      commitId: "commit-abc",
      failedChecks: [
        { name: "SYNTAX_ARCH", summary: "Повторная проверка: ошибка синтаксиса" },
        { name: " syntax_arch ", summary: "Дублирующая запись" },
      ],
      explicit: true,
    };
    const nextCommit: SapAgentActionEvent = {
      kind: "sap_pr_checks_failed",
      prId: "pr-148",
      prNumber: 148,
      commitId: "commit-def",
      failedChecks: [{ name: "syntax_arch", summary: "Тип ZFOO неизвестен" }],
      explicit: true,
    };

    const key1 = deriveSapAgentActionEventKey(first, formatSapAgentActionMessage(first));
    const key1Empty = deriveSapAgentActionEventKey(first, "");
    const key2 = deriveSapAgentActionEventKey(
      sameCommitDifferentSummary,
      formatSapAgentActionMessage(sameCommitDifferentSummary),
    );
    const key3 = deriveSapAgentActionEventKey(nextCommit, formatSapAgentActionMessage(nextCommit));

    expect(key1).toBe("sap_pr_checks_failed:pr-148:commit-abc:syntax_arch");
    expect(key1Empty).toBe(key1);
    expect(key2).toBe(key1);
    expect(key3).toBe("sap_pr_checks_failed:pr-148:commit-def:syntax_arch");
    expect(key3).not.toBe(key1);

    let clock = 1_000;
    const dedup = createSapAgentEventDeduplicator({ now: () => clock });
    expect(dedup.tryAcquire(key1)).toBe(true);
    dedup.complete(key1, true);
    clock += 30_000;
    expect(dedup.tryAcquire(key2)).toBe(false);
    expect(dedup.tryAcquire(key3)).toBe(true);
    dedup.complete(key3, true);
    clock += 30_000;
    expect(dedup.tryAcquire(key1)).toBe(true);
    dedup.complete(key1, true);
  });

  it("formats sap_pr_state_changed needs_attention with errorCode and compact errorMessage (#292)", () => {
    const withPrefixAndDot = formatSapAgentActionMessage({
      kind: "sap_pr_state_changed",
      prId: "pr-42",
      prNumber: 42,
      state: "needs_attention",
      title: "Fix pricing",
      errorCode: "HTTP_409",
      errorMessage:
        "SAP REST request returned HTTP 409:\n  Include ZCL_PRICING===CM001, line 18:\n  Field LV_TOTAL is unknown.",
    });
    expect(withPrefixAndDot).toBe(
      "SAP [PR#42](sap://pr/42) «Fix pricing» требует внимания: HTTP_409 — Include ZCL_PRICING===CM001, line 18: Field LV_TOTAL is unknown.",
    );

    const truncated = formatSapAgentActionMessage({
      kind: "sap_pr_state_changed",
      prId: "pr-42",
      prNumber: 42,
      state: "needs_attention",
      title: "Fix pricing",
      errorCode: "HTTP_409",
      errorMessage: `Syntax error: ${"X".repeat(350)}`,
    });
    expect(truncated).toMatch(/HTTP_409 — Syntax error: X+…$/u);
    expect(truncated.endsWith("….")).toBe(false);
    expect((truncated.split("HTTP_409 — ")[1] ?? "").length).toBeLessThanOrEqual(320);

    const sameAsCode = formatSapAgentActionMessage({
      kind: "sap_pr_state_changed",
      prId: "pr-42",
      prNumber: 42,
      state: "needs_attention",
      title: "Fix pricing",
      errorCode: "HTTP_409",
      errorMessage: "HTTP_409",
    });
    expect(sameAsCode).toBe("SAP [PR#42](sap://pr/42) «Fix pricing» требует внимания: HTTP_409.");

    const onlyCode = formatSapAgentActionMessage({
      kind: "sap_pr_state_changed",
      prId: "pr-42",
      prNumber: 42,
      state: "needs_attention",
      errorCode: "HTTP_409",
    });
    expect(onlyCode).toBe("SAP [PR#42](sap://pr/42) требует внимания: HTTP_409.");
  });

  it("suppresses sap_pr_state_changed closed message when actorKind is 'agent' (#294)", () => {
    expect(
      formatSapAgentActionMessage({
        kind: "sap_pr_state_changed",
        prId: "pr-101",
        prNumber: 101,
        state: "closed",
        actorKind: "agent",
        title: "Self-closed PR",
      }),
    ).toBe("");

    expect(
      formatSapAgentActionMessage({
        kind: "sap_pr_state_changed",
        prId: "pr-102",
        prNumber: 102,
        state: "closed",
        actorKind: "user",
        title: "User closed PR",
        reason: "Not needed",
      }),
    ).toBe("SAP [PR#102](sap://pr/102) «User closed PR» закрыт без публикации: Not needed.");

    expect(
      formatSapAgentActionMessage({
        kind: "sap_pr_state_changed",
        prId: "pr-103",
        prNumber: 103,
        state: "closed",
        title: "Legacy closed PR",
      }),
    ).toBe("SAP [PR#103](sap://pr/103) «Legacy closed PR» закрыт без публикации.");
  });
});
