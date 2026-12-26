import { describe, expect, it } from "vite-plus/test";
import {
  buildSapAdeThreadGroupId,
  computeSapThreadAutoGroupPlan,
  createSapThreadAutoGroupSerializer,
  formatSapAdeThreadGroupName,
} from "./threadAutoGrouping.ts";

describe("threadAutoGrouping", () => {
  it("prioritizes Jira over CTS, preserves manual groups, and reuses existing group names", () => {
    expect(buildSapAdeThreadGroupId("jira", "LT-123")).toBe("sap-ade_jira_LT-123");
    expect(buildSapAdeThreadGroupId("cts", "s4dk900123")).toBe("sap-ade_cts_S4DK900123");
    expect(formatSapAdeThreadGroupName("LT-123", "LT-123: Pricing fix")).toBe(
      "LT-123 · Pricing fix",
    );

    const manual = computeSapThreadAutoGroupPlan({
      thread: {
        id: "t1",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: { id: "custom-1", name: "Manual" },
      },
      hint: { jiraKey: "LT-123" },
    });
    expect(manual).toBeNull();

    const plan = computeSapThreadAutoGroupPlan({
      thread: {
        id: "t1",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: { id: "sap-ade_cts_S4DK900123", name: "S4DK900123" },
      },
      activeThreads: [
        {
          id: "t2",
          deletedAt: null,
          archivedAt: null,
          group: { id: "sap-ade_jira_LT-123", name: "LT-123 · Shared" },
        },
      ],
      hint: { jiraKey: "LT-123", transportId: "S4DK900123" },
    });
    expect(plan?.group).toEqual({ id: "sap-ade_jira_LT-123", name: "LT-123 · Shared" });
  });

  it("serializes concurrent runs per threadId and coalesces hints", async () => {
    const ser = createSapThreadAutoGroupSerializer();
    const seen: Array<string | undefined> = [];
    const p1 = ser.run("t1", { transportId: "S4DK900123" }, async (h) => {
      seen.push(h?.jiraKey ?? h?.transportId);
      await Promise.resolve();
      return true;
    });
    const p2 = ser.run("t1", { jiraKey: "LT-123" }, async () => true);
    await Promise.all([p1, p2]);
    expect(seen).toEqual(["S4DK900123", "LT-123"]);
  });
});
