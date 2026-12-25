/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE MCP App header summaries are domain copy outside T3Code's English i18n catalog */
import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";

import {
  extractSapToolResultMetaEnv,
  parseSapEnhancementsPayload,
  unwrapSapToolInputRecord,
  type SapMcpAppMetadata,
} from "./sapMcpApps";

export type SapMcpAppEnv = "DEV" | "DEV_DATA" | "TEST" | "PRD";

export type SapMcpAppStmsEnv = "DEV" | "TEST" | "PRD";

export type SapMcpAppHeaderTone = "neutral" | "error" | "warning" | "loading";

export type SapMcpAppStmsStageStatus = "ok" | "warning" | "error" | "pending";

export interface SapMcpAppStmsStageSummary {
  readonly env: SapMcpAppStmsEnv;
  readonly status: SapMcpAppStmsStageStatus;
  readonly tooltip: string;
}

export type SapMcpAppStatusBadge =
  | { readonly kind: "ready"; readonly label: string }
  | { readonly kind: "faster"; readonly label: string }
  | { readonly kind: "error"; readonly label: string }
  | { readonly kind: "warning"; readonly label: string }
  | { readonly kind: "loading"; readonly label: string }
  | { readonly kind: "stms"; readonly stages: ReadonlyArray<SapMcpAppStmsStageSummary> };

export interface SapMcpAppSummary {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly env?: SapMcpAppEnv | undefined;
  readonly showEnvBadge: boolean;
  readonly tone: SapMcpAppHeaderTone;
  readonly status: SapMcpAppStatusBadge;
}

export interface ExtractSapMcpAppSummaryInput {
  readonly meta: SapMcpAppMetadata;
  readonly toolInput?: unknown;
  readonly toolResult?: McpAppCallToolResult | undefined;
  readonly isLoading?: boolean | undefined;
  readonly isAssetError?: boolean | undefined;
  readonly navigatedAway?: boolean | undefined;
  readonly fallbackEnv?: SapMcpAppEnv | undefined;
}

interface SummaryContext {
  readonly meta: SapMcpAppMetadata;
  readonly data: Record<string, unknown> | undefined;
  readonly args: Record<string, unknown> | undefined;
  readonly toolResult: McpAppCallToolResult | undefined;
  readonly env: SapMcpAppEnv | undefined;
  readonly isLoading: boolean;
  readonly hasError: boolean;
}

const CANONICAL_STMS_ENVS: ReadonlyArray<SapMcpAppStmsEnv> = ["DEV", "TEST", "PRD"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asNonNegInt(value: unknown): number | undefined {
  const num = asFiniteNumber(value);
  if (num === undefined || num < 0) return undefined;
  return Math.trunc(num);
}

export function pluralizeRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export function formatIntRu(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return `${sign}${grouped}`;
}

export function normalizeSapMcpAppEnv(raw: unknown): SapMcpAppEnv | undefined {
  const text = asNonEmptyString(raw);
  if (!text) return undefined;
  const tokens = text
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  if (
    tokens.includes("DEVDATA") ||
    (tokens.includes("DEV") && (tokens.includes("DATA") || tokens.includes("D")))
  ) {
    return "DEV_DATA";
  }
  if (tokens.some((t) => t === "PRD" || t === "PROD" || t === "PRODUCTION")) {
    return "PRD";
  }
  if (
    tokens.some(
      (t) => t === "TEST" || t === "TST" || t === "STAGING" || t === "QAS" || /^QA\d*$/.test(t),
    )
  ) {
    return "TEST";
  }
  if (tokens.some((t) => t === "DEV" || t === "DEVELOPMENT")) {
    return "DEV";
  }
  return undefined;
}

function buildSummary(
  ctx: SummaryContext,
  fields: {
    readonly title: string;
    readonly subtitle?: string | undefined;
    readonly tone: SapMcpAppHeaderTone;
    readonly status: SapMcpAppStatusBadge;
    readonly showEnvBadge?: boolean | undefined;
  },
): SapMcpAppSummary {
  return {
    title: fields.title,
    ...(fields.subtitle !== undefined ? { subtitle: fields.subtitle } : {}),
    env: ctx.env,
    showEnvBadge: fields.showEnvBadge ?? ctx.env !== undefined,
    tone: fields.tone,
    status: fields.status,
  };
}

function resolveCommonPendingOrError(
  ctx: SummaryContext,
  title: string,
  subtitle?: string,
): SapMcpAppSummary | undefined {
  if (ctx.isLoading) {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "loading",
      status: { kind: "loading", label: "Загрузка..." },
    });
  }
  if (ctx.hasError) {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "error",
      status: { kind: "error", label: "Ошибка" },
    });
  }
  return undefined;
}

