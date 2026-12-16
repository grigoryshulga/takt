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
  "ui://sap-ade/sap-pr-card": {
    title: "SAP Pull Request",
    kind: "sap-pr-card",
  },
});

export const SAP_PR_CARD_RESOURCE_URI = "ui://sap-ade/sap-pr-card" as const;

export function isSapPrCardMcpApp(
  app: Pick<McpAppReference, "resourceUri"> | null | undefined,
): boolean {
  if (typeof app?.resourceUri !== "string") return false;
  const normalized = app.resourceUri.split(/[?#]/, 1)[0] ?? app.resourceUri;
  return normalized === SAP_PR_CARD_RESOURCE_URI;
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
