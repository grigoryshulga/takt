// oxlint-disable effecttsgo/node-builtin-import -- The audit tail read is a plain Node boundary called from the HTTP seam.
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as NodeFS from "node:fs";

import { redactSapSecrets } from "./ports/eventBus.ts";
import type {
  SapDiagnosticsCollectResult,
  SapDiagnosticsEnvironment,
  SapDiagnosticsErrorEntry,
  SapDiagnosticsHostMode,
  SapDiagnosticsSecretBackend,
} from "./protocol.ts";

const DEFAULT_ERROR_LIMIT = 5;
const MAX_ERROR_LIMIT = 10;
const MAX_MESSAGE_LENGTH = 160;
const MAX_AUDIT_TAIL_BYTES = 512 * 1024;
const ENVIRONMENTS: readonly SapDiagnosticsEnvironment[] = ["DEV", "TEST", "PRD"];
const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");
const SECRET_BACKENDS: ReadonlySet<string> = new Set([
  "keychain",
  "safeStorage",
  "1password",
  "file-0600",
  "none",
]);
const AUDIT_ERROR_OUTCOMES: ReadonlySet<string> = new Set([
  "error",
  "failed",
  "failed_preflight",
  "partial_stopped",
]);
const ENV_ALIASES: Readonly<Record<string, SapDiagnosticsEnvironment>> = {
  DEV: "DEV",
  TEST: "TEST",
  [LEGACY_TEST_TIER]: "TEST",
  QA: "TEST",
  PRD: "PRD",
  PROD: "PRD",
  PRODUCTION: "PRD",
};
const CORPORATE_TLDS =
  "com|net|org|io|ru|su|de|eu|uk|cloud|corp|local|localdomain|internal|intra|intranet|lan|home";
const SECRET_KEY_RE =
  "(?:sap[-_]?password|sap[-_]?user|x-csrf-token|csrf[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|api[-_]?key|apikey|password|passwd|secret|token|jsessionid|mysapsso2|sap-usercontext|session(?:[-_]?id)?|user(?:name)?|login)";

const PRE_REDACT_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, "[redacted-pem]"],
  [/\b(set-cookie|cookie)\s*:\s*[^\r\n]+/gi, "$1: [redacted]"],
  [/\b(Authorization)\s*:\s*(Digest|OAuth|AWS4-HMAC-SHA256)\s+[^\r\n]+/gi, "$1: $2 [redacted]"],
  [/\b(Authorization)\s*:\s*([A-Za-z][A-Za-z0-9_-]*)\s+\S+/gi, "$1: $2 [redacted]"],
];

