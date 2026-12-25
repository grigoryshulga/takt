// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure, effecttsgo/global-fetch -- Real Go sidecar integration tests for MCP 2025-11-25 resources/* and tasks/* over HTTP and mcp-stdio-bridge.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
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
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";

const tempDirs: string[] = [];
const childProcesses: Array<NodeChildProcess.ChildProcess> = [];
const mockServers: Array<NodeHttp.Server> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-mcp-res-tasks-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const child of childProcesses.splice(0)) {
    try {
      child.kill();
    } catch {
      // Already exited.
    }
  }
  for (const server of mockServers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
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

const initGitWorktree = (dir: string): void => {
  const run = (args: ReadonlyArray<string>) => {
    const res = NodeChildProcess.spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    }
  };
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.email", "test@example.invalid"]);
  run(["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "# SAP ADE MCP Test\n", "utf8");
  run(["add", "."]);
  run(["commit", "-q", "-m", "init"]);
};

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
        sessionId: "session-mcp-rt",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    authenticateWsUpgrade: () =>
      Effect.succeed({
        sessionId: "session-mcp-rt",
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
          title: "SAP MCP Resources & Tasks Project",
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

interface MockSapController {
  readonly baseUrl: string;
  readonly whereUsedArrived: Promise<void>;
  readonly releaseWhereUsed: () => void;
  readonly unitTestArrived: Promise<void>;
  readonly releaseUnitTest: () => void;
}

const startMockSapServer = async (): Promise<MockSapController> => {
  const whereUsedArrived = Promise.withResolvers<void>();
  const whereUsedGate = Promise.withResolvers<void>();
  const unitTestArrived = Promise.withResolvers<void>();
  const unitTestGate = Promise.withResolvers<void>();

  const server = NodeHttp.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "GET" && url.pathname === "/system/systems") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify([{ id: "DEV", client: "100", label: "DEV 100" }]));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/ide/transports") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify([]));
        return;
      }
      if (request.method === "GET" && url.pathname.startsWith("/api/ide/where-used/")) {
        whereUsedArrived.resolve();
        void whereUsedGate.promise.then(() => {
          if (response.destroyed || response.writableEnded) return;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              objectName: "ZCL_DEMO",
              maxResults: 50,
              contextLines: 3,
              crossReferenceMode: "WBCROSSGT",
              hitCount: 1,
              hits: [
                {
                  objectType: "PROG",
                  objectName: "ZDEMO_CALLER",
                  include: "ZDEMO_CALLER",
                  sourceKind: "PROGRAM",
                  evidenceStatus: "CONFIRMED",
                  sourceLineCount: 20,
                  snippetCount: 1,
                  snippets: [
                    {
                      lineNumber: 14,
                      matchLine: "DATA lo_demo TYPE REF TO zcl_demo.",
                      snippetStartLine: 13,
                      snippetEndLine: 15,
                      snippet: "DATA lo_demo TYPE REF TO zcl_demo.",
                    },
                  ],
                },
              ],
            }),
          );
        });
        return;
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/ide/unit/")) {
        unitTestArrived.resolve();
        void unitTestGate.promise.then(() => {
          if (response.destroyed || response.writableEnded) return;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              type: "CLASS",
              name: "ZCL_DEMO",
              status: "PASSED",
              passed: 1,
              failed: 0,
              tests: [],
            }),
          );
        });
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: 404, title: "Not Found", detail: url.pathname }));
    });
  });

  mockServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Mock SAP server did not bind to an IP address.");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    whereUsedArrived: whereUsedArrived.promise,
    releaseWhereUsed: () => whereUsedGate.resolve(),
    unitTestArrived: unitTestArrived.promise,
    releaseUnitTest: () => unitTestGate.resolve(),
  };
};

