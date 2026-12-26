/* oxlint-disable t3code/no-untranslated-copy -- SAP MCP App titles and technical domain labels are fixed identifiers outside T3Code's English i18n catalog */
import { normalizeAtcCheckResult } from "@sap-ade/ui/atc";
import type {
  SapDatasetColumnSchema,
  SapDatasetMetadata,
  SapDatasetPageResult,
  SapDatasetQueryPlan,
} from "@sap-ade/ui/dataset";
import type { SapAtcCheckResult } from "@sap-ade/ui/rpc-types";
import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import type { McpAppReference } from "@t3tools/shared/mcpApp";

export const SAP_ADE_MCP_APP_URI_PREFIX = "ui://sap-ade/" as const;

export type SapMcpAppKind =
  | "data-explorer"
  | "benchmark"
  | "table-preview"
  | "transport-status"
  | "atc-report"
  | "abap-unit"
  | "st22-dump"
  | "sap-pr-card"
  | "where-used"
  | "enhancements"
  | "version-timeline"
  | "locks-queue"
  | "code-exec"
  | "generic";

export interface SapMcpAppMetadata {
  readonly resourceUri: string;
  readonly title: string;
  readonly kind: SapMcpAppKind;
}

const SAP_MCP_APP_CATALOG: Readonly<
  Record<string, { readonly title: string; readonly kind: SapMcpAppKind }>
> = Object.freeze({
  "ui://sap-ade/data-explorer": { title: "Обозреватель данных", kind: "data-explorer" },
  "ui://sap-ade/benchmark": { title: "Замер запроса", kind: "benchmark" },
  "ui://sap-ade/table-preview": { title: "Таблица SAP", kind: "table-preview" },
  "ui://sap-ade/transport-status": { title: "Статус переносов", kind: "transport-status" },
  "ui://sap-ade/atc-report": { title: "Отчёт ATC", kind: "atc-report" },
  "ui://sap-ade/abap-unit": { title: "ABAP Unit", kind: "abap-unit" },
  "ui://sap-ade/st22-dump": { title: "ST22 дамп", kind: "st22-dump" },
  "ui://sap-ade/sap-pr-card": { title: "SAP Pull Request", kind: "sap-pr-card" },
  "ui://sap-ade/where-used": { title: "Где используется", kind: "where-used" },
  "ui://sap-ade/enhancements": { title: "Точки расширения и BAdI", kind: "enhancements" },
  "ui://sap-ade/version-timeline": { title: "История версий", kind: "version-timeline" },
  "ui://sap-ade/locks-queue": { title: "Блокировки и очередь", kind: "locks-queue" },
  "ui://sap-ade/code-exec": { title: "Выполнение ABAP в DEV", kind: "code-exec" },
});

export const SAP_DATA_EXPLORER_RESOURCE_URI = "ui://sap-ade/data-explorer" as const;
export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;
export const SAP_CODE_EXEC_RESOURCE_URI = "ui://sap-ade/code-exec" as const;

export const SAP_APP_ONLY_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "sap_ui_dataset_page",
  "sap_ui_dataset_aggregate",
  "sap_ui_dataset_export",
  "sap_ui_benchmark_rerun",
  "sap_ui_context_read",
]);

function baseUri(resourceUri: string | null | undefined): string {
  if (typeof resourceUri !== "string") return "";
  return resourceUri.split(/[?#]/, 1)[0] ?? resourceUri;
}

export function isSapAdeMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return (
    typeof app?.resourceUri === "string" && app.resourceUri.startsWith(SAP_ADE_MCP_APP_URI_PREFIX)
  );
}

export function isSapPrCardMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return baseUri(app?.resourceUri) === SAP_PR_CARD_RESOURCE_URI;
}

export function isSapAppOnlyReadOnlyTool(toolName: string): boolean {
  return SAP_APP_ONLY_READ_ONLY_TOOLS.has(toolName);
}

