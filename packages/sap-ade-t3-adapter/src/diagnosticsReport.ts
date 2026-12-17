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
  QAS: "TEST",
  QA: "TEST",
  PRD: "PRD",
  PROD: "PRD",
  PRODUCTION: "PRD",
};

const CORPORATE_TLDS =
  "sdvor\\.com|itlabs\\.io|com|net|org|io|ru|su|de|eu|uk|cloud|corp|local|localdomain|internal|intra|intranet|lan|home";

/** Ordered regex redactions; each runs after `redactSapSecrets` on every free-form string. */
const DIAGNOSTIC_PATTERNS: ReadonlyArray<readonly [RegExp, string | ((match: string) => string)]> =
  [
    [
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
      "[redacted-key]",
    ],
    [
      /\b(sap[-_]?password|sap[-_]?user|x-csrf-token|csrf[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|set-cookie|jsessionid|mysapsso2|session(?:[-_]?id)?|user(?:name)?|login)\b["']?\s*[:=]\s*["']?[^\s"',;}]+["']?/gi,
      "$1=[redacted]",
    ],
    [/\b(Bearer|Basic)\s+(?!\[redacted\])\S+/gi, "$1 [redacted]"],
    [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g, "[redacted-token]"],
    [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[redacted-token]"],
    [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`)\]]+/gi, "[url]"],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
    [/\b[A-Za-z]:[\\/][^\s"'`<>|]*/g, "[path]"],
    [/\\\\[^\s"'`<>|]+/g, "[path]"],
    [/(?<![\w.:/-])~?\/(?:[\w.@~+-]+\/)+[\w.@~+-]*/g, "[path]"],
    [/(?<![\w.:/-])\/(?:home|Users|root|var|etc|opt|tmp|mnt|srv)\b[^\s"'`]*/g, "[path]"],
    [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[ip]"],
    [
      /(?<![\w:])(?=[0-9a-f:]*[0-9a-f])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4})(?![\w:])/gi,
      "[ip]",
    ],
    [new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${CORPORATE_TLDS})\\b`, "gi"), "[host]"],
    [/\b(?:sdvor\.com|itlabs\.io|localhost)\b/gi, "[host]"],
    [/\b[A-Z][A-Z0-9]{2}K\d{6}\b/g, "[transport]"],
    [/\b(?:sap[-_]?client|client|mandt|mandant)\b["']?\s*[:=]\s*["']?\d{3}\b["']?/gi, "[client]"],
    [/(?<![\p{L}\p{N}_])(?:client|mandant|мандант\p{L}*)\s*(?:№|#|:)?\s*\d{3}\b/giu, "[client]"],
    [
      /\b([A-Z][A-Z0-9]{2,3})\s*(?:\/\s*\d{3}|\(\s*\d{3}\s*\))(?!\d)/g,
      (match) => {
        const system = /^[A-Z][A-Z0-9]{2,3}/.exec(match)?.[0] ?? "";
        return ENV_ALIASES[system] ?? "[system]";
      },
    ],
    [/(?<![\p{L}\p{N}_])(?:system|sid|система)\s*[:=]?\s*[A-Z][A-Z0-9]{2}\b/gu, "[system]"],
    [/\bQAS\b/gi, "TEST"],
    [/\bPROD\b/g, "PRD"],
    [/[·•]/g, "-"],
  ];

/** Redacts secrets, URLs, hosts, IPs, user paths, emails, SAP clients and SIDs from free text. */
export function sanitizeDiagnosticText(text: string): string {
  let current = redactSapSecrets(text);
  for (const [pattern, replacement] of DIAGNOSTIC_PATTERNS) {
    current =
      typeof replacement === "string"
        ? current.replace(pattern, replacement)
        : current.replace(pattern, replacement);
  }
  return current;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toSingleLine = (text: string, maxLength: number): string => {
  const collapsed = sanitizeDiagnosticText(text)
    .replace(/[`\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return collapsed.length > maxLength
    ? `${collapsed.slice(0, maxLength - 1).trimEnd()}…`
    : collapsed;
};

const SAFE_VERSION = /^v?\d{1,4}(?:\.\d{1,6}){0,3}(?:[-+][0-9A-Za-z.-]{1,32})?$/;

const safeVersion = (value: unknown): string | null =>
  typeof value === "string" && SAFE_VERSION.test(value.trim()) ? value.trim() : null;

const safeToken = (value: unknown, pattern: RegExp, fallback: string): string =>
  typeof value === "string" && pattern.test(value.trim()) ? value.trim() : fallback;

export function normalizeDiagnosticsEnvironment(value: unknown): SapDiagnosticsEnvironment | null {
  if (typeof value !== "string") return null;
  return ENV_ALIASES[value.trim().toUpperCase()] ?? null;
}

const landscapeFromSystemLabel = (value: unknown): SapDiagnosticsEnvironment | null => {
  if (typeof value !== "string") return null;
  if (/(^|[-_\s])(prd|prod|production)([-_\s]|$)/i.test(value)) return "PRD";
  if (/(^|[-_\s])(qas|qa|test|preprod|stg)([-_\s]|$)/i.test(value)) return "TEST";
  if (/(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i.test(value)) return "DEV";
  return null;
};

export interface SapDiagnosticsProfileSummary {
  readonly available: boolean;
  readonly total: number;
  readonly byEnvironment: Readonly<Record<SapDiagnosticsEnvironment, number>>;
}

/** Reduces a raw `sap.settings` snapshot to anonymous counters; names, ids, hosts and clients are dropped. */
export function summarizeSapProfiles(settingsSnapshot: unknown): SapDiagnosticsProfileSummary {
  const byEnvironment: Record<SapDiagnosticsEnvironment, number> = { DEV: 0, TEST: 0, PRD: 0 };
  if (!isPlainRecord(settingsSnapshot) || !Array.isArray(settingsSnapshot.profiles)) {
    return { available: false, total: 0, byEnvironment };
  }
  let total = 0;
  for (const profile of settingsSnapshot.profiles) {
    if (!isPlainRecord(profile)) continue;
    total += 1;
    const envs = new Set<SapDiagnosticsEnvironment>();
    if (Array.isArray(profile.availableEnvs)) {
      for (const env of profile.availableEnvs) {
        const normalized = normalizeDiagnosticsEnvironment(env);
        if (normalized) envs.add(normalized);
      }
    }
    if (isPlainRecord(profile.environments)) {
      for (const key of Object.keys(profile.environments)) {
        const normalized = normalizeDiagnosticsEnvironment(key);
        if (normalized) envs.add(normalized);
      }
    }
    const defaultEnv = normalizeDiagnosticsEnvironment(profile.defaultEnv);
    if (defaultEnv) envs.add(defaultEnv);
    if (envs.size === 0) {
      const derived =
        normalizeDiagnosticsEnvironment(profile.environment) ??
        landscapeFromSystemLabel(profile.system);
      if (derived) envs.add(derived);
    }
    for (const env of envs) byEnvironment[env] += 1;
  }
  return { available: true, total, byEnvironment };
}

const toUtcIso = (value: unknown): string | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return Option.match(DateTime.make(value), {
    onNone: () => null,
    onSome: (parsed) => DateTime.formatIso(parsed).replace(/\.\d{3}Z$/, "Z"),
  });
};

export const clampDiagnosticsErrorLimit = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_ERROR_LIMIT, Math.max(1, Math.floor(value)))
    : DEFAULT_ERROR_LIMIT;

/** Newest-first error/failed audit entries with allowlisted fields; malformed lines are skipped. */
export function parseRecentAuditErrors(
  auditJsonl: string | null,
  limit: number = DEFAULT_ERROR_LIMIT,
): SapDiagnosticsErrorEntry[] {
  if (auditJsonl === null || auditJsonl.length === 0) return [];
  const max = clampDiagnosticsErrorLimit(limit);
  const entries: SapDiagnosticsErrorEntry[] = [];
  const lines = auditJsonl.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0 && entries.length < max; index -= 1) {
    const line = lines[index]?.trim();
    if (!line) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isPlainRecord(record)) continue;
    const outcome = typeof record.outcome === "string" ? record.outcome : "";
    const rawCode = typeof record.errorCode === "string" ? record.errorCode.trim() : "";
    if (!AUDIT_ERROR_OUTCOMES.has(outcome) && rawCode.length === 0) continue;
    const code = /^[A-Za-z0-9_.:-]{1,64}$/.test(rawCode) ? sanitizeDiagnosticText(rawCode) : null;
    const rawMessage = typeof record.errorMessage === "string" ? record.errorMessage : "";
    const message = toSingleLine(rawMessage, MAX_MESSAGE_LENGTH);
    entries.push({
      timestamp: toUtcIso(record.timestamp),
      kind: safeToken(record.kind, /^[a-z][a-z_]{0,31}$/, "unknown"),
      code,
      message: message.length > 0 ? message : "Без описания",
    });
  }
  return entries;
}

/** Reads at most the last 512 KiB of the audit log; a missing or unreadable file yields `null`. */
export function readDiagnosticsAuditTail(
  filePath: string,
  maxBytes: number = MAX_AUDIT_TAIL_BYTES,
): string | null {
  let fd: number | undefined;
  try {
    fd = NodeFS.openSync(filePath, "r");
    const size = NodeFS.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    NodeFS.readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A truncated head line is partial JSON; drop it so only whole records are parsed.
    return size > length ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        NodeFS.closeSync(fd);
      } catch {
        // Already closed.
      }
    }
  }
}

