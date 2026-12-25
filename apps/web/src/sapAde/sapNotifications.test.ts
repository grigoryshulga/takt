// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates SAP notification presenter and WS Zero Human Proxying without booting host toast/settings/audio subsystems.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SapBindingsWsLike } from "./sapBindingsStore";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const toastAddMock = vi.fn((_options: unknown) => "toast-sap-1");
const toastCloseMock = vi.fn();
const playSoundMock = vi.fn();
const setBadgeMock = vi.fn();
const getSettingsMock = vi.fn(() => ({
  notificationMode: "desktop-sound" as const,
  inAppNotificationsEnabled: true,
}));

let useSapBugReportStore: typeof import("@sap-ade/ui/bug-report-store").useSapBugReportStore;
let sapPrStoreKey: typeof import("@sap-ade/ui/store").sapPrStoreKey;
let useSapStore: typeof import("@sap-ade/ui/store").useSapStore;
let useComposerDraftStore: typeof import("../composerDraftStore").useComposerDraftStore;
let useRightPanelStore: typeof import("../rightPanelStore").useRightPanelStore;
let notifySap: typeof import("./sapRuntime").notifySap;
let environmentSummaries: typeof import("../state/presentation").environmentSummaries;
let environmentThreadShells: typeof import("../state/threads").environmentThreadShells;
let resetSapBindingsStoreForTests: typeof import("./sapBindingsStore").resetSapBindingsStoreForTests;
let setSapBindingsStoreDepsForTests: typeof import("./sapBindingsStore").setSapBindingsStoreDepsForTests;
let resetSapAgentDeduplicator: typeof import("./sapChatBridge").resetSapAgentDeduplicator;
let dispatchSapActionToAgent: typeof import("./sapChatBridge").dispatchSapActionToAgent;
let createSapNotificationPresenter: typeof import("./sapNotifications").createSapNotificationPresenter;
let SAP_HYDRATE_JOBS_LIST_LIMIT: typeof import("./sapNotifications").SAP_HYDRATE_JOBS_LIST_LIMIT;
let SAP_HYDRATE_PR_LIST_LIMIT: typeof import("./sapNotifications").SAP_HYDRATE_PR_LIST_LIMIT;
let startSapNotificationsWithAdapter: typeof import("./sapNotifications").startSapNotificationsWithAdapter;

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Cold module reload after vi.resetModules() exceeds 15s hookTimeout on 2-vCPU CI runners (#289).
beforeAll(async () => {
  vi.resetModules();
  vi.doMock("../components/ui/toast", () => ({
    toastManager: {
      add: toastAddMock,
      close: toastCloseMock,
    },
  }));
  vi.doMock("../hooks/useSettings", () => ({
    getClientSettings: getSettingsMock,
    subscribeClientSettings: vi.fn(() => () => {}),
  }));
  vi.doMock("../threadNotifications", () => ({
    hasDesktopNotifications: (mode: string) => mode.includes("desktop"),
    hasNotificationSound: (mode: string) => mode.includes("sound"),
    playNotificationSound: playSoundMock,
    setNotificationBadge: setBadgeMock,
  }));

  [
    { useSapBugReportStore },
    { sapPrStoreKey, useSapStore },
    { useComposerDraftStore },
    { useRightPanelStore },
    { notifySap },
    { environmentSummaries },
    { environmentThreadShells },
    { resetSapBindingsStoreForTests, setSapBindingsStoreDepsForTests },
    { resetSapAgentDeduplicator, dispatchSapActionToAgent },
    {
      createSapNotificationPresenter,
      SAP_HYDRATE_JOBS_LIST_LIMIT,
      SAP_HYDRATE_PR_LIST_LIMIT,
      startSapNotificationsWithAdapter,
    },
  ] = await Promise.all([
    import("@sap-ade/ui/bug-report-store"),
    import("@sap-ade/ui/store"),
    import("../composerDraftStore"),
    import("../rightPanelStore"),
    import("./sapRuntime"),
    import("../state/presentation"),
    import("../state/threads"),
    import("./sapBindingsStore"),
    import("./sapChatBridge"),
    import("./sapNotifications"),
  ]);
}, 60_000);

afterAll(() => {
  vi.doUnmock("../components/ui/toast");
  vi.doUnmock("../hooks/useSettings");
  vi.doUnmock("../threadNotifications");
  vi.resetModules();
});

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
    getSettingsMock.mockReturnValue({
      notificationMode: "desktop-sound" as const,
      inAppNotificationsEnabled: true,
    });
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
      to: "/pull-requests",
      search: {
        involvement: "all",
        state: "open",
        host: "sap-pr.local",
      },
    });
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

    // Suppress only when actively viewing native Pull Requests list
    const prRouteRouter = {
      ...router,
      state: { ...router.state, location: { pathname: "/pull-requests" } },
    } as unknown as typeof router;
    const prPresenter = createSapNotificationPresenter(registry, prRouteRouter);
    prPresenter.present({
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
      to: "/pull-requests",
      search: {
        involvement: "all",
        state: "open",
        host: "sap-pr.local",
      },
    });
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