function extractResultPayload(
  toolResult: McpAppCallToolResult | undefined,
): Record<string, unknown> | undefined {
  if (!isRecord(toolResult)) return undefined;
  const structured = (toolResult as { readonly structuredContent?: unknown }).structuredContent;
  if (isRecord(structured)) return structured;

  const content = (toolResult as { readonly content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed = JSON.parse(block.text) as unknown;
          if (isRecord(parsed)) return parsed;
        } catch {
          // Non-JSON text block; ignore.
        }
      }
    }
  }
  return undefined;
}

function resolveEnv(
  data: Record<string, unknown> | undefined,
  args: Record<string, unknown> | undefined,
  fallbackEnv: SapMcpAppEnv | undefined,
  metaUiEnv?: unknown,
): SapMcpAppEnv | undefined {
  const scope = data && isRecord(data.scope) ? data.scope : undefined;
  const metadata = data && isRecord(data.metadata) ? data.metadata : undefined;
  const candidates: unknown[] = [
    metaUiEnv,
    data?.env,
    data?.targetEnv,
    data?.environment,
    scope?.env,
    scope?.environment,
    scope?.system,
    metadata?.env,
    metadata?.targetEnv,
    args?.targetEnv,
    args?.env,
    args?.environment,
    args?.profileId,
    args?.profile,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeSapMcpAppEnv(candidate);
    if (normalized) return normalized;
  }
  return fallbackEnv;
}

function resolveTransportNumber(
  data: Record<string, unknown> | undefined,
  args: Record<string, unknown> | undefined,
): string | undefined {
  const res = data && isRecord(data.result) ? data.result : undefined;
  const sum = data && isRecord(data.summary) ? data.summary : undefined;
  const tgt = sum && isRecord(sum.target) ? sum.target : undefined;
  const scope = data && isRecord(data.scope) ? data.scope : undefined;
  const candidates: unknown[] = [
    res?.number,
    res?.trkorr,
    res?.transport,
    sum?.transport,
    tgt?.transport,
    scope?.transport,
    data?.transport,
    data?.trkorr,
    args?.transport,
    args?.trkorr,
  ];
  for (const candidate of candidates) {
    const text = asNonEmptyString(candidate)?.toUpperCase();
    if (text && text !== "$NEW_TRANSPORT") return text;
  }
  return undefined;
}

function resolveStmsStageStatus(
  rawStatus: unknown,
  rc: number | undefined,
): SapMcpAppStmsStageStatus {
  const text = asNonEmptyString(rawStatus)?.toLowerCase();
  if (text === "error" || text === "failed" || (rc !== undefined && rc >= 8)) return "error";
  if (text === "warning" || text === "warn" || (rc !== undefined && rc >= 4)) return "warning";
  if (text === "ok" || text === "imported" || text === "released" || rc === 0) return "ok";
  return "pending";
}

function formatStmsTooltip(
  env: SapMcpAppStmsEnv,
  status: SapMcpAppStmsStageStatus,
  rc: number | undefined,
  timestamp: string | undefined,
): string {
  const parts: string[] = [env];
  if (rc !== undefined) {
    parts.push(`RC ${rc}`);
  } else if (status === "ok") {
    parts.push("Выполнен");
  } else if (status === "warning") {
    parts.push("Предупреждение");
  } else if (status === "error") {
    parts.push("Ошибка импорта");
  } else {
    parts.push("Ожидает импорта");
  }
  if (timestamp) {
    parts.push(timestamp);
  }
  return parts.join(", ");
}

