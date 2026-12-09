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

const headers = {
  authorization: "Bearer " + token,
  "content-type": "application/json",
  "x-sap-ade-worktree-root": worktreeRoot,
  ...(threadId ? { "x-sap-ade-thread-id": threadId } : {}),
  ...(roleProfile ? { "x-sap-ade-mcp-profile": roleProfile } : {}),
};

const post = (body) =>
  new Promise((resolve, reject) => {
    const url = new URL(baseUrl);
    const request = NodeHTTP.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { ...headers, "content-length": body.length },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks) }),
        );
      },
    );
    request.on("error", reject);
    request.end(body);
  });

const respond = (payload) => {
  NodeProcess.stdout.write(JSON.stringify(payload) + "\n");
};

const responseId = (message) => {
  try {
    const parsed = JSON.parse(message.toString("utf8"));
    return parsed && typeof parsed === "object" && Object.hasOwn(parsed, "id") ? parsed.id : undefined;
  } catch {
    return undefined;
  }
};

const errorResponse = (id, code, message) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const forward = async (message) => {
  const id = responseId(message);
  let status;
  let body;
  try {
    ({ status, body } = await post(message));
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
  const text = body.toString("utf8");
  if (status < 200 || status >= 300) {
    if (id !== undefined) {
      respond(
        errorResponse(
          id,
          -32000,
          "SAP ADE MCP bridge HTTP " + status + ": " + (text || "request failed"),
        ),
      );
    }
    return;
  }
  if (status === 202 || status === 204 || text.length === 0) return;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (id !== undefined) {
      respond(errorResponse(id, -32700, "SAP ADE MCP bridge received a non-JSON response."));
    }
    return;
  }
  if (Array.isArray(parsed)) {
    for (const entry of parsed) respond(entry);
    return;
  }
  respond(parsed);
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
  if (!stdinEnded || draining) return;
  NodeProcess.stdout.write("", () => NodeProcess.exit(0));
};

const drain = async () => {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const message = takeMessage();
      if (message === undefined) return;
      try {
        await forward(message);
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
