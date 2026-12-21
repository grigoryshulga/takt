/* oxlint-disable t3code/no-untranslated-copy -- SAP MCP App titles and JSON-RPC protocol error messages are fixed technical identifiers outside T3Code's i18n catalog */
import { mcpAppStyleVariables, type McpAppDownload } from "@t3tools/client-runtime/mcp-apps";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

export const SAP_ADE_MCP_APP_URI_PREFIX = "ui://sap-ade/" as const;
export const SAP_MCP_APP_MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const SAP_MCP_APP_MAX_DOWNLOAD_MESSAGE_BYTES = 36 * 1024 * 1024;
export const SAP_MCP_APP_EXPORT_GRACE_MS = 30_000;

const MAX_DOWNLOAD_FILE_NAME_LENGTH = 200;
const MAX_BASE64_LENGTH = Math.ceil(SAP_MCP_APP_MAX_DOWNLOAD_BYTES / 3) * 4 + 16;

export type SapMcpAppKind =
  | "data-explorer"
  | "benchmark"
  | "table-preview"
  | "transport-status"
  | "publish-batch"
  | "atc-report"
  | "abap-unit"
  | "st22-dump"
  | "sap-pr-card"
  | "generic";

export interface SapMcpAppMetadata {
  readonly resourceUri: string;
  readonly title: string;
  readonly kind: SapMcpAppKind;
}

const SAP_MCP_APP_CATALOG: Readonly<
  Record<string, { readonly title: string; readonly kind: SapMcpAppKind }>
> = Object.freeze({
  "ui://sap-ade/data-explorer": {
    title: "SAP Data Explorer",
    kind: "data-explorer",
  },
  "ui://sap-ade/benchmark": {
    title: "SAP Query Benchmark",
    kind: "benchmark",
  },
  "ui://sap-ade/table-preview": {
    title: "SAP Table Preview",
    kind: "table-preview",
  },
  "ui://sap-ade/transport-status": {
    title: "SAP Transport Status",
    kind: "transport-status",
  },
  "ui://sap-ade/publish-batch": {
    title: "SAP Publish Batch",
    kind: "publish-batch",
  },
  "ui://sap-ade/atc-report": {
    title: "SAP ATC Report",
    kind: "atc-report",
  },
  "ui://sap-ade/abap-unit": {
    title: "ABAP Unit",
    kind: "abap-unit",
  },
  "ui://sap-ade/st22-dump": {
    title: "ST22 Dump",
    kind: "st22-dump",
  },
  "ui://sap-ade/sap-pr-card": {
    title: "SAP Pull Request",
    kind: "sap-pr-card",
  },
});

export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;
export const SAP_ABAP_UNIT_RESOURCE_URI = "ui://sap-ade/abap-unit" as const;
export const SAP_ST22_DUMP_RESOURCE_URI = "ui://sap-ade/st22-dump" as const;

function hasSapResourceUri(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
  expectedUri: string,
): boolean {
  if (typeof app?.resourceUri !== "string") return false;
  const normalized = app.resourceUri.split(/[?#]/, 1)[0] ?? app.resourceUri;
  return normalized === expectedUri;
}

export function isSapPrCardMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_PR_CARD_RESOURCE_URI);
}

export function isSapAbapUnitMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_ABAP_UNIT_RESOURCE_URI);
}

export function isSapSt22DumpMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_ST22_DUMP_RESOURCE_URI);
}

export const SAP_APP_ONLY_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "sap_ui_dataset_page",
  "sap_ui_dataset_aggregate",
  "sap_ui_dataset_export",
  "sap_ui_benchmark_rerun",
]);

export const SAP_MCP_APP_XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

export const SAP_MCP_APP_SAFE_EXPORT_MIME_TYPES: ReadonlySet<string> = new Set([
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "text/plain",
  SAP_MCP_APP_XLSX_MIME_TYPE,
]);

export function isSapAdeMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return (
    typeof app?.resourceUri === "string" && app.resourceUri.startsWith(SAP_ADE_MCP_APP_URI_PREFIX)
  );
}

export function isSapAppOnlyReadOnlyTool(toolName: string): boolean {
  return SAP_APP_ONLY_READ_ONLY_TOOLS.has(toolName);
}

