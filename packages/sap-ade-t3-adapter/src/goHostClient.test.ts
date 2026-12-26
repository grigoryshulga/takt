// oxlint-disable effecttsgo/node-builtin-import -- Tests spawn a real mock Node daemon in a temp directory.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SecretStorePort, WorkspacePort } from "@sap-ade/core/ports";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";

import {
  createSapAdeGoHostClient,
  GO_HOST_PROTOCOL_VERSION,
  GoHostJsonRpcError,
  type GoHostLogParams,
  type SapAdeGoHostClient,
} from "./goHostClient.ts";
import { runWithSapAdeRpcCaller, sapAdeRpcCallerStore } from "./ports/workspaceT3.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const MOCK_DAEMON_SOURCE = `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pendingRev = new Map();
let revSeq = 0, initParams = null;
const notes = [], cancelled = [], errs = [], inflight = new Map(), barriers = new Map();
const settings = { agentMcp: { enabled: true }, mcpRoleProfile: "full" };
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const callHost = (method, params) => new Promise((resolve, reject) => {
  const id = "g-" + (++revSeq);
  pendingRev.set(id, { resolve, reject });
  send({ jsonrpc: "2.0", id, method, params });
});
const awaitBarrier = async (key, count) => {
  if (!key || count < 2) return;
  let st = barriers.get(key);
  if (!st) { let release; st = { count: 0, promise: new Promise((r) => (release = r)), release }; barriers.set(key, st); }
  if (++st.count >= count) { barriers.delete(key); st.release(); } else { await st.promise; }
};
const handle = async ({ id, method, params: p }) => {
  if (method === "initialize") {
    initParams = p;
    return send({ jsonrpc: "2.0", id, result: {
      protocolVersion: "1.0", coreVersion: "0.6.0-test",
      rpcManifest: [{ method: "sap.context", access: "read-only", stateful: false }, { method: "sap.diff.approve", access: "operate", stateful: true }],
      mcpTools: [{ name: "sap_task_context", description: "Read", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", properties: { bound: { type: "boolean" } }, required: ["bound"] } }],
      ...(p?.capabilities?.registerCommands ? { commands: ["sap.openWorktree", "sap.toggleAgentMcp"] } : {}),
    }});
  }
  if (method === "command.execute") {
    return p?.name === "sap.toggleAgentMcp"
      ? send({ jsonrpc: "2.0", id, result: { ok: true, enabled: false } })
      : send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown command" } });
  }
  if (method === "shutdown") { send({ jsonrpc: "2.0", id, result: { ok: true } }); process.stdin.once("end", () => process.exit(0)); return; }
  if (method === "settings.getAll") return send({ jsonrpc: "2.0", id, result: { values: { ...settings } } });
  if (method === "settings.set") { settings[p.key] = p.value; return send({ jsonrpc: "2.0", id, result: { ok: true } }); }
  if (method === "mcp.request") return send({ jsonrpc: "2.0", id, result: { response: { jsonrpc: "2.0", id: p.message.id, result: { echoedIdentity: p.identity, echoedMethod: p.message.method } } } });
  if (method === "audit.query") return send({ jsonrpc: "2.0", id, result: { schemaVersion: 1, events: [], total: 0, hasMore: false, facets: { threads: p.threadId ? [p.threadId] : [], tools: [], operations: [] } } });
  if (method === "rpc.call") {
    const m = p.method, rp = p.params ?? {};
    if (m === "test.inspectInit") return send({ jsonrpc: "2.0", id, result: { ok: true, data: { initParams, argv: process.argv.slice(2) } } });
    if (m === "test.inspectState") return send({ jsonrpc: "2.0", id, result: { ok: true, data: { receivedNotifications: notes, cancelledIds: cancelled, receivedErrors: errs } } });
    if (m === "test.reverseAll") {
      if (rp.delayMs > 0) await new Promise((r) => setTimeout(r, rp.delayMs));
      const [protectionStatus, setRes, getRes, delRes, projects, workspaces, focused, created, opened] = await Promise.all([
        callHost("host.secrets.protectionStatus", {}),
        callHost("host.secrets.set", { key: "sap-login-1", value: "s3cr3t" }),
        callHost("host.secrets.get", { key: "sap-login-1" }),
        callHost("host.secrets.delete", { key: "sap-login-1" }),
        callHost("host.workspace.listProjects", {}),
        callHost("host.workspace.listWorkspaces", {}),
        callHost("host.workspace.readFocusedContext", {}),
        callHost("host.workspace.createWorktree", { projectId: "proj-1", hostId: "local", name: "SAP-42", baseBranch: "refs/heads/main" }),
        callHost("host.workspace.openWorkspace", { workspaceId: "wt-1" }),
      ]);
      return send({ jsonrpc: "2.0", id, result: { ok: true, data: { tag: rp.tag, protectionStatus, setRes, getRes, delRes, projects, workspaces, focused, created, opened } } });
    }
    if (m === "test.reverseErrors") {
      const results = {};
      for (const [label, rm, rpar] of [["unknown", "host.unknown.method", {}], ["invalidParams", "host.secrets.get", { key: "" }], ["portThrow", "host.secrets.get", { key: "throw-secret" }]]) {
        try { await callHost(rm, rpar); results[label] = { ok: true }; } catch (e) { results[label] = { ok: false, code: e.code, message: e.message }; }
      }
      return send({ jsonrpc: "2.0", id, result: { ok: true, data: results } });
    }
    if (m === "test.readFocus") {
      await awaitBarrier(rp.barrierKey ? rp.barrierKey + ":before" : null, rp.barrierCount || 0);
      const focused = await callHost("host.workspace.readFocusedContext", rp.correlate ? { requestId: id } : {});
      await awaitBarrier(rp.barrierKey ? rp.barrierKey + ":after" : null, rp.barrierCount || 0);
      return send({ jsonrpc: "2.0", id, result: { ok: true, data: { focused } } });
    }
    if (m === "test.echo") return send({ jsonrpc: "2.0", id, result: { ok: true, data: { echo: rp } } });
    if (m === "test.hangCancellable") { inflight.set(id, { replyOnCancel: rp.replyOnCancel !== false }); return; }
    if (m === "test.emitAllPushes") {
      send({ jsonrpc: "2.0", method: "ui.event", params: { topic: "sap.operations.changed", payload: { workspaceId: "wt-1", password: "top-secret-password", note: "Authorization: Bearer tok123" } } });
      send({ jsonrpc: "2.0", method: "ui.notify", params: { title: "Published", body: "Transport DEVK900001", tone: "success" } });
      send({ jsonrpc: "2.0", method: "ui.statusBar", params: { items: [{ id: "sap-target", text: "DEV 100", visible: true, tone: "success" }] } });
      send({ jsonrpc: "2.0", method: "ui.openPanel", params: { panel: "operations", workspaceId: "wt-1", threadId: "th-1" } });
      send({ jsonrpc: "2.0", method: "editor.openLocalFile", params: { workspaceId: "wt-1", relativePath: "src/zcl_demo.clas.abap", readonly: true } });
      send({ jsonrpc: "2.0", method: "editor.openSapView", params: { workspaceId: "wt-1", viewKind: "diff", snapshotPath: ".sap-ade-diffs/snap-1.json", viewId: "v-1", token: "tok-1", document: { lines: 10 } } });
      send({ jsonrpc: "2.0", method: "host.log", params: { level: "warn", message: "Using password=hunter2", meta: { token: "abc", ok: true } } });
      return send({ jsonrpc: "2.0", id, result: { ok: true, data: { emitted: 7 } } });
    }
    if (m === "test.emitOversizedThenOk") { send({ jsonrpc: "2.0", method: "ui.notify", params: { title: "x".repeat(4096) } }); return send({ jsonrpc: "2.0", id, result: { ok: true, data: { recovered: true } } }); }
    if (m === "test.oversizedResponse") return send({ jsonrpc: "2.0", id, result: { ok: true, data: { blob: "y".repeat(4096) } } });
    if (m === "test.hangForever") return;
    if (m === "test.crashNow") { process.stderr.write("fatal: password=crash-secret-999\\n"); setImmediate(() => process.exit(42)); return; }
    return send({ jsonrpc: "2.0", id, result: { ok: false, code: "not_found", error: "Unknown" } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method" } });
};
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === null && msg.error) return void errs.push(msg.error);
  if (msg.method === "$/cancelRequest" && msg.params?.id !== undefined) {
    cancelled.push(msg.params.id);
    const inf = inflight.get(msg.params.id);
    if (inf) { inflight.delete(msg.params.id); if (inf.replyOnCancel) send({ jsonrpc: "2.0", id: msg.params.id, error: { code: -32800, message: "Request cancelled" } }); }
    return;
  }
  if (typeof msg.method === "string" && msg.id === undefined) return void notes.push({ method: msg.method, params: msg.params });
  if (typeof msg.method === "string") return void handle(msg);
  if (msg.id !== undefined && pendingRev.has(msg.id)) {
    const w = pendingRev.get(msg.id); pendingRev.delete(msg.id);
    if (msg.error) w.reject(msg.error); else w.resolve(msg.result);
  }
});
`;

const createMockPorts = (workspaceOverride?: Partial<WorkspacePort>) => {
  const stored = new Map<string, string>();
  const secrets: SecretStorePort = {
    protectionStatus: async () => ({
      protected: true,
      backend: "safeStorage",
      detail: "mock-safeStorage",
    }),
    get: async (key) => {
      if (key === "throw-secret")
        throw new Error("Keychain failed for Authorization: Bearer super-secret-token");
      return stored.get(key) ?? null;
    },
    set: async (key, value) => (stored.set(key, value), { ok: true }),
    delete: async (key) => (stored.delete(key), { ok: true }),
  };
  const workspace: WorkspacePort = {
    listProjects: async () => ({
      projects: [{ id: "proj-1", name: "Demo", path: "/repo/demo", kind: "git", hostId: "local" }],
      truncated: false,
    }),
    listWorkspaces: async () => ({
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
    }),
    readFocusedContext: async () => ({ workspaceId: "wt-1", hostId: "local" }),
    createWorktree: async (i) => ({ workspaceId: `wt:${i.projectId}:${i.name}` }),
    openWorkspace: async (id) => id === "wt-1",
    onWorkspaceChanged: () => () => undefined,
    onWorkspaceRemoved: () => () => undefined,
    ...workspaceOverride,
  };
  return { secrets, workspace };
};

describe("SapAdeGoHostClient (RFC-0001 bidirectional NDJSON JSON-RPC 2.0)", () => {
  let sharedDir = "";
  let scriptPath = "";
  let stateDir = "";

  beforeAll(() => {
    sharedDir = makeTestTempDir("sap-ade-go-host-");
    scriptPath = NodePath.join(sharedDir, "mock-go-host.mjs");
    stateDir = NodePath.join(sharedDir, "state");
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(scriptPath, MOCK_DAEMON_SOURCE, "utf8");
  });
  afterAll(() => {
    if (sharedDir) NodeFS.rmSync(sharedDir, { recursive: true, force: true });
  });

  const spawnClient = async (
    extra: Partial<Parameters<typeof createSapAdeGoHostClient>[0]> = {},
    workspaceOverride?: Partial<WorkspacePort>,
  ) => {
    const ports = createMockPorts(workspaceOverride);
    return createSapAdeGoHostClient({
      executable: process.execPath,
      args: [scriptPath, "host", "--state-dir", stateDir],
      stateDir,
      ...ports,
      ...extra,
    });
  };

  const withClients = async (
    run: (track: (c: SapAdeGoHostClient) => SapAdeGoHostClient) => Promise<void>,
  ) => {
    const clients: SapAdeGoHostClient[] = [];
    try {
      await run((c) => (clients.push(c), c));
    } finally {
      await Promise.all(clients.map((c) => c.shutdown().catch(() => undefined)));
    }
  };

  it.concurrent("completes initialize handshake, optional commands, command.execute, and ENOENT rejection", async () => {
    await expect(
      createSapAdeGoHostClient({
        executable: NodePath.join(stateDir, "missing-bin"),
        stateDir,
        ...createMockPorts(),
      }),
    ).rejects.toThrow();

    await withClients(async (track) => {
      const [plain, cmdClient] = await Promise.all([
        spawnClient().then(track),
        spawnClient({
          hostName: "T3Code-Test",
          capabilities: { openPanel: false, registerCommands: true },
          config: {
            mcpServerName: "sap-ade",
            diffDirectory: ".sap-ade-diffs",
            contextSpillThresholdBytes: 8192,
            mcpRoleProfile: "full",
            legacyPublicationGitSubdirs: ["orca-sap-publications"],
          },
        }).then(track),
      ]);
      expect(plain.commands).toBeUndefined();
      expect(cmdClient.protocolVersion).toBe(GO_HOST_PROTOCOL_VERSION);
      expect(cmdClient.coreVersion).toBe("0.6.0-test");
      expect(cmdClient.commands).toEqual(["sap.openWorktree", "sap.toggleAgentMcp"]);
      expect(cmdClient.rpcManifest).toHaveLength(2);
      expect(cmdClient.mcpTools).toHaveLength(1);

      const inspected = await cmdClient.rpcCall("test.inspectInit", {}, { surface: "panel" });
      expect(inspected).toMatchObject({
        ok: true,
        data: {
          argv: ["host", "--state-dir", stateDir],
          initParams: {
            hostName: "T3Code-Test",
            capabilities: { openPanel: false, registerCommands: true },
          },
        },
      });
      await expect(cmdClient.executeCommand("sap.toggleAgentMcp")).resolves.toEqual({
        ok: true,
        enabled: false,
      });
      await expect(cmdClient.executeCommand("sap.unknown")).rejects.toSatisfy(
        (e: unknown) => e instanceof GoHostJsonRpcError && e.code === -32601,
      );
    });
  });

  it.concurrent("multiplexes concurrent rpc.call, reverse callbacks, reverse errors, mcp/audit/settings, and workspace notes", async () => {
    await withClients(async (track) => {
      const client = track(await spawnClient());
      const [slow, fast, errors] = await Promise.all([
        client.rpcCall("test.reverseAll", { tag: "slow", delayMs: 10 }, { surface: "panel" }),
        client.rpcCall("test.reverseAll", { tag: "fast", delayMs: 0 }, { surface: "panel" }),
        client.rpcCall("test.reverseErrors", {}, { surface: "panel" }),
      ]);
      expect(slow.ok).toBe(true);
      expect(fast).toMatchObject({
        ok: true,
        data: {
          tag: "fast",
          setRes: { ok: true },
          getRes: { value: "s3cr3t" },
          delRes: { ok: true },
          created: { workspaceId: "wt:proj-1:SAP-42" },
          opened: { opened: true },
        },
      });
      expect(errors).toMatchObject({
        ok: true,
        data: {
          unknown: { code: -32601 },
          invalidParams: { code: -32602 },
          portThrow: { code: -32000, message: expect.stringContaining("Bearer [redacted]") },
        },
      });
      if (errors.ok) expect(JSON.stringify(errors.data)).not.toContain("super-secret-token");

      expect(
        (
          await client.mcpRequest(
            { worktreeRoot: "/repo/wt-1", threadId: "th-7", roleProfile: "abap-author" },
            { jsonrpc: "2.0", id: 9, method: "tools/list" },
          )
        ).response,
      ).toMatchObject({
        id: 9,
        result: { echoedMethod: "tools/list", echoedIdentity: { roleProfile: "abap-author" } },
      });
      expect(await client.auditQuery({ threadId: "th-7", limit: 10 })).toMatchObject({
        schemaVersion: 1,
        facets: { threads: ["th-7"] },
      });
      await client.settingsSet("mcpRoleProfile", "read-only");
      expect(await client.settingsGetAll()).toMatchObject({ mcpRoleProfile: "read-only" });

      client.notifyWorkspaceChanged({ workspaceId: "wt-1" });
      client.notifyWorkspaceRemoved({ workspaceId: "wt-1", workspaceListId: "list-1" });
      expect(await client.rpcCall("test.inspectState", {}, { surface: "panel" })).toMatchObject({
        ok: true,
        data: {
          receivedNotifications: [
            { method: "workspace.changed", params: { workspaceId: "wt-1" } },
            {
              method: "workspace.removed",
              params: { workspaceId: "wt-1", workspaceListId: "list-1" },
            },
          ],
        },
      });
    });
  });

  it.concurrent("propagates AbortSignal ($/cancelRequest), cancelGraceMs, requestTimeoutMs, and all 7 redacted push callbacks", async () => {
    await withClients(async (track) => {
      const pushes: Record<string, unknown[]> = {
        events: [],
        notifies: [],
        bars: [],
        panels: [],
        files: [],
        views: [],
        logs: [],
      };
      const client = track(
        await spawnClient({
          cancelGraceMs: 40,
          requestTimeoutMs: 60,
          onUiEvent: (topic, payload) => pushes.events!.push({ topic, payload }),
          onUiNotify: (p) => pushes.notifies!.push(p),
          onUiStatusBar: (p) => pushes.bars!.push(p),
          onUiOpenPanel: (p) => pushes.panels!.push(p),
          onEditorOpenLocalFile: (p) => pushes.files!.push(p),
          onEditorOpenSapView: (p) => pushes.views!.push(p),
          onHostLog: (p) => pushes.logs!.push(p),
        }),
      );

      // Push redaction
      expect(await client.rpcCall("test.emitAllPushes", {}, { surface: "panel" })).toEqual({
        ok: true,
        data: { emitted: 7 },
      });
      expect(pushes.events![0]).toMatchObject({
        payload: { password: "[redacted]", note: "Authorization: Bearer [redacted]" },
      });
      expect(pushes.logs![0]).toEqual({
        level: "warn",
        message: "Using password=[redacted]",
        meta: { token: "[redacted]", ok: true },
      });
      expect(pushes.notifies).toHaveLength(1);
      expect(pushes.bars).toHaveLength(1);
      expect(pushes.panels).toHaveLength(1);
      expect(pushes.files).toHaveLength(1);
      expect(pushes.views).toHaveLength(1);

      // Abort pre-aborted, replyOnCancel, silent cancelGraceMs, and requestTimeoutMs
      const pre = new AbortController();
      pre.abort();
      await expect(
        client.rpcCall("test.echo", {}, { surface: "panel" }, pre.signal),
      ).rejects.toSatisfy((e: unknown) => e instanceof GoHostJsonRpcError && e.code === -32800);
      for (const replyOnCancel of [true, false]) {
        const ac = new AbortController();
        const p = client.rpcCall(
          "test.hangCancellable",
          { replyOnCancel },
          { surface: "panel" },
          ac.signal,
        );
        ac.abort();
        await expect(p).rejects.toSatisfy(
          (e: unknown) => e instanceof GoHostJsonRpcError && e.code === -32800,
        );
      }
      await expect(client.rpcCall("test.hangForever", {}, { surface: "panel" })).rejects.toThrow(
        /timed out after 60ms/,
      );
      const st = await client.rpcCall("test.inspectState", {}, { surface: "panel" });
      expect(st.ok && (st.data as { cancelledIds: string[] }).cancelledIds.length).toBe(3);
    });
  });

  it.concurrent("handles graceful shutdown, crash stderr redaction, maxFrameBytes recovery, and caller focus correlation", async () => {
    await withClients(async (track) => {
      // 1. Idempotent shutdown
      const exits: Array<number | null> = [];
      const clean = await spawnClient({ onExit: (i) => exits.push(i.code) });
      await clean.shutdown();
      await clean.shutdown();
      expect(clean.exited).toBe(true);
      expect(exits).toEqual([0]);

      // 2. Unexpected crash
      const stderr: string[] = [];
      const crash = track(await spawnClient({ onStderr: (l) => stderr.push(l) }));
      const [r1, r2] = await Promise.allSettled([
        crash.rpcCall("test.hangCancellable", { replyOnCancel: false }, { surface: "panel" }),
        crash.rpcCall("test.crashNow", {}, { surface: "panel" }),
      ]);
      expect(r1.status).toBe("rejected");
      expect(r2.status).toBe("rejected");
      expect(stderr).toEqual(["fatal: password=[redacted]"]);
      await expect(crash.rpcCall("test.echo", {}, { surface: "panel" })).rejects.toThrow(/code=42/);

      // 3. maxFrameBytes outgoing + incoming notification + incoming response recovery
      const hostLogs: GoHostLogParams[] = [];
      const bounded = track(
        await spawnClient({ maxFrameBytes: 2048, onHostLog: (p) => hostLogs.push(p) }),
      );
      await expect(
        bounded.rpcCall("test.echo", { blob: "a".repeat(3000) }, { surface: "panel" }),
      ).rejects.toSatisfy((e: unknown) => e instanceof GoHostJsonRpcError && e.code === -32600);
      expect(await bounded.rpcCall("test.emitOversizedThenOk", {}, { surface: "panel" })).toEqual({
        ok: true,
        data: { recovered: true },
      });
      await expect(
        bounded.rpcCall("test.oversizedResponse", {}, { surface: "panel" }),
      ).rejects.toSatisfy(
        (e: unknown) => e instanceof GoHostJsonRpcError && e.message.includes("FRAME_TOO_LARGE"),
      );
      expect(hostLogs.some((e) => e.level === "error" && e.message.includes("2048"))).toBe(true);

      // 4. Reverse readFocusedContext caller store isolation & requestId correlation
      const focusClient = track(
        await spawnClient(
          { capabilities: { focusViaCaller: false } },
          {
            readFocusedContext: async () => {
              const s = sapAdeRpcCallerStore.getStore();
              return s?.caller?.workspaceId
                ? { workspaceId: s.caller.workspaceId, hostId: "local" }
                : null;
            },
          },
        ),
      );
      const runAs = (ws: string, params: Record<string, unknown>) =>
        runWithSapAdeRpcCaller(
          {
            sessionId: "s-1",
            canOperate: true,
            isMutating: false,
            caller: { workspaceId: ws, threadId: ws },
          },
          () =>
            focusClient.rpcCall("test.readFocus", params, { surface: "panel", workspaceId: ws }),
        );
      expect(await runAs("wt:single", {})).toEqual({
        ok: true,
        data: { focused: { workspaceId: "wt:single", hostId: "local" } },
      });
      expect(
        await Promise.all([
          runAs("wt:a", { barrierKey: "u", barrierCount: 2 }),
          runAs("wt:b", { barrierKey: "u", barrierCount: 2 }),
        ]),
      ).toEqual([
        { ok: true, data: { focused: null } },
        { ok: true, data: { focused: null } },
      ]);
      expect(
        await Promise.all([
          runAs("wt:a", { barrierKey: "c", barrierCount: 2, correlate: true }),
          runAs("wt:b", { barrierKey: "c", barrierCount: 2, correlate: true }),
        ]),
      ).toEqual([
        { ok: true, data: { focused: { workspaceId: "wt:a", hostId: "local" } } },
        { ok: true, data: { focused: { workspaceId: "wt:b", hostId: "local" } } },
      ]);
    });
  });
});