function extractStmsStages(
  data: Record<string, unknown> | undefined,
): ReadonlyArray<SapMcpAppStmsStageSummary> | undefined {
  if (!data) return undefined;
  const stms = isRecord(data.stms) ? data.stms : undefined;
  const res = isRecord(data.result) ? data.result : undefined;
  const resStms = res && isRecord(res.stms) ? res.stms : undefined;

  const listCandidates: unknown[] = [
    stms?.systems,
    stms?.imports,
    stms?.history,
    resStms?.systems,
    resStms?.imports,
    resStms?.history,
    data.stmsRoute,
    data.route,
    res?.route,
    data.systems,
    data.imports,
    data.history,
  ];
  const rawList = listCandidates.find((entry) => Array.isArray(entry) && entry.length > 0);
  if (!Array.isArray(rawList) || rawList.length === 0) return undefined;

  const byEnv = new Map<SapMcpAppStmsEnv, SapMcpAppStmsStageSummary>();
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const env =
      normalizeSapMcpAppEnv(item.env) ??
      normalizeSapMcpAppEnv(item.role) ??
      normalizeSapMcpAppEnv(item.environment) ??
      normalizeSapMcpAppEnv(item.system) ??
      normalizeSapMcpAppEnv(item.sysname) ??
      normalizeSapMcpAppEnv(item.targetSystem);
    if (!env || env === "DEV_DATA" || byEnv.has(env)) continue;

    const rc =
      asFiniteNumber(item.maxRc) ?? asFiniteNumber(item.rc) ?? asFiniteNumber(item.retcode);
    const status = resolveStmsStageStatus(item.state ?? item.status, rc);
    const timestamp =
      asNonEmptyString(item.lastImportedAt) ??
      asNonEmptyString(item.importedAt) ??
      asNonEmptyString(item.timestamp) ??
      asNonEmptyString(item.importTime);
    byEnv.set(env, {
      env,
      status,
      tooltip: formatStmsTooltip(env, status, rc, timestamp),
    });
  }

  if (byEnv.size === 0) return undefined;

  return CANONICAL_STMS_ENVS.map(
    (env) =>
      byEnv.get(env) ?? {
        env,
        status: "pending" as const,
        tooltip: formatStmsTooltip(env, "pending", undefined, undefined),
      },
  );
}

