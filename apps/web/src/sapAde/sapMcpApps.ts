/* oxlint-disable t3code/no-untranslated-copy -- SAP MCP App titles and JSON-RPC protocol error messages are fixed technical identifiers outside T3Code's i18n catalog */
import type {
  SapDatasetColumnSchema,
  SapDatasetMetadata,
  SapDatasetPageResult,
  SapDatasetQueryPlan,
} from "@sap-ade/ui/dataset";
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
  | "where-used"
  | "enhancements"
  | "version-timeline"
  | "locks-queue"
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
  "ui://sap-ade/where-used": {
    title: "Где используется",
    kind: "where-used",
  },
  "ui://sap-ade/enhancements": {
    title: "Точки расширения и BAdI",
    kind: "enhancements",
  },
  "ui://sap-ade/version-timeline": {
    title: "История версий",
    kind: "version-timeline",
  },
  "ui://sap-ade/locks-queue": {
    title: "Блокировки и очередь",
    kind: "locks-queue",
  },
});

export const SAP_DATA_EXPLORER_RESOURCE_URI = "ui://sap-ade/data-explorer" as const;
export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;
export const SAP_ABAP_UNIT_RESOURCE_URI = "ui://sap-ade/abap-unit" as const;
export const SAP_ST22_DUMP_RESOURCE_URI = "ui://sap-ade/st22-dump" as const;
export const SAP_WHERE_USED_RESOURCE_URI = "ui://sap-ade/where-used" as const;
export const SAP_ENHANCEMENTS_RESOURCE_URI = "ui://sap-ade/enhancements" as const;
export const SAP_VERSION_TIMELINE_RESOURCE_URI = "ui://sap-ade/version-timeline" as const;
export const SAP_LOCKS_QUEUE_RESOURCE_URI = "ui://sap-ade/locks-queue" as const;

function hasSapResourceUri(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
  expectedUri: string,
): boolean {
  if (typeof app?.resourceUri !== "string") return false;
  const normalized = app.resourceUri.split(/[?#]/, 1)[0] ?? app.resourceUri;
  return normalized === expectedUri;
}

export function isSapDataExplorerMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_DATA_EXPLORER_RESOURCE_URI);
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

export function isSapWhereUsedMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_WHERE_USED_RESOURCE_URI);
}

export function isSapEnhancementsMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_ENHANCEMENTS_RESOURCE_URI);
}

export function isSapVersionTimelineMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_VERSION_TIMELINE_RESOURCE_URI);
}

export function isSapLocksQueueMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  return hasSapResourceUri(app, SAP_LOCKS_QUEUE_RESOURCE_URI);
}

export const SAP_APP_ONLY_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "sap_ui_dataset_page",
  "sap_ui_dataset_aggregate",
  "sap_ui_dataset_export",
  "sap_ui_benchmark_rerun",
  "sap_ui_context_read",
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

export interface SapDataExplorerPayload {
  readonly datasetId: string;
  readonly title?: string | undefined;
  readonly env?: string | undefined;
  readonly initialMeta?: SapDatasetMetadata | null | undefined;
  readonly initialPage?: SapDatasetPageResult | null | undefined;
}

function parseDatasetColumnSchema(raw: unknown): SapDatasetColumnSchema | null {
  if (typeof raw === "string" && raw.trim() !== "") {
    const name = raw.trim();
    return {
      name,
      sapType: "CHAR",
      sqliteType: "TEXT",
      length: 0,
      key: false,
    };
  }
  if (!isRecord(raw)) return null;
  const name = asNonEmptyText(raw.name) ?? asNonEmptyText(raw.key) ?? asNonEmptyText(raw.field);
  if (!name) return null;
  const label = asNonEmptyText(raw.label);
  const description = asNonEmptyText(raw.description);
  const sapType = asNonEmptyText(raw.sapType) ?? (raw.numeric === true ? "DEC" : "CHAR");
  const sqliteType = asNonEmptyText(raw.sqliteType) ?? (raw.numeric === true ? "REAL" : "TEXT");
  const length =
    typeof raw.length === "number" && Number.isFinite(raw.length) ? Math.max(0, raw.length) : 0;
  const key = raw.key === true || raw.isKey === true;
  return {
    name,
    ...(label ? { label } : {}),
    ...(description ? { description } : {}),
    sapType,
    sqliteType,
    length,
    key,
  };
}

