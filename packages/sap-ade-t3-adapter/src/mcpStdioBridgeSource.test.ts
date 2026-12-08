// @effect-diagnostics nodeBuiltinImport:off -- The bridge is a standalone Node process that speaks stdio and HTTP.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "./testing/tempDir.ts";

import {
  SAP_ADE_MCP_STDIO_BRIDGE_SOURCE,
  SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME,
} from "./mcpStdioBridgeSource.ts";

const tempDirs: string[] = [];
const children: Array<NodeChildProcess.ChildProcess> = [];
const servers: Array<NodeHttp.Server> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-bridge-");
  tempDirs.push(directory);
  return directory;
};

interface RunningServer {
  readonly url: string;
  readonly received: unknown[];
  readonly headers: ReadonlyArray<NodeHttp.IncomingHttpHeaders>;
}

const startServer = async (
  responder: (body: unknown) => { readonly status: number; readonly body: unknown },
): Promise<RunningServer> => {
  const received: unknown[] = [];
  const headers: Array<NodeHttp.IncomingHttpHeaders> = [];
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      received.push(body);
      headers.push(request.headers);
      const answer = responder(body);
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No server address.");
  return { url: `http://127.0.0.1:${address.port}/mcp/sap-ade`, received, headers };
};

const startBridge = (
  root: string,
  url: string,
  extraEnv: Record<string, string> = {},
): NodeChildProcess.ChildProcess => {
  const scriptPath = NodePath.join(root, SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME);
  NodeFS.writeFileSync(scriptPath, SAP_ADE_MCP_STDIO_BRIDGE_SOURCE, { mode: 0o600 });
  const child = NodeChildProcess.spawn(NodeProcess.execPath, [scriptPath], {
    cwd: root,
    env: {
      ...NodeProcess.env,
      SAP_ADE_MCP_URL: url,
      SAP_ADE_MCP_TOKEN: "bridge-token",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  return child;
};

const nextLine = (child: NodeChildProcess.ChildProcess): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      child.stdout?.off("data", onData);
      resolve(JSON.parse(line) as Record<string, unknown>);
    };
    child.stdout?.on("data", onData);
    child.once("error", reject);
  });

const frame = (message: unknown): Buffer => {
  const body = JSON.stringify(message);
  return Buffer.concat([
    Buffer.from(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`, "latin1"),
    Buffer.from(body, "utf8"),
  ]);
};

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE MCP stdio bridge", () => {
  it("keeps UTF-8 Content-Length framing intact for Cyrillic payloads", async () => {
    const root = makeRoot();
    const server = await startServer((body) => ({
      status: 200,
      body: { jsonrpc: "2.0", id: (body as { id?: unknown }).id, result: { received: body } },
    }));
    const child = startBridge(root, server.url);
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "sap_task_context", arguments: { note: "Проверка заказов" } },
    };
    child.stdin?.write(frame(request));
    const response = await nextLine(child);
    expect(response.id).toBe(1);
    expect(response.result).toEqual({ received: request });
    expect(server.received[0]).toEqual(request);
  });

  it("maps a non-2xx HTTP answer to a JSON-RPC error bound to the request id", async () => {
    const root = makeRoot();
    const server = await startServer(() => ({
      status: 403,
      body: { ok: false, code: "insufficient_scope", error: "The worktree is not registered." },
    }));
    const child = startBridge(root, server.url);
    child.stdin?.write(frame({ jsonrpc: "2.0", id: 7, method: "ping", params: {} }));
    const response = await nextLine(child);
    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32000 },
    });
    expect(String((response.error as { message?: unknown }).message)).toContain("HTTP 403");
  });

  it("forwards SAP_ADE_MCP_ROLE_PROFILE as x-sap-ade-mcp-profile header", async () => {
    const root = makeRoot();
    const server = await startServer((body) => ({
      status: 200,
      body: { jsonrpc: "2.0", id: (body as { id?: unknown }).id, result: { ok: true } },
    }));
    const child = startBridge(root, server.url, { SAP_ADE_MCP_ROLE_PROFILE: "read-only" });
    child.stdin?.write(frame({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} }));
    const response = await nextLine(child);
    expect(response.id).toBe(11);
    expect(server.headers[0]?.["x-sap-ade-mcp-profile"]).toBe("read-only");
  });
});
