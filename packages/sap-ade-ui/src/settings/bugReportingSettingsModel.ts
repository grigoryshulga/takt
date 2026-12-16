import type {
  BugReportCheckGlabStatus,
  BugReportingConfig,
  BugReportingMode,
  SapBugReportCheckGlabResult,
} from "../core/models";

export const BUG_REPORTING_MODE_ITEMS = [
  { id: "off", label: "Выкл" },
  { id: "consent", label: "По согласию" },
  { id: "auto", label: "Автоматически" },
] as const;

export const DEFAULT_BUG_REPORTING_CONFIG: BugReportingConfig = {
  mode: "off",
};

export function normalizeBugReportingMode(value: unknown): BugReportingMode {
  if (value === "consent" || value === "auto" || value === "off") return value;
  return "off";
}

export function bugReportingModeDescription(mode: BugReportingMode): string {
  switch (mode) {
    case "consent":
      return "Перед отправкой появится карточка отчёта. Секреты и данные SAP вырезаются автоматически.";
    case "auto":
      return "Отчёты отправляются автоматически без подтверждения. Секреты и данные SAP вырезаются автоматически.";
    case "off":
      return "Отправка отчётов отключена. Секреты и данные SAP не покидают окружение.";
  }
}

export function sanitizeGitlabHostInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
    return parsed.host.trim();
  } catch {
    const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const withoutAuth = withoutScheme.includes("@")
      ? withoutScheme.slice(withoutScheme.lastIndexOf("@") + 1)
      : withoutScheme;
    return (withoutAuth.split(/[/?#]/)[0] ?? "").trim();
  }
}

export function sanitizeGitlabProjectInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.includes("@")) {
    try {
      const parsed = new URL(
        /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
      );
      return parsed.pathname.replace(/^\/+|\/+$/g, "").trim();
    } catch {
      const afterAt = trimmed.includes("@") ? trimmed.slice(trimmed.lastIndexOf("@") + 1) : trimmed;
      const slashIdx = afterAt.indexOf("/");
      const pathPart = slashIdx >= 0 ? afterAt.slice(slashIdx + 1) : afterAt;
      return (
        pathPart
          .split(/[?#]/)[0]
          ?.replace(/^\/+|\/+$/g, "")
          .trim() ?? ""
      );
    }
  }
  return (
    trimmed
      .split(/[?#]/)[0]
      ?.replace(/^\/+|\/+$/g, "")
      .trim() ?? ""
  );
}

export function formatGlabAuthCommand(host?: string | undefined): string {
  const cleanHost = host ? sanitizeGitlabHostInput(host) : "";
  return `glab auth login --hostname ${cleanHost || "gitlab.example.com"}`;
}

export interface GlabStatusPresentation {
  readonly tone: "idle" | "ok" | "warning" | "error";
  readonly status: BugReportCheckGlabStatus | "idle";
  readonly title: string;
  readonly username?: string | undefined;
  readonly host?: string | undefined;
  readonly command?: string | undefined;
  readonly hint?: string | undefined;
}

export function describeGlabCheckResult(
  result: SapBugReportCheckGlabResult | null,
  fallbackHost?: string | undefined,
): GlabStatusPresentation {
  const resolvedHost = sanitizeGitlabHostInput(result?.gitlabHost ?? fallbackHost ?? "");
  if (!result) {
    return {
      tone: "idle",
      status: "idle",
      title: "Статус glab не проверен",
      ...(resolvedHost ? { host: resolvedHost } : {}),
    };
  }
  switch (result.status) {
    case "ok": {
      const rawUser = result.username?.trim();
      const username = rawUser ? (rawUser.startsWith("@") ? rawUser : `@${rawUser}`) : undefined;
      return {
        tone: "ok",
        status: "ok",
        title: "glab подключён",
        ...(username ? { username } : {}),
        ...(resolvedHost ? { host: resolvedHost } : {}),
      };
    }
    case "glab_not_authenticated":
      return {
        tone: "warning",
        status: "glab_not_authenticated",
        title: "glab не авторизован",
        command: formatGlabAuthCommand(resolvedHost),
        ...(result.hint ? { hint: result.hint } : {}),
      };
    case "glab_not_installed":
      return {
        tone: "warning",
        status: "glab_not_installed",
        title: "glab не найден",
        hint:
          result.hint ??
          result.message ??
          "Установите локальный GitLab CLI (glab) и выполните авторизацию.",
      };
    case "not_configured":
      return {
        tone: "warning",
        status: "not_configured",
        title: "Подключение не настроено",
        hint: result.hint ?? result.message ?? "Укажите хост и проект GitLab.",
      };
    case "project_inaccessible":
      return {
        tone: "error",
        status: "project_inaccessible",
        title: "Проект GitLab недоступен",
        hint:
          result.hint ??
          result.message ??
          "Проверьте путь проекта и права доступа в локальном glab.",
      };
    case "network_error":
      return {
        tone: "error",
        status: "network_error",
        title: "Ошибка сети или VPN",
        hint:
          result.hint ??
          result.message ??
          "Проверьте подключение к VPN и доступность хоста GitLab.",
      };
    case "timeout":
      return {
        tone: "error",
        status: "timeout",
        title: "Превышено время ожидания glab",
        hint: result.hint ?? result.message ?? "Проверьте подключение к VPN и повторите проверку.",
      };
    case "rate_limited":
      return {
        tone: "warning",
        status: "rate_limited",
        title: "Превышен лимит запросов",
        hint: result.hint ?? result.message ?? "Повторите проверку чуть позже.",
      };
  }
}