export function parseSapDataExplorerPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapDataExplorerPayload | null {
  const data = extractToolPayloadRecord(toolResult);
  const rawArgs = isRecord(toolInput) ? toolInput : undefined;
  const args = rawArgs
    ? isRecord(rawArgs.Arguments)
      ? rawArgs.Arguments
      : isRecord(rawArgs.arguments)
        ? rawArgs.arguments
        : rawArgs
    : undefined;
  const metadata = data && isRecord(data.metadata) ? data.metadata : undefined;
  const sapUri = asNonEmptyText(data?.sapUri) ?? asNonEmptyText(metadata?.sapUri);
  const uriDatasetMatch = sapUri ? /^sap:\/\/dataset\/([A-Za-z0-9_-]{3,64})/i.exec(sapUri) : null;
  const datasetId =
    asNonEmptyText(data?.datasetId) ??
    asNonEmptyText(metadata?.datasetId) ??
    asNonEmptyText(args?.datasetId) ??
    uriDatasetMatch?.[1];
  if (!datasetId) return null;

  const tableName =
    asNonEmptyText(data?.tableName) ??
    asNonEmptyText(data?.table) ??
    asNonEmptyText(metadata?.tableName) ??
    asNonEmptyText(metadata?.table) ??
    asNonEmptyText(args?.table) ??
    "";
  const title =
    asNonEmptyText(data?.title) ??
    asNonEmptyText(metadata?.title) ??
    (tableName ? tableName.toUpperCase() : undefined);
  const env =
    asNonEmptyText(data?.env) ??
    asNonEmptyText(data?.targetEnv) ??
    asNonEmptyText(metadata?.env) ??
    asNonEmptyText(args?.targetEnv) ??
    asNonEmptyText(args?.env);

  const rawSchema = Array.isArray(data?.schema)
    ? data.schema
    : Array.isArray(data?.columns)
      ? data.columns
      : undefined;
  const parsedSchema = rawSchema
    ? rawSchema
        .map(parseDatasetColumnSchema)
        .filter((col): col is SapDatasetColumnSchema => col !== null)
    : [];

  const rawRows = Array.isArray(data?.rows)
    ? data.rows
    : Array.isArray(data?.sampleRows)
      ? data.sampleRows
      : undefined;
  const rows: ReadonlyArray<Readonly<Record<string, unknown>>> = rawRows
    ? rawRows.filter(isRecord)
    : [];
  const inferredSchema: readonly SapDatasetColumnSchema[] =
    parsedSchema.length > 0
      ? parsedSchema
      : rows[0]
        ? Object.keys(rows[0]).map((name) => ({
            name,
            sapType: "CHAR",
            sqliteType: "TEXT",
            length: 0,
            key: false,
          }))
        : [];

  const rawTotalRows = data?.rowCount ?? data?.totalRows ?? data?.totalCount;
  const rowCount =
    typeof rawTotalRows === "number" && Number.isFinite(rawTotalRows) && rawTotalRows >= rows.length
      ? Math.trunc(rawTotalRows)
      : rows.length;
  const rawTotalFiltered = data?.totalFiltered;
  const totalFiltered =
    typeof rawTotalFiltered === "number" && Number.isFinite(rawTotalFiltered)
      ? Math.trunc(rawTotalFiltered)
      : rowCount;
  const elapsedMs =
    typeof data?.elapsedMs === "number" && Number.isFinite(data.elapsedMs)
      ? data.elapsedMs
      : undefined;
  const queryPlan =
    data && isRecord(data.queryPlan) ? (data.queryPlan as unknown as SapDatasetQueryPlan) : null;

  const initialMeta: SapDatasetMetadata | null =
    inferredSchema.length > 0
      ? {
          datasetId,
          tableName: tableName ? tableName.toUpperCase() : "DATASET",
          ...(title ? { title } : {}),
          env: env ?? "DEV",
          schema: inferredSchema,
          rowCount,
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
          ...(queryPlan ? { queryPlan } : {}),
        }
      : null;

  const initialPage: SapDatasetPageResult | null =
    inferredSchema.length > 0 && rawRows !== undefined
      ? {
          datasetId,
          table: tableName ? tableName.toUpperCase() : "DATASET",
          ...(title ? { title } : {}),
          env: env ?? "DEV",
          columns: inferredSchema,
          rows,
          offset: 0,
          limit: Math.max(rows.length, 50),
          totalRows: rowCount,
          totalFiltered,
          elapsedMs: elapsedMs ?? 0,
        }
      : null;

  return {
    datasetId,
    ...(title ? { title } : {}),
    ...(env ? { env } : {}),
    initialMeta,
    initialPage,
  };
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
  const importHistory = isRecord(entry.importHistory) ? entry.importHistory : undefined;
  const parentExported =
    entry.exported === true || stms?.exported === true || res?.exported === true;
  const listCandidates: unknown[] = [
    stms?.systems,
    stms?.imports,
    stms?.history,
    entry.stmsRoute,
    entry.route,
    res?.route,
    importHistory?.systems,
    importHistory?.imports,
    importHistory?.history,
    entry.importHistory,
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
        if (
          rawStatus === "error" ||
          rawStatus === "err" ||
          rawStatus === "failed" ||
          (rc !== undefined && rc > 4)
        ) {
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
      } else if (
        rawStatus === "error" ||
        rawStatus === "err" ||
        rawStatus === "failed" ||
        (rc !== undefined && rc > 4)
      ) {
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

export interface SapWhereUsedItem {
  readonly id: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly member?: string | undefined;
  readonly line?: number | undefined;
  readonly snippet: string;
  readonly href?: string | undefined;
}

export interface SapWhereUsedPayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly env?: "DEV" | "DEV_DATA" | "TEST" | "PRD" | undefined;
  readonly items: ReadonlyArray<SapWhereUsedItem>;
  readonly totalCount: number;
  readonly truncated?: boolean | undefined;
  readonly openHref?: string | undefined;
}

export interface SapEnhancementImplItem {
  readonly id: string;
  readonly name: string;
  readonly packageName?: string | undefined;
  readonly description?: string | undefined;
  readonly active: boolean;
  readonly objectType: string;
  readonly className?: string | undefined;
  readonly href?: string | undefined;
}

export interface SapBadiNode {
  readonly id: string;
  readonly name: string;
  readonly packageName?: string | undefined;
  readonly description?: string | undefined;
  readonly implementations: ReadonlyArray<SapEnhancementImplItem>;
}

export interface SapEnhancementsPayload {
  readonly spotName: string;
  readonly objectType?: string | undefined;
  readonly env?: "DEV" | "DEV_DATA" | "TEST" | "PRD" | undefined;
  readonly badis: ReadonlyArray<SapBadiNode>;
  readonly truncated?: boolean | undefined;
  readonly openHref?: string | undefined;
}

export type SapObjectVersionStatus = "active" | "in_request" | "historical";

export interface SapObjectVersionItem {
  readonly id: string;
  readonly label: string;
  readonly versno?: string | undefined;
  readonly partType?: string | undefined;
  readonly canCompare?: boolean | undefined;
  readonly status: SapObjectVersionStatus;
  readonly statusLabel: string;
  readonly trkorr?: string | undefined;
  readonly author?: string | undefined;
  readonly added?: number | undefined;
  readonly deleted?: number | undefined;
  readonly timestamp?: string | undefined;
  readonly diffHref?: string | undefined;
}

export interface SapVersionTimelinePayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly env?: "DEV" | "DEV_DATA" | "TEST" | "PRD" | undefined;
  readonly versions: ReadonlyArray<SapObjectVersionItem>;
  readonly truncated?: boolean | undefined;
}

export interface SapLockQueueTransport {
  readonly trkorr: string;
  readonly typeLabel: string;
  readonly status: "open" | "released";
  readonly statusLabel: string;
  readonly owner: string;
  readonly objectCount?: number | undefined;
  readonly isLocking: boolean;
  readonly stages: ReadonlyArray<SapTransportStatusStage>;
}

export interface SapLocksQueuePayload {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly env?: "DEV" | "DEV_DATA" | "TEST" | "PRD" | undefined;
  readonly locked: boolean;
  readonly lockOwner?: string | undefined;
  readonly lockTrkorr?: string | undefined;
  readonly lockObjectCount?: number | undefined;
  readonly transports: ReadonlyArray<SapLockQueueTransport>;
  readonly truncated?: boolean | undefined;
}

const WRAPPER_ENV_KEYS = [
  "targetEnv",
  "env",
  "environment",
  "profileId",
  "profile",
  "system",
] as const;

function stripSapToolName(record: Record<string, unknown>): Record<string, unknown> {
  if (typeof record.name === "string" && /^sap_[a-z0-9_]+$/.test(record.name.trim())) {
    const rest = { ...record };
    delete rest.name;
    return rest;
  }
  return record;
}

export function unwrapSapToolInputRecord(toolInput: unknown): Record<string, unknown> | undefined {
  if (!isRecord(toolInput)) return undefined;
  let current: Record<string, unknown> = toolInput;
  const inheritedEnv: Record<string, unknown> = {};

  for (let depth = 0; depth < 3; depth += 1) {
    for (const key of WRAPPER_ENV_KEYS) {
      if (
        (inheritedEnv[key] === undefined ||
          inheritedEnv[key] === null ||
          inheritedEnv[key] === "") &&
        current[key] !== undefined &&
        current[key] !== null &&
        current[key] !== ""
      ) {
        inheritedEnv[key] = current[key];
      }
    }
    const inner = isRecord(current.Arguments)
      ? current.Arguments
      : isRecord(current.arguments)
        ? current.arguments
        : isRecord(current.args)
          ? current.args
          : undefined;
    if (!inner) break;
    current = inner;
  }

  const sanitized = stripSapToolName(current);
  const merged: Record<string, unknown> = { ...sanitized };
  for (const key of WRAPPER_ENV_KEYS) {
    if (
      (merged[key] === undefined || merged[key] === null || merged[key] === "") &&
      inheritedEnv[key] !== undefined
    ) {
      merged[key] = inheritedEnv[key];
    }
  }
  return merged;
}

export function extractSapToolResultMetaEnv(toolResult: unknown): unknown {
  if (!isRecord(toolResult)) return undefined;
  const meta = isRecord(toolResult._meta) ? toolResult._meta : undefined;
  const ui = meta && isRecord(meta.ui) ? meta.ui : undefined;
  return ui?.env;
}

function unwrapToolInputRecord(toolInput: unknown): Record<string, unknown> | undefined {
  return unwrapSapToolInputRecord(toolInput);
}

function extractMergedToolPayload(toolResult: unknown): Record<string, unknown> | undefined {
  const raw = extractToolPayloadRecord(toolResult);
  if (!raw) return undefined;
  if (raw.spilled === true && isRecord(raw.metadata)) {
    return { ...raw.metadata, ...raw };
  }
  return raw;
}

function asSafeSapHref(value: unknown): string | undefined {
  const text = asNonEmptyText(value);
  return text && /^sap:\/\//i.test(text) ? text : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  const num = asFiniteNumberValue(value);
  if (num === undefined || num <= 0) return undefined;
  const int = Math.trunc(num);
  return Number.isSafeInteger(int) ? int : undefined;
}

function asNonNegInt(value: unknown): number | undefined {
  const num = asFiniteNumberValue(value);
  if (num === undefined || num < 0) return undefined;
  const int = Math.trunc(num);
  return Number.isSafeInteger(int) ? int : undefined;
}

function resolveCanonicalEnvFromRecords(
  data: Record<string, unknown>,
  args: Record<string, unknown> | undefined,
  toolResult?: unknown,
): "DEV" | "TEST" | "PRD" | undefined {
  const scope = isRecord(data.scope) ? data.scope : undefined;
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  const candidates: unknown[] = [
    extractSapToolResultMetaEnv(toolResult),
    data.env,
    data.targetEnv,
    data.environment,
    data.system,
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
    args?.system,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeTransportEnv(candidate);
    if (normalized) return normalized;
  }
  return undefined;
}

function extractTargetLineSnippet(
  snippetRaw: string,
  lineNumber: number | undefined,
  startLine: number | undefined,
): string {
  const lines = snippetRaw.replace(/\r\n/g, "\n").split("\n");
  if (lineNumber !== undefined && startLine !== undefined) {
    const idx = lineNumber - startLine;
    if (idx >= 0 && idx < lines.length) {
      const targetLine = lines[idx]?.trim();
      if (targetLine) return targetLine;
    }
  }
  const firstNonEmpty = lines.map((line) => line.trim()).find((line) => line.length > 0);
  return firstNonEmpty ?? snippetRaw.trim();
}

function normalizeWhereUsedObjectType(raw: unknown, fallback = "CLAS"): string {
  const text = asNonEmptyText(raw)?.toUpperCase();
  if (!text) return fallback;
  if (text === "CLASS") return "CLAS";
  if (text === "INTERFACE") return "INTF";
  if (text === "REPORT" || text === "PROGRAM") return "PROG";
  if (text === "FUNCTION" || text === "FUNC" || text === "FM") return "FUGR";
  if (text === "TABLE") return "TABL";
  if (text === "STRUCTURE") return "STRU";
  return text;
}

export function parseSapWhereUsedPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapWhereUsedPayload | null {
  const data = extractMergedToolPayload(toolResult);
  if (!data) return null;
  const args = unwrapToolInputRecord(toolInput);
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  const rawList = Array.isArray(data.hits)
    ? data.hits
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.usages)
        ? data.usages
        : Array.isArray(data.references)
          ? data.references
          : Array.isArray(data.results)
            ? data.results
            : Array.isArray(data.entries)
              ? data.entries
              : Array.isArray(metadata?.hits)
                ? metadata.hits
                : null;
  if (!rawList) return null;

  const objectName = (
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(data.target) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    "OBJECT"
  ).toUpperCase();
  const objectType = asNonEmptyText(data.objectType) ?? asNonEmptyText(args?.objectType);
  const env = resolveCanonicalEnvFromRecords(data, args, toolResult);
  const items: SapWhereUsedItem[] = [];

  for (const [entryIndex, entry] of rawList.entries()) {
    if (!isRecord(entry)) continue;
    const entryType = normalizeWhereUsedObjectType(entry.objectType ?? entry.type);
    const entryName = (
      asNonEmptyText(entry.objectName) ??
      asNonEmptyText(entry.name) ??
      asNonEmptyText(entry.include) ??
      ""
    ).toUpperCase();
    if (!entryName) continue;
    const entryMember =
      asNonEmptyText(entry.member) ??
      asNonEmptyText(entry.methodName) ??
      asNonEmptyText(entry.method) ??
      asNonEmptyText(entry.block) ??
      asNonEmptyText(entry.field) ??
      asNonEmptyText(entry.functionModule) ??
      (asNonEmptyText(entry.include) && asNonEmptyText(entry.include)?.toUpperCase() !== entryName
        ? asNonEmptyText(entry.include)
        : undefined);
    const entryHref = asSafeSapHref(entry.href ?? entry.sapUri);
    const snippets = Array.isArray(entry.snippets) ? entry.snippets : null;

    if (snippets && snippets.length > 0) {
      for (const [snippetIndex, rawSnippet] of snippets.entries()) {
        if (typeof rawSnippet === "string") {
          items.push({
            id: `${entryType}:${entryName}:${entryIndex}:${snippetIndex}`,
            objectType: entryType,
            objectName: entryName,
            member: entryMember,
            snippet: extractTargetLineSnippet(rawSnippet, undefined, undefined),
            href: entryHref,
          });
          continue;
        }
        if (!isRecord(rawSnippet)) continue;
        const matchLine = asNonEmptyText(rawSnippet.matchLine);
        const line = asPositiveInt(rawSnippet.lineNumber ?? rawSnippet.line);
        const startLine = asPositiveInt(rawSnippet.snippetStartLine ?? rawSnippet.startLine);
        const snippetText =
          matchLine ??
          asNonEmptyText(rawSnippet.snippet) ??
          asNonEmptyText(rawSnippet.code) ??
          asNonEmptyText(rawSnippet.text) ??
          asNonEmptyText(rawSnippet.context) ??
          "";
        items.push({
          id: `${entryType}:${entryName}:${line ?? entryIndex}:${snippetIndex}`,
          objectType: entryType,
          objectName: entryName,
          member:
            asNonEmptyText(rawSnippet.member) ??
            asNonEmptyText(rawSnippet.methodName) ??
            entryMember,
          line,
          snippet: matchLine ?? extractTargetLineSnippet(snippetText, line, startLine),
          href: asSafeSapHref(rawSnippet.href ?? rawSnippet.sapUri) ?? entryHref,
        });
      }
      continue;
    }

    const line = asPositiveInt(entry.line ?? entry.lineNumber);
    const snippetRaw =
      asNonEmptyText(entry.snippet) ??
      asNonEmptyText(entry.code) ??
      asNonEmptyText(entry.text) ??
      asNonEmptyText(entry.context) ??
      "";
    items.push({
      id: `${entryType}:${entryName}:${line ?? "n"}:${entryIndex}`,
      objectType: entryType,
      objectName: entryName,
      member: entryMember,
      line,
      snippet: extractTargetLineSnippet(snippetRaw, line, asPositiveInt(entry.snippetStartLine)),
      href: entryHref,
    });
  }

  const rawTotal = asNonNegInt(data.hitCount ?? data.totalCount ?? data.total);
  const totalCount = rawTotal !== undefined ? Math.max(rawTotal, items.length) : items.length;
  return {
    objectName,
    objectType: objectType ? normalizeWhereUsedObjectType(objectType) : undefined,
    env,
    items,
    totalCount,
    truncated: data.truncated === true || data.spilled === true,
    openHref: asSafeSapHref(data.openHref ?? data.sapUri),
  };
}

