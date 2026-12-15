// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates SAP notification presenter and WS Zero Human Proxying without booting host toast/settings/audio subsystems.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useSapStore } from "@sap-ade/ui";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { toastAddMock, toastCloseMock, playSoundMock, setBadgeMock, getSettingsMock } = vi.hoisted(
  () => ({
    toastAddMock: vi.fn((_options: unknown) => "toast-sap-1"),
    toastCloseMock: vi.fn(),
    playSoundMock: vi.fn(),
    setBadgeMock: vi.fn(),
    getSettingsMock: vi.fn(() => ({
      notificationMode: "desktop-sound" as const,
      inAppNotificationsEnabled: true,
    })),
  }),
);

vi.mock("../components/ui/toast", () => ({
  toastManager: {
    add: toastAddMock,
    close: toastCloseMock,
  },
}));

vi.mock("../hooks/useSettings", () => ({
  getClientSettings: getSettingsMock,
  subscribeClientSettings: vi.fn(() => () => {}),
}));

vi.mock("../threadNotifications", () => ({
  hasDesktopNotifications: (mode: string) => mode.includes("desktop"),
  hasNotificationSound: (mode: string) => mode.includes("sound"),
  playNotificationSound: playSoundMock,
  setNotificationBadge: setBadgeMock,
}));

import { useComposerDraftStore } from "../composerDraftStore";
import { useRightPanelStore } from "../rightPanelStore";
import { notifySap } from "../sapAde";
import { environmentSummaries } from "../state/presentation";
import { environmentThreadShells } from "../state/threads";
import {
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
  type SapBindingsWsLike,
} from "./sapBindingsStore";
import { resetSapAgentDeduplicator } from "./sapChatBridge";
import {
  createSapNotificationPresenter,
  startSapNotificationsWithAdapter,
} from "./sapNotifications";

