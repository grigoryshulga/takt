import {
  DEFAULT_SAP_STATUS_AUTO_DISMISS_MS,
  SapAlert,
  WorktreeApprovalsTab,
  useSapStore,
  useScopedBanner,
  useWorktreeAction,
  type SapApiClient,
  type SapLaneNavigation,
  type WorktreeApprovalsTabProps,
} from "@sap-ade/ui";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";

import "~/index.css";

function createStubNav(): SapLaneNavigation {
  const noop = () => {};
  return {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openTransport: noop,
    openAtc: noop,
    openRepository: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openSettings: noop,
    openLocalFile: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: async () => {},
  };
}

function createEmptyWorktreeData() {
  return {
    collisions: [],
    hierarchyIncomplete: false,
    objectChanges: {},
    packageFailures: [],
    packageTransport: {},
    packages: [],
    packagesError: "",
    packagesIncomplete: false,
    refreshCollisions: async () => {},
    refreshLocalList: async () => {},
    refreshObjectChanges: async () => {},
    refreshPackages: async () => {},
    refreshTransports: async () => {},
    transports: [],
    transportsError: "",
  };
}

const sampleWorkspace: WorktreeApprovalsTabProps["workspace"] = {
  workspaceId: "ws-banners",
  profile: { id: "dev", system: "DEV", client: "100", label: "DEV" },
  transports: [],
};

function resetWorkspaceStore(): Disposable {
  useSapStore.setState({ byWorkspaceId: {} });
  return {
    [Symbol.dispose]() {
      useSapStore.setState({ byWorkspaceId: {} });
    },
  };
}

