import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BugReportRecord } from "@sap-ade/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SapBugReportChatSlotContent } from "./SapBugReportChatSlot";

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
});