function parseEnhancementActive(entry: Record<string, unknown>): boolean {
  if (typeof entry.active === "boolean") return entry.active;
  if (typeof entry.isActive === "boolean") return entry.isActive;
  if (typeof entry.enabled === "boolean") return entry.enabled;
  const rawStatus = asNonEmptyText(entry.status ?? entry.state)?.toLowerCase();
  if (!rawStatus) return true;
  if (
    rawStatus === "inactive" ||
    rawStatus === "disabled" ||
    rawStatus === "off" ||
    rawStatus === "отключена" ||
    rawStatus === "неактивна"
  ) {
    return false;
  }
  return true;
}

function parseEnhancementImpl(
  entry: Record<string, unknown>,
  fallbackIndex: number,
  badiName: string,
): SapEnhancementImplItem | null {
  const name = (
    asNonEmptyText(entry.name) ??
    asNonEmptyText(entry.implementation) ??
    asNonEmptyText(entry.implementationName) ??
    asNonEmptyText(entry.enhancementName) ??
    asNonEmptyText(entry.enhancementImplementation) ??
    asNonEmptyText(entry.badiImpl) ??
    asNonEmptyText(entry.implName) ??
    ""
  ).toUpperCase();
  if (!name) return null;
  const className = asNonEmptyText(entry.className ?? entry.implementingClass)?.toUpperCase();
  return {
    id: `${badiName}:${name}:${fallbackIndex}`,
    name,
    packageName: asNonEmptyText(
      entry.packageName ?? entry.package ?? entry.devclass,
    )?.toUpperCase(),
    description: asNonEmptyText(entry.description ?? entry.title ?? entry.shortText),
    active: parseEnhancementActive(entry),
    objectType: (asNonEmptyText(entry.objectType ?? entry.type) ?? "ENHO").toUpperCase(),
    className,
    href: asSafeSapHref(entry.href ?? entry.sapUri),
  };
}

