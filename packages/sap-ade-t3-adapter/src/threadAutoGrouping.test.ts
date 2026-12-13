import { ThreadGroup } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  SAP_ADE_AUTO_GROUP_CTS_PREFIX,
  SAP_ADE_AUTO_GROUP_ID_PREFIX,
  SAP_ADE_AUTO_GROUP_JIRA_PREFIX,
  buildSapAdeAutoGroupCommandId,
  buildSapAdeThreadGroupId,
  computeSapThreadAutoGroupPlan,
  createSapThreadAutoGroupSerializer,
  formatSapAdeThreadGroupName,
  isSapAdeAutoThreadGroupId,
} from "./threadAutoGrouping.ts";

const decodeThreadGroup = Schema.decodeUnknownSync(ThreadGroup);

describe("SAP ADE thread auto-grouping", () => {
  it("prioritizes jiraKey over transportId and unifies ERP + EWM threads across projects", () => {
    const erpPlan = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-erp",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: null,
        issues: [
          {
            tracker: "sap-transport",
            key: "ed1k900123",
            displayKey: "ED1K900123",
            title: "ERP transport",
          },
          {
            tracker: "jira",
            key: "lt-1234",
            displayKey: "lt-1234",
            title: "Order pricing engine",
          },
        ],
      },
    });

    expect(erpPlan).not.toBeNull();
    expect(erpPlan!.kind).toBe("jira");
    expect(erpPlan!.key).toBe("LT-1234");
    expect(erpPlan!.group).toEqual({
      id: "sap-ade_jira_LT-1234",
      name: "LT-1234 · Order pricing engine",
    });
    expect(erpPlan!.expectedGroup).toBeNull();
    expect(erpPlan!.commandId).toBe("sap-ade-auto-group:thread-erp:sap-ade_jira_LT-1234");
    expect(() => decodeThreadGroup(erpPlan!.group)).not.toThrow();

    // Second thread from an EWM project shares the same Jira key and reuses the active group's name.
    const ewmPlan = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-ewm",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: null,
        issues: [
          {
            tracker: "jira",
            key: "LT-1234",
            displayKey: "LT-1234",
            title: "Different title on EWM",
          },
        ],
      },
      activeThreads: [
        {
          id: "thread-erp",
          archivedAt: null,
          deletedAt: null,
          group: erpPlan!.group,
        },
      ],
    });

    expect(ewmPlan).not.toBeNull();
    expect(ewmPlan!.group).toEqual({
      id: "sap-ade_jira_LT-1234",
      name: "LT-1234 · Order pricing engine",
    });
    expect(() => decodeThreadGroup(ewmPlan!.group)).not.toThrow();
  });

  it("falls back to transportId when no Jira key exists and ignores temporary $ transports", () => {
    const tempOnly = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-temp",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: null,
        issues: [
          {
            tracker: "sap-transport",
            key: "$NEW_TRANSPORT",
            displayKey: "$NEW_TRANSPORT",
            title: "Pending",
          },
        ],
      },
      hint: { transportId: "$TMP" },
    });
    expect(tempOnly).toBeNull();

    const ctsPlan = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-cts",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: null,
        issues: [
          {
            tracker: "sap-transport",
            key: "ed1k900123",
            displayKey: "ed1k900123",
            title: "ED1K900123: Pricing hotfix",
          },
        ],
      },
    });

    expect(ctsPlan).not.toBeNull();
    expect(ctsPlan!.kind).toBe("cts");
    expect(ctsPlan!.group).toEqual({
      id: "sap-ade_cts_ED1K900123",
      name: "ED1K900123 · Pricing hotfix",
    });
    expect(ctsPlan!.expectedGroup).toBeNull();
    expect(ctsPlan!.commandId).toBe("sap-ade-auto-group:thread-cts:sap-ade_cts_ED1K900123");
    expect(() => decodeThreadGroup(ctsPlan!.group)).not.toThrow();
  });

  it("upgrades an auto CTS group to an auto Jira group using expectedGroup", () => {
    const previousCtsGroup = {
      id: "sap-ade_cts_ED1K900123",
      name: "ED1K900123 · Pricing hotfix",
    };

    const upgrade = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-1",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: previousCtsGroup,
        issues: [
          {
            tracker: "sap-transport",
            key: "ED1K900123",
            displayKey: "ED1K900123",
            title: "Pricing hotfix",
          },
          {
            tracker: "jira",
            key: "LT-4821",
            displayKey: "LT-4821",
            title: "Order Pricing",
          },
        ],
      },
    });

    expect(upgrade).not.toBeNull();
    expect(upgrade!.group).toEqual({
      id: "sap-ade_jira_LT-4821",
      name: "LT-4821 · Order Pricing",
    });
    expect(upgrade!.expectedGroup).toEqual(previousCtsGroup);
    expect(upgrade!.commandId).toBe("sap-ade-auto-group:thread-1:sap-ade_jira_LT-4821");
    expect(() => decodeThreadGroup(upgrade!.group)).not.toThrow();
  });

  it("never overwrites a manual user group and stays idempotent when already in target group", () => {
    const manual = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-manual",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: { id: "user-custom-group", name: "My manual group" },
        issues: [
          { tracker: "jira", key: "LT-999", displayKey: "LT-999", title: "Should not move" },
        ],
      },
    });
    expect(manual).toBeNull();

    const alreadyGrouped = computeSapThreadAutoGroupPlan({
      thread: {
        id: "thread-same",
        isListedTopLevel: true,
        archivedAt: null,
        deletedAt: null,
        group: { id: "sap-ade_jira_LT-999", name: "LT-999 · Existing" },
        issues: [{ tracker: "jira", key: "LT-999", displayKey: "LT-999", title: "Changed title" }],
      },
    });
    expect(alreadyGrouped).toBeNull();
  });

  it("skips non-listed, archived, or deleted threads", () => {
    const issue = [{ tracker: "jira", key: "LT-10", displayKey: "LT-10", title: "Test" }];
    expect(
      computeSapThreadAutoGroupPlan({
        thread: {
          id: "t-subagent",
          isListedTopLevel: false,
          archivedAt: null,
          deletedAt: null,
          group: null,
          issues: issue,
        },
      }),
    ).toBeNull();
    expect(
      computeSapThreadAutoGroupPlan({
        thread: {
          id: "t-archived",
          isListedTopLevel: true,
          archivedAt: "2026-01-01T00:00:00.000Z",
          deletedAt: null,
          group: null,
          issues: issue,
        },
      }),
    ).toBeNull();
    expect(
      computeSapThreadAutoGroupPlan({
        thread: {
          id: "t-deleted",
          isListedTopLevel: true,
          archivedAt: null,
          deletedAt: "2026-01-01T00:00:00.000Z",
          group: null,
          issues: issue,
        },
      }),
    ).toBeNull();
  });

  it("produces schema-valid ThreadGroup ids and names for long keys, special chars, and control chars", () => {
    const longKey = `VERY_LONG_PROJECT_KEY:${"A".repeat(80)}-99999`;
    const id = buildSapAdeThreadGroupId("jira", longKey);
    expect(id.startsWith(SAP_ADE_AUTO_GROUP_JIRA_PREFIX)).toBe(true);
    expect(id.length).toBeLessThanOrEqual(64);
    expect(id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(isSapAdeAutoThreadGroupId(id)).toBe(true);
    expect(buildSapAdeThreadGroupId("jira", longKey)).toBe(id);

    const ctsId = buildSapAdeThreadGroupId("cts", "ed1k900123");
    expect(ctsId.startsWith(SAP_ADE_AUTO_GROUP_CTS_PREFIX)).toBe(true);
    expect(ctsId.startsWith(SAP_ADE_AUTO_GROUP_ID_PREFIX)).toBe(true);

    const name = formatSapAdeThreadGroupName(
      "LT-1234",
      "Line 1\u0000\n\tLine 2 " + "🚀".repeat(50),
    );
    expect(name.length).toBeLessThanOrEqual(80);
    expect(name).toMatch(/^[^\p{Cc}]+$/u);
    expect(() => decodeThreadGroup({ id, name })).not.toThrow();

    expect(formatSapAdeThreadGroupName("LT-1234", "")).toBe("LT-1234");
    expect(formatSapAdeThreadGroupName("LT-1234", "LT-1234")).toBe("LT-1234");
    expect(formatSapAdeThreadGroupName("LT-1234", "lt-1234 · Pricing")).toBe("LT-1234 · Pricing");

    // Deterministic commandId prevents re-grouping after a user manually ungroups the thread.
    const cmd1 = buildSapAdeAutoGroupCommandId("thread-x", "sap-ade_jira_LT-1234");
    const cmd2 = buildSapAdeAutoGroupCommandId("thread-x", "sap-ade_jira_LT-1234");
    expect(cmd1).toBe("sap-ade-auto-group:thread-x:sap-ade_jira_LT-1234");
    expect(cmd1).toBe(cmd2);
  });

  it("serializes concurrent triggers per threadId and coalesces follow-up hints", async () => {
    const serializer = createSapThreadAutoGroupSerializer();
    let active = 0;
    let maxActive = 0;
    const seenHints: Array<Record<string, string | undefined> | undefined> = [];
    const gate = Promise.withResolvers<void>();

    const first = serializer.run("thread-race", { transportId: "ED1K900123" }, async (hint) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      seenHints.push(hint ? { ...hint } : undefined);
      if (seenHints.length === 1) {
        await gate.promise;
      }
      active -= 1;
      return true;
    });

    const second = serializer.run("thread-race", { jiraKey: "LT-42" }, async () => {
      throw new Error("should coalesce into the active runner loop");
    });

    const third = serializer.run("thread-race", { jiraTitle: "Unified" }, async () => {
      throw new Error("should coalesce into the active runner loop");
    });

    gate.resolve();
    const results = await Promise.all([first, second, third]);

    expect(maxActive).toBe(1);
    expect(results).toEqual([true, true, true]);
    expect(seenHints).toEqual([
      { transportId: "ED1K900123" },
      { transportId: "ED1K900123", jiraKey: "LT-42", jiraTitle: "Unified" },
    ]);
  });
});
