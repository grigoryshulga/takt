// oxlint-disable effecttsgo/node-builtin-import -- Compact smoke test verifying MCP passthrough through the adapter to the real Go sidecar.
import * as NodeFS from "node:fs";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";
import {
  createGitTemplate,
  makeTestHost,
  mcpReq,
  sapFlagsLayer,
} from "./testing/serverTestHarness.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-mcp-smoke-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  registerActiveSapAdeMcpBridge(undefined);
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const isSidecarAvailable = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  return resolveSapAdeSidecar({ platform, arch, env }).available;
});

describe("SAP ADE MCP adapter passthrough smoke (real Go sidecar)", () => {
  it.live(
    "proxies initialize, notifications, tools/list, tools/call, resources/list, tasks/list, and role profiles",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
        yield* Effect.promise(async () => {
          const projectRoot = createGitTemplate("sap-ade-mcp-smoke-repo-");
          tempDirs.push(projectRoot);
          const host = makeTestHost({
            projectRoot,
            stateDir: makeRoot(),
            secretsDir: makeRoot(),
          });
          const built = HttpRouter.toWebHandler(
            makeSapAdeHttpLayer().pipe(
              Layer.provide(sapFlagsLayer(true)),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true },
          );
          disposers.push(built.dispose);
          await built.ready();

          const token = getActiveSapAdeMcpBridge()!.token;
          const post = (body: Record<string, unknown>, extra: Record<string, string> = {}) =>
            built.handler(
              mcpReq(token, projectRoot, body, { "x-sap-ade-thread-id": "thread-1", ...extra }),
            );

          const initRes = await post({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "smoke", version: "1.0.0" },
            },
          });
          expect(initRes.status).toBe(200);
          const sessionId = initRes.headers.get("mcp-session-id") ?? "";
          expect(sessionId).toBeTruthy();
          expect(await initRes.json()).toMatchObject({
            result: {
              protocolVersion: "2025-11-25",
              capabilities: { resources: { listChanged: false }, tasks: { list: {}, cancel: {} } },
            },
          });

          const sessionHdr = { "mcp-session-id": sessionId };
          expect(
            (await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHdr))
              .status,
          ).toBe(202);

          const fullTools = (await (
            await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, sessionHdr)
          ).json()) as {
            result: { tools: ReadonlyArray<{ name: string; outputSchema?: unknown }> };
          };
          expect(fullTools.result.tools.length).toBeGreaterThanOrEqual(26);
          expect(fullTools.result.tools.every((t) => typeof t.outputSchema === "object")).toBe(
            true,
          );

          const roTools = (await (
            await post(
              { jsonrpc: "2.0", id: 3, method: "tools/list" },
              { ...sessionHdr, "x-sap-ade-mcp-profile": "read-only" },
            )
          ).json()) as { result: { tools: ReadonlyArray<{ name: string }> } };
          const roNames = new Set(roTools.result.tools.map((t) => t.name));
          expect(roNames.has("sap_task_context")).toBe(true);
          expect(roNames.has("sap_checkout")).toBe(false);

          const callBody = (await (
            await post(
              {
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: { name: "sap_task_context", arguments: {} },
              },
              sessionHdr,
            )
          ).json()) as { result?: { structuredContent?: Record<string, unknown> } };
          expect(callBody.result?.structuredContent).toBeTypeOf("object");

          const resBody = (await (
            await post({ jsonrpc: "2.0", id: 5, method: "resources/list" }, sessionHdr)
          ).json()) as { result?: { resources?: ReadonlyArray<unknown> } };
          expect(Array.isArray(resBody.result?.resources)).toBe(true);

          const tasksBody = (await (
            await post({ jsonrpc: "2.0", id: 6, method: "tasks/list" }, sessionHdr)
          ).json()) as { result?: { tasks?: ReadonlyArray<unknown> } };
          expect(Array.isArray(tasksBody.result?.tasks)).toBe(true);
        });
      }),
  );
});
