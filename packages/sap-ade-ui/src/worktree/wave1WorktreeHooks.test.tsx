import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAdeThreadIssueSummary } from "../core/wave1Contracts";
import { TransportAddView, formatJiraTransportDescription } from "./TransportAddView";
import {
  WORKTREE_FOCUS_REFRESH_THROTTLE_MS,
  WORKTREE_PACKAGES_POLL_TTL_MS,
  WORKTREE_POLL_BASE_INTERVAL_MS,
  WORKTREE_POLL_MAX_INTERVAL_MS,
  createWorktreePollController,
  isWorktreeDocumentVisible,
  nextWorktreePollDelayMs,
  shouldRefreshPackagesOnPoll,
  shouldRefreshTransportsOnOperationsChanged,
} from "./useWorktreeChanges";
import { planPostConfirmRefreshes } from "./WorktreeApprovalsTab";
import { TransportStmsBadge, clearStmsImportHistoryCache } from "./TransportStmsBadge";
import { TransportExportProgress } from "./TransportExportProgress";

function createStubClient(
  handler: (method: string, params: unknown) => Promise<unknown> = () =>
    Promise.reject(new Error("Unexpected RPC call")),
): SapApiClient {
  return {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

function makeWorkspace(issues?: readonly SapAdeThreadIssueSummary[]): Workspace {
  const base: Workspace & { readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined } = {
    workspaceId: "ws-1",
    profile: { id: "dev", system: "S4D", client: "100", label: "DEV" },
    transports: [],
    ...(issues ? { issues } : {}),
  };
  return base;
}

describe("formatJiraTransportDescription", () => {
  it("formats displayKey and title within the 60-character SAP E07T-AS4TEXT limit", () => {
    const longTitle =
      "Implement   automated   pricing\ncondition   check   for   SD   sales   orders   in   ZCL_PRICING";
    const formatted = formatJiraTransportDescription({
      displayKey: "ERP-4210",
      title: longTitle,
    });
    expect(formatted.length).toBeLessThanOrEqual(60);
    expect(formatted.startsWith("ERP-4210: Implement automated pricing")).toBe(true);
    expect(formatted).not.toContain("\n");
    expect(formatted).not.toContain("  ");
    expect(formatted.endsWith(" ")).toBe(false);
  });

  it("handles missing title, missing displayKey, and null issues", () => {
    expect(formatJiraTransportDescription({ displayKey: "ERP-12", title: "" })).toBe("ERP-12");
    expect(formatJiraTransportDescription({ displayKey: "  ", title: "Ignored" })).toBe("");
    expect(formatJiraTransportDescription(null)).toBe("");
    expect(formatJiraTransportDescription(undefined)).toBe("");
  });
});

describe("TransportAddView Jira pre-fill", () => {
  it("pre-fills Описание запроса in create mode from workspace.issues[0]", () => {
    const workspace = makeWorkspace([
      {
        tracker: "jira",
        displayKey: "SAP-108",
        title: "Fix pricing exit in ZCL_ORDER",
      },
    ]);
    const html = renderToStaticMarkup(
      <TransportAddView
        client={createStubClient()}
        initialMode="create"
        onBound={() => {}}
        onCancel={() => {}}
        onCreated={() => {}}
        onRefresh={() => {}}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('value="SAP-108: Fix pricing exit in ZCL_ORDER"');
  });

  it("prefers explicit linkedIssue prop over workspace.issues[0]", () => {
    const workspace = makeWorkspace([
      { tracker: "jira", displayKey: "SAP-100", title: "Fallback issue" },
    ]);
    const html = renderToStaticMarkup(
      <TransportAddView
        client={createStubClient()}
        initialMode="create"
        linkedIssue={{ tracker: "jira", displayKey: "SAP-200", title: "Explicit linked issue" }}
        onBound={() => {}}
        onCancel={() => {}}
        onCreated={() => {}}
        onRefresh={() => {}}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('value="SAP-200: Explicit linked issue"');
  });
});

describe("MR-10B Zone B Refetch Storm mitigation (P1.6a, P1.6c, P2.10)", () => {
  it("P1.6a: planPostConfirmRefreshes suppresses manual refetch cascade and refreshes transports only on createdTransport", () => {
    expect(planPostConfirmRefreshes({ state: "confirmed" })).toEqual({
      refreshObjectChanges: false,
      refreshLocalList: false,
      refreshShellMetrics: false,
      reloadApprovals: false,
      refreshTransports: false,
    });
    expect(
      planPostConfirmRefreshes({ state: "confirmed", createdTransport: "DEVK900123" }),
    ).toEqual({
      refreshObjectChanges: false,
      refreshLocalList: false,
      refreshShellMetrics: false,
      reloadApprovals: false,
      refreshTransports: true,
    });
  });

  it("P1.6c: shouldRefreshTransportsOnOperationsChanged skips transport RPC when transports tab is inactive and TR set is unchanged", () => {
    expect(
      shouldRefreshTransportsOnOperationsChanged({
        activeTab: "objects",
        transportKey: "DEVK900100,DEVK900101",
        lastLoadedTransportKey: "DEVK900100,DEVK900101",
      }),
    ).toBe(false);

    expect(
      shouldRefreshTransportsOnOperationsChanged({
        activeTab: "transports",
        transportKey: "DEVK900100,DEVK900101",
        lastLoadedTransportKey: "DEVK900100,DEVK900101",
      }),
    ).toBe(true);

    expect(
      shouldRefreshTransportsOnOperationsChanged({
        activeTab: "objects",
        transportKey: "DEVK900100,DEVK900102",
        lastLoadedTransportKey: "DEVK900100,DEVK900101",
      }),
    ).toBe(true);
  });

  it("P2.10: shouldRefreshPackagesOnPoll respects TTL and isWorktreeDocumentVisible pauses when hidden", () => {
    const t0 = 1_000_000;
    expect(shouldRefreshPackagesOnPoll(null, t0)).toBe(true);
    expect(shouldRefreshPackagesOnPoll(t0, t0 + 15_000)).toBe(false);
    expect(shouldRefreshPackagesOnPoll(t0, t0 + WORKTREE_PACKAGES_POLL_TTL_MS - 1)).toBe(false);
    expect(shouldRefreshPackagesOnPoll(t0, t0 + WORKTREE_PACKAGES_POLL_TTL_MS)).toBe(true);

    const originalDocument = globalThis.document;
    try {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: { visibilityState: "hidden" },
      });
      expect(isWorktreeDocumentVisible()).toBe(false);

      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: { visibilityState: "visible" },
      });
      expect(isWorktreeDocumentVisible()).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  });

  it("nextWorktreePollDelayMs backs off exponentially from 60s up to the 300s cap", () => {
    expect(WORKTREE_POLL_BASE_INTERVAL_MS).toBe(60_000);
    expect(WORKTREE_POLL_MAX_INTERVAL_MS).toBe(300_000);
    expect(nextWorktreePollDelayMs(-1)).toBe(60_000);
    expect(nextWorktreePollDelayMs(0)).toBe(60_000);
    expect(nextWorktreePollDelayMs(1)).toBe(120_000);
    expect(nextWorktreePollDelayMs(2)).toBe(240_000);
    expect(nextWorktreePollDelayMs(3)).toBe(300_000);
    expect(nextWorktreePollDelayMs(10)).toBe(300_000);
  });

  it("createWorktreePollController applies backoff, resets on operations change, throttles wake events, and stops cleanly", () => {
    vi.useFakeTimers();
    try {
      let visible = true;
      let ticks = 0;
      let fakeNow = 1_000_000;
      const advance = (ms: number) => {
        fakeNow += ms;
        vi.advanceTimersByTime(ms);
      };
      const controller = createWorktreePollController({
        onTick: () => {
          ticks += 1;
        },
        isVisible: () => visible,
        now: () => fakeNow,
      });

      controller.start();
      advance(60_000);
      expect(ticks).toBe(1);

      // Exponential backoff: next tick is at 120s.
      advance(60_000);
      expect(ticks).toBe(1);
      advance(60_000);
      expect(ticks).toBe(2);

      // Reset backoff (e.g. on sap.operations.changed) schedules next tick back at 60s.
      controller.resetBackoff();
      advance(60_000);
      expect(ticks).toBe(3);

      // Simultaneous visibilitychange + focus within throttle window only triggers one wake refresh.
      visible = false;
      controller.handleVisibilityChange();
      advance(10_000);
      expect(ticks).toBe(3);

      visible = true;
      controller.handleVisibilityChange();
      expect(ticks).toBe(4);
      advance(WORKTREE_FOCUS_REFRESH_THROTTLE_MS - 1);
      controller.handleWindowFocus();
      expect(ticks).toBe(4);

      controller.stop();
      advance(WORKTREE_POLL_MAX_INTERVAL_MS * 2);
      expect(ticks).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("MR-10B loading states & visual invariants", () => {
  it("TransportStmsBadge renders without raw Tailwind colors or thick left borders", () => {
    clearStmsImportHistoryCache();
    const html = renderToStaticMarkup(
      <TransportStmsBadge client={createStubClient()} transport="DEVK900123" workspaceId="ws-1" />,
    );
    expect(html).not.toContain("STMS …");
    expect(html).not.toMatch(/\b(?:emerald|amber|rose|green|red|yellow)-\d{2,3}\b/);
    expect(html).not.toMatch(/\bborder-l-[234]\b/);
  });

  it("TransportExportProgress uses unified SapPhasedProgressBar card variant", () => {
    const html = renderToStaticMarkup(
      <TransportExportProgress done={2} number="DEVK900123" total={5} />,
    );
    expect(html).toContain('data-slot="sap-phased-progress"');
    expect(html).toContain('data-variant="card"');
    expect(html).toContain("40%");
  });
});
