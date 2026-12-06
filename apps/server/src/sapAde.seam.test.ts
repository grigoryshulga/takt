// @effect-diagnostics globalFetch:off globalFetchInEffect:off nodeBuiltinImport:off - real HTTP boundary test.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { SapAdeHttp } from "@sap-ade/t3-adapter";
import {
  SapAdeHostServices,
  type SapAdeHostServicesShape,
} from "@sap-ade/t3-adapter/host-services";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { expect } from "vite-plus/test";

import { resolveAgentTools } from "./mcp/resolveAgentTools.ts";

const projectId = ProjectId.make("sap-ade-seam");

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

const tempStateDir = (): string =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-seam-"));

const hostServices = (
  authenticateHttp: SapAdeHostServicesShape["authenticateHttp"],
  stateDir: string,
): SapAdeHostServicesShape => ({
  mode: "web",
  stateDir,
  secretsDir: NodePath.join(stateDir, "secrets"),
  authenticateHttp,
  authenticateWsUpgrade: () => Effect.succeed(null),
  resolveMcpSessionToken: () => Effect.succeed(null),
  serverSecretStore: {
    get: () => Effect.succeed(null),
    set: () => Effect.succeed(true),
    remove: () => Effect.succeed(true),
  },
  listProjects: () => Effect.succeed([]),
  listActiveThreads: () => Effect.succeed([]),
  findThread: () => Effect.succeed(null),
  createGitWorktree: () => Effect.die("unused in the seam smoke test"),
  subscribeWorkspaceEvents: () => Effect.void,
});

const fetchStatus = (url: string, init?: Parameters<typeof fetch>[1]) =>
  Effect.promise(async () => (await fetch(url, init)).status);

const withSapAdeServer = Effect.fn("test.sapAde.withServer")(function* (
  options: {
    readonly sapAde: boolean;
    readonly authenticateHttp: SapAdeHostServicesShape["authenticateHttp"];
  },
  run: (baseUrl: string) => Effect.Effect<void>,
) {
  const stateDir = tempStateDir();
  const routes = SapAdeHttp.layer.pipe(
    Layer.provide(FeatureFlags.layerTest({ sapAde: options.sapAde })),
    Layer.provide(
      Layer.succeed(SapAdeHostServices, hostServices(options.authenticateHttp, stateDir)),
    ),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  yield* run(`http://${host}:${address.port}`);
});

const runSapAdeServer = (
  options: {
    readonly sapAde: boolean;
    readonly authenticateHttp: SapAdeHostServicesShape["authenticateHttp"];
  },
  run: (baseUrl: string) => Effect.Effect<void>,
) => withSapAdeServer(options, run).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));

it.effect("keeps the sapAde flag off unless T3CODE_FEATURE_FLAGS names it", () =>
  Effect.gen(function* () {
    expect((yield* FeatureFlags.resolve(undefined)).sapAde).toBe(false);
    expect((yield* FeatureFlags.resolve("tanstack_source")).sapAde).toBe(false);
    expect((yield* FeatureFlags.resolve("sap_ade")).sapAde).toBe(true);
    expect((yield* FeatureFlags.resolve("tanstack_source,sap_ade")).sapAde).toBe(true);
  }),
);

it.effect("leaves agent tools untouched while no SAP MCP bridge is active", () =>
  Effect.gen(function* () {
    const names = yield* Effect.sync(() =>
      resolveAgentTools(settings, projectId).servers.map((server) => server.name),
    );
    expect(names).toEqual(["docs", "tracker"]);
  }),
);

it.live("serves no SAP route when the flag is off", () =>
  runSapAdeServer({ sapAde: false, authenticateHttp: () => Effect.succeed(null) }, (baseUrl) =>
    Effect.gen(function* () {
      expect(yield* fetchStatus(`${baseUrl}/api/sap-ade/health`)).toBe(404);
    }),
  ),
);

it.live("requires authentication for the SAP health route when the flag is on", () =>
  runSapAdeServer({ sapAde: true, authenticateHttp: () => Effect.succeed(null) }, (baseUrl) =>
    Effect.gen(function* () {
      expect(yield* fetchStatus(`${baseUrl}/api/sap-ade/health`)).toBe(401);
    }),
  ),
);

it.live("rejects mutating SAP RPCs without the orchestration operate scope", () =>
  runSapAdeServer(
    {
      sapAde: true,
      authenticateHttp: () => Effect.succeed({ sessionId: "seam-test", scopes: new Set() }),
    },
    (baseUrl) =>
      Effect.gen(function* () {
        const status = yield* fetchStatus(`${baseUrl}/api/sap-ade/rpc/sap.settingsSaveProfile`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ params: {} }),
        });
        expect(status).toBe(403);
      }),
  ),
);