export function parseSapEnhancementsPayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapEnhancementsPayload | null {
  const data = extractMergedToolPayload(toolResult);
  if (!data) return null;
  const args = unwrapToolInputRecord(toolInput);
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  const allSpots = [
    ...(Array.isArray(data.spots) ? data.spots : []),
    ...(Array.isArray(data.enhancementSpots) ? data.enhancementSpots : []),
  ];
  const singleSpotRecord = allSpots.length === 1 && isRecord(allSpots[0]) ? allSpots[0] : undefined;
  const spotName = (
    asNonEmptyText(data.spotName) ??
    asNonEmptyText(data.enhancementSpot) ??
    asNonEmptyText(data.spot) ??
    asNonEmptyText(data.enhancementName) ??
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(args?.spot) ??
    asNonEmptyText(args?.spotName) ??
    asNonEmptyText(args?.enhancementName) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    asNonEmptyText(singleSpotRecord?.spotName) ??
    asNonEmptyText(singleSpotRecord?.name) ??
    "ENHANCEMENT_SPOT"
  ).toUpperCase();
  const objectType = asNonEmptyText(data.objectType ?? args?.objectType)?.toUpperCase();
  const env = resolveCanonicalEnvFromRecords(data, args, toolResult);

  const nodesByName = new Map<
    string,
    {
      name: string;
      packageName?: string | undefined;
      description?: string | undefined;
      implementations: SapEnhancementImplItem[];
      implKeys: Set<string>;
    }
  >();
  const seenHookKeys = new Set<string>();
  let nextImplIndex = 0;

  const ensureNode = (rawName: string, packageName?: string, description?: string) => {
    const key = rawName.toUpperCase();
    let node = nodesByName.get(key);
    if (!node) {
      node = {
        name: key,
        packageName,
        description,
        implementations: [],
        implKeys: new Set<string>(),
      };
      nodesByName.set(key, node);
    } else {
      if (!node.packageName && packageName) node.packageName = packageName;
      if (!node.description && description) node.description = description;
    }
    return node;
  };

  const appendImpl = (node: ReturnType<typeof ensureNode>, rawImpl: unknown, isHook = false) => {
    if (!isRecord(rawImpl)) return;
    const parsed = parseEnhancementImpl(rawImpl, nextImplIndex, node.name);
    if (!parsed) return;
    const dedupKey = `${parsed.name}|${parsed.className ?? ""}|${parsed.objectType}`;
    if (node.implKeys.has(dedupKey)) return;
    if (isHook && seenHookKeys.has(dedupKey)) return;
    node.implKeys.add(dedupKey);
    if (isHook) seenHookKeys.add(dedupKey);
    nextImplIndex += 1;
    node.implementations.push(parsed);
  };

  const appendBadiNodes = (
    rawList: unknown,
    fallbackPkg?: string,
    fallbackDesc?: string,
  ): boolean => {
    if (!Array.isArray(rawList)) return false;
    for (const [badiIdx, rawBadi] of rawList.entries()) {
      if (!isRecord(rawBadi)) continue;
      const badiName = (
        asNonEmptyText(rawBadi.name) ??
        asNonEmptyText(rawBadi.badiName) ??
        asNonEmptyText(rawBadi.definition) ??
        `BADI_${nodesByName.size + badiIdx + 1}`
      ).toUpperCase();
      const node = ensureNode(
        badiName,
        asNonEmptyText(rawBadi.packageName ?? rawBadi.package ?? rawBadi.devclass)?.toUpperCase() ??
          fallbackPkg,
        asNonEmptyText(rawBadi.description ?? rawBadi.title ?? rawBadi.shortText) ?? fallbackDesc,
      );
      const rawImpls = Array.isArray(rawBadi.implementations)
        ? rawBadi.implementations
        : Array.isArray(rawBadi.impls)
          ? rawBadi.impls
          : Array.isArray(rawBadi.items)
            ? rawBadi.items
            : [];
      for (const rawImpl of rawImpls) {
        appendImpl(node, rawImpl);
      }
    }
    return true;
  };

  const appendGroupedFlatList = (rawList: unknown, isHook = false): boolean => {
    if (!Array.isArray(rawList)) return false;
    for (const rawItem of rawList) {
      if (!isRecord(rawItem)) continue;
      const groupName = (
        asNonEmptyText(rawItem.badiName) ??
        asNonEmptyText(rawItem.badi) ??
        asNonEmptyText(rawItem.definition) ??
        spotName
      ).toUpperCase();
      const parsed = parseEnhancementImpl(rawItem, nextImplIndex, groupName);
      if (!parsed) continue;
      const dedupKey = `${parsed.name}|${parsed.className ?? ""}|${parsed.objectType}`;
      if (isHook && seenHookKeys.has(dedupKey)) continue;
      const existingNode = nodesByName.get(groupName);
      if (existingNode?.implKeys.has(dedupKey)) continue;
      const node = ensureNode(
        groupName,
        asNonEmptyText(
          rawItem.badiPackage ?? rawItem.spotPackage ?? rawItem.packageName,
        )?.toUpperCase(),
        asNonEmptyText(rawItem.badiDescription ?? rawItem.spotDescription),
      );
      node.implKeys.add(dedupKey);
      if (isHook) seenHookKeys.add(dedupKey);
      nextImplIndex += 1;
      node.implementations.push(parsed);
    }
    return true;
  };

  let hasAnySourceArray = false;
  if (appendBadiNodes(data.badis)) hasAnySourceArray = true;
  if (appendBadiNodes(data.badiDefinitions)) hasAnySourceArray = true;
  if (appendBadiNodes(data.definitions)) hasAnySourceArray = true;
  if (appendBadiNodes(metadata?.badis)) hasAnySourceArray = true;

  if (Array.isArray(data.spots) || Array.isArray(data.enhancementSpots)) {
    hasAnySourceArray = true;
    for (const [spotIdx, rawSpot] of allSpots.entries()) {
      if (!isRecord(rawSpot)) continue;
      const spotNodeName = (
        asNonEmptyText(rawSpot.spotName) ??
        asNonEmptyText(rawSpot.name) ??
        `SPOT_${spotIdx + 1}`
      ).toUpperCase();
      const spotPkg = asNonEmptyText(
        rawSpot.packageName ?? rawSpot.package ?? rawSpot.devclass,
      )?.toUpperCase();
      const spotDesc = asNonEmptyText(rawSpot.description ?? rawSpot.title);
      const beforeSize = nodesByName.size;
      const nestedAdded =
        (Array.isArray(rawSpot.badis) && rawSpot.badis.length > 0) ||
        (Array.isArray(rawSpot.badiDefinitions) && rawSpot.badiDefinitions.length > 0);
      appendBadiNodes(rawSpot.badis, spotPkg, spotDesc);
      appendBadiNodes(rawSpot.badiDefinitions, spotPkg, spotDesc);

      const spotImpls = Array.isArray(rawSpot.implementations)
        ? rawSpot.implementations
        : Array.isArray(rawSpot.impls)
          ? rawSpot.impls
          : [];
      const spotHooks = Array.isArray(rawSpot.hooks) ? rawSpot.hooks : [];
      if (spotImpls.length > 0 || spotHooks.length > 0) {
        const spotNode = ensureNode(spotNodeName, spotPkg, spotDesc);
        for (const rawImpl of spotImpls) appendImpl(spotNode, rawImpl);
        for (const rawHook of spotHooks) appendImpl(spotNode, rawHook, true);
      } else if (!nestedAdded && nodesByName.size === beforeSize) {
        ensureNode(spotNodeName, spotPkg, spotDesc);
      }
    }
  }

  if (appendGroupedFlatList(data.implementations)) hasAnySourceArray = true;
  if (appendGroupedFlatList(data.badiImplementations)) hasAnySourceArray = true;
  if (appendGroupedFlatList(data.enhancements)) hasAnySourceArray = true;
  if (appendGroupedFlatList(data.items)) hasAnySourceArray = true;
  if (appendGroupedFlatList(data.hooks, true)) hasAnySourceArray = true;

  if (
    nodesByName.size === 0 &&
    (asNonEmptyText(data.implementation) ||
      asNonEmptyText(data.enhancementName) ||
      (asNonEmptyText(data.name) &&
        ("active" in data ||
          "isActive" in data ||
          "enabled" in data ||
          "status" in data ||
          "state" in data ||
          "badi" in data ||
          "badiName" in data ||
          "spotName" in data ||
          "enhancementSpot" in data ||
          "enhancementName" in data ||
          "className" in data ||
          "implementingClass" in data)))
  ) {
    const badiName = (
      asNonEmptyText(data.badiName) ??
      asNonEmptyText(data.badi) ??
      spotName
    ).toUpperCase();
    const singleImpl = parseEnhancementImpl(data, 0, badiName);
    if (singleImpl) {
      const node = ensureNode(badiName, singleImpl.packageName, singleImpl.description);
      node.implementations.push(singleImpl);
    }
  } else if (!hasAnySourceArray && nodesByName.size === 0) {
    return null;
  }

  const badis: SapBadiNode[] = [...nodesByName.values()].map((node, idx) => ({
    id: `${node.name}:${idx}`,
    name: node.name,
    packageName: node.packageName,
    description: node.description,
    implementations: node.implementations,
  }));

  return {
    spotName,
    objectType,
    env,
    badis,
    truncated: data.truncated === true || data.spilled === true,
    openHref: asSafeSapHref(data.openHref ?? data.sapUri),
  };
}

