import type {
  SapDataExplorerColumnPrefs,
  SapDataExplorerMetricDraft,
  SapDatasetAggregateMetric,
  SapDatasetColumnSchema,
  SapDatasetExportResult,
  SapDatasetFilter,
  SapDatasetFilterOp,
  SapDatasetIndexCoverage,
  SapDatasetMetadata,
  SapDatasetQueryPlan,
} from "./types";

const COLUMN_PREFS_STORAGE_PREFIX = "sap-ade:dataset-cols:v1:";
const SAP_DATS_RE = /^(\d{4})(\d{2})(\d{2})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RU_DATE_RE = /^(\d{2})\.(\d{2})\.(\d{4})$/;

const NUMERIC_SAP_TYPES = new Set([
  "INT1",
  "INT2",
  "INT4",
  "INT8",
  "DEC",
  "CURR",
  "QUAN",
  "FLTP",
  "DF16_DEC",
  "DF34_DEC",
]);

const CODE_SAP_TYPES = new Set(["NUMC", "DATS", "TIMS", "CLNT", "LANG", "UNIT", "CUKY"]);

export function resolveColumnLabel(column: SapDatasetColumnSchema): string {
  const label = column.label?.trim();
  if (label) return label;
  const description = column.description?.trim();
  if (description) return description;
  return column.name;
}

export function formatColumnSapType(column: SapDatasetColumnSchema): string {
  const sapType = column.sapType?.trim().toUpperCase();
  if (!sapType) return column.sqliteType || "TEXT";
  if (column.length > 0 && sapType !== "DATS" && sapType !== "TIMS") {
    return `${sapType}(${column.length})`;
  }
  return sapType;
}

export function isDatsColumn(column: SapDatasetColumnSchema | undefined): boolean {
  return column?.sapType?.trim().toUpperCase() === "DATS";
}

export function isNumericColumn(column: SapDatasetColumnSchema | undefined): boolean {
  if (!column) return false;
  const sapType = column.sapType?.trim().toUpperCase() ?? "";
  if (NUMERIC_SAP_TYPES.has(sapType)) return true;
  if (sapType === "CHAR" || sapType === "NUMC" || sapType === "DATS" || sapType === "TIMS") {
    return false;
  }
  return column.sqliteType === "INTEGER" || column.sqliteType === "REAL";
}

export function isMonospaceColumn(column: SapDatasetColumnSchema | undefined): boolean {
  if (!column) return false;
  if (column.key || isNumericColumn(column)) return true;
  const sapType = column.sapType?.trim().toUpperCase() ?? "";
  if (CODE_SAP_TYPES.has(sapType)) return true;
  // Short uppercase SAP code fields (e.g. WERKS, MTART, MATKL, VKORG, MEINS) read best in mono.
  return sapType === "CHAR" && column.length > 0 && column.length <= 18;
}

