import { describe, expect, it, vi } from "vite-plus/test";
import {
  createSapAgentEventDeduplicator,
  createSapContextSynchronizer,
  deriveSapAgentActionEventKey,
  deriveSapUiModelContext,
  dispatchSapAgentActionViaNav,
  formatSapAgentActionMessage,
  normalizeSapLandscapeEnv,
  resolveSapActionRoute,
} from "./sapAgentBridge";

describe("sapAgentBridge (Zero Human Proxying bus)", () => {
  it("normalizes SAP landscape tags strictly to DEV / TEST / PRD", () => {
    expect(normalizeSapLandscapeEnv("qas")).toBe("TEST");
    expect(normalizeSapLandscapeEnv("PROD")).toBe("PRD");
    expect(normalizeSapLandscapeEnv({ system: "ERP_DEV_100" })).toBe("DEV");
    expect(normalizeSapLandscapeEnv("unknown")).toBeUndefined();
  });

  it("formats structured messages for confirm, reject, ownership, bug reports, PR review/state/checks", () => {
    expect(
      formatSapAgentActionMessage({
        kind: "batch_confirmed",
        environment: "DEV",
        title: "Save",
        transport: "$NEW_TRANSPORT",
        createdTransport: "DEVK900100",
        syntaxErrors: ["Line 10 error"],
      }),
    ).toContain("DEVK900100");
    expect(
      formatSapAgentActionMessage({
        kind: "worktree_collision_ownership",
        environment: "DEV",
        transition: "claimed",
        severity: "warning",
        reason: "batch_prepared",
        objectKey: "CLAS:ZCL_A",
        objectType: "CLAS",
        objectName: "ZCL_A",
        ownerBranch: "feat/other",
        agentSignal: "raw",
      }),
    ).toContain("ZCL_A");
    expect(
      formatSapAgentActionMessage({
        kind: "bug_report_decision",
        reportId: "br-1",
        status: "submitted",
        issueIid: 7,
        agentSignal: "Bug #7 submitted",
      }),
    ).toBe("Bug #7 submitted");
    expect(
      formatSapAgentActionMessage({
        kind: "sap_pr_state_changed",
        prId: "pr-1",
        prNumber: 42,
        state: "needs_attention",
        errorCode: "HTTP_500",
        errorMessage: "SAP REST request returned HTTP 500: Syntax error in ZCL_A",
      }),
    ).toContain("HTTP_500 — Syntax error in ZCL_A");
    expect(
      formatSapAgentActionMessage({
        kind: "sap_pr_state_changed",
        prId: "pr-1",
        prNumber: 42,
        state: "closed",
        actorKind: "agent",
      }),
    ).toBe("");
  });

  it("routes events across modes, deduplicates keys within window, and dispatches via nav", async () => {
    const ev = { kind: "transport_bound" as const, transport: "DEVK900100" };
    expect(resolveSapActionRoute(ev, "immediate")).toBe("send");
    expect(resolveSapActionRoute(ev, "errors_only")).toBe("context_only");
    expect(resolveSapActionRoute(ev, "draft")).toBe("draft");
    expect(resolveSapActionRoute({ ...ev, explicit: true }, "draft")).toBe("send");

    let now = 1_000;
    const dedup = createSapAgentEventDeduplicator({ windowMs: 2_500, now: () => now });
    const k = deriveSapAgentActionEventKey(
      {
        kind: "sap_pr_checks_failed",
        prId: "pr-1",
        commitId: "c1",
        failedChecks: [{ name: "ATC" }, { name: "unit" }],
      },
      "msg",
    );
    expect(dedup.tryAcquire(k)).toBe(true);
    expect(dedup.tryAcquire(k)).toBe(false);
    dedup.complete(k, true);
    expect(dedup.tryAcquire(k)).toBe(false);
    now += 61_000;
    expect(dedup.tryAcquire(k)).toBe(true);

    const insert = vi.fn();
    const res = await dispatchSapAgentActionViaNav(
      { insertChatReference: insert, sendChatMessage: async () => false },
      { kind: "custom", markdown: "Hello", explicit: true },
    );
    expect(res.status).toBe("fallback_draft");
    expect(insert).toHaveBeenCalledWith("Hello");
  });

  it("derives compact SapUiModelContext and debounces/deduplicates sync", async () => {
    const ctx = deriveSapUiModelContext({
      workspaceId: "ws-1",
      slice: null,
      activeViewDescriptor: {
        kind: "table",
        viewKey: "table:MARA",
        title: "MARA",
        tableName: "MARA",
      },
    });
    expect(ctx?.activeTable?.tableName).toBe("MARA");
    const sync = vi.fn();
    const s = createSapContextSynchronizer({ debounceMs: 5, sync });
    s.schedule(ctx);
    s.schedule(ctx);
    await s.flush();
    await s.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    s.dispose();
  });
});