export function getSapMcpAppMetadata(
  app: Pick<McpAppReference, "resourceUri" | "server">,
): SapMcpAppMetadata {
  const entry = SAP_MCP_APP_CATALOG[baseUri(app.resourceUri)];
  return {
    resourceUri: app.resourceUri,
    title: entry?.title ?? app.server,
    kind: entry?.kind ?? "generic",
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function asNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim().length > 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

export function unwrapSapToolInputRecord(input: unknown): Record<string, unknown> | undefined {
  if (!isRecord(input)) return undefined;
  if (isRecord(input.arguments)) return input.arguments;
  if (isRecord(input.input)) return input.input;
  return input;
}

export function extractSapToolResultRecord(
  toolResult: McpAppCallToolResult | undefined,
): Record<string, unknown> | undefined {
  if (!toolResult) return undefined;
  if (isRecord(toolResult.structuredContent)) return toolResult.structuredContent;
  if (Array.isArray(toolResult.content)) {
    for (const block of toolResult.content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed = JSON.parse(block.text) as unknown;
          if (isRecord(parsed)) return parsed;
        } catch {
          // non-JSON text block
        }
      }
    }
  }
  return undefined;
}

export function extractSapToolResultMetaEnv(
  toolResult: McpAppCallToolResult | undefined,
): string | undefined {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return undefined;
  const meta = isRecord(data._meta) ? data._meta : isRecord(data.meta) ? data.meta : undefined;
  return (
    asStr(meta?.env) ??
    asStr(meta?.targetEnv) ??
    asStr(meta?.profileEnv) ??
    asStr(data.env) ??
    asStr(data.targetEnv) ??
    asStr(data.environment)
  );
}

