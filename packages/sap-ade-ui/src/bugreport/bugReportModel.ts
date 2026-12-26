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

const dict = (s: string): Record<string, string> =>
  Object.fromEntries(s.split("|").map((p) => p.split(":")));
const COMP = dict(
  "sidecar:Локальный шлюз|ui:Интерфейс|mcp:MCP|publish:Публикация|ddic:Словарь DDIC|other:Другое",
);
const SEV = dict("low:Низкая|medium:Средняя|high:Высокая|critical:Критическая");
const REDACT = dict(
  "pem_private_key:приватные ключи PEM|diff:фрагменты diff|abap_source:исходный код ABAP|table_dump:дампы таблиц|credentials:учётные данные|token:токены|secret:секреты и пароли|email:адреса email|local_path:локальные пути|url:внутренние URL|sap_client:манданты SAP|ipv4:IPv4-адреса|ipv6:IPv6-адреса|sap_transport:номера запросов STMS|sap_system:идентификаторы систем SAP",
);
const FAIL = dict(
  "glab_not_installed:GitLab CLI (glab) не установлен. Установите glab и повторите отправку.|project_inaccessible:Проект GitLab недоступен. Проверьте путь проекта и права доступа в glab.|network_error:Не удалось связаться с GitLab. Проверьте подключение к VPN и повторите отправку.|timeout:Не удалось связаться с GitLab. Проверьте подключение к VPN и повторите отправку.|rate_limited:Превышен лимит отправки отчётов. Повторите попытку чуть позже.",
);
const CFG_ERRS = new Set([
  "not_configured",
  "glab_not_authenticated",
  "project_inaccessible",
  "glab_not_installed",
]);

export const BUG_REPORT_NOT_CONFIGURED_MESSAGE =
  "Получатель отчётов об ошибках не настроен. Укажите хост и проект GitLab в разделе «Настройки → SAP ADE → Отчётность об ошибках».";

export interface BugReportFailureView {
  readonly prefix: string;
  readonly command?: string | undefined;
  readonly suffix?: string | undefined;
}

export const localizeBugReportComponent = (c?: BugReportComponent) => (c && COMP[c]) || "Другое";
export const localizeBugReportSeverity = (s?: BugReportSeverity) => (s && SEV[s]) || "Средняя";
export const isBugReportSettingsErrorCode = (code?: BugReportRecord["errorCode"]) =>
  Boolean(code && CFG_ERRS.has(code));
export const normalizeBugReportNotConfiguredHint = (hint?: string | null) =>
  !hint?.trim() || /settings\s*(?:→|->)\s*bug\s*reporting/i.test(hint)
    ? BUG_REPORT_NOT_CONFIGURED_MESSAGE
    : hint.trim();

export function sanitizeBugReportEnvironment(raw?: string | null): SapEnvironment | null {
  const h =
    typeof raw === "string"
      ? raw
          .trim()
          .toUpperCase()
          .split(/[\s/:_-]+/)[0]
      : "";
  return h === "DEV"
    ? "DEV"
    : h === "TEST" || h === "QAS" || h === "TST" || h === "QA"
      ? "TEST"
      : h === "PRD" || h === "PROD"
        ? "PRD"
        : null;
}

export function validateSafeIssueUrl(url?: string | null): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    const p = new URL(url.trim());
    return p.protocol === "http:" || p.protocol === "https:" ? p.toString() : null;
  } catch {
    return null;
  }
}

export function formatBugReportIssueLabel(
  iid?: number | null,
  project?: string | null,
  url?: string | null,
): string {
  const safe = validateSafeIssueUrl(url);
  const last = (s?: string | null) =>
    s
      ?.trim()
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean)
      .at(-1);
  const repo =
    last(project) || last(safe ? new URL(safe).pathname.split("/-/issues/")[0] : "") || "takt";
  return typeof iid === "number" && Number.isFinite(iid) && iid > 0 ? `${repo} #${iid}` : repo;
}

export function formatBugReportRedactionsSummary(
  items?: readonly string[] | null,
  count?: number | null,
): string {
  const list = [
    ...new Set(
      (items ?? [])
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => REDACT[r.toLowerCase()] ?? r),
    ),
  ];
  if (!list.length) return "Токены, пароли и бизнес-данные SAP удалены";
  const j = list.join(", ");
  const text = `${j[0]!.toUpperCase()}${j.slice(1)} удалены`;
  return typeof count === "number" && count > 0 ? `${text} (${count})` : text;
}

export function describeBugReportFailure(
  record: Pick<BugReportRecord, "errorCode" | "hint" | "error">,
  gitlabHost?: string,
): BugReportFailureView {
  if (record.errorCode === "glab_not_authenticated") {
    return {
      prefix: "GitLab CLI (glab) не авторизован. Выполните",
      command: formatGlabAuthCommand(gitlabHost ? sanitizeGitlabHostInput(gitlabHost) : undefined),
      suffix: "или проверьте подключение к VPN",
    };
  }
  if (record.errorCode === "not_configured")
    return { prefix: normalizeBugReportNotConfiguredHint(record.hint) };
  return {
    prefix:
      record.hint ??
      record.error ??
      (record.errorCode ? FAIL[record.errorCode] : undefined) ??
      "Не удалось отправить отчёт через локальный glab. Проверьте авторизацию или VPN.",
  };
}
