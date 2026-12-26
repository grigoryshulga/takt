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

export const DEFAULT_BUG_REPORTING_CONFIG: BugReportingConfig = { mode: "off" };

export const normalizeBugReportingMode = (v: unknown): BugReportingMode =>
  v === "consent" || v === "auto" || v === "off" ? v : "off";

const MODE_DESC: Readonly<Record<BugReportingMode, string>> = {
  consent:
    "Перед отправкой появится карточка отчёта. Секреты и данные SAP вырезаются автоматически.",
  auto: "Отчёты отправляются автоматически без подтверждения. Секреты и данные SAP вырезаются автоматически.",
  off: "Отправка отчётов отключена. Секреты и данные SAP не покидают окружение.",
};
export const bugReportingModeDescription = (mode: BugReportingMode): string => MODE_DESC[mode];

export function sanitizeGitlabHostInput(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).host.trim();
  } catch {
    const noScheme = t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const noAuth = noScheme.includes("@")
      ? noScheme.slice(noScheme.lastIndexOf("@") + 1)
      : noScheme;
    return (noAuth.split(/[/?#]/)[0] ?? "").trim();
  }
}

export function sanitizeGitlabProjectInput(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.includes("@")) {
    try {
      return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).pathname
        .replace(/^\/+|\/+$/g, "")
        .trim();
    } catch {
      const afterAt = t.includes("@") ? t.slice(t.lastIndexOf("@") + 1) : t;
      const idx = afterAt.indexOf("/");
      return (
        (idx >= 0 ? afterAt.slice(idx + 1) : afterAt)
          .split(/[?#]/)[0]
          ?.replace(/^\/+|\/+$/g, "")
          .trim() ?? ""
      );
    }
  }
  return (
    t
      .split(/[?#]/)[0]
      ?.replace(/^\/+|\/+$/g, "")
      .trim() ?? ""
  );
}

export const formatGlabAuthCommand = (host?: string | undefined): string =>
  `glab auth login --hostname ${(host ? sanitizeGitlabHostInput(host) : "") || "gitlab.example.com"}`;

export interface GlabStatusPresentation {
  readonly tone: "idle" | "ok" | "warning" | "error";
  readonly status: BugReportCheckGlabStatus | "idle";
  readonly title: string;
  readonly username?: string | undefined;
  readonly host?: string | undefined;
  readonly command?: string | undefined;
  readonly hint?: string | undefined;
}

const GLAB_STATUS_META: Readonly<
  Record<
    Exclude<BugReportCheckGlabStatus, "ok" | "glab_not_authenticated">,
    { tone: "warning" | "error"; title: string; hint: string }
  >
> = {
  glab_not_installed: {
    tone: "warning",
    title: "glab не найден",
    hint: "Установите локальный GitLab CLI (glab) и выполните авторизацию.",
  },
  not_configured: {
    tone: "warning",
    title: "Подключение не настроено",
    hint: "Укажите хост и проект GitLab.",
  },
  project_inaccessible: {
    tone: "error",
    title: "Проект GitLab недоступен",
    hint: "Проверьте путь проекта и права доступа в локальном glab.",
  },
  network_error: {
    tone: "error",
    title: "Ошибка сети или VPN",
    hint: "Проверьте подключение к VPN и доступность хоста GitLab.",
  },
  timeout: {
    tone: "error",
    title: "Превышено время ожидания glab",
    hint: "Проверьте подключение к VPN и повторите проверку.",
  },
  rate_limited: {
    tone: "warning",
    title: "Превышен лимит запросов",
    hint: "Повторите проверку чуть позже.",
  },
};

export function describeGlabCheckResult(
  result: SapBugReportCheckGlabResult | null,
  fallbackHost?: string | undefined,
): GlabStatusPresentation {
  const host = sanitizeGitlabHostInput(result?.gitlabHost ?? fallbackHost ?? "");
  if (!result)
    return {
      tone: "idle",
      status: "idle",
      title: "Статус glab не проверен",
      ...(host ? { host } : {}),
    };
  if (result.status === "ok") {
    const rawUser = result.username?.trim();
    const username = rawUser ? (rawUser.startsWith("@") ? rawUser : `@${rawUser}`) : undefined;
    return {
      tone: "ok",
      status: "ok",
      title: "glab подключён",
      ...(username ? { username } : {}),
      ...(host ? { host } : {}),
    };
  }
  if (result.status === "glab_not_authenticated") {
    return {
      tone: "warning",
      status: "glab_not_authenticated",
      title: "glab не авторизован",
      command: formatGlabAuthCommand(host),
      ...(result.hint ? { hint: result.hint } : {}),
    };
  }
  const meta = GLAB_STATUS_META[result.status];
  return {
    tone: meta.tone,
    status: result.status,
    title: meta.title,
    hint: result.hint ?? result.message ?? meta.hint,
  };
}