export function formatSapTableCsv(
  columns: ReadonlyArray<{ readonly name: string }>,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): string {
  const escape = (raw: unknown): string => {
    const s = raw === null || raw === undefined ? "" : String(raw);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const header = columns.map((c) => escape(c.name)).join(",");
  const body = rows.map((row) => columns.map((c) => escape(row[c.name])).join(","));
  return [header, ...body].join("\n");
}

export interface SapDataExplorerPayload {
  readonly datasetId: string;
  readonly initialMeta: SapDatasetMetadata;
  readonly initialPage: SapDatasetPageResult;
}

export interface SapMcpTablePayload {
  readonly tableName: string;
  readonly description?: string | undefined;
  readonly columns: ReadonlyArray<{
    readonly name: string;
    readonly label: string;
    readonly isKey?: boolean | undefined;
  }>;
  readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly totalCount?: number | undefined;
  readonly truncated: boolean;
  readonly env?: string | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapTransportStatusStage {
  readonly env: "DEV" | "TEST" | "PRD";
  readonly status: "ok" | "warning" | "error" | "pending";
  readonly rc?: number | undefined;
  readonly tooltip: string;
}

export interface SapTransportStatusBatchItem {
  readonly trkorr: string;
  readonly description: string;
  readonly owner?: string | undefined;
  readonly status?: string | undefined;
  readonly stages: ReadonlyArray<SapTransportStatusStage>;
}

export interface SapTransportStatusBatchPayload {
  readonly items: ReadonlyArray<SapTransportStatusBatchItem>;
  readonly env?: string | undefined;
}

export interface SapAbapUnitEntry {
  readonly className: string;
  readonly methodName: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly message?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapAbapUnitPayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly durationMs?: number | undefined;
  readonly entries: ReadonlyArray<SapAbapUnitEntry>;
  readonly env?: string | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapSt22DumpEntry {
  readonly id: string;
  readonly errorId: string;
  readonly program?: string | undefined;
  readonly user?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly shortText?: string | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapSt22DumpPayload {
  readonly entries: ReadonlyArray<SapSt22DumpEntry>;
  readonly total: number;
  readonly env?: string | undefined;
}

export interface SapWhereUsedItem {
  readonly objectName: string;
  readonly objectType: string;
  readonly packageName?: string | undefined;
  readonly line?: number | undefined;
  readonly snippet?: string | undefined;
  readonly sapUri: string;
}

export interface SapWhereUsedPayload {
  readonly targetName: string;
  readonly targetType?: string | undefined;
  readonly items: ReadonlyArray<SapWhereUsedItem>;
  readonly total: number;
  readonly env?: string | undefined;
}

export interface SapEnhancementImplItem {
  readonly name: string;
  readonly spotName?: string | undefined;
  readonly badiName?: string | undefined;
  readonly active: boolean;
  readonly className?: string | undefined;
  readonly packageName?: string | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapEnhancementsPayload {
  readonly targetName?: string | undefined;
  readonly items: ReadonlyArray<SapEnhancementImplItem>;
  readonly total: number;
  readonly env?: string | undefined;
}

export interface SapObjectVersionItem {
  readonly version: string;
  readonly status: "active" | "inactive" | "historic";
  readonly trkorr?: string | undefined;
  readonly author?: string | undefined;
  readonly date?: string | undefined;
  readonly description?: string | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapVersionTimelinePayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly versions: ReadonlyArray<SapObjectVersionItem>;
  readonly env?: string | undefined;
}

export interface SapLockQueueTransport {
  readonly trkorr: string;
  readonly description?: string | undefined;
  readonly owner?: string | undefined;
  readonly objectName?: string | undefined;
  readonly lockedBy?: string | undefined;
  readonly stages: ReadonlyArray<SapTransportStatusStage>;
}

export interface SapLocksQueuePayload {
  readonly items: ReadonlyArray<SapLockQueueTransport>;
  readonly env?: string | undefined;
}

export interface SapAtcReportPayload {
  readonly result: SapAtcCheckResult;
  readonly targetLabel?: string | undefined;
  readonly env?: string | undefined;
}

export interface SapBenchmarkVariant {
  readonly name: string;
  readonly p50Ms: number;
  readonly p95Ms?: number | undefined;
  readonly speedup?: number | undefined;
  readonly indexCoverage?: string | undefined;
  readonly rows?: number | undefined;
  readonly isWinner?: boolean | undefined;
}

export interface SapBenchmarkPayload {
  readonly title?: string | undefined;
  readonly tableName?: string | undefined;
  readonly variants: ReadonlyArray<SapBenchmarkVariant>;
  readonly rerunArgs?: Record<string, unknown> | undefined;
  readonly env?: string | undefined;
}

export interface SapCodeExecStep {
  readonly kind?: string | undefined;
  readonly target: string;
  readonly method?: string | undefined;
}

export interface SapCodeExecPayload {
  readonly executionId?: string | undefined;
  readonly confirmationToken?: string | undefined;
  readonly effectiveCodeDigest: string;
  readonly mode: "call" | "snippet";
  readonly purpose: string;
  readonly functionName?: string | undefined;
  readonly codeFragment?: string | undefined;
  readonly steps: ReadonlyArray<SapCodeExecStep>;
  readonly commit: boolean;
  readonly targetEnv: string;
  readonly objectName?: string | undefined;
  readonly dryRun: boolean;
  readonly status: "pending_confirmation" | "executed" | "dismissed" | "dry_run" | "error";
  readonly allowanceActive?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly output?: unknown;
  readonly errorMessage?: string | undefined;
}

export type SapAppResult =
  | { readonly kind: "data-explorer"; readonly payload: SapDataExplorerPayload }
  | { readonly kind: "table-preview"; readonly payload: SapMcpTablePayload }
  | { readonly kind: "transport-status"; readonly payload: SapTransportStatusBatchPayload }
  | { readonly kind: "abap-unit"; readonly payload: SapAbapUnitPayload }
  | { readonly kind: "st22-dump"; readonly payload: SapSt22DumpPayload }
  | { readonly kind: "where-used"; readonly payload: SapWhereUsedPayload }
  | { readonly kind: "enhancements"; readonly payload: SapEnhancementsPayload }
  | { readonly kind: "version-timeline"; readonly payload: SapVersionTimelinePayload }
  | { readonly kind: "locks-queue"; readonly payload: SapLocksQueuePayload }
  | { readonly kind: "atc-report"; readonly payload: SapAtcReportPayload }
  | { readonly kind: "benchmark"; readonly payload: SapBenchmarkPayload }
  | { readonly kind: "code-exec"; readonly payload: SapCodeExecPayload }
  | { readonly kind: "generic"; readonly payload: Record<string, unknown> };

function normalizeStmsEnv(raw: unknown): "DEV" | "TEST" | "PRD" | undefined {
  const s = asStr(raw)?.toUpperCase();
  if (!s) return undefined;
  if (s === "DEV" || s.startsWith("DEV")) return "DEV";
  if (s === "PRD" || s.startsWith("PROD")) return "PRD";
  if (s === "TEST" || s === "QAS" || s === "QA" || s === "TST") return "TEST";
  return undefined;
}

function parseStages(raw: unknown): SapTransportStatusStage[] {
  if (!Array.isArray(raw)) return [];
  const out: SapTransportStatusStage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const env = normalizeStmsEnv(item.env ?? item.targetEnv ?? item.system);
    if (!env) continue;
    const rc = asNum(item.rc ?? item.returnCode);
    const statusRaw = asStr(item.status)?.toLowerCase();
    const status: SapTransportStatusStage["status"] =
      rc !== undefined
        ? rc === 0
          ? "ok"
          : rc <= 4
            ? "warning"
            : "error"
        : statusRaw === "ok" || statusRaw === "imported" || statusRaw === "success"
          ? "ok"
          : statusRaw === "warning"
            ? "warning"
            : statusRaw === "error" || statusRaw === "failed"
              ? "error"
              : "pending";
    const tooltip =
      asStr(item.tooltip) ?? (rc !== undefined ? `${env}: RC=${rc}` : `${env}: ${status}`);
    out.push({ env, status, rc, tooltip });
  }
  return out;
}

export function parseSapDataExplorerPayload(
  toolResult: McpAppCallToolResult | undefined,
): SapDataExplorerPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const datasetId = asStr(data.datasetId);
  if (!datasetId) return null;
  const rawCols = Array.isArray(data.schema)
    ? data.schema
    : Array.isArray(data.columns)
      ? data.columns
      : [];
  const columns: SapDatasetColumnSchema[] = rawCols
    .filter(isRecord)
    .map((c) => ({
      name: asStr(c.name) ?? "",
      sapType: asStr(c.sapType) ?? asStr(c.abapType) ?? "CHAR",
      sqliteType: (asStr(c.sqliteType) ?? "TEXT") as SapDatasetColumnSchema["sqliteType"],
      length: asNum(c.length) ?? 0,
      key: asBool(c.key) ?? asBool(c.isKey) ?? false,
      ...(asStr(c.label) ? { label: asStr(c.label) } : {}),
      ...(asStr(c.description) ? { description: asStr(c.description) } : {}),
    }))
    .filter((c) => c.name.length > 0);
  const rows = (
    Array.isArray(data.rows) ? data.rows : Array.isArray(data.previewRows) ? data.previewRows : []
  ).filter(isRecord);
  const rowCount = asNum(data.rowCount) ?? rows.length;
  const tableName = asStr(data.tableName) ?? asStr(data.table) ?? datasetId;
  const env = asStr(data.env) ?? "DEV";
  const initialMeta: SapDatasetMetadata = {
    datasetId,
    tableName,
    ...(asStr(data.title) ? { title: asStr(data.title) } : {}),
    env,
    schema: columns,
    rowCount,
    truncated: asBool(data.truncated) ?? false,
    ...(isRecord(data.queryPlan)
      ? { queryPlan: data.queryPlan as unknown as SapDatasetQueryPlan }
      : {}),
    ...(asStr(data.createdAt) ? { createdAt: asStr(data.createdAt) } : {}),
  };
  const initialPage: SapDatasetPageResult = {
    datasetId,
    table: tableName,
    ...(asStr(data.title) ? { title: asStr(data.title) } : {}),
    env,
    columns,
    rows,
    offset: asNum(data.offset) ?? 0,
    limit: asNum(data.limit) ?? Math.max(rows.length, 50),
    totalRows: rowCount,
    totalFiltered: asNum(data.totalFiltered) ?? rowCount,
    elapsedMs: asNum(data.elapsedMs) ?? 0,
  };
  return { datasetId, initialMeta, initialPage };
}

export function parseSapTablePayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapMcpTablePayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rows = (Array.isArray(data.rows) ? data.rows : []).filter(isRecord);
  const rawCols = Array.isArray(data.columns)
    ? data.columns
    : Array.isArray(data.fields)
      ? data.fields
      : [];
  const columns =
    rawCols.length > 0
      ? rawCols
          .map((c) =>
            typeof c === "string"
              ? { name: c, label: c }
              : isRecord(c)
                ? {
                    name: asStr(c.name) ?? asStr(c.fieldName) ?? "",
                    label:
                      asStr(c.label) ??
                      asStr(c.description) ??
                      asStr(c.name) ??
                      asStr(c.fieldName) ??
                      "",
                    isKey: asBool(c.isKey) ?? asBool(c.key),
                  }
                : null,
          )
          .filter((c): c is NonNullable<typeof c> => c !== null && c.name.length > 0)
      : rows[0]
        ? Object.keys(rows[0]).map((k) => ({ name: k, label: k }))
        : [];
  const tableName =
    asStr(data.tableName) ?? asStr(data.table) ?? asStr(args?.table) ?? asStr(args?.tableName);
  if (!tableName && columns.length === 0) return null;
  return {
    tableName: tableName ?? "TABLE",
    description: asStr(data.description),
    columns,
    rows,
    totalCount: asNum(data.totalCount) ?? asNum(data.rowCount) ?? rows.length,
    truncated: asBool(data.truncated) ?? false,
    env: extractSapToolResultMetaEnv(toolResult),
    sapUri:
      asStr(data.sapUri) ??
      (tableName ? `sap://table/${encodeURIComponent(tableName)}` : undefined),
  };
}

export function parseSapTransportStatusBatchPayload(
  toolResult: McpAppCallToolResult | undefined,
): SapTransportStatusBatchPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const rawList = Array.isArray(data.transports)
    ? data.transports
    : Array.isArray(data.items)
      ? data.items
      : asStr(data.trkorr)
        ? [data]
        : [];
  const items: SapTransportStatusBatchItem[] = rawList
    .filter(isRecord)
    .map((t) => ({
      trkorr: asStr(t.trkorr) ?? asStr(t.transport) ?? "",
      description: asStr(t.description) ?? asStr(t.as4text) ?? "",
      owner: asStr(t.owner) ?? asStr(t.as4user),
      status: asStr(t.status),
      stages: parseStages(t.stages ?? t.stmsStages ?? t.systems),
    }))
    .filter((t) => t.trkorr.length > 0);
  if (items.length === 0) return null;
  return { items, env: extractSapToolResultMetaEnv(toolResult) };
}

export function parseSapAbapUnitPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAbapUnitPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rawEntries = Array.isArray(data.tests)
    ? data.tests
    : Array.isArray(data.methods)
      ? data.methods
      : Array.isArray(data.results)
        ? data.results
        : [];
  const entries: SapAbapUnitEntry[] = rawEntries.filter(isRecord).map((e) => {
    const rawStatus = asStr(e.status)?.toLowerCase();
    const status: SapAbapUnitEntry["status"] =
      rawStatus === "failed" || rawStatus === "error" || e.passed === false
        ? "failed"
        : rawStatus === "skipped"
          ? "skipped"
          : "passed";
    return {
      className: asStr(e.className) ?? asStr(e.testClass) ?? "",
      methodName: asStr(e.methodName) ?? asStr(e.name) ?? "test",
      status,
      message: asStr(e.message) ?? asStr(e.detail),
      durationMs: asNum(e.durationMs),
      sapUri: asStr(e.sapUri),
    };
  });
  const summary = isRecord(data.summary) ? data.summary : data;
  const passed = asNum(summary.passed) ?? entries.filter((e) => e.status === "passed").length;
  const failed = asNum(summary.failed) ?? entries.filter((e) => e.status === "failed").length;
  const skipped = asNum(summary.skipped) ?? entries.filter((e) => e.status === "skipped").length;
  const objectName = asStr(data.objectName) ?? asStr(data.name) ?? asStr(args?.name) ?? "ABAP Unit";
  return {
    objectName,
    objectType: asStr(data.objectType) ?? asStr(args?.objectType),
    passed,
    failed,
    skipped,
    durationMs: asNum(summary.durationMs) ?? asNum(data.durationMs),
    entries,
    env: extractSapToolResultMetaEnv(toolResult),
    sapUri: asStr(data.sapUri),
  };
}