function extractRawVersno(raw: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [
    raw.versno,
    raw.VERSNO,
    raw.version,
    raw.versionNumber,
    raw.revision,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    } else if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
      return String(Math.trunc(candidate));
    }
  }
  return undefined;
}

function formatVersionLabel(
  raw: Record<string, unknown>,
  versno: string | undefined,
  isMoments: boolean,
): string {
  const rawLabel = asNonEmptyText(raw.label) ?? asNonEmptyText(raw.versionLabel);
  if (rawLabel) {
    if (/^\d+$/.test(rawLabel)) {
      return `v${rawLabel.padStart(4, "0")}`;
    }
    if (/^v\d+$/i.test(rawLabel)) {
      return `v${rawLabel.slice(1).padStart(4, "0")}`;
    }
    return rawLabel;
  }
  if (versno !== undefined) {
    if (/^\d+$/.test(versno)) {
      return `v${versno.padStart(4, "0")}`;
    }
    if (/^v\d+$/i.test(versno)) {
      return `v${versno.slice(1).padStart(4, "0")}`;
    }
    return versno;
  }
  return isMoments ? "Момент" : "-";
}

function formatCompactTimestamp(raw: unknown): string | undefined {
  const text = asNonEmptyText(raw);
  if (!text) return undefined;
  const isoMatch = /^\d{4}-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  if (isoMatch) {
    return `${isoMatch[2]}.${isoMatch[1]} ${isoMatch[3]}:${isoMatch[4]}`;
  }
  const abapTsMatch = /^\d{4}(\d{2})(\d{2})(\d{2})(\d{2})\d{2}$/.exec(text);
  if (abapTsMatch) {
    return `${abapTsMatch[2]}.${abapTsMatch[1]} ${abapTsMatch[3]}:${abapTsMatch[4]}`;
  }
  return text;
}