export function getSapMcpAppMetadata(
  app: Pick<McpAppReference, "resourceUri" | "server">,
): SapMcpAppMetadata {
  const normalizedUri = app.resourceUri.split(/[?#]/, 1)[0] ?? app.resourceUri;
  const known = SAP_MCP_APP_CATALOG[normalizedUri];
  if (known !== undefined) {
    return {
      resourceUri: app.resourceUri,
      title: known.title,
      kind: known.kind,
    };
  }
  return {
    resourceUri: app.resourceUri,
    title: app.server.trim() || "SAP ADE",
    kind: "generic",
  };
}

const SAP_STYLE_FALLBACKS: Readonly<Record<"light" | "dark", Readonly<Record<string, string>>>> =
  Object.freeze({
    light: {
      "--color-background-primary": "#ffffff",
      "--color-background-secondary": "#f7f7f8",
      "--color-background-tertiary": "#efefef",
      "--color-background-inverse": "#18181b",
      "--color-background-info": "#eff6ff",
      "--color-background-success": "#ecfdf5",
      "--color-background-warning": "#fffbeb",
      "--color-background-danger": "#fef2f2",
      "--color-text-primary": "#18181b",
      "--color-text-secondary": "#52525b",
      "--color-text-tertiary": "#71717a",
      "--color-text-inverse": "#ffffff",
      "--color-text-info": "#1d4ed8",
      "--color-text-success": "#15803d",
      "--color-text-warning": "#b45309",
      "--color-text-danger": "#b91c1c",
      "--color-border-primary": "#d4d4d8",
      "--color-border-secondary": "#c4c4ca",
      "--color-border-danger": "#dc2626",
      "--color-ring-primary": "#2563eb",
      "--border-radius-md": "0.5rem",
      "--font-sans": 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "--font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
    dark: {
      "--color-background-primary": "#111113",
      "--color-background-secondary": "#18181b",
      "--color-background-tertiary": "#232327",
      "--color-background-inverse": "#f4f4f5",
      "--color-background-info": "#172554",
      "--color-background-success": "#052e16",
      "--color-background-warning": "#451a03",
      "--color-background-danger": "#450a0a",
      "--color-text-primary": "#f4f4f5",
      "--color-text-secondary": "#a1a1aa",
      "--color-text-tertiary": "#71717a",
      "--color-text-inverse": "#111113",
      "--color-text-info": "#60a5fa",
      "--color-text-success": "#4ade80",
      "--color-text-warning": "#fbbf24",
      "--color-text-danger": "#f87171",
      "--color-border-primary": "#2e2e34",
      "--color-border-secondary": "#383840",
      "--color-border-danger": "#ef4444",
      "--color-ring-primary": "#60a5fa",
      "--border-radius-md": "0.5rem",
      "--font-sans": 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "--font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
  });

export function buildSapMcpAppStyleVariables(theme: HtmlRenderTheme): Record<string, string> {
  const base = mcpAppStyleVariables(theme.variables);
  const fallbacks = SAP_STYLE_FALLBACKS[theme.appearance];
  const merged: Record<string, string> = {
    ...fallbacks,
    ...base,
  };
  const successSurface = theme.variables["--success-surface"] ?? theme.variables["--success"];
  if (!base["--color-background-success"] && successSurface && successSurface.trim() !== "") {
    merged["--color-background-success"] = successSurface;
  }
  const infoSurface = theme.variables["--info-surface"] ?? theme.variables["--info"];
  if (!base["--color-background-info"] && infoSurface && infoSurface.trim() !== "") {
    merged["--color-background-info"] = infoSurface;
  }
  merged["--sap-host-app-padding"] = "0px";
  merged["--sap-host-card-border"] = "0";
  merged["--sap-host-card-radius"] = "0px";
  merged["--sap-host-chrome"] = "1";
  return merged;
}

export function normalizeMimeType(mimeType: string | undefined): string {
  if (typeof mimeType !== "string") return "";
  return mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isSafeSapExportMimeType(mimeType: string | undefined): boolean {
  return SAP_MCP_APP_SAFE_EXPORT_MIME_TYPES.has(normalizeMimeType(mimeType));
}

export function canAutoSaveSapDownload(
  files: ReadonlyArray<Pick<McpAppDownload, "mimeType">>,
  options: {
    readonly hasUserActivation: boolean;
    readonly lastExportAtMs: number;
    readonly nowMs: number;
  },
): boolean {
  if (files.length === 0) return false;
  if (!files.every((file) => isSafeSapExportMimeType(file.mimeType))) return false;
  if (options.hasUserActivation) return true;
  const elapsed = options.nowMs - options.lastExportAtMs;
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= SAP_MCP_APP_EXPORT_GRACE_MS;
}

export function sanitizeSapDownloadFileName(uri: unknown, name: unknown): string {
  const raw =
    typeof name === "string" && name.trim() !== ""
      ? name.trim()
      : typeof uri === "string" && !/^data:/i.test(uri)
        ? (uri.split(/[?#]/, 1)[0]?.split("/").findLast(Boolean) ?? "download")
        : "download";
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const baseName = decoded.replace(/^.*[/\\]/, "");
  let safe = "";
  for (const char of baseName) {
    const next = /[\\/:*?"<>|]/.test(char) || char.charCodeAt(0) < 32 ? "-" : char;
    if (safe.length + next.length > MAX_DOWNLOAD_FILE_NAME_LENGTH) break;
    safe += next;
  }
  const cleaned = safe.replace(/^\.+/, "").trim();
  return cleaned || "download";
}

export type JsonRpcId = string | number;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

const textEncoder = new TextEncoder();
const BASE64_DATA_URL_RE = /^data:([^;,]*)(?:;[^;,]*)*;base64,([\s\S]*)$/i;

export type DecodedSapDownloadResource =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly mimeType: string | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid" | "too-large";
    };

function decodeBase64Payload(
  rawBase64: string,
  mimeType: string | undefined,
): DecodedSapDownloadResource {
  const cleaned = rawBase64.replace(/\s+/g, "");
  if (cleaned.length > MAX_BASE64_LENGTH) {
    return { ok: false, reason: "too-large" };
  }
  const decoded = Base64.decode(cleaned);
  return Result.isSuccess(decoded)
    ? { ok: true, bytes: decoded.success, mimeType }
    : { ok: false, reason: "invalid" };
}

function decodeBase64DataUrl(
  value: string,
  declaredMimeType: string | undefined,
): DecodedSapDownloadResource {
  const match = BASE64_DATA_URL_RE.exec(value.trim());
  if (match === null) return { ok: false, reason: "invalid" };
  const dataUrlMime = match[1]?.trim() || undefined;
  return decodeBase64Payload(match[2] ?? "", declaredMimeType ?? dataUrlMime);
}

export function decodeSapDownloadResource(resource: unknown): DecodedSapDownloadResource {
  if (!isRecord(resource)) return { ok: false, reason: "invalid" };
  const declaredMimeType =
    typeof resource.mimeType === "string" && resource.mimeType.trim() !== ""
      ? resource.mimeType.trim()
      : undefined;

  if (typeof resource.blob === "string") {
    if (/^data:/i.test(resource.blob.trim())) {
      return decodeBase64DataUrl(resource.blob, declaredMimeType);
    }
    return decodeBase64Payload(resource.blob, declaredMimeType);
  }

  if (typeof resource.text === "string") {
    const trimmed = resource.text.trim();
    const dataUrlMatch = BASE64_DATA_URL_RE.exec(trimmed);
    if (dataUrlMatch !== null) {
      const dataUrlMime = normalizeMimeType(dataUrlMatch[1]);
      if (dataUrlMime !== "" && !dataUrlMime.startsWith("text/")) {
        return decodeBase64Payload(
          dataUrlMatch[2] ?? "",
          declaredMimeType ?? dataUrlMatch[1]?.trim(),
        );
      }
    }
    return {
      ok: true,
      bytes: textEncoder.encode(resource.text),
      mimeType: declaredMimeType,
    };
  }

  if (typeof resource.uri === "string" && /^data:/i.test(resource.uri.trim())) {
    return decodeBase64DataUrl(resource.uri, declaredMimeType);
  }

  return { ok: false, reason: "invalid" };
}

export type ParsedSapDownloadRequest =
  | {
      readonly ok: true;
      readonly id: JsonRpcId;
      readonly files: ReadonlyArray<McpAppDownload>;
    }
  | {
      readonly ok: false;
      readonly id: JsonRpcId;
      readonly code: number;
      readonly message: string;
    };

export function parseSapDownloadFileRequest(data: unknown): ParsedSapDownloadRequest | null {
  if (!isRecord(data) || data.jsonrpc !== "2.0" || data.method !== "ui/download-file") {
    return null;
  }
  if (!isJsonRpcId(data.id)) return null;
  const id = data.id;

  let json: string;
  try {
    json = JSON.stringify(data);
  } catch {
    return { ok: false, id, code: -32602, message: "Params must be JSON." };
  }
  if (new TextEncoder().encode(json).byteLength > SAP_MCP_APP_MAX_DOWNLOAD_MESSAGE_BYTES) {
    return { ok: false, id, code: -32600, message: "Download message too large." };
  }

  const params = isRecord(data.params) ? data.params : {};
  const contents = params.contents;
  if (!Array.isArray(contents) || contents.length === 0) {
    return {
      ok: false,
      id,
      code: -32602,
      message: "ui/download-file needs embedded resources or resource links.",
    };
  }

  const files: Array<McpAppDownload> = [];
  for (const entry of contents) {
    if (!isRecord(entry)) {
      return {
        ok: false,
        id,
        code: -32602,
        message: "ui/download-file needs embedded resources or resource links.",
      };
    }
    if (entry.type === "resource" && isRecord(entry.resource)) {
      const resource = entry.resource;
      const decoded = decodeSapDownloadResource(resource);
      if (!decoded.ok) {
        return decoded.reason === "too-large"
          ? {
              ok: false,
              id,
              code: -32000,
              message: "Export exceeds the 25 MiB download limit.",
            }
          : {
              ok: false,
              id,
              code: -32602,
              message: "ui/download-file resource has invalid or missing contents.",
            };
      }
      const bytes = decoded.bytes;
      const name = sanitizeSapDownloadFileName(resource.uri, resource.name);
      if (bytes.byteLength > SAP_MCP_APP_MAX_DOWNLOAD_BYTES) {
        return {
          ok: false,
          id,
          code: -32000,
          message: `${name} exceeds the 25 MiB download limit.`,
        };
      }
      files.push({
        _tag: "embedded",
        name,
        mimeType: decoded.mimeType ?? "application/octet-stream",
        bytes,
      });
    } else if (entry.type === "resource_link" && typeof entry.uri === "string") {
      if (/^data:/i.test(entry.uri.trim())) {
        const decoded = decodeSapDownloadResource({
          uri: entry.uri,
          mimeType: entry.mimeType,
        });
        if (!decoded.ok) {
          return decoded.reason === "too-large"
            ? {
                ok: false,
                id,
                code: -32000,
                message: "Export exceeds the 25 MiB download limit.",
              }
            : {
                ok: false,
                id,
                code: -32602,
                message: "ui/download-file resource has invalid or missing contents.",
              };
        }
        const name = sanitizeSapDownloadFileName(undefined, entry.name);
        if (decoded.bytes.byteLength > SAP_MCP_APP_MAX_DOWNLOAD_BYTES) {
          return {
            ok: false,
            id,
            code: -32000,
            message: `${name} exceeds the 25 MiB download limit.`,
          };
        }
        files.push({
          _tag: "embedded",
          name,
          mimeType: decoded.mimeType ?? "application/octet-stream",
          bytes: decoded.bytes,
        });
      } else {
        files.push({
          _tag: "link",
          name: sanitizeSapDownloadFileName(entry.uri, entry.name),
          uri: entry.uri,
          ...(typeof entry.mimeType === "string" && entry.mimeType.trim() !== ""
            ? { mimeType: entry.mimeType }
            : {}),
        });
      }
    } else {
      return {
        ok: false,
        id,
        code: -32602,
        message: "ui/download-file needs embedded resources or resource links.",
      };
    }
  }

  return { ok: true, id, files };
}

export interface ParsedSapOpenLinkRequest {
  readonly id: JsonRpcId;
  readonly url: string;
}

export function parseSapOpenLinkRequest(data: unknown): ParsedSapOpenLinkRequest | null {
  if (!isRecord(data) || data.jsonrpc !== "2.0" || data.method !== "ui/open-link") {
    return null;
  }
  if (!isJsonRpcId(data.id)) return null;
  const params = isRecord(data.params) ? data.params : {};
  const url = params.url;
  if (typeof url !== "string" || !/^sap:\/\//i.test(url)) {
    return null;
  }
  return { id: data.id, url };
}

export interface SapMcpTableColumn {
  readonly key: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly link?: boolean;
}

export interface SapMcpTableFilterChip {
  readonly key: string;
  readonly value: string;
}

export interface SapMcpTablePayload {
  readonly tableName: string;
  readonly env?: string | undefined;
  readonly columns: ReadonlyArray<SapMcpTableColumn>;
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
  readonly totalRows: number;
  readonly filters: ReadonlyArray<SapMcpTableFilterChip>;
}

export interface SapAbapUnitEntry {
  readonly name: string;
  readonly status: "passed" | "failed";
  readonly detail: string;
  readonly objectType?: string | undefined;
  readonly target?: string | undefined;
  readonly line?: number | undefined;
  readonly href?: string | undefined;
}

export interface SapAbapUnitPayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly env?: string | undefined;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly tests: ReadonlyArray<SapAbapUnitEntry>;
  readonly openHref?: string | undefined;
}

export interface SapSt22DumpEntry {
  readonly exception: string;
  readonly detail: string;
  readonly objectType?: string | undefined;
  readonly target?: string | undefined;
  readonly line?: number | undefined;
  readonly href?: string | undefined;
}

export interface SapSt22DumpPayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly env?: string | undefined;
  readonly dumps: ReadonlyArray<SapSt22DumpEntry>;
  readonly openHref?: string | undefined;
}

function asNonEmptyText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractToolPayloadRecord(toolResult: unknown): Record<string, unknown> | undefined {
  if (!isRecord(toolResult)) return undefined;
  if (isRecord(toolResult.structuredContent)) return toolResult.structuredContent;
  const content = toolResult.content;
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

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

export function formatSapTableCsv(
  columns: ReadonlyArray<Pick<SapMcpTableColumn, "key" | "label">>,
  rows: ReadonlyArray<Readonly<Record<string, string>>>,
): string {
  const escape = (cell: string) =>
    /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  const header = columns.map((col) => escape(col.label || col.key)).join(",");
  const body = rows.map((row) => columns.map((col) => escape(row[col.key] ?? "")).join(","));
  return [header, ...body].join("\r\n");
}

export function parseSapTablePayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapMcpTablePayload | null {
  const data = extractToolPayloadRecord(toolResult);
  if (!data) return null;
  const rawArgs = isRecord(toolInput) ? toolInput : undefined;
  const args = rawArgs
    ? isRecord(rawArgs.Arguments)
      ? rawArgs.Arguments
      : isRecord(rawArgs.arguments)
        ? rawArgs.arguments
        : rawArgs
    : undefined;
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  const rawRows = Array.isArray(data.rows)
    ? data.rows
    : Array.isArray(data.sampleRows)
      ? data.sampleRows
      : null;
  if (!rawRows) return null;

  const firstObj = rawRows.find(isRecord);
  const declaredCols = Array.isArray(data.columns) ? data.columns : undefined;
  const columns: SapMcpTableColumn[] = [];
  if (declaredCols && declaredCols.length > 0) {
    for (const col of declaredCols) {
      if (typeof col === "string" && col.trim() !== "") {
        columns.push({ key: col.trim(), label: col.trim() });
      } else if (isRecord(col)) {
        const key =
          asNonEmptyText(col.key) ?? asNonEmptyText(col.name) ?? asNonEmptyText(col.field);
        if (!key) continue;
        columns.push({
          key,
          label: asNonEmptyText(col.label) ?? key,
          ...(col.numeric === true ? { numeric: true } : {}),
          ...(col.link === true || col.isKey === true ? { link: true } : {}),
        });
      }
    }
  }
  if (columns.length === 0 && firstObj) {
    for (const key of Object.keys(firstObj)) {
      columns.push({ key, label: key });
    }
  }

  const explicitTableName =
    asNonEmptyText(data.table) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(metadata?.table) ??
    asNonEmptyText(args?.table);
  if (rawRows.length === 0 && columns.length === 0 && !explicitTableName) return null;

  const rows: Record<string, string>[] = [];
  for (const rawRow of rawRows) {
    if (!isRecord(rawRow)) continue;
    const row: Record<string, string> = {};
    for (const col of columns) {
      row[col.key] = formatCellValue(rawRow[col.key]);
    }
    rows.push(row);
  }
  if (rawRows.length > 0 && (columns.length === 0 || rows.length === 0)) return null;

  const tableName = (explicitTableName ?? "TABLE").toUpperCase();
  const env =
    asNonEmptyText(data.env) ??
    asNonEmptyText(data.targetEnv) ??
    asNonEmptyText(metadata?.env) ??
    asNonEmptyText(args?.targetEnv) ??
    asNonEmptyText(args?.env);
  const rawTotal = data.totalRows ?? data.totalCount ?? data.rowCount;
  const totalRows =
    typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal >= rows.length
      ? Math.trunc(rawTotal)
      : rows.length;

  const filters: SapMcpTableFilterChip[] = [];
  if (Array.isArray(data.filters)) {
    for (const entry of data.filters) {
      if (!isRecord(entry)) continue;
      const key = asNonEmptyText(entry.key) ?? asNonEmptyText(entry.field);
      const value = asNonEmptyText(entry.value);
      if (key && value) filters.push({ key, value });
    }
  } else if (isRecord(data.filters)) {
    for (const [key, value] of Object.entries(data.filters)) {
      const text = formatCellValue(value).trim();
      if (text) filters.push({ key, value: text });
    }
  }

  return {
    tableName,
    env,
    columns,
    rows,
    totalRows,
    filters,
  };
}

export function parseSapAbapUnitPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapAbapUnitPayload | null {
  const data = extractToolPayloadRecord(toolResult);
  if (!data) return null;
  const rawArgs = isRecord(toolInput) ? toolInput : undefined;
  const args = rawArgs
    ? isRecord(rawArgs.Arguments)
      ? rawArgs.Arguments
      : isRecord(rawArgs.arguments)
        ? rawArgs.arguments
        : rawArgs
    : undefined;
  const objectName = (
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(data.className) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    "ABAP_UNIT"
  ).toUpperCase();
  const objectType = (
    asNonEmptyText(data.objectType) ??
    asNonEmptyText(args?.objectType) ??
    "CLAS"
  ).toUpperCase();
  const env =
    asNonEmptyText(data.env) ??
    asNonEmptyText(data.targetEnv) ??
    asNonEmptyText(args?.targetEnv) ??
    asNonEmptyText(args?.env);

  const rawTests = Array.isArray(data.tests)
    ? data.tests
    : Array.isArray(data.results)
      ? data.results
      : [];
  const tests: SapAbapUnitEntry[] = [];
  for (const item of rawTests) {
    if (!isRecord(item)) continue;
    const name = asNonEmptyText(item.name) ?? asNonEmptyText(item.method) ?? "test";
    const rawStatus = asNonEmptyText(item.status)?.toLowerCase();
    const status =
      rawStatus === "failed" || rawStatus === "error" || item.passed === false
        ? "failed"
        : "passed";
    const detail =
      asNonEmptyText(item.detail) ??
      asNonEmptyText(item.message) ??
      (typeof item.durationMs === "number" ? `${Math.round(item.durationMs)} ms` : "");
    const line =
      typeof item.line === "number" && Number.isSafeInteger(item.line) && item.line > 0
        ? item.line
        : undefined;
    tests.push({
      name,
      status,
      detail,
      objectType: (asNonEmptyText(item.objectType) ?? objectType).toUpperCase(),
      target: asNonEmptyText(item.target) ?? objectName,
      line,
      href: asNonEmptyText(item.href),
    });
  }

  const passedCount =
    typeof data.passedCount === "number" && Number.isFinite(data.passedCount)
      ? Math.max(0, Math.trunc(data.passedCount))
      : tests.filter((t) => t.status === "passed").length;
  const failedCount =
    typeof data.failedCount === "number" && Number.isFinite(data.failedCount)
      ? Math.max(0, Math.trunc(data.failedCount))
      : tests.filter((t) => t.status === "failed").length;

  return {
    objectName,
    objectType,
    env,
    passedCount,
    failedCount,
    tests,
    openHref: asNonEmptyText(data.openHref),
  };
}

export function parseSapSt22DumpPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapSt22DumpPayload | null {
  const data = extractToolPayloadRecord(toolResult);
  if (!data) return null;
  const rawArgs = isRecord(toolInput) ? toolInput : undefined;
  const args = rawArgs
    ? isRecord(rawArgs.Arguments)
      ? rawArgs.Arguments
      : isRecord(rawArgs.arguments)
        ? rawArgs.arguments
        : rawArgs
    : undefined;
  const objectName = (
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(data.program) ??
    asNonEmptyText(data.className) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    "ST22"
  ).toUpperCase();
  const inferredType =
    asNonEmptyText(data.objectType) ??
    asNonEmptyText(args?.objectType) ??
    (asNonEmptyText(data.program) && !asNonEmptyText(data.className) ? "PROG" : "CLAS");
  const objectType = inferredType.toUpperCase();
  const env =
    asNonEmptyText(data.env) ??
    asNonEmptyText(data.targetEnv) ??
    asNonEmptyText(args?.targetEnv) ??
    asNonEmptyText(args?.env);

  const rawDumps = Array.isArray(data.dumps) ? data.dumps : isRecord(data.dump) ? [data.dump] : [];
  const dumps: SapSt22DumpEntry[] = [];
  for (const item of rawDumps) {
    if (!isRecord(item)) continue;
    const exception =
      asNonEmptyText(item.exception) ?? asNonEmptyText(item.runtimeError) ?? "RUNTIME_ERROR";
    const detail = asNonEmptyText(item.detail) ?? asNonEmptyText(item.summary) ?? "";
    const line =
      typeof item.line === "number" && Number.isSafeInteger(item.line) && item.line > 0
        ? item.line
        : undefined;
    dumps.push({
      exception,
      detail,
      objectType: (asNonEmptyText(item.objectType) ?? objectType).toUpperCase(),
      target: asNonEmptyText(item.target) ?? asNonEmptyText(item.method) ?? objectName,
      line,
      href: asNonEmptyText(item.href),
    });
  }

  return {
    objectName,
    objectType,
    env,
    dumps,
    openHref: asNonEmptyText(data.openHref),
  };
}

export interface SapTransportStatusStage {
  readonly env: "DEV" | "TEST" | "PRD";
  readonly status: "ok" | "warning" | "error" | "pending";
  readonly tooltip: string;
}

export interface SapTransportStatusBatchItem {
  readonly trkorr: string;
  readonly description?: string | undefined;
  readonly objectCount?: number | undefined;
  readonly stages: ReadonlyArray<SapTransportStatusStage>;
}

export interface SapTransportStatusBatchPayload {
  readonly items: ReadonlyArray<SapTransportStatusBatchItem>;
}

const CANONICAL_TRANSPORT_ENVS: ReadonlyArray<"DEV" | "TEST" | "PRD"> = ["DEV", "TEST", "PRD"];

function normalizeTransportEnv(raw: unknown): "DEV" | "TEST" | "PRD" | undefined {
  const text = asNonEmptyText(raw);
  if (!text) return undefined;
  const upper = text.toUpperCase();
  const tokens = upper.split(/[^A-Z0-9]+/).filter(Boolean);
  if (
    tokens.some(
      (t) =>
        t === "TEST" ||
        t === "TST" ||
        t === "STG" ||
        t === "STAGING" ||
        t === "QUAL" ||
        t === "UAT" ||
        t === "PREPROD" ||
        /^QA[A-Z0-9]*$/.test(t),
    ) ||
    /(^|[\s\-_./])PRE[\s\-_./]*PROD($|[\s\-_./])/.test(upper)
  ) {
    return "TEST";
  }
  if (tokens.some((t) => t === "PRD" || t === "PROD" || t === "PRODUCTION")) return "PRD";
  if (tokens.some((t) => t === "DEV" || t === "DEVELOPMENT" || t === "SANDBOX")) return "DEV";
  if (upper === "SAP") return undefined;
  if (upper === "P" || /^[A-Z0-9]{2}P$/.test(upper) || /^[A-Z]P\d$/.test(upper)) return "PRD";
  if (
    upper === "T" ||
    upper === "Q" ||
    /^[A-Z0-9]{2}[QT]$/.test(upper) ||
    /^[A-Z][TQ]\d$/.test(upper)
  ) {
    return "TEST";
  }
  if (upper === "D" || /^[A-Z0-9]{2}D$/.test(upper) || /^[A-Z]D\d$/.test(upper)) return "DEV";
  return undefined;
}

function asFiniteNumberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function buildStageTooltip(
  env: "DEV" | "TEST" | "PRD",
  status: "ok" | "warning" | "error" | "pending",
  rc: number | undefined,
  timestamp: string | undefined,
  exported?: boolean,
): string {
  const parts: string[] = [env];
  if (rc !== undefined) {
    parts.push(`RC ${rc}`);
  } else if (status === "ok" && exported) {
    parts.push("Экспортирован");
  } else if (status === "ok") {
    parts.push("Выполнен");
  } else if (status === "warning") {
    parts.push("Предупреждение");
  } else if (status === "error") {
    parts.push("Ошибка импорта");
  } else {
    parts.push("Ожидает импорта");
  }
  if (timestamp) parts.push(timestamp);
  return parts.join(", ");
}

function extractItemStages(entry: Record<string, unknown>): ReadonlyArray<SapTransportStatusStage> {
  const stms = isRecord(entry.stms) ? entry.stms : undefined;
  const res = isRecord(entry.result) ? entry.result : undefined;
  const parentExported =
    entry.exported === true || stms?.exported === true || res?.exported === true;
  const listCandidates: unknown[] = [
    stms?.systems,
    stms?.imports,
    stms?.history,
    entry.stmsRoute,
    entry.route,
    res?.route,
    entry.systems,
    entry.imports,
    entry.history,
  ];
  const rawList = listCandidates.find((list) => Array.isArray(list) && list.length > 0);
  const byEnv = new Map<"DEV" | "TEST" | "PRD", SapTransportStatusStage>();
  if (Array.isArray(rawList)) {
    for (const raw of rawList) {
      if (!isRecord(raw)) continue;
      const env =
        normalizeTransportEnv(raw.role) ??
        normalizeTransportEnv(raw.env) ??
        normalizeTransportEnv(raw.environment) ??
        normalizeTransportEnv(raw.system) ??
        normalizeTransportEnv(raw.sysname) ??
        normalizeTransportEnv(raw.targetSystem);
      if (!env || byEnv.has(env)) continue;
      const parsedRc =
        asFiniteNumberValue(raw.maxRc) ??
        asFiniteNumberValue(raw.rc) ??
        asFiniteNumberValue(raw.retcode);
      let rc = parsedRc !== undefined && parsedRc >= 0 ? parsedRc : undefined;
      const rawStatus = asNonEmptyText(raw.state ?? raw.status)?.toLowerCase();
      const rawResult = asNonEmptyText(raw.result)?.toLowerCase();
      const rawStep = asNonEmptyText(raw.step)?.toUpperCase();
      const isExported =
        raw.exported === true || rawStep === "E" || (env === "DEV" && parentExported);
      let status: "ok" | "warning" | "error" | "pending";
      if (env === "DEV") {
        if (raw.imported === false) {
          rc = undefined;
        }
        if (rawStatus === "error" || rawStatus === "failed" || (rc !== undefined && rc > 4)) {
          status = "error";
        } else if (
          rawStatus === "warning" ||
          rawStatus === "warn" ||
          (rc !== undefined && rc > 0)
        ) {
          status = "warning";
        } else if (
          rawStatus === "ok" ||
          rawStatus === "imported" ||
          rawStatus === "released" ||
          rawStatus === "exported" ||
          isExported
        ) {
          status = "ok";
        } else if (raw.imported === false) {
          status = "pending";
        } else if (raw.imported === true || rc === 0) {
          status = "ok";
        } else if (rawResult === "released" || rawResult === "exported") {
          status = "ok";
        } else {
          status = "pending";
        }
      } else if (raw.imported === false) {
        rc = undefined;
        status = "pending";
      } else if (rawStatus === "error" || rawStatus === "failed" || (rc !== undefined && rc > 4)) {
        status = "error";
      } else if (rawStatus === "warning" || rawStatus === "warn" || (rc !== undefined && rc > 0)) {
        status = "warning";
      } else if (
        rawStatus === "ok" ||
        rawStatus === "imported" ||
        rawStatus === "released" ||
        raw.imported === true ||
        rc === 0
      ) {
        status = "ok";
      } else {
        status = "pending";
      }
      const timestamp =
        asNonEmptyText(raw.lastImport) ??
        asNonEmptyText(raw.lastImportedAt) ??
        asNonEmptyText(raw.importedAt) ??
        asNonEmptyText(raw.timestamp) ??
        asNonEmptyText(raw.importTime);
      byEnv.set(env, {
        env,
        status,
        tooltip: buildStageTooltip(env, status, rc, timestamp, isExported && env === "DEV"),
      });
    }
  }
  if (parentExported && !byEnv.has("DEV")) {
    byEnv.set("DEV", {
      env: "DEV",
      status: "ok",
      tooltip: buildStageTooltip("DEV", "ok", undefined, undefined, true),
    });
  }
  return CANONICAL_TRANSPORT_ENVS.map(
    (env) =>
      byEnv.get(env) ?? {
        env,
        status: "pending" as const,
        tooltip: buildStageTooltip(env, "pending", undefined, undefined),
      },
  );
}

export function parseSapTransportStatusBatchPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapTransportStatusBatchPayload | null {
  const data = extractToolPayloadRecord(toolResult);
  if (!data) return null;
  const rawArgs = isRecord(toolInput) ? toolInput : undefined;
  const args = rawArgs
    ? isRecord(rawArgs.Arguments)
      ? rawArgs.Arguments
      : isRecord(rawArgs.arguments)
        ? rawArgs.arguments
        : rawArgs
    : undefined;
  const requestedList = Array.isArray(args?.transportRequests)
    ? args.transportRequests
        .map((entry) => asNonEmptyText(entry)?.toUpperCase())
        .filter((entry): entry is string => entry !== undefined)
    : undefined;

  const rawItems: Record<string, unknown>[] = [];
  const candidateArray = Array.isArray(data.transports)
    ? data.transports
    : Array.isArray(data.results)
      ? data.results
      : Array.isArray(data.items)
        ? data.items
        : undefined;
  if (candidateArray) {
    for (const entry of candidateArray) {
      if (isRecord(entry)) rawItems.push(entry);
    }
  } else if (isRecord(data.historyByTransport)) {
    for (const [trkorr, value] of Object.entries(data.historyByTransport)) {
      if (isRecord(value)) {
        rawItems.push({ ...value, trkorr });
      }
    }
  }

  const isBatchMode =
    candidateArray !== undefined ||
    isRecord(data.historyByTransport) ||
    (requestedList !== undefined && requestedList.length > 1);
  if (!isBatchMode) return null;

  const items: SapTransportStatusBatchItem[] = [];
  for (const entry of rawItems) {
    const res = isRecord(entry.result) ? entry.result : undefined;
    const sum = isRecord(entry.summary) ? entry.summary : undefined;
    const trkorr = (
      asNonEmptyText(entry.trkorr) ??
      asNonEmptyText(entry.transport) ??
      asNonEmptyText(entry.number) ??
      asNonEmptyText(res?.trkorr) ??
      asNonEmptyText(res?.transport)
    )?.toUpperCase();
    if (!trkorr) continue;
    const description =
      asNonEmptyText(entry.description) ??
      asNonEmptyText(entry.title) ??
      asNonEmptyText(res?.description) ??
      asNonEmptyText(sum?.description);
    const objectCountRaw =
      asFiniteNumberValue(entry.objectCount) ??
      (Array.isArray(entry.objects) ? entry.objects.length : undefined) ??
      asFiniteNumberValue(res?.objectCount) ??
      (Array.isArray(res?.objects) ? res.objects.length : undefined) ??
      asFiniteNumberValue(sum?.objectCount);
    const objectCount =
      objectCountRaw !== undefined && objectCountRaw >= 0 ? Math.trunc(objectCountRaw) : undefined;
    items.push({
      trkorr,
      ...(description ? { description } : {}),
      ...(objectCount !== undefined ? { objectCount } : {}),
      stages: extractItemStages(entry),
    });
  }

  if (items.length === 0 && requestedList && requestedList.length > 1) {
    for (const trkorr of requestedList) {
      items.push({ trkorr, stages: extractItemStages(data) });
    }
  }

  return items.length > 0 ? { items } : null;
}