export function parseSapSt22DumpPayload(
  toolResult: McpAppCallToolResult | undefined,
): SapSt22DumpPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const rawList = Array.isArray(data.dumps)
    ? data.dumps
    : Array.isArray(data.items)
      ? data.items
      : asStr(data.errorId)
        ? [data]
        : [];
  const entries: SapSt22DumpEntry[] = rawList.filter(isRecord).map((d, idx) => {
    const id = asStr(d.id) ?? asStr(d.dumpId) ?? `dump-${idx}`;
    return {
      id,
      errorId: asStr(d.errorId) ?? asStr(d.runtimeError) ?? asStr(d.title) ?? "DUMP",
      program: asStr(d.program) ?? asStr(d.objectName),
      user: asStr(d.user) ?? asStr(d.uname),
      timestamp: asStr(d.timestamp) ?? asStr(d.date),
      shortText: asStr(d.shortText) ?? asStr(d.whatHappened),
      sapUri: asStr(d.sapUri) ?? `sap://dump/${encodeURIComponent(id)}`,
    };
  });
  if (entries.length === 0 && !Array.isArray(data.dumps)) return null;
  return {
    entries,
    total: asNum(data.total) ?? entries.length,
    env: extractSapToolResultMetaEnv(toolResult),
  };
}

export function parseSapWhereUsedPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapWhereUsedPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rawList = Array.isArray(data.usages)
    ? data.usages
    : Array.isArray(data.hits)
      ? data.hits
      : Array.isArray(data.items)
        ? data.items
        : [];
  const items: SapWhereUsedItem[] = rawList
    .filter(isRecord)
    .map((u) => {
      const objectName = asStr(u.objectName) ?? asStr(u.name) ?? "";
      const objectType = asStr(u.objectType) ?? asStr(u.type) ?? "PROG";
      const line = asNum(u.line);
      return {
        objectName,
        objectType,
        packageName: asStr(u.packageName) ?? asStr(u.package),
        line,
        snippet: asStr(u.snippet) ?? asStr(u.text),
        sapUri:
          asStr(u.sapUri) ??
          `sap://object/${encodeURIComponent(objectType)}/${encodeURIComponent(objectName)}${line ? `#L${line}` : ""}`,
      };
    })
    .filter((u) => u.objectName.length > 0);
  const targetName =
    asStr(data.targetName) ?? asStr(data.objectName) ?? asStr(args?.name) ?? "Object";
  return {
    targetName,
    targetType: asStr(data.targetType) ?? asStr(args?.objectType),
    items,
    total: asNum(data.total) ?? items.length,
    env: extractSapToolResultMetaEnv(toolResult),
  };
}

