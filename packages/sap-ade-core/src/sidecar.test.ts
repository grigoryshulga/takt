// oxlint-disable effecttsgo/node-builtin-import -- Framework-free @sap-ade/core test drives Node http and the bundled Go sidecar directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SAP_ADE_SPILL_THRESHOLD_BYTES,
  resolveSapAdeSpillThresholdBytes,
} from "./index.ts";

const etagFor = (lines: readonly string[]): string =>
  `"${NodeCrypto.createHash("sha256").update(lines.join("\n")).digest("hex")}"`;

describe("@sap-ade/core Go-only contracts and bundled sidecar", () => {
  it("resolves MCP spill threshold bytes from explicit overrides, env vars, and disable tokens", () => {
    expect(resolveSapAdeSpillThresholdBytes(undefined, {})).toBe(
      DEFAULT_SAP_ADE_SPILL_THRESHOLD_BYTES,
    );
    expect(resolveSapAdeSpillThresholdBytes(4096.9, {})).toBe(4096);
    expect(resolveSapAdeSpillThresholdBytes("2048", {})).toBe(2048);
    expect(resolveSapAdeSpillThresholdBytes(false, {})).toBe(Number.POSITIVE_INFINITY);
    expect(resolveSapAdeSpillThresholdBytes(0, {})).toBe(Number.POSITIVE_INFINITY);
    expect(resolveSapAdeSpillThresholdBytes("off", {})).toBe(Number.POSITIVE_INFINITY);
    expect(
      resolveSapAdeSpillThresholdBytes(undefined, { SAP_ADE_MCP_SPILL_THRESHOLD_BYTES: "16384" }),
    ).toBe(16384);
    expect(
      resolveSapAdeSpillThresholdBytes(undefined, {
        SAP_ADE_MCP_SPILL_THRESHOLD_BYTES: "disabled",
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it("executes the bundled sap-ade-sidecar binary cleanly with a parent-request holder row", async () => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Framework-free @sap-ade/core test locates the host sidecar binary.
    const platform = NodeOS.platform();
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Framework-free @sap-ade/core test locates the host sidecar binary.
    const arch = NodeOS.arch();
    const binName = platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
    const sidecarPath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "../bin",
      `${platform}-${arch}`,
      binName,
    );
    const sidecarRequired =
      NodeProcess.env.CI === "true" || NodeProcess.env.SAP_ADE_REQUIRE_SIDECAR === "1";
    if (!NodeFS.existsSync(sidecarPath)) {
      if (sidecarRequired) {
        throw new Error(
          `SAP ADE sidecar binary is required when CI=true or SAP_ADE_REQUIRE_SIDECAR=1, but ${sidecarPath} is missing. Run: node scripts/sap-ade/ensure-sidecar.mjs --source auto`,
        );
      }
      return;
    }

    const beforeLines = ["CLASS ltc_demo DEFINITION FOR TESTING.", "ENDCLASS."];
    const afterLines = [
      "CLASS ltc_demo DEFINITION FOR TESTING.",
      "  METHODS test_ok.",
      "ENDCLASS.",
    ];
    let currentLines = beforeLines;

    const server = NodeHttp.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (url.pathname === "/api/ide/source/CLASS/ZCL_DEMO/part/testclasses") {
          if (req.method === "PUT") {
            currentLines = afterLines;
            return send(200, {
              etag: etagFor(afterLines),
              name: "ZCL_DEMO",
              part: "testclasses",
              status: "TEST_CLASSES_WRITTEN",
            });
          }
          return send(200, {
            etag: etagFor(currentLines),
            lines: currentLines,
            name: "ZCL_DEMO",
            part: "testclasses",
            type: "CLASS",
          });
        }
        if (url.pathname === "/api/ide/locks/CLASS/ZCL_DEMO") {
          return send(200, {
            locked: false,
            name: "ZCL_DEMO",
            own: false,
            owner: null,
            type: "CLASS",
          });
        }
        if (url.pathname === "/api/ide/objects/transport-status") {
          return send(200, [
            {
              entries: [
                {
                  modifiable: true,
                  owner: "DEVUSER",
                  part: null,
                  task: null,
                  trkorr: "RD0K9A4WZV",
                },
                {
                  modifiable: true,
                  owner: "DEVUSER",
                  part: null,
                  task: "RD0K9A4XHT",
                  trkorr: "RD0K9A4WZV",
                },
              ],
              name: "ZCL_DEMO",
              packageName: "ZPKG",
              supported: true,
              type: "CLASS",
            },
          ]);
        }
        if (url.pathname === "/api/ide/transports/RD0K9A4WZV") {
          return send(200, {
            status: "D",
            strkorr: "",
            trkorr: "RD0K9A4WZV",
            user: "DEVUSER",
          });
        }
        if (url.pathname === "/api/ide/transports/RD0K9A4XHT") {
          return send(200, {
            status: "D",
            strkorr: "RD0K9A4WZV",
            trkorr: "RD0K9A4XHT",
            user: "DEVUSER",
          });
        }
        if (url.pathname === "/api/ide/tables/E070/data") {
          return send(200, {
            name: "E070",
            rows: [
              {
                AS4USER: "DEVUSER",
                STRKORR: "",
                TRFUNCTION: "K",
                TRKORR: "RD0K9A4WZV",
                TRSTATUS: "D",
              },
              {
                AS4USER: "DEVUSER",
                STRKORR: "RD0K9A4WZV",
                TRFUNCTION: "S",
                TRKORR: "RD0K9A4XHT",
                TRSTATUS: "D",
              },
            ],
          });
        }
        return send(404, { detail: `Unhandled ${req.method} ${url.pathname}`, status: 404 });
      });
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Could not bind mock SAP HTTP server.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const child = NodeChildProcess.spawn(sidecarPath, [], {
        env: {
          ...process.env,
          SAP_BASE_URL: baseUrl,
          SAP_PASSWORD: "secret",
          SAP_SYSTEM: "ERP",
          SAP_USER: "DEVUSER",
          SAP_WRITE_ENABLED: "true",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      const messages: Array<Record<string, unknown>> = [];
      let buffer = "";
      let stderr = "";
      let exited: number | null = null;
      const waiters: Array<() => void> = [];
      const wake = () => {
        while (waiters.length) waiters.shift()?.();
      };
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("exit", (code) => {
        exited = code ?? 1;
        wake();
      });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const idx = buffer.indexOf("\n");
          if (idx === -1) break;
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) messages.push(JSON.parse(line) as Record<string, unknown>);
          wake();
        }
      });

      const rpc = async (id: number, method: string, params: unknown) => {
        child.stdin.write(`${JSON.stringify({ id, jsonrpc: "2.0", method, params })}\n`);
        for (;;) {
          const found = messages.findIndex((msg) => msg.id === id);
          if (found !== -1) return messages.splice(found, 1)[0]!;
          if (exited !== null) {
            throw new Error(`Sidecar exited early (${exited}): ${stderr}`);
          }
          await new Promise<void>((resolveWait) => waiters.push(resolveWait));
        }
      };

      await rpc(1, "initialize", {
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
        protocolVersion: "2024-11-05",
      });
      const callRes = await rpc(2, "tools/call", {
        arguments: {
          expectedEtag: etagFor(beforeLines),
          lines: afterLines,
          name: "ZCL_DEMO",
          part: "testclasses",
          transport: "RD0K9A4WZV",
        },
        name: "sap_write_class_part",
      });
      child.kill();

      const result = callRes.result as {
        isError?: boolean;
        content?: Array<{ text?: string }>;
      };
      expect(result?.isError).not.toBe(true);
      const parsed = JSON.parse(result.content?.[0]?.text ?? "{}") as {
        status?: string;
        sourceVerified?: boolean;
      };
      expect(parsed.status).toBe("TEST_CLASSES_WRITTEN");
      expect(parsed.sourceVerified).toBe(true);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
