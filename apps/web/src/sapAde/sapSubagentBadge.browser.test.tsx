import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { useSapStore } from "@sap-ade/ui/store";
import type { SapBindingsSummaryMap, SapSidebarBindingSummary } from "@sap-ade/ui/types";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { useRightPanelStore } from "../rightPanelStore";
import { SapSubagentBadge } from "../sapAde";
import {
  findSapBindingByWorktreePath,
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
  subscribeSapBindingsSummary,
  type SapBindingsWsLike,
} from "./sapBindingsStore";
import { SapSubagentBadgeContent } from "./sapSubagentBadge";

function makeSummary(overrides: Partial<SapSidebarBindingSummary> = {}): SapSidebarBindingSummary {
  return {
    workspaceId: "ws-sub-s4d",
    worktreePath: "/worktrees/sub-s4d-pricing",
    profileId: "prof-s4d-100",
    profileLabel: "S4D Dev",
    systemId: "S4D",
    client: "100",
    environmentTone: "dev",
    readOnly: false,
    transports: [
      {
        trkorr: "ED1K900142",
        status: "D",
        description: "LT-4821 Order pricing",
        objectCount: 4,
        isPrimary: true,
      },
    ],
    pendingApprovals: 0,
    collisionCount: 0,
    collisionTargets: [],
    lockCount: 0,
    heldLocks: [],
    ...overrides,
  };
}

function useCleanBrowserState(): Disposable {
  document.documentElement.removeAttribute("data-theme-preset");
  document.documentElement.classList.remove("dark");
  useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
  useRightPanelStore.setState({ byThreadKey: {} });
  resetSapBindingsStoreForTests();
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("data-theme-preset");
      document.documentElement.classList.remove("dark");
      useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
      useRightPanelStore.setState({ byThreadKey: {} });
      resetSapBindingsStoreForTests();
    },
  };
}