export function parseSapEnhancementsPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapEnhancementsPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rawList = Array.isArray(data.implementations)
    ? data.implementations
    : Array.isArray(data.enhancements)
      ? data.enhancements
      : Array.isArray(data.items)
        ? data.items
        : [];
  const items: SapEnhancementImplItem[] = rawList
    .filter(isRecord)
    .map((e) => {
      const name = asStr(e.name) ?? asStr(e.implName) ?? asStr(e.badiName) ?? "";
      return {
        name,
        spotName: asStr(e.spotName) ?? asStr(e.spot),
        badiName: asStr(e.badiName) ?? asStr(e.badi),
        active: asBool(e.active) ?? asStr(e.status)?.toLowerCase() !== "inactive",
        className: asStr(e.className) ?? asStr(e.implementingClass),
        packageName: asStr(e.packageName) ?? asStr(e.package),
        sapUri: asStr(e.sapUri),
      };
    })
    .filter((e) => e.name.length > 0);
  return {
    targetName: asStr(data.targetName) ?? asStr(data.objectName) ?? asStr(args?.name),
    items,
    total: asNum(data.total) ?? items.length,
    env: extractSapToolResultMetaEnv(toolResult),
  };
}

export function parseSapVersionTimelinePayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapVersionTimelinePayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rawList = Array.isArray(data.versions)
    ? data.versions
    : Array.isArray(data.items)
      ? data.items
      : [];
  const versions: SapObjectVersionItem[] = rawList.filter(isRecord).map((v, idx) => {
    const rawStatus = asStr(v.status)?.toLowerCase();
    const status: SapObjectVersionItem["status"] =
      rawStatus === "active" ? "active" : rawStatus === "inactive" ? "inactive" : "historic";
    return {
      version: asStr(v.version) ?? asStr(v.versno) ?? String(idx + 1),
      status,
      trkorr: asStr(v.trkorr) ?? asStr(v.transport),
      author: asStr(v.author) ?? asStr(v.user),
      date: asStr(v.date) ?? asStr(v.timestamp),
      description: asStr(v.description),
      sapUri: asStr(v.sapUri),
    };
  });
  return {
    objectName: asStr(data.objectName) ?? asStr(args?.name) ?? "Object",
    objectType: asStr(data.objectType) ?? asStr(args?.objectType),
    versions,
    env: extractSapToolResultMetaEnv(toolResult),
  };
}

