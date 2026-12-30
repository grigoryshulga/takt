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

import { rememberDatagenScenarios, rememberDatagenScenarioTitle } from "./datagenScenarioTitles";
import {
  DEFAULT_DATAGEN_WEB_BASE_URL,
  formatSapDocumentTableUri,
  isDatagenPrdStandId,
} from "./sapLinks";

export const SAP_ADE_MCP_APP_URI_PREFIX = "ui://sap-ade/" as const;
export const DATAGEN_MCP_APP_URI_PREFIX = "ui://datagen/" as const;
export const SAP_DATA_EXPLORER_RESOURCE_URI = "ui://sap-ade/data-explorer" as const;
export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;
export const SAP_CODE_EXEC_RESOURCE_URI = "ui://sap-ade/code-exec" as const;
export const DATAGEN_RUN_CARD_RESOURCE_URI = "ui://datagen/run-card" as const;
export const DATAGEN_INSPECT_CARD_RESOURCE_URI = "ui://datagen/inspect-card" as const;
export const DATAGEN_CLEANUP_CARD_RESOURCE_URI = "ui://datagen/cleanup-card" as const;
export const DATAGEN_CATALOG_CARD_RESOURCE_URI = "ui://datagen/catalog-card" as const;
export const DATAGEN_SCENARIOS_CARD_RESOURCE_URI = "ui://datagen/scenarios-card" as const;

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
  | "datagen-run"
  | "datagen-inspect"
  | "datagen-cleanup"
  | "datagen-catalog"
  | "datagen-scenarios"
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
  [DATAGEN_RUN_CARD_RESOURCE_URI]: { title: "Прогон Datagen", kind: "datagen-run" },
  [DATAGEN_INSPECT_CARD_RESOURCE_URI]: { title: "Инспектор Datagen", kind: "datagen-inspect" },
  [DATAGEN_CLEANUP_CARD_RESOURCE_URI]: { title: "Очистка Datagen", kind: "datagen-cleanup" },
  [DATAGEN_CATALOG_CARD_RESOURCE_URI]: { title: "Каталог Datagen", kind: "datagen-catalog" },
  [DATAGEN_SCENARIOS_CARD_RESOURCE_URI]: { title: "Сценарии Datagen", kind: "datagen-scenarios" },
});

const DATAGEN_TOOL_RESOURCE_URI_MAP: Readonly<Record<string, string>> = Object.freeze({
  datagen_scenario_run: DATAGEN_RUN_CARD_RESOURCE_URI,
  datagen_run_get: DATAGEN_RUN_CARD_RESOURCE_URI,
  datagen_step: DATAGEN_RUN_CARD_RESOURCE_URI,
  datagen_inspect: DATAGEN_INSPECT_CARD_RESOURCE_URI,
  datagen_cleanup: DATAGEN_CLEANUP_CARD_RESOURCE_URI,
  datagen_catalog: DATAGEN_CATALOG_CARD_RESOURCE_URI,
  datagen_stands_list: DATAGEN_CATALOG_CARD_RESOURCE_URI,
  datagen_scenario_list: DATAGEN_SCENARIOS_CARD_RESOURCE_URI,
  datagen_discover: DATAGEN_SCENARIOS_CARD_RESOURCE_URI,
});

export function normalizeDatagenToolName(toolName: string | null | undefined): string | undefined {
  if (typeof toolName !== "string") return undefined;
  const trimmed = toolName.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("mcp__")) {
    const idx = trimmed.indexOf("__", 5);
    return idx > 5 ? trimmed.slice(idx + 2) : trimmed;
  }
  const dotIdx = trimmed.lastIndexOf(".");
  return dotIdx >= 0 ? trimmed.slice(dotIdx + 1) : trimmed;
}

export function resolveDatagenMcpAppResourceUriByTool(
  toolName: string | null | undefined,
): string | undefined {
  const normalized = normalizeDatagenToolName(toolName);
  return normalized ? DATAGEN_TOOL_RESOURCE_URI_MAP[normalized] : undefined;
}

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
  app:
    | (Pick<McpAppReference, "resourceUri"> & { readonly tool?: string | undefined })
    | null
    | undefined,
): boolean =>
  (typeof app?.resourceUri === "string" &&
    (app.resourceUri.startsWith(SAP_ADE_MCP_APP_URI_PREFIX) ||
      app.resourceUri.startsWith(DATAGEN_MCP_APP_URI_PREFIX))) ||
  resolveDatagenMcpAppResourceUriByTool(app?.tool) !== undefined;
