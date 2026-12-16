import { mcpAppToolResourceUri } from "@t3tools/shared/mcpApp";
import * as Predicate from "effect/Predicate";

const OPT_IN_SHOW_WIDGET_TOOLS = new Set(["sap_table_data", "sap_dataset_fetch"]);
const OPT_IN_SHOW_WIDGET_MATERIALIZABLE_TOOLS = new Set([
  "sap_dataset_compose",
  "sap_dataset_query",
]);

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return Predicate.isObject(value) && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function unwrapTaggedValue(value: unknown): unknown {
  const record = asRecord(value);
  return record !== undefined && typeof record.type === "string" && "value" in record
    ? record.value
    : value;
}

export function extractMcpToolArguments(
  input: unknown,
): Readonly<Record<string, unknown>> | undefined {
  const record = asRecord(input);
  if (record === undefined) return undefined;
  return asRecord(record.Arguments) ?? asRecord(record.arguments) ?? record;
}

export function isMcpAppWidgetSuppressed(toolInput: unknown): boolean {
  return extractMcpToolArguments(toolInput)?.suppressWidget === true;
}

export function shouldSkipMcpAppToolListFallback(
  toolName: string | undefined,
  toolInput: unknown,
): boolean {
  if (isMcpAppWidgetSuppressed(toolInput)) return true;
  if (toolName === undefined) return false;
  const args = extractMcpToolArguments(toolInput);
  if (OPT_IN_SHOW_WIDGET_TOOLS.has(toolName)) {
    return args?.showWidget !== true;
  }
  if (OPT_IN_SHOW_WIDGET_MATERIALIZABLE_TOOLS.has(toolName)) {
    return args?.showWidget !== true || args?.materialize === false;
  }
  return false;
}

export function extractMcpAppResourceUriFromPayload(value: unknown): string | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const direct = mcpAppToolResourceUri(record._meta);
  if (direct !== undefined) return direct;
  const nestedResult = asRecord(record.result);
  const fromResult =
    nestedResult === undefined ? undefined : mcpAppToolResourceUri(nestedResult._meta);
  if (fromResult !== undefined) return fromResult;
  const nestedStructured = asRecord(record.structuredContent);
  return nestedStructured === undefined ? undefined : mcpAppToolResourceUri(nestedStructured._meta);
}

export function resolveMcpAppResourceUri(input: {
  readonly toolName: string | undefined;
  readonly toolInput: unknown;
  readonly callResult?: unknown;
  readonly listedToolMeta?: unknown;
}): string | undefined {
  if (isMcpAppWidgetSuppressed(input.toolInput)) return undefined;
  const fromResult = extractMcpAppResourceUriFromPayload(input.callResult);
  if (fromResult !== undefined) return fromResult;
  if (shouldSkipMcpAppToolListFallback(input.toolName, input.toolInput)) return undefined;
  return mcpAppToolResourceUri(input.listedToolMeta);
}

export function resolveClaudeMcpAppResourceUri(
  tool: { readonly name?: string; readonly _meta?: unknown } | undefined,
  toolInput: { readonly type?: string; readonly value?: unknown } | unknown,
  callOutput: { readonly type?: string; readonly value?: unknown } | unknown,
): string | undefined {
  return resolveMcpAppResourceUri({
    toolName: tool?.name,
    toolInput: unwrapTaggedValue(toolInput),
    callResult: unwrapTaggedValue(callOutput),
    listedToolMeta: tool?._meta,
  });
}
