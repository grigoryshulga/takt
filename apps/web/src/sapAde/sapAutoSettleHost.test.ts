import { createAutoSettleCoordinator } from "@sap-ade/ui/auto-settle";
import { useSapStore } from "@sap-ade/ui/store";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { handleSapStmsAutoSettleEvent, undoSapAutoSettle } from "./sapAutoSettleHost";

describe("sapAutoSettleHost", () => {
  afterEach(() => {
    useSapStore.getState().setWorkflowSettings({
      autoSettleTrigger: "off",
      autoSettleAction: "settle",
    });
  });

  it("reads auto-settle policy from store, executes when safe, and supports undo", async () => {
    useSapStore.getState().setWorkflowSettings({
      autoSettleTrigger: "after_test",
      autoSettleAction: "settle_archive",
    });
    const coordinator = createAutoSettleCoordinator();
    const applied: string[] = [];
    const restored: string[] = [];

    const result = await handleSapStmsAutoSettleEvent({
      coordinator,
      threads: [
        {
          threadId: "t-erp",
          agentState: "idle",
          pendingApprovals: 0,
          dirtyWorktree: false,
          status: "open",
        },
      ],
      route: [{ env: "TEST", state: "ok", rc: 0, importedAt: "2026-12-13T10:00:00Z" }],
      apply: (entries, action) => {
        applied.push(`${action}:${entries.map((entry) => entry.threadId).join(",")}`);
      },
    });

    expect(result.executed).toBe(true);
    if (!result.executed) return;
    expect(applied).toEqual(["settle_archive:t-erp"]);

    const undo = await undoSapAutoSettle(
      result.record.token,
      (entries) => {
        restored.push(entries.map((entry) => entry.threadId).join(","));
      },
      coordinator,
    );
    expect(undo.ok).toBe(true);
    expect(restored).toEqual(["t-erp"]);
  });

  it("blocks auto-settle when any thread in the group has pending approvals or active agent", async () => {
    useSapStore.getState().setWorkflowSettings({
      autoSettleTrigger: "after_test",
      autoSettleAction: "settle",
    });
    const result = await handleSapStmsAutoSettleEvent({
      threads: [
        {
          threadId: "t-1",
          agentState: "running",
          pendingApprovals: 1,
          dirtyWorktree: false,
        },
      ],
      route: [{ env: "TEST", state: "ok", rc: 0 }],
      apply: () => {},
    });
    expect(result.executed).toBe(false);
    if (result.executed) return;
    expect(result.decision.reasons).toContain("agent_active");
    expect(result.decision.reasons).toContain("pending_approvals");
  });
});