describe("SapSubagentBadge browser behavior and Takt Classic Light/Dark rendering", () => {
  const envId = EnvironmentId.make("env-subagent-sap");
  const panelRef = scopeThreadRef(envId, ThreadId.make("thread-parent"));

  it("renders CTS, held SAP locks, pending approvals, opens SAP panel without propagating row click, and never renders QAS", async () => {
    using _cleanup = useCleanBrowserState();
    const rowClick = vi.fn();
    const summary = makeSummary({
      environmentTone: "dev",
      transports: [
        {
          trkorr: "ED1K900142",
          status: "D",
          description: "LT-4821 Order pricing",
          objectCount: 4,
          isPrimary: true,
        },
        {
          trkorr: "ED1K900143",
          status: "D",
          description: "Secondary",
          objectCount: 1,
          isPrimary: false,
        },
      ],
      lockCount: 2,
      heldLocks: ["CLAS ZCL_ORDER_SERVICE", "TABL ZORDER_PRICING"],
      pendingApprovals: 3,
    });

    await using screen = await render(
      <TooltipProvider>
        <div className="bg-background p-4 text-foreground">
          <button
            type="button"
            data-testid="parent-subagent-row"
            className="flex w-96 items-center gap-1.5 rounded-md border border-border px-2 py-1.5"
            onClick={rowClick}
          >
            <span className="truncate text-sm font-medium">Refactor discount engine</span>
            <SapSubagentBadgeContent summary={summary} panelRef={panelRef} />
          </button>
        </div>
      </TooltipProvider>,
    );

    const badge = screen.getByTestId("sap-subagent-badge");
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveAttribute("data-sap-tone", "dev");
    await expect.element(screen.getByTestId("sap-subagent-cts")).toHaveTextContent("ED1K900142");
    await expect.element(screen.getByTestId("sap-subagent-locks")).toHaveTextContent("2");
    await expect
      .element(screen.getByTestId("sap-subagent-pending-approvals"))
      .toHaveTextContent("●3");

    const label = badge.element().getAttribute("aria-label") ?? "";
    expect(label).toContain("SAP DEV S4D/100");
    expect(label).toContain("CTS ED1K900142 +1");
    expect(label).toContain("CLAS ZCL_ORDER_SERVICE, TABL ZORDER_PRICING");
    expect(label).toContain("Ожидают подтверждения: 3");
    expect(label).not.toMatch(/\bQAS\b/i);

    await userEvent.click(badge);
    expect(rowClick).not.toHaveBeenCalled();
    expect(
      useRightPanelStore.getState().byThreadKey[`${envId}:thread-parent`]?.activeSurfaceId,
    ).toBe("sap");
    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-sub-s4d");
    expect(useSapStore.getState().byWorkspaceId["ws-sub-s4d"]?.worktreeTab).toBe("objects");
  });

  it("opens objects tab when pendingApprovals is 0, falls back to collisions when lockCount is 0, and normalizes legacy qas to test", async () => {
    using _cleanup = useCleanBrowserState();
    const summary = makeSummary({
      environmentTone: "qas" as unknown as SapSidebarBindingSummary["environmentTone"],
      systemId: "S4T",
      client: "200",
      profileLabel: "S4T Test",
      transports: [
        {
          trkorr: "ET1K900201",
          status: "R",
          description: "Released transport",
          objectCount: 2,
          isPrimary: true,
        },
      ],
      lockCount: 0,
      heldLocks: [],
      collisionCount: 2,
      collisionTargets: ["CLAS ZCL_SHARED_A", "CLAS ZCL_SHARED_B"],
      pendingApprovals: 0,
    });

    await using screen = await render(
      <TooltipProvider>
        <div className="bg-background p-4 text-foreground">
          <SapSubagentBadgeContent summary={summary} panelRef={panelRef} />
        </div>
      </TooltipProvider>,
    );

    const badge = screen.getByTestId("sap-subagent-badge");
    await expect.element(badge).toHaveAttribute("data-sap-tone", "test");
    await expect.element(screen.getByTestId("sap-subagent-cts")).toHaveTextContent("ET1K900201✓");
    await expect.element(screen.getByTestId("sap-subagent-collisions")).toHaveTextContent("2");
    expect(badge.element().getAttribute("aria-label")).toContain("SAP TEST S4T/200");
    expect(badge.element().getAttribute("aria-label")).not.toMatch(/\bQAS\b/i);

    await userEvent.click(badge);
    expect(useSapStore.getState().byWorkspaceId["ws-sub-s4d"]?.worktreeTab).toBe("objects");
  });

  it("renders cleanly in Takt Classic Light and Dark themes with non-zero semantic geometry", async () => {
    using _cleanup = useCleanBrowserState();
    const devSummary = makeSummary({
      lockCount: 2,
      heldLocks: ["CLAS ZCL_ORDER_SERVICE"],
      pendingApprovals: 1,
    });
    const testSummary = makeSummary({
      workspaceId: "ws-sub-test",
      environmentTone: "test",
      systemId: "S4T",
      client: "200",
      profileLabel: "S4T Test",
      transports: [],
      lockCount: 0,
      collisionCount: 1,
      collisionTargets: ["INTF ZIF_PRICING"],
    });
    const prdSummary = makeSummary({
      workspaceId: "ws-sub-prd",
      environmentTone: "prd",
      systemId: "S4P",
      client: "300",
      profileLabel: "S4P Prod",
      transports: [
        {
          trkorr: "EP1K900555",
          status: "R",
          description: "Prod snapshot",
          objectCount: 1,
          isPrimary: true,
        },
      ],
    });

    for (const mode of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme-preset", "takt-classic");
      document.documentElement.classList.toggle("dark", mode === "dark");

      await using screen = await render(
        <TooltipProvider>
          <div
            data-testid={`takt-classic-${mode}`}
            className="flex w-[420px] flex-col gap-2 bg-background p-3 text-foreground"
          >
            <div className="flex items-center gap-1.5 rounded-md px-2 py-1.5">
              <span className="min-w-0 truncate text-sm font-medium">ERP Order Pricing</span>
              <SapSubagentBadgeContent summary={devSummary} panelRef={panelRef} />
            </div>
            <div className="flex items-center gap-1.5 rounded-md px-2 py-1.5">
              <span className="min-w-0 truncate text-sm font-medium">EWM Pick Hook</span>
              <SapSubagentBadgeContent summary={testSummary} panelRef={panelRef} />
            </div>
            <div className="flex items-center gap-1.5 rounded-md px-2 py-1.5">
              <span className="min-w-0 truncate text-sm font-medium">PRD Read-Only Audit</span>
              <SapSubagentBadgeContent summary={prdSummary} panelRef={panelRef} />
            </div>
          </div>
        </TooltipProvider>,
      );

      const container = screen.getByTestId(`takt-classic-${mode}`).element() as HTMLElement;
      const badges = container.querySelectorAll<HTMLElement>('[data-testid="sap-subagent-badge"]');
      expect(badges.length).toBe(3);
      for (const badge of badges) {
        const rect = badge.getBoundingClientRect();
        expect(rect.width).toBeGreaterThan(24);
        expect(rect.height).toBeGreaterThan(12);
        expect(rect.height).toBeLessThanOrEqual(24);
      }
      expect(container.textContent).not.toMatch(/\bQAS\b/i);
    }
  });

  it("returns null with zero DOM noise when SAP ADE is unavailable or worktree has no binding", async () => {
    using _cleanup = useCleanBrowserState();
    await using screen = await render(
      <div data-testid="empty-slot">
        <SapSubagentBadge threadRef={panelRef} child={{ worktreePath: "/worktrees/unbound" }} />
        <SapSubagentBadge threadRef={panelRef} child={null} />
      </div>,
    );
    const slot = screen.getByTestId("empty-slot").element() as HTMLElement;
    expect(slot.childElementCount).toBe(0);
    expect(slot.textContent).toBe("");
  });

  it("propagates lockCount and heldLocks through sapBindingsStore", async () => {
    using _cleanup = useCleanBrowserState();
    const connection: SapConnectionConfig = {
      environmentId: envId,
      httpBaseUrl: "http://localhost:3773",
    };
    const payload: SapBindingsSummaryMap = {
      "/worktrees/sub-s4d-pricing/": makeSummary({
        lockCount: 2,
        heldLocks: ["CLAS ZCL_A", "TABL ZTAB_B"],
      }),
    };
    setSapBindingsStoreDepsForTests({
      debounceMs: 5,
      fetch: vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, data: payload }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ) as unknown as typeof fetch,
      createWebSocket: () =>
        ({
          close: vi.fn(),
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
        }) satisfies SapBindingsWsLike,
    });

    const unsub = subscribeSapBindingsSummary(envId, connection, vi.fn());
    await vi.waitFor(() => {
      const bound = findSapBindingByWorktreePath(envId, "/worktrees/sub-s4d-pricing");
      expect(bound?.lockCount).toBe(2);
      expect(bound?.heldLocks).toEqual(["CLAS ZCL_A", "TABL ZTAB_B"]);
    });
    unsub();
  });
});
