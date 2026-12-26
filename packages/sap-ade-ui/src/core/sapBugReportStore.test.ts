import { describe, expect, it } from "vite-plus/test";
import {
  createSapBugReportStore,
  parseSapBugReportEvent,
  selectBugReportsForThread,
} from "./sapBugReportStore";
import type { BugReportRecord } from "./sapRpcTypes";

const rec = (over: Partial<BugReportRecord> = {}): BugReportRecord => ({
  reportId: "br-1",
  status: "pending_consent",
  mode: "consent",
  fingerprint: "fp-1",
  redactionsApplied: [],
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  workspaceId: "ws-1",
  threadId: "t-1",
  metadata: { taktVersion: "1.0", sidecarVersion: "1.0", os: "linux" },
  draft: {
    title: "Bug",
    summary: "Desc",
    stepsToReproduce: "",
    expected: "",
    actual: "",
    component: "ui",
    severity: "high",
  },
  ...over,
});

describe("sapBugReportStore", () => {
  it("isolates thread/workspace reports, clears stale errors on retry, and hides rejected reports", () => {
    const store = createSapBugReportStore();
    store.getState().hydrate("env-1", {
      reports: [
        rec({ reportId: "br-1", threadId: "t-1" }),
        rec({ reportId: "br-2", threadId: "t-2" }),
      ],
      pendingCount: 2,
      config: { mode: "consent" },
      transportConfigured: true,
    });
    expect(
      selectBugReportsForThread(store.getState(), "env-1", "t-1", "ws-1").map((r) => r.reportId),
    ).toEqual(["br-1"]);
    store
      .getState()
      .applyConfirmResult("env-1", { ok: false, reportId: "br-1", status: "failed", error: "net" });
    expect(store.getState().byEnvironmentId["env-1"]?.reportsById["br-1"]?.error).toBe("net");
    store.getState().applyConfirmResult("env-1", {
      ok: true,
      reportId: "br-1",
      status: "submitted",
      issueIid: 12,
    });
    expect(store.getState().byEnvironmentId["env-1"]?.reportsById["br-1"]?.error).toBeUndefined();
    store.getState().applyRejectResult("env-1", { ok: true, reportId: "br-2", status: "rejected" });
    expect(selectBugReportsForThread(store.getState(), "env-1", "t-2", "ws-1")).toHaveLength(0);
  });

  it("normalizes QAS -> TEST in parseSapBugReportEvent and drops malformed frames", () => {
    const ev = parseSapBugReportEvent("sap.bugReport.pending", {
      reportId: "br-1",
      metadata: { environment: "QAS" },
    });
    expect(ev?.metadata?.environment).toBe("TEST");
    expect(parseSapBugReportEvent("sap.bugReport.pending", {})).toBeNull();
  });
});