function extractTableOrExplorerSummary(
  kind: "table-preview" | "data-explorer",
  ctx: SummaryContext,
): SapMcpAppSummary {
  const { data, args, meta } = ctx;
  const metadata = data && isRecord(data.metadata) ? data.metadata : undefined;
  const customTitle = asNonEmptyString(data?.title) ?? asNonEmptyString(args?.title);
  const rawTable =
    asNonEmptyString(data?.name) ??
    asNonEmptyString(data?.table) ??
    asNonEmptyString(metadata?.table) ??
    asNonEmptyString(args?.table);
  const tableName = rawTable?.toUpperCase();

  const sampleRows = Array.isArray(data?.sampleRows) ? data.sampleRows.length : undefined;
  const directRows = Array.isArray(data?.rows) ? data.rows.length : undefined;
  const shownRows =
    asNonNegInt(data?.shownRows) ??
    (kind === "data-explorer" ? (sampleRows ?? directRows) : (directRows ?? sampleRows)) ??
    asNonNegInt(data?.rowCount);
  const totalRows =
    asNonNegInt(data?.totalRows) ?? asNonNegInt(data?.totalCount) ?? asNonNegInt(data?.rowCount);

  const isExplicitlyTruncated =
    data?.truncated === true || data?.spilled === true || data?.structuredContentTruncated === true;
  const hasPartialWindow =
    shownRows !== undefined && totalRows !== undefined && totalRows > shownRows;

  let title: string;
  if (customTitle && customTitle.toUpperCase() !== tableName) {
    title = customTitle;
  } else if (tableName) {
    title =
      isExplicitlyTruncated || hasPartialWindow
        ? `Таблица ${tableName} (выборка)`
        : `Таблица ${tableName}`;
  } else if (kind === "data-explorer" && Array.isArray(data?.sources) && data.sources.length > 0) {
    const tables: string[] = [];
    for (const source of data.sources) {
      if (!isRecord(source)) continue;
      const srcTable = asNonEmptyString(source.table)?.toUpperCase();
      if (srcTable && !tables.includes(srcTable)) tables.push(srcTable);
    }
    title = tables.length > 0 ? `Таблица ${tables.join(" ⋈ ")}` : meta.title;
  } else {
    title = meta.title;
  }

  let subtitle: string | undefined;
  if (hasPartialWindow && shownRows !== undefined && totalRows !== undefined) {
    subtitle = `${formatIntRu(shownRows)} из ${formatIntRu(totalRows)}`;
  } else {
    const rowCount = totalRows ?? shownRows;
    if (rowCount !== undefined) {
      subtitle = `${formatIntRu(rowCount)} ${pluralizeRu(rowCount, "строка", "строки", "строк")}`;
    }
  }

  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;

  if (isExplicitlyTruncated) {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "warning",
      status: { kind: "warning", label: "Обрезано" },
    });
  }
  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractTransportStatusSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const batchRequests = Array.isArray(args?.transportRequests)
    ? args.transportRequests.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  const batchItems = Array.isArray(data?.transports)
    ? data.transports
    : Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.items) &&
          data.items.some(
            (item) =>
              isRecord(item) &&
              (asNonEmptyString(item.transport) ??
                asNonEmptyString(item.trkorr) ??
                asNonEmptyString(item.number)),
          )
        ? data.items
        : undefined;
  const batchCount =
    batchItems?.length ??
    (batchRequests && batchRequests.length > 1 ? batchRequests.length : undefined);
  if (batchCount !== undefined && batchCount > 0) {
    const title = `Транспорты (${formatIntRu(batchCount)})`;
    const subtitle = `${formatIntRu(batchCount)} ${pluralizeRu(batchCount, "запрос", "запроса", "запросов")}`;
    const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
    if (pendingOrError) return pendingOrError;
    return buildSummary(ctx, {
      title,
      subtitle,
      showEnvBadge: false,
      tone: "neutral",
      status: { kind: "ready", label: "Готово" },
    });
  }

  const trkorr = resolveTransportNumber(data, args);
  const title = trkorr ? `Транспорт ${trkorr}` : "Статус транспорта";

  const res = data && isRecord(data.result) ? data.result : undefined;
  const sum = data && isRecord(data.summary) ? data.summary : undefined;
  const objectCount =
    asNonNegInt(res?.objectCount) ??
    (Array.isArray(res?.objects) ? res.objects.length : undefined) ??
    asNonNegInt(sum?.objectCount) ??
    asNonNegInt(data?.objectCount) ??
    (Array.isArray(data?.objects) ? data.objects.length : undefined);

  const subtitle =
    objectCount !== undefined
      ? `${formatIntRu(objectCount)} ${pluralizeRu(objectCount, "объект", "объекта", "объектов")}`
      : undefined;

  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;

  const stages = extractStmsStages(data);
  if (stages !== undefined) {
    const hasStageError = stages.some((stage) => stage.status === "error");
    return buildSummary(ctx, {
      title,
      subtitle,
      showEnvBadge: false,
      tone: hasStageError ? "error" : "neutral",
      status: { kind: "stms", stages },
    });
  }

  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractBenchmarkSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const title =
    asNonEmptyString(data?.title) ?? asNonEmptyString(args?.title) ?? "Бенчмарк SQL-запроса";

  let winnerMs: number | undefined;
  let deltaPct: number | undefined;

  const variants = Array.isArray(data?.variants) ? data.variants : [];
  if (variants.length > 0) {
    const winnerName = asNonEmptyString(data?.winner);
    let fastestMs: number | undefined;
    let slowestMs: number | undefined;
    let namedWinnerMs: number | undefined;

    for (const rawVariant of variants) {
      if (!isRecord(rawVariant)) continue;
      const ms =
        asFiniteNumber(rawVariant.p50Ms) ??
        asFiniteNumber(rawVariant.avgMs) ??
        asFiniteNumber(rawVariant.p95Ms) ??
        asFiniteNumber(rawVariant.durationMs);
      if (ms === undefined || ms <= 0) continue;
      if (fastestMs === undefined || ms < fastestMs) fastestMs = ms;
      if (slowestMs === undefined || ms > slowestMs) slowestMs = ms;
      if (winnerName && asNonEmptyString(rawVariant.name) === winnerName) {
        namedWinnerMs = ms;
      }
    }

    winnerMs = namedWinnerMs ?? fastestMs;
    if (winnerMs !== undefined && slowestMs !== undefined && slowestMs > winnerMs) {
      deltaPct = Math.round(((winnerMs - slowestMs) / slowestMs) * 100);
    }
  } else {
    winnerMs =
      asFiniteNumber(data?.winnerMs) ??
      asFiniteNumber(data?.p50Ms) ??
      asFiniteNumber(data?.durationMs);
    const explicitDelta = asFiniteNumber(data?.deltaPct);
    if (explicitDelta !== undefined) {
      deltaPct = Math.round(explicitDelta);
    }
  }

  const isFaster = deltaPct !== undefined && deltaPct < 0;
  const subtitle =
    winnerMs !== undefined
      ? isFaster
        ? `${formatIntRu(winnerMs)} мс, ${deltaPct}%`
        : `${formatIntRu(winnerMs)} мс`
      : undefined;

  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;

  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: isFaster ? { kind: "faster", label: "Быстрее" } : { kind: "ready", label: "Готово" },
  });
}

function extractAtcReportSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data } = ctx;
  const title = "Отчёт ATC Gate";

  const pendingOrError = resolveCommonPendingOrError(ctx, title);
  if (pendingOrError) return pendingOrError;

  let p1 = 0;
  let p2 = 0;
  const summaryObj = data && isRecord(data.summary) ? data.summary : undefined;
  if (summaryObj) {
    p1 = asNonNegInt(summaryObj.p1) ?? 0;
    p2 = asNonNegInt(summaryObj.p2) ?? 0;
  } else if (Array.isArray(data?.findings)) {
    for (const finding of data.findings) {
      if (!isRecord(finding)) continue;
      const prio = finding.priority;
      if (prio === 1 || prio === "1" || String(prio).toUpperCase() === "P1") p1 += 1;
      else if (prio === 2 || prio === "2" || String(prio).toUpperCase() === "P2") p2 += 1;
    }
  }

  // Error (P1 findings) takes precedence over warning (spilled/truncated or P2).
  if (p1 > 0) {
    const p1Text = `${formatIntRu(p1)} ${pluralizeRu(p1, "ошибка", "ошибки", "ошибок")} P1`;
    const label = p2 > 0 ? `${p1Text}, ${formatIntRu(p2)} P2` : p1Text;
    return buildSummary(ctx, {
      title,
      tone: "error",
      status: { kind: "error", label },
    });
  }
  if (data?.spilled === true || data?.truncated === true) {
    return buildSummary(ctx, {
      title,
      tone: "warning",
      status: { kind: "warning", label: "Обрезано" },
    });
  }
  if (p2 > 0) {
    const label = `${formatIntRu(p2)} ${pluralizeRu(p2, "предупреждение", "предупреждения", "предупреждений")} P2`;
    return buildSummary(ctx, {
      title,
      tone: "warning",
      status: { kind: "warning", label },
    });
  }

  return buildSummary(ctx, {
    title,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractPublishBatchSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const trkorr = resolveTransportNumber(data, args);
  // Strictly aggregate only: never leak ABAP object names or types into the header.
  const title = trkorr ? `Пакет публикации ${trkorr}` : "Пакет публикации";

  const sum = data && isRecord(data.summary) ? data.summary : undefined;
  const diffStats =
    (data && isRecord(data.diffStats) ? data.diffStats : undefined) ??
    (sum && isRecord(sum.diffStats) ? sum.diffStats : undefined);
  const count =
    (Array.isArray(data?.steps) ? data.steps.length : undefined) ??
    asNonNegInt(data?.objectCount) ??
    asNonNegInt(sum?.objectCount) ??
    asNonNegInt(diffStats?.fileCount);
  const subtitle =
    count !== undefined
      ? `${formatIntRu(count)} ${pluralizeRu(count, "объект", "объекта", "объектов")}`
      : undefined;

  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;

  const planState = asNonEmptyString(data?.state)?.toLowerCase();
  if (planState === "failed" || planState === "error") {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "error",
      status: { kind: "error", label: "Ошибка" },
    });
  }
  if (planState === "dismissed") {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "warning",
      status: { kind: "warning", label: "Отклонён" },
    });
  }
  if (planState === "pending") {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "warning",
      status: { kind: "warning", label: "Ожидает" },
    });
  }

  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractWhereUsedSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const objectName = (
    asNonEmptyString(data?.objectName) ??
    asNonEmptyString(data?.name) ??
    asNonEmptyString(args?.objectName) ??
    asNonEmptyString(args?.name)
  )?.toUpperCase();
  const title = objectName ? `Где используется ${objectName}` : "Где используется";
  const count =
    asNonNegInt(data?.hitCount) ??
    asNonNegInt(data?.totalCount) ??
    (Array.isArray(data?.hits) ? data.hits.length : undefined) ??
    (Array.isArray(data?.items) ? data.items.length : undefined);
  const subtitle =
    count !== undefined
      ? `${formatIntRu(count)} ${pluralizeRu(count, "использование", "использования", "использований")}`
      : undefined;
  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;
  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractEnhancementsSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args, toolResult } = ctx;
  const parsed = toolResult ? parseSapEnhancementsPayload(toolResult, args) : null;
  const spotName = (
    parsed?.spotName && parsed.spotName !== "ENHANCEMENT_SPOT"
      ? parsed.spotName
      : (asNonEmptyString(data?.spotName) ??
        asNonEmptyString(data?.enhancementSpot) ??
        asNonEmptyString(data?.spot) ??
        asNonEmptyString(data?.enhancementName) ??
        asNonEmptyString(data?.objectName) ??
        asNonEmptyString(args?.spot) ??
        asNonEmptyString(args?.spotName) ??
        asNonEmptyString(args?.enhancementName) ??
        asNonEmptyString(args?.objectName) ??
        asNonEmptyString(args?.name))
  )?.toUpperCase();
  const title = spotName ? `Точки расширения и BAdI ${spotName}` : "Точки расширения и BAdI";
  const badiCount = parsed
    ? parsed.badis.length
    : Array.isArray(data?.badis) && data.badis.length > 0
      ? data.badis.length
      : Array.isArray(data?.badiDefinitions)
        ? data.badiDefinitions.length
        : undefined;
  const subtitle = badiCount !== undefined ? `${formatIntRu(badiCount)} BAdI` : undefined;
  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;
  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractVersionTimelineSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const objectName = (
    asNonEmptyString(data?.objectName) ??
    asNonEmptyString(data?.name) ??
    asNonEmptyString(args?.objectName) ??
    asNonEmptyString(args?.name)
  )?.toUpperCase();
  const title = objectName ? `История версий ${objectName}` : "История версий";
  const versionsArr = Array.isArray(data?.versions) ? data.versions : undefined;
  const momentsArr = Array.isArray(data?.moments) ? data.moments : undefined;
  const hasVersions = versionsArr !== undefined && versionsArr.length > 0;
  const hasMoments = momentsArr !== undefined && momentsArr.length > 0;
  const count = hasVersions
    ? versionsArr.length
    : hasMoments
      ? momentsArr.length
      : Array.isArray(data?.history)
        ? data.history.length
        : Array.isArray(data?.items)
          ? data.items.length
          : versionsArr !== undefined
            ? 0
            : momentsArr !== undefined
              ? 0
              : undefined;
  const isMoments =
    !hasVersions && (hasMoments || (versionsArr === undefined && momentsArr !== undefined));
  const subtitle =
    count !== undefined
      ? isMoments
        ? `${formatIntRu(count)} ${pluralizeRu(count, "момент", "момента", "моментов")}`
        : `${formatIntRu(count)} ${pluralizeRu(count, "версия", "версии", "версий")}`
      : undefined;
  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;
  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Готово" },
  });
}

