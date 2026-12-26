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
export const SAP_DATA_EXPLORER_RESOURCE_URI = "ui://sap-ade/data-explorer" as const;
export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;
export const SAP_CODE_EXEC_RESOURCE_URI = "ui://sap-ade/code-exec" as const;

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

export const SAP_APP_ONLY_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "sap_ui_dataset_page",
  "sap_ui_dataset_aggregate",
  "sap_ui_dataset_export",
  "sap_ui_benchmark_rerun",
  "sap_ui_context_read",
]);

const baseUri = (uri: string | null | undefined) =>
  typeof uri === "string" ? (uri.split(/[?#]/, 1)[0] ?? uri) : "";
export const isSapAdeMcpApp = (
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean =>
  typeof app?.resourceUri === "string" && app.resourceUri.startsWith(SAP_ADE_MCP_APP_URI_PREFIX);
export const isSapPrCardMcpApp = (
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean => baseUri(app?.resourceUri) === SAP_PR_CARD_RESOURCE_URI;
export const isSapAppOnlyReadOnlyTool = (toolName: string): boolean =>
  SAP_APP_ONLY_READ_ONLY_TOOLS.has(toolName);
export const getSapMcpAppMetadata = (
  app: Pick<McpAppReference, "resourceUri" | "server">,
): SapMcpAppMetadata => {
  const entry = SAP_MCP_APP_CATALOG[baseUri(app.resourceUri)];
  return {
    resourceUri: app.resourceUri,
    title: entry?.title ?? app.server,
    kind: entry?.kind ?? "generic",
  };
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const asNum = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};
const asBool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const pickStr = (
  obj: Record<string, unknown> | undefined,
  ...keys: string[]
): string | undefined => {
  if (!obj) return undefined;
  for (const k of keys) {
    const s = asStr(obj[k]);
    if (s !== undefined) return s;
  }
  return undefined;
};
const pickNum = (
  obj: Record<string, unknown> | undefined,
  ...keys: string[]
): number | undefined => {
  if (!obj) return undefined;
  for (const k of keys) {
    const n = asNum(obj[k]);
    if (n !== undefined) return n;
  }
  return undefined;
};
const firstArr = (obj: Record<string, unknown>, ...keys: string[]): unknown[] => {
  for (const k of keys) if (Array.isArray(obj[k])) return obj[k];
  return [];
};

export const unwrapSapToolInputRecord = (input: unknown): Record<string, unknown> | undefined =>
  !isRec(input)
    ? undefined
    : isRec(input.arguments)
      ? input.arguments
      : isRec(input.input)
        ? input.input
        : input;

export function extractSapToolResultRecord(
  toolResult: McpAppCallToolResult | undefined,
): Record<string, unknown> | undefined {
  if (!toolResult) return undefined;
  if (isRec(toolResult.structuredContent)) return toolResult.structuredContent;
  if (Array.isArray(toolResult.content)) {
    for (const block of toolResult.content) {
      if (isRec(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (isRec(parsed)) return parsed;
        } catch {}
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
  const meta = isRec(data._meta) ? data._meta : isRec(data.meta) ? data.meta : undefined;
  return (
    pickStr(meta, "env", "targetEnv", "profileEnv") ??
    pickStr(data, "env", "targetEnv", "environment")
  );
}

export function formatSapTableCsv(
  columns: ReadonlyArray<{ readonly name: string }>,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): string {
  const esc = (raw: unknown) => {
    const s = raw == null ? "" : String(raw);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [
    columns.map((c) => esc(c.name)).join(","),
    ...rows.map((r) => columns.map((c) => esc(r[c.name])).join(",")),
  ].join("\n");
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
  readonly truncated?: boolean | undefined;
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
  readonly stages: readonly SapTransportStatusStage[];
}
export interface SapTransportStatusBatchPayload {
  readonly items: readonly SapTransportStatusBatchItem[];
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
  readonly entries: readonly SapAbapUnitEntry[];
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
  readonly entries: readonly SapSt22DumpEntry[];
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
  readonly items: readonly SapWhereUsedItem[];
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
  readonly items: readonly SapEnhancementImplItem[];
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
  readonly versions: readonly SapObjectVersionItem[];
  readonly env?: string | undefined;
}
export interface SapLockQueueTransport {
  readonly trkorr: string;
  readonly description?: string | undefined;
  readonly owner?: string | undefined;
  readonly objectName?: string | undefined;
  readonly lockedBy?: string | undefined;
  readonly stages: readonly SapTransportStatusStage[];
}
export interface SapLocksQueuePayload {
  readonly items: readonly SapLockQueueTransport[];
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
  readonly variants: readonly SapBenchmarkVariant[];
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
  readonly steps: readonly SapCodeExecStep[];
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

const normalizeStmsEnv = (raw: unknown): "DEV" | "TEST" | "PRD" | undefined => {
  const s = asStr(raw)?.toUpperCase();
  if (!s) return undefined;
  return s.startsWith("DEV")
    ? "DEV"
    : s === "PRD" || s.startsWith("PROD")
      ? "PRD"
      : ["TEST", "QAS", "QA", "TST"].includes(s)
        ? "TEST"
        : undefined;
};

const parseStages = (raw: unknown): SapTransportStatusStage[] =>
  !Array.isArray(raw)
    ? []
    : raw.filter(isRec).flatMap((it) => {
        const env = normalizeStmsEnv(it.env ?? it.targetEnv ?? it.system);
        if (!env) return [];
        const rc = pickNum(it, "rc", "returnCode");
        const st = asStr(it.status)?.toLowerCase();
        const status: SapTransportStatusStage["status"] =
          rc !== undefined
            ? rc === 0
              ? "ok"
              : rc <= 4
                ? "warning"
                : "error"
            : st === "ok" || st === "imported" || st === "success"
              ? "ok"
              : st === "warning"
                ? "warning"
                : st === "error" || st === "failed"
                  ? "error"
                  : "pending";
        return [
          {
            env,
            status,
            rc,
            tooltip:
              asStr(it.tooltip) ?? (rc !== undefined ? `${env}: RC=${rc}` : `${env}: ${status}`),
          },
        ];
      });

export function parseSapDataExplorerPayload(
  tr: McpAppCallToolResult | undefined,
): SapDataExplorerPayload | null {
  const data = extractSapToolResultRecord(tr);
  const datasetId = pickStr(data, "datasetId");
  if (!data || !datasetId) return null;
  const columns: SapDatasetColumnSchema[] = firstArr(data, "schema", "columns")
    .filter(isRec)
    .map((c) => ({
      name: asStr(c.name) ?? "",
      sapType: pickStr(c, "sapType", "abapType") ?? "CHAR",
      sqliteType: (asStr(c.sqliteType) ?? "TEXT") as SapDatasetColumnSchema["sqliteType"],
      length: asNum(c.length) ?? 0,
      key: asBool(c.key) ?? asBool(c.isKey) ?? false,
      ...(asStr(c.label) ? { label: asStr(c.label) } : {}),
      ...(asStr(c.description) ? { description: asStr(c.description) } : {}),
    }))
    .filter((c) => c.name.length > 0);
  const rows = firstArr(data, "rows", "previewRows").filter(isRec);
  const rowCount = asNum(data.rowCount) ?? rows.length;
  const tableName = pickStr(data, "tableName", "table") ?? datasetId;
  const env = asStr(data.env) ?? "DEV";
  const title = asStr(data.title);
  return {
    datasetId,
    initialMeta: {
      datasetId,
      tableName,
      ...(title ? { title } : {}),
      env,
      schema: columns,
      rowCount,
      truncated: asBool(data.truncated) ?? false,
      ...(isRec(data.queryPlan)
        ? { queryPlan: data.queryPlan as unknown as SapDatasetQueryPlan }
        : {}),
      ...(asStr(data.createdAt) ? { createdAt: asStr(data.createdAt) } : {}),
    },
    initialPage: {
      datasetId,
      table: tableName,
      ...(title ? { title } : {}),
      env,
      columns,
      rows,
      offset: asNum(data.offset) ?? 0,
      limit: asNum(data.limit) ?? Math.max(rows.length, 50),
      totalRows: rowCount,
      totalFiltered: asNum(data.totalFiltered) ?? rowCount,
      elapsedMs: asNum(data.elapsedMs) ?? 0,
    },
  };
}

export function parseSapTablePayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapMcpTablePayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const rows = firstArr(data, "rows").filter(isRec);
  const rawCols = firstArr(data, "columns", "fields");
  const columns =
    rawCols.length > 0
      ? rawCols
          .map((c) =>
            typeof c === "string"
              ? { name: c, label: c }
              : isRec(c)
                ? {
                    name: pickStr(c, "name", "fieldName") ?? "",
                    label: pickStr(c, "label", "description", "name", "fieldName") ?? "",
                    isKey: asBool(c.isKey) ?? asBool(c.key),
                  }
                : null,
          )
          .filter((c): c is NonNullable<typeof c> => Boolean(c?.name))
      : rows[0]
        ? Object.keys(rows[0]).map((k) => ({ name: k, label: k }))
        : [];
  const tableName = pickStr(data, "tableName", "table") ?? pickStr(args, "table", "tableName");
  if (!tableName && columns.length === 0) return null;
  return {
    tableName: tableName ?? "TABLE",
    description: asStr(data.description),
    columns,
    rows,
    totalCount: pickNum(data, "totalCount", "rowCount") ?? rows.length,
    truncated: asBool(data.truncated) ?? false,
    env: extractSapToolResultMetaEnv(tr),
    sapUri:
      asStr(data.sapUri) ??
      (tableName ? `sap://table/${encodeURIComponent(tableName)}` : undefined),
  };
}

export function parseSapTransportStatusBatchPayload(
  tr: McpAppCallToolResult | undefined,
): SapTransportStatusBatchPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const rawList = firstArr(data, "transports", "items");
  const items = (rawList.length ? rawList : asStr(data.trkorr) ? [data] : [])
    .filter(isRec)
    .map((t) => ({
      trkorr: pickStr(t, "trkorr", "transport") ?? "",
      description: pickStr(t, "description", "as4text") ?? "",
      owner: pickStr(t, "owner", "as4user"),
      status: asStr(t.status),
      stages: parseStages(t.stages ?? t.stmsStages ?? t.systems),
    }))
    .filter((t) => t.trkorr.length > 0);
  return items.length ? { items, env: extractSapToolResultMetaEnv(tr) } : null;
}

export function parseSapAbapUnitPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAbapUnitPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const entries: SapAbapUnitEntry[] = firstArr(data, "tests", "methods", "results")
    .filter(isRec)
    .map((e) => {
      const s = asStr(e.status)?.toLowerCase();
      return {
        className: pickStr(e, "className", "testClass") ?? "",
        methodName: pickStr(e, "methodName", "name") ?? "test",
        status:
          s === "failed" || s === "error" || e.passed === false
            ? "failed"
            : s === "skipped"
              ? "skipped"
              : "passed",
        message: pickStr(e, "message", "detail"),
        durationMs: asNum(e.durationMs),
        sapUri: asStr(e.sapUri),
      };
    });
  const sum = isRec(data.summary) ? data.summary : data;
  return {
    objectName: pickStr(data, "objectName", "name") ?? asStr(args?.name) ?? "ABAP Unit",
    objectType: asStr(data.objectType) ?? asStr(args?.objectType),
    passed: asNum(sum.passed) ?? entries.filter((e) => e.status === "passed").length,
    failed: asNum(sum.failed) ?? entries.filter((e) => e.status === "failed").length,
    skipped: asNum(sum.skipped) ?? entries.filter((e) => e.status === "skipped").length,
    durationMs: asNum(sum.durationMs) ?? asNum(data.durationMs),
    entries,
    env: extractSapToolResultMetaEnv(tr),
    sapUri: asStr(data.sapUri),
  };
}

export function parseSapSt22DumpPayload(
  tr: McpAppCallToolResult | undefined,
): SapSt22DumpPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const rawList = firstArr(data, "dumps", "items");
  const entries: SapSt22DumpEntry[] = (rawList.length ? rawList : asStr(data.errorId) ? [data] : [])
    .filter(isRec)
    .map((d, i) => {
      const id = pickStr(d, "id", "dumpId") ?? `dump-${i}`;
      return {
        id,
        errorId: pickStr(d, "errorId", "runtimeError", "title") ?? "DUMP",
        program: pickStr(d, "program", "objectName"),
        user: pickStr(d, "user", "uname"),
        timestamp: pickStr(d, "timestamp", "date"),
        shortText: pickStr(d, "shortText", "whatHappened"),
        sapUri: asStr(d.sapUri) ?? `sap://dump/${encodeURIComponent(id)}`,
      };
    });
  return entries.length === 0 && !Array.isArray(data.dumps)
    ? null
    : { entries, total: asNum(data.total) ?? entries.length, env: extractSapToolResultMetaEnv(tr) };
}

export function parseSapWhereUsedPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapWhereUsedPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const items: SapWhereUsedItem[] = firstArr(data, "usages", "hits", "items")
    .filter(isRec)
    .map((u) => {
      const objectName = pickStr(u, "objectName", "name") ?? "";
      const objectType = pickStr(u, "objectType", "type") ?? "PROG";
      const line = asNum(u.line);
      return {
        objectName,
        objectType,
        packageName: pickStr(u, "packageName", "package"),
        line,
        snippet: pickStr(u, "snippet", "text"),
        sapUri:
          asStr(u.sapUri) ??
          `sap://object/${encodeURIComponent(objectType)}/${encodeURIComponent(objectName)}${line ? `#L${line}` : ""}`,
      };
    })
    .filter((u) => u.objectName.length > 0);
  return {
    targetName: pickStr(data, "targetName", "objectName") ?? asStr(args?.name) ?? "Object",
    targetType: asStr(data.targetType) ?? asStr(args?.objectType),
    items,
    total: asNum(data.total) ?? items.length,
    env: extractSapToolResultMetaEnv(tr),
  };
}

export function parseSapEnhancementsPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapEnhancementsPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const items: SapEnhancementImplItem[] = firstArr(data, "implementations", "enhancements", "items")
    .filter(isRec)
    .map((e) => ({
      name: pickStr(e, "name", "implName", "badiName") ?? "",
      spotName: pickStr(e, "spotName", "spot"),
      badiName: pickStr(e, "badiName", "badi"),
      active: asBool(e.active) ?? asStr(e.status)?.toLowerCase() !== "inactive",
      className: pickStr(e, "className", "implementingClass"),
      packageName: pickStr(e, "packageName", "package"),
      sapUri: asStr(e.sapUri),
    }))
    .filter((e) => e.name.length > 0);
  return {
    targetName: pickStr(data, "targetName", "objectName") ?? asStr(args?.name),
    items,
    total: asNum(data.total) ?? items.length,
    env: extractSapToolResultMetaEnv(tr),
  };
}

export function parseSapVersionTimelinePayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapVersionTimelinePayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const versions: SapObjectVersionItem[] = firstArr(data, "versions", "items")
    .filter(isRec)
    .map((v, i) => {
      const s = asStr(v.status)?.toLowerCase();
      return {
        version: pickStr(v, "version", "versno") ?? String(i + 1),
        status: s === "active" ? "active" : s === "inactive" ? "inactive" : "historic",
        trkorr: pickStr(v, "trkorr", "transport"),
        author: pickStr(v, "author", "user"),
        date: pickStr(v, "date", "timestamp"),
        description: asStr(v.description),
        sapUri: asStr(v.sapUri),
      };
    });
  return {
    objectName: asStr(data.objectName) ?? asStr(args?.name) ?? "Object",
    objectType: asStr(data.objectType) ?? asStr(args?.objectType),
    versions,
    env: extractSapToolResultMetaEnv(tr),
  };
}

export function parseSapLocksQueuePayload(
  tr: McpAppCallToolResult | undefined,
): SapLocksQueuePayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const items: SapLockQueueTransport[] = firstArr(data, "locks", "queue", "transports", "items")
    .filter(isRec)
    .map((x) => ({
      trkorr: pickStr(x, "trkorr", "transport") ?? "",
      description: asStr(x.description),
      owner: pickStr(x, "owner", "user"),
      objectName: pickStr(x, "objectName", "object"),
      lockedBy: asStr(x.lockedBy),
      stages: parseStages(x.stages ?? x.stmsStages),
    }))
    .filter((x) => Boolean(x.trkorr || x.objectName));
  return { items, env: extractSapToolResultMetaEnv(tr) };
}

export function parseSapAtcReportPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAtcReportPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const result = normalizeAtcCheckResult(data);
  return {
    result,
    targetLabel: pickStr(data, "targetLabel", "objectName") ?? pickStr(args, "name", "trkorr"),
    env: extractSapToolResultMetaEnv(tr) ?? result.env,
  };
}

export function parseSapBenchmarkPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapBenchmarkPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const raw = firstArr(data, "variants", "results");
  const variants: SapBenchmarkVariant[] = (
    raw.length ? raw : asNum(data.p50Ms) !== undefined ? [data] : []
  )
    .filter(isRec)
    .map((v, i) => ({
      name: pickStr(v, "name", "label") ?? `Вариант ${i + 1}`,
      p50Ms: pickNum(v, "p50Ms", "p50", "medianMs") ?? 0,
      p95Ms: pickNum(v, "p95Ms", "p95"),
      speedup: asNum(v.speedup),
      indexCoverage: pickStr(v, "indexCoverage", "dd12lIndex", "index"),
      rows: pickNum(v, "rows", "rowCount"),
      isWinner: asBool(v.isWinner) ?? asBool(v.fastest),
    }));
  if (variants.length === 0) return null;
  const rerunArgs = isRec(data.rerunArgs)
    ? data.rerunArgs
    : asStr(data.benchmarkId)
      ? { benchmarkId: data.benchmarkId }
      : args;
  return {
    title: asStr(data.title),
    tableName: pickStr(data, "tableName", "table") ?? asStr(args?.table),
    variants,
    rerunArgs,
    env: extractSapToolResultMetaEnv(tr),
  };
}