export function parseSapLocksQueuePayload(
  toolResult: McpAppCallToolResult | undefined,
): SapLocksQueuePayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const rawList = Array.isArray(data.locks)
    ? data.locks
    : Array.isArray(data.queue)
      ? data.queue
      : Array.isArray(data.transports)
        ? data.transports
        : Array.isArray(data.items)
          ? data.items
          : [];
  const items: SapLockQueueTransport[] = rawList
    .filter(isRecord)
    .map((x) => ({
      trkorr: asStr(x.trkorr) ?? asStr(x.transport) ?? "",
      description: asStr(x.description),
      owner: asStr(x.owner) ?? asStr(x.user),
      objectName: asStr(x.objectName) ?? asStr(x.object),
      lockedBy: asStr(x.lockedBy),
      stages: parseStages(x.stages ?? x.stmsStages),
    }))
    .filter((x) => x.trkorr.length > 0 || Boolean(x.objectName));
  return { items, env: extractSapToolResultMetaEnv(toolResult) };
}

export function parseSapAtcReportPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAtcReportPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const result = normalizeAtcCheckResult(data);
  const targetLabel =
    asStr(data.targetLabel) ?? asStr(data.objectName) ?? asStr(args?.name) ?? asStr(args?.trkorr);
  return {
    result,
    targetLabel,
    env: extractSapToolResultMetaEnv(toolResult) ?? result.env,
  };
}

