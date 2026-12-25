// oxlint-disable effecttsgo/node-builtin-import -- Tests spawn a real mock Node daemon in a temp directory.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";

import type { SecretStorePort, WorkspacePort } from "@sap-ade/core/ports";
import {
  createSapAdeGoHostClient,
  GO_HOST_PROTOCOL_VERSION,
  GoHostJsonRpcError,
  type GoHostEditorOpenLocalFileParams,
  type GoHostEditorOpenSapViewParams,
  type GoHostLogParams,
  type GoHostUiNotifyParams,
  type GoHostUiOpenPanelParams,
  type GoHostUiStatusBarParams,
  type SapAdeGoHostClient,
} from "./goHostClient.ts";
import { runWithSapAdeRpcCaller, sapAdeRpcCallerStore } from "./ports/workspaceT3.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const MOCK_DAEMON_SOURCE = `
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pendingReverse = new Map();
let reverseSeq = 0;

let initParams = null;
const receivedNotifications = [];
const cancelledIds = [];
const receivedErrors = [];
const inflightCancellable = new Map();
const readFocusBarriers = new Map();
const settings = { agentMcp: { enabled: true }, mcpRoleProfile: "full" };

const send = (obj) => {
  process.stdout.write(JSON.stringify(obj) + "\\n");
};