describe("createSapNotificationPresenter", () => {
  const envId = EnvironmentId.make("env-notif");
  const threadId = ThreadId.make("thread-bg");
  const otherThreadId = ThreadId.make("thread-active");
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origNotification = globalThis.Notification;

  let activeParams: { environmentId?: EnvironmentId; threadId?: ThreadId } = {
    environmentId: envId,
    threadId: otherThreadId,
  };
  const navigateMock = vi.fn(async () => {});
  const router = {
    state: {
      get matches() {
        return [{ params: activeParams }];
      },
    },
    navigate: navigateMock,
  } as unknown as AnyRouter;

  const registry = {
    get: vi.fn(() => [{ id: threadId, worktreePath: "/worktrees/sap-bg" }]),
  } as unknown as AtomRegistry.AtomRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    activeParams = { environmentId: envId, threadId: otherThreadId };
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "document", { value: origDocument, configurable: true });
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, "Notification", {
      value: origNotification,
      configurable: true,
    });
  });

  it("shows in-app toast with 'Открыть публикацию' action for focused background thread", () => {
    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });

    const presenter = createSapNotificationPresenter(registry, router);
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Публикация",
      body: "Ожидает публикации метод ZCL_ORDER->CHECK",
      tone: "warning",
    });

    expect(toastAddMock).toHaveBeenCalledTimes(1);
    const callArg = toastAddMock.mock.calls[0]?.[0] as unknown as {
      title: string;
      description: string;
      actionProps: { children: string; onClick: () => void };
    };
    expect(callArg.title).toContain("Публикация");
    expect(callArg.actionProps.children).toBe("Открыть публикацию");

    callArg.actionProps.onClick();
    expect(toastCloseMock).toHaveBeenCalledWith("toast-sap-1");
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId },
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap",
    );
    expect(useSapStore.getState().byWorkspaceId["ws-bg"]?.worktreeTab).toBe("pending");
  });

  it("suppresses toast when SapRightPanel for that workspace is already open on the active thread", () => {
    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });
    activeParams = { environmentId: envId, threadId };
    useRightPanelStore.getState().open(scopeThreadRef(envId, threadId), "sap");

    const presenter = createSapNotificationPresenter(registry, router);
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE",
      body: "Обновление",
      tone: "info",
    });

    expect(toastAddMock).not.toHaveBeenCalled();
  });

  it("does NOT suppress approval toast when SapRightPanel is open on another tab (e.g. repository or worktree/objects)", () => {
    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });
    activeParams = { environmentId: envId, threadId };
    useRightPanelStore.getState().open(scopeThreadRef(envId, threadId), "sap");
    useSapStore.getState().setActiveWorkspace("ws-bg");
    useSapStore.getState().navigateWorktreeTab("ws-bg", "objects");

    const presenter = createSapNotificationPresenter(registry, router);
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Требуется подтверждение",
      body: "S4D/100: ожидает подтверждений: 1",
      tone: "warning",
      kind: "approval",
    });
    expect(toastAddMock).toHaveBeenCalledTimes(1);

    useSapStore.getState().navigateRepository("ws-bg");
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Требуется подтверждение",
      body: "S4D/100: ожидает подтверждений: 2",
      tone: "warning",
      kind: "approval",
    });
    expect(toastAddMock).toHaveBeenCalledTimes(2);

    // Suppress only when actively viewing Approvals tab for that workspace
    useSapStore.getState().navigateWorktreeTab("ws-bg", "approvals");
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Требуется подтверждение",
      body: "S4D/100: ожидает подтверждений: 3",
      tone: "warning",
      kind: "approval",
    });
    expect(toastAddMock).toHaveBeenCalledTimes(2);
  });

  it("fires OS Notification, plays sound, and updates badge when window is unfocused", () => {
    const focusMock = vi.fn();
    const createdNotifications: Array<{
      title: string;
      options: NotificationOptions;
      close: ReturnType<typeof vi.fn>;
      onclick: (() => void) | null;
    }> = [];

    class FakeNotification {
      static permission: NotificationPermission = "granted";
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options: NotificationOptions = {}) {
        const entry = {
          title,
          options,
          close: this.close,
          get onclick() {
            return null;
          },
          set onclick(_v) {},
        };
        Object.defineProperty(entry, "onclick", {
          get: () => this.onclick,
          set: (fn) => {
            this.onclick = fn;
          },
        });
        createdNotifications.push(entry);
      }
    }

    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "hidden", hasFocus: () => false },
      configurable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: { focus: focusMock },
      configurable: true,
    });
    Object.defineProperty(globalThis, "Notification", {
      value: FakeNotification,
      configurable: true,
    });

    const presenter = createSapNotificationPresenter(registry, router);
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Требуется подтверждение",
      body: "S4D/100: 1 подтверждение",
      tone: "warning",
    });

    expect(toastAddMock).not.toHaveBeenCalled();
    expect(playSoundMock).toHaveBeenCalledTimes(1);
    expect(createdNotifications).toHaveLength(1);
    expect(createdNotifications[0]?.options.tag).toBe(`sap-ade:${envId}:ws-bg`);
    expect(setBadgeMock).toHaveBeenCalledWith(1);

    createdNotifications[0]?.onclick?.();
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(setBadgeMock).toHaveBeenLastCalledWith(0);
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId },
    });
    expect(useSapStore.getState().byWorkspaceId["ws-bg"]?.worktreeTab).toBe("pending");
  });

  it("Issue #41: suppresses focused info, success, and non-approval warning toasts while keeping error and approval warning toasts", () => {
    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });

    const presenter = createSapNotificationPresenter(registry, router);
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE",
      body: "Информационное событие",
      tone: "info",
    });
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE · Публикация",
      body: "Публикация завершена",
      tone: "success",
      kind: "approval",
    });
    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE",
      body: "Общее предупреждение",
      tone: "warning",
      kind: "general",
    });
    expect(toastAddMock).not.toHaveBeenCalled();

    presenter.present({
      environmentId: envId,
      workspaceId: "ws-bg",
      worktreePath: "/worktrees/sap-bg",
      title: "SAP ADE",
      body: "Ошибка активации в SAP",
      tone: "error",
      kind: "general",
    });
    expect(toastAddMock).toHaveBeenCalledTimes(1);
    expect(toastAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "SAP ADE",
        description: "Ошибка активации в SAP",
        type: "error",
      }),
    );
  });
});

describe("notifySap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("suppresses info, success, warning, and omitted tones and emits toast ONLY for error", () => {
    notifySap({ title: "Info", body: "ignored", tone: "info" });
    notifySap({ title: "Success", body: "ignored", tone: "success" });
    notifySap({ title: "Warning", body: "ignored", tone: "warning" });
    notifySap({ title: "Default", body: "ignored" });
    expect(toastAddMock).not.toHaveBeenCalled();

    notifySap({ title: "Действие не выполнено", body: "SAP 500", tone: "error" });
    expect(toastAddMock).toHaveBeenCalledTimes(1);
    expect(toastAddMock).toHaveBeenCalledWith({
      title: "Действие не выполнено",
      description: "SAP 500",
      type: "error",
    });
  });
});

