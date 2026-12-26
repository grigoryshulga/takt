import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { BugReportCheckGlabStatus, SapBugReportCheckGlabResult } from "../core/models";
import { BugReportingSettingsSection } from "./BugReportingSettingsSection";
import {
  bugReportingModeDescription,
  describeGlabCheckResult,
  sanitizeGitlabHostInput,
  sanitizeGitlabProjectInput,
} from "./bugReportingSettingsModel";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const noopSave = () => {};
const noopCheck = async (): Promise<SapBugReportCheckGlabResult> => ({
  ok: true,
  status: "ok",
  username: "dev-user",
  gitlabHost: "gitlab.example.com",
});

describe("BugReportingSettingsSection", () => {
  it("renders all 3 modes with exactly one dynamic mode description and no left-stripe borders", () => {
    const htmlConsent = renderToStaticMarkup(
      <BugReportingSettingsSection
        config={{ mode: "consent", gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" }}
        onCheckGlab={noopCheck}
        onSave={noopSave}
      />,
    );

    expect(htmlConsent).toContain('id="bug-reporting"');
    expect(htmlConsent).toContain("Делиться ошибками");
    expect(htmlConsent).toContain("Режим отправки");
    expect(htmlConsent).toContain("Выкл");
    expect(htmlConsent).toContain("По согласию");
    expect(htmlConsent).toContain("Автоматически");
    expect(htmlConsent).toContain("Токен хранится в glab");
    expect(htmlConsent).toContain("gitlab.example.com");
    expect(htmlConsent).toContain("team/takt");
    expect(htmlConsent).toContain(
      "Перед отправкой появится карточка отчёта. Секреты и данные SAP вырезаются автоматически.",
    );
    expect(htmlConsent).not.toContain(bugReportingModeDescription("auto"));
    expect(htmlConsent).not.toContain(bugReportingModeDescription("off"));
    expect(htmlConsent).not.toMatch(/border-l-[234]/);
    expect(htmlConsent).toContain("flex-wrap");
    expect(htmlConsent).toContain("overflow-visible");
    expect(htmlConsent).toContain("sm:flex-nowrap");

    const htmlAuto = renderToStaticMarkup(
      <BugReportingSettingsSection
        config={{ mode: "auto", gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" }}
        onCheckGlab={noopCheck}
        onSave={noopSave}
      />,
    );
    expect(htmlAuto).toContain(bugReportingModeDescription("auto"));
    expect(htmlAuto).not.toContain(bugReportingModeDescription("consent"));

    const htmlOff = renderToStaticMarkup(
      <BugReportingSettingsSection
        config={{ mode: "off" }}
        onCheckGlab={noopCheck}
        onSave={noopSave}
      />,
    );
    expect(htmlOff).toContain(bugReportingModeDescription("off"));
    expect(htmlOff).not.toContain(bugReportingModeDescription("consent"));
  });

  it("sanitizes gitlabHost and gitlabProject inputs by stripping credentials, schemes, and slashes", () => {
    expect(sanitizeGitlabHostInput("https://user:secret@gitlab.example.com/group/proj")).toBe(
      "gitlab.example.com",
    );
    expect(sanitizeGitlabHostInput("  gitlab.example.com:8443  ")).toBe("gitlab.example.com:8443");
    expect(sanitizeGitlabProjectInput(" /team/takt/?tab=issues ")).toBe("team/takt");
  });

  const statusCases: ReadonlyArray<{
    readonly status: BugReportCheckGlabStatus;
    readonly result: SapBugReportCheckGlabResult;
    readonly expectedTone: "ok" | "warning" | "error";
    readonly expectedText: string;
    readonly expectedExtra?: string;
  }> = [
    {
      status: "ok",
      result: {
        ok: true,
        status: "ok",
        username: "dev-user",
        gitlabHost: "gitlab.example.com",
      },
      expectedTone: "ok",
      expectedText: "glab подключён",
      expectedExtra: "@dev-user",
    },
    {
      status: "glab_not_authenticated",
      result: {
        ok: false,
        status: "glab_not_authenticated",
        gitlabHost: "gitlab.example.com",
      },
      expectedTone: "warning",
      expectedText: "glab не авторизован",
      expectedExtra: "glab auth login --hostname gitlab.example.com",
    },
    {
      status: "glab_not_installed",
      result: {
        ok: false,
        status: "glab_not_installed",
        hint: "Установите glab через brew или apt",
      },
      expectedTone: "warning",
      expectedText: "glab не найден",
      expectedExtra: "Установите glab через brew или apt",
    },
    {
      status: "not_configured",
      result: { ok: false, status: "not_configured" },
      expectedTone: "warning",
      expectedText: "Подключение не настроено",
    },
    {
      status: "project_inaccessible",
      result: { ok: false, status: "project_inaccessible", hint: "403 Forbidden" },
      expectedTone: "error",
      expectedText: "Проект GitLab недоступен",
      expectedExtra: "403 Forbidden",
    },
    {
      status: "network_error",
      result: { ok: false, status: "network_error", hint: "Проверьте VPN" },
      expectedTone: "error",
      expectedText: "Ошибка сети или VPN",
      expectedExtra: "Проверьте VPN",
    },
    {
      status: "timeout",
      result: { ok: false, status: "timeout" },
      expectedTone: "error",
      expectedText: "Превышено время ожидания glab",
    },
    {
      status: "rate_limited",
      result: { ok: false, status: "rate_limited" },
      expectedTone: "warning",
      expectedText: "Превышен лимит запросов",
    },
  ];

  it.each(statusCases)("describes and renders checkGlab status=$status", (testCase) => {
    const presentation = describeGlabCheckResult(testCase.result, "gitlab.example.com");
    expect(presentation.tone).toBe(testCase.expectedTone);
    expect(presentation.title).toBe(testCase.expectedText);

    const html = renderToStaticMarkup(
      <BugReportingSettingsSection
        config={{ mode: "consent", gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" }}
        initialCheckResult={testCase.result}
        onCheckGlab={noopCheck}
        onSave={noopSave}
      />,
    );
    expect(html).toContain(`data-status="${testCase.status}"`);
    expect(html).toContain(testCase.expectedText);
    if (testCase.expectedExtra) {
      expect(html).toContain(testCase.expectedExtra);
    }
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toMatch(/\b(?:emerald|amber|rose|green|red|yellow)-\d{2,3}\b/);
    expect(html).toContain("Проверяем…");
  });
});