export function parseSapBenchmarkPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapBenchmarkPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rawVariants = Array.isArray(data.variants)
    ? data.variants
    : Array.isArray(data.results)
      ? data.results
      : asNum(data.p50Ms) !== undefined
        ? [data]
        : [];
  const variants: SapBenchmarkVariant[] = rawVariants.filter(isRecord).map((v, i) => ({
    name: asStr(v.name) ?? asStr(v.label) ?? `Вариант ${i + 1}`,
    p50Ms: asNum(v.p50Ms) ?? asNum(v.p50) ?? asNum(v.medianMs) ?? 0,
    p95Ms: asNum(v.p95Ms) ?? asNum(v.p95),
    speedup: asNum(v.speedup),
    indexCoverage: asStr(v.indexCoverage) ?? asStr(v.dd12lIndex) ?? asStr(v.index),
    rows: asNum(v.rows) ?? asNum(v.rowCount),
    isWinner: asBool(v.isWinner) ?? asBool(v.fastest),
  }));
  if (variants.length === 0) return null;
  const rerunArgs = isRecord(data.rerunArgs)
    ? data.rerunArgs
    : asStr(data.benchmarkId)
      ? { benchmarkId: data.benchmarkId }
      : args;
  return {
    title: asStr(data.title),
    tableName: asStr(data.tableName) ?? asStr(data.table) ?? asStr(args?.table),
    variants,
    rerunArgs,
    env: extractSapToolResultMetaEnv(toolResult),
  };
}