describe("dismissible SAP status and error banners (Fizzy #44)", () => {
  it("SapAlert dismisses on click, auto-dismisses non-danger tones, keeps timer stable across re-renders, restarts on dismissKey, and never auto-dismisses danger", async () => {
    using _timers = fakeTimers();

    const onDismiss = vi.fn();
    await using screen = await render(
      <TooltipProvider>
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          dismissKey={1}
          onDismiss={() => onDismiss("v1")}
          tone="success"
        >
          План отклонён.
        </SapAlert>
      </TooltipProvider>,
    );

    const dismissButton = document.querySelector<HTMLButtonElement>(
      '[data-slot="sap-alert-dismiss"]',
    );
    expect(dismissButton).not.toBeNull();
    expect(dismissButton?.getAttribute("aria-label")).toBe("Закрыть уведомление");

    dismissButton?.click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenLastCalledWith("v1");

    // Advance 3000ms, re-render with a fresh inline callback -> timer must NOT reset.
    await vi.advanceTimersByTimeAsync(3000);
    await screen.rerender(
      <TooltipProvider>
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          dismissKey={1}
          onDismiss={() => onDismiss("v2")}
          tone="success"
        >
          План отклонён.
        </SapAlert>
      </TooltipProvider>,
    );
    await vi.advanceTimersByTimeAsync(1500);
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(onDismiss).toHaveBeenLastCalledWith("v2");

    // Changing dismissKey restarts the timer for the same message.
    await screen.rerender(
      <TooltipProvider>
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          dismissKey={2}
          onDismiss={() => onDismiss("v3")}
          tone="info"
        >
          План отклонён.
        </SapAlert>
      </TooltipProvider>,
    );
    await vi.advanceTimersByTimeAsync(4499);
    expect(onDismiss).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(onDismiss).toHaveBeenCalledTimes(3);
    expect(onDismiss).toHaveBeenLastCalledWith("v3");

    // Warning tone also auto-dismisses when autoDismissMs is provided.
    await screen.rerender(
      <TooltipProvider>
        <SapAlert
          autoDismissMs={2000}
          dismissKey={3}
          onDismiss={() => onDismiss("warn")}
          tone="warning"
        >
          У таблицы нет ключевых полей.
        </SapAlert>
      </TooltipProvider>,
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(onDismiss).toHaveBeenCalledTimes(4);
    expect(onDismiss).toHaveBeenLastCalledWith("warn");

    // Danger tone MUST NEVER auto-dismiss even when autoDismissMs is passed.
    await screen.rerender(
      <TooltipProvider>
        <SapAlert
          autoDismissMs={1000}
          dismissKey={4}
          onDismiss={() => onDismiss("danger")}
          tone="danger"
        >
          Критическая ошибка SAP
        </SapAlert>
      </TooltipProvider>,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(onDismiss).toHaveBeenCalledTimes(4);
  });

  it("useScopedBanner resets instantly on scopeKey change and increments seq on repeated set", async () => {
    function Harness({ scopeKey }: { readonly scopeKey: string }) {
      const banner = useScopedBanner(scopeKey);
      return (
        <div>
          <span data-testid="banner-value">{banner.value}</span>
          <span data-testid="banner-seq">{banner.seq}</span>
          <button
            data-testid="banner-set"
            onClick={() => banner.set("План отклонён.")}
            type="button"
          >
            Set
          </button>
          <button data-testid="banner-clear" onClick={banner.clear} type="button">
            Clear
          </button>
        </div>
      );
    }

    await using screen = await render(<Harness scopeKey="ws-1:pending:0" />);

    document.querySelector<HTMLButtonElement>('[data-testid="banner-set"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="banner-value"]')?.textContent).toBe(
        "План отклонён.",
      );
      expect(document.querySelector('[data-testid="banner-seq"]')?.textContent).toBe("1");
    });

    document.querySelector<HTMLButtonElement>('[data-testid="banner-set"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="banner-seq"]')?.textContent).toBe("2");
    });

    await screen.rerender(<Harness scopeKey="ws-1:confirmed:0" />);
    expect(document.querySelector('[data-testid="banner-value"]')?.textContent).toBe("");
    expect(document.querySelector('[data-testid="banner-seq"]')?.textContent).toBe("0");

    // Returning to the original scopeKey must NOT resurrect the stale banner.
    await screen.rerender(<Harness scopeKey="ws-1:pending:0" />);
    expect(document.querySelector('[data-testid="banner-value"]')?.textContent).toBe("");
    expect(document.querySelector('[data-testid="banner-seq"]')?.textContent).toBe("0");
  });

  it("useWorktreeAction scopes error/notice to workspaceId and supports clearNotice/clearError", async () => {
    function Harness({ workspaceId }: { readonly workspaceId: string }) {
      const action = useWorktreeAction(workspaceId);
      return (
        <div>
          <span data-testid="wt-notice">{action.notice}</span>
          <span data-testid="wt-notice-seq">{action.noticeSeq}</span>
          <span data-testid="wt-error">{action.error}</span>
          <button
            data-testid="wt-set-notice"
            onClick={() => action.setNotice("Готово.")}
            type="button"
          >
            Notice
          </button>
          <button
            data-testid="wt-set-error"
            onClick={() => action.setError("Сбой SAP.")}
            type="button"
          >
            Error
          </button>
          <button data-testid="wt-clear-notice" onClick={action.clearNotice} type="button">
            ClearNotice
          </button>
          <button data-testid="wt-clear-error" onClick={action.clearError} type="button">
            ClearError
          </button>
        </div>
      );
    }

    await using screen = await render(<Harness workspaceId="ws-a" />);

    document.querySelector<HTMLButtonElement>('[data-testid="wt-set-notice"]')?.click();
    document.querySelector<HTMLButtonElement>('[data-testid="wt-set-error"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="wt-notice"]')?.textContent).toBe("Готово.");
      expect(document.querySelector('[data-testid="wt-notice-seq"]')?.textContent).toBe("1");
      expect(document.querySelector('[data-testid="wt-error"]')?.textContent).toBe("Сбой SAP.");
    });

    document.querySelector<HTMLButtonElement>('[data-testid="wt-clear-notice"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="wt-notice"]')?.textContent).toBe("");
      expect(document.querySelector('[data-testid="wt-error"]')?.textContent).toBe("Сбой SAP.");
    });

    document.querySelector<HTMLButtonElement>('[data-testid="wt-set-notice"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="wt-notice"]')?.textContent).toBe("Готово.");
      expect(document.querySelector('[data-testid="wt-notice-seq"]')?.textContent).toBe("2");
    });

    // Switching workspaceId drops both notice and error immediately.
    await screen.rerender(<Harness workspaceId="ws-b" />);
    expect(document.querySelector('[data-testid="wt-notice"]')?.textContent).toBe("");
    expect(document.querySelector('[data-testid="wt-error"]')?.textContent).toBe("");

    // Clear error works in new workspace too.
    document.querySelector<HTMLButtonElement>('[data-testid="wt-set-error"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="wt-error"]')?.textContent).toBe("Сбой SAP.");
    });
    document.querySelector<HTMLButtonElement>('[data-testid="wt-clear-error"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="wt-error"]')?.textContent).toBe("");
    });
  });

  it("WorktreeApprovalsTab keeps dismissed plan notice across background reload, closes on click/timeout/view/refreshNonce, and keeps danger error until dismissed or retried", async () => {
    using _timers = fakeTimers();
    using _store = resetWorkspaceStore();

    let plansList: Array<Record<string, unknown>> = [
      {
        id: "plan-dismiss-1",
        name: "sap_update_source",
        state: "pending",
        createdAt: "2026-12-17T08:00:00.000Z",
        profile: { id: "dev", system: "DEV", client: "100", label: "DEV" },
        summary: "Обновление ZCL_DEMO",
        preview: { title: "Обновление ZCL_DEMO", object: "CLAS ZCL_DEMO" },
      },
    ];
    let failOperationsList = false;

    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        if (method === "sap.operations.list") {
          if (failOperationsList) {
            throw new Error("SAP backend unreachable");
          }
          return plansList;
        }
        if (method === "sap.operations.recovery.list") {
          return [];
        }
        if (method === "sap.publications.history") {
          return { entries: [], objects: [] };
        }
        if (method === "sap.operations.dismiss") {
          plansList = [];
          return { id: "plan-dismiss-1", state: "dismissed" };
        }
        return {};
      }) as SapApiClient["request"],
    };

    function ApprovalsHarness() {
      const [activeView, setActiveView] = useState<"pending" | "confirmed" | "summary">("pending");
      const [refreshNonce, setRefreshNonce] = useState(0);
      return (
        <TooltipProvider>
          <div>
            <button
              data-testid="switch-confirmed"
              onClick={() => setActiveView("confirmed")}
              type="button"
            >
              Confirmed
            </button>
            <button
              data-testid="switch-pending"
              onClick={() => setActiveView("pending")}
              type="button"
            >
              Pending
            </button>
            <button
              data-testid="bump-refresh"
              onClick={() => setRefreshNonce((n) => n + 1)}
              type="button"
            >
              Refresh
            </button>
            <WorktreeApprovalsTab
              activeView={activeView}
              client={client}
              data={createEmptyWorktreeData()}
              filter=""
              nav={createStubNav()}
              refreshNonce={refreshNonce}
              workspace={sampleWorkspace}
              workspaceId="ws-banners"
            />
          </div>
        </TooltipProvider>
      );
    }

    await using _screen = await render(<ApprovalsHarness />);

    await vi.waitFor(() => {
      const buttons = [...document.querySelectorAll("button")];
      expect(buttons.some((b) => b.textContent?.includes("Отклонить"))).toBe(true);
    });

    // Click "Отклонить" on the non-PRD plan card (dismisses directly).
    const rejectBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Отклонить",
    );
    expect(rejectBtn).toBeDefined();
    rejectBtn?.click();

    await vi.waitFor(() => {
      const alert = document.querySelector('[data-slot="sap-alert"][data-tone="success"]');
      expect(alert?.textContent).toContain("План отклонён.");
      expect(alert?.querySelector('[data-slot="sap-alert-dismiss"]')).not.toBeNull();
    });

    // Simulate a background WS event triggering load() 60ms later — notice must NOT disappear!
    await vi.advanceTimersByTimeAsync(60);
    useSapStore.getState().patchWorkspaceMetrics("ws-banners", { unresolvedPlans: [] });
    await vi.advanceTimersByTimeAsync(100);
    expect(
      document.querySelector('[data-slot="sap-alert"][data-tone="success"]')?.textContent,
    ).toContain("План отклонён.");

    // Auto-dismisses after DEFAULT_SAP_STATUS_AUTO_DISMISS_MS (4500ms total).
    await vi.advanceTimersByTimeAsync(DEFAULT_SAP_STATUS_AUTO_DISMISS_MS);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-alert"][data-tone="success"]')).toBeNull();
    });

    // Re-add a plan, dismiss it, then verify switching activeView clears the banner immediately.
    plansList = [
      {
        id: "plan-dismiss-2",
        name: "sap_update_source",
        state: "pending",
        createdAt: "2026-12-17T08:05:00.000Z",
        profile: { id: "dev", system: "DEV", client: "100", label: "DEV" },
        summary: "Обновление ZCL_DEMO 2",
        preview: { title: "Обновление ZCL_DEMO 2", object: "CLAS ZCL_DEMO" },
      },
    ];
    document.querySelector<HTMLButtonElement>('[data-testid="bump-refresh"]')?.click();
    await vi.waitFor(() => {
      expect(
        [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Отклонить"),
      ).toBe(true);
    });
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Отклонить")
      ?.click();
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-slot="sap-alert"][data-tone="success"]')?.textContent,
      ).toContain("План отклонён.");
    });
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirmed"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-alert"][data-tone="success"]')).toBeNull();
    });
    // Returning to pending must NOT resurrect the dismissed-plan banner.
    document.querySelector<HTMLButtonElement>('[data-testid="switch-pending"]')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-alert"][data-tone="success"]')).toBeNull();
    });

    // Trigger inline danger error ("Публикация SAP") via refreshNonce.
    failOperationsList = true;
    document.querySelector<HTMLButtonElement>('[data-testid="bump-refresh"]')?.click();
    await vi.waitFor(() => {
      const errAlert = document.querySelector('[data-slot="sap-alert"][data-tone="danger"]');
      expect(errAlert?.textContent).toContain("Публикация SAP");
      expect(errAlert?.querySelector('[data-slot="sap-alert-dismiss"]')).not.toBeNull();
    });

    // Danger error MUST NOT auto-dismiss after 10000ms.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(
      document.querySelector('[data-slot="sap-alert"][data-tone="danger"]')?.textContent,
    ).toContain("Публикация SAP");

    // Clicking × closes the danger error.
    document
      .querySelector<HTMLButtonElement>(
        '[data-slot="sap-alert"][data-tone="danger"] [data-slot="sap-alert-dismiss"]',
      )
      ?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-alert"][data-tone="danger"]')).toBeNull();
    });
  });
});