describe("startSapNotificationsWithAdapter (UI-only notifications; server owns agent wakes)", () => {
  const envId = EnvironmentId.make("env-zhp");
  const siblingThreadId = ThreadId.make("thread-sibling");
  const fallbackThreadId = ThreadId.make("thread-fallback");
  const archivedThreadId = ThreadId.make("thread-archived");
  const origDocument = globalThis.document;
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
    Object.defineProperty(globalThis, "document", { value: origDocument, configurable: true });
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
  });

  it("does not inject chat turns or composer drafts for sap.collision.ownershipChanged background WS events", async () => {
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

    const stop = startSapNotificationsWithAdapter(registry, router, {
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://localhost:3000" }),
      isEnabled: () => true,
      subscribeEnabled: () => () => {},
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

  it("ignores repeated sap.collision.ownershipChanged events across tabs without browser chat injection", async () => {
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

      const adapter = {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://localhost:3000" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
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
      expect(
        useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(envId, siblingThreadId))
          ?.prompt ?? "",
      ).toBe("");

      stop2();
      stop1();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it("handles sap.bugReport.pending/submitted/updated: updates store and shows toast without browser background chat injection", async () => {
    resetSapBindingsStoreForTests();
    resetSapAgentDeduplicator();
    useSapBugReportStore.setState({ byEnvironmentId: {} });
    toastAddMock.mockClear();
    toastCloseMock.mockClear();
    getSettingsMock.mockReturnValue({
      notificationMode: "desktop-sound",
      inAppNotificationsEnabled: true,
    });

    const envId = EnvironmentId.make("env-bug-report");
    const targetThreadId = ThreadId.make("thread-bug-1");
    const otherThreadId = ThreadId.make("thread-other");
    const bugNavigateMock = vi.fn(async () => {});
    const bugRouter = {
      state: {
        matches: [{ params: { environmentId: envId, threadId: otherThreadId } }],
      },
      navigate: bugNavigateMock,
    } as unknown as AnyRouter;

    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });
    const openSpy = vi.fn();
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        open: openSpy,
        focus: vi.fn(),
      },
      configurable: true,
    });

    const memoryStorage = new Map<string, string>();
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => memoryStorage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          memoryStorage.set(key, String(value));
        },
        removeItem: (key: string) => {
          memoryStorage.delete(key);
        },
        key: (index: number) => [...memoryStorage.keys()][index] ?? null,
        get length() {
          return memoryStorage.size;
        },
      },
    });

    try {
      const wsInstances: FakeBindingsWs[] = [];
      setSapBindingsStoreDepsForTests({
        fetch: async () =>
          new Response(JSON.stringify({ ok: true, data: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        createWebSocket: (url) => {
          const ws = new FakeBindingsWs(url);
          wsInstances.push(ws);
          return ws;
        },
      });

      const sendTurn = vi.fn(async (_args: unknown) => ({ _tag: "Success" as const }));
      const fetchBugReports = vi.fn(async () => ({
        reports: [],
        pendingCount: 0,
        config: {
          mode: "auto" as const,
          gitlabHost: "gitlab.example.com",
          gitlabProject: "team/takt",
        },
      }));

      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === environmentSummaries.environmentIdsAtom) return [envId];
          return [
            {
              id: targetThreadId,
              worktreePath: "/worktrees/bug-wt",
              archivedAt: null,
              status: "idle",
              runtimeMode: "approval-required",
              interactionMode: "default",
            },
          ];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;

      const adapter = {
        readConnection: () => ({
          environmentId: envId,
          httpBaseUrl: "http://127.0.0.1:3773",
        }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
        fetchBugReports,
      };

      const stop = startSapNotificationsWithAdapter(registry, bugRouter, adapter);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();

      expect(fetchBugReports).toHaveBeenCalledTimes(1);
      expect(useSapBugReportStore.getState().byEnvironmentId[envId]?.config).toEqual({
        mode: "auto",
        gitlabHost: "gitlab.example.com",
        gitlabProject: "team/takt",
      });

      const ws = wsInstances[0]!;
      // 1. Auto-mode submitted event -> store + floating toast with issue link & Settings button
      ws.emit({
        type: "event",
        topic: "sap.bugReport.submitted",
        payload: {
          reportId: "rep-auto-74",
          status: "submitted",
          mode: "auto",
          threadId: targetThreadId,
          workspaceId: "ws-bug",
          title: "Таймаут активации класса",
          component: "sidecar",
          severity: "high",
          issueIid: 74,
          issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
          metadata: {
            taktVersion: "1.2.6",
            sidecarVersion: "1.2.6",
            os: "Linux x86_64",
            environment: "DEV",
          },
        },
        timestamp: 300,
      });

      expect(
        useSapBugReportStore.getState().byEnvironmentId[envId]?.reportsById["rep-auto-74"]?.status,
      ).toBe("submitted");
      expect(toastAddMock).toHaveBeenCalledTimes(1);
      const autoToast = toastAddMock.mock.calls[0]?.[0] as unknown as {
        type: string;
        title: string;
        description: string;
        actionProps: { children: string; onClick: () => void };
        data: {
          actionLayout: string;
          secondaryActionProps: { children: string; onClick: () => void };
        };
      };
      expect(autoToast.type).toBe("success");
      expect(autoToast.title).toBe("Отчёт об ошибке отправлен автоматически");
      expect(autoToast.description).toBe("Локальный шлюз, Таймаут активации класса");
      expect(autoToast.data.secondaryActionProps.children).toBe("takt #74 ↗");
      expect(autoToast.data.actionLayout).toBe("stacked-end");
      expect(autoToast.actionProps.children).toBe("Настройки");

      autoToast.data.secondaryActionProps.onClick();
      expect(openSpy).toHaveBeenCalledWith(
        "https://gitlab.example.com/team/takt/-/issues/74",
        "_blank",
        "noopener,noreferrer",
      );
      autoToast.actionProps.onClick();
      expect(bugNavigateMock).toHaveBeenCalledWith({ to: "/settings/sap/reporting" });

      // 2. Updated event with agentSignal -> Zero Human Proxying without duplicate delivery
      const updatedPayload = {
        reportId: "rep-consent-75",
        status: "submitted",
        mode: "consent",
        threadId: targetThreadId,
        workspaceId: "ws-bug",
        title: "Ошибка preflight",
        issueIid: 75,
        issueUrl: "https://gitlab.example.com/team/takt/-/issues/75",
        agentSignal: "Разработчик подтвердил и отправил отчёт #75.",
        metadata: { taktVersion: "1.2.6", sidecarVersion: "1.2.6", os: "Linux x86_64" },
      };
      ws.emit({
        type: "event",
        topic: "sap.bugReport.updated",
        payload: updatedPayload,
        timestamp: 301,
      });
      ws.emit({
        type: "event",
        topic: "sap.bugReport.updated",
        payload: updatedPayload,
        timestamp: 302,
      });

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(useSapBugReportStore.getState().byEnvironmentId[envId]).toBeDefined();

      // 3. Pending event in consent mode while viewing another thread -> notification toast
      toastAddMock.mockClear();
      ws.emit({
        type: "event",
        topic: "sap.bugReport.pending",
        payload: {
          reportId: "rep-consent-76",
          status: "pending_consent",
          mode: "consent",
          threadId: targetThreadId,
          workspaceId: "ws-bug",
          title: "Сбой публикации батча",
          component: "publish",
          severity: "high",
          metadata: { taktVersion: "1.2.6", sidecarVersion: "1.2.6", os: "Linux x86_64" },
        },
        timestamp: 303,
      });
      expect(useSapBugReportStore.getState().byEnvironmentId[envId]?.pendingCount).toBe(1);
      expect(toastAddMock).toHaveBeenCalledTimes(1);
      const pendingToast = toastAddMock.mock.calls[0]?.[0] as unknown as { title: string };
      expect(pendingToast.title).toBe("Отчёт об ошибке SAP ADE");
      expect(pendingToast.title).not.toContain("·");

      // 4. Shared dedup between WS sap.bugReport.updated and RPC-side dispatchSapActionToAgent
      sendTurn.mockClear();
      const sharedUpdatedAt = "2026-12-20T11:00:00.000Z";
      ws.emit({
        type: "event",
        topic: "sap.bugReport.updated",
        payload: {
          reportId: "rep-dedup-ws-rpc",
          status: "failed",
          mode: "consent",
          threadId: targetThreadId,
          workspaceId: "ws-bug",
          error: "not configured",
          updatedAt: sharedUpdatedAt,
          agentSignal: "Не удалось отправить отчёт rep-dedup-ws-rpc.",
          metadata: { taktVersion: "1.4.0", sidecarVersion: "1.4.0", os: "Linux x86_64" },
        },
        timestamp: 304,
      });
      await dispatchSapActionToAgent(
        scopeThreadRef(envId, targetThreadId),
        {
          kind: "bug_report_decision",
          reportId: "rep-dedup-ws-rpc",
          status: "failed",
          error: "not configured",
          updatedAt: sharedUpdatedAt,
          agentSignal: "Не удалось отправить отчёт rep-dedup-ws-rpc.",
          explicit: true,
        },
        {
          threadShell: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            status: "idle",
          },
          sendTurn: (input) => sendTurn({ environmentId: envId, input }),
          allowComposerFallback: false,
        },
      );
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(sendTurn).toHaveBeenCalledTimes(1);

      // 5. Retry with new updatedAt delivers exactly once more
      ws.emit({
        type: "event",
        topic: "sap.bugReport.updated",
        payload: {
          reportId: "rep-dedup-ws-rpc",
          status: "failed",
          mode: "consent",
          threadId: targetThreadId,
          workspaceId: "ws-bug",
          error: "not configured",
          updatedAt: "2026-12-20T11:00:10.000Z",
          agentSignal: "Не удалось отправить отчёт rep-dedup-ws-rpc (повтор).",
          metadata: { taktVersion: "1.4.0", sidecarVersion: "1.4.0", os: "Linux x86_64" },
        },
        timestamp: 305,
      });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      // Background WS sap.bugReport.updated does NOT dispatch sendTurn; only the explicit RPC-side call above sent 1 turn.
      expect(sendTurn).toHaveBeenCalledTimes(1);

      stop();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it("hydrates PRs/jobs on startup + WS reconnect and updates store without browser chat injection", async () => {
    const envId = EnvironmentId.make("env-pr-zhip");
    const targetThreadId = ThreadId.make("thread-pr-1");
    const router = {
      state: { matches: [] },
      navigate: vi.fn(async () => {}),
    } as unknown as AnyRouter;

    Object.defineProperty(globalThis, "document", {
      value: { visibilityState: "visible", hasFocus: () => true },
      configurable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: { addEventListener: vi.fn(), removeEventListener: vi.fn(), focus: vi.fn() },
      configurable: true,
    });

    const memoryStorage = new Map<string, string>();
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => memoryStorage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          memoryStorage.set(key, String(value));
        },
        removeItem: (key: string) => {
          memoryStorage.delete(key);
        },
        key: (index: number) => [...memoryStorage.keys()][index] ?? null,
        get length() {
          return memoryStorage.size;
        },
      },
    });

    try {
      const wsInstances: FakeBindingsWs[] = [];
      setSapBindingsStoreDepsForTests({
        fetch: async () =>
          new Response(JSON.stringify({ ok: true, data: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        createWebSocket: (url) => {
          const ws = new FakeBindingsWs(url);
          wsInstances.push(ws);
          return ws;
        },
      });

      const fetchPrs = vi.fn(async () => ({
        prs: [
          {
            id: "pr-zhip-7",
            number: 7,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-1",
            worktreePath: "/worktrees/pr-wt",
            profileId: "dev",
            baseEnv: "DEV" as const,
            title: "Добавить проверку sy-subrc",
            state: "open" as const,
            commits: [],
            createdAt: "2026-12-16T08:00:00.000Z",
            updatedAt: "2026-12-16T08:05:00.000Z",
          },
        ],
      }));
      const fetchJobs = vi.fn(async () => ({ jobs: [] }));

      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === environmentSummaries.environmentIdsAtom) return [envId];
          return [
            {
              id: targetThreadId,
              worktreePath: "/worktrees/pr-wt",
              archivedAt: null,
              status: "idle",
              runtimeMode: "approval-required",
              interactionMode: "default",
            },
          ];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;

      const stop = startSapNotificationsWithAdapter(registry, router, {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://127.0.0.1:3773" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
        fetchBugReports: vi.fn(async () => ({
          reports: [],
          pendingCount: 0,
          config: { mode: "off" as const },
        })),
        fetchPrs,
        fetchJobs,
      });

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(fetchPrs).toHaveBeenCalledTimes(1);
      expect(fetchJobs).toHaveBeenCalledTimes(1);

      const ws = wsInstances[0]!;
      // First ready (already hydrated) -> no duplicate fetch; second ready (reconnected) -> re-hydrates
      ws.emit({ type: "ready", canOperate: true, timestamp: 1 });
      ws.emit({ type: "ready", canOperate: true, timestamp: 2 });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(fetchPrs).toHaveBeenCalledTimes(2);
      expect(fetchJobs).toHaveBeenCalledTimes(2);

      // Review submitted -> ignored on client (server SapPrAgentWakeReactor owns wakes; form owns toast)
      toastAddMock.mockClear();
      const reviewPayload = {
        prId: "pr-zhip-7",
        prNumber: 7,
        workspaceId: "ws-pr-1",
        ownerThreadId: targetThreadId,
        review: {
          id: "rev-1",
          verdict: "request-changes",
          body: "Добавь обработку пустого iv_lgnum.",
        },
      };
      ws.emit({
        type: "event",
        topic: "sap.pr.reviewSubmitted",
        payload: reviewPayload,
        timestamp: 3,
      });
      ws.emit({
        type: "event",
        topic: "sap.pr.reviewSubmitted",
        payload: reviewPayload,
        timestamp: 4,
      });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(toastAddMock).not.toHaveBeenCalled();

      // State transition open -> merged updates store without injecting chat turn from browser
      ws.emit({
        type: "event",
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-zhip-7",
          prNumber: 7,
          workspaceId: "ws-pr-1",
          state: "merged",
          pr: {
            id: "pr-zhip-7",
            number: 7,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-1",
            worktreePath: "/worktrees/pr-wt",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Добавить проверку sy-subrc",
            state: "merged",
            resolvedTransport: "DEVK904812",
            commits: [],
            createdAt: "2026-12-16T08:00:00.000Z",
            updatedAt: "2026-12-16T08:20:00.000Z",
          },
        },
        timestamp: 5,
      });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 7, envId)]?.state).toBe(
        "merged",
      );

      stop();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it("passes limit to default sap.pr.list and sap.jobs.list hydration requests and falls back to legacy items", async () => {
    const rpcCalls: Array<{ url: string; body: unknown }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      rpcCalls.push({ url, body });
      if (url.includes("sap.pr.list")) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              items: [
                {
                  id: "pr-legacy-9",
                  number: 9,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-pr-hydrate",
                  profileId: "dev",
                  baseEnv: "DEV",
                  title: "Legacy PR payload",
                  state: "open",
                  commits: [],
                  createdAt: "2026-12-16T08:00:00.000Z",
                  updatedAt: "2026-12-16T08:05:00.000Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: { jobs: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      setSapBindingsStoreDepsForTests({
        createWebSocket: (url) => new FakeBindingsWs(url),
        fetch: globalThis.fetch,
      });

      const envIdsAtom = environmentSummaries.environmentIdsAtom;
      const threadsAtom = environmentThreadShells.environmentThreadsAtom(envId);
      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === envIdsAtom) return [envId];
          if (atom === threadsAtom) return [];
          return [];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;
      const router = {
        state: { matches: [] },
        navigate: vi.fn(async () => {}),
      } as unknown as AnyRouter;

      const stop = startSapNotificationsWithAdapter(registry, router, {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://localhost:3000" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
      });

      for (let i = 0; i < 10; i += 1) await Promise.resolve();

      const prCall = rpcCalls.find((c) => c.url.includes("sap.pr.list"));
      const jobsCall = rpcCalls.find((c) => c.url.includes("sap.jobs.list"));
      expect(prCall?.body).toMatchObject({
        params: { includeClosed: true, limit: SAP_HYDRATE_PR_LIST_LIMIT },
      });
      expect(jobsCall?.body).toMatchObject({
        params: { includeFinished: true, limit: SAP_HYDRATE_JOBS_LIST_LIMIT },
      });
      await vi.waitFor(() => {
        expect(
          Object.values(useSapStore.getState().sapPrByKey).some((pr) => pr.id === "pr-legacy-9"),
        ).toBe(true);
      });

      stop();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("updates store on sap.pr.changed check failures without injecting chat turns from the browser", async () => {
    const data = new Map<string, string>();
    const originalStorage = globalThis.localStorage;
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

    try {
      const wsInstances: FakeBindingsWs[] = [];
      setSapBindingsStoreDepsForTests({
        createWebSocket: (url) => {
          const ws = new FakeBindingsWs(url);
          wsInstances.push(ws);
          return ws;
        },
        fetch: vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                ok: true,
                data: {
                  "ws-pr-148": {
                    workspaceId: "ws-pr-148",
                    worktreePath: "/worktrees/pr-148",
                    systemId: "DEV",
                    client: "800",
                    profileLabel: "ERP DEV",
                    environmentTone: "DEV",
                    pendingApprovals: 0,
                  },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        ) as unknown as typeof fetch,
      });

      const router = {
        state: { matches: [], location: { pathname: "/" } },
        navigate: vi.fn(async () => {}),
      } as unknown as AnyRouter;
      const targetThreadId = ThreadId.make("thread-pr-148");
      const fetchPrs = vi.fn(async () => ({
        prs: [
          {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV" as const,
            title: "Stacked child PR",
            state: "open" as const,
            headCommitOid: "commit-1",
            commits: [{ oid: "commit-1", additions: 0, deletions: 0, changedFiles: 0 }],
            checks: [
              {
                id: "chk-run-0",
                kind: "syntax_arch" as const,
                name: "syntax_arch" as const,
                status: "pending" as const,
                required: true,
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:00:00.000Z",
          },
        ],
      }));
      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === environmentSummaries.environmentIdsAtom) return [envId];
          return [
            {
              id: targetThreadId,
              worktreePath: "/worktrees/pr-148",
              archivedAt: null,
              status: "idle",
              runtimeMode: "approval-required",
              interactionMode: "default",
            },
          ];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;

      const stop = startSapNotificationsWithAdapter(registry, router, {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://127.0.0.1:3773" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
        fetchBugReports: vi.fn(async () => ({
          reports: [],
          pendingCount: 0,
          config: { mode: "off" as const },
        })),
        fetchPrs,
        fetchJobs: vi.fn(async () => ({ jobs: [] })),
      });

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      const ws = wsInstances[0]!;

      const makePrChanged = (opts: {
        commitOid: string;
        checkId: string;
        summary: string;
        updatedAt: string;
        timestamp: number;
      }) => ({
        type: "event" as const,
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-dedup-148",
          prNumber: 148,
          workspaceId: "ws-pr-148",
          state: "open",
          pr: {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Stacked child PR",
            state: "open",
            headCommitOid: opts.commitOid,
            commits: [{ oid: opts.commitOid, additions: 0, deletions: 0, changedFiles: 0 }],
            checks: [
              {
                id: opts.checkId,
                kind: "syntax_arch",
                name: "syntax_arch",
                status: "failure",
                required: true,
                commitOid: opts.commitOid,
                summary: opts.summary,
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: opts.updatedAt,
          },
        },
        timestamp: opts.timestamp,
      });

      ws.emit(
        makePrChanged({
          commitOid: "commit-1",
          checkId: "chk-run-1",
          summary: "Тип ZPARENT неизвестен",
          updatedAt: "2026-12-21T05:01:00.000Z",
          timestamp: 10,
        }),
      );
      ws.emit(
        makePrChanged({
          commitOid: "commit-1",
          checkId: "chk-run-2",
          summary: "Тип ZPARENT неизвестен (повтор)",
          updatedAt: "2026-12-21T05:02:00.000Z",
          timestamp: 11,
        }),
      );
      // Flicker pending -> failure on the same commit must NOT notify again
      ws.emit({
        type: "event",
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-dedup-148",
          prNumber: 148,
          workspaceId: "ws-pr-148",
          state: "open",
          pr: {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Stacked child PR",
            state: "open",
            headCommitOid: "commit-1",
            commits: [{ oid: "commit-1", additions: 0, deletions: 0, changedFiles: 0 }],
            checks: [
              {
                id: "chk-run-2p",
                kind: "syntax_arch",
                name: "syntax_arch",
                status: "pending",
                required: true,
                commitOid: "commit-1",
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:02:30.000Z",
          },
        },
        timestamp: 12,
      });
      ws.emit(
        makePrChanged({
          commitOid: "commit-1",
          checkId: "chk-run-2f",
          summary: "Тип ZPARENT неизвестен (после pending)",
          updatedAt: "2026-12-21T05:02:45.000Z",
          timestamp: 13,
        }),
      );
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(
        useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 148, envId)]?.headCommitOid,
      ).toBe("commit-1");

      // Direct transition to a new commit failing the same required check still does not inject from browser
      ws.emit(
        makePrChanged({
          commitOid: "commit-2",
          checkId: "chk-run-4",
          summary: "Новая ошибка на commit-2",
          updatedAt: "2026-12-21T05:04:00.000Z",
          timestamp: 14,
        }),
      );
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(
        useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 148, envId)]?.headCommitOid,
      ).toBe("commit-2");

      // Multi-check failure on commit-3 followed by subset flicker on one check notifies only once per check
      ws.emit({
        type: "event",
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-dedup-148",
          prNumber: 148,
          workspaceId: "ws-pr-148",
          state: "open",
          pr: {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Stacked child PR",
            state: "open",
            headCommitOid: "commit-3",
            checks: [
              {
                id: "chk-3a",
                kind: "syntax_arch",
                name: "syntax_arch",
                status: "failure",
                required: true,
                commitOid: "commit-3",
              },
              {
                id: "chk-3b",
                kind: "unit_tests",
                name: "unit_tests",
                status: "failure",
                required: true,
                commitOid: "commit-3",
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:05:00.000Z",
          },
        },
        timestamp: 15,
      });
      ws.emit({
        type: "event",
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-dedup-148",
          prNumber: 148,
          workspaceId: "ws-pr-148",
          state: "open",
          pr: {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Stacked child PR",
            state: "open",
            headCommitOid: "commit-3",
            checks: [
              {
                id: "chk-3a-r",
                kind: "syntax_arch",
                name: "syntax_arch",
                status: "pending",
                required: true,
                commitOid: "commit-3",
              },
              {
                id: "chk-3b-r",
                kind: "unit_tests",
                name: "unit_tests",
                status: "failure",
                required: true,
                commitOid: "commit-3",
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:06:00.000Z",
          },
        },
        timestamp: 16,
      });
      ws.emit({
        type: "event",
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-dedup-148",
          prNumber: 148,
          workspaceId: "ws-pr-148",
          state: "open",
          pr: {
            id: "pr-dedup-148",
            number: 148,
            repository: "sap-pr/dev",
            workspaceId: "ws-pr-148",
            worktreePath: "/worktrees/pr-148",
            profileId: "dev",
            baseEnv: "DEV",
            title: "Stacked child PR",
            state: "open",
            headCommitOid: "commit-3",
            checks: [
              {
                id: "chk-3a-f",
                kind: "syntax_arch",
                name: "syntax_arch",
                status: "failure",
                required: true,
                commitOid: "commit-3",
              },
              {
                id: "chk-3b-f",
                kind: "unit_tests",
                name: "unit_tests",
                status: "failure",
                required: true,
                commitOid: "commit-3",
              },
            ],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:07:00.000Z",
          },
        },
        timestamp: 17,
      });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(
        useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 148, envId)]?.headCommitOid,
      ).toBe("commit-3");

      stop();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it("never injects chat turns from browser across multiple tabs on closed or mixed-casing checks_failed events (#155)", async () => {
    const data = new Map<string, string>();
    const originalStorage = globalThis.localStorage;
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

    try {
      const wsInstances: FakeBindingsWs[] = [];
      setSapBindingsStoreDepsForTests({
        createWebSocket: (url) => {
          const ws = new FakeBindingsWs(url);
          wsInstances.push(ws);
          return ws;
        },
        fetch: vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                ok: true,
                data: {
                  "ws-pr-155": {
                    workspaceId: "ws-pr-155",
                    worktreePath: "/worktrees/pr-155",
                    systemId: "DEV",
                    client: "800",
                    profileLabel: "ERP DEV",
                    environmentTone: "DEV",
                    pendingApprovals: 0,
                  },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        ) as unknown as typeof fetch,
      });

      const router = {
        state: { matches: [], location: { pathname: "/" } },
        navigate: vi.fn(async () => {}),
      } as unknown as AnyRouter;
      const targetThreadId = ThreadId.make("thread-pr-155");
      const registry = {
        get: vi.fn((atom: unknown) => {
          if (atom === environmentSummaries.environmentIdsAtom) return [envId];
          return [
            {
              id: targetThreadId,
              worktreePath: "/worktrees/pr-155",
              archivedAt: null,
              status: "idle",
              runtimeMode: "approval-required",
              interactionMode: "default",
            },
          ];
        }),
        subscribe: vi.fn(() => () => {}),
      } as unknown as AtomRegistry.AtomRegistry;

      const adapter = {
        readConnection: () => ({ environmentId: envId, httpBaseUrl: "http://127.0.0.1:3773" }),
        isEnabled: () => true,
        subscribeEnabled: () => () => {},
        fetchBugReports: vi.fn(async () => ({
          reports: [],
          pendingCount: 0,
          config: { mode: "off" as const },
        })),
        fetchPrs: vi.fn(async () => ({
          prs: [
            {
              id: "pr-dedup-155",
              number: 4,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV" as const,
              title: "Check casing PR",
              state: "open" as const,
              commits: [],
              checks: [],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:00:00.000Z",
            },
          ],
        })),
        fetchJobs: vi.fn(async () => ({ jobs: [] })),
      };

      const stopHandles: Array<() => void> = [];
      const stopAndClear = () => {
        while (stopHandles.length > 0) {
          stopHandles.pop()?.();
        }
      };

      const startFreshTab = async () => {
        resetSapAgentDeduplicator();
        const stop = startSapNotificationsWithAdapter(registry, router, adapter);
        stopHandles.push(stop);
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        return { stop, ws: wsInstances.at(-1)! };
      };

      try {
        // 1. Pair of closed events with slightly different reason across two independent tabs -> 1 message
        const tab1 = await startFreshTab();
        tab1.ws.emit({
          type: "event",
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-closed-155",
            prNumber: 1,
            workspaceId: "ws-pr-155",
            state: "closed",
            reason: "Закрыт вручную",
            pr: {
              id: "pr-closed-155",
              number: 1,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Закрываемый PR",
              state: "closed",
              commits: [],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:01:00.000Z",
            },
          },
          timestamp: 1000,
        });
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        expect(
          useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 1, envId)]?.state,
        ).toBe("closed");

        // Stop Tab 1 and start an independent Tab 2 (fresh in-memory state + empty store) sharing localStorage
        stopAndClear();
        useSapStore.setState({ sapPrByKey: {} });
        const tab2 = await startFreshTab();

        tab2.ws.emit({
          type: "event",
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-closed-155",
            prNumber: 1,
            workspaceId: "ws-pr-155",
            state: "closed",
            reason: "Повторное уведомление о закрытии",
            pr: {
              id: "pr-closed-155",
              number: 1,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Закрываемый PR",
              state: "closed",
              commits: [],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:01:00.030Z",
            },
          },
          timestamp: 1030,
        });
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        expect(
          useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 1, envId)]?.state,
        ).toBe("closed");

        // 2. Pair of checks_failed without commitOid and with different check name casing across independent tabs -> 1 message
        tab2.ws.emit({
          type: "event",
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-dedup-155",
            prNumber: 4,
            workspaceId: "ws-pr-155",
            state: "open",
            pr: {
              id: "pr-dedup-155",
              number: 4,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Check casing PR",
              state: "open",
              commits: [],
              checks: [
                {
                  id: "chk-1",
                  name: "Синтаксис и архитектура",
                  status: "failure",
                  required: true,
                  summary: "Ошибка A",
                },
              ],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:02:00.000Z",
            },
          },
          timestamp: 2000,
        });
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        expect(
          useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 4, envId)]?.checks?.[0]
            ?.status,
        ).toBe("failure");

        // Start a brand-new Tab 3 with empty notifiedFailedPrChecks and open PR store state
        stopAndClear();
        useSapStore.setState({
          sapPrByKey: {
            [sapPrStoreKey("sap-pr/dev", 4, envId)]: {
              id: "pr-dedup-155",
              number: 4,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Check casing PR",
              state: "open",
              commits: [],
              checks: [],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:00:00.000Z",
            },
          },
        });
        const tab3 = await startFreshTab();
        tab3.ws.emit({
          type: "event",
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-dedup-155",
            prNumber: 4,
            workspaceId: "ws-pr-155",
            state: "open",
            pr: {
              id: "pr-dedup-155",
              number: 4,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Check casing PR",
              state: "open",
              commits: [],
              checks: [
                {
                  id: "chk-2",
                  name: "синтаксис и архитектура",
                  status: "failure",
                  required: true,
                  summary: "Ошибка B",
                },
              ],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:02:00.030Z",
            },
          },
          timestamp: 2030,
        });
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        expect(
          useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 4, envId)]?.checks?.[0]
            ?.name,
        ).toBe("синтаксис и архитектура");

        // 3. New commitOid on the same PR failing checks again still does not inject from browser
        tab3.ws.emit({
          type: "event",
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-dedup-155",
            prNumber: 4,
            workspaceId: "ws-pr-155",
            state: "open",
            pr: {
              id: "pr-dedup-155",
              number: 4,
              repository: "sap-pr/dev",
              workspaceId: "ws-pr-155",
              worktreePath: "/worktrees/pr-155",
              profileId: "dev",
              baseEnv: "DEV",
              title: "Check casing PR",
              state: "open",
              headCommitOid: "commit-new-155",
              commits: [{ oid: "commit-new-155", additions: 0, deletions: 0, changedFiles: 0 }],
              checks: [
                {
                  id: "chk-3",
                  name: "Синтаксис и архитектура",
                  status: "failure",
                  required: true,
                  commitOid: "commit-new-155",
                  summary: "Новая ошибка на новом коммите",
                },
              ],
              createdAt: "2026-12-21T05:00:00.000Z",
              updatedAt: "2026-12-21T05:03:00.000Z",
            },
          },
          timestamp: 3000,
        });
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        expect(
          useSapStore.getState().sapPrByKey[sapPrStoreKey("sap-pr/dev", 4, envId)]?.headCommitOid,
        ).toBe("commit-new-155");
      } finally {
        stopAndClear();
        useSapStore.setState({ sapPrByKey: {} });
      }
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });
});