export function parseSapCodeExecPayload(
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapCodeExecPayload | null {
  const data = extractSapToolResultRecord(toolResult);
  const args = unwrapSapToolInputRecord(toolInput);
  if (!data && !args) return null;
  const src = data ?? {};
  const executionId = asStr(src.executionId);
  const confirmationToken = asStr(src.confirmationToken);
  const effectiveCodeDigest = asStr(src.effectiveCodeDigest) ?? asStr(src.codeDigest) ?? "";
  const mode: "call" | "snippet" =
    (asStr(src.mode) ?? asStr(args?.mode)) === "snippet" ? "snippet" : "call";
  const purpose = asStr(src.purpose) ?? asStr(args?.purpose) ?? "";
  const functionName = asStr(src.functionName) ?? asStr(args?.functionName);
  const codeFragment = asStr(src.codeFragment) ?? asStr(src.code) ?? asStr(args?.code);
  const rawSteps = Array.isArray(src.steps)
    ? src.steps
    : Array.isArray(args?.steps)
      ? args.steps
      : [];
  const steps: SapCodeExecStep[] = rawSteps.filter(isRecord).map((s) => ({
    kind: asStr(s.kind) ?? asStr(s.type),
    target:
      asStr(s.target) ?? asStr(s.functionName) ?? asStr(s.className) ?? asStr(s.name) ?? "step",
    method: asStr(s.method) ?? asStr(s.methodName),
  }));
  const commit = asBool(src.commit) ?? asBool(args?.commit) ?? false;
  const dryRun = asBool(src.dryRun) ?? asBool(args?.dryRun) ?? false;
  const rawStatus = asStr(src.status)?.toLowerCase();
  const status: SapCodeExecPayload["status"] =
    toolResult?.isError === true || rawStatus === "error" || rawStatus === "blocked"
      ? "error"
      : rawStatus === "executed" || rawStatus === "completed" || rawStatus === "ok"
        ? "executed"
        : rawStatus === "dismissed" || rawStatus === "cancelled"
          ? "dismissed"
          : dryRun || rawStatus === "dry_run"
            ? "dry_run"
            : "pending_confirmation";
  if (!purpose && !functionName && !executionId && steps.length === 0) return null;
  return {
    executionId,
    confirmationToken,
    effectiveCodeDigest,
    mode,
    purpose,
    functionName,
    codeFragment,
    steps,
    commit,
    targetEnv: asStr(src.targetEnv) ?? asStr(args?.targetEnv) ?? "DEV",
    objectName: asStr(src.objectName) ?? functionName ?? steps[0]?.target,
    dryRun,
    status,
    allowanceActive: asBool(src.allowanceActive),
    timeoutMs: asNum(src.timeoutMs) ?? asNum(args?.timeoutMs),
    output: src.result ?? src.output ?? src.exports,
    errorMessage: asStr(src.error) ?? asStr(src.message),
  };
}

export function parseSapAppResult(
  kind: SapMcpAppKind,
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAppResult | null {
  switch (kind) {
    case "data-explorer": {
      const payload = parseSapDataExplorerPayload(toolResult);
      return payload ? { kind, payload } : null;
    }
    case "table-preview": {
      const payload = parseSapTablePayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "transport-status": {
      const payload = parseSapTransportStatusBatchPayload(toolResult);
      return payload ? { kind, payload } : null;
    }
    case "abap-unit": {
      const payload = parseSapAbapUnitPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "st22-dump": {
      const payload = parseSapSt22DumpPayload(toolResult);
      return payload ? { kind, payload } : null;
    }
    case "where-used": {
      const payload = parseSapWhereUsedPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "enhancements": {
      const payload = parseSapEnhancementsPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "version-timeline": {
      const payload = parseSapVersionTimelinePayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "locks-queue": {
      const payload = parseSapLocksQueuePayload(toolResult);
      return payload ? { kind, payload } : null;
    }
    case "atc-report": {
      const payload = parseSapAtcReportPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "benchmark": {
      const payload = parseSapBenchmarkPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    case "code-exec": {
      const payload = parseSapCodeExecPayload(toolResult, toolInput);
      return payload ? { kind, payload } : null;
    }
    default: {
      const payload = extractSapToolResultRecord(toolResult);
      return payload ? { kind: "generic", payload } : null;
    }
  }
}
