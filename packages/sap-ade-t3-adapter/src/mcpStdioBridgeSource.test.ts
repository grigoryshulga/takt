// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The bridge is a standalone Node process that speaks stdio and HTTP with bounded mock timeouts.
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
  responder: (
    body: unknown,
    headers: NodeHttp.IncomingHttpHeaders,
  ) => {
    readonly status: number;
    readonly body: unknown;
    readonly headers?: Record<string, string> | undefined;
  },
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
      const answer = responder(body, request.headers);
      response.writeHead(answer.status, {
        "content-type": "application/json",
        ...answer.headers,
      });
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

  it("waits for in-flight HTTP answers before exiting after stdin EOF", async () => {
    const root = makeRoot();
    const release = Promise.withResolvers<void>();
    const requestArrived = Promise.withResolvers<void>();
    const server = NodeHttp.createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: unknown };
        requestArrived.resolve();
        void release.promise.then(() => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { flushed: true } }));
        });
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No server address.");
    const url = `http://127.0.0.1:${address.port}/mcp/sap-ade`;

    const child = startBridge(root, url);
    const exitPromise = new Promise<number | null>((resolve) =>
      child.once("exit", (code) => resolve(code)),
    );
    const responsePromise = nextLine(child);
    child.stdin?.end(`${JSON.stringify({ jsonrpc: "2.0", id: 21, method: "ping", params: {} })}\n`);
    await requestArrived.promise;
    release.resolve();

    const response = await responsePromise;
    expect(response).toEqual({ jsonrpc: "2.0", id: 21, result: { flushed: true } });
    expect(await exitPromise).toBe(0);
  });

  it("does not stall the buffer on leading empty lines or transient network failures", async () => {
    const root = makeRoot();
    let attempt = 0;
    const server = NodeHttp.createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: unknown };
        attempt += 1;
        if (attempt === 1) {
          request.socket.destroy();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { ok: true } }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No server address.");
    const url = `http://127.0.0.1:${address.port}/mcp/sap-ade`;

    const child = startBridge(root, url);
    const lines: Array<Record<string, unknown>> = [];
    const twoReceived = Promise.withResolvers<void>();
    let partial = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      partial += chunk.toString("utf8");
      for (;;) {
        const nl = partial.indexOf("\n");
        if (nl === -1) break;
        const raw = partial.slice(0, nl).trim();
        partial = partial.slice(nl + 1);
        if (!raw) continue;
        lines.push(JSON.parse(raw) as Record<string, unknown>);
        if (lines.length === 2) twoReceived.resolve();
      }
    });

    child.stdin?.write(
      `\n\r\n${JSON.stringify({ jsonrpc: "2.0", id: 31, method: "ping", params: {} })}\n\n${JSON.stringify({ jsonrpc: "2.0", id: 32, method: "ping", params: {} })}\n`,
    );

    await twoReceived.promise;
    expect(lines[0]).toMatchObject({ jsonrpc: "2.0", id: 31, error: { code: -32000 } });
    expect(lines[1]).toEqual({ jsonrpc: "2.0", id: 32, result: { ok: true } });
  });

  it("propagates Mcp-Session-Id and MCP-Protocol-Version across resources/* and tasks/* calls", async () => {
    const root = makeRoot();
    const server = await startServer((body) => {
      const req = body as { id?: unknown; method?: string; params?: Record<string, unknown> };
      if (req.method === "initialize") {
        return {
          status: 200,
          headers: {
            "mcp-session-id": "sess-bridge-1",
            "mcp-protocol-version": "2025-11-25",
          },
          body: {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              protocolVersion: "2025-11-25",
              capabilities: {
                tools: {},
                resources: { listChanged: false },
                tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } },
              },
            },
          },
        };
      }
      if (req.method === "resources/read" && req.params?.uri === "skill://sap-ade/missing") {
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: req.id,
            error: {
              code: -32002,
              message: "Resource not found: skill://sap-ade/missing",
              data: { uri: "skill://sap-ade/missing" },
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: req.id,
          result: { method: req.method, params: req.params ?? {} },
        },
      };
    });

    const child = startBridge(root, server.url);
    const sendAndRead = async (payload: Record<string, unknown>) => {
      const responsePromise = nextLine(child);
      child.stdin?.write(frame(payload));
      return await responsePromise;
    };

    const init = await sendAndRead({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    });
    expect(init).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: {
          resources: { listChanged: false },
          tasks: { list: {}, cancel: {} },
        },
      },
    });

    const resList = await sendAndRead({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/list",
      params: {},
    });
    expect(resList).toMatchObject({ id: 2, result: { method: "resources/list" } });

    const resMissing = await sendAndRead({
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "skill://sap-ade/missing" },
    });
    expect(resMissing).toMatchObject({
      jsonrpc: "2.0",
      id: 3,
      error: {
        code: -32002,
        data: { uri: "skill://sap-ade/missing" },
      },
    });

    const taskCreate = await sendAndRead({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "sap_where_used", arguments: { name: "ZCL_DEMO" }, task: { ttl: 60_000 } },
    });
    expect(taskCreate).toMatchObject({ id: 4, result: { method: "tools/call" } });

    const taskGet = await sendAndRead({
      jsonrpc: "2.0",
      id: 5,
      method: "tasks/get",
      params: { taskId: "task-1" },
    });
    expect(taskGet).toMatchObject({ id: 5, result: { method: "tasks/get" } });

    for (let i = 1; i < server.headers.length; i += 1) {
      expect(server.headers[i]?.["mcp-session-id"]).toBe("sess-bridge-1");
      expect(server.headers[i]?.["mcp-protocol-version"]).toBe("2025-11-25");
    }
  });

  it("enforces separate polling timeouts for tasks/get while allowing longer tasks/result calls", async () => {
    const root = makeRoot();
    const server = NodeHttp.createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: unknown;
          method?: string;
        };
        const delayMs = body.method === "tasks/get" ? 400 : 250;
        const timer = setTimeout(() => {
          if (response.destroyed || response.writableEnded) return;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { method: body.method, completed: true },
            }),
          );
        }, delayMs);
        response.once("close", () => {
          if (!response.writableEnded) clearTimeout(timer);
        });
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No server address.");
    const url = `http://127.0.0.1:${address.port}/mcp/sap-ade`;

    const child = startBridge(root, url, {
      SAP_ADE_MCP_POLL_TIMEOUT_MS: "120",
      SAP_ADE_MCP_LONG_TIMEOUT_MS: "2000",
    });

    const pollResponsePromise = nextLine(child);
    child.stdin?.write(
      frame({ jsonrpc: "2.0", id: 41, method: "tasks/get", params: { taskId: "t-slow" } }),
    );
    const pollResponse = await pollResponsePromise;
    expect(pollResponse).toMatchObject({
      jsonrpc: "2.0",
      id: 41,
      error: { code: -32000 },
    });
    expect(String((pollResponse.error as { message?: unknown }).message)).toContain("timed out");

    const resultResponsePromise = nextLine(child);
    child.stdin?.write(
      frame({ jsonrpc: "2.0", id: 42, method: "tasks/result", params: { taskId: "t-long" } }),
    );
    const resultResponse = await resultResponsePromise;
    expect(resultResponse).toEqual({
      jsonrpc: "2.0",
      id: 42,
      result: { method: "tasks/result", completed: true },
    });
  });

  it("does not head-of-line block tasks/get or tasks/cancel while tasks/result is pending", async () => {
    const root = makeRoot();
    const resultArrived = Promise.withResolvers<void>();
    const releaseResult = Promise.withResolvers<void>();
    const server = NodeHttp.createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: unknown;
          method?: string;
        };
        if (body.method === "tasks/result") {
          resultArrived.resolve();
          void releaseResult.promise.then(() => {
            if (response.destroyed) return;
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                error: { code: -32800, message: "Task was cancelled" },
              }),
            );
          });
          return;
        }
        if (body.method === "tasks/cancel") {
          releaseResult.resolve();
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              taskId: "t-concurrent",
              status: body.method === "tasks/cancel" ? "cancelled" : "working",
            },
          }),
        );
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No server address.");
    const url = `http://127.0.0.1:${address.port}/mcp/sap-ade`;

    const child = startBridge(root, url);
    const received = new Map<unknown, Record<string, unknown>>();
    const waiters = new Map<unknown, (msg: Record<string, unknown>) => void>();
    let partial = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      partial += chunk.toString("utf8");
      for (;;) {
        const nl = partial.indexOf("\n");
        if (nl === -1) break;
        const raw = partial.slice(0, nl).trim();
        partial = partial.slice(nl + 1);
        if (!raw) continue;
        const msg = JSON.parse(raw) as Record<string, unknown>;
        const waiter = waiters.get(msg.id);
        if (waiter !== undefined) {
          waiters.delete(msg.id);
          waiter(msg);
        } else {
          received.set(msg.id, msg);
        }
      }
    });
    const waitForId = (id: number): Promise<Record<string, unknown>> => {
      const existing = received.get(id);
      if (existing !== undefined) {
        received.delete(id);
        return Promise.resolve(existing);
      }
      return new Promise((resolve) => waiters.set(id, resolve));
    };

    const resultPromise = waitForId(51);
    child.stdin?.write(
      frame({ jsonrpc: "2.0", id: 51, method: "tasks/result", params: { taskId: "t-concurrent" } }),
    );
    await resultArrived.promise;

    const getPromise = waitForId(52);
    child.stdin?.write(
      frame({ jsonrpc: "2.0", id: 52, method: "tasks/get", params: { taskId: "t-concurrent" } }),
    );
    expect(await getPromise).toMatchObject({
      id: 52,
      result: { taskId: "t-concurrent", status: "working" },
    });

    const cancelPromise = waitForId(53);
    child.stdin?.write(
      frame({ jsonrpc: "2.0", id: 53, method: "tasks/cancel", params: { taskId: "t-concurrent" } }),
    );
    expect(await cancelPromise).toMatchObject({
      id: 53,
      result: { taskId: "t-concurrent", status: "cancelled" },
    });

    expect(await resultPromise).toMatchObject({
      id: 51,
      error: { code: -32800, message: "Task was cancelled" },
    });
  });

  it("preserves JSON-RPC error codes returned on non-2xx HTTP responses", async () => {
    const root = makeRoot();
    const server = await startServer((body) => ({
      status: 400,
      body: {
        jsonrpc: "2.0",
        id: (body as { id?: unknown }).id,
        error: { code: -32600, message: "Unsupported MCP-Protocol-Version: 1999-01-01." },
      },
    }));
    const child = startBridge(root, server.url);
    const responsePromise = nextLine(child);
    child.stdin?.write(frame({ jsonrpc: "2.0", id: 61, method: "ping", params: {} }));
    const response = await responsePromise;
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 61,
      error: { code: -32600, message: "Unsupported MCP-Protocol-Version: 1999-01-01." },
    });
  });
});