function extractLocksQueueSummary(ctx: SummaryContext): SapMcpAppSummary {
  const { data, args } = ctx;
  const locks = data && isRecord(data.locks) ? data.locks : undefined;
  const occupancy = data && isRecord(data.occupancy) ? data.occupancy : undefined;
  const singleTrkorr = asNonEmptyString(data?.trkorr ?? data?.transport)?.toUpperCase();
  const objectName = (
    asNonEmptyString(data?.objectName) ??
    asNonEmptyString(locks?.name) ??
    asNonEmptyString(occupancy?.name) ??
    asNonEmptyString(data?.name) ??
    asNonEmptyString(args?.objectName) ??
    asNonEmptyString(args?.name) ??
    singleTrkorr
  )?.toUpperCase();
  const title = objectName ? `Блокировки и очередь ${objectName}` : "Блокировки и очередь";
  const locked = locks?.locked === true || data?.locked === true;
  const queueCandidates = [
    data?.transports,
    data?.queue,
    data?.requests,
    data?.items,
    occupancy?.entries,
    occupancy?.transports,
    occupancy?.requests,
  ];
  const nonEmptyQueue = queueCandidates.find((list) => Array.isArray(list) && list.length > 0);
  const count = Array.isArray(nonEmptyQueue)
    ? nonEmptyQueue.length
    : singleTrkorr
      ? 1
      : queueCandidates.some((list) => Array.isArray(list))
        ? 0
        : undefined;
  const subtitle =
    count !== undefined
      ? `${formatIntRu(count)} ${pluralizeRu(count, "запрос", "запроса", "запросов")}`
      : undefined;
  const pendingOrError = resolveCommonPendingOrError(ctx, title, subtitle);
  if (pendingOrError) return pendingOrError;
  if (locked) {
    return buildSummary(ctx, {
      title,
      subtitle,
      tone: "warning",
      status: { kind: "warning", label: "Заблокирован" },
    });
  }
  return buildSummary(ctx, {
    title,
    subtitle,
    tone: "neutral",
    status: { kind: "ready", label: "Свободен" },
  });
}

