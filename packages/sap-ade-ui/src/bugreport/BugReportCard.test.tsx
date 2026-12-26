import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { BugReportRecord } from "../core/models";
import { BugReportAutoBanner } from "./BugReportAutoBanner";
import { BugReportCard } from "./BugReportCard";
import {
  describeBugReportFailure,
  formatBugReportIssueLabel,
  formatBugReportRedactionsSummary,
  sanitizeBugReportEnvironment,
  validateSafeIssueUrl,
} from "./bugReportModel";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function sampleRecord(overrides: Partial<BugReportRecord> = {}): BugReportRecord {
  return {
    reportId: "rep-74",
    status: "pending_consent",
    mode: "consent",
    fingerprint: "fp-74",
    draft: {
      title: "Таймаут активации класса при параллельной проверке ATC",
      summary: "Параллельный preflight ATC вернул 504.",
      stepsToReproduce:
        "1. Запущена публикация батча из 3 объектов в DEV.\n2. Параллельный preflight ATC вернул 504 через 30 с.",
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
  };
}

describe("BugReportCard & BugReportAutoBanner", () => {
  it("renders State A (pending_consent) with localized badges, sanitized metadata, and no mandant or QAS", () => {
    const html = renderToStaticMarkup(
      <BugReportCard
        defaultMetadataOpen
        gitlabHost="gitlab.example.com"
        gitlabProject="team/takt"
        onConfirm={() => {}}
        onReject={() => {}}
        record={sampleRecord({
          metadata: {
            taktVersion: "1.2.6",
            sidecarVersion: "1.2.6",
            os: "Linux x86_64",
            // Intentionally feed legacy QAS to verify strict normalization to TEST
            environment: "QAS" as unknown as "TEST",
          },
        })}
      />,
    );

    expect(html).toContain('data-state="pending"');
    expect(html).toContain("Отправить отчёт об ошибке?");
    expect(html).toContain("Локальный шлюз");
    expect(html).toContain("Высокая");
    expect(html).toContain("agent-report");
    expect(html).toContain("Таймаут активации класса при параллельной проверке ATC");
    expect(html).toContain("Санитизированные метаданные");
    expect(html).toContain("Секреты очищены");
    expect(html).toContain("1.2.6");
    expect(html).toContain("Linux x86_64");
    expect(html).toContain("TEST");
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("DEV/100");
    expect(html).toContain("team/takt / agent-report");
    expect(html).toContain("Отклонить");
    expect(html).toContain("Отправить");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders State B (submitted) with safe external issue link and noopener noreferrer", () => {
    const html = renderToStaticMarkup(
      <BugReportCard
        gitlabProject="team/takt"
        record={sampleRecord({
          status: "submitted",
          issueIid: 74,
          issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
        })}
      />,
    );

    expect(html).toContain('data-state="submitted"');
    expect(html).toContain("Отчёт об ошибке отправлен");
    expect(html).toContain("agent-report");
    expect(html).toContain("takt #74");
    expect(html).toContain('href="https://gitlab.example.com/team/takt/-/issues/74"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("rejects unsafe issueUrl schemes (javascript:, data:) and omits link", () => {
    expect(validateSafeIssueUrl("javascript:alert(1)")).toBeNull();
    expect(validateSafeIssueUrl("data:text/html,hi")).toBeNull();
    expect(validateSafeIssueUrl("https://gitlab.example.com/team/takt/-/issues/74")).toBe(
      "https://gitlab.example.com/team/takt/-/issues/74",
    );

    const html = renderToStaticMarkup(
      <BugReportCard
        gitlabProject="team/takt"
        record={sampleRecord({
          status: "submitted",
          issueIid: 74,
          issueUrl: "javascript:alert(1)",
        })}
      />,
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("javascript:");
  });

  it("renders State C (failed) with uniform 1px red border (no left stripe), glab auth command, and Retry/Reject actions", () => {
    const html = renderToStaticMarkup(
      <BugReportCard
        gitlabHost="gitlab.example.com"
        onConfirm={() => {}}
        onReject={() => {}}
        record={sampleRecord({
          status: "failed",
          errorCode: "glab_not_authenticated",
          error: "glab not authenticated",
        })}
      />,
    );

    expect(html).toContain('data-state="failed"');
    expect(html).toContain("Не удалось отправить отчёт");
    expect(html).toContain("GitLab CLI (glab) не авторизован. Выполните");
    expect(html).toContain("glab auth login --hostname gitlab.example.com");
    expect(html).toContain("или проверьте подключение к VPN");
    expect(html).toContain("Отклонить");
    expect(html).toContain("Повторить");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders BugReportAutoBanner compact single-line row with component badge, issue link, and settings button", () => {
    const html = renderToStaticMarkup(
      <BugReportAutoBanner
        gitlabProject="team/takt"
        onOpenSettings={() => {}}
        record={sampleRecord({
          status: "submitted",
          mode: "auto",
          issueIid: 74,
          issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
        })}
      />,
    );

    expect(html).toContain('data-slot="sap-bug-report-auto-banner"');
    expect(html).toContain("Отчёт об ошибке отправлен автоматически");
    expect(html).toContain("Локальный шлюз");
    expect(html).toContain("takt #74");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Настройки отправки отчётов об ошибках");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("sanitizes environments strictly to DEV / TEST / PRD without mandants or QAS", () => {
    expect(sanitizeBugReportEnvironment("DEV/100")).toBe("DEV");
    expect(sanitizeBugReportEnvironment("QAS")).toBe("TEST");
    expect(sanitizeBugReportEnvironment("QAS/800")).toBe("TEST");
    expect(sanitizeBugReportEnvironment("QA")).toBe("TEST");
    expect(sanitizeBugReportEnvironment("PROD")).toBe("PRD");
    expect(sanitizeBugReportEnvironment("100")).toBeNull();
    expect(formatBugReportIssueLabel(74, "team/takt", null)).toBe("takt #74");
  });

  it("renders State A unconfigured warning with uniform 1px border, Open Settings action, and disabled submit", () => {
    const html = renderToStaticMarkup(
      <BugReportCard
        onConfirm={() => {}}
        onOpenSettings={() => {}}
        onReject={() => {}}
        record={sampleRecord()}
        transportConfigured={false}
        transportHint="Please configure Settings → Bug Reporting"
      />,
    );

    expect(html).toContain('data-slot="bug-report-transport-warning"');
    expect(html).toContain("flex flex-col items-start gap-2");
    expect(html).toContain("border-warning/35");
    expect(html).toContain("bg-warning-surface");
    expect(html).toContain("Настройки → SAP ADE → Отчётность об ошибках");
    expect(html).not.toContain("Settings → Bug Reporting");
    expect(html).toContain('data-size="xs" data-slot="sap-button" data-variant="outline"');
    expect(html).toContain("Открыть настройки");
    expect(html).toMatch(/disabled=""[^>]*>Отправить</);
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders State C Open Settings only for settings/access error codes and normalizes legacy not_configured hint", () => {
    const notConfiguredHtml = renderToStaticMarkup(
      <BugReportCard
        onConfirm={() => {}}
        onOpenSettings={() => {}}
        onReject={() => {}}
        record={sampleRecord({
          status: "failed",
          errorCode: "not_configured",
          hint: "Configure target in Settings → Bug Reporting",
        })}
      />,
    );

    expect(notConfiguredHtml).toContain("Настройки → SAP ADE → Отчётность об ошибках");
    expect(notConfiguredHtml).not.toContain("Settings → Bug Reporting");
    expect(notConfiguredHtml).toContain("Открыть настройки");
    expect(notConfiguredHtml).toContain("Отклонить");
    expect(notConfiguredHtml).toContain("Повторить");
    expect(notConfiguredHtml).not.toMatch(/border-l-[234]/);

    expect(
      describeBugReportFailure({
        errorCode: "not_configured",
        hint: "Open Settings -> Bug Reporting",
      }).prefix,
    ).toContain("Настройки → SAP ADE → Отчётность об ошибках");

    const networkErrorHtml = renderToStaticMarkup(
      <BugReportCard
        onConfirm={() => {}}
        onOpenSettings={() => {}}
        onReject={() => {}}
        record={sampleRecord({
          status: "failed",
          errorCode: "network_error",
          error: "VPN unavailable",
        })}
      />,
    );
    expect(networkErrorHtml).not.toContain("Открыть настройки");
    expect(networkErrorHtml).toContain("Повторить");
  });

  it("localizes all Go sidecar redaction categories to Russian without raw English keys", () => {
    const keys = [
      "pem_private_key",
      "diff",
      "abap_source",
      "table_dump",
      "credentials",
      "token",
      "secret",
      "email",
      "local_path",
      "url",
      "sap_client",
      "ipv4",
      "ipv6",
      "sap_transport",
      "sap_system",
    ];
    const summary = formatBugReportRedactionsSummary(keys, 15);
    expect(summary).toBe(
      "Приватные ключи PEM, фрагменты diff, исходный код ABAP, дампы таблиц, учётные данные, токены, секреты и пароли, адреса email, локальные пути, внутренние URL, манданты SAP, IPv4-адреса, IPv6-адреса, номера запросов STMS, идентификаторы систем SAP удалены (15)",
    );
  });
});
