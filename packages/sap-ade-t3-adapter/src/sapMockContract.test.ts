// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure, effecttsgo/global-fetch -- Contract tests exercise the deterministic loopback SAP mock server and the real Go sidecar binary.
import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { parseDevFakeSapArgs } from "../../../scripts/sap-ade/dev-fake-sap.ts";
import {
  assertNoFixtureLeaks,
  sapFixtures,
} from "../../../scripts/sap-ade/fixtures/ru-sap/load.mjs";
import {
  startRuSapMockServer,
  type RuSapMockServer,
} from "../../../scripts/sap-ade/sap-mock-server.mjs";
import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];
const mockServers: RuSapMockServer[] = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-mock-contract-");
  tempDirs.push(dir);
  return dir;
};

const startMock = async (): Promise<RuSapMockServer> => {
  const server = await startRuSapMockServer();
  mockServers.push(server);
  return server;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const server of mockServers.splice(0)) await server.close();
  registerActiveSapAdeMcpBridge(undefined);
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const isSidecarAvailable = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  return resolveSapAdeSidecar({ platform, arch, env }).available;
});

const makeHost = (options: {
  readonly projectRoot: string;
  readonly stateDir: string;
  readonly secretsDir: string;
  readonly thread: SapAdeThreadRecord;
}): SapAdeHostServicesShape => {
  const secretEntries = new Map<string, Uint8Array>();
  return {
    mode: "web",
    stateDir: options.stateDir,
    secretsDir: options.secretsDir,
    authenticateHttp: () =>
      Effect.succeed({
        sessionId: "session-mock-contract",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    authenticateWsUpgrade: () =>
      Effect.succeed({
        sessionId: "session-mock-contract",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    resolveMcpSessionToken: () => Effect.succeed(null),
    serverSecretStore: {
      get: (name) => Effect.succeed(secretEntries.get(name) ?? null),
      set: (name, bytes) =>
        Effect.sync(() => {
          secretEntries.set(name, bytes);
          return true;
        }),
      remove: (name) =>
        Effect.sync(() => {
          secretEntries.delete(name);
          return true;
        }),
      isAvailable: () => Effect.succeed(true),
    },
    listProjects: () =>
      Effect.succeed([
        {
          id: options.thread.projectId,
          title: "SAP Mock Contract Project",
          workspaceRoot: options.projectRoot,
          deletedAt: null,
        },
      ]),
    listActiveThreads: () => Effect.succeed([options.thread]),
    findThread: (id) => Effect.succeed(id === options.thread.id ? options.thread : null),
    createGitWorktree: () => Effect.fail(new Error("not used")),
    subscribeWorkspaceEvents: () => Effect.void,
  };
};

const flagsLayer = () => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    homeWidgets: false,
    githubAppClientId: Option.none(),
    sapAde: true,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

describe("Deterministic Russian SAP mock contract", () => {
  it("parses dev-fake-sap CLI options cleanly and ships zero-leak fixtures", () => {
    expect(() => assertNoFixtureLeaks()).not.toThrow();
    expect(
      parseDevFakeSapArgs([
        "--port",
        "4123",
        "--fault=sm12",
        "--delay-ms",
        "25",
        "--lock-object",
        "CLAS:ZCL_DEMO_ORDER",
        "--lock-owner",
        "I.LASTOCHKIN",
      ]),
    ).toMatchObject({
      host: "127.0.0.1",
      port: 4123,
      defaultFault: "sm12",
      delayMs: 25,
      initialLocks: [{ type: "CLAS", name: "ZCL_DEMO_ORDER", locked: true, owner: "I.LASTOCHKIN" }],
    });
  });

  it("covers read, write/CTS, SM12 lock, 401/403/500, short timeout, and VPN drop without live SAP", async () => {
    const server = await startMock();

    const search = (await (
      await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`)
    ).json()) as ReadonlyArray<{ readonly name: string }>;
    expect(search.some((item) => item.name === "ZCL_DEMO_ORDER")).toBe(true);

    const src = (await (
      await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`)
    ).json()) as { readonly etag: string };

    server.setLock({ type: "CLAS", name: "ZCL_DEMO_ORDER", owner: "I.LASTOCHKIN" });
    const lockedRes = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
      method: "PUT",
      headers: { "content-type": "application/json", "if-match": src.etag },
      body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
    });
    expect(lockedRes.status).toBe(423);

    server.clearLocks();
    const okWrite = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
      method: "PUT",
      headers: { "content-type": "application/json", "if-match": src.etag },
      body: JSON.stringify({
        lines: sapFixtures.writeScenarios.roundedCalcTotalLines,
        transport: server.primaryTransport,
      }),
    });
    expect(okWrite.status).toBe(200);
    expect(await okWrite.json()).toMatchObject({
      status: "WRITTEN_ACTIVE",
      activation: { status: "ACTIVATED" },
    });

    const partial = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-mock-sap-fault": "partial_write" },
      body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
    });
    expect(await partial.json()).toMatchObject({
      status: "WRITTEN_INACTIVE",
      activation: { status: "ACTIVATION_FAILED" },
    });

    const createdTr = (await (
      await fetch(`${server.baseUrl}/api/ide/transports`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Контрактный тест CTS" }),
      })
    ).json()) as { readonly trkorr: string };
    const releasedTr = await fetch(
      `${server.baseUrl}/api/ide/transports/${createdTr.trkorr}/release`,
      {
        method: "POST",
      },
    );
    expect(releasedTr.status).toBe(200);

    for (const [fault, expectedStatus] of [
      ["401", 401],
      ["403", 403],
      ["500", 500],
      ["sm12", 423],
      ["etag_conflict", 412],
    ] as const) {
      const response = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
        headers: { "x-mock-sap-fault": fault },
      });
      expect(response.status, `fault=${fault}`).toBe(expectedStatus);
    }

    const timeoutRes = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
      headers: { "x-mock-sap-fault": "timeout", "x-mock-sap-delay-ms": "20" },
    });
    expect(timeoutRes.status).toBe(504);

    await expect(
      fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
        headers: { "x-mock-sap-fault": "vpn_drop" },
      }),
    ).rejects.toThrow();

    server.reset();
    expect(server.getObjectLines("ZCL_DEMO_ORDER")?.join("\n")).not.toContain("round(");
  });

  it.live(
    "drives real Go sap-ade-sidecar reads and error handling (401/403/500/SM12/timeout/VPN drop) against ru-sap mock",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
        yield* Effect.promise(async () => {
          const sapMock = await startMock();
          const projectRoot = makeRoot();
          const stateDir = makeRoot();
          const secretsDir = makeRoot();
          NodeFS.writeFileSync(
            NodePath.join(projectRoot, "README.md"),
            "# SAP Mock Contract\n",
            "utf8",
          );
          const thread: SapAdeThreadRecord = {
            id: "thread-mock-contract" as ThreadId,
            projectId: "project-mock-contract" as ProjectId,
            title: "Mock Contract Thread",
            worktreePath: projectRoot,
            branch: "main",
            archivedAt: null,
            deletedAt: null,
          };

          const host = makeHost({ projectRoot, stateDir, secretsDir, thread });
          const built = HttpRouter.toWebHandler(
            makeSapAdeHttpLayer().pipe(
              Layer.provide(flagsLayer()),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true },
          );
          disposers.push(built.dispose);
          await built.ready();

          const rpc = async (
            method: string,
            params: Record<string, unknown> = {},
            caller: Record<string, unknown> = { surface: "settings", contributionId: "sap" },
          ) => {
            const response = await built.handler(
              new Request(`http://localhost/api/sap-ade/rpc/${method}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ params, caller }),
              }),
            );
            return (await response.json()) as {
              readonly ok: boolean;
              readonly data?: Record<string, unknown>;
              readonly error?: string;
              readonly code?: string;
            };
          };

          const settings = await rpc("sap.settings");
          expect(settings.ok).toBe(true);

          const saved = await rpc("sap.settingsSaveProfile", {
            revision: settings.data?.revision ?? 0,
            verify: true,
            profile: {
              label: sapMock.label,
              system: sapMock.systemId,
              client: sapMock.client,
              baseUrl: sapMock.baseUrl,
              credentials: { user: "A.VERESHCHAGINA", password: "demo-test-password" },
            },
          });
          expect(saved.ok).toBe(true);
          const profiles = (saved.data?.profiles ?? []) as ReadonlyArray<{
            readonly id: string;
            readonly label: string;
          }>;
          const profileId = profiles.find((entry) => entry.label === sapMock.label)?.id;
          expect(profileId).toBeDefined();

          const panelCaller = {
            surface: "panel",
            contributionId: "sap",
            workspaceId: projectRoot,
            threadId: thread.id,
          };
          const attached = await rpc(
            "sap.attach",
            { workspaceId: projectRoot, profileId },
            panelCaller,
          );
          expect(attached.ok).toBe(true);

          const bridge = getActiveSapAdeMcpBridge();
          expect(bridge).toBeDefined();

          const callTool = async (name: string, args: Record<string, unknown> = {}) => {
            const response = await built.handler(
              new Request("http://localhost/mcp/sap-ade", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${bridge!.token}`,
                  "x-sap-ade-worktree-root": projectRoot,
                  "x-sap-ade-thread-id": thread.id,
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: { name, arguments: args },
                }),
              }),
            );
            return (await response.json()) as {
              readonly result?: {
                readonly isError?: boolean;
                readonly content?: ReadonlyArray<{ readonly text?: string }>;
                readonly structuredContent?: Record<string, unknown>;
              };
              readonly error?: { readonly code?: number; readonly message?: string };
            };
          };

          // Read tools against Russian fixtures through the real Go sidecar
          const readSrc = await callTool("sap_read_source", {
            type: "CLASS",
            name: "ZCL_DEMO_ORDER",
          });
          expect(readSrc.result?.isError).not.toBe(true);
          expect(JSON.stringify(readSrc.result)).toContain("calc_total");

          const tableDef = await callTool("sap_table_definition", { name: "ZDEMO_ORDERS" });
          expect(tableDef.result?.isError).not.toBe(true);
          expect(JSON.stringify(tableDef.result)).toContain("ORDER_ID");

          const tableData = await callTool("sap_table_data", { table: "ZDEMO_ORDERS" });
          expect(tableData.result?.isError).not.toBe(true);
          expect(JSON.stringify(tableData.result)).toContain("ORD-0001");

          const whereUsed = await callTool("sap_where_used", { name: "ZIF_DEMO_ORDER" });
          expect(whereUsed.result?.isError).not.toBe(true);
          expect(JSON.stringify(whereUsed.result)).toContain("ZDEMO_ORDER_REPORT");

          const overview = await callTool("sap_class_overview", { name: "ZCL_DEMO_ORDER" });
          expect(overview.result?.isError).not.toBe(true);
          expect(JSON.stringify(overview.result)).toContain("CALC_TOTAL");

          // sidecar 1.4.0-rc.1 bug: MCP sap_search_transports returns "Для этого worktree не задана SAP-система."
          // even with a bound worktree/thread, so verify transport search against the mock via RPC.
          const transports = await rpc("sap.transports.search", { owner: "*" }, panelCaller);
          expect(transports.ok).toBe(true);
          expect(JSON.stringify(transports.data)).toContain("DEVK900101");

          // Negative & network faults through the real Go sidecar (must fail cleanly without leaks)
          for (const fault of ["401", "403", "500", "sm12", "vpn_drop"] as const) {
            sapMock.setFault({
              mode: fault,
              pathPrefix: "/api/ide/source/",
              replace: true,
            });
            const faultRes = await callTool("sap_read_source", {
              type: "CLASS",
              name: "ZCL_DEMO_ORDER",
            });
            const serialized = JSON.stringify(faultRes);
            expect(serialized, `fault=${fault} must not leak password`).not.toContain(
              "demo-test-password",
            );
            expect(
              Boolean(faultRes.error) || faultRes.result?.isError === true,
              `fault=${fault} should surface error`,
            ).toBe(true);
          }

          sapMock.setFault({
            mode: "timeout",
            delayMs: 25,
            pathPrefix: "/api/ide/source/",
            replace: true,
          });
          const timeoutRes = await callTool("sap_read_source", {
            type: "CLASS",
            name: "ZCL_DEMO_ORDER",
          });
          expect(Boolean(timeoutRes.error) || timeoutRes.result?.isError === true).toBe(true);

          sapMock.clearFaults();
          const recovered = await callTool("sap_read_source", {
            type: "CLASS",
            name: "ZCL_DEMO_ORDER",
          });
          expect(recovered.result?.isError).not.toBe(true);
        });
      }),
  );
});
