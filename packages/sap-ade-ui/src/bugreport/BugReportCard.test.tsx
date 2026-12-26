import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { BugReportRecord } from "../core/models";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { BugReportAutoBanner, BugReportCard } from "./BugReportCard";
import {
  describeBugReportFailure,
  formatBugReportIssueLabel,
  formatBugReportRedactionsSummary,
  sanitizeBugReportEnvironment,
  validateSafeIssueUrl,
} from "./bugReportModel";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};
const ISSUE_URL = "https://gitlab.example.com/team/takt/-/issues/74";

const rec = (overrides: Partial<BugReportRecord> = {}): BugReportRecord => ({
  reportId: "rep-74",
  status: "pending_consent",
  mode: "consent",
  fingerprint: "fp-74",
  draft: {
    title: "Таймаут активации класса при параллельной проверке ATC",
    summary: "Параллельный preflight ATC вернул 504.",
    stepsToReproduce: "1. Запущена публикация батча.\n2. HTTP 504 через 30 с.",
    expected: "Preflight ATC завершается без таймаута.",
    actual: "HTTP 504 через 30 с.",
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
});

describe("BugReportCard & BugReportAutoBanner", () => {
  it("renders pending, unconfigured, submitted, failed, and auto-banner states with Takt invariants", () => {
    const pending = render(
      <BugReportCard
        defaultMetadataOpen
        gitlabHost="gitlab.example.com"
        gitlabProject="team/takt"
        onConfirm={noop}
        onReject={noop}
        record={rec({
          metadata: {
            taktVersion: "1.2.6",
            sidecarVersion: "1.2.6",
            os: "Linux x86_64",
            environment: "QAS" as unknown as "TEST",
          },
        })}
      />,
    );
    for (const s of [
      'data-state="pending"',
      "Отправить отчёт об ошибке?",
      "Локальный шлюз",
      "Высокая",
      "agent-report",
      "Санитизированные метаданные",
      "Секреты очищены",
      "1.2.6",
      "Linux x86_64",
      "TEST",
      "team/takt / agent-report",
      "Отклонить",
      "Отправить",
    ]) {
      expect(pending).toContain(s);
    }
    expect(pending).not.toContain("QAS");
    expect(pending).not.toMatch(/border-l-[234]/);

    const uncfg = render(
      <BugReportCard
        onConfirm={noop}
        onOpenSettings={noop}
        onReject={noop}
        record={rec()}
        transportConfigured={false}
        transportHint="Please configure Settings → Bug Reporting"
      />,
    );
    expect(uncfg).toContain('data-slot="bug-report-transport-warning"');
    expect(uncfg).toContain("Настройки → SAP ADE → Отчётность об ошибках");
    expect(uncfg).toMatch(/disabled=""[^>]*>Отправить</);

    const sub = render(
      <BugReportCard
        gitlabProject="team/takt"
        record={rec({ status: "submitted", issueIid: 74, issueUrl: ISSUE_URL })}
      />,
    );
    expect(sub).toContain('data-state="submitted"');
    expect(sub).toContain("takt #74");
    expect(sub).toContain('rel="noopener noreferrer"');
    expect(validateSafeIssueUrl("javascript:alert(1)")).toBeNull();
    expect(
      render(
        <BugReportCard
          gitlabProject="team/takt"
          record={rec({ status: "submitted", issueIid: 74, issueUrl: "javascript:alert(1)" })}
        />,
      ),
    ).not.toContain("<a ");

    const failed = render(
      <BugReportCard
        gitlabHost="gitlab.example.com"
        onConfirm={noop}
        onReject={noop}
        record={rec({
          status: "failed",
          errorCode: "glab_not_authenticated",
          error: "glab not authenticated",
        })}
      />,
    );
    expect(failed).toContain("glab auth login --hostname gitlab.example.com");
    expect(failed).not.toMatch(/border-l-[234]/);
    expect(
      describeBugReportFailure({
        errorCode: "not_configured",
        hint: "Open Settings -> Bug Reporting",
      }).prefix,
    ).toContain("Настройки → SAP ADE → Отчётность об ошибках");
    expect(
      render(
        <BugReportCard
          onConfirm={noop}
          onOpenSettings={noop}
          onReject={noop}
          record={rec({ status: "failed", errorCode: "network_error", error: "VPN" })}
        />,
      ),
    ).not.toContain("Открыть настройки");

    const auto = render(
      <BugReportAutoBanner
        gitlabProject="team/takt"
        onOpenSettings={noop}
        record={rec({ status: "submitted", mode: "auto", issueIid: 74, issueUrl: ISSUE_URL })}
      />,
    );
    expect(auto).toContain('data-slot="sap-bug-report-auto-banner"');
    expect(auto).toContain("takt #74");

    expect([
      sanitizeBugReportEnvironment("DEV/100"),
      sanitizeBugReportEnvironment("QAS/800"),
      sanitizeBugReportEnvironment("PROD"),
      sanitizeBugReportEnvironment("100"),
    ]).toEqual(["DEV", "TEST", "PRD", null]);
    expect(formatBugReportIssueLabel(74, "team/takt", null)).toBe("takt #74");
    const keys =
      "pem_private_key diff abap_source table_dump credentials token secret email local_path url sap_client ipv4 ipv6 sap_transport sap_system".split(
        " ",
      );
    expect(formatBugReportRedactionsSummary(keys, 15)).toBe(
      "Приватные ключи PEM, фрагменты diff, исходный код ABAP, дампы таблиц, учётные данные, токены, секреты и пароли, адреса email, локальные пути, внутренние URL, манданты SAP, IPv4-адреса, IPv6-адреса, номера запросов STMS, идентификаторы систем SAP удалены (15)",
    );
  });
});
