import { describe, expect, it } from "@effect/vitest";
import type { SapUiTopic } from "@sap-ade/core/ports";

import { createSapAdeUiBridge } from "./uiBridge.ts";
import type { SapAdePushTopic } from "../protocol.ts";
import { runWithSapAdeRpcCaller } from "./workspaceT3.ts";

describe("SAP ADE UI bridge port", () => {
  it("registers and invokes core RPC handlers", async () => {
    const bridge = createSapAdeUiBridge({ publish: () => undefined });
    bridge.port.handleRpc("sap.context", async (input, ctx) => ({
      data: { input, caller: ctx.caller },
    }));
    const result = await bridge.invoke(
      "sap.context",
      { workspaceId: "wt-1" },
      { caller: { surface: "panel", workspaceId: "wt-1" } },
    );
    expect(result).toEqual({
      data: {
        input: { workspaceId: "wt-1" },
        caller: { surface: "panel", workspaceId: "wt-1" },
      },
    });
  });

  it("turns thrown handler errors into redacted envelopes", async () => {
    const bridge = createSapAdeUiBridge({ publish: () => undefined });
    bridge.port.handleRpc("sap.operations.confirm", async () => {
      throw new Error("failed with Bearer abc.def.ghi");
    });
    const result = await bridge.invoke("sap.operations.confirm", {}, {});
    expect(result).toEqual({ error: "failed with Bearer [redacted]" });
  });

  it("reports unknown methods without throwing", async () => {
    const bridge = createSapAdeUiBridge({ publish: () => undefined });
    expect(await bridge.invoke("sap.missing", {}, {})).toEqual({
      error: "Unknown SAP ADE RPC: sap.missing",
    });
  });

  it("publishes notifications, navigation and status items", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bridge = createSapAdeUiBridge({
      publish: (topic, payload) => events.push([topic, payload]),
      now: () => 1_000,
    });
    const { status, panel } = await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: true, caller: { workspaceId: "wt-1" } },
      async () => {
        bridge.port.postEvent("sap.agent.changed", { workspaceId: "wt-1", pending: 2 });
        await bridge.port.notify({ title: "SAP", body: "Prepared", tone: "info" });
        const result = await bridge.port.updateStatusBar?.([
          { id: "sap-approvals", text: "2", visible: true, tone: "warning" },
        ]);
        const opened = await bridge.port.openPanel?.("sap");
        return { status: result, panel: opened };
      },
    );
    expect(events[0]).toEqual(["sap.agent.changed", { workspaceId: "wt-1", pending: 2 }]);
    expect(events[1]).toEqual([
      "sap.notification",
      {
        title: "SAP",
        body: "Prepared",
        message: "Prepared",
        tone: "info",
        workspaceId: "wt-1",
      },
    ]);
    expect(events[2]?.[0]).toBe("sap.status.changed");
    expect(events[2]?.[1]).toMatchObject({
      workspaceId: "wt-1",
      pendingApprovals: 2,
      id: "sap-approvals",
    });
    expect(status).toEqual({ allSucceeded: true });
    expect(bridge.statusItems("wt-1")).toHaveLength(1);
    expect(panel).toEqual({ opened: true });
    expect(events.at(-1)?.[0]).toBe("sap.navigation");
  });

  it("runs registered commands and rejects unknown ones", async () => {
    const bridge = createSapAdeUiBridge({ publish: () => undefined });
    bridge.port.registerCommand?.("sap.openSettings", async () => ({ opened: true }));
    expect(await bridge.runCommand("sap.openSettings", undefined, {})).toEqual({ opened: true });
    await expect(bridge.runCommand("sap.missing", undefined, {})).rejects.toThrow(
      "Unknown SAP ADE command: sap.missing",
    );
  });

  it("uses the RPC caller workspace for status frames without a prior event", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bridge = createSapAdeUiBridge({
      publish: (topic, payload) => events.push([topic, payload]),
    });
    await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: true, caller: { workspaceId: "wt-rpc" } },
      () =>
        bridge.port.updateStatusBar?.([{ id: "agent-mcp", text: "3", visible: true }]) ??
        Promise.resolve({ allSucceeded: true }),
    );
    expect(events[0]?.[1]).toMatchObject({
      workspaceId: "wt-rpc",
      activeAgentRequests: 3,
      id: "agent-mcp",
    });
  });

  it("preserves an uncertain reviewState from a stateful handler", async () => {
    const bridge = createSapAdeUiBridge({ publish: () => undefined });
    bridge.port.handleRpc("sap.diff.approve", async () => {
      throw Object.assign(new Error("SAP did not answer."), { reviewState: "unknown" });
    });
    expect(await bridge.invoke("sap.diff.approve", {}, {})).toEqual({
      error: "SAP did not answer.",
      reviewState: "unknown",
    });
  });

  it("forwards sap.operations.progress with workspace scoping and zero secret leakage", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bridge = createSapAdeUiBridge({
      publish: (topic, payload) => events.push([topic, payload]),
    });

    await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: true, caller: { workspaceId: "wt:progress-1" } },
      async () => {
        bridge.port.postEvent("sap.operations.progress", {
          planId: "plan-42",
          kind: "batch",
          phase: "step_failed",
          state: "partial_stopped",
          stepIndex: 1,
          totalSteps: 3,
          objectName: "ZCL_ORDERS",
          objectType: "CLAS",
          stepStates: ["confirmed", "failed_preflight", "unattempted"],
          pct: 33,
          task: "DEVK900123",
          errorMessage:
            "Auth failed Bearer secret.jwt.token password=sap-secret https://dev:topsecret@sap.local/sap",
          credentials: { user: "DEV", password: "raw-password" },
        });
      },
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.[0]).toBe("sap.operations.progress");
    const payload = events[0]?.[1];
    expect(payload).toMatchObject({
      workspaceId: "wt:progress-1",
      planId: "plan-42",
      kind: "batch",
      phase: "step_failed",
      state: "partial_stopped",
      stepIndex: 1,
      totalSteps: 3,
      objectName: "ZCL_ORDERS",
      objectType: "CLAS",
      stepStates: ["confirmed", "failed_preflight", "unattempted"],
      pct: 33,
      task: "DEVK900123",
      credentials: "[redacted]",
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("secret.jwt.token");
    expect(serialized).not.toContain("sap-secret");
    expect(serialized).not.toContain("topsecret");
    expect(serialized).not.toContain("raw-password");
  });

  it("keeps SapUiTopic assignable to SapAdePushTopic at compile time", () => {
    type AssertSapUiTopicIsPushTopic = SapUiTopic extends SapAdePushTopic ? true : never;
    const isAssignable: AssertSapUiTopicIsPushTopic = true;
    const toPushTopic = (topic: SapUiTopic): SapAdePushTopic => topic;
    const bugReportTopics: readonly SapUiTopic[] = [
      "sap.bugReport.pending",
      "sap.bugReport.updated",
      "sap.bugReport.submitted",
    ];
    expect(isAssignable).toBe(true);
    expect(bugReportTopics.map(toPushTopic)).toEqual(bugReportTopics);
  });

  it("forwards sap.bugReport.* events with RPC caller workspaceId and secret redaction", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bridge = createSapAdeUiBridge({
      publish: (topic, payload) => events.push([topic, payload]),
    });
    const bugReportTopics = [
      "sap.bugReport.pending",
      "sap.bugReport.updated",
      "sap.bugReport.submitted",
    ] as const satisfies readonly SapUiTopic[];

    await runWithSapAdeRpcCaller(
      { sessionId: "session", canOperate: true, caller: { workspaceId: "wt:bug-1" } },
      async () => {
        for (const topic of bugReportTopics) {
          bridge.port.postEvent(topic, {
            reportId: `rep-${topic}`,
            status: topic.replace("sap.bugReport.", ""),
            mode: "confirm",
            error:
              "Auth failed Bearer secret.jwt.token password=sap-secret https://dev:topsecret@sap.local/sap",
            credentials: { user: "DEV", password: "raw-password" },
          });
        }
      },
    );

    expect(events).toHaveLength(3);
    expect(events.map(([topic]) => topic)).toEqual(bugReportTopics);
    for (const [topic, payload] of events) {
      expect(payload).toMatchObject({
        workspaceId: "wt:bug-1",
        reportId: `rep-${topic}`,
        mode: "confirm",
        credentials: "[redacted]",
      });
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain("secret.jwt.token");
      expect(serialized).not.toContain("sap-secret");
      expect(serialized).not.toContain("topsecret");
      expect(serialized).not.toContain("raw-password");
    }
  });
});