export const isSapPrCardMcpApp = (
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean => baseUri(app?.resourceUri) === SAP_PR_CARD_RESOURCE_URI;
export const isSapAppOnlyReadOnlyTool = (toolName: string): boolean =>
  SAP_APP_ONLY_READ_ONLY_TOOLS.has(toolName);
export const getSapMcpAppMetadata = (
  app: Pick<McpAppReference, "resourceUri" | "server"> & { readonly tool?: string | undefined },
): SapMcpAppMetadata => {
  const directUri = baseUri(app.resourceUri);
  const directEntry = SAP_MCP_APP_CATALOG[directUri];
  if (directEntry) {
    return {
      resourceUri: app.resourceUri,
      title: directEntry.title,
      kind: directEntry.kind,
    };
  }
  const fallbackUri = resolveDatagenMcpAppResourceUriByTool(app.tool);
  const fallbackEntry = fallbackUri ? SAP_MCP_APP_CATALOG[fallbackUri] : undefined;
  return {
    resourceUri: fallbackUri ?? app.resourceUri,
    title: fallbackEntry?.title ?? app.server,
    kind: fallbackEntry?.kind ?? "generic",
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

export interface DatagenDocumentLink {
  readonly id: string;
  readonly type: string;
  readonly number: string;
  readonly role?: string | undefined;
  readonly origin?: "SYNTHETIC" | "ADOPTED" | "UNKNOWN" | undefined;
  readonly sapTableUri?: string | undefined;
}
export interface DatagenRunStepItem {
  readonly id: string;
  readonly op: string;
  readonly state: "succeeded" | "failed" | "running" | "skipped" | "unknown";
  readonly document?: string | undefined;
  readonly objectType?: string | undefined;
  readonly errorMessage?: string | undefined;
}
export interface DatagenRunCardPayload {
  readonly runId?: string | undefined;
  readonly sapRunId?: string | undefined;
  readonly standId?: string | undefined;
  readonly scenarioId?: string | undefined;
  readonly scenarioTitle?: string | undefined;
  readonly scenarioVersion?: number | undefined;
  readonly variantSlug?: string | undefined;
  readonly status: "succeeded" | "failed" | "running" | "unknown";
  readonly steps: readonly DatagenRunStepItem[];
  readonly documents: readonly DatagenDocumentLink[];
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly webUrl?: string | undefined;
}
export interface DatagenInspectBlockerItem {
  readonly code: string;
  readonly message: string;
  readonly severity?: "error" | "warning" | "info" | undefined;
  readonly target?: string | undefined;
}
export interface DatagenMarkingSummary {
  readonly status?: string | undefined;
  readonly totalCodes?: number | undefined;
  readonly scannedCodes?: number | undefined;
  readonly items: ReadonlyArray<{ readonly label: string; readonly value: string }>;
}
export interface DatagenInspectCardPayload {
  readonly runId?: string | undefined;
  readonly standId?: string | undefined;
  readonly target?: { readonly type: string; readonly number: string } | undefined;
  readonly stateHash?: string | undefined;
  readonly controlPlaneMode?: string | undefined;
  readonly documents: readonly DatagenDocumentLink[];
  readonly markingSummary?: DatagenMarkingSummary | undefined;
  readonly blockers: readonly DatagenInspectBlockerItem[];
  readonly availableTransitions: readonly string[];
  readonly inspectorUrl?: string | undefined;
}
export interface DatagenCleanupActionItem {
  readonly sequence: number;
  readonly step: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly origin: "SYNTHETIC" | "ADOPTED" | "UNKNOWN";
  readonly status: "planned" | "cleaned" | "protected" | "failed";
  readonly reason?: string | undefined;
  readonly message?: string | undefined;
  readonly sapTableUri?: string | undefined;
}
export interface DatagenCleanupCardPayload {
  readonly runId?: string | undefined;
  readonly standId?: string | undefined;
  readonly dryRun: boolean;
  readonly status: "planned" | "succeeded" | "partial" | "failed";
  readonly summary: {
    readonly total: number;
    readonly planned: number;
    readonly cleaned: number;
    readonly skipped: number;
    readonly failed: number;
  };
  readonly actions: readonly DatagenCleanupActionItem[];
}
export interface DatagenStandItem {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly sapClient?: string | undefined;
  readonly baseUrl?: string | undefined;
}
export interface DatagenEnvFlagItem {
  readonly key: string;
  readonly label: string;
  readonly enabled: boolean;
}
export interface DatagenCatalogOperationItem {
  readonly id: string;
  readonly description?: string | undefined;
  readonly requiredFlag?: string | undefined;
  readonly reversible?: boolean | undefined;
}
export type DatagenCatalogCardPayload =
  | {
      readonly mode: "stands";
      readonly stands: readonly DatagenStandItem[];
    }
  | {
      readonly mode: "catalog";
      readonly standId?: string | undefined;
      readonly isolated?: boolean | undefined;
      readonly includeOps?: boolean | undefined;
      readonly scenariosCount?: number | undefined;
      readonly ddicExtensionsCount?: number | undefined;
      readonly flags: readonly DatagenEnvFlagItem[];
      readonly operations: readonly DatagenCatalogOperationItem[];
    };
export interface DatagenScenarioItem {
  readonly scenarioId: string;
  readonly version: number;
  readonly title: string;
  readonly domain?: string | undefined;
  readonly ownerTeam?: string | undefined;
  readonly description?: string | undefined;
  readonly variantsCount?: number | undefined;
  readonly linkedTasksCount?: number | undefined;
  readonly webUrl: string;
}
export interface DatagenDiscoverItem {
  readonly key: string;
  readonly label?: string | undefined;
  readonly plant?: string | undefined;
  readonly storage?: string | undefined;
  readonly status?: string | undefined;
}
export type DatagenScenariosCardPayload =
  | {
      readonly mode: "scenarios";
      readonly standId?: string | undefined;
      readonly scenarios: readonly DatagenScenarioItem[];
    }
  | {
      readonly mode: "discover";
      readonly standId?: string | undefined;
      readonly kind: string;
      readonly items: readonly DatagenDiscoverItem[];
    };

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
  | { readonly kind: "datagen-run"; readonly payload: DatagenRunCardPayload }
  | { readonly kind: "datagen-inspect"; readonly payload: DatagenInspectCardPayload }
  | { readonly kind: "datagen-cleanup"; readonly payload: DatagenCleanupCardPayload }
  | { readonly kind: "datagen-catalog"; readonly payload: DatagenCatalogCardPayload }
  | { readonly kind: "datagen-scenarios"; readonly payload: DatagenScenariosCardPayload }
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

const DATAGEN_ENV_FLAG_LABELS: Readonly<Record<string, string>> = Object.freeze({
  WRITE_ENABLED: "Запись",
  EXECUTE_ENABLED: "Выполнение",
  CLEANUP_ENABLED: "Очистка",
  SD_ENABLED: "Заказы SD",
  DLV_ENABLED: "Поставки",
  SHP_ENABLED: "Транспортировки",
  PAYMENT_ENABLED: "Оплаты",
  PGI_BILL_ENABLED: "Отпуск и фактуры",
  STO_ENABLED: "Перемещения STO",
  STOCK_REPLEN_ENABLED: "Пополнение 561",
  EWM_ENABLED: "Интеграция EWM",
  INBOUND_ENABLED: "Входящие поставки",
  ACPT_ENABLED: "Акты приёмки",
  MARKING_ENABLED: "Маркировка",
  ADOPT_ENABLED: "Принятие документов",
});

function inferDatagenStandId(
  data: Record<string, unknown> | undefined,
  args: Record<string, unknown> | undefined,
): string | undefined {
  const direct = pickStr(data, "standId", "stand_id") ?? pickStr(args, "standId", "stand_id");
  if (direct) return direct;
  const envObj = isRec(data?.environment) ? data.environment : undefined;
  const sys = pickStr(data, "systemId") ?? pickStr(envObj, "systemId");
  const client = pickStr(data, "client") ?? pickStr(envObj, "client");
  if (sys && client) return `${sys.toLowerCase()}-${client.toLowerCase()}`;
  return undefined;
}

function normalizeDatagenOrigin(raw: unknown): "SYNTHETIC" | "ADOPTED" | "UNKNOWN" | undefined {
  const s = asStr(raw)?.toUpperCase();
  if (s === "SYNTHETIC" || s === "ADOPTED" || s === "UNKNOWN") return s;
  return undefined;
}

function parseDatagenDocuments(
  rawDocs: unknown,
  standId: string | undefined,
): DatagenDocumentLink[] {
  if (!Array.isArray(rawDocs)) return [];
  const seen = new Set<string>();
  const out: DatagenDocumentLink[] = [];
  for (const item of rawDocs) {
    if (!isRec(item)) continue;
    const type = pickStr(item, "type", "documentType", "objectType") ?? "";
    const number = pickStr(item, "number", "documentNumber", "document", "objectKey") ?? "";
    if (!type || !number) continue;
    const dedup = `${type.toUpperCase()}:${number}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push({
      id: pickStr(item, "id") ?? dedup,
      type,
      number,
      role: asStr(item.role),
      origin: normalizeDatagenOrigin(item.origin),
      sapTableUri: formatSapDocumentTableUri(type, number, standId) ?? undefined,
    });
  }
  return out;
}

function normalizeDatagenRunStatus(raw: unknown): DatagenRunCardPayload["status"] {
  const s = asStr(raw)?.toUpperCase();
  if (s === "SUCCEEDED" || s === "COMPLETED" || s === "OK" || s === "SUCCESS") return "succeeded";
  if (s === "FAILED" || s === "ERROR") return "failed";
  if (s === "RUNNING" || s === "IN_PROGRESS" || s === "PENDING") return "running";
  return "unknown";
}

function normalizeDatagenStepState(raw: unknown): DatagenRunStepItem["state"] {
  const s = asStr(raw)?.toUpperCase();
  if (s === "SUCCEEDED" || s === "COMPLETED" || s === "OK" || s === "CONFIRMED_SUCCEEDED")
    return "succeeded";
  if (s === "FAILED" || s === "ERROR" || s === "CONFIRMED_FAILED") return "failed";
  if (s === "RUNNING" || s === "PENDING") return "running";
  if (s === "SKIPPED") return "skipped";
  return "unknown";
}

export function parseDatagenRunCardPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): DatagenRunCardPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const standId = inferDatagenStandId(data, args);
  const runId = pickStr(data, "id", "runId") ?? pickStr(args, "runId");
  const sapRunId = pickStr(data, "sapRunId");
  const scenarioId = pickStr(data, "scenarioId") ?? pickStr(args, "scenarioId");
  const scenarioTitle = pickStr(data, "scenarioTitle", "scenarioName", "title", "name");
  if (scenarioId && scenarioTitle) rememberDatagenScenarioTitle(scenarioId, scenarioTitle);
  const rawSteps = firstArr(data, "steps");
  const steps: DatagenRunStepItem[] = rawSteps.filter(isRec).map((s, idx) => {
    const errObj = isRec(s.error) ? s.error : undefined;
    return {
      id: pickStr(s, "id", "stepKeyClient", "stepKey") ?? `step-${idx + 1}`,
      op: pickStr(s, "op", "operation") ?? "step",
      state: normalizeDatagenStepState(s.state ?? s.status),
      document: pickStr(s, "document", "objectKey"),
      objectType: pickStr(s, "objectType"),
      errorMessage: pickStr(errObj, "message") ?? pickStr(s, "message"),
    };
  });
  let documents = parseDatagenDocuments(data.documents, standId);
  if (documents.length === 0) {
    const fromSteps: unknown[] = [];
    for (const s of rawSteps) {
      if (!isRec(s)) continue;
      if (Array.isArray(s.documents)) fromSteps.push(...s.documents);
      else if (asStr(s.objectType) && asStr(s.document ?? s.objectKey)) {
        fromSteps.push({ type: s.objectType, number: s.document ?? s.objectKey });
      }
    }
    documents = parseDatagenDocuments(fromSteps, standId);
  }
  const errObj = isRec(data.error)
    ? data.error
    : isRec(data.lastError)
      ? data.lastError
      : undefined;
  const status = normalizeDatagenRunStatus(data.status ?? data.state);
  if (!runId && !sapRunId && !scenarioId && steps.length === 0 && documents.length === 0) {
    return null;
  }
  const safeStandId = standId && !isDatagenPrdStandId(standId) ? standId : undefined;
  const webUrl = runId
    ? `${DEFAULT_DATAGEN_WEB_BASE_URL}/runs/${encodeURIComponent(runId)}${safeStandId ? `?stand=${encodeURIComponent(safeStandId)}` : ""}`
    : undefined;
  return {
    runId,
    sapRunId,
    standId,
    scenarioId,
    scenarioTitle,
    scenarioVersion: asNum(data.scenarioVersion),
    variantSlug: asStr(data.variantSlug) ?? asStr(args?.variant),
    status,
    steps,
    documents,
    errorCode: pickStr(errObj, "code"),
    errorMessage: pickStr(errObj, "message"),
    webUrl,
  };
}

function parseDatagenMarkingSummary(raw: unknown): DatagenMarkingSummary | undefined {
  if (!isRec(raw)) return undefined;
  const status = pickStr(raw, "status", "state");
  const totalCodes = pickNum(raw, "totalCodes", "total", "codesCount");
  const scannedCodes = pickNum(raw, "scannedCodes", "scanned", "verifiedCount");
  const items: Array<{ readonly label: string; readonly value: string }> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (
      [
        "status",
        "state",
        "totalCodes",
        "total",
        "codesCount",
        "scannedCodes",
        "scanned",
        "verifiedCount",
      ].includes(k)
    )
      continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      items.push({ label: k, value: typeof v === "boolean" ? (v ? "Да" : "Нет") : String(v) });
    }
  }
  if (
    status === undefined &&
    totalCodes === undefined &&
    scannedCodes === undefined &&
    items.length === 0
  ) {
    return undefined;
  }
  return { status, totalCodes, scannedCodes, items };
}

export function parseDatagenInspectCardPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): DatagenInspectCardPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const standId = inferDatagenStandId(data, args);
  const runId = pickStr(data, "runId") ?? pickStr(args, "runId");
  const rawTarget = isRec(data.target)
    ? data.target
    : isRec(args?.target)
      ? args.target
      : undefined;
  const targetType = pickStr(rawTarget, "type");
  const targetNumber = pickStr(rawTarget, "number");
  const target =
    targetType && targetNumber ? { type: targetType, number: targetNumber } : undefined;
  const stateHash = pickStr(data, "stateHash");
  const cp = isRec(data.controlPlane) ? data.controlPlane : undefined;
  const controlPlaneMode = pickStr(cp, "mode");
  const documents = parseDatagenDocuments(data.documents, standId);
  const zTables = isRec(data.zTables) ? data.zTables : undefined;
  const markingSummary = parseDatagenMarkingSummary(
    data.markingSummary ?? data.marking ?? zTables?.markingSummary,
  );
  const blockers: DatagenInspectBlockerItem[] = firstArr(data, "blockers")
    .filter(isRec)
    .map((b): DatagenInspectBlockerItem => {
      const sev = asStr(b.severity)?.toLowerCase();
      const severity: DatagenInspectBlockerItem["severity"] =
        sev === "warning" ? "warning" : sev === "info" ? "info" : "error";
      return {
        code: pickStr(b, "code") ?? "BLOCKER",
        message: pickStr(b, "message") ?? "",
        severity,
        target: asStr(b.target),
      };
    })
    .filter((b) => Boolean(b.code || b.message));
  const availableTransitions = firstArr(data, "availableTransitions")
    .map((t) => asStr(t))
    .filter((t): t is string => t !== undefined);
  if (
    !stateHash &&
    !runId &&
    !target &&
    documents.length === 0 &&
    blockers.length === 0 &&
    availableTransitions.length === 0
  ) {
    return null;
  }
  const safeStandId = standId && !isDatagenPrdStandId(standId) ? standId : undefined;
  const inspectorParams = new URLSearchParams();
  if (safeStandId) {
    inspectorParams.set("stand", safeStandId);
  }
  if (target) {
    inspectorParams.set("type", target.type);
    inspectorParams.set("doc", target.number);
  } else if (runId) {
    inspectorParams.set("runId", runId);
  }
  inspectorParams.set("autorun", "1");
  const inspectorUrl = safeStandId
    ? `${DEFAULT_DATAGEN_WEB_BASE_URL}/inspector?${inspectorParams.toString()}`
    : undefined;
  return {
    runId,
    standId,
    target,
    stateHash,
    controlPlaneMode,
    documents,
    markingSummary,
    blockers,
    availableTransitions,
    inspectorUrl,
  };
}

export function parseDatagenCleanupCardPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): DatagenCleanupCardPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const standId = inferDatagenStandId(data, args);
  const runId = pickStr(args, "runId") ?? pickStr(data, "runId");
  const dryRun = asBool(data.dryRun) ?? asBool(args?.dryRun) ?? true;
  const actions: DatagenCleanupActionItem[] = firstArr(data, "actions")
    .filter(isRec)
    .map((a, idx) => {
      const origin = normalizeDatagenOrigin(a.origin) ?? "UNKNOWN";
      const rawStatus = asStr(a.status)?.toUpperCase();
      const documentType = pickStr(a, "documentType", "type") ?? "";
      const documentNumber = pickStr(a, "documentNumber", "number") ?? "";
      const isProtected = origin === "ADOPTED" || origin === "UNKNOWN" || rawStatus === "SKIPPED";
      const status: DatagenCleanupActionItem["status"] = isProtected
        ? "protected"
        : rawStatus === "SUCCEEDED"
          ? "cleaned"
          : rawStatus === "FAILED"
            ? "failed"
            : "planned";
      return {
        sequence: asNum(a.sequence) ?? idx + 1,
        step: pickStr(a, "step") ?? "CLEANUP",
        documentType,
        documentNumber,
        origin,
        status,
        reason: asStr(a.reason),
        message: asStr(a.message),
        sapTableUri:
          documentType && documentNumber
            ? (formatSapDocumentTableUri(documentType, documentNumber, standId) ?? undefined)
            : undefined,
      };
    });
  if (actions.length === 0 && !isRec(data.summary) && !asStr(data.status)) return null;
  const rawSummary = isRec(data.summary) ? data.summary : undefined;
  const summary = {
    total: asNum(rawSummary?.total) ?? actions.length,
    planned: asNum(rawSummary?.planned) ?? actions.filter((a) => a.status === "planned").length,
    cleaned: asNum(rawSummary?.cleaned) ?? actions.filter((a) => a.status === "cleaned").length,
    skipped: asNum(rawSummary?.skipped) ?? actions.filter((a) => a.status === "protected").length,
    failed: asNum(rawSummary?.failed) ?? actions.filter((a) => a.status === "failed").length,
  };
  const rawStatus = asStr(data.status)?.toUpperCase();
  const status: DatagenCleanupCardPayload["status"] =
    rawStatus === "FAILED"
      ? "failed"
      : rawStatus === "PARTIAL"
        ? "partial"
        : rawStatus === "SUCCEEDED"
          ? "succeeded"
          : dryRun
            ? "planned"
            : summary.failed > 0
              ? "failed"
              : summary.skipped > 0 && summary.cleaned > 0
                ? "partial"
                : "succeeded";
  return { runId, standId, dryRun, status, summary, actions };
}

export function parseDatagenCatalogCardPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): DatagenCatalogCardPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  if (Array.isArray(data.stands)) {
    const stands: DatagenStandItem[] = data.stands
      .filter(isRec)
      .map((s) => ({
        id: pickStr(s, "id") ?? "",
        name: pickStr(s, "name", "id") ?? "",
        enabled: asBool(s.enabled) ?? true,
        sapClient: pickStr(s, "sap_client", "sapClient"),
        baseUrl: pickStr(s, "base_url", "baseUrl"),
      }))
      .filter((s) => s.id.length > 0);
    return { mode: "stands", stands };
  }
  const envObj = isRec(data.environment) ? data.environment : undefined;
  const flagsObj = isRec(envObj?.flags) ? envObj.flags : isRec(data.flags) ? data.flags : undefined;
  const rawOps = firstArr(data, "operations");
  if (!flagsObj && rawOps.length === 0 && !envObj) return null;
  const flags: DatagenEnvFlagItem[] = flagsObj
    ? Object.entries(flagsObj)
        .filter(([, v]) => typeof v === "boolean")
        .map(([key, v]) => ({
          key,
          label:
            DATAGEN_ENV_FLAG_LABELS[key] ?? key.replaceAll("_ENABLED", "").replaceAll("_", " "),
          enabled: v === true,
        }))
    : [];
  const operations: DatagenCatalogOperationItem[] = rawOps
    .filter(isRec)
    .map((op) => ({
      id: pickStr(op, "id", "operation") ?? "",
      description: asStr(op.description),
      requiredFlag: asStr(op.requiredFlag),
      reversible: asBool(op.reversible),
    }))
    .filter((op) => op.id.length > 0);
  const rawScenarios = firstArr(data, "scenarios").filter(isRec);
  if (rawScenarios.length > 0) {
    rememberDatagenScenarios(
      rawScenarios.map((s) => ({
        scenarioId: pickStr(s, "scenarioId", "id"),
        title: pickStr(s, "title", "scenarioName", "name"),
      })),
    );
  }
  const rawDdicExtensions = firstArr(data, "ddicExtensions");
  return {
    mode: "catalog",
    standId: inferDatagenStandId(data, args),
    isolated: asBool(envObj?.isolated),
    includeOps: asBool(args?.includeOps),
    scenariosCount: rawScenarios.length > 0 ? rawScenarios.length : undefined,
    ddicExtensionsCount: rawDdicExtensions.length > 0 ? rawDdicExtensions.length : undefined,
    flags,
    operations,
  };
}

export function parseDatagenScenariosCardPayload(
  tr: McpAppCallToolResult | undefined,
  toolInput?: unknown,
): DatagenScenariosCardPayload | null {
  const data = extractSapToolResultRecord(tr);
  if (!data) return null;
  const args = unwrapSapToolInputRecord(toolInput);
  const standId = inferDatagenStandId(data, args);
  const safeStandId = standId && !isDatagenPrdStandId(standId) ? standId : undefined;
  if (Array.isArray(data.scenarios)) {
    const scenarios: DatagenScenarioItem[] = data.scenarios
      .filter(isRec)
      .map((s) => {
        const scenarioId = pickStr(s, "scenarioId", "id") ?? "";
        const params = new URLSearchParams();
        if (safeStandId) params.set("stand", safeStandId);
        params.set("launch", "1");
        return {
          scenarioId,
          version: asNum(s.version) ?? 1,
          title: pickStr(s, "title", "scenarioName", "scenarioId") ?? scenarioId,
          domain: asStr(s.domain),
          ownerTeam: asStr(s.ownerTeam),
          description: pickStr(s, "description", "scenarioDescription"),
          variantsCount: asNum(s.variantsCount),
          linkedTasksCount: asNum(s.linkedTasksCount),
          webUrl: `${DEFAULT_DATAGEN_WEB_BASE_URL}/scenarios/${encodeURIComponent(scenarioId)}?${params.toString()}`,
        };
      })
      .filter((s) => s.scenarioId.length > 0);
    rememberDatagenScenarios(scenarios);
    return { mode: "scenarios", standId, scenarios };
  }
  if (Array.isArray(data.items) || asStr(data.kind)) {
    const items: DatagenDiscoverItem[] = firstArr(data, "items")
      .filter(isRec)
      .map((it) => ({
        key: pickStr(it, "key", "id", "code") ?? "",
        label: pickStr(it, "label", "name", "description"),
        plant: asStr(it.plant),
        storage: asStr(it.storage),
        status: asStr(it.status),
      }))
      .filter((it) => it.key.length > 0);
    return {
      mode: "discover",
      standId,
      kind: pickStr(data, "kind") ?? pickStr(args, "kind") ?? "items",
      items,
    };
  }
  return null;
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
  "datagen-run": parseDatagenRunCardPayload,
  "datagen-inspect": parseDatagenInspectCardPayload,
  "datagen-cleanup": parseDatagenCleanupCardPayload,
  "datagen-catalog": parseDatagenCatalogCardPayload,
  "datagen-scenarios": parseDatagenScenariosCardPayload,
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