function formatVersionTimestamp(raw: Record<string, unknown>): string | undefined {
  const dateText = asNonEmptyText(raw.datum ?? raw.DATUM ?? raw.date);
  const timeText = asNonEmptyText(raw.zeit ?? raw.ZEIT ?? raw.time);
  if (dateText) {
    const abapDateMatch = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(dateText);
    if (abapDateMatch) {
      const timeMatch = timeText ? /^(\d{2}):?(\d{2})(?::?(\d{2}))?$/.exec(timeText) : null;
      if (timeMatch) {
        return `${abapDateMatch[3]}.${abapDateMatch[2]} ${timeMatch[1]}:${timeMatch[2]}`;
      }
      if (!timeText) {
        return `${abapDateMatch[3]}.${abapDateMatch[2]}.${abapDateMatch[1]}`;
      }
    }
    return timeText ? `${dateText} ${timeText}` : dateText;
  }
  return formatCompactTimestamp(
    raw.at ?? raw.timestamp ?? raw.changedAt ?? raw.createdAt ?? raw.modifiedAt,
  );
}

function parseVersionStatus(raw: Record<string, unknown>): {
  readonly status: SapObjectVersionStatus;
  readonly statusLabel: string;
} {
  if (raw.active === true || raw.isActive === true) {
    return { status: "active", statusLabel: "Активная" };
  }
  if (raw.inRequest === true || raw.isInRequest === true || raw.modifiable === true) {
    return { status: "in_request", statusLabel: "В запросе" };
  }
  const text = asNonEmptyText(raw.status ?? raw.state)?.toLowerCase();
  if (text === "active" || text === "a" || text === "активная" || text === "act") {
    return { status: "active", statusLabel: "Активная" };
  }
  if (
    text === "in_request" ||
    text === "in-request" ||
    text === "modifiable" ||
    text === "open" ||
    text === "draft" ||
    text === "d" ||
    text === "в запросе" ||
    text === "открыт" ||
    (raw.released === false &&
      Boolean(asNonEmptyText(raw.trkorr ?? raw.transport ?? raw.korrnum ?? raw.KORRNUM)))
  ) {
    return { status: "in_request", statusLabel: "В запросе" };
  }
  return { status: "historical", statusLabel: "Историческая" };
}

export function parseSapVersionTimelinePayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapVersionTimelinePayload | null {
  const data = extractMergedToolPayload(toolResult);
  if (!data) return null;
  const args = unwrapToolInputRecord(toolInput);
  const metadata = isRecord(data.metadata) ? data.metadata : undefined;
  const rawVersions = Array.isArray(data.versions) ? data.versions : undefined;
  const rawMoments = Array.isArray(data.moments) ? data.moments : undefined;
  const hasVersionsArr = rawVersions !== undefined && rawVersions.length > 0;
  const hasMomentsArr = rawMoments !== undefined && rawMoments.length > 0;
  const isMoments = !hasVersionsArr && hasMomentsArr;
  const metaVersions = Array.isArray(metadata?.versions) ? metadata.versions : undefined;
  const metaMoments = Array.isArray(metadata?.moments) ? metadata.moments : undefined;
  const rawList: ReadonlyArray<unknown> | null = hasVersionsArr
    ? rawVersions
    : hasMomentsArr
      ? rawMoments
      : Array.isArray(data.history)
        ? data.history
        : Array.isArray(data.revisions)
          ? data.revisions
          : Array.isArray(data.entries)
            ? data.entries
            : Array.isArray(data.items)
              ? data.items
              : (metaVersions ?? metaMoments ?? rawVersions ?? rawMoments ?? null);
  if (!rawList) return null;

  const objectName = (
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    "OBJECT"
  ).toUpperCase();
  const objectType = (
    asNonEmptyText(data.objectType) ??
    asNonEmptyText(data.type) ??
    asNonEmptyText(args?.objectType) ??
    asNonEmptyText(args?.type) ??
    "CLAS"
  ).toUpperCase();
  const env = resolveCanonicalEnvFromRecords(data, args, toolResult);

  const versions: SapObjectVersionItem[] = [];
  for (const [idx, raw] of rawList.entries()) {
    if (!isRecord(raw)) continue;
    const versno = extractRawVersno(raw);
    const label = formatVersionLabel(raw, versno, isMoments);
    const partType = asNonEmptyText(raw.partType)?.toUpperCase();
    const trkorr = asNonEmptyText(
      raw.trkorr ?? raw.transport ?? raw.korrnum ?? raw.KORRNUM ?? raw.request,
    )?.toUpperCase();
    const { status, statusLabel } = parseVersionStatus(raw);
    const delta = isRecord(raw.delta) ? raw.delta : undefined;
    const added = asNonNegInt(raw.added ?? raw.additions ?? raw.linesAdded ?? delta?.added);
    const deleted = asNonNegInt(raw.deleted ?? raw.deletions ?? raw.linesDeleted ?? delta?.deleted);
    const rawAt = asNonEmptyText(raw.at);
    const id =
      asNonEmptyText(raw.id) ??
      asNonEmptyText(raw.versionId) ??
      `${label}:${partType ?? ""}:${trkorr ?? rawAt ?? idx}:${idx}`;
    versions.push({
      id,
      label,
      ...(versno !== undefined ? { versno } : {}),
      ...(partType ? { partType } : {}),
      canCompare: !isMoments && versno !== undefined,
      status,
      statusLabel,
      trkorr,
      author:
        asNonEmptyText(raw.author) ??
        asNonEmptyText(raw.AUTHOR) ??
        asNonEmptyText(raw.owner) ??
        asNonEmptyText(raw.changedBy) ??
        asNonEmptyText(raw.user),
      added,
      deleted,
      timestamp: formatVersionTimestamp(raw),
      diffHref: asSafeSapHref(raw.diffHref ?? raw.href ?? raw.sapUri),
    });
  }

  return {
    objectName,
    objectType,
    env,
    versions,
    truncated: data.truncated === true || data.spilled === true,
  };
}

function normalizeTransportTypeLabel(raw: Record<string, unknown>): string {
  const explicit = asNonEmptyText(raw.requestTypeLabel ?? raw.typeLabel);
  if (explicit) return explicit;
  const rawType = asNonEmptyText(raw.type ?? raw.requestType)?.toLowerCase();
  if (rawType === "customizing" || rawType === "w" || rawType === "q") return "Customizing";
  if (rawType === "transport_of_copies" || rawType === "t" || rawType === "toc") return "Копия";
  return "Workbench";
}