export function parseSapCodeExecPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapCodeExecPayload | null {
  const data = extractSapToolResultRecord(tr);
  const args = unwrapSapToolInputRecord(toolInput);
  if (!data && !args) return null;
  const src = data ?? {};
  const executionId = asStr(src.executionId);
  const purpose = asStr(src.purpose) ?? asStr(args?.purpose) ?? "";
  const functionName = asStr(src.functionName) ?? asStr(args?.functionName);
  const steps: SapCodeExecStep[] = (
    Array.isArray(src.steps) ? src.steps : Array.isArray(args?.steps) ? args.steps : []
  )
    .filter(isRec)
    .map((s) => ({
      kind: pickStr(s, "kind", "type"),
      target: pickStr(s, "target", "functionName", "className", "name") ?? "step",
      method: pickStr(s, "method", "methodName"),
    }));
  if (!purpose && !functionName && !executionId && steps.length === 0) return null;
  const dryRun = asBool(src.dryRun) ?? asBool(args?.dryRun) ?? false;
  const rs = asStr(src.status)?.toLowerCase();
  const status: SapCodeExecPayload["status"] =
    tr?.isError === true || rs === "error" || rs === "blocked"
      ? "error"
      : rs === "executed" || rs === "completed" || rs === "ok"
        ? "executed"
        : rs === "dismissed" || rs === "cancelled"
          ? "dismissed"
          : dryRun || rs === "dry_run"
            ? "dry_run"
            : "pending_confirmation";
  return {
    executionId,
    confirmationToken: asStr(src.confirmationToken),
    effectiveCodeDigest: pickStr(src, "effectiveCodeDigest", "codeDigest") ?? "",
    mode: (asStr(src.mode) ?? asStr(args?.mode)) === "snippet" ? "snippet" : "call",
    purpose,
    functionName,
    codeFragment: pickStr(src, "codeFragment", "code") ?? asStr(args?.code),
    steps,
    commit: asBool(src.commit) ?? asBool(args?.commit) ?? false,
    targetEnv: asStr(src.targetEnv) ?? asStr(args?.targetEnv) ?? "DEV",
    objectName: asStr(src.objectName) ?? functionName ?? steps[0]?.target,
    dryRun,
    status,
    allowanceActive: asBool(src.allowanceActive),
    timeoutMs: asNum(src.timeoutMs) ?? asNum(args?.timeoutMs),
    output: src.result ?? src.output ?? src.exports,
    errorMessage: pickStr(src, "error", "message"),
  };
}

const APP_PARSERS: Readonly<
  Partial<Record<SapMcpAppKind, (tr: McpAppCallToolResult | undefined, input?: unknown) => unknown>>
> = {
  "data-explorer": parseSapDataExplorerPayload,
  "table-preview": parseSapTablePayload,
  "transport-status": parseSapTransportStatusBatchPayload,
  "abap-unit": parseSapAbapUnitPayload,
  "st22-dump": parseSapSt22DumpPayload,
  "where-used": parseSapWhereUsedPayload,
  enhancements: parseSapEnhancementsPayload,
  "version-timeline": parseSapVersionTimelinePayload,
  "locks-queue": parseSapLocksQueuePayload,
  "atc-report": parseSapAtcReportPayload,
  benchmark: parseSapBenchmarkPayload,
  "code-exec": parseSapCodeExecPayload,
};

export function parseSapAppResult(
  kind: SapMcpAppKind,
  toolResult: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): SapAppResult | null {
  const parser = APP_PARSERS[kind];
  if (parser) {
    const payload = parser(toolResult, toolInput);
    return payload ? ({ kind, payload } as SapAppResult) : null;
  }
  const payload = extractSapToolResultRecord(toolResult);
  return payload ? { kind: "generic", payload } : null;
}
