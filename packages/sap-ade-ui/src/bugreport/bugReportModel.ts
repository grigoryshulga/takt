import type {
  BugReportComponent,
  BugReportRecord,
  BugReportSeverity,
  SapEnvironment,
} from "../core/models";
import {
  formatGlabAuthCommand,
  sanitizeGitlabHostInput,
} from "../settings/bugReportingSettingsModel";

export function localizeBugReportComponent(component: BugReportComponent | undefined): string {
  switch (component) {
    case "sidecar":
      return "Локальный шлюз";
    case "ui":
      return "Интерфейс";
    case "mcp":
      return "MCP";
    case "publish":
      return "Публикация";
    case "ddic":
      return "Словарь DDIC";
    case "other":
    default:
      return "Другое";
  }
}

export function localizeBugReportSeverity(severity: BugReportSeverity | undefined): string {
  switch (severity) {
    case "low":
      return "Низкая";
    case "medium":
      return "Средняя";
    case "high":
      return "Высокая";
    case "critical":
      return "Критическая";
    default:
      return "Средняя";
  }
}

/**
 * Normalizes any raw environment tag to pure DEV / TEST / PRD.
 * Strictly strips SAP mandant/client numbers (e.g. "DEV/100" -> "DEV") and normalizes legacy "QAS" -> "TEST".
 */
export function sanitizeBugReportEnvironment(raw?: string | null): SapEnvironment | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return null;
  // Strip any "/100", " 800", etc. before classifying.
  const head = cleaned.split(/[\s/:_-]+/)[0] ?? cleaned;
  if (head === "DEV") return "DEV";
  if (head === "TEST" || head === "QAS" || head === "TST" || head === "QA") return "TEST";
  if (head === "PRD" || head === "PROD") return "PRD";
  return null;
}

/** Strictly allows only http:// and https:// URLs for external issue links. */
export function validateSafeIssueUrl(url?: string | null): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractShortRepoName(
  gitlabProject?: string | null,
  issueUrl?: string | null,
): string {
  if (typeof gitlabProject === "string" && gitlabProject.trim().length > 0) {
    const segments = gitlabProject
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    const last = segments.at(-1);
    if (last) return last;
  }
  const safeUrl = validateSafeIssueUrl(issueUrl);
  if (safeUrl) {
    try {
      const parsed = new URL(safeUrl);
      const beforeIssues = parsed.pathname.split("/-/issues/")[0] ?? "";
      const segments = beforeIssues.split("/").filter(Boolean);
      const last = segments.at(-1);
      if (last) return last;
    } catch {
      // Fall through to default.
    }
  }
  return "takt";
}

export function formatBugReportIssueLabel(
  issueIid?: number | null,
  gitlabProject?: string | null,
  issueUrl?: string | null,
): string {
  const repoShort = extractShortRepoName(gitlabProject, issueUrl);
  if (typeof issueIid === "number" && Number.isFinite(issueIid) && issueIid > 0) {
    return `${repoShort} #${issueIid}`;
  }
  return repoShort;
}

const REDACTION_LABELS: Readonly<Record<string, string>> = {
  secrets: "токены и пароли",
  tokens: "токены",
  passwords: "пароли",
  credentials: "учётные данные",
  sap_data: "бизнес-данные SAP",
  sap_client: "манданты SAP",
  urls: "внутренние URL",
  emails: "адреса email",
  paths: "локальные пути",
  hosts: "внутренние хосты",
};

export function formatBugReportRedactionsSummary(
  redactionsApplied?: readonly string[] | null,
  redactionCount?: number | null,
): string {
  if (!redactionsApplied || redactionsApplied.length === 0) {
    return "Токены, пароли и бизнес-данные SAP удалены";
  }
  const mapped: string[] = [];
  for (const raw of redactionsApplied) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const label = REDACTION_LABELS[key] ?? raw.trim();
    if (!mapped.includes(label)) mapped.push(label);
  }
  if (mapped.length === 0) {
    return "Токены, пароли и бизнес-данные SAP удалены";
  }
  const joined = mapped.join(", ");
  const capitalized = joined.charAt(0).toUpperCase() + joined.slice(1);
  if (typeof redactionCount === "number" && redactionCount > 0) {
    return `${capitalized} удалены (${redactionCount})`;
  }
  return `${capitalized} удалены`;
}

export interface BugReportFailureView {
  readonly prefix: string;
  readonly command?: string | undefined;
  readonly suffix?: string | undefined;
}

export function describeBugReportFailure(
  record: Pick<BugReportRecord, "errorCode" | "hint" | "error">,
  gitlabHost?: string | undefined,
): BugReportFailureView {
  const cleanHost = gitlabHost ? sanitizeGitlabHostInput(gitlabHost) : undefined;
  switch (record.errorCode) {
    case "glab_not_authenticated":
      return {
        prefix: "GitLab CLI (glab) не авторизован — выполните",
        command: formatGlabAuthCommand(cleanHost),
        suffix: "или проверьте подключение к VPN",
      };
    case "glab_not_installed":
      return {
        prefix:
          record.hint ??
          record.error ??
          "GitLab CLI (glab) не установлен — установите glab и повторите отправку.",
      };
    case "not_configured":
      return {
        prefix:
          record.hint ?? record.error ?? "Не указаны хост или проект GitLab в настройках SAP ADE.",
      };
    case "project_inaccessible":
      return {
        prefix:
          record.hint ??
          record.error ??
          "Проект GitLab недоступен — проверьте путь проекта и права доступа в glab.",
      };
    case "network_error":
    case "timeout":
      return {
        prefix:
          record.hint ??
          record.error ??
          "Не удалось связаться с GitLab — проверьте подключение к VPN и повторите отправку.",
      };
    case "rate_limited":
      return {
        prefix:
          record.hint ??
          record.error ??
          "Превышен лимит отправки отчётов — повторите попытку чуть позже.",
      };
    default:
      return {
        prefix:
          record.hint ??
          record.error ??
          "Не удалось отправить отчёт через локальный glab — проверьте авторизацию или VPN.",
      };
  }
}