export function formatSapDatsValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "00000000") return "";
  const sapMatch = SAP_DATS_RE.exec(trimmed);
  if (sapMatch) {
    return `${sapMatch[3]}.${sapMatch[2]}.${sapMatch[1]}`;
  }
  const isoMatch = ISO_DATE_RE.exec(trimmed);
  if (isoMatch) {
    return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`;
  }
  return trimmed;
}

export function normalizeDatsToInputIso(raw: string | number | boolean | undefined): string {
  if (raw === undefined || raw === null) return "";
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "00000000") return "";
  const isoMatch = ISO_DATE_RE.exec(trimmed);
  if (isoMatch) return trimmed;
  const sapMatch = SAP_DATS_RE.exec(trimmed);
  if (sapMatch) return `${sapMatch[1]}-${sapMatch[2]}-${sapMatch[3]}`;
  const ruMatch = RU_DATE_RE.exec(trimmed);
  if (ruMatch) return `${ruMatch[3]}-${ruMatch[2]}-${ruMatch[1]}`;
  return trimmed;
}

export function normalizeDateInputToSapDats(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const sapMatch = SAP_DATS_RE.exec(trimmed);
  if (sapMatch) return trimmed;
  const isoMatch = ISO_DATE_RE.exec(trimmed);
  if (isoMatch) return `${isoMatch[1]}${isoMatch[2]}${isoMatch[3]}`;
  const ruMatch = RU_DATE_RE.exec(trimmed);
  if (ruMatch) return `${ruMatch[3]}${ruMatch[2]}${ruMatch[1]}`;
  return trimmed;
}

export function formatGroupedInteger(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(value));
  return `${sign}${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0")}`;
}

export function formatGroupedNumber(value: number, fractionDigits?: number | undefined): string {
  if (!Number.isFinite(value)) return String(value);
  const fixed =
    fractionDigits !== undefined
      ? value.toFixed(fractionDigits)
      : Number.isInteger(value)
        ? String(value)
        : Number(value.toFixed(4)).toString();
  const [intPart = "0", decPart] = fixed.split(".");
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = sign ? intPart.slice(1) : intPart;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return decPart !== undefined ? `${sign}${grouped}.${decPart}` : `${sign}${grouped}`;
}

export function formatCellValue(
  value: unknown,
  column?: SapDatasetColumnSchema | undefined,
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "X" : "";
  if (typeof value === "number") {
    const sapType = column?.sapType?.trim().toUpperCase() ?? "";
    const decimals = sapType === "CURR" || sapType === "QUAN" || sapType === "DEC" ? 2 : undefined;
    return formatGroupedNumber(value, decimals);
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (isDatsColumn(column)) {
    return formatSapDatsValue(text);
  }
  return text;
}

export function isCellValueEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "" || value.trim() === "00000000";
  return false;
}

export function normalizeCanonicalDatasetEnv(raw: string | null | undefined): {
  readonly label: string;
  readonly tone: "dev" | "test" | "prd" | "neutral";
  readonly readOnlyData: boolean;
} {
  const upper = (raw ?? "").trim().toUpperCase();
  if (upper === "DEV-D" || upper === "DEV_DATA" || upper === "DEV-DATA") {
    return { label: "DEV-D", tone: "dev", readOnlyData: true };
  }
  if (upper === "DEV") {
    return { label: "DEV", tone: "dev", readOnlyData: false };
  }
  if (upper === "TEST") {
    return { label: "TEST", tone: "test", readOnlyData: false };
  }
  if (upper === "PRD" || upper === "PROD") {
    return { label: "PRD", tone: "prd", readOnlyData: false };
  }
  return { label: upper || "SAP", tone: "neutral", readOnlyData: false };
}

export function readDatasetColumnPrefs(datasetId: string): SapDataExplorerColumnPrefs | null {
  if (!datasetId || typeof globalThis.localStorage === "undefined") return null;
  try {
    const raw = globalThis.localStorage.getItem(`${COLUMN_PREFS_STORAGE_PREFIX}${datasetId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const orderedCols = Array.isArray(record.orderedCols)
      ? record.orderedCols.filter((item): item is string => typeof item === "string" && item !== "")
      : [];
    const hiddenCols = Array.isArray(record.hiddenCols)
      ? record.hiddenCols.filter((item): item is string => typeof item === "string" && item !== "")
      : [];
    return { orderedCols, hiddenCols };
  } catch {
    return null;
  }
}

export function writeDatasetColumnPrefs(
  datasetId: string,
  prefs: SapDataExplorerColumnPrefs,
): void {
  if (!datasetId || typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(
      `${COLUMN_PREFS_STORAGE_PREFIX}${datasetId}`,
      JSON.stringify({
        orderedCols: [...prefs.orderedCols],
        hiddenCols: [...prefs.hiddenCols],
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function clearDatasetColumnPrefs(datasetId: string): void {
  if (!datasetId || typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.removeItem(`${COLUMN_PREFS_STORAGE_PREFIX}${datasetId}`);
  } catch {
    // Ignore storage errors.
  }
}

export function defaultColumnPrefs(
  columns: readonly SapDatasetColumnSchema[],
): SapDataExplorerColumnPrefs {
  const orderedCols = columns.map((col) => col.name);
  // Hide MANDT by default when other columns exist, keeping all domain fields visible.
  const hiddenCols =
    columns.length > 1
      ? columns.filter((col) => col.name.toUpperCase() === "MANDT").map((col) => col.name)
      : [];
  return { orderedCols, hiddenCols };
}

export function reconcileColumnPrefs(
  columns: readonly SapDatasetColumnSchema[],
  prefs: SapDataExplorerColumnPrefs | null,
): SapDataExplorerColumnPrefs {
  if (columns.length === 0) return { orderedCols: [], hiddenCols: [] };
  const validNames = new Set(columns.map((col) => col.name));
  const base = prefs ?? defaultColumnPrefs(columns);

  const orderedSet = new Set<string>();
  const orderedCols: string[] = [];
  for (const name of base.orderedCols) {
    if (validNames.has(name) && !orderedSet.has(name)) {
      orderedSet.add(name);
      orderedCols.push(name);
    }
  }
  for (const col of columns) {
    if (!orderedSet.has(col.name)) {
      orderedSet.add(col.name);
      orderedCols.push(col.name);
    }
  }

  const hiddenSet = new Set(base.hiddenCols.filter((name) => validNames.has(name)));
  // Enforce invariant: at least 1 visible column.
  if (hiddenSet.size >= orderedCols.length && orderedCols[0]) {
    hiddenSet.delete(orderedCols[0]);
  }

  return {
    orderedCols,
    hiddenCols: orderedCols.filter((name) => hiddenSet.has(name)),
  };
}

export function applyColumnPrefs(
  columns: readonly SapDatasetColumnSchema[],
  prefs: SapDataExplorerColumnPrefs | null,
): {
  readonly orderedColumns: readonly SapDatasetColumnSchema[];
  readonly visibleColumns: readonly SapDatasetColumnSchema[];
  readonly hiddenSet: ReadonlySet<string>;
} {
  const reconciled = reconcileColumnPrefs(columns, prefs);
  const byName = new Map(columns.map((col) => [col.name, col]));
  const orderedColumns = reconciled.orderedCols
    .map((name) => byName.get(name))
    .filter((col): col is SapDatasetColumnSchema => col !== undefined);
  const hiddenSet = new Set(reconciled.hiddenCols);
  const visibleColumns = orderedColumns.filter((col) => !hiddenSet.has(col.name));
  return {
    orderedColumns,
    visibleColumns:
      visibleColumns.length > 0
        ? visibleColumns
        : orderedColumns.slice(0, Math.min(1, orderedColumns.length)),
    hiddenSet,
  };
}

export function reorderColumnList(
  orderedCols: readonly string[],
  fromCol: string,
  toCol: string,
  position: "before" | "after" = "before",
): readonly string[] {
  if (fromCol === toCol) return orderedCols;
  const fromIdx = orderedCols.indexOf(fromCol);
  const toIdx = orderedCols.indexOf(toCol);
  if (fromIdx === -1 || toIdx === -1) return orderedCols;
  const next = orderedCols.filter((name) => name !== fromCol);
  const targetIdx = next.indexOf(toCol);
  if (targetIdx === -1) return orderedCols;
  const insertAt = position === "after" ? targetIdx + 1 : targetIdx;
  next.splice(insertAt, 0, fromCol);
  return next;
}

export function findEmptyColumnNames(
  columns: readonly SapDatasetColumnSchema[],
  rows: readonly Readonly<Record<string, unknown>>[],
): readonly string[] {
  if (rows.length === 0) return [];
  return columns
    .filter((col) => rows.every((row) => isCellValueEmpty(row[col.name])))
    .map((col) => col.name);
}

export function formatFilterOperatorSymbol(op: SapDatasetFilterOp): string {
  switch (op) {
    case "eq":
      return "=";
    case "neq":
      return "≠";
    case "contains":
      return "содержит";
    case "starts_with":
      return "начинается с";
    case "ends_with":
      return "заканчивается на";
    case "gt":
      return ">";
    case "gte":
      return "≥";
    case "lt":
      return "<";
    case "lte":
      return "≤";
    case "in":
      return "in";
    case "not_in":
      return "not in";
    case "between":
      return "между";
    case "is_empty":
    case "is_null":
      return "пусто";
    case "is_not_empty":
    case "not_null":
      return "не пусто";
  }
}

export function formatFilterChipParts(
  filter: SapDatasetFilter,
  column?: SapDatasetColumnSchema | undefined,
): {
  readonly columnLabel: string;
  readonly operatorLabel: string;
  readonly valueLabel: string;
} {
  const columnLabel = column ? resolveColumnLabel(column) : filter.field;
  const operatorLabel = formatFilterOperatorSymbol(filter.op);
  const formatVal = (val: unknown) =>
    isDatsColumn(column) ? formatSapDatsValue(String(val ?? "")) : String(val ?? "");

  if (
    filter.op === "is_empty" ||
    filter.op === "is_null" ||
    filter.op === "is_not_empty" ||
    filter.op === "not_null"
  ) {
    return { columnLabel, operatorLabel, valueLabel: "" };
  }
  if (filter.op === "between") {
    const from = formatVal(filter.value);
    const to = formatVal(filter.valueTo);
    return { columnLabel, operatorLabel, valueLabel: `${from} – ${to}` };
  }
  if (filter.op === "in" || filter.op === "not_in") {
    const vals = (filter.values ?? []).map((v) => formatVal(v));
    const preview =
      vals.length <= 2 ? vals.join(", ") : `${vals.slice(0, 2).join(", ")} +${vals.length - 2}`;
    return { columnLabel, operatorLabel, valueLabel: preview };
  }
  return { columnLabel, operatorLabel, valueLabel: formatVal(filter.value) };
}

export function upsertColumnFilter(
  filters: readonly SapDatasetFilter[],
  nextFilter: SapDatasetFilter | null,
  field: string,
): readonly SapDatasetFilter[] {
  const remaining = filters.filter((item) => item.field !== field);
  if (!nextFilter) return remaining;
  return [...remaining, nextFilter];
}

export function buildPlanTableNames(
  meta: SapDatasetMetadata | null,
  fallbackTable?: string | undefined,
): readonly string[] {
  const planNodes = meta?.queryPlan?.nodes;
  if (planNodes && planNodes.length > 0) {
    return planNodes.map((node) => node.table.trim().toUpperCase()).filter(Boolean);
  }
  const sources = meta?.sources;
  if (sources && sources.length > 0) {
    return sources.map((source) => source.table.trim().toUpperCase()).filter(Boolean);
  }
  const table = (meta?.tableName ?? fallbackTable ?? "").trim().toUpperCase();
  return table ? [table] : [];
}

export function formatIndexBadgeLabel(coverage: SapDatasetIndexCoverage | null | undefined): {
  readonly label: string;
  readonly tone: "success" | "warning" | "neutral";
} | null {
  if (!coverage) return null;
  if (coverage.matchedIndex) {
    const idx = coverage.matchedIndex;
    const base = idx.dbIndex || idx.name;
    const label = idx.primary ? `${base} PRIMARY` : base;
    return {
      label,
      tone: coverage.status === "partial_index" ? "warning" : "success",
    };
  }
  if (coverage.status === "full_table_scan") {
    return { label: "FULL SCAN", tone: "warning" };
  }
  return null;
}

export function buildPlanSql(
  plan: SapDatasetQueryPlan | null | undefined,
  meta: SapDatasetMetadata | null,
): string {
  const explicit = plan?.generatedSql?.trim();
  if (explicit) return explicit;
  const nodes = plan?.nodes ?? [];
  if (nodes.length === 0) {
    const table = meta?.tableName || "DATASET";
    const cols =
      meta && meta.schema.length > 0
        ? meta.schema
            .slice(0, 10)
            .map((c) => c.name)
            .join(", ")
        : "*";
    return `SELECT ${cols}\nFROM   ${table};`;
  }
  const primary = nodes[0]!;
  const primaryAlias = primary.alias?.trim();
  const cols =
    meta && meta.schema.length > 0
      ? meta.schema
          .slice(0, 12)
          .map((c) => c.name)
          .join(", ")
      : "*";
  const lines: string[] = [
    `SELECT ${cols}`,
    `FROM   ${primary.table}${primaryAlias ? ` AS ${primaryAlias}` : ""}`,
  ];
  const joins = plan?.joins ?? [];
  const nodeByAlias = new Map(nodes.map((n) => [n.alias || n.table, n]));
  for (const join of joins) {
    const rightNode = nodeByAlias.get(join.rightAlias);
    const rightTable = rightNode?.table ?? join.rightAlias;
    const rightAlias = rightNode?.alias ? ` AS ${rightNode.alias}` : "";
    const joinKw = `${join.type.toUpperCase()} JOIN`;
    const onClause =
      join.keys && join.keys.length > 0
        ? ` ON ${join.keys.map((k) => `${join.leftAlias}.${k.leftColumn} = ${join.rightAlias}.${k.rightColumn}`).join(" AND ")}`
        : "";
    lines.push(`${joinKw} ${rightTable}${rightAlias}${onClause}`);
  }
  if (plan?.where && plan.where.length > 0) {
    lines.push(`WHERE  ${plan.where.join("\n  AND  ")}`);
  }
  if (plan?.groupBy && plan.groupBy.length > 0) {
    lines.push(`GROUP BY ${plan.groupBy.join(", ")}`);
  }
  if (plan?.having && plan.having.length > 0) {
    lines.push(`HAVING ${plan.having.join(" AND ")}`);
  }
  if (plan?.orderBy && plan.orderBy.length > 0) {
    lines.push(`ORDER BY ${plan.orderBy.join(", ")}`);
  }
  return `${lines.join("\n")};`;
}

export function sanitizeMetricAlias(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "metric").slice(0, 64);
}

export function metricDraftToWire(draft: SapDataExplorerMetricDraft): SapDatasetAggregateMetric {
  if (draft.op === "count") {
    return {
      op: "count",
      alias: sanitizeMetricAlias(draft.alias || "count_all"),
    };
  }
  const field = draft.field?.trim() || "";
  const defaultAlias = sanitizeMetricAlias(`${draft.op}_${field || "val"}`);
  return {
    op: draft.op,
    ...(field ? { field } : {}),
    alias: sanitizeMetricAlias(draft.alias || defaultAlias),
  };
}

export function formatMetricOpBadge(op: SapDatasetAggregateMetric["op"]): string {
  switch (op) {
    case "count":
      return "COUNT(*)";
    case "count_distinct":
      return "COUNT DISTINCT";
    case "sum":
      return "SUM";
    case "avg":
      return "AVG";
    case "min":
      return "MIN";
    case "max":
      return "MAX";
  }
}

export function formatMetricColumnHeader(
  metric: SapDataExplorerMetricDraft,
  columnMap: ReadonlyMap<string, SapDatasetColumnSchema>,
): string {
  if (metric.op === "count") return "COUNT(*)";
  const col = metric.field ? columnMap.get(metric.field) : undefined;
  const shortName = col ? resolveColumnLabel(col) : (metric.field ?? "");
  switch (metric.op) {
    case "sum":
      return `SUM ${shortName}`;
    case "avg":
      return `AVG ${shortName}`;
    case "min":
      return `MIN ${shortName}`;
    case "max":
      return `MAX ${shortName}`;
    case "count_distinct":
      return `Уник. ${shortName}`;
  }
}

export function triggerExportDownload(result: SapDatasetExportResult): boolean {
  if (typeof globalThis.document === "undefined" || typeof globalThis.atob !== "function") {
    return false;
  }
  try {
    const binary = globalThis.atob(result.contentBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: result.mimeType || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const anchor = globalThis.document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename || `dataset.${result.format}`;
    anchor.style.display = "none";
    globalThis.document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}
