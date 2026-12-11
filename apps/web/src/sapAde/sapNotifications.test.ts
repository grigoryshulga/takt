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

import { useRightPanelStore } from "../rightPanelStore";
import { notifySap } from "../sapAde";
import { createSapNotificationPresenter } from "./sapNotifications";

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