function normalizeTransportLockStatus(raw: Record<string, unknown>): {
  readonly status: "open" | "released";
  readonly statusLabel: string;
} {
  const code = asNonEmptyText(raw.statusCode)?.toUpperCase();
  const text = asNonEmptyText(raw.status ?? raw.state)?.toLowerCase();
  if (
    code === "R" ||
    raw.modifiable === false ||
    text === "released" ||
    text === "деблокирован" ||
    text === "exported" ||
    raw.exported === true
  ) {
    return { status: "released", statusLabel: "Деблокирован" };
  }
  return { status: "open", statusLabel: "Открыт" };
}

export function parseSapLocksQueuePayload(
  toolResult: unknown,
  toolInput?: unknown,
): SapLocksQueuePayload | null {
  const data = extractMergedToolPayload(toolResult);
  if (!data) return null;
  const args = unwrapToolInputRecord(toolInput);
  const locks = isRecord(data.locks) ? data.locks : undefined;
  const occupancy = isRecord(data.occupancy) ? data.occupancy : undefined;

  const hasLockShape = locks !== undefined || typeof data.locked === "boolean";
  const hasOccupancyShape = occupancy !== undefined;
  const hasQueueArray =
    Array.isArray(data.transports) ||
    Array.isArray(data.queue) ||
    Array.isArray(data.requests) ||
    Array.isArray(data.items);
  const singleTrkorr = asNonEmptyText(data.trkorr ?? data.transport)?.toUpperCase();
  const hasInspectShape =
    Boolean(singleTrkorr) &&
    (Array.isArray(data.route) ||
      Array.isArray(data.objects) ||
      Array.isArray(data.tasks) ||
      isRecord(data.stms) ||
      typeof data.modifiable === "boolean" ||
      asNonEmptyText(data.statusCode) !== undefined);

  if (!hasLockShape && !hasOccupancyShape && !hasQueueArray && !hasInspectShape) {
    return null;
  }

  const objectName = (
    asNonEmptyText(data.objectName) ??
    asNonEmptyText(locks?.name) ??
    asNonEmptyText(occupancy?.name) ??
    asNonEmptyText(data.name) ??
    asNonEmptyText(args?.objectName) ??
    asNonEmptyText(args?.name) ??
    singleTrkorr ??
    "OBJECT"
  ).toUpperCase();
  const objectType = (
    asNonEmptyText(data.objectType) ??
    asNonEmptyText(locks?.type) ??
    asNonEmptyText(occupancy?.type) ??
    asNonEmptyText(args?.objectType) ??
    asNonEmptyText(args?.type) ??
    "CLAS"
  ).toUpperCase();
  const env = resolveCanonicalEnvFromRecords(data, args, toolResult);

  const rawEntries: Record<string, unknown>[] = [];
  const queueCandidates = [
    data.transports,
    data.queue,
    data.requests,
    data.items,
    occupancy?.entries,
    occupancy?.transports,
    occupancy?.requests,
  ];
  const primaryList =
    queueCandidates.find((list) => Array.isArray(list) && list.length > 0) ??
    queueCandidates.find((list) => Array.isArray(list)) ??
    null;
  if (Array.isArray(primaryList) && primaryList.length > 0) {
    for (const item of primaryList) {
      if (isRecord(item)) rawEntries.push(item);
    }
  } else if (hasInspectShape && singleTrkorr) {
    rawEntries.push(data);
  }

  const lockTrkorr = asNonEmptyText(
    data.lockTrkorr ?? locks?.trkorr ?? locks?.request ?? locks?.transport,
  )?.toUpperCase();
  const inspectedHasLockFlag =
    hasInspectShape &&
    Array.isArray(data.objects) &&
    data.objects.some((obj) => isRecord(obj) && obj.lockFlag === true);
  const locked =
    locks?.locked === true ||
    data.locked === true ||
    inspectedHasLockFlag ||
    rawEntries.some((entry) => entry.isLocking === true || entry.lockFlag === true);
  const lockOwner =
    asNonEmptyText(locks?.owner ?? data.lockOwner ?? data.owner) ??
    (hasInspectShape ? asNonEmptyText(data.owner) : undefined);

  const seenTrkorr = new Set<string>();
  const transports: SapLockQueueTransport[] = [];
  for (const entry of rawEntries) {
    const trkorr = (
      asNonEmptyText(entry.trkorr) ??
      asNonEmptyText(entry.transport) ??
      asNonEmptyText(entry.request) ??
      asNonEmptyText(entry.number)
    )?.toUpperCase();
    if (!trkorr || seenTrkorr.has(trkorr)) continue;
    seenTrkorr.add(trkorr);
    const { status, statusLabel } = normalizeTransportLockStatus(entry);
    const objectCount = asNonNegInt(
      entry.objectCount ?? (Array.isArray(entry.objects) ? entry.objects.length : undefined),
    );
    const isLocking =
      entry.isLocking === true ||
      entry.lockFlag === true ||
      (lockTrkorr !== undefined && trkorr === lockTrkorr) ||
      (locked && lockTrkorr === undefined && status === "open" && transports.length === 0);
    const stages = extractItemStages(entry);
    transports.push({
      trkorr,
      typeLabel: normalizeTransportTypeLabel(entry),
      status,
      statusLabel,
      owner: asNonEmptyText(entry.owner ?? entry.author ?? entry.user) ?? "",
      objectCount,
      isLocking,
      stages,
    });
  }

  const lockingTransport = transports.find((entry) => entry.isLocking);
  const resolvedLockTrkorr = lockTrkorr ?? lockingTransport?.trkorr;
  const resolvedLockOwner = lockOwner ?? lockingTransport?.owner;
  const lockObjectCount =
    asNonNegInt(data.lockObjectCount ?? locks?.objectCount) ?? lockingTransport?.objectCount;

  return {
    objectName,
    objectType,
    env,
    locked,
    lockOwner: resolvedLockOwner || undefined,
    lockTrkorr: resolvedLockTrkorr,
    lockObjectCount,
    transports,
    truncated: data.truncated === true || data.spilled === true,
  };
}
