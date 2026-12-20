import { describe, expect, it } from "vite-plus/test";
import type { BugReportRecord } from "./models";
import {
  createSapBugReportStore,
  isBugReportTransportConfigured,
  openBugReportSettings,
  parseSapBugReportEvent,
  registerBugReportSettingsOpener,
  selectActionableBugReports,
  selectBugReportsForThread,
} from "./sapBugReportStore";

function makeRecord(overrides: Partial<BugReportRecord> = {}): BugReportRecord {
  return {
    reportId: "rep-1",
    status: "pending_consent",
    mode: "consent",
    fingerprint: "fp-1",
    draft: {
      title: "Ошибка preflight",
      summary: "504",
      stepsToReproduce: "1. Запустить публикацию",
      expected: "OK",
      actual: "504",
      severity: "high",
      component: "sidecar",
    },
    metadata: {
      taktVersion: "1.2.6",
      sidecarVersion: "1.2.6",
      os: "Linux x86_64",
      environment: "DEV",
    },
    redactionsApplied: [],
    createdAt: "2026-12-16T07:00:00.000Z",
    updatedAt: "2026-12-16T07:00:00.000Z",
    ...overrides,
  };
}

describe("sapBugReportStore", () => {
  it("isolates thread-scoped and workspace-scoped reports with zero cross-thread leaks", () => {
    const store = createSapBugReportStore();
    store.getState().hydrate("env-1", {
      reports: [
        makeRecord({ reportId: "rep-thread-a", threadId: "thread-a", workspaceId: "ws-a" }),
        makeRecord({ reportId: "rep-ws-a", workspaceId: "ws-a" }),
        makeRecord({ reportId: "rep-thread-b", threadId: "thread-b" }),
        makeRecord({ reportId: "rep-global" }),
      ],
      pendingCount: 4,
      config: { mode: "consent", gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" },
    });

    // Thread A with ws-a sees rep-thread-a, rep-ws-a, and unscoped rep-global, never rep-thread-b
    expect(
      selectBugReportsForThread(store.getState(), "env-1", "thread-a", "ws-a").map(
        (r) => r.reportId,
      ),
    ).toEqual(["rep-thread-a", "rep-ws-a", "rep-global"]);

    // Unrelated non-SAP thread (workspaceId=null) NEVER sees workspace-scoped rep-ws-a or rep-thread-a
    expect(
      selectBugReportsForThread(store.getState(), "env-1", "thread-unrelated", null).map(
        (r) => r.reportId,
      ),
    ).toEqual(["rep-global"]);

    // Workspace-only query (threadId=null) NEVER sees thread-scoped rep-thread-b
    expect(
      selectBugReportsForThread(store.getState(), "env-1", null, "ws-a").map((r) => r.reportId),
    ).toEqual(["rep-ws-a", "rep-global"]);

    // Actionable reports for Approvals tab filter by workspaceId cleanly
    expect(
      selectActionableBugReports(store.getState(), "env-1", "ws-a").map((r) => r.reportId),
    ).toEqual(["rep-thread-a", "rep-ws-a", "rep-thread-b", "rep-global"]);
  });

  it("clears stale failure fields when retry confirm succeeds and hides rejected/dismissed reports", () => {
    const store = createSapBugReportStore();
    store.getState().hydrate("env-1", {
      reports: [
        makeRecord({
          reportId: "rep-retry",
          status: "failed",
          error: "glab not authenticated",
          errorCode: "glab_not_authenticated",
          hint: "glab auth login",
          threadId: "thread-1",
        }),
      ],
      pendingCount: 0,
      config: { mode: "consent" },
    });

    const updated = store.getState().applyConfirmResult("env-1", {
      ok: true,
      status: "submitted",
      reportId: "rep-retry",
      issueIid: 74,
      issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
    });

    expect(updated?.status).toBe("submitted");
    expect(updated?.error).toBeUndefined();
    expect(updated?.errorCode).toBeUndefined();
    expect(updated?.hint).toBeUndefined();
    expect(updated?.issueIid).toBe(74);

    store.getState().dismissReport("env-1", "rep-retry");
    expect(selectBugReportsForThread(store.getState(), "env-1", "thread-1", null)).toEqual([]);
  });

  it("parseSapBugReportEvent normalizes DEV/100 -> DEV and QAS -> TEST and drops malformed frames", () => {
    expect(
      parseSapBugReportEvent("sap.bugReport.pending", { status: "pending_consent" }),
    ).toBeNull();

    const parsed = parseSapBugReportEvent("sap.bugReport.pending", {
      reportId: "rep-ws-1",
      status: "pending_consent",
      mode: "consent",
      metadata: {
        taktVersion: "1.2.6",
        sidecarVersion: "1.2.6",
        os: "Linux x86_64",
        environment: "DEV/100",
      },
    });
    expect(parsed?.metadata.environment).toBe("DEV");

    const parsedQas = parseSapBugReportEvent("sap.bugReport.updated", {
      reportId: "rep-ws-2",
      status: "submitted",
      mode: "auto",
      metadata: {
        taktVersion: "1.2.6",
        sidecarVersion: "1.2.6",
        os: "Linux x86_64",
        environment: "QAS",
      },
      transportConfigured: false,
      transportKind: "glab",
      transportErrorCode: "not_configured",
      transportHint: "Configure GitLab host and project",
      effectiveGitlabHost: "gitlab.example.com",
      effectiveGitlabProject: "team/takt",
    });
    expect(parsedQas?.metadata.environment).toBe("TEST");
    expect(parsedQas?.transportConfigured).toBe(false);
    expect(parsedQas?.transportKind).toBe("glab");
    expect(parsedQas?.transportErrorCode).toBe("not_configured");
    expect(parsedQas?.transportHint).toBe("Configure GitLab host and project");
    expect(parsedQas?.effectiveGitlabHost).toBe("gitlab.example.com");
    expect(parsedQas?.effectiveGitlabProject).toBe("team/takt");
  });

  it("computes transportConfigured from config for legacy sidecars and updates on setConfig", () => {
    expect(isBugReportTransportConfigured({ mode: "consent" })).toBe(false);
    expect(
      isBugReportTransportConfigured({
        mode: "consent",
        gitlabHost: "gitlab.example.com",
        gitlabProject: "team/takt",
      }),
    ).toBe(true);
    expect(
      isBugReportTransportConfigured({
        mode: "consent",
        endpointUrl: "https://example.com/bugs",
      }),
    ).toBe(true);
    expect(
      isBugReportTransportConfigured(
        { mode: "consent", gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" },
        false,
      ),
    ).toBe(false);

    const store = createSapBugReportStore();
    store.getState().hydrate("env-t", {
      reports: [],
      pendingCount: 0,
      config: { mode: "consent" },
      transportErrorCode: "not_configured",
      transportHint: "Укажите хост и проект",
      effectiveGitlabHost: "gitlab.example.com",
      effectiveGitlabProject: "team/takt",
    });
    expect(store.getState().byEnvironmentId["env-t"]?.transportConfigured).toBe(false);
    expect(store.getState().byEnvironmentId["env-t"]?.effectiveGitlabHost).toBe(
      "gitlab.example.com",
    );

    store.getState().setConfig("env-t", {
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    const after = store.getState().byEnvironmentId["env-t"];
    expect(after?.transportConfigured).toBe(true);
    expect(after?.transportErrorCode).toBeUndefined();
    expect(after?.transportHint).toBeUndefined();
    expect(after?.effectiveGitlabHost).toBe("gitlab.example.com");
    expect(after?.effectiveGitlabProject).toBe("team/takt");

    // Clearing host/project in setConfig removes stale effective values immediately
    store.getState().setConfig("env-t", { mode: "consent" });
    const cleared = store.getState().byEnvironmentId["env-t"];
    expect(cleared?.transportConfigured).toBe(false);
    expect(cleared?.effectiveGitlabHost).toBeUndefined();
    expect(cleared?.effectiveGitlabProject).toBeUndefined();

    // Re-hydrate without optional transport fields clears previously cached values
    store.getState().hydrate("env-t", {
      reports: [],
      pendingCount: 0,
      config: { mode: "consent" },
      transportKind: "glab",
      transportErrorCode: "not_configured",
      transportHint: "missing",
      effectiveGitlabHost: "old.example.com",
      effectiveGitlabProject: "old/proj",
    });
    store.getState().hydrate("env-t", {
      reports: [],
      pendingCount: 0,
      config: { mode: "consent" },
    });
    const rehydrated = store.getState().byEnvironmentId["env-t"];
    expect(rehydrated?.transportKind).toBeUndefined();
    expect(rehydrated?.transportErrorCode).toBeUndefined();
    expect(rehydrated?.transportHint).toBeUndefined();
    expect(rehydrated?.effectiveGitlabHost).toBeUndefined();
    expect(rehydrated?.effectiveGitlabProject).toBeUndefined();

    // upsertFromEvent with transportConfigured: true clears stale error/hint
    store.getState().hydrate("env-t", {
      reports: [],
      pendingCount: 0,
      config: { mode: "consent" },
      transportErrorCode: "not_configured",
      transportHint: "missing",
    });
    store.getState().upsertFromEvent("env-t", {
      reportId: "rep-ok",
      status: "pending_consent",
      mode: "consent",
      metadata: { taktVersion: "1.4.0", sidecarVersion: "1.4.0", os: "Linux" },
      transportConfigured: true,
    });
    const afterEvent = store.getState().byEnvironmentId["env-t"];
    expect(afterEvent?.transportConfigured).toBe(true);
    expect(afterEvent?.transportErrorCode).toBeUndefined();
    expect(afterEvent?.transportHint).toBeUndefined();
  });

  it("registers and clears bug report settings opener cleanly", () => {
    let called = 0;
    const unregister = registerBugReportSettingsOpener(() => {
      called += 1;
    });
    expect(openBugReportSettings()).toBe(true);
    expect(called).toBe(1);
    unregister();
    expect(openBugReportSettings()).toBe(false);
  });
});
