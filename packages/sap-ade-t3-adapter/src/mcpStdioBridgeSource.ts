/**
 * A dependency-free Node ESM script the server writes to `<stateDir>/sap-ade/` and agents run
 * over stdio. Every provider spawns stdio MCP servers in the thread's worktree, so the bridge
 * pins the worktree from its own cwd and forwards JSON-RPC to the loopback HTTP route.
 */
export const SAP_ADE_MCP_STDIO_BRIDGE_SOURCE = String.raw`#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodeHTTP from "node:http";
import * as NodeProcess from "node:process";

const baseUrl = NodeProcess.env.SAP_ADE_MCP_URL || "";
const token = NodeProcess.env.SAP_ADE_MCP_TOKEN || "";
const worktreeRoot = NodeFS.realpathSync.native(NodeProcess.cwd());
const threadId = NodeProcess.env.T3CODE_THREAD_ID || "";
const roleProfile = (NodeProcess.env.SAP_ADE_MCP_ROLE_PROFILE || "").trim();

if (!baseUrl || !token) {
  NodeProcess.stderr.write("SAP ADE MCP bridge: SAP_ADE_MCP_URL and SAP_ADE_MCP_TOKEN are required.\n");
  NodeProcess.exit(1);
}

const parsePositiveTimeout = (raw, fallback) => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

const pollTimeoutMs = parsePositiveTimeout(NodeProcess.env.SAP_ADE_MCP_POLL_TIMEOUT_MS, 30_000);
const longTimeoutMs = parsePositiveTimeout(NodeProcess.env.SAP_ADE_MCP_LONG_TIMEOUT_MS, 330_000);

const baseHeaders = {
  accept: "application/json",
  authorization: "Bearer " + token,
  "content-type": "application/json",
  "x-sap-ade-worktree-root": worktreeRoot,
  ...(threadId ? { "x-sap-ade-thread-id": threadId } : {}),
  ...(roleProfile ? { "x-sap-ade-mcp-profile": roleProfile } : {}),
};

let mcpSessionId = "";
let mcpProtocolVersion = "";
const inFlight = new Set();
const inFlightById = new Map();

const requestIdKey = (id) => (id === undefined || id === null ? undefined : JSON.stringify(id));

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const parseRequestMeta = (message) => {
  try {
    const parsed = JSON.parse(message.toString("utf8"));
    if (!isRecord(parsed)) return {};
    return {
      id: Object.hasOwn(parsed, "id") ? parsed.id : undefined,
      method: typeof parsed.method === "string" ? parsed.method : undefined,
      params: isRecord(parsed.params) ? parsed.params : undefined,
    };
  } catch {
    return {};
  }
};

const isTaskAugmentedCall = (meta) =>
  meta.method === "tools/call" && isRecord(meta.params?.task);

const isLongRunningRequest = (meta) =>
  meta.method === "tasks/result" || (meta.method === "tools/call" && !isTaskAugmentedCall(meta));

const isConcurrentRequest = (meta) =>
  meta.method === "tasks/result" || meta.method === "tools/call";

const timeoutForRequest = (meta) => (isLongRunningRequest(meta) ? longTimeoutMs : pollTimeoutMs);

const headerString = (headers, name) => {
  const value = headers?.[name];
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
};

const post = (body, meta) => {
  const timeoutMs = timeoutForRequest(meta);
  const idKey = requestIdKey(meta.id);
  const state = { request: null, cancelled: false };

  const promise = new Promise((resolve, reject) => {
    let settled = false;
    const settleResolve = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const settleReject = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const url = new URL(baseUrl);
    const requestHeaders = {
      ...baseHeaders,
      ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
      ...(mcpProtocolVersion && meta.method !== "initialize"
        ? { "mcp-protocol-version": mcpProtocolVersion }
        : {}),
      "content-length": body.length,
    };
    const request = NodeHTTP.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "POST",
        headers: requestHeaders,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          settleResolve({
            status: response.statusCode || 0,
            headers: response.headers || {},
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", (error) => {
          if (state.cancelled) {
            settleResolve({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true });
            return;
          }
          settleReject(error);
        });
        response.on("close", () => {
          if (settled) return;
          if (state.cancelled) {
            settleResolve({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true });
            return;
          }
          settleReject(new Error("response closed prematurely"));
        });
      },
    );
    state.request = request;
    if (idKey !== undefined) {
      inFlightById.set(idKey, state);
    }
    request.setTimeout(timeoutMs, () => {
      const label = meta.method ? " (" + meta.method + ")" : "";
      request.destroy(new Error("request timed out after " + timeoutMs + "ms" + label));
    });
    request.on("error", (error) => {
      if (state.cancelled) {
        settleResolve({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true });
        return;
      }
      settleReject(error);
    });
    request.end(body);
  });

  return promise.finally(() => {
    if (idKey !== undefined && inFlightById.get(idKey) === state) {
      inFlightById.delete(idKey);
    }
  });
};

const respond = (payload) => {
  NodeProcess.stdout.write(JSON.stringify(payload) + "\n");
};

const errorResponse = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id,
  error: {
    code,
    message,
    ...(data === undefined ? {} : { data }),
  },
});

const tryParseJsonRpcError = (text) => {
  try {
    const parsed = JSON.parse(text);
    if (
      isRecord(parsed) &&
      parsed.jsonrpc === "2.0" &&
      isRecord(parsed.error) &&
      typeof parsed.error.code === "number" &&
      typeof parsed.error.message === "string"
    ) {
      return parsed;
    }
  } catch {
    // Non-JSON or non-JSON-RPC HTTP error body.
  }
  return null;
};

const captureSessionHeaders = (meta, responseHeaders, parsedBody) => {
  const nextSessionId = headerString(responseHeaders, "mcp-session-id");
  if (nextSessionId) {
    mcpSessionId = nextSessionId;
  }
  const nextProtocolHeader = headerString(responseHeaders, "mcp-protocol-version");
  if (nextProtocolHeader) {
    mcpProtocolVersion = nextProtocolHeader;
  } else if (
    meta.method === "initialize" &&
    isRecord(parsedBody) &&
    isRecord(parsedBody.result) &&
    typeof parsedBody.result.protocolVersion === "string" &&
    parsedBody.result.protocolVersion.trim().length > 0
  ) {
    mcpProtocolVersion = parsedBody.result.protocolVersion.trim();
  }
};

const forward = async (message, meta) => {
  const { id } = meta;
  let status;
  let responseHeaders;
  let body;
  let cancelled;
  try {
    ({ status, headers: responseHeaders, body, cancelled } = await post(message, meta));
  } catch (error) {
    fail(error);
    if (id !== undefined) {
      respond(
        errorResponse(
          id,
          -32000,
          "SAP ADE MCP bridge network error: " +
            (error instanceof Error ? error.message : String(error)),
        ),
      );
    }
    return;
  }
  if (cancelled) return;
  const text = body.toString("utf8");
  if (status < 200 || status >= 300) {
    if (id !== undefined) {
      const rpcErr = tryParseJsonRpcError(text);
      if (rpcErr !== null) {
        respond({
          ...rpcErr,
          id: rpcErr.id === undefined || rpcErr.id === null ? id : rpcErr.id,
        });
      } else {
        respond(
          errorResponse(
            id,
            -32000,
            "SAP ADE MCP bridge HTTP " + status + ": " + (text || "request failed"),
          ),
        );
      }
    }
    return;
  }
  if (status === 202 || status === 204 || text.length === 0) {
    captureSessionHeaders(meta, responseHeaders, undefined);
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (id !== undefined) {
      respond(errorResponse(id, -32700, "SAP ADE MCP bridge received a non-JSON response."));
    }
    return;
  }
  captureSessionHeaders(meta, responseHeaders, parsed);
  if (Array.isArray(parsed)) {
    for (const entry of parsed) respond(entry);
    return;
  }
  respond(parsed);
};

const handleCancelledNotification = (meta) => {
  if (!isRecord(meta.params) || !Object.hasOwn(meta.params, "requestId")) return false;
  const key = requestIdKey(meta.params.requestId);
  if (key === undefined) return false;
  const active = inFlightById.get(key);
  if (active === undefined) return false;
  active.cancelled = true;
  inFlightById.delete(key);
  try {
    active.request?.destroy();
  } catch {
    // Request already closed.
  }
  return true;
};

let buffer = Buffer.alloc(0);
let draining = false;
let stdinEnded = false;

const CONTENT_LENGTH_HEADER = "content-length:";

const takeMessage = () => {
  for (;;) {
    if (buffer.length === 0) return undefined;
    if (
      buffer.length >= CONTENT_LENGTH_HEADER.length &&
      buffer.subarray(0, CONTENT_LENGTH_HEADER.length).toString("latin1").toLowerCase() ===
        CONTENT_LENGTH_HEADER
    ) {
      const separator = buffer.indexOf("\r\n\r\n");
      if (separator === -1) return undefined;
      const length = Number(
        /content-length:\s*(\d+)/i.exec(buffer.subarray(0, separator).toString("latin1"))?.[1] || 0,
      );
      const start = separator + 4;
      if (buffer.length < start + length) return undefined;
      const message = buffer.subarray(start, start + length);
      buffer = buffer.subarray(start + length);
      if (message.length === 0) continue;
      return message;
    }
    const newline = buffer.indexOf(0x0a);
    if (newline === -1) {
      if (!stdinEnded) return undefined;
      const tail = buffer;
      buffer = Buffer.alloc(0);
      const trimmed = tail.toString("utf8").trim();
      return trimmed.length === 0 ? undefined : Buffer.from(trimmed, "utf8");
    }
    let line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    if (line.length > 0 && line[line.length - 1] === 0x0d) {
      line = line.subarray(0, line.length - 1);
    }
    if (line.length === 0 || line.toString("utf8").trim().length === 0) {
      continue;
    }
    return line;
  }
};

const maybeExit = () => {
  if (!stdinEnded || draining || inFlight.size > 0) return;
  NodeProcess.stdout.write("", () => NodeProcess.exit(0));
};

const launchConcurrent = (message, meta) => {
  const task = forward(message, meta)
    .catch((error) => {
      fail(error);
    })
    .finally(() => {
      inFlight.delete(task);
      maybeExit();
    });
  inFlight.add(task);
};

const drain = async () => {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const message = takeMessage();
      if (message === undefined) return;
      const meta = parseRequestMeta(message);
      if (meta.id === undefined && meta.method === "notifications/cancelled") {
        handleCancelledNotification(meta);
        continue;
      }
      if (isConcurrentRequest(meta)) {
        launchConcurrent(message, meta);
        continue;
      }
      try {
        await forward(message, meta);
      } catch (error) {
        fail(error);
      }
    }
  } finally {
    draining = false;
    if (buffer.length > 0 && takeMessage !== undefined) {
      const nextReady =
        buffer.indexOf(0x0a) !== -1 ||
        buffer.indexOf("\r\n\r\n") !== -1 ||
        stdinEnded;
      if (nextReady && buffer.toString("utf8").trim().length > 0) {
        void drain();
        return;
      }
    }
    maybeExit();
  }
};

const fail = (error) => {
  NodeProcess.stderr.write(
    "SAP ADE MCP bridge: " + (error instanceof Error ? error.message : String(error)) + "\n",
  );
};

NodeProcess.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  void drain();
});
NodeProcess.stdin.on("end", () => {
  stdinEnded = true;
  if (draining) return;
  void drain();
});
`;

export const SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME = "mcp-stdio-bridge.mjs";

export const renderSapAdeMcpStdioBridge = (): string => SAP_ADE_MCP_STDIO_BRIDGE_SOURCE;
