/**
 * A dependency-free Node ESM script the server writes to `<stateDir>/sap-ade/` and agents run
 * over stdio. Every provider spawns stdio MCP servers in the thread's worktree, so the bridge
 * pins the worktree from its own cwd and forwards JSON-RPC to the loopback HTTP route.
 */
export const SAP_ADE_MCP_STDIO_BRIDGE_SOURCE = String.raw`#!/usr/bin/env node
import * as NodeHTTP from "node:http";
import * as NodeProcess from "node:process";

const baseUrl = NodeProcess.env.SAP_ADE_MCP_URL || "";
const token = NodeProcess.env.SAP_ADE_MCP_TOKEN || "";
const worktreeRoot = NodeProcess.cwd();
const threadId = NodeProcess.env.T3CODE_THREAD_ID || "";

if (!baseUrl || !token) {
  NodeProcess.stderr.write("SAP ADE MCP bridge: SAP_ADE_MCP_URL and SAP_ADE_MCP_TOKEN are required.\n");
  NodeProcess.exit(1);
}

const headers = {
  authorization: "Bearer " + token,
  "content-type": "application/json",
  "x-sap-ade-worktree-root": worktreeRoot,
  ...(threadId ? { "x-sap-ade-thread-id": threadId } : {}),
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
        headers: { ...headers, "content-length": Buffer.byteLength(body) },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    request.on("error", reject);
    request.end(body);
  });

const respond = (payload) => {
  NodeProcess.stdout.write(JSON.stringify(payload) + "\n");
};

const forward = async (message) => {
  const { status, body } = await post(message);
  if (status === 202 || status === 204 || body.length === 0) return;
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("SAP ADE MCP bridge received a non-JSON response.");
  }
  if (Array.isArray(parsed)) {
    for (const entry of parsed) respond(entry);
    return;
  }
  respond(parsed);
};

let buffer = "";
let draining = false;

const takeMessage = () => {
  if (buffer.startsWith("Content-Length:")) {
    const separator = buffer.indexOf("\r\n\r\n");
    if (separator === -1) return undefined;
    const length = Number(/content-length:\s*(\d+)/i.exec(buffer.slice(0, separator))?.[1] || 0);
    const start = separator + 4;
    if (buffer.length < start + length) return undefined;
    const message = buffer.slice(start, start + length);
    buffer = buffer.slice(start + length);
    return message;
  }
  const newline = buffer.indexOf("\n");
  if (newline === -1) return undefined;
  const line = buffer.slice(0, newline).trim();
  buffer = buffer.slice(newline + 1);
  return line.length === 0 ? undefined : line;
};

const drain = async () => {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const message = takeMessage();
      if (message === undefined) return;
      await forward(message);
    }
  } finally {
    draining = false;
  }
};

NodeProcess.stdin.setEncoding("utf8");
NodeProcess.stdin.on("data", (chunk) => {
  buffer += chunk;
  void drain().catch((error) => {
    NodeProcess.stderr.write("SAP ADE MCP bridge: " + (error instanceof Error ? error.message : String(error)) + "\n");
  });
});
NodeProcess.stdin.on("end", () => NodeProcess.exit(0));
`;

export const SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME = "mcp-stdio-bridge.mjs";

export const renderSapAdeMcpStdioBridge = (): string => SAP_ADE_MCP_STDIO_BRIDGE_SOURCE;
