// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure, effecttsgo/global-fetch-in-effect, effecttsgo/global-fetch -- End-to-end MCP outputSchema & structuredContent test against the real bundled Go sap-ade-sidecar binary.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type {
  AgentMcpSpilledResult,
  McpToolCallResult,
  SapAdeAgentToolDefinition,
} from "@sap-ade/core";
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import {
  getActiveSapAdeMcpBridge,
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
} from "./mcpSeam.ts";
import {
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_MCP_ROLE_PROFILES,
  filterSapAdeAgentTools,
} from "./mcpToolCatalog.ts";
import { makeSapAdeHttpLayer, type SapAdeHttpLayerOptions } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];
const children: Array<NodeChildProcess.ChildProcess> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-mcp-output-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  for (const dispose of disposers.splice(0)) await dispose();
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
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

let gitTemplateDir = "";

beforeAll(() => {
  gitTemplateDir = makeTestTempDir("sap-ade-mcp-output-git-template-");
  const runGit = (args: ReadonlyArray<string>) => {
    const result = NodeChildProcess.spawnSync("git", args, {
      cwd: gitTemplateDir,
      encoding: "utf8",
      env: {
        ...NodeProcess.env,
        GIT_AUTHOR_NAME: "Test User",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test User",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
  };
  runGit(["init", "-q"]);
  NodeFS.writeFileSync(
    NodePath.join(gitTemplateDir, "zcl_demo.clas.abap"),
    "class zcl_demo definition public.\nendclass.\n",
    "utf8",
  );
  runGit(["add", "."]);
  runGit(["commit", "-q", "-m", "init"]);
});

afterAll(() => {
  if (gitTemplateDir) {
    NodeFS.rmSync(gitTemplateDir, { recursive: true, force: true });
  }
});

const initGitRepo = (directory: string): void => {
  NodeFS.cpSync(gitTemplateDir, directory, { recursive: true, force: true });
};

const makeHost = (options: {
  readonly projects: ReadonlyArray<{
    readonly projectRoot: string;
    readonly thread: SapAdeThreadRecord;
  }>;
  readonly stateDir: string;
  readonly secretsDir: string;
}): SapAdeHostServicesShape => {
  const secretEntries = new Map<string, Uint8Array>();
  return {
    mode: "web",
    stateDir: options.stateDir,
    secretsDir: options.secretsDir,
    authenticateHttp: () =>
      Effect.succeed({
        sessionId: "session-mcp-output",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    authenticateWsUpgrade: () =>
      Effect.succeed({
        sessionId: "session-mcp-output",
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
      Effect.succeed(
        options.projects.map(({ projectRoot, thread }) => ({
          id: thread.projectId,
          title: "SAP MCP Output Project",
          workspaceRoot: projectRoot,
          deletedAt: null,
        })),
      ),
    listActiveThreads: () => Effect.succeed(options.projects.map(({ thread }) => thread)),
    findThread: (id) =>
      Effect.succeed(options.projects.find(({ thread }) => thread.id === id)?.thread ?? null),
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

const bindDevProfile = async (
  handler: (request: Request) => Promise<Response>,
  worktreePath: string,
  threadId: string,
): Promise<string> => {
  const mockSap = NodeHttp.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/system/systems") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ id: "DEV", client: "100", label: "DEV 100" }]));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ide/transports") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: 404 }));
  });
  await new Promise<void>((resolve) => mockSap.listen(0, "127.0.0.1", resolve));
  const addr = mockSap.address();
  if (addr === null || typeof addr === "string") {
    mockSap.close();
    throw new Error("Mock SAP server failed to bind");
  }
  const mockSapBaseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const rpc = async <T>(method: string, params: Record<string, unknown>) => {
      const res = await handler(
        new Request(`http://localhost/api/sap-ade/rpc/${method}`, {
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
        }),
      );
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
      readonly profiles?: ReadonlyArray<{ readonly id: string }>;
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
    return profileId as string;
  } finally {
    await new Promise<void>((resolve) => mockSap.close(() => resolve()));
  }
};

const assertWrappedOutputSchema = (tool: SapAdeAgentToolDefinition): void => {
  expect(tool.outputSchema, `${tool.name} missing outputSchema`).toMatchObject({
    type: "object",
    oneOf: [
      expect.objectContaining({ type: "object" }),
      expect.objectContaining({
        type: "object",
        properties: expect.objectContaining({
          spilled: { type: "boolean", const: true },
        }),
      }),
      expect.objectContaining({
        type: "object",
        properties: expect.objectContaining({
          structuredContentTruncated: { type: "boolean", const: true },
        }),
      }),
    ],
  });
};

const frameContentLength = (message: unknown): Buffer => {
  const body = JSON.stringify(message);
  return Buffer.concat([
    Buffer.from(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`, "latin1"),
    Buffer.from(body, "utf8"),
  ]);
};

interface StdioClient {
  readonly request: (
    id: number,
    method: string,
    params?: unknown,
    framing?: "content-length" | "ndjson",
  ) => Promise<Record<string, unknown>>;
}

const spawnStdioBridgeClient = (options: {
  readonly cwd: string;
  readonly scriptPath: string;
  readonly url: string;
  readonly token: string;
  readonly extraEnv?: Record<string, string>;
}): StdioClient => {
  const child = NodeChildProcess.spawn(NodeProcess.execPath, [options.scriptPath], {
    cwd: options.cwd,
    env: {
      ...NodeProcess.env,
      SAP_ADE_MCP_URL: options.url,
      SAP_ADE_MCP_TOKEN: options.token,
      ...options.extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);

  const responses = new Map<number, Record<string, unknown>>();
  const waiters = new Map<number, (message: Record<string, unknown>) => void>();
  let stderr = "";
  let partial = "";
  let exited: number | null = null;

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.on("exit", (code) => {
    exited = code ?? 1;
  });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    partial += chunk;
    for (;;) {
      const newline = partial.indexOf("\n");
      if (newline === -1) break;
      const line = partial.slice(0, newline).trim();
      partial = partial.slice(newline + 1);
      if (!line) continue;
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const id = typeof parsed.id === "number" ? parsed.id : undefined;
      if (id === undefined) continue;
      const waiter = waiters.get(id);
      if (waiter !== undefined) {
        waiters.delete(id);
        waiter(parsed);
      } else {
        responses.set(id, parsed);
      }
    }
  });

  return {
    request: (id, method, params, framing = "content-length") =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const existing = responses.get(id);
        if (existing !== undefined) {
          responses.delete(id);
          resolve(existing);
          return;
        }
        if (exited !== null) {
          reject(new Error(`mcp-stdio-bridge exited early (${exited}): ${stderr}`));
          return;
        }
        const onExit = (code: number | null) => {
          waiters.delete(id);
          reject(new Error(`mcp-stdio-bridge exited (${code}) before id=${id}: ${stderr}`));
        };
        waiters.set(id, (message) => {
          child.off("exit", onExit);
          resolve(message);
        });
        child.once("exit", onExit);

        const payload =
          params === undefined
            ? { jsonrpc: "2.0", id, method }
            : { jsonrpc: "2.0", id, method, params };
        if (framing === "ndjson") {
          child.stdin?.write(`${JSON.stringify(payload)}\n`);
        } else {
          child.stdin?.write(frameContentLength(payload));
        }
      }),
  };
};

describe("SAP ADE MCP outputSchema & structuredContent (real Go sidecar)", () => {
  it.live(
    "propagates outputSchema in tools/list across all role profiles and structuredContent in tools/call over POST /mcp/sap-ade",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
        yield* Effect.promise(async () => {
          const projectRoot = makeRoot();
          const stateDir = makeRoot();
          const secretsDir = makeRoot();
          initGitRepo(projectRoot);
          const thread: SapAdeThreadRecord = {
            id: "thread-output-http" as ThreadId,
            projectId: "project-output-http" as ProjectId,
            title: "MCP Output Schema HTTP Thread",
            worktreePath: projectRoot,
            branch: "main",
            archivedAt: null,
            deletedAt: null,
          };

          const host = makeHost({
            projects: [{ projectRoot, thread }],
            stateDir,
            secretsDir,
          });
          const built = HttpRouter.toWebHandler(
            makeSapAdeHttpLayer().pipe(
              Layer.provide(flagsLayer()),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true },
          );
          disposers.push(built.dispose);
          await built.ready();

          const bridge = getActiveSapAdeMcpBridge();
          expect(bridge).toBeDefined();

          const postMcp = async (
            body: Record<string, unknown>,
            extraHeaders: Record<string, string> = {},
          ) => {
            const response = await built.handler(
              new Request("http://localhost/mcp/sap-ade", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${bridge!.token}`,
                  "x-sap-ade-worktree-root": projectRoot,
                  "x-sap-ade-thread-id": thread.id,
                  "content-type": "application/json",
                  ...extraHeaders,
                },
                body: JSON.stringify(body),
              }),
            );
            expect(response.status).toBe(200);
            return (await response.json()) as Record<string, unknown>;
          };

          // 1. tools/list in full profile returns the Go sidecar's baseline tools with wrapped outputSchema
          const fullList = (await postMcp({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
          })) as { readonly result: { readonly tools: ReadonlyArray<SapAdeAgentToolDefinition> } };
          const catalogNames = new Set(SAP_ADE_AGENT_TOOLS.map((entry) => entry.name));
          const fullToolNames = fullList.result.tools.map((entry) => entry.name);
          expect(fullList.result.tools.length).toBeGreaterThanOrEqual(26);
          expect(new Set(fullToolNames).size).toBe(fullList.result.tools.length);
          expect(catalogNames.has("sap_change_package")).toBe(true);
          for (const tool of fullList.result.tools) {
            assertWrappedOutputSchema(tool);
          }

          // Spot-check Go-emitted outputSchemas (including sap_read_message_class, sap_class_overview, sap_change_package)
          const byName = new Map(fullList.result.tools.map((entry) => [entry.name, entry]));
          const changePackageTool = byName.get("sap_change_package");
          if (changePackageTool !== undefined) {
            expect(changePackageTool.annotations).toMatchObject({ readOnlyHint: false });
            assertWrappedOutputSchema(changePackageTool);
            const changePackageSchema = changePackageTool.outputSchema as
              | { readonly oneOf?: ReadonlyArray<Record<string, unknown>> }
              | undefined;
            expect(changePackageSchema?.oneOf?.[0]).toMatchObject({
              type: "object",
              required: expect.arrayContaining([
                "status",
                "dryRun",
                "env",
                "objectType",
                "objectName",
                "oldPackage",
                "newPackage",
                "preview",
                "nextStep",
              ]),
            });
          }
          const messageClassTool = byName.get("sap_read_message_class");
          expect(messageClassTool).toBeDefined();
          expect(messageClassTool?.annotations).toMatchObject({ readOnlyHint: true });
          const messageClassSchema = messageClassTool?.outputSchema as
            | { readonly oneOf?: ReadonlyArray<Record<string, unknown>> }
            | undefined;
          expect(messageClassSchema?.oneOf?.[0]).toMatchObject({
            type: "object",
            properties: expect.objectContaining({
              name: { type: "string" },
              type: { type: "string" },
              language: { type: "string" },
              messages: expect.objectContaining({ type: "array" }),
            }),
            required: ["name", "type", "language", "messages"],
          });

          const overviewTool = byName.get("sap_class_overview");
          expect(overviewTool).toBeDefined();
          const overviewSchema = overviewTool?.outputSchema as
            | { readonly oneOf?: ReadonlyArray<Record<string, unknown>> }
            | undefined;
          expect(overviewSchema?.oneOf?.[0]).toMatchObject({
            properties: expect.objectContaining({
              subClasses: expect.anything(),
              implementingClasses: expect.anything(),
            }),
          });

          // 2. Every role profile matches adapter catalog filtering 1:1 for known tools and preserves outputSchema
          const knownFullTools = fullList.result.tools.filter((entry) =>
            catalogNames.has(entry.name),
          );
          for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
            const profiledList = (await postMcp(
              { jsonrpc: "2.0", id: 10, method: "tools/list" },
              { "x-sap-ade-mcp-profile": profile },
            )) as { readonly result: { readonly tools: ReadonlyArray<SapAdeAgentToolDefinition> } };
            const bugReportTool = knownFullTools.find((entry) => entry.name === "sap_report_bug");
            const bugReportIsReadOnlyInBinary =
              (bugReportTool?.annotations as { readonly readOnlyHint?: boolean } | undefined)
                ?.readOnlyHint === true;
            const expectedKnownNames = filterSapAdeAgentTools(knownFullTools, profile)
              .filter(
                (entry) =>
                  !(
                    profile === "read-only" &&
                    entry.name === "sap_report_bug" &&
                    !bugReportIsReadOnlyInBinary
                  ),
              )
              .map((entry) => entry.name);
            const actualKnownNames = profiledList.result.tools
              .filter((entry) => catalogNames.has(entry.name))
              .map((entry) => entry.name);
            expect(actualKnownNames, `profile=${profile}`).toEqual(expectedKnownNames);
            for (const tool of profiledList.result.tools) {
              assertWrappedOutputSchema(tool);
              if (profile === "read-only") {
                expect(tool.annotations, `${tool.name} in read-only`).toMatchObject({
                  readOnlyHint: true,
                });
              }
            }
          }

          // 3. sap_read_message_class is blocked in cts-ops profile
          const blockedMsgClass = (await postMcp(
            {
              jsonrpc: "2.0",
              id: 11,
              method: "tools/call",
              params: { name: "sap_read_message_class", arguments: { name: "ZMSG" } },
            },
            { "x-sap-ade-mcp-profile": "cts-ops" },
          )) as { readonly error?: { readonly code: number; readonly message: string } };
          expect(blockedMsgClass.error?.code).toBe(-32602);
          expect(blockedMsgClass.error?.message).toContain("sap_read_message_class");

          // 4. tools/call returns structuredContent matching content[0].text for sap_task_context,
          //    fails closed on unbound sap_format, runs worker state CAS, and formats once DEV-bound.
          const taskCtxRes = (await postMcp({
            jsonrpc: "2.0",
            id: 20,
            method: "tools/call",
            params: { name: "sap_task_context", arguments: {} },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(taskCtxRes.result.isError).not.toBe(true);
          expect(taskCtxRes.result.content[0]?.type).toBe("text");
          expect(taskCtxRes.result.structuredContent).toEqual(
            JSON.parse(taskCtxRes.result.content[0]!.text),
          );
          expect(taskCtxRes.result.structuredContent).toMatchObject({
            bound: false,
            workspaceId: expect.any(String),
            worktreeRoot: expect.any(String),
            name: expect.any(String),
            branch: expect.any(String),
          });

          // Unbound worktree resolves to UNKNOWN env and fails closed instead of falling back to DEV.
          const unboundFormatRes = (await postMcp({
            jsonrpc: "2.0",
            id: 201,
            method: "tools/call",
            params: {
              name: "sap_format",
              arguments: { paths: ["zcl_demo.clas.abap"], write: false },
            },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(unboundFormatRes.result.isError).toBe(true);

          // Transactional worker state tools work even before SAP profile binding.
          const stateGetInitial = (await postMcp({
            jsonrpc: "2.0",
            id: 202,
            method: "tools/call",
            params: { name: "state_get", arguments: { key: "sync_step" } },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(stateGetInitial.result.isError).not.toBe(true);
          expect(stateGetInitial.result.structuredContent).toMatchObject({
            found: false,
            key: "sync_step",
            version: 0,
          });

          const stateCasCreate = (await postMcp({
            jsonrpc: "2.0",
            id: 203,
            method: "tools/call",
            params: {
              name: "state_cas",
              arguments: { key: "sync_step", value: { phase: "v1.6.0" }, expectedVersion: 0 },
            },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(stateCasCreate.result.isError).not.toBe(true);
          expect(stateCasCreate.result.structuredContent).toMatchObject({
            applied: true,
            conflict: false,
            version: 1,
            currentVersion: 1,
          });

          const stateCasConflict = (await postMcp({
            jsonrpc: "2.0",
            id: 204,
            method: "tools/call",
            params: {
              name: "state_cas",
              arguments: { key: "sync_step", value: { phase: "stale" }, expectedVersion: 0 },
            },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(stateCasConflict.result.isError).not.toBe(true);
          expect(stateCasConflict.result.structuredContent).toMatchObject({
            applied: false,
            conflict: true,
            currentVersion: 1,
          });

          const stateHistory = (await postMcp({
            jsonrpc: "2.0",
            id: 205,
            method: "tools/call",
            params: { name: "state_history", arguments: { key: "sync_step", limit: 10 } },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(stateHistory.result.isError).not.toBe(true);
          expect(stateHistory.result.structuredContent).toMatchObject({
            key: "sync_step",
            count: 1,
          });

          await bindDevProfile(built.handler, projectRoot, thread.id);

          const formatRes = (await postMcp({
            jsonrpc: "2.0",
            id: 21,
            method: "tools/call",
            params: {
              name: "sap_format",
              arguments: { paths: ["zcl_demo.clas.abap"], write: false, includeDiff: true },
            },
          })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
          expect(formatRes.result.isError).not.toBe(true);
          expect(formatRes.result.structuredContent).toEqual(
            JSON.parse(formatRes.result.content[0]!.text),
          );
          expect(formatRes.result.structuredContent).toMatchObject({
            write: false,
            indentSize: expect.any(Number),
            keywordCase: expect.any(String),
            changedCount: expect.any(Number),
            writtenCount: 0,
            diffTruncated: expect.any(Boolean),
            files: [expect.objectContaining({ path: "zcl_demo.clas.abap" })],
          });
        });
      }),
  );

  it.live(
    "preserves outputSchema and inline structuredContent end-to-end through mcp-stdio-bridge.mjs",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;

        const projectRoot = makeRoot();
        const stateDir = makeRoot();
        const secretsDir = makeRoot();
        initGitRepo(projectRoot);
        const thread: SapAdeThreadRecord = {
          id: "thread-output-stdio" as ThreadId,
          projectId: "project-output-stdio" as ProjectId,
          title: "MCP Output Schema Stdio Thread",
          worktreePath: projectRoot,
          branch: "main",
          archivedAt: null,
          deletedAt: null,
        };
        const host = makeHost({ projects: [{ projectRoot, thread }], stateDir, secretsDir });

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
            const bridge = getActiveSapAdeMcpBridge();
            expect(bridge).toBeDefined();
            const bridgeUrl = `http://${socketHost}:${address.port}/mcp/sap-ade`;

            yield* Effect.promise(async () => {
              const stdio = spawnStdioBridgeClient({
                cwd: projectRoot,
                scriptPath: bridge!.scriptPath,
                url: bridgeUrl,
                token: bridge!.token,
                extraEnv: { T3CODE_THREAD_ID: thread.id },
              });

              const init = await stdio.request(1, "initialize", {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "mcp-output-test", version: "1.0.0" },
              });
              expect(init).toMatchObject({
                jsonrpc: "2.0",
                id: 1,
                result: { serverInfo: { name: "sap-ade" } },
              });

              const stdioList = (await stdio.request(2, "tools/list", {}, "ndjson")) as {
                readonly result: { readonly tools: ReadonlyArray<SapAdeAgentToolDefinition> };
              };
              expect(stdioList.result.tools.length).toBeGreaterThanOrEqual(26);
              expect(new Set(stdioList.result.tools.map((entry) => entry.name)).size).toBe(
                stdioList.result.tools.length,
              );
              for (const tool of stdioList.result.tools) {
                assertWrappedOutputSchema(tool);
              }

              // Compare directly against HTTP POST /mcp/sap-ade to prove mcp-stdio-bridge strips nothing
              const httpListRes = await fetch(bridgeUrl, {
                method: "POST",
                headers: {
                  authorization: `Bearer ${bridge!.token}`,
                  "x-sap-ade-worktree-root": projectRoot,
                  "x-sap-ade-thread-id": thread.id,
                  "content-type": "application/json",
                  connection: "close",
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
              });
              expect(httpListRes.status).toBe(200);
              const httpList = (await httpListRes.json()) as {
                readonly result: { readonly tools: ReadonlyArray<SapAdeAgentToolDefinition> };
              };
              expect(stdioList.result.tools).toEqual(httpList.result.tools);

              // Inline tools/call: sap_task_context
              const taskCall = (await stdio.request(3, "tools/call", {
                name: "sap_task_context",
                arguments: {},
              })) as { readonly result: McpToolCallResult<Record<string, unknown>> };
              expect(taskCall.result.isError).not.toBe(true);
              expect(taskCall.result.structuredContent).toEqual(
                JSON.parse(taskCall.result.content[0]!.text),
              );
              expect(taskCall.result.structuredContent).toMatchObject({
                bound: false,
                workspaceId: expect.any(String),
              });

              await bindDevProfile(
                (req) => {
                  const headers = new Headers(req.headers);
                  headers.set("connection", "close");
                  return fetch(
                    req.url.replace("http://localhost", `http://${socketHost}:${address.port}`),
                    {
                      method: req.method,
                      headers,
                      body: req.body,
                      // @ts-expect-error -- Node fetch duplex option for Request stream bodies
                      duplex: "half",
                    },
                  );
                },
                projectRoot,
                thread.id,
              );

              // Inline tools/call: sap_format on local ABAP file
              const formatCall = (await stdio.request(
                4,
                "tools/call",
                {
                  name: "sap_format",
                  arguments: { paths: ["zcl_demo.clas.abap"], write: false },
                },
                "ndjson",
              )) as { readonly result: McpToolCallResult<Record<string, unknown>> };
              expect(formatCall.result.isError).not.toBe(true);
              expect(formatCall.result.structuredContent).toEqual(
                JSON.parse(formatCall.result.content[0]!.text),
              );
              expect(formatCall.result.structuredContent).toMatchObject({
                write: false,
                files: [expect.objectContaining({ path: "zcl_demo.clas.abap" })],
              });
            });
          }),
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.live(
    "preserves spilled structuredContent envelopes end-to-end through mcp-stdio-bridge.mjs",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;

        const projectRoot = makeRoot();
        const stateDir = makeRoot();
        const secretsDir = makeRoot();
        initGitRepo(projectRoot);
        const thread: SapAdeThreadRecord = {
          id: "thread-output-spill" as ThreadId,
          projectId: "project-output-spill" as ProjectId,
          title: "MCP Output Schema Spill Thread",
          worktreePath: projectRoot,
          branch: "main",
          archivedAt: null,
          deletedAt: null,
        };
        const host = makeHost({ projects: [{ projectRoot, thread }], stateDir, secretsDir });
        const options: SapAdeHttpLayerOptions = {
          wsPingIntervalMs: 60_000,
          mcpSpillThresholdBytes: 64,
        };

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              HttpRouter.serve(
                makeSapAdeHttpLayer(options).pipe(
                  Layer.provide(flagsLayer()),
                  Layer.provide(Layer.succeed(SapAdeHostServices, host)),
                ),
                { disableLogger: true, disableListenLog: true },
              ),
            );
            const server = yield* HttpServer.HttpServer;
            const address = server.address as NetAddress.InetAddress;
            const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
            const bridge = getActiveSapAdeMcpBridge();
            expect(bridge).toBeDefined();
            const bridgeUrl = `http://${socketHost}:${address.port}/mcp/sap-ade`;

            yield* Effect.promise(async () => {
              await bindDevProfile(
                (req) =>
                  fetch(
                    req.url.replace("http://localhost", `http://${socketHost}:${address.port}`),
                    {
                      method: req.method,
                      headers: req.headers,
                      body: req.body,
                      // @ts-expect-error -- Node fetch duplex option for Request stream bodies
                      duplex: "half",
                    },
                  ),
                projectRoot,
                thread.id,
              );

              const stdio = spawnStdioBridgeClient({
                cwd: projectRoot,
                scriptPath: bridge!.scriptPath,
                url: bridgeUrl,
                token: bridge!.token,
                extraEnv: { T3CODE_THREAD_ID: thread.id },
              });

              const spilledCall = (await stdio.request(10, "tools/call", {
                name: "sap_format",
                arguments: { paths: ["zcl_demo.clas.abap"], write: false, includeDiff: true },
              })) as { readonly result: McpToolCallResult<AgentMcpSpilledResult> };
              expect(spilledCall.result.isError).not.toBe(true);
              expect(spilledCall.result.structuredContent).toEqual(
                JSON.parse(spilledCall.result.content[0]!.text),
              );
              expect(spilledCall.result.structuredContent).toMatchObject({
                spilled: true,
                tool: "sap_format",
                id: expect.any(String),
                filePath: expect.stringContaining(".sap-ade/context/"),
                sizeBytes: expect.any(Number),
                payloadBytes: expect.any(Number),
                format: "json",
                metadata: expect.any(Object),
                preview: expect.any(String),
                hint: expect.any(String),
              });
            });
          }),
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