const bindWorktreeToMockSap = async (
  baseUrl: string,
  worktreePath: string,
  threadId: string,
  mockSapBaseUrl: string,
): Promise<void> => {
  const rpc = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ readonly ok: boolean; readonly data?: T; readonly error?: string }> => {
    const res = await fetch(`${baseUrl}/api/sap-ade/rpc/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        params,
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreePath,
          threadId,
        },
      }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      readonly ok: boolean;
      readonly data?: T;
      readonly error?: string;
    };
  };

  const settings = await rpc<{ readonly revision: number }>("sap.settings", {});
  expect(settings.ok).toBe(true);

  const saved = await rpc<{
    readonly profiles?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  }>("sap.settingsSaveProfile", {
    revision: settings.data?.revision ?? 0,
    verify: true,
    profile: {
      label: "DEV 100",
      system: "DEV",
      client: "100",
      baseUrl: mockSapBaseUrl,
      credentials: { user: "DEVUSER", password: "dev-test-password" },
    },
  });
  expect(saved, saved.error ?? "sap.settingsSaveProfile failed").toMatchObject({ ok: true });
  const profileId = saved.data?.profiles?.[0]?.id;
  expect(typeof profileId).toBe("string");

  const attached = await rpc("sap.attach", {
    workspaceId: worktreePath,
    profileId,
  });
  expect(attached, attached.error ?? "sap.attach failed").toMatchObject({ ok: true });
};

interface StdioBridgeClient {
  readonly send: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly close: () => Promise<number | null>;
}

const spawnStdioBridge = (options: {
  readonly cwd: string;
  readonly scriptPath: string;
  readonly url: string;
  readonly token: string;
  readonly threadId: string;
  readonly extraEnv?: Record<string, string> | undefined;
}): StdioBridgeClient => {
  const child = NodeChildProcess.spawn(NodeProcess.execPath, [options.scriptPath], {
    cwd: options.cwd,
    env: {
      ...NodeProcess.env,
      SAP_ADE_MCP_URL: options.url,
      SAP_ADE_MCP_TOKEN: options.token,
      T3CODE_THREAD_ID: options.threadId,
      ...options.extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  childProcesses.push(child);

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

  const exitPromise = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });

  return {
    send: (message) => {
      const id = message.id;
      const responsePromise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const existing = received.get(id);
        if (existing !== undefined) {
          received.delete(id);
          resolve(existing);
          return;
        }
        waiters.set(id, resolve);
        child.once("error", reject);
      });
      child.stdin?.write(`${JSON.stringify(message)}\n`);
      return responsePromise;
    },
    close: async () => {
      child.stdin?.end();
      return await exitPromise;
    },
  };
};

describe("Real Go sidecar MCP 2025-11-25 resources/* and tasks/* routing", () => {
  it.live(
    "routes initialize capabilities, resources/list, resources/read, and full tasks/* lifecycle over POST /mcp/sap-ade and mcp-stdio-bridge",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;

        const outer = makeRoot();
        const projectRoot = NodePath.join(outer, "repo");
        const worktreeRoot = NodePath.join(outer, "wt-mcp");
        NodeFS.mkdirSync(projectRoot, { recursive: true });
        initGitWorktree(projectRoot);
        const wtAdd = NodeChildProcess.spawnSync(
          "git",
          ["worktree", "add", "-q", "-b", "feat/mcp-rt", worktreeRoot],
          { cwd: projectRoot, encoding: "utf8" },
        );
        if (wtAdd.status !== 0) {
          throw new Error(`git worktree add failed: ${wtAdd.stderr}`);
        }
        const stateDir = makeRoot();
        const secretsDir = makeRoot();

        const thread: SapAdeThreadRecord = {
          id: "thread-mcp-rt-1" as ThreadId,
          projectId: "project-mcp-rt-1" as ProjectId,
          title: "MCP Resources & Tasks Thread",
          worktreePath: worktreeRoot,
          branch: "feat/mcp-rt",
          archivedAt: null,
          deletedAt: null,
        };
        const host = makeHost({ projectRoot, stateDir, secretsDir, thread });
        const mockSap = yield* Effect.promise(() => startMockSapServer());

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              HttpRouter.serve(
                makeSapAdeHttpLayer({ wsPingIntervalMs: 60_000 }).pipe(
                  Layer.provide(flagsLayer()),
                  Layer.provide(Layer.succeed(SapAdeHostServices, host)),
                ),
                { disableLogger: true, disableListenLog: true },
              ),
            );
            const server = yield* HttpServer.HttpServer;
            const address = server.address as NetAddress.InetAddress;
            const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
            const baseUrl = `http://${socketHost}:${address.port}`;
            const mcpUrl = `${baseUrl}/mcp/sap-ade`;

            const bridge = getActiveSapAdeMcpBridge();
            expect(bridge).toBeDefined();
            const token = bridge!.token;

            yield* Effect.promise(async () => {
              await bindWorktreeToMockSap(baseUrl, worktreeRoot, thread.id, mockSap.baseUrl);

              // Fallback check: skillMaterializer remains enabled by default on sap.attach.
              const materializedSkillPath = NodePath.join(
                worktreeRoot,
                ".agents",
                "skills",
                "takt-worktree",
                "SKILL.md",
              );
              const materializedAbapSkillPath = NodePath.join(
                worktreeRoot,
                ".agents",
                "skills",
                "takt-abap-coding",
                "SKILL.md",
              );
              expect(NodeFS.existsSync(materializedSkillPath)).toBe(true);
              expect(NodeFS.existsSync(materializedAbapSkillPath)).toBe(true);
              expect(
                NodeFS.existsSync(
                  NodePath.join(
                    worktreeRoot,
                    ".agents",
                    "skills",
                    "takt-abap-coding",
                    "references",
                    "naming.md",
                  ),
                ),
              ).toBe(true);

              const postMcp = async (
                payload: Record<string, unknown>,
                extraHeaders: Record<string, string> = {},
              ) =>
                await fetch(mcpUrl, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                    "x-sap-ade-worktree-root": worktreeRoot,
                    "x-sap-ade-thread-id": thread.id,
                    ...extraHeaders,
                  },
                  body: JSON.stringify(payload),
                });

              // 1. Direct POST /mcp/sap-ade: initialize negotiates 2025-11-25 & returns session headers + capabilities.
              const initRes = await postMcp({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-11-25",
                  capabilities: {},
                  clientInfo: { name: "test-http", version: "1.0.0" },
                },
              });
              expect(initRes.status).toBe(200);
              const sessionId = initRes.headers.get("mcp-session-id");
              expect(sessionId).toBeTruthy();
              expect(initRes.headers.get("mcp-protocol-version")).toBe("2025-11-25");
              const initBody = (await initRes.json()) as {
                readonly result: {
                  readonly protocolVersion: string;
                  readonly capabilities: {
                    readonly resources?: Record<string, unknown>;
                    readonly tasks?: {
                      readonly list?: Record<string, unknown>;
                      readonly cancel?: Record<string, unknown>;
                      readonly requests?: {
                        readonly tools?: { readonly call?: Record<string, unknown> };
                      };
                    };
                  };
                };
              };
              expect(initBody.result.protocolVersion).toBe("2025-11-25");
              expect(initBody.result.capabilities.resources).toEqual({ listChanged: false });
              expect(initBody.result.capabilities.tasks).toMatchObject({
                list: {},
                cancel: {},
                requests: { tools: { call: {} } },
              });

              const sessionHeaders = {
                "mcp-session-id": sessionId!,
                "mcp-protocol-version": "2025-11-25",
              };

              // Unsupported MCP-Protocol-Version header is rejected cleanly with 400 + JSON-RPC -32600.
              const badProtoRes = await postMcp(
                { jsonrpc: "2.0", id: 99, method: "ping", params: {} },
                { "mcp-protocol-version": "1999-01-01" },
              );
              expect(badProtoRes.status).toBe(400);
              expect(await badProtoRes.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 99,
                error: { code: -32600 },
              });

              // 2. resources/list & resources/read return the 3 embedded skills (takt-workflow, takt-abap-coding, takt-investigation).
              const resListResp = await postMcp(
                { jsonrpc: "2.0", id: 2, method: "resources/list", params: {} },
                sessionHeaders,
              );
              expect(resListResp.status).toBe(200);
              expect(resListResp.headers.get("mcp-session-id")).toBe(sessionId);
              const resListBody = (await resListResp.json()) as {
                readonly result: {
                  readonly resources: ReadonlyArray<{
                    readonly uri: string;
                    readonly mimeType?: string;
                  }>;
                };
              };
              const uris = resListBody.result.resources.map((entry) => entry.uri);
              expect(uris).toContain("skill://takt/takt-workflow");
              expect(uris).toContain("skill://takt/takt-abap-coding");
              expect(uris).toContain("skill://takt/takt-investigation");
              expect(uris).toHaveLength(27);
              expect(uris.filter((uri) => uri.startsWith("skill://takt/"))).toHaveLength(16);
              expect(uris.filter((uri) => uri.startsWith("ui://sap-ade/"))).toHaveLength(11);
              expect(uris.some((uri) => uri.startsWith("skill://sap-ade/"))).toBe(false);

              const templatesResp = await postMcp(
                { jsonrpc: "2.0", id: 21, method: "resources/templates/list", params: {} },
                sessionHeaders,
              );
              expect(templatesResp.status).toBe(200);
              const templatesBody = (await templatesResp.json()) as {
                readonly result: {
                  readonly resourceTemplates: ReadonlyArray<{
                    readonly uriTemplate: string;
                    readonly name?: string;
                  }>;
                };
              };
              expect(templatesBody.result.resourceTemplates).toMatchObject([
                { uriTemplate: "skill://takt/{slug}", name: "takt-skill" },
                { uriTemplate: "skill://takt/{slug}/{path}", name: "takt-skill-file" },
              ]);

              const toolsListResp = await postMcp(
                { jsonrpc: "2.0", id: 22, method: "tools/list", params: {} },
                sessionHeaders,
              );
              expect(toolsListResp.status).toBe(200);
              const toolsListBody = (await toolsListResp.json()) as {
                readonly result: {
                  readonly tools: ReadonlyArray<{
                    readonly name: string;
                    readonly execution?: { readonly taskSupport?: string };
                  }>;
                };
              };
              for (const taskTool of [
                "sap_run_unit_tests",
                "sap_where_used",
                "sap_source_search",
              ]) {
                expect(
                  toolsListBody.result.tools.find((t) => t.name === taskTool)?.execution,
                ).toEqual({ taskSupport: "optional" });
              }

              const readWorkflowResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 3,
                  method: "resources/read",
                  params: { uri: "skill://takt/takt-workflow" },
                },
                sessionHeaders,
              );
              expect(readWorkflowResp.status).toBe(200);
              const readWorkflowBody = (await readWorkflowResp.json()) as {
                readonly result: {
                  readonly contents: ReadonlyArray<{
                    readonly uri: string;
                    readonly mimeType: string;
                    readonly text: string;
                  }>;
                };
              };
              expect(readWorkflowBody.result.contents).toHaveLength(1);
              expect(readWorkflowBody.result.contents[0]).toMatchObject({
                uri: "skill://takt/takt-workflow",
                mimeType: "text/markdown",
              });
              expect(readWorkflowBody.result.contents[0]?.text.length).toBeGreaterThan(100);

              const readInvestigationResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 31,
                  method: "resources/read",
                  params: { uri: "skill://takt/takt-investigation" },
                },
                sessionHeaders,
              );
              expect(readInvestigationResp.status).toBe(200);
              expect(await readInvestigationResp.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 31,
                result: {
                  contents: [
                    {
                      uri: "skill://takt/takt-investigation",
                      mimeType: "text/markdown",
                    },
                  ],
                },
              });

              // Canonical reads carry no _meta.
              const readCanonicalAbapResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 32,
                  method: "resources/read",
                  params: { uri: "skill://takt/takt-abap-coding" },
                },
                sessionHeaders,
              );
              expect(readCanonicalAbapResp.status).toBe(200);
              const readCanonicalAbapBody = (await readCanonicalAbapResp.json()) as {
                readonly result: {
                  readonly contents: ReadonlyArray<{
                    readonly uri: string;
                    readonly mimeType: string;
                    readonly text: string;
                    readonly _meta?: unknown;
                  }>;
                };
              };
              expect(readCanonicalAbapBody.result.contents).toHaveLength(1);
              expect(readCanonicalAbapBody.result.contents[0]).toMatchObject({
                uri: "skill://takt/takt-abap-coding",
                mimeType: "text/markdown",
              });
              expect(readCanonicalAbapBody.result.contents[0]?._meta).toBeUndefined();
              const canonicalAbapText = readCanonicalAbapBody.result.contents[0]?.text;
              expect(canonicalAbapText?.length ?? 0).toBeGreaterThan(100);

              // Legacy skill://sap-ade aliases resolve to canonical content with echoed URI + _meta.
              const readLegacyAbapResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 33,
                  method: "resources/read",
                  params: { uri: "skill://sap-ade/abap-coding" },
                },
                sessionHeaders,
              );
              expect(readLegacyAbapResp.status).toBe(200);
              const readLegacyAbapBody = (await readLegacyAbapResp.json()) as {
                readonly result: {
                  readonly contents: ReadonlyArray<{
                    readonly uri: string;
                    readonly mimeType: string;
                    readonly text: string;
                    readonly _meta?: Record<string, unknown>;
                  }>;
                };
              };
              expect(readLegacyAbapBody.result.contents).toHaveLength(1);
              expect(readLegacyAbapBody.result.contents[0]).toMatchObject({
                uri: "skill://sap-ade/abap-coding",
                mimeType: "text/markdown",
                _meta: {
                  canonicalUri: "skill://takt/takt-abap-coding",
                  deprecatedAlias: true,
                },
              });
              expect(readLegacyAbapBody.result.contents[0]?.text).toBe(canonicalAbapText);

              const readLegacyAbapRefResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 34,
                  method: "resources/read",
                  params: { uri: "skill://sap-ade/abap-coding/references/naming.md" },
                },
                sessionHeaders,
              );
              expect(readLegacyAbapRefResp.status).toBe(200);
              expect(await readLegacyAbapRefResp.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 34,
                result: {
                  contents: [
                    {
                      uri: "skill://sap-ade/abap-coding/references/naming.md",
                      _meta: {
                        canonicalUri: "skill://takt/takt-abap-coding/references/naming.md",
                        deprecatedAlias: true,
                      },
                    },
                  ],
                },
              });

              // Missing canonical, unknown legacy, and removed legacy files return -32002.
              const missingResResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 4,
                  method: "resources/read",
                  params: { uri: "skill://takt/does-not-exist" },
                },
                sessionHeaders,
              );
              expect(missingResResp.status).toBe(200);
              expect(await missingResResp.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 4,
                error: {
                  code: -32002,
                  data: { uri: "skill://takt/does-not-exist" },
                },
              });

              for (const [id, uri] of [
                [41, "skill://sap-ade/sap-worktree"],
                [42, "skill://sap-ade/abap-repo-setup"],
                [43, "skill://sap-ade/does-not-exist"],
                [44, "skill://sap-ade/abap-coding/references/formatting.md"],
              ] as const) {
                const legacyMissingResp = await postMcp(
                  {
                    jsonrpc: "2.0",
                    id,
                    method: "resources/read",
                    params: { uri },
                  },
                  sessionHeaders,
                );
                expect(legacyMissingResp.status).toBe(200);
                expect(await legacyMissingResp.json()).toMatchObject({
                  jsonrpc: "2.0",
                  id,
                  error: {
                    code: -32002,
                    data: { uri },
                  },
                });
              }

              // 3. Policy check: mutating tool with task parameter is still rejected in read-only profile.
              const deniedTaskResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 5,
                  method: "tools/call",
                  params: {
                    name: "sap_checkout",
                    arguments: { type: "CLASS", name: "ZCL_DEMO" },
                    task: { ttl: 60_000 },
                  },
                },
                { ...sessionHeaders, "x-sap-ade-mcp-profile": "read-only" },
              );
              expect(deniedTaskResp.status).toBe(200);
              expect(await deniedTaskResp.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 5,
                error: { code: -32602 },
              });

              // 4. Task-augmented tools/call (sap_where_used) over POST /mcp/sap-ade:
              //    create -> tasks/get (working) -> tasks/list -> release SAP -> tasks/result (completed).
              const createTaskResp = await postMcp(
                {
                  jsonrpc: "2.0",
                  id: 6,
                  method: "tools/call",
                  params: {
                    name: "sap_where_used",
                    arguments: { name: "ZCL_DEMO", showWidget: true },
                    task: { ttl: 60_000 },
                  },
                },
                { ...sessionHeaders, "x-sap-ade-mcp-profile": "read-only" },
              );
              expect(createTaskResp.status).toBe(200);
              const createTaskBody = (await createTaskResp.json()) as {
                readonly result: {
                  readonly task: {
                    readonly taskId: string;
                    readonly status: string;
                    readonly ttl: number;
                    readonly pollInterval?: number;
                  };
                };
              };
              const taskId = createTaskBody.result.task.taskId;
              expect(taskId).toBeTruthy();
              expect(createTaskBody.result.task.status).toBe("working");
              expect(createTaskBody.result.task.ttl).toBe(60_000);

              await mockSap.whereUsedArrived;

              const getWorkingResp = await postMcp(
                { jsonrpc: "2.0", id: 7, method: "tasks/get", params: { taskId } },
                sessionHeaders,
              );
              expect(getWorkingResp.status).toBe(200);
              expect(await getWorkingResp.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 7,
                result: { taskId, status: "working" },
              });

              const listTasksResp = await postMcp(
                { jsonrpc: "2.0", id: 8, method: "tasks/list", params: {} },
                sessionHeaders,
              );
              expect(listTasksResp.status).toBe(200);
              const listTasksBody = (await listTasksResp.json()) as {
                readonly result: { readonly tasks: ReadonlyArray<{ readonly taskId: string }> };
              };
              expect(listTasksBody.result.tasks.some((entry) => entry.taskId === taskId)).toBe(
                true,
              );

              const resultPromise = postMcp(
                { jsonrpc: "2.0", id: 9, method: "tasks/result", params: { taskId } },
                sessionHeaders,
              );
              mockSap.releaseWhereUsed();
              const taskResultResp = await resultPromise;
              expect(taskResultResp.status).toBe(200);
              const taskResultBody = (await taskResultResp.json()) as {
                readonly result: {
                  readonly isError?: boolean;
                  readonly _meta?: Record<string, unknown>;
                  readonly structuredContent?: { readonly hitCount?: number };
                };
              };
              expect(taskResultBody.result.isError, JSON.stringify(taskResultBody.result)).not.toBe(
                true,
              );
              expect(taskResultBody.result._meta).toEqual({
                "io.modelcontextprotocol/related-task": { taskId },
                ui: {
                  env: "DEV",
                  resourceUri: "ui://sap-ade/where-used",
                },
              });
              expect(taskResultBody.result.structuredContent?.hitCount).toBe(1);

              // 5. End-to-end through mcp-stdio-bridge.mjs against the same real Go sidecar:
              //    initialize -> resources/read -> tools/call(task) -> blocked tasks/result + concurrent tasks/get & tasks/cancel.
              const stdio = spawnStdioBridge({
                cwd: worktreeRoot,
                scriptPath: bridge!.scriptPath,
                url: mcpUrl,
                token,
                threadId: thread.id,
              });

              const stdioInit = await stdio.send({
                jsonrpc: "2.0",
                id: 101,
                method: "initialize",
                params: { protocolVersion: "2025-11-25", capabilities: {} },
              });
              expect(stdioInit).toMatchObject({
                jsonrpc: "2.0",
                id: 101,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: {
                    resources: { listChanged: false },
                    tasks: { list: {}, cancel: {} },
                  },
                },
              });

              const stdioSkill = await stdio.send({
                jsonrpc: "2.0",
                id: 102,
                method: "resources/read",
                params: { uri: "skill://takt/takt-abap-coding" },
              });
              expect(stdioSkill).toMatchObject({
                jsonrpc: "2.0",
                id: 102,
                result: {
                  contents: [
                    {
                      uri: "skill://takt/takt-abap-coding",
                      mimeType: "text/markdown",
                    },
                  ],
                },
              });

              const stdioStartTask = await stdio.send({
                jsonrpc: "2.0",
                id: 103,
                method: "tools/call",
                params: {
                  name: "sap_run_unit_tests",
                  arguments: { type: "CLASS", name: "ZCL_DEMO" },
                  task: { ttl: 60_000 },
                },
              });
              const unitTaskId = (
                stdioStartTask as {
                  readonly result: { readonly task: { readonly taskId: string } };
                }
              ).result.task.taskId;
              expect(unitTaskId).toBeTruthy();

              await mockSap.unitTestArrived;

              // Hold tasks/result in flight, then concurrently poll tasks/get and cancel via tasks/cancel.
              const stdioResultPromise = stdio.send({
                jsonrpc: "2.0",
                id: 104,
                method: "tasks/result",
                params: { taskId: unitTaskId },
              });

              const stdioPoll = await stdio.send({
                jsonrpc: "2.0",
                id: 105,
                method: "tasks/get",
                params: { taskId: unitTaskId },
              });
              expect(stdioPoll).toMatchObject({
                jsonrpc: "2.0",
                id: 105,
                result: { taskId: unitTaskId, status: "working" },
              });

              const stdioCancel = await stdio.send({
                jsonrpc: "2.0",
                id: 106,
                method: "tasks/cancel",
                params: { taskId: unitTaskId },
              });
              expect(stdioCancel).toMatchObject({
                jsonrpc: "2.0",
                id: 106,
                result: { taskId: unitTaskId, status: "cancelled" },
              });

              const stdioCancelledResult = await stdioResultPromise;
              expect(stdioCancelledResult).toMatchObject({
                jsonrpc: "2.0",
                id: 104,
                error: { code: -32800 },
              });

              mockSap.releaseUnitTest();
              expect(await stdio.close()).toBe(0);
            });
          }),
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
