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
export const bugReportingModeDescription = (m: BugReportingMode) => MODE_DESC[m];

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
export function sanitizeGitlabHostInput(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  try {
    return new URL(SCHEME.test(t) ? t : `https://${t}`).host.trim();
  } catch {
    const s = t.replace(SCHEME, "");
    return ((s.includes("@") ? s.slice(s.lastIndexOf("@") + 1) : s).split(/[/?#]/)[0] ?? "").trim();
  }
}
export function sanitizeGitlabProjectInput(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (SCHEME.test(t) || t.includes("@")) {
    try {
      return new URL(SCHEME.test(t) ? t : `https://${t}`).pathname.replace(/^\/+|\/+$/g, "").trim();
    } catch {
      const a = t.includes("@") ? t.slice(t.lastIndexOf("@") + 1) : t,
        idx = a.indexOf("/");
      return (
        (idx >= 0 ? a.slice(idx + 1) : a)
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
export const formatGlabAuthCommand = (host?: string | undefined) =>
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
const META: Readonly<
  Record<
    Exclude<BugReportCheckGlabStatus, "ok" | "glab_not_authenticated">,
    readonly ["warning" | "error", string, string]
  >
> = {
  glab_not_installed: [
    "warning",
    "glab не найден",
    "Установите локальный GitLab CLI (glab) и выполните авторизацию.",
  ],
  not_configured: ["warning", "Подключение не настроено", "Укажите хост и проект GitLab."],
  project_inaccessible: [
    "error",
    "Проект GitLab недоступен",
    "Проверьте путь проекта и права доступа в локальном glab.",
  ],
  network_error: [
    "error",
    "Ошибка сети или VPN",
    "Проверьте подключение к VPN и доступность хоста GitLab.",
  ],
  timeout: [
    "error",
    "Превышено время ожидания glab",
    "Проверьте подключение к VPN и повторите проверку.",
  ],
  rate_limited: ["warning", "Превышен лимит запросов", "Повторите проверку чуть позже."],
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
    const u = result.username?.trim();
    return {
      tone: "ok",
      status: "ok",
      title: "glab подключён",
      ...(u ? { username: u.startsWith("@") ? u : `@${u}` } : {}),
      ...(host ? { host } : {}),
    };
  }
  if (result.status === "glab_not_authenticated")
    return {
      tone: "warning",
      status: "glab_not_authenticated",
      title: "glab не авторизован",
      command: formatGlabAuthCommand(host),
      ...(result.hint ? { hint: result.hint } : {}),
    };
  const [tone, title, hint] = META[result.status];
  return { tone, status: result.status, title, hint: result.hint ?? result.message ?? hint };
}