export function extractSapMcpAppSummary(input: ExtractSapMcpAppSummaryInput): SapMcpAppSummary {
  const args = unwrapSapToolInputRecord(input.toolInput);
  const data = extractResultPayload(input.toolResult);
  const metaUiEnv = extractSapToolResultMetaEnv(input.toolResult);
  const ctx: SummaryContext = {
    meta: input.meta,
    data,
    args,
    toolResult: input.toolResult,
    env: resolveEnv(data, args, input.fallbackEnv, metaUiEnv),
    isLoading: input.isLoading === true,
    hasError:
      input.isAssetError === true ||
      input.navigatedAway === true ||
      input.toolResult?.isError === true,
  };

  switch (input.meta.kind) {
    case "table-preview":
    case "data-explorer":
      return extractTableOrExplorerSummary(input.meta.kind, ctx);
    case "transport-status":
      return extractTransportStatusSummary(ctx);
    case "benchmark":
      return extractBenchmarkSummary(ctx);
    case "atc-report":
      return extractAtcReportSummary(ctx);
    case "publish-batch":
      return extractPublishBatchSummary(ctx);
    case "where-used":
      return extractWhereUsedSummary(ctx);
    case "enhancements":
      return extractEnhancementsSummary(ctx);
    case "version-timeline":
      return extractVersionTimelineSummary(ctx);
    case "locks-queue":
      return extractLocksQueueSummary(ctx);
    default: {
      const title =
        asNonEmptyString(data?.title) ?? asNonEmptyString(args?.title) ?? input.meta.title;
      return (
        resolveCommonPendingOrError(ctx, title) ??
        buildSummary(ctx, {
          title,
          tone: "neutral",
          status: { kind: "ready", label: "Готово" },
        })
      );
    }
  }
}
