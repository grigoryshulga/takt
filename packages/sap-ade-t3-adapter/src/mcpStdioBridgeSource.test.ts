// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Standalone Node stdio-to-HTTP bridge tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME,
  SAP_ADE_MCP_STDIO_BRIDGE_SOURCE,
} from "./mcpStdioBridgeSource.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

let bridgeDir = "";
let scriptPath = "";

beforeAll(() => {
  bridgeDir = makeTestTempDir("sap-ade-bridge-");
  scriptPath = NodePath.join(bridgeDir, SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME);
  NodeFS.writeFileSync(scriptPath, SAP_ADE_MCP_STDIO_BRIDGE_SOURCE, { mode: 0o600 });
});
afterAll(() => {
  if (bridgeDir) NodeFS.rmSync(bridgeDir, { recursive: true, force: true });
});

const startServer = async (
  onRequest: (
    body: Record<string, unknown>,
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ) => void,
) => {
  const received: Array<Record<string, unknown>> = [];
  const headers: Array<NodeHttp.IncomingHttpHeaders> = [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return;
      const body = JSON.parse(raw) as Record<string, unknown>;
      received.push(body);
      headers.push(req.headers);
      onRequest(body, req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No server address");
  return {
    url: `http://127.0.0.1:${addr.port}/mcp/sap-ade`,
    received,
    headers,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
};

const jsonReply = (
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const spawnBridge = (url: string, extraEnv: Record<string, string> = {}) => {
  const child = NodeChildProcess.spawn(NodeProcess.execPath, [scriptPath], {
    cwd: bridgeDir,
    env: {
      ...NodeProcess.env,
      SAP_ADE_MCP_URL: url,
      SAP_ADE_MCP_TOKEN: "bridge-token",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const byId = new Map<unknown, Record<string, unknown>>();
  const waiters = new Map<unknown, (m: Record<string, unknown>) => void>();
  let partial = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    partial += chunk.toString("utf8");
    for (;;) {
      const nl = partial.indexOf("\n");
      if (nl === -1) break;
      const line = partial.slice(0, nl).trim();
      partial = partial.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as Record<string, unknown>;
      const w = waiters.get(msg.id);
      if (w) {
        waiters.delete(msg.id);
        w(msg);
      } else {
        byId.set(msg.id, msg);
      }
    }
  });
  const waitFor = (id: number) => {
    const hit = byId.get(id);
    if (hit) {
      byId.delete(id);
      return Promise.resolve(hit);
    }
    return new Promise<Record<string, unknown>>((r) => waiters.set(id, r));
  };
  return { child, waitFor };
};

const frame = (message: unknown): Buffer => {
  const body = JSON.stringify(message);
  return Buffer.concat([
    Buffer.from(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`, "latin1"),
    Buffer.from(body, "utf8"),
  ]);
};

describe("SAP ADE MCP stdio bridge", () => {
  it.concurrent("handles UTF-8 Content-Length framing, role-profile header, non-2xx errors, and session propagation", async () => {
    const server = await startServer((body, _req, res) => {
      if (body.method === "initialize") {
        return jsonReply(
          res,
          200,
          { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25" } },
          { "mcp-session-id": "sess-1", "mcp-protocol-version": "2025-11-25" },
        );
      }
      if (body.method === "ping") {
        return jsonReply(res, 403, { ok: false, error: "Not registered" });
      }
      if (body.method === "bad_version") {
        return jsonReply(res, 400, {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32600, message: "Unsupported MCP-Protocol-Version" },
        });
      }
      jsonReply(res, 200, { jsonrpc: "2.0", id: body.id, result: { received: body } });
    });
    const { child, waitFor } = spawnBridge(server.url, { SAP_ADE_MCP_ROLE_PROFILE: "read-only" });
    try {
      child.stdin?.write(
        frame({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25" },
        }),
      );
      expect(await waitFor(1)).toMatchObject({ id: 1, result: { protocolVersion: "2025-11-25" } });

      const cyrillic = {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "sap_task_context", arguments: { note: "Проверка заказов" } },
      };
      child.stdin?.write(frame(cyrillic));
      expect(await waitFor(2)).toMatchObject({ id: 2, result: { received: cyrillic } });
      expect(server.headers[1]?.["x-sap-ade-mcp-profile"]).toBe("read-only");
      expect(server.headers[1]?.["mcp-session-id"]).toBe("sess-1");
      expect(server.headers[1]?.["mcp-protocol-version"]).toBe("2025-11-25");

      child.stdin?.write(frame({ jsonrpc: "2.0", id: 3, method: "ping" }));
      expect(await waitFor(3)).toMatchObject({
        id: 3,
        error: { code: -32000, message: expect.stringContaining("HTTP 403") },
      });

      child.stdin?.write(frame({ jsonrpc: "2.0", id: 4, method: "bad_version" }));
      expect(await waitFor(4)).toEqual({
        jsonrpc: "2.0",
        id: 4,
        error: { code: -32600, message: "Unsupported MCP-Protocol-Version" },
      });
    } finally {
      child.kill();
      await server.close();
    }
  });

  it.concurrent("flushes in-flight requests on stdin EOF and recovers from empty lines and dropped sockets", async () => {
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let attempts = 0;
    const server = await startServer((body, req, res) => {
      if (body.id === 21) {
        arrived.resolve();
        void release.promise.then(() =>
          jsonReply(res, 200, { jsonrpc: "2.0", id: 21, result: { flushed: true } }),
        );
        return;
      }
      attempts += 1;
      if (attempts === 1) return void req.socket.destroy();
      jsonReply(res, 200, { jsonrpc: "2.0", id: body.id, result: { ok: true } });
    });

    const b1 = spawnBridge(server.url);
    const b2 = spawnBridge(server.url);
    try {
      const exited = new Promise<number | null>((r) => b1.child.once("exit", r));
      b1.child.stdin?.end(`${JSON.stringify({ jsonrpc: "2.0", id: 21, method: "ping" })}\n`);
      await arrived.promise;
      release.resolve();
      expect(await b1.waitFor(21)).toEqual({ jsonrpc: "2.0", id: 21, result: { flushed: true } });
      expect(await exited).toBe(0);

      b2.child.stdin?.write(
        `\n\r\n${JSON.stringify({ jsonrpc: "2.0", id: 31, method: "ping" })}\n\n${JSON.stringify({ jsonrpc: "2.0", id: 32, method: "ping" })}\n`,
      );
      expect(await b2.waitFor(31)).toMatchObject({ id: 31, error: { code: -32000 } });
      expect(await b2.waitFor(32)).toEqual({ jsonrpc: "2.0", id: 32, result: { ok: true } });
    } finally {
      b1.child.kill();
      b2.child.kill();
      await server.close();
    }
  });

  it.concurrent("enforces separate poll vs long task timeouts and avoids head-of-line blocking during tasks/result", async () => {
    const resultArrived = Promise.withResolvers<void>();
    const releaseResult = Promise.withResolvers<void>();
    const server = await startServer((body, _req, res) => {
      if (body.id === 41 || body.id === 42) {
        const timer = setTimeout(
          () => {
            if (!res.destroyed && !res.writableEnded)
              jsonReply(res, 200, { jsonrpc: "2.0", id: body.id, result: { completed: true } });
          },
          body.method === "tasks/get" ? 300 : 85,
        );
        res.once("close", () => clearTimeout(timer));
        return;
      }
      if (body.method === "tasks/result") {
        resultArrived.resolve();
        void releaseResult.promise.then(() => {
          if (!res.destroyed)
            jsonReply(res, 200, {
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32800, message: "Task cancelled" },
            });
        });
        return;
      }
      if (body.method === "tasks/cancel") releaseResult.resolve();
      jsonReply(res, 200, {
        jsonrpc: "2.0",
        id: body.id,
        result: { status: body.method === "tasks/cancel" ? "cancelled" : "working" },
      });
    });

    const b1 = spawnBridge(server.url, {
      SAP_ADE_MCP_POLL_TIMEOUT_MS: "50",
      SAP_ADE_MCP_LONG_TIMEOUT_MS: "1000",
    });
    const b2 = spawnBridge(server.url);
    try {
      b1.child.stdin?.write(
        frame({ jsonrpc: "2.0", id: 41, method: "tasks/get", params: { taskId: "slow" } }),
      );
      expect(await b1.waitFor(41)).toMatchObject({
        id: 41,
        error: { code: -32000, message: expect.stringContaining("timed out") },
      });
      b1.child.stdin?.write(
        frame({ jsonrpc: "2.0", id: 42, method: "tasks/result", params: { taskId: "long" } }),
      );
      expect(await b1.waitFor(42)).toEqual({ jsonrpc: "2.0", id: 42, result: { completed: true } });

      b2.child.stdin?.write(
        frame({ jsonrpc: "2.0", id: 51, method: "tasks/result", params: { taskId: "c1" } }),
      );
      await resultArrived.promise;
      b2.child.stdin?.write(
        frame({ jsonrpc: "2.0", id: 52, method: "tasks/get", params: { taskId: "c1" } }),
      );
      expect(await b2.waitFor(52)).toMatchObject({ id: 52, result: { status: "working" } });
      b2.child.stdin?.write(
        frame({ jsonrpc: "2.0", id: 53, method: "tasks/cancel", params: { taskId: "c1" } }),
      );
      expect(await b2.waitFor(53)).toMatchObject({ id: 53, result: { status: "cancelled" } });
      expect(await b2.waitFor(51)).toMatchObject({ id: 51, error: { code: -32800 } });
    } finally {
      b1.child.kill();
      b2.child.kill();
      await server.close();
    }
  });
});