const DIAGNOSTIC_PATTERNS: ReadonlyArray<readonly [RegExp, string | ((m: string) => string)]> = [
  [/\bsap_sessionid_[a-z0-9_]+\s*=\s*["']?[^\s"',;]+["']?/gi, "[redacted-session]"],
  [
    /\b([a-z0-9_-]*sessionid[a-z0-9_-]*|mysapsso2|sap-usercontext)\s*=\s*["']?[^\s"',;]+["']?/gi,
    "$1=[redacted]",
  ],
  [
    new RegExp(`\\b(${SECRET_KEY_RE})\\b["']?\\s*[:=]\\s*"(?:\\\\.|[^"\\\\])*"`, "gi"),
    '$1="[redacted]"',
  ],
  [
    new RegExp(`\\b(${SECRET_KEY_RE})\\b["']?\\s*[:=]\\s*'(?:\\\\.|[^'\\\\])*'`, "gi"),
    "$1='[redacted]'",
  ],
  [
    new RegExp(
      `\\b(${SECRET_KEY_RE})\\b["']?\\s*[:=]\\s*(?!\\[redacted\\])[^\\s"',;}\\]\\)]+`,
      "gi",
    ),
    "$1=[redacted]",
  ],
  [/\b(Bearer|Basic)\s+(?!\[redacted\])\S+/gi, "$1 [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g, "[redacted-token]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[redacted-token]"],
  [/\b[a-z][a-z0-9+.-]*:\/\/(?:\[[0-9a-f:.]+\]|[^\s"'<>`)\]])[^\s"'<>`)\]]*/gi, "[url]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [
    /\b[A-Za-z]:[\\/]Users[\\/](?:[^\s\\/"'`<>|]+(?: [^\s\\/"'`<>|]+){0,2}[\\/])+[^\s"'`<>|]*/gi,
    "[path]",
  ],
  [/\b[A-Za-z]:[\\/][^\s"'`<>|]*/g, "[path]"],
  [/\\\\[^\s"'`<>|]+/g, "[path]"],
  [
    /(?<![\p{L}\p{N}_./-])\/(?:home|Users)\/(?:[^\s/"'`<>|]+(?: [^\s/"'`<>|]+){0,2}\/)+[^\s"'`<>|]*/giu,
    "[path]",
  ],
  [/(?<![\p{L}\p{N}_./-])~\/[^\s"'`<>|]+/gu, "[path]"],
  [/(?<![\p{L}\p{N}_./-])\/(?:home|Users|root|var|etc|opt|tmp|mnt|srv)\b[^\s"'`<>|]*/gu, "[path]"],
  [/(?<![\p{L}\p{N}_./-])~?\/(?:[\p{L}\p{N}_.@~+-]+\/)+[\p{L}\p{N}_.@~+-]*/gu, "[path]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[ip]"],
  [
    /(?<![\w:])(?=[0-9a-f:]*[0-9a-f])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4})(?![\w:])/gi,
    "[ip]",
  ],
  [new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${CORPORATE_TLDS})\\b`, "gi"), "[host]"],
  [/\blocalhost\b/gi, "[host]"],
  [/\b[A-Z][A-Z0-9]{2}K\d{6}\b/g, "[transport]"],
  [
    /(?<![\p{L}\p{N}_])(?:sap[-_]?client|client|mandt|mandant|мандант\p{L}*)\s*(?:[:=№#]\s*)?["'«„]?\d{3}["'»“]?(?!\d)/giu,
    "[client]",
  ],
  [
    /\b([A-Za-z][A-Za-z0-9]{2,3})\s*(?:\/\s*\d{3}|\(\s*\d{3}\s*\))(?!\d)/gi,
    (m) =>
      ENV_ALIASES[(/^[A-Za-z][A-Za-z0-9]{2,3}/.exec(m)?.[0] ?? "").toUpperCase()] ?? "[system]",
  ],
  [
    new RegExp(`(?<![A-Za-z])(DEV|TEST|PRD|PROD|${LEGACY_TEST_TIER})_\\d{3}(?!\\d)`, "gi"),
    (m) => ENV_ALIASES[(/^[A-Za-z]+/.exec(m)?.[0] ?? "").toUpperCase()] ?? "TEST",
  ],
  [new RegExp(`(?<![A-Za-z])${LEGACY_TEST_TIER}\\s*\\/?\\s*\\d{3}(?!\\d)`, "gi"), "TEST"],
  [new RegExp(`(?<![A-Za-z])${LEGACY_TEST_TIER}(?![A-Za-z])`, "gi"), "TEST"],
  [/(?<![\p{L}\p{N}_])(?:system|sid|система)\s*[:=]\s*[A-Za-z][A-Za-z0-9]{2}\b/giu, "[system]"],
  [
    /(?<![\p{L}\p{N}_])(?:[Ss][Yy][Ss][Tt][Ee][Mm]|[Ss][Ii][Dd]|[Сс][Ии][Сс][Тт][Ее][Мм][Аа])\s+[A-Z][A-Z0-9]{2}\b/gu,
    "[system]",
  ],
  [/\bPROD\b/gi, "PRD"],
  [/[·•]/g, "-"],
];

export function sanitizeDiagnosticText(text: string): string {
  let current = redactSapSecrets(
    PRE_REDACT_PATTERNS.reduce((acc, [re, rep]) => acc.replace(re, rep), text),
  );
  for (const [re, rep] of DIAGNOSTIC_PATTERNS)
    current = typeof rep === "string" ? current.replace(re, rep) : current.replace(re, rep);
  return current;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const SAFE_VERSION = /^v?\d{1,4}(?:\.\d{1,6}){0,3}(?:[-+][0-9A-Za-z.-]{1,32})?$/;
const safeVersion = (v: unknown): string | null =>
  typeof v === "string" && SAFE_VERSION.test(v.trim()) ? sanitizeDiagnosticText(v.trim()) : null;
const safeToken = (v: unknown, re: RegExp, fallback: string): string =>
  typeof v === "string" && re.test(v.trim()) ? sanitizeDiagnosticText(v.trim()) : fallback;
const normEnv = (v: unknown): SapDiagnosticsEnvironment | null =>
  typeof v === "string" ? (ENV_ALIASES[v.trim().toUpperCase()] ?? null) : null;
const toUtcIso = (v: unknown): string | null =>
  typeof v === "string" || typeof v === "number"
    ? Option.match(DateTime.make(v), {
        onNone: () => null,
        onSome: (d) => DateTime.formatIso(d).replace(/\.\d{3}Z$/, "Z"),
      })
    : null;
const clampLimit = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(MAX_ERROR_LIMIT, Math.max(1, Math.floor(v)))
    : DEFAULT_ERROR_LIMIT;

export function summarizeSapProfiles(settingsSnapshot: unknown) {
  const byEnvironment: Record<SapDiagnosticsEnvironment, number> = { DEV: 0, TEST: 0, PRD: 0 };
  if (!isRec(settingsSnapshot) || !Array.isArray(settingsSnapshot.profiles))
    return { available: false, total: 0, byEnvironment };
  let total = 0;
  for (const profile of settingsSnapshot.profiles) {
    if (!isRec(profile)) continue;
    total += 1;
    const envs = new Set<SapDiagnosticsEnvironment>();
    for (const raw of [
      ...(Array.isArray(profile.availableEnvs) ? profile.availableEnvs : []),
      ...(isRec(profile.environments) ? Object.keys(profile.environments) : []),
      profile.defaultEnv,
    ]) {
      const e = normEnv(raw);
      if (e) envs.add(e);
    }
    if (envs.size === 0) {
      const s = typeof profile.system === "string" ? profile.system : "";
      const derived =
        normEnv(profile.environment) ??
        (/(^|[-_\s])(prd|prod|production)([-_\s]|$)/i.test(s)
          ? "PRD"
          : new RegExp(
                `(^|[-_\\s])(${LEGACY_TEST_TIER.toLowerCase()}|qa|test|preprod|stg)([-_\\s]|$)`,
                "i",
              ).test(s)
            ? "TEST"
            : /(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i.test(s)
              ? "DEV"
              : null);
      if (derived) envs.add(derived);
    }
    for (const e of envs) byEnvironment[e] += 1;
  }
  return { available: true, total, byEnvironment };
}

export function parseRecentAuditErrors(
  auditJsonl: string | null,
  limit = DEFAULT_ERROR_LIMIT,
): SapDiagnosticsErrorEntry[] {
  if (!auditJsonl) return [];
  const max = clampLimit(limit);
  const entries: SapDiagnosticsErrorEntry[] = [];
  const lines = auditJsonl.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0 && entries.length < max; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRec(rec)) continue;
    const rawCode = typeof rec.errorCode === "string" ? rec.errorCode.trim() : "";
    if (!AUDIT_ERROR_OUTCOMES.has(typeof rec.outcome === "string" ? rec.outcome : "") && !rawCode)
      continue;
    const collapsed = sanitizeDiagnosticText(
      typeof rec.errorMessage === "string" ? rec.errorMessage : "",
    )
      .replace(/[`\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    entries.push({
      timestamp: toUtcIso(rec.timestamp),
      kind: safeToken(rec.kind, /^[a-z][a-z_]{0,31}$/, "unknown"),
      code: /^[A-Za-z0-9_.:-]{1,64}$/.test(rawCode) ? sanitizeDiagnosticText(rawCode) : null,
      message:
        collapsed.length > MAX_MESSAGE_LENGTH
          ? `${collapsed.slice(0, MAX_MESSAGE_LENGTH - 1).trimEnd()}…`
          : collapsed || "Без описания",
    });
  }
  return entries;
}

export function readDiagnosticsAuditTail(
  filePath: string,
  maxBytes = MAX_AUDIT_TAIL_BYTES,
): string | null {
  let fd: number | undefined;
  try {
    fd = NodeFS.openSync(filePath, "r");
    const size = NodeFS.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    NodeFS.readSync(fd, buf, 0, length, size - length);
    const text = buf.toString("utf8");
    return size > length ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return null;
  } finally {
    if (fd !== undefined)
      try {
        NodeFS.closeSync(fd);
      } catch {}
  }
}

export interface SapDiagnosticsInput {
  readonly generatedAt: string;
  readonly appVersion?: unknown;
  readonly adapterVersion: string;
  readonly hostMode: SapDiagnosticsHostMode;
  readonly os: { readonly platform: string; readonly release: string; readonly arch: string };
  readonly nodeVersion: string;
  readonly sidecar: { readonly available: boolean; readonly version?: unknown };
  readonly secretProtection: { readonly backend?: unknown; readonly protected?: unknown } | null;
  readonly settingsSnapshot: unknown;
  readonly auditJsonl: string | null;
  readonly errorLimit?: unknown;
}

export function buildSapDiagnosticsReport(input: SapDiagnosticsInput): SapDiagnosticsCollectResult {
  const backend =
    typeof input.secretProtection?.backend === "string" &&
    SECRET_BACKENDS.has(input.secretProtection.backend)
      ? (input.secretProtection.backend as SapDiagnosticsSecretBackend)
      : "none";
  const report: Omit<SapDiagnosticsCollectResult, "markdown"> = {
    generatedAt: toUtcIso(input.generatedAt) ?? "н/д",
    app: {
      appVersion: safeVersion(input.appVersion),
      adapterVersion: safeVersion(input.adapterVersion) ?? "н/д",
      hostMode: input.hostMode,
    },
    os: {
      platform: safeToken(input.os.platform, /^[a-z0-9]{1,16}$/, "unknown"),
      release: safeToken(input.os.release, /^[0-9A-Za-z._+-]{1,64}$/, "unknown"),
      arch: safeToken(input.os.arch, /^[a-z0-9_]{1,16}$/, "unknown"),
    },
    runtime: { node: safeVersion(input.nodeVersion) ?? "unknown" },
    sidecar: {
      available: input.sidecar.available,
      version: input.sidecar.available ? safeVersion(input.sidecar.version) : null,
    },
    secrets: {
      backend,
      protected: backend !== "none" && input.secretProtection?.protected === true,
    },
    profiles: summarizeSapProfiles(input.settingsSnapshot),
    recentErrors: parseRecentAuditErrors(input.auditJsonl, clampLimit(input.errorLimit)),
  };
  const lines = [
    `Takt: ${report.app.appVersion ?? "н/д"}`,
    `Адаптер: ${report.app.adapterVersion}`,
    `Хост: ${report.app.hostMode}`,
    `OS: ${report.os.platform} ${report.os.release} ${report.os.arch}`,
    `Node: ${report.runtime.node}`,
    `Sidecar: ${report.sidecar.available ? (report.sidecar.version ?? "версия н/д") : "недоступен"}`,
    `Секреты: ${report.secrets.backend} (${report.secrets.protected ? "защищены" : "не защищены"})`,
    report.profiles.available
      ? `Профили: ${report.profiles.total}, контуры ${ENVIRONMENTS.map((e) => `${e} ${report.profiles.byEnvironment[e]}`).join(", ")}`
      : "Профили: недоступно",
    ...(report.recentErrors.length === 0
      ? ["Последние ошибки: нет"]
      : [
          `Последние ошибки (${report.recentErrors.length}):`,
          ...report.recentErrors.map(
            (e) =>
              `- ${e.timestamp ?? "время н/д"} ${e.kind}${e.code ? ` [${e.code}]` : ""} ${e.message}`,
          ),
        ]),
    `Сформировано: ${report.generatedAt}`,
  ];
  return { ...report, markdown: sanitizeDiagnosticText(["```text", ...lines, "```"].join("\n")) };
}
