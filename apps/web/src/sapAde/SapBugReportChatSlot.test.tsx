import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TestSapHostProvider } from "@sap-ade/ui/host";
import type { SapAgentActionEvent } from "@sap-ade/ui/agent-bridge";
import type { BugReportRecord } from "@sap-ade/ui/rpc-types";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";

import { describe, expect, it, vi } from "vite-plus/test";

import { SapBugReportChatSlotContent } from "./SapBugReportChatSlot";
import { dispatchSapActionToAgent, resetSapAgentDeduplicator } from "./sapChatBridge";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function makeRecord(overrides: Partial<BugReportRecord> = {}): BugReportRecord {
  return {
    reportId: "rep-chat-1",
    status: "pending_consent",
    mode: "consent",
    fingerprint: "fp-1",
    draft: {
      title: "Таймаут активации класса",
      summary: "Preflight вернул 504",
      stepsToReproduce: "1. Запустить публикацию",
      expected: "Успех",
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

describe("SapBugReportChatSlotContent", () => {
  const envId = EnvironmentId.make("env-chat");
  const threadRef = scopeThreadRef(envId, ThreadId.make("thread-chat"));

  it("renders nothing when there are no reports", () => {
    const html = renderToStaticMarkup(
      <SapBugReportChatSlotContent environmentId={envId} reports={[]} threadRef={threadRef} />,
    );
    expect(html).toBe("");
  });

  it("renders consent BugReportCard and compact BugReportAutoBanner in the chat slot without left-stripe borders", () => {
    const html = renderToStaticMarkup(
      <SapBugReportChatSlotContent
        environmentId={envId}
        gitlabHost="gitlab.example.com"
        gitlabProject="team/takt"
        onConfirm={() => {}}
        onOpenSettings={() => {}}
        onReject={() => {}}
        reports={[
          makeRecord({ reportId: "rep-1", status: "pending_consent", mode: "consent" }),
          makeRecord({
            reportId: "rep-2",
            status: "submitted",
            mode: "auto",
            issueIid: 74,
            issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
          }),
        ]}
        threadRef={threadRef}
      />,
    );

    expect(html).toContain('data-slot="sap-bug-report-chat-slot"');
    expect(html).toContain('data-slot="sap-bug-report-card"');
    expect(html).toContain('data-slot="sap-bug-report-auto-banner"');
    expect(html).toContain("Отправить отчёт об ошибке?");
    expect(html).toContain("Отчёт об ошибке отправлен автоматически");
    expect(html).toContain("takt #74");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders inline unconfigured transport warning and Open Settings before confirmation", () => {
    const html = renderToStaticMarkup(
      <SapBugReportChatSlotContent
        environmentId={envId}
        onConfirm={() => {}}
        onOpenSettings={() => {}}
        onReject={() => {}}
        reports={[
          makeRecord({ reportId: "rep-unconf", status: "pending_consent", mode: "consent" }),
        ]}
        threadRef={threadRef}
        transportConfigured={false}
      />,
    );

    expect(html).toContain('data-slot="bug-report-transport-warning"');
    expect(html).toContain("Открыть настройки");
    expect(html).toContain("Настройки → SAP ADE → Отчётность об ошибках");
    expect(html).toMatch(/disabled=""[^>]*>Отправить</);
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("deduplicates bug_report_decision signals while delivering retries with a new updatedAt", async () => {
    resetSapAgentDeduplicator();
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));
    const threadShell = {
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      status: "idle" as const,
    };

    const failAttempt1: SapAgentActionEvent = {
      kind: "bug_report_decision",
      reportId: "rep-dedup-1",
      status: "failed",
      error: "glab not configured",
      updatedAt: "2026-12-20T10:00:00.000Z",
      agentSignal: "Не удалось отправить отчёт (попытка 1).",
      explicit: true,
    };
    const r1 = await dispatchSapActionToAgent(threadRef, failAttempt1, {
      threadShell,
      sendTurn,
      allowComposerFallback: false,
    });
    const r2 = await dispatchSapActionToAgent(threadRef, failAttempt1, {
      threadShell,
      sendTurn,
      allowComposerFallback: false,
    });
    expect(r1.status).toBe("sent");
    expect(r2.status).toBe("deduplicated");
    expect(sendTurn).toHaveBeenCalledTimes(1);

    const failAttempt2: SapAgentActionEvent = {
      ...failAttempt1,
      updatedAt: "2026-12-20T10:00:05.000Z",
      agentSignal: "Не удалось отправить отчёт (попытка 2).",
    };
    const r3 = await dispatchSapActionToAgent(threadRef, failAttempt2, {
      threadShell,
      sendTurn,
      allowComposerFallback: false,
    });
    expect(r3.status).toBe("sent");
    expect(sendTurn).toHaveBeenCalledTimes(2);
  });
});