export interface SapDiagnosticsInput {
  /** UTC ISO timestamp of collection. */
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

const formatEnvCounts = (byEnvironment: Readonly<Record<SapDiagnosticsEnvironment, number>>) =>
  ENVIRONMENTS.map((env) => `${env} ${byEnvironment[env]}`).join(", ");

export function renderSapDiagnosticsMarkdown(
  report: Omit<SapDiagnosticsCollectResult, "markdown">,
): string {
  const lines = [
    `Takt: ${report.app.appVersion ?? "н/д"}`,
    `Адаптер: ${report.app.adapterVersion}`,
    `Хост: ${report.app.hostMode}`,
    `OS: ${report.os.platform} ${report.os.release} ${report.os.arch}`,
    `Node: ${report.runtime.node}`,
    `Sidecar: ${report.sidecar.available ? (report.sidecar.version ?? "версия н/д") : "недоступен"}`,
    `Секреты: ${report.secrets.backend} (${report.secrets.protected ? "защищены" : "не защищены"})`,
    report.profiles.available
      ? `Профили: ${report.profiles.total}, контуры ${formatEnvCounts(report.profiles.byEnvironment)}`
      : "Профили: недоступно",
  ];
  if (report.recentErrors.length === 0) {
    lines.push("Последние ошибки: нет");
  } else {
    lines.push(`Последние ошибки (${report.recentErrors.length}):`);
    for (const entry of report.recentErrors) {
      const code = entry.code ? ` [${entry.code}]` : "";
      lines.push(`- ${entry.timestamp ?? "время н/д"} ${entry.kind}${code} ${entry.message}`);
    }
  }
  lines.push(`Сформировано: ${report.generatedAt}`);
  const body = ["```text", ...lines, "```"].join("\n");
  return sanitizeDiagnosticText(body);
}

/** Builds the allowlisted, double-redacted diagnostics report; never throws on partial input. */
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
    recentErrors: parseRecentAuditErrors(
      input.auditJsonl,
      clampDiagnosticsErrorLimit(input.errorLimit),
    ),
  };
  return { ...report, markdown: renderSapDiagnosticsMarkdown(report) };
}