describe("startSapNotificationsWithAdapter (Zero Human Proxying for sap.collision.ownershipChanged)", () => {
  const envId = EnvironmentId.make("env-zhp");
  const siblingThreadId = ThreadId.make("thread-sibling");
  const fallbackThreadId = ThreadId.make("thread-fallback");
  const archivedThreadId = ThreadId.make("thread-archived");
  const origWindow = globalThis.window;

  class FakeBindingsWs implements SapBindingsWsLike {
    static instances: FakeBindingsWs[] = [];
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    close = vi.fn();

    constructor(readonly url: string) {
      FakeBindingsWs.instances.push(this);
    }

    emit(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
    FakeBindingsWs.instances = [];
    resetSapBindingsStoreForTests();
    resetSapAgentDeduplicator();
    useComposerDraftStore.getState().clearComposerContent(scopeThreadRef(envId, siblingThreadId));
    useComposerDraftStore.getState().clearComposerContent(scopeThreadRef(envId, fallbackThreadId));
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
  });

  afterEach(() => {
    resetSapBindingsStoreForTests();
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
  });

  it("delivers claimed and released ownership signals to sibling thread via targetThreadId and workspaceId fallback without composer drafts, even when notifications are off", async () => {
    getSettingsMock.mockReturnValue({
      notificationMode: "off" as unknown as "desktop-sound",
      inAppNotificationsEnabled: false,
    });

    setSapBindingsStoreDepsForTests({
      createWebSocket: (url) => new FakeBindingsWs(url),
      fetch: (async () =>
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              "/worktrees/fallback": {
                workspaceId: "ws-fallback",
                worktreePath: "/worktrees/fallback",
                profileId: "prof-dev",
                profileLabel: "DEV",
                systemId: "DEV",
                client: "100",
                environmentTone: "DEV",
                pendingApprovals: 0,
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    });

    const threads = [
      {
        id: siblingThreadId,
        worktreePath: "/worktrees/sibling",
        status: "idle",
        runtimeMode: "full-access",
        interactionMode: "default",
        archivedAt: null,
      },
      {
        id: fallbackThreadId,
        worktreePath: "/worktrees/fallback",
        status: "running",
        runtimeMode: "full-access",
        interactionMode: "default",
        archivedAt: null,
      },
      {
        id: archivedThreadId,
        worktreePath: "/worktrees/archived",
        status: "idle",
        runtimeMode: "full-access",
        interactionMode: "default",
        archivedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const envIdsAtom = environmentSummaries.environmentIdsAtom;
    const threadsAtom = environmentThreadShells.environmentThreadsAtom(envId);
    const registry = {
      get: vi.fn((atom: unknown) => {
        if (atom === envIdsAtom) return [envId];
        if (atom === threadsAtom) return threads;
        return [];
      }),
      subscribe: vi.fn(() => () => {}),
    } as unknown as AtomRegistry.AtomRegistry;

    const router = {
      state: { matches: [] },
      navigate: vi.fn(async () => {}),
    } as unknown as AnyRouter;

    const sendTurn = vi.fn(async (_args: unknown) => ({ _tag: "Success" as const }));
    const stop = startSapNotificationsWithAdapter(registry, router, {
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://localhost:3000" }),
      isEnabled: () => true,
      subscribeEnabled: () => () => {},
      sendTurn,
    });

    // Wait for async WS connect + bindings summary hydration
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const ws = FakeBindingsWs.instances[0];
    expect(ws).toBeDefined();

    // 1. Claimed event routed via targetThreadId
    ws!.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "claimed",
        severity: "error",
        reason: "batch_prepared",
        workspaceId: "ws-sibling",
        targetThreadId: siblingThreadId,
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        ownerThreadId: "thread-owner",
        ownerBatchId: "batch-1",
        ownerName: "Расчёт НДС",
        agentSignal: "CLAS ZCL_ORDER_PROCESSOR занят подготовленной публикацией.",
      },
      timestamp: 100,
    });

    // 2. Released event (published) routed via workspaceId fallback
    ws!.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "released",
        severity: "none",
        reason: "published",
        workspaceId: "ws-fallback",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        ownerBatchId: "batch-1",
        agentSignal: "Блокировка CLAS ZCL_ORDER_PROCESSOR снята после публикации.",
      },
      timestamp: 101,
    });

    // 3. Archived thread must be skipped
    ws!.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "released",
        severity: "warning",
        reason: "cancelled",
        workspaceId: "ws-archived",
        targetThreadId: archivedThreadId,
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        agentSignal: "Не должно доставляться в архивный тред.",
      },
      timestamp: 102,
    });

    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(sendTurn).toHaveBeenCalledTimes(2);
    expect(sendTurn.mock.calls[0]?.[0]).toMatchObject({
      environmentId: envId,
      input: {
        threadId: siblingThreadId,
        message: {
          text: expect.stringContaining(
            "[CLAS ZCL_ORDER_PROCESSOR](sap://object/CLAS/ZCL_ORDER_PROCESSOR)",
          ),
        },
      },
    });
    expect(sendTurn.mock.calls[1]?.[0]).toMatchObject({
      environmentId: envId,
      input: {
        threadId: fallbackThreadId,
        message: {
          text: expect.stringContaining(
            "[CLAS ZCL_ORDER_PROCESSOR](sap://object/CLAS/ZCL_ORDER_PROCESSOR)",
          ),
        },
      },
    });
    expect(sendTurn.mock.calls[1]?.[0]).toMatchObject({
      input: {
        message: {
          text: expect.stringContaining("снята"),
        },
      },
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(envId, siblingThreadId))
        ?.prompt ?? "",
    ).toBe("");
    expect(
      useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(envId, fallbackThreadId))
        ?.prompt ?? "",
    ).toBe("");

    stop();
  });

  it("deduplicates collision alerts across different reasons and across two tabs sharing localStorage, forwarding ownerDisplayRef", async () => {
    const storageData = new Map<string, string>();
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => (storageData.has(key) ? storageData.get(key)! : null),
        setItem: (key: string, value: string) => {
          storageData.set(key, String(value));
        },
        removeItem: (key: string) => {
          storageData.delete(key);
        },
        clear: () => {
          storageData.clear();
        },
        key: (index: number) => [...storageData.keys()][index] ?? null,
        get length() {
          return storageData.size;
        },
      },
    });

    try {
      setSapBindingsStoreDepsForTests({
        createWebSocket: (url) => new FakeBindingsWs(url),
        fetch: (async () =>
          new Response(JSON.stringify({ ok: true, data: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
      });

      const threads = [
        {
          id: siblingThreadId,
          worktreePath: "/worktrees/sibling",
          status: "idle",
          runtimeMode: "full-access",
          interactionMode: "default",
          archivedAt: null,
        },
      ];
      const envIdsAtom = environmentSummaries.environmentIdsAtom;
      const threadsAtom = environmentThreadShells.environmentThreadsAtom(envId);
      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === envIdsAtom) return [envId];
          if (atom === threadsAtom) return threads;
          return [];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;
      const router = {
        state: { matches: [] },
        navigate: vi.fn(async () => {}),
      } as unknown as AnyRouter;

      const sendTurn = vi.fn(async (_args: unknown) => ({ _tag: "Success" as const }));
      const adapter = {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://localhost:3000" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
        sendTurn,
      };

      // Tab 1 receives two events with different reasons for the same ownership transition
      const stop1 = startSapNotificationsWithAdapter(registry, router, adapter);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      const ws1 = FakeBindingsWs.instances[0]!;

      const hexBatch = "f0e1d2c3".repeat(8);
      const basePayload = {
        transition: "claimed",
        severity: "error",
        reason: "batch_prepared",
        workspaceId: "ws-sibling",
        targetThreadId: siblingThreadId,
        objectKey: "CLASS:ZCL_DEMO_SERVICE",
        objectType: "CLAS",
        objectName: "ZCL_DEMO_SERVICE",
        ownerWorkspaceId: "ws-owner",
        ownerBatchId: hexBatch,
        ownerDisplayRef: "PR#12",
        ownerBranch: "feat/demo",
        ownerWorktreePath: "/home/dev/worktrees/feat-demo",
        agentSignal: `Батч ${hexBatch} в /home/dev/worktrees/feat-demo`,
      };

      ws1.emit({
        type: "event",
        topic: "sap.collision.ownershipChanged",
        payload: basePayload,
        timestamp: 200,
      });
      ws1.emit({
        type: "event",
        topic: "sap.collision.ownershipChanged",
        payload: { ...basePayload, reason: "published", severity: "warning" },
        timestamp: 201,
      });

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(sendTurn).toHaveBeenCalledTimes(1);
      const firstCall = sendTurn.mock.calls[0]?.[0] as
        | { input: { message: { text: string } } }
        | undefined;
      const sentText = firstCall?.input.message.text ?? "";
      expect(sentText).toContain("PR#12");
      expect(sentText).toContain("feat/demo");
      expect(sentText).not.toContain(hexBatch);
      expect(sentText).not.toContain("/home/dev/worktrees/feat-demo");

      // Simulate a second tab (fresh in-memory deduplicator + second startSapNotificationsWithAdapter)
      resetSapAgentDeduplicator();
      const stop2 = startSapNotificationsWithAdapter(registry, router, adapter);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();

      ws1.emit({
        type: "event",
        topic: "sap.collision.ownershipChanged",
        payload: basePayload,
        timestamp: 202,
      });

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(sendTurn).toHaveBeenCalledTimes(1);

      stop2();
      stop1();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });
});
