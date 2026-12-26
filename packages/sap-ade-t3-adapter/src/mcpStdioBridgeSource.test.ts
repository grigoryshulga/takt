// oxlint-disable effecttsgo/node-builtin-import -- spawns bridge script against local mock HTTP server
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { renderSapAdeMcpStdioBridge } from "./mcpStdioBridgeSource.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-bridge-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("mcpStdioBridgeSource", () => {
  it("forwards NDJSON and Content-Length frames with auth/session/worktree headers", async () => {
    const dir = tmpDir();
    const script = NodePath.join(dir, "bridge.mjs");
    NodeFS.writeFileSync(script, renderSapAdeMcpStdioBridge(), "utf8");
    const seenHeaders: Array<NodeHttp.IncomingHttpHeaders> = [];

    const server = NodeHttp.createServer((req, res) => {
      seenHeaders.push(req.headers);
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        const msg = JSON.parse(body) as { id?: number; method?: string };
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "sid-1",
          "mcp-protocol-version": "2025-11-25",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: "2025-11-25", method: msg.method },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;

    try {
      const out = await new Promise<string>((resolve, reject) => {
        const child = NodeChildProcess.spawn(process.execPath, [script], {
          cwd: dir,
          env: {
            ...process.env,
            SAP_ADE_MCP_URL: `http://127.0.0.1:${port}/mcp/sap-ade`,
            SAP_ADE_MCP_TOKEN: "secret-tok",
          },
        });
        let stdout = "";
        child.stdout.on("data", (c) => {
          stdout += c;
        });
        child.on("error", reject);
        child.on("close", () => resolve(stdout));
        const initMsg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });
        const listMsg = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });
        child.stdin.write(
          `${initMsg}\nContent-Length: ${Buffer.byteLength(listMsg)}\r\n\r\n${listMsg}`,
        );
        child.stdin.end();
      });

      const lines = out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { id: number });
      expect(lines.map((l) => l.id)).toEqual([1, 2]);
      expect(seenHeaders[0]?.authorization).toBe("Bearer secret-tok");
      expect(seenHeaders[1]?.["mcp-session-id"]).toBe("sid-1");
    } finally {
      server.close();
    }
  });
});