const callHost = (method, params) => {
  const id = "g-" + (++reverseSeq);
  return new Promise((resolve, reject) => {
    pendingReverse.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
};

const handleRequest = async (req) => {
  const { id, method, params } = req;

  if (method === "initialize") {
    initParams = params;
    const includeCommands = params?.capabilities?.registerCommands === true;
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "1.0",
        coreVersion: "0.6.0-test",
        rpcManifest: [
          { method: "sap.context", access: "read-only", stateful: false },
          { method: "sap.diff.approve", access: "operate", stateful: true },
        ],
        mcpTools: [
          {
            name: "sap_task_context",
            description: "Read SAP task context",
            inputSchema: { type: "object", properties: {} },
            outputSchema: {
              type: "object",
              properties: { bound: { type: "boolean" } },
              required: ["bound"],
            },
          },
          {
            name: "sap_where_used",
            description: "Find cross-references",
            inputSchema: { type: "object", properties: {} },
            execution: { taskSupport: "optional" },
          },
        ],
        ...(includeCommands ? { commands: ["sap.openWorktree", "sap.toggleAgentMcp"] } : {}),
      },
    });
    return;
  }

  if (method === "command.execute") {
    if (params?.name === "sap.toggleAgentMcp") {
      send({ jsonrpc: "2.0", id, result: { ok: true, enabled: false } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Unknown command: " + String(params?.name ?? "") },
    });
    return;
  }

  if (method === "shutdown") {
    send({ jsonrpc: "2.0", id, result: { ok: true } });
    process.stdin.once("end", () => process.exit(0));
    return;
  }

  if (method === "settings.getAll") {
    send({ jsonrpc: "2.0", id, result: { values: { ...settings } } });
    return;
  }

  if (method === "settings.set") {
    settings[params.key] = params.value;
    send({ jsonrpc: "2.0", id, result: { ok: true } });
    return;
  }

  if (method === "mcp.request") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        response: {
          jsonrpc: "2.0",
          id: params.message.id,
          result: {
            echoedIdentity: params.identity,
            echoedMethod: params.message.method,
          },
        },
      },
    });
    return;
  }

  if (method === "audit.query") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        schemaVersion: 1,
        events: [],
        total: 0,
        hasMore: false,
        facets: {
          threads: params.threadId ? [params.threadId] : [],
          tools: [],
          operations: [],
        },
      },
    });
    return;
  }

  if (method === "rpc.call") {
    const rpcMethod = params.method;
    const rpcParams = params.params ?? {};

    if (rpcMethod === "test.inspectInit") {
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { initParams, argv: process.argv.slice(2) } } });
      return;
    }

    if (rpcMethod === "test.inspectState") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          ok: true,
          data: { receivedNotifications, cancelledIds, receivedErrors },
        },
      });
      return;
    }

    if (rpcMethod === "test.reverseAll") {
      const delayMs = typeof rpcParams.delayMs === "number" ? rpcParams.delayMs : 0;
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      const [
        protectionStatus,
        setRes,
        getRes,
        delRes,
        projects,
        workspaces,
        focused,
        created,
        opened,
      ] = await Promise.all([
        callHost("host.secrets.protectionStatus", {}),
        callHost("host.secrets.set", { key: "sap-login-1", value: "s3cr3t" }),
        callHost("host.secrets.get", { key: "sap-login-1" }),
        callHost("host.secrets.delete", { key: "sap-login-1" }),
        callHost("host.workspace.listProjects", {}),
        callHost("host.workspace.listWorkspaces", {}),
        callHost("host.workspace.readFocusedContext", {}),
        callHost("host.workspace.createWorktree", {
          projectId: "proj-1",
          hostId: "local",
          name: "SAP-42",
          baseBranch: "refs/heads/main",
        }),
        callHost("host.workspace.openWorkspace", { workspaceId: "wt-1" }),
      ]);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          ok: true,
          data: {
            tag: rpcParams.tag,
            protectionStatus,
            setRes,
            getRes,
            delRes,
            projects,
            workspaces,
            focused,
            created,
            opened,
          },
        },
      });
      return;
    }

    if (rpcMethod === "test.reverseErrors") {
      const results = {};
      for (const [label, m, p] of [
        ["unknown", "host.unknown.method", {}],
        ["invalidParams", "host.secrets.get", { key: "" }],
        ["portThrow", "host.secrets.get", { key: "throw-secret" }],
      ]) {
        try {
          await callHost(m, p);
          results[label] = { ok: true };
        } catch (err) {
          results[label] = { ok: false, code: err.code, message: err.message };
        }
      }
      send({ jsonrpc: "2.0", id, result: { ok: true, data: results } });
      return;
    }

    if (rpcMethod === "test.readFocus") {
      const barrierKey = typeof rpcParams.barrierKey === "string" ? rpcParams.barrierKey : null;
      const barrierCount = typeof rpcParams.barrierCount === "number" ? rpcParams.barrierCount : 0;
      const awaitBarrier = async (phase) => {
        if (!barrierKey || barrierCount < 2) return;
        const key = barrierKey + ":" + phase;
        let state = readFocusBarriers.get(key);
        if (!state) {
          let release;
          const promise = new Promise((r) => {
            release = r;
          });
          state = { count: 0, promise, release };
          readFocusBarriers.set(key, state);
        }
        state.count += 1;
        if (state.count >= barrierCount) {
          readFocusBarriers.delete(key);
          state.release();
        } else {
          await state.promise;
        }
      };
      await awaitBarrier("before");
      const delayMs = typeof rpcParams.delayMs === "number" ? rpcParams.delayMs : 0;
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      const reverseParams = rpcParams.correlate === true ? { requestId: id } : {};
      const focused = await callHost("host.workspace.readFocusedContext", reverseParams);
      await awaitBarrier("after");
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { focused } } });
      return;
    }

    if (rpcMethod === "test.echo") {
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { echo: rpcParams, caller: params.caller } } });
      return;
    }

    if (rpcMethod === "test.hangCancellable") {
      inflightCancellable.set(id, { replyOnCancel: rpcParams.replyOnCancel !== false });
      return;
    }

    if (rpcMethod === "test.emitAllPushes") {
      send({
        jsonrpc: "2.0",
        method: "ui.event",
        params: {
          topic: "sap.operations.changed",
          payload: { workspaceId: "wt-1", password: "top-secret-password", note: "Authorization: Bearer tok123" },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "ui.notify",
        params: { title: "Published", body: "Transport DEVK900001", tone: "success" },
      });
      send({
        jsonrpc: "2.0",
        method: "ui.statusBar",
        params: { items: [{ id: "sap-target", text: "DEV 100", visible: true, tone: "success" }] },
      });
      send({
        jsonrpc: "2.0",
        method: "ui.openPanel",
        params: { panel: "operations", workspaceId: "wt-1", threadId: "th-1" },
      });
      send({
        jsonrpc: "2.0",
        method: "editor.openLocalFile",
        params: { workspaceId: "wt-1", relativePath: "src/zcl_demo.clas.abap", readonly: true },
      });
      send({
        jsonrpc: "2.0",
        method: "editor.openSapView",
        params: {
          workspaceId: "wt-1",
          viewKind: "diff",
          snapshotPath: ".sap-ade-diffs/snap-1.json",
          viewId: "v-1",
          token: "tok-1",
          document: { lines: 10 },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "host.log",
        params: { level: "warn", message: "Using password=hunter2", meta: { token: "abc", ok: true } },
      });
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { emitted: 7 } } });
      return;
    }

    if (rpcMethod === "test.emitOversizedThenOk") {
      const huge = "x".repeat(4096);
      send({ jsonrpc: "2.0", method: "ui.notify", params: { title: huge } });
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { recovered: true } } });
      return;
    }

    if (rpcMethod === "test.oversizedResponse") {
      const huge = "y".repeat(4096);
      send({ jsonrpc: "2.0", id, result: { ok: true, data: { blob: huge } } });
      return;
    }

    if (rpcMethod === "test.hangForever") {
      return;
    }

    if (rpcMethod === "test.crashNow") {
      process.stderr.write("fatal: password=crash-secret-999\\n");
      setImmediate(() => process.exit(42));
      return;
    }

    send({ jsonrpc: "2.0", id, result: { ok: false, code: "not_found", error: "Unknown test RPC: " + rpcMethod } });
    return;
  }

  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method: " + method } });
};

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  if (msg.id === null && msg.error) {
    receivedErrors.push(msg.error);
    return;
  }

  if (msg.method === "$/cancelRequest" && msg.params && msg.params.id !== undefined) {
    cancelledIds.push(msg.params.id);
    const inflight = inflightCancellable.get(msg.params.id);
    if (inflight) {
      inflightCancellable.delete(msg.params.id);
      if (inflight.replyOnCancel) {
        send({
          jsonrpc: "2.0",
          id: msg.params.id,
          error: { code: -32800, message: "Request cancelled" },
        });
      }
    }
    return;
  }

  if (typeof msg.method === "string" && msg.id === undefined) {
    receivedNotifications.push({ method: msg.method, params: msg.params });
    return;
  }

  if (typeof msg.method === "string" && msg.id !== undefined) {
    void handleRequest(msg);
    return;
  }

  if (msg.id !== undefined && pendingReverse.has(msg.id)) {
    const waiter = pendingReverse.get(msg.id);
    pendingReverse.delete(msg.id);
    if (msg.error) {
      waiter.reject(msg.error);
    } else {
      waiter.resolve(msg.result);
    }
  }
});
`;

const createMockPorts = () => {
  const storedSecrets = new Map<string, string>();

  const secrets: SecretStorePort = {
    async protectionStatus() {
      return { protected: true, backend: "safeStorage", detail: "mock-safeStorage" };
    },
    async get(key) {
      if (key === "throw-secret") {
        throw new Error("Keychain failed for Authorization: Bearer super-secret-token");
      }
      return storedSecrets.get(key) ?? null;
    },
    async set(key, value) {
      storedSecrets.set(key, value);
      return { ok: true };
    },
    async delete(key) {
      storedSecrets.delete(key);
      return { ok: true };
    },
  };

  const workspace: WorkspacePort = {
    async listProjects() {
      return {
        projects: [
          { id: "proj-1", name: "Demo", path: "/repo/demo", kind: "git", hostId: "local" },
        ],
        truncated: false,
      };
    },
    async listWorkspaces() {
      return {
        workspaces: [
          {
            id: "wt-1",
            kind: "worktree",
            path: "/repo/demo/wt-1",
            hostId: "local",
            projectId: "proj-1",
            name: "SAP-42",
            branch: "sap/sap-42",
          },
        ],
        truncated: false,
      };
    },
    async readFocusedContext() {
      return { workspaceId: "wt-1", hostId: "local" };
    },
    async createWorktree(input) {
      return { workspaceId: `wt:${input.projectId}:${input.name}` };
    },
    async openWorkspace(workspaceId) {
      return workspaceId === "wt-1";
    },
    onWorkspaceChanged() {
      return () => undefined;
    },
    onWorkspaceRemoved() {
      return () => undefined;
    },
  };

  return { secrets, workspace, storedSecrets };
};

describe("SapAdeGoHostClient (RFC-0001 bidirectional NDJSON JSON-RPC 2.0)", () => {
  let sharedDir = "";
  let sharedScriptPath = "";
  let sharedStateDir = "";

  beforeAll(() => {
    sharedDir = makeTestTempDir("sap-ade-go-host-");
    sharedScriptPath = NodePath.join(sharedDir, "mock-go-host.mjs");
    sharedStateDir = NodePath.join(sharedDir, "state");
    NodeFS.mkdirSync(sharedStateDir, { recursive: true });
    NodeFS.writeFileSync(sharedScriptPath, MOCK_DAEMON_SOURCE, "utf8");
  });

  afterAll(() => {
    if (sharedDir) {
      NodeFS.rmSync(sharedDir, { recursive: true, force: true });
    }
  });

  const createFixture = () => ({
    dir: sharedDir,
    scriptPath: sharedScriptPath,
    stateDir: sharedStateDir,
  });

  const withClients = async (
    run: (track: (client: SapAdeGoHostClient) => SapAdeGoHostClient) => Promise<void>,
  ) => {
    const clients: SapAdeGoHostClient[] = [];
    try {
      await run((client) => {
        clients.push(client);
        return client;
      });
    } finally {
      await Promise.all(clients.map((client) => client.shutdown().catch(() => undefined)));
    }
  };

  it.concurrent("completes initialize handshake with capabilities, config, manifest, and mcpTools", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          hostName: "T3Code-Test",
          capabilities: { openPanel: false, registerCommands: true },
          config: {
            mcpServerName: "sap-ade",
            diffDirectory: ".sap-ade-diffs",
            contextSpillThresholdBytes: 8192,
            mcpRoleProfile: "full",
            legacyPublicationGitSubdirs: ["orca-sap-publications"],
          },
          secrets,
          workspace,
        }),
      );

      expect(client.protocolVersion).toBe(GO_HOST_PROTOCOL_VERSION);
      expect(client.coreVersion).toBe("0.6.0-test");
      expect(client.exited).toBe(false);
      expect(client.rpcManifest).toEqual([
        { method: "sap.context", access: "read-only", stateful: false },
        { method: "sap.diff.approve", access: "operate", stateful: true },
      ]);
      expect(client.mcpTools).toEqual([
        {
          name: "sap_task_context",
          description: "Read SAP task context",
          inputSchema: { type: "object", properties: {} },
          outputSchema: {
            type: "object",
            properties: { bound: { type: "boolean" } },
            required: ["bound"],
          },
        },
        {
          name: "sap_where_used",
          description: "Find cross-references",
          inputSchema: { type: "object", properties: {} },
          execution: { taskSupport: "optional" },
        },
      ]);

      const inspected = await client.rpcCall("test.inspectInit", {}, { surface: "panel" });
      expect(inspected.ok).toBe(true);
      if (!inspected.ok) return;
      const data = inspected.data as { initParams: Record<string, unknown>; argv: string[] };
      expect(data.argv).toEqual(["host", "--state-dir", stateDir]);
      expect(data.initParams).toEqual({
        protocolVersion: "1.0",
        hostName: "T3Code-Test",
        stateDir,
        capabilities: {
          hostStorage: false,
          hostSettings: false,
          focusViaCaller: true,
          openPanel: false,
          statusBar: true,
          registerCommands: true,
        },
        config: {
          mcpServerName: "sap-ade",
          diffDirectory: ".sap-ade-diffs",
          contextSpillThresholdBytes: 8192,
          mcpRoleProfile: "full",
          legacyPublicationGitSubdirs: ["orca-sap-publications"],
        },
      });
    });
  });

  it.concurrent("rejects cleanly on spawn ENOENT without unhandled exceptions", async () => {
    const { stateDir } = createFixture();
    const { secrets, workspace } = createMockPorts();

    await expect(
      createSapAdeGoHostClient({
        executable: NodePath.join(stateDir, "definitely-missing-binary"),
        stateDir,
        secrets,
        workspace,
      }),
    ).rejects.toThrow();
  });

  it.concurrent("multiplexes concurrent rpc.call and all 9 reverse callbacks without deadlocks, and handles reverse errors", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
        }),
      );

      const [slow, fast, errors] = await Promise.all([
        client.rpcCall("test.reverseAll", { tag: "slow", delayMs: 10 }, { surface: "panel" }),
        client.rpcCall("test.reverseAll", { tag: "fast", delayMs: 0 }, { surface: "panel" }),
        client.rpcCall("test.reverseErrors", {}, { surface: "panel" }),
      ]);

      expect(slow.ok).toBe(true);
      expect(fast.ok).toBe(true);
      if (fast.ok) {
        expect(fast.data).toMatchObject({
          tag: "fast",
          protectionStatus: {
            protected: true,
            backend: "safeStorage",
            detail: "mock-safeStorage",
          },
          setRes: { ok: true },
          getRes: { value: "s3cr3t" },
          delRes: { ok: true },
          projects: {
            projects: [
              { id: "proj-1", name: "Demo", path: "/repo/demo", kind: "git", hostId: "local" },
            ],
            truncated: false,
          },
          workspaces: {
            workspaces: [{ id: "wt-1", kind: "worktree", projectId: "proj-1", name: "SAP-42" }],
            truncated: false,
          },
          focused: { workspaceId: "wt-1", hostId: "local" },
          created: { workspaceId: "wt:proj-1:SAP-42" },
          opened: { opened: true },
        });
      }

      expect(errors.ok).toBe(true);
      if (errors.ok) {
        const errMap = errors.data as Record<
          string,
          { ok: boolean; code: number; message: string }
        >;
        expect(errMap.unknown?.code).toBe(-32601);
        expect(errMap.invalidParams?.code).toBe(-32602);
        expect(errMap.portThrow?.code).toBe(-32000);
        expect(errMap.portThrow?.message).not.toContain("super-secret-token");
        expect(errMap.portThrow?.message).toContain("Bearer [redacted]");
      }
    });
  });

  it.concurrent("round-trips mcp.request, audit.query, settings.getAll/set, and workspace notifications", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
        }),
      );

      const mcp = await client.mcpRequest(
        { worktreeRoot: "/repo/wt-1", threadId: "th-7", roleProfile: "abap-author" },
        { jsonrpc: "2.0", id: 9, method: "tools/list" },
      );
      expect(mcp.response).toEqual({
        jsonrpc: "2.0",
        id: 9,
        result: {
          echoedIdentity: {
            worktreeRoot: "/repo/wt-1",
            threadId: "th-7",
            roleProfile: "abap-author",
          },
          echoedMethod: "tools/list",
        },
      });

      const audit = await client.auditQuery({ threadId: "th-7", limit: 10 });
      expect(audit).toEqual({
        schemaVersion: 1,
        events: [],
        total: 0,
        hasMore: false,
        facets: { threads: ["th-7"], tools: [], operations: [] },
      });

      expect(await client.settingsGetAll()).toEqual({
        agentMcp: { enabled: true },
        mcpRoleProfile: "full",
      });
      await client.settingsSet("mcpRoleProfile", "read-only");
      expect(await client.settingsGetAll()).toEqual({
        agentMcp: { enabled: true },
        mcpRoleProfile: "read-only",
      });

      client.notifyWorkspaceChanged({ workspaceId: "wt-1" });
      client.notifyWorkspaceRemoved({ workspaceId: "wt-1", workspaceListId: "list-1" });

      const state = await client.rpcCall("test.inspectState", {}, { surface: "panel" });
      expect(state.ok).toBe(true);
      if (state.ok) {
        const data = state.data as {
          receivedNotifications: Array<{ method: string; params: unknown }>;
        };
        expect(data.receivedNotifications).toEqual([
          { method: "workspace.changed", params: { workspaceId: "wt-1" } },
          {
            method: "workspace.removed",
            params: { workspaceId: "wt-1", workspaceListId: "list-1" },
          },
        ]);
      }
    });
  });

  it.concurrent("propagates AbortSignal via $/cancelRequest, handles pre-aborted signals, and enforces cancelGraceMs", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
          cancelGraceMs: 40,
        }),
      );

      // Pre-aborted signal rejects immediately without writing to daemon.
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        client.rpcCall("test.echo", { a: 1 }, { surface: "panel" }, preAborted.signal),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof GoHostJsonRpcError && err.code === -32800,
      );

      // In-flight abort sends $/cancelRequest and daemon replies -32800.
      const controller = new AbortController();
      const inflight = client.rpcCall(
        "test.hangCancellable",
        { replyOnCancel: true },
        { surface: "panel" },
        controller.signal,
      );
      controller.abort();
      await expect(inflight).rejects.toSatisfy(
        (err: unknown) => err instanceof GoHostJsonRpcError && err.code === -32800,
      );

      // Daemon does not reply to $/cancelRequest -> cancelGraceMs fallback settles cleanly.
      const graceController = new AbortController();
      const silentInflight = client.rpcCall(
        "test.hangCancellable",
        { replyOnCancel: false },
        { surface: "panel" },
        graceController.signal,
      );
      graceController.abort();
      await expect(silentInflight).rejects.toSatisfy(
        (err: unknown) => err instanceof GoHostJsonRpcError && err.code === -32800,
      );

      const state = await client.rpcCall("test.inspectState", {}, { surface: "panel" });
      expect(state.ok).toBe(true);
      if (state.ok) {
        const data = state.data as { cancelledIds: string[] };
        expect(data.cancelledIds.length).toBe(2);
        expect(data.cancelledIds[0]).toMatch(/^h-\d+$/);
        expect(data.cancelledIds[1]).toMatch(/^h-\d+$/);
      }
    });
  });

  it.concurrent("delivers all 7 Go->Host push notifications and redacts secrets in ui.event and host.log", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const uiEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
      const uiNotifies: GoHostUiNotifyParams[] = [];
      const uiStatusBars: GoHostUiStatusBarParams[] = [];
      const uiOpenPanels: GoHostUiOpenPanelParams[] = [];
      const openLocalFiles: GoHostEditorOpenLocalFileParams[] = [];
      const openSapViews: GoHostEditorOpenSapViewParams[] = [];
      const hostLogs: GoHostLogParams[] = [];

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
          onUiEvent: (topic, payload) => uiEvents.push({ topic, payload }),
          onUiNotify: (params) => uiNotifies.push(params),
          onUiStatusBar: (params) => uiStatusBars.push(params),
          onUiOpenPanel: (params) => uiOpenPanels.push(params),
          onEditorOpenLocalFile: (params) => openLocalFiles.push(params),
          onEditorOpenSapView: (params) => openSapViews.push(params),
          onHostLog: (params) => hostLogs.push(params),
        }),
      );

      const res = await client.rpcCall("test.emitAllPushes", {}, { surface: "panel" });
      expect(res).toEqual({ ok: true, data: { emitted: 7 } });

      expect(uiEvents).toEqual([
        {
          topic: "sap.operations.changed",
          payload: {
            workspaceId: "wt-1",
            password: "[redacted]",
            note: "Authorization: Bearer [redacted]",
          },
        },
      ]);
      expect(uiNotifies).toEqual([
        { title: "Published", body: "Transport DEVK900001", tone: "success" },
      ]);
      expect(uiStatusBars).toEqual([
        { items: [{ id: "sap-target", text: "DEV 100", visible: true, tone: "success" }] },
      ]);
      expect(uiOpenPanels).toEqual([
        { panel: "operations", workspaceId: "wt-1", threadId: "th-1" },
      ]);
      expect(openLocalFiles).toEqual([
        { workspaceId: "wt-1", relativePath: "src/zcl_demo.clas.abap", readonly: true },
      ]);
      expect(openSapViews).toEqual([
        {
          workspaceId: "wt-1",
          viewKind: "diff",
          snapshotPath: ".sap-ade-diffs/snap-1.json",
          viewId: "v-1",
          token: "tok-1",
          document: { lines: 10 },
        },
      ]);
      expect(hostLogs).toEqual([
        {
          level: "warn",
          message: "Using password=[redacted]",
          meta: { token: "[redacted]", ok: true },
        },
      ]);
    });
  });

  it.concurrent("handles graceful idempotent shutdown and immediate rejection on unexpected crash", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      // 1. Graceful idempotent shutdown
      const exits: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
      const cleanClient = await createSapAdeGoHostClient({
        executable: process.execPath,
        args: [scriptPath, "host", "--state-dir", stateDir],
        stateDir,
        secrets,
        workspace,
        onExit: (info) => exits.push({ code: info.code, signal: info.signal }),
      });
      await cleanClient.shutdown();
      await cleanClient.shutdown();
      expect(cleanClient.exited).toBe(true);
      expect(exits).toEqual([{ code: 0, signal: null }]);

      // 2. Unexpected crash rejects in-flight and subsequent calls, with redacted stderr
      const stderrLines: string[] = [];
      const crashExits: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
      const crashClient = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
          onStderr: (line) => stderrLines.push(line),
          onExit: (info) => crashExits.push({ code: info.code, signal: info.signal }),
        }),
      );

      const hanging = crashClient.rpcCall(
        "test.hangCancellable",
        { replyOnCancel: false },
        { surface: "panel" },
      );
      const crashing = crashClient.rpcCall("test.crashNow", {}, { surface: "panel" });

      const [hangResult, crashResult] = await Promise.allSettled([hanging, crashing]);
      expect(hangResult.status).toBe("rejected");
      expect(crashResult.status).toBe("rejected");
      if (crashResult.status === "rejected") {
        const msg = crashResult.reason instanceof Error ? crashResult.reason.message : "";
        expect(msg).toContain("code=42");
        expect(msg).not.toContain("crash-secret-999");
        expect(msg).toContain("password=[redacted]");
      }
      expect(crashClient.exited).toBe(true);
      expect(crashExits).toEqual([{ code: 42, signal: null }]);
      expect(stderrLines).toEqual(["fatal: password=[redacted]"]);

      await expect(crashClient.rpcCall("test.echo", {}, { surface: "panel" })).rejects.toThrow(
        /code=42/,
      );
    });
  });

  it.concurrent("enforces maxFrameBytes on both outgoing and incoming frames and recovers cleanly", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const hostLogs: GoHostLogParams[] = [];
      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
          maxFrameBytes: 2048,
          onHostLog: (params) => hostLogs.push(params),
        }),
      );

      // Outgoing oversized frame rejected before writing
      await expect(
        client.rpcCall("test.echo", { blob: "a".repeat(3000) }, { surface: "panel" }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof GoHostJsonRpcError && err.code === -32600,
      );

      // Incoming oversized notification triggers -32600 back to daemon, logs error, and subsequent frames still work
      const recovered = await client.rpcCall("test.emitOversizedThenOk", {}, { surface: "panel" });
      expect(recovered).toEqual({ ok: true, data: { recovered: true } });

      // Incoming oversized JSON-RPC response rejects its pending promise immediately with FRAME_TOO_LARGE
      await expect(
        client.rpcCall("test.oversizedResponse", {}, { surface: "panel" }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof GoHostJsonRpcError &&
          err.code === -32600 &&
          err.message.includes("FRAME_TOO_LARGE"),
      );

      // Client remains healthy after rejecting the oversized response
      const after = await client.rpcCall("test.inspectState", {}, { surface: "panel" });
      expect(after.ok).toBe(true);
      if (after.ok) {
        const data = after.data as { receivedErrors: Array<{ code: number; message: string }> };
        expect(data.receivedErrors).toEqual([
          { code: -32600, message: "Frame exceeds maximum allowed size" },
          { code: -32600, message: "Frame exceeds maximum allowed size" },
        ]);
      }
      expect(
        hostLogs.some((entry) => entry.level === "error" && entry.message.includes("2048")),
      ).toBe(true);
    });
  });

  it.concurrent("enforces default requestTimeoutMs so unresponsive rpcCall does not hang forever", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
          requestTimeoutMs: 50,
        }),
      );

      await expect(client.rpcCall("test.hangForever", {}, { surface: "panel" })).rejects.toThrow(
        /timed out after 50ms/,
      );

      const state = await client.rpcCall("test.inspectState", {}, { surface: "panel" });
      expect(state.ok).toBe(true);
      if (state.ok) {
        const data = state.data as { cancelledIds: string[] };
        expect(data.cancelledIds.length).toBe(1);
      }
    });
  });

  it.concurrent("supports optional initialize commands and command.execute per RFC-0001 v1.0", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace } = createMockPorts();

      const [defaultClient, cmdClient] = await Promise.all([
        createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          secrets,
          workspace,
        }).then(track),
        createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          capabilities: { registerCommands: true },
          secrets,
          workspace,
        }).then(track),
      ]);
      expect(defaultClient.commands).toBeUndefined();
      expect(cmdClient.commands).toEqual(["sap.openWorktree", "sap.toggleAgentMcp"]);

      await expect(cmdClient.executeCommand("sap.toggleAgentMcp")).resolves.toEqual({
        ok: true,
        enabled: false,
      });
      await expect(cmdClient.executeCommand("sap.unknownCommand")).rejects.toSatisfy(
        (err: unknown) => err instanceof GoHostJsonRpcError && err.code === -32601,
      );
    });
  });

  it.concurrent("restores sapAdeRpcCallerStore during reverse host.workspace.readFocusedContext callbacks", async () => {
    await withClients(async (track) => {
      const { scriptPath, stateDir } = createFixture();
      const { secrets, workspace: baseWorkspace } = createMockPorts();

      const workspace: WorkspacePort = {
        ...baseWorkspace,
        async readFocusedContext() {
          const store = sapAdeRpcCallerStore.getStore();
          if (!store?.caller?.workspaceId) return null;
          return { workspaceId: store.caller.workspaceId, hostId: "local" };
        },
      };

      const client = track(
        await createSapAdeGoHostClient({
          executable: process.execPath,
          args: [scriptPath, "host", "--state-dir", stateDir],
          stateDir,
          capabilities: { focusViaCaller: false },
          secrets,
          workspace,
        }),
      );

      const single = await runWithSapAdeRpcCaller(
        {
          sessionId: "s-1",
          canOperate: true,
          isMutating: false,
          caller: { workspaceId: "wt:single", threadId: "th-1" },
        },
        () => client.rpcCall("test.readFocus", {}, { surface: "panel", workspaceId: "wt:single" }),
      );
      expect(single).toEqual({
        ok: true,
        data: { focused: { workspaceId: "wt:single", hostId: "local" } },
      });

      // Conflicting concurrent tabs without requestId fail closed instead of leaking focus.
      const [tabA, tabB] = await Promise.all([
        runWithSapAdeRpcCaller(
          {
            sessionId: "s-1",
            canOperate: true,
            isMutating: false,
            caller: { workspaceId: "wt:tab-a", threadId: "th-a" },
          },
          () =>
            client.rpcCall(
              "test.readFocus",
              { barrierKey: "uncorrelated", barrierCount: 2 },
              { surface: "panel", workspaceId: "wt:tab-a" },
            ),
        ),
        runWithSapAdeRpcCaller(
          {
            sessionId: "s-1",
            canOperate: true,
            isMutating: false,
            caller: { workspaceId: "wt:tab-b", threadId: "th-b" },
          },
          () =>
            client.rpcCall(
              "test.readFocus",
              { barrierKey: "uncorrelated", barrierCount: 2 },
              { surface: "panel", workspaceId: "wt:tab-b" },
            ),
        ),
      ]);
      expect(tabA).toEqual({ ok: true, data: { focused: null } });
      expect(tabB).toEqual({ ok: true, data: { focused: null } });

      // Correlated requestId resolves each concurrent tab's exact caller context.
      const [corrA, corrB] = await Promise.all([
        runWithSapAdeRpcCaller(
          {
            sessionId: "s-1",
            canOperate: true,
            isMutating: false,
            caller: { workspaceId: "wt:tab-a", threadId: "th-a" },
          },
          () =>
            client.rpcCall(
              "test.readFocus",
              { barrierKey: "correlated", barrierCount: 2, correlate: true },
              { surface: "panel", workspaceId: "wt:tab-a" },
            ),
        ),
        runWithSapAdeRpcCaller(
          {
            sessionId: "s-1",
            canOperate: true,
            isMutating: false,
            caller: { workspaceId: "wt:tab-b", threadId: "th-b" },
          },
          () =>
            client.rpcCall(
              "test.readFocus",
              { barrierKey: "correlated", barrierCount: 2, correlate: true },
              { surface: "panel", workspaceId: "wt:tab-b" },
            ),
        ),
      ]);
      expect(corrA).toEqual({
        ok: true,
        data: { focused: { workspaceId: "wt:tab-a", hostId: "local" } },
      });
      expect(corrB).toEqual({
        ok: true,
        data: { focused: { workspaceId: "wt:tab-b", hostId: "local" } },
      });
    });
  });
});
