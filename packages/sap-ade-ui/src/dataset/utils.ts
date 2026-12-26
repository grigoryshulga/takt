import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapRpcMethodMap } from "../core/sapRpcTypes";
import type {
  SapDataExplorerColumnPrefs,
  SapDatasetColumnSchema,
  SapDatasetExportResult,
  SapDatasetFilter,
  SapDatasetFilterOp,
  SapDatasetIndexCoverage,
  SapDatasetMetadata,
  SapDatasetQueryPlan,
} from "./types";

const PREFS_KEY = "sap-ade:dataset-cols:v1:";
const NUM_SAP = new Set([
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
const CODE_SAP = new Set(["NUMC", "DATS", "TIMS", "CLNT", "LANG", "UNIT", "CUKY"]);
const OP_SYM: Readonly<Record<SapDatasetFilterOp, string>> = {
  eq: "=",
  neq: "≠",
  contains: "содержит",
  starts_with: "начинается с",
  ends_with: "заканчивается на",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "in",
  not_in: "not in",
  between: "между",
  is_empty: "пусто",
  is_null: "пусто",
  is_not_empty: "не пусто",
  not_null: "не пусто",
};
const ENV_MAP = {
  "DEV-D": { label: "DEV-D", tone: "dev", readOnlyData: true },
  DEV_DATA: { label: "DEV-D", tone: "dev", readOnlyData: true },
  "DEV-DATA": { label: "DEV-D", tone: "dev", readOnlyData: true },
  DEV: { label: "DEV", tone: "dev", readOnlyData: false },
  TEST: { label: "TEST", tone: "test", readOnlyData: false },
  PRD: { label: "PRD", tone: "prd", readOnlyData: false },
  PROD: { label: "PRD", tone: "prd", readOnlyData: false },
} as const;

type DatasetMethod =
  | "sap.dataset.meta"
  | "sap.dataset.page"
  | "sap.dataset.aggregate"
  | "sap.dataset.distinct";

export function useDatasetRpc<M extends DatasetMethod>(
  client: SapApiClient,
  method: M,
  params: SapRpcMethodMap[M]["input"],
  opts: {
    readonly enabled: boolean;
    readonly key: string;
    readonly fallbackError: string;
    readonly initialData?: SapRpcMethodMap[M]["output"] | null | undefined;
    readonly initialMatch?: boolean | undefined;
    readonly debounceMs?: number | undefined;
  },
) {
  const [st, setSt] = useState<{
    key: string;
    data: SapRpcMethodMap[M]["output"] | null;
    error: string | null;
  }>(() => ({
    key: opts.initialMatch ? opts.key : "",
    data: opts.initialData ?? null,
    error: null,
  }));
  const seqRef = useRef(0);
  const paramsJson = JSON.stringify(params);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- executes abortable sap.dataset.* RPC when request key changes
  useEffect(() => {
    if (!opts.enabled || !opts.key) return;
    const ctrl = new AbortController();
    const seq = (seqRef.current += 1);
    const payload = JSON.parse(paramsJson) as SapRpcMethodMap[M]["input"];
    const run = () => {
      void client.request(method, payload, { signal: ctrl.signal }).then(
        (res) =>
          !ctrl.signal.aborted &&
          seqRef.current === seq &&
          setSt({ key: opts.key, data: res, error: null }),
        (e: unknown) =>
          !ctrl.signal.aborted &&
          seqRef.current === seq &&
          setSt((p) => ({
            ...p,
            key: opts.key,
            error: e instanceof Error && e.message ? e.message : opts.fallbackError,
          })),
      );
    };
    if (!opts.debounceMs) {
      run();
      return () => ctrl.abort();
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- debounces live dataset RPC search input in browser renderer
    const t = globalThis.setTimeout(run, opts.debounceMs);
    return () => {
      globalThis.clearTimeout(t);
      ctrl.abort();
    };
  }, [client, method, opts.debounceMs, opts.enabled, opts.fallbackError, opts.key, paramsJson]);
  return {
    data: st.data,
    error: st.key === opts.key ? st.error : null,
    loading: opts.enabled && Boolean(opts.key) && st.key !== opts.key,
  };
}

export const resolveColumnLabel = (c: SapDatasetColumnSchema) =>
  c.label?.trim() || c.description?.trim() || c.name;
export const isDatsColumn = (c: SapDatasetColumnSchema | undefined) =>
  c?.sapType?.trim().toUpperCase() === "DATS";
export const isNumericColumn = (c: SapDatasetColumnSchema | undefined) =>
  Boolean(
    c &&
    (NUM_SAP.has(c.sapType?.trim().toUpperCase() ?? "") ||
      (!/^(CHAR|NUMC|DATS|TIMS)$/i.test(c.sapType?.trim() ?? "") &&
        (c.sqliteType === "INTEGER" || c.sqliteType === "REAL"))),
  );
export const isMonospaceColumn = (c: SapDatasetColumnSchema | undefined) =>
  Boolean(
    c &&
    (c.key ||
      isNumericColumn(c) ||
      CODE_SAP.has(c.sapType?.trim().toUpperCase() ?? "") ||
      (c.sapType?.trim().toUpperCase() === "CHAR" && c.length > 0 && c.length <= 18)),
  );

function convertDats(
  raw: string | number | boolean | undefined,
  fmt: "ru" | "iso" | "sap",
): string {
  const s = raw == null ? "" : String(raw).trim();
  if (!s || (fmt !== "sap" && s === "00000000")) return "";
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s) ?? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const ru = m ? null : /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  const p = m ? [m[1]!, m[2]!, m[3]!] : ru ? [ru[3]!, ru[2]!, ru[1]!] : null;
  return !p
    ? s
    : fmt === "ru"
      ? `${p[2]}.${p[1]}.${p[0]}`
      : fmt === "iso"
        ? `${p[0]}-${p[1]}-${p[2]}`
        : `${p[0]}${p[1]}${p[2]}`;
}
export const formatSapDatsValue = (raw: string) => convertDats(raw, "ru");
export const normalizeDatsToInputIso = (raw: string | number | boolean | undefined) =>
  convertDats(raw, "iso");
export const normalizeDateInputToSapDats = (raw: string) => convertDats(raw, "sap");

export function formatGroupedNumber(v: number, digits?: number | undefined): string {
  if (!Number.isFinite(v)) return String(v);
  const fixed =
    digits !== undefined
      ? v.toFixed(digits)
      : Number.isInteger(v)
        ? String(v)
        : Number(v.toFixed(4)).toString();
  const [ip = "0", dp] = fixed.split(".");
  const sign = ip.startsWith("-") ? "-" : "";
  const g = (sign ? ip.slice(1) : ip).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return dp !== undefined ? `${sign}${g}.${dp}` : `${sign}${g}`;
}
export const formatGroupedInteger = (v: number) =>
  Number.isFinite(v) ? formatGroupedNumber(Math.trunc(v), 0) : String(v);

export function formatCellValue(v: unknown, col?: SapDatasetColumnSchema | undefined): string {
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "X" : "";
  if (typeof v === "number")
    return formatGroupedNumber(
      v,
      /^(CURR|QUAN|DEC)$/i.test(col?.sapType?.trim() ?? "") ? 2 : undefined,
    );
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return isDatsColumn(col) ? formatSapDatsValue(s) : s;
}
export const isCellValueEmpty = (v: unknown) =>
  v == null || (typeof v === "string" && (!v.trim() || v.trim() === "00000000"));

export function normalizeCanonicalDatasetEnv(raw: string | null | undefined): {
  readonly label: string;
  readonly tone: "dev" | "test" | "prd" | "neutral";
  readonly readOnlyData: boolean;
} {
  const u = (raw ?? "").trim().toUpperCase();
  return u in ENV_MAP
    ? ENV_MAP[u as keyof typeof ENV_MAP]
    : { label: u || "SAP", tone: "neutral", readOnlyData: false };
}

export function readDatasetColumnPrefs(id: string): SapDataExplorerColumnPrefs | null {
  if (!id || typeof globalThis.localStorage === "undefined") return null;
  try {
    const r = JSON.parse(globalThis.localStorage.getItem(`${PREFS_KEY}${id}`) || "null") as Record<
      string,
      unknown
    > | null;
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const s = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
    return { orderedCols: s(r.orderedCols), hiddenCols: s(r.hiddenCols) };
  } catch {
    return null;
  }
}
export function writeDatasetColumnPrefs(
  id: string,
  prefs: SapDataExplorerColumnPrefs | null,
): void {
  if (!id || typeof globalThis.localStorage === "undefined") return;
  try {
    if (prefs) globalThis.localStorage.setItem(`${PREFS_KEY}${id}`, JSON.stringify(prefs));
    else globalThis.localStorage.removeItem(`${PREFS_KEY}${id}`);
  } catch {
    /* ignore */
  }
}
export const clearDatasetColumnPrefs = (id: string) => writeDatasetColumnPrefs(id, null);

export function reconcileColumnPrefs(
  cols: readonly SapDatasetColumnSchema[],
  prefs: SapDataExplorerColumnPrefs | null,
): SapDataExplorerColumnPrefs {
  if (!cols.length) return { orderedCols: [], hiddenCols: [] };
  const valid = new Set(cols.map((c) => c.name));
  const base = prefs ?? {
    orderedCols: cols.map((c) => c.name),
    hiddenCols:
      cols.length > 1
        ? cols.filter((c) => c.name.toUpperCase() === "MANDT").map((c) => c.name)
        : [],
  };
  const orderedCols = [
    ...new Set([...base.orderedCols, ...cols.map((c) => c.name)].filter((n) => valid.has(n))),
  ];
  const hiddenSet = new Set(base.hiddenCols.filter((n) => valid.has(n)));
  if (hiddenSet.size >= orderedCols.length && orderedCols[0]) hiddenSet.delete(orderedCols[0]);
  return { orderedCols, hiddenCols: orderedCols.filter((n) => hiddenSet.has(n)) };
}
export function applyColumnPrefs(
  cols: readonly SapDatasetColumnSchema[],
  prefs: SapDataExplorerColumnPrefs | null,
) {
  const rec = reconcileColumnPrefs(cols, prefs);
  const byName = new Map(cols.map((c) => [c.name, c]));
  const orderedColumns = rec.orderedCols
    .map((n) => byName.get(n))
    .filter((c): c is SapDatasetColumnSchema => c !== undefined);
  const hiddenSet = new Set(rec.hiddenCols);
  const vis = orderedColumns.filter((c) => !hiddenSet.has(c.name));
  return {
    orderedColumns,
    visibleColumns: vis.length ? vis : orderedColumns.slice(0, 1),
    hiddenSet,
  };
}
export function reorderColumnList(
  cols: readonly string[],
  from: string,
  to: string,
  pos: "before" | "after" = "before",
): readonly string[] {
  if (from === to || !cols.includes(from) || !cols.includes(to)) return cols;
  const next = cols.filter((n) => n !== from);
  next.splice(next.indexOf(to) + (pos === "after" ? 1 : 0), 0, from);
  return next;
}
export const findEmptyColumnNames = (
  cols: readonly SapDatasetColumnSchema[],
  rows: readonly Readonly<Record<string, unknown>>[],
) =>
  rows.length
    ? cols.filter((c) => rows.every((r) => isCellValueEmpty(r[c.name]))).map((c) => c.name)
    : [];

export function formatFilterChipParts(
  f: SapDatasetFilter,
  col?: SapDatasetColumnSchema | undefined,
) {
  const columnLabel = col ? resolveColumnLabel(col) : f.field;
  const operatorLabel = OP_SYM[f.op];
  const fmt = (v: unknown) =>
    isDatsColumn(col) ? formatSapDatsValue(String(v ?? "")) : String(v ?? "");
  if (/^(is_empty|is_null|is_not_empty|not_null)$/.test(f.op))
    return { columnLabel, operatorLabel, valueLabel: "" };
  if (f.op === "between")
    return { columnLabel, operatorLabel, valueLabel: `${fmt(f.value)} – ${fmt(f.valueTo)}` };
  if (f.op === "in" || f.op === "not_in") {
    const vals = (f.values ?? []).map(fmt);
    return {
      columnLabel,
      operatorLabel,
      valueLabel:
        vals.length <= 2 ? vals.join(", ") : `${vals.slice(0, 2).join(", ")} +${vals.length - 2}`,
    };
  }
  return { columnLabel, operatorLabel, valueLabel: fmt(f.value) };
}
export const upsertColumnFilter = (
  filters: readonly SapDatasetFilter[],
  next: SapDatasetFilter | null,
  field: string,
) =>
  next
    ? [...filters.filter((f) => f.field !== field), next]
    : filters.filter((f) => f.field !== field);

export function buildPlanTableNames(
  meta: SapDatasetMetadata | null,
  fb?: string | undefined,
): readonly string[] {
  const list = meta?.queryPlan?.nodes?.length
    ? meta.queryPlan.nodes
    : meta?.sources?.length
      ? meta.sources
      : null;
  return list
    ? list.map((x) => x.table.trim().toUpperCase()).filter(Boolean)
    : (meta?.tableName ?? fb ?? "").trim()
      ? [(meta?.tableName ?? fb ?? "").trim().toUpperCase()]
      : [];
}
export function formatIndexBadgeLabel(cov: SapDatasetIndexCoverage | null | undefined) {
  if (!cov) return null;
  if (cov.matchedIndex) {
    const m = cov.matchedIndex;
    return {
      label: m.primary ? `${m.dbIndex || m.name} PRIMARY` : m.dbIndex || m.name,
      tone: (cov.status === "partial_index" ? "warning" : "success") as "success" | "warning",
    };
  }
  return cov.status === "full_table_scan" ? { label: "FULL SCAN", tone: "warning" as const } : null;
}
export function buildPlanSql(
  plan: SapDatasetQueryPlan | null | undefined,
  meta: SapDatasetMetadata | null,
): string {
  if (plan?.generatedSql?.trim()) return plan.generatedSql.trim();
  const nodes = plan?.nodes ?? [];
  const cols = meta?.schema.length
    ? meta.schema
        .slice(0, nodes.length ? 12 : 10)
        .map((c) => c.name)
        .join(", ")
    : "*";
  if (!nodes.length) return `SELECT ${cols}\nFROM   ${meta?.tableName || "DATASET"};`;
  const first = nodes[0]!;
  const byAlias = new Map(nodes.map((n) => [n.alias || n.table, n]));
  const lines = [
    `SELECT ${cols}`,
    `FROM   ${first.table}${first.alias?.trim() ? ` AS ${first.alias.trim()}` : ""}`,
    ...(plan?.joins ?? []).map((j) => {
      const rn = byAlias.get(j.rightAlias);
      const on = j.keys?.length
        ? ` ON ${j.keys.map((k) => `${j.leftAlias}.${k.leftColumn} = ${j.rightAlias}.${k.rightColumn}`).join(" AND ")}`
        : "";
      return `${j.type.toUpperCase()} JOIN ${rn?.table ?? j.rightAlias}${rn?.alias ? ` AS ${rn.alias}` : ""}${on}`;
    }),
    ...(plan?.where?.length ? [`WHERE  ${plan.where.join("\n  AND  ")}`] : []),
    ...(plan?.groupBy?.length ? [`GROUP BY ${plan.groupBy.join(", ")}`] : []),
    ...(plan?.having?.length ? [`HAVING ${plan.having.join(" AND ")}`] : []),
    ...(plan?.orderBy?.length ? [`ORDER BY ${plan.orderBy.join(", ")}`] : []),
  ];
  return `${lines.join("\n")};`;
}
export function triggerExportDownload(res: SapDatasetExportResult): boolean {
  if (typeof globalThis.document === "undefined" || typeof globalThis.atob !== "function")
    return false;
  try {
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(globalThis.atob(res.contentBase64), (c) => c.charCodeAt(0))], {
        type: res.mimeType || "application/octet-stream",
      }),
    );
    const a = Object.assign(globalThis.document.createElement("a"), {
      href: url,
      download: res.filename || `dataset.${res.format}`,
    });
    globalThis.document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}
