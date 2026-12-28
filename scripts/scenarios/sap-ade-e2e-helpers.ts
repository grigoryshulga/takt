// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- Browser-side fetch inside Chromium; node:* manages isolated E2E fixtures.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Browser } from "@e2e-dev/web";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, type JsonValue, type TestFixtures } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { T3_HOME } from "../e2e.config.ts";
import { MOCK_CLASS_SOURCE, type SapMockServer } from "./sap-ade-mock-server.ts";
import { run } from "./shell.ts";
import { makeState, rpcClient, runPromise } from "./t3.ts";

export type JsonObject = { readonly [key: string]: JsonValue };
export type SapRpcRawResponse = {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly code?: string;
  readonly httpStatus: number;
};
export type SapRpcRawFn = (m: string, p?: JsonObject, c?: JsonObject) => Promise<SapRpcRawResponse>;
export type SapRpcFn = <T = unknown>(m: string, p?: JsonObject, c?: JsonObject) => Promise<T>;
export type SapMcpToolInfo = { readonly name: string; readonly description?: string };
export type SapMcpClient = {
  readonly listTools: () => Promise<ReadonlyArray<SapMcpToolInfo>>;
  readonly callTool: <T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  readonly close: () => void;
};
type SettingsSnap = {
  readonly revision: number;
  readonly profiles: ReadonlyArray<{ readonly id: string; readonly label?: string }>;
};

export const LOCAL_MODIFIED_CLASS_SOURCE = `${[...MOCK_CLASS_SOURCE.slice(0, 15), '    " Local E2E change for Diff SAP', "    rv_order_id = 'ORD-0005'.", ...MOCK_CLASS_SOURCE.slice(16)].join("\n")}\n`;

const decodeLaunched = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);
const SETTINGS_CALLER: JsonObject = { surface: "settings", contributionId: "sap" };
const NOT_FOUND_RE = /not_found|not found|not bound|not attached|не привязан|не найден/i;
const STALE_BINDING_RE = /BINDING_STATE_UNKNOWN|BINDING_TRANSPORT_OPEN/i;
const REV_RE =
  /revision|conflict|stale|outdated|changed|409|изменились в другом окне|обновите их перед сохранением/i;
const BLOCK_THREAD_RE = /треде\s+[«"'“]([^»"'”]+)[»"'”]|thread\s+[«"'“]([^»"'”]+)[»"'”]/i;
const BLOCK_WS_RE = /(?:рабочей области|workspace|worktree)\s+[«"'“]([^»"'”]+)[»"'”]/i;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e ?? ""));

export async function assertGoSidecarEngine(): Promise<void> {
  const mode = await runPromise(
    Effect.map(HostProcess.Environment, (e) => e.SAP_ADE_ENGINE?.trim().toLowerCase() ?? ""),
  );
  expect(mode === "" || mode === "go").toBe(true);
}

export const createProjectThread = (projectPath: string, title: string, baseUrl: string) =>
  runPromise(
    Effect.flatMap(rpcClient(T3_HOME, baseUrl), (client) =>
      Effect.gen(function* () {
        const { projects } = yield* client["orchestration.getArchivedShellSnapshot"]({});
        const projectId = projects.find((e) => e.workspaceRoot === projectPath)?.id;
        if (!projectId)
          throw new Error(`Scenario project not found for workspaceRoot: ${projectPath}`);
        const suf = NodeCrypto.randomUUID();
        const threadId = ThreadId.make(`scenario:sap-ade:${suf}`);
        yield* client["orchestration.dispatchCommand"]({
          type: "thread.create",
          commandId: CommandId.make(`scenario:sap-ade:create:${suf}`),
          threadId,
          projectId,
          title,
          createdBy: "user",
          creationSource: "web",
          modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "main",
          worktreePath: null,
        });
        return { threadId, worktreePath: projectPath };
      }),
    ).pipe(Effect.scoped),
  );

export const createWorktreeThread = (project: string, title: string) =>
  runPromise(
    Effect.gen(function* () {
      const args = [
        "thread",
        "start",
        project,
        "Prepare SAP order workbench",
        "--title",
        title,
        "--worktree",
        "main",
        "--provider",
        "devReplay",
        "--model",
        "showcase",
        "--wait",
        "--json",
      ];
      const started = yield* makeState(T3_HOME)
        .cli(args, [0, 2])
        .pipe(
          Effect.retry({
            schedule: Schedule.spaced("250 millis"),
            times: 40,
            while: (e) => e.message.includes("is not advertised by provider devReplay"),
          }),
        );
      const { threadId } = yield* decodeLaunched(started.stdout);
      const wt = yield* run("git", ["worktree", "list", "--porcelain"], { cwd: project });
      const worktreePath =
        wt.stdout
          .split(/\r?\n/)
          .filter((l) => l.startsWith("worktree "))
          .map((l) => l.slice(9).trim())
          .find((p) => p && p !== project) ?? project;
      return { threadId, worktreePath };
    }),
  );

export const commitFileInRepo = (
  repoPath: string,
  relPath: string,
  content: string,
  message: string,
) =>
  runPromise(
    Effect.gen(function* () {
      const [fs, path] = [yield* FileSystem.FileSystem, yield* Path.Path];
      const full = path.join(repoPath, relPath);
      yield* fs.makeDirectory(path.dirname(full), { recursive: true });
      yield* fs.writeFileString(full, content);
      yield* run("git", ["add", relPath], { cwd: repoPath });
      yield* run(
        "git",
        [
          "-c",
          "user.name=Scenario",
          "-c",
          "user.email=scenario@example.invalid",
          "commit",
          "--quiet",
          "-m",
          message,
        ],
        { cwd: repoPath },
      );
    }),
  );

export function createBrowserSapRpcRaw(browser: Browser): SapRpcRawFn {
  return async (method, params = {}, caller) => {
    const payload: JsonObject = caller ? { method, params, caller } : { method, params };
    return (await browser.evaluate(async (arg: JsonValue) => {
      const inp = arg as {
        readonly method: string;
        readonly params: JsonObject;
        readonly caller?: JsonObject;
      };
      const res = await fetch(`/api/sap-ade/rpc/${encodeURIComponent(inp.method)}`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          params: inp.params,
          caller: inp.caller ?? { surface: "panel", contributionId: "sap" },
        }),
      });
      const txt = await res.text();
      if (!txt)
        return {
          ok: false,
          code: `http_${res.status}`,
          error: `Empty response (HTTP ${res.status})`,
          httpStatus: res.status,
        };
      const parsed = JSON.parse(txt) as Record<string, JsonValue>;
      return { ...parsed, ok: Boolean(parsed.ok), httpStatus: res.status } as JsonValue;
    }, payload)) as unknown as SapRpcRawResponse;
  };
}

export function createBrowserSapRpc(browser: Browser): SapRpcFn {
  const rawRpc = createBrowserSapRpcRaw(browser);
  return async <T = unknown>(
    method: string,
    params: JsonObject = {},
    caller?: JsonObject,
  ): Promise<T> => {
    const r = await rawRpc(method, params, caller);
    if (!r?.ok)
      throw new Error(
        `SAP RPC ${method} failed (${r?.code ?? "error"}): ${r?.error ?? "unknown error"}`,
      );
    return r.data as T;
  };
}

async function retrySettingsRpc<T>(
  sapRpc: SapRpcFn,
  fn: (snap: SettingsSnap) => Promise<T>,
): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 10; i += 1) {
    const snap = await sapRpc<SettingsSnap>("sap.settings", {}, SETTINGS_CALLER);
    try {
      return await fn(snap);
    } catch (e) {
      last = e;
      if (!REV_RE.test(errMsg(e))) throw e;
    }
  }
  throw last instanceof Error ? last : new Error(errMsg(last));
}

export async function seedSapProfile(sapRpc: SapRpcFn, sapMock: SapMockServer) {
  const profileLabel = `${sapMock.label} #${NodeCrypto.randomUUID().slice(0, 6)}`;
  return retrySettingsRpc(sapRpc, async (snap) => {
    const profile = {
      label: profileLabel,
      system: sapMock.systemId,
      client: sapMock.client,
      baseUrl: sapMock.baseUrl,
      credentials: { user: "DEVUSER", password: "secret" },
    };
    const saved = await sapRpc<SettingsSnap>(
      "sap.settingsSaveProfile",
      { revision: snap.revision, verify: true, profile },
      SETTINGS_CALLER,
    );
    const hit = saved.profiles.find((p) => p.label === profileLabel);
    if (!hit?.id) throw new Error(`Saved SAP profile "${profileLabel}" not returned`);
    return { profileId: hit.id, profileLabel };
  });
}

export async function attachThreadWorktreeToProfile(
  sapRpc: SapRpcFn,
  thread: { readonly threadId: string; readonly worktreePath: string },
  profileId: string,
): Promise<string> {
  const caller: JsonObject = {
    surface: "panel",
    contributionId: "sap",
    workspaceId: thread.worktreePath,
    threadId: thread.threadId,
  };
  const r = await sapRpc<{ readonly workspaceId?: string; readonly id?: string }>(
    "sap.attach",
    { workspaceId: thread.worktreePath, profileId },
    caller,
  );
  return r.workspaceId ?? r.id ?? thread.worktreePath;
}

export async function seedSapProfileAndAttachThread(
  sapRpc: SapRpcFn,
  sapMock: SapMockServer,
  thread: { readonly threadId: string; readonly worktreePath: string },
) {
  const { profileId, profileLabel } = await seedSapProfile(sapRpc, sapMock);
  try {
    return {
      profileId,
      profileLabel,
      workspaceId: await attachThreadWorktreeToProfile(sapRpc, thread, profileId),
    };
  } catch (e) {
    await cleanupSapProfile(sapRpc, {
      id: profileId,
      threadId: thread.threadId,
      workspaceId: thread.worktreePath,
    }).catch(() => {});
    throw e;
  }
}

async function clearThreadBinding(sapRpc: SapRpcFn, threadId: string): Promise<boolean> {
  const id = threadId.trim();
  if (!id) return false;
  try {
    await sapRpc(
      "sap.binding.set",
      { threadId: id, profileId: "" },
      { surface: "panel", contributionId: "sap", threadId: id },
    );
    return true;
  } catch (e) {
    if (NOT_FOUND_RE.test(errMsg(e))) return false;
    throw e;
  }
}

async function releaseWsResources(
  sapRpc: SapRpcFn,
  workspaceId: string,
  threadId?: string,
): Promise<void> {
  const caller: JsonObject = {
    surface: "panel",
    contributionId: "sap",
    workspaceId,
    ...(threadId && { threadId }),
  };
  try {
    const prs = await sapRpc<{
      readonly prs?: ReadonlyArray<{ readonly id?: string; readonly state?: string }>;
    }>("sap.pr.list", { workspaceId }, caller);
    for (const pr of prs?.prs ?? [])
      if (pr.id && pr.state !== "closed" && pr.state !== "merged")
        await sapRpc("sap.pr.close", { prId: pr.id, workspaceId }, caller).catch(() => {});
  } catch {}
  try {
    const ctx = await sapRpc<{
      readonly transports?: ReadonlyArray<{ readonly number?: string; readonly trkorr?: string }>;
      readonly boundTransport?: string;
    }>("sap.context", { workspaceId }, caller);
    const nums = new Set(
      [ctx?.boundTransport, ...(ctx?.transports ?? []).map((t) => t.number ?? t.trkorr)].filter(
        (v): v is string => Boolean(v),
      ),
    );
    for (const number of nums)
      await sapRpc("sap.unbindTransport", { workspaceId, number }, caller).catch(() => {});
  } catch {}
}

async function detachWs(
  sapRpc: SapRpcFn,
  workspaceId: string,
  profileId: string,
  threadId?: string,
): Promise<boolean> {
  const ws = workspaceId.trim();
  if (!ws) return false;
  const caller: JsonObject = {
    surface: threadId ? "panel" : "settings",
    contributionId: "sap",
    workspaceId: ws,
    ...(threadId && { threadId }),
  };
  const runDetach = () =>
    sapRpc("sap.settingsDetach", { workspaceId: ws, profileId, confirmed: true }, caller);
  try {
    await runDetach();
    return true;
  } catch (e) {
    const msg = errMsg(e);
    if (NOT_FOUND_RE.test(msg)) return false;
    if (!/BINDING_TRANSPORT_OPEN|BINDING_STATE_UNKNOWN|транспорт|transport|open.*pr/i.test(msg))
      throw e;
    await releaseWsResources(sapRpc, ws, threadId);
    try {
      await runDetach();
      return true;
    } catch (e2) {
      if (NOT_FOUND_RE.test(errMsg(e2))) return false;
      throw e2;
    }
  }
}

// Unbinds threads, transports, and workspaces so profile deletion succeeds across retries.
export async function cleanupSapProfile(
  sapRpc: SapRpcFn,
  spec: {
    readonly id?: string | undefined;
    readonly label?: string | undefined;
    readonly labelPrefix?: string | undefined;
    readonly threadId?: string | undefined;
    readonly workspaceId?: string | undefined;
    readonly ignoreStaleBindingErrors?: boolean | undefined;
  },
): Promise<void> {
  const match = (p: { readonly id: string; readonly label?: string }) =>
    (spec.id !== undefined && p.id === spec.id) ||
    (spec.label !== undefined && p.label === spec.label) ||
    (spec.labelPrefix !== undefined &&
      typeof p.label === "string" &&
      p.label.startsWith(spec.labelPrefix));
  const [retriedT, retriedW, skippedIds] = [
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
  ];
  let explicitCleared = false;
  let lastErr: unknown;
  for (let i = 0; i < 15; i += 1) {
    let snap = await sapRpc<SettingsSnap>("sap.settings", {}, SETTINGS_CALLER);
    const hits = snap.profiles.filter((p) => !skippedIds.has(p.id) && match(p));
    if (!hits.length) return;
    const t = hits[0]!;
    try {
      let changed = false;
      if (!explicitCleared && spec.threadId) {
        explicitCleared = true;
        changed = (await clearThreadBinding(sapRpc, spec.threadId)) || changed;
      }
      const seen = new Set<string>();
      const summary = await sapRpc("sap.bindings.summary", {}, SETTINGS_CALLER);
      if (typeof summary === "object" && summary !== null && !Array.isArray(summary)) {
        const wanted = t.id.trim().toLowerCase();
        for (const [k, raw] of Object.entries(summary as Record<string, unknown>)) {
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
          const e = raw as Record<string, unknown>;
          if (typeof e.profileId !== "string" || e.profileId.trim().toLowerCase() !== wanted)
            continue;
          const ws =
            typeof e.workspaceId === "string" && e.workspaceId.trim()
              ? e.workspaceId.trim()
              : k.trim();
          const tid =
            typeof e.threadId === "string" && e.threadId.trim() ? e.threadId.trim() : spec.threadId;
          if (tid) await clearThreadBinding(sapRpc, tid).catch(() => {});
          if (ws && !seen.has(ws)) {
            seen.add(ws);
            if (await detachWs(sapRpc, ws, t.id, tid)) changed = true;
          }
        }
      }
      if (
        spec.workspaceId &&
        !seen.size &&
        (await detachWs(sapRpc, spec.workspaceId, t.id, spec.threadId))
      )
        changed = true;
      if (changed) {
        snap = await sapRpc<SettingsSnap>("sap.settings", {}, SETTINGS_CALLER);
        if (!snap.profiles.some((p) => p.id === t.id)) continue;
      }
      await sapRpc(
        "sap.settingsDeleteProfile",
        { id: t.id, revision: snap.revision, confirmed: true },
        SETTINGS_CALLER,
      );
      if (hits.length === 1) return;
    } catch (cause) {
      lastErr = cause;
      const msg = errMsg(cause);
      if (/not_found|not found/i.test(msg)) {
        if (hits.length === 1) return;
        continue;
      }
      const tm = msg.match(BLOCK_THREAD_RE);
      const bt = (tm?.[1] ?? tm?.[2])?.trim();
      if (bt && !retriedT.has(bt)) {
        retriedT.add(bt);
        try {
          await clearThreadBinding(sapRpc, bt);
        } catch (unbindErr) {
          if (spec.ignoreStaleBindingErrors && STALE_BINDING_RE.test(errMsg(unbindErr))) {
            skippedIds.add(t.id);
            continue;
          }
          throw unbindErr;
        }
        continue;
      }
      const bw = msg.match(BLOCK_WS_RE)?.[1]?.trim();
      if (bw && !retriedW.has(bw)) {
        retriedW.add(bw);
        await releaseWsResources(sapRpc, bw, spec.threadId);
        try {
          await detachWs(sapRpc, bw, t.id, spec.threadId);
        } catch (detachErr) {
          if (spec.ignoreStaleBindingErrors && STALE_BINDING_RE.test(errMsg(detachErr))) {
            skippedIds.add(t.id);
            continue;
          }
        }
        continue;
      }
      if (spec.ignoreStaleBindingErrors && STALE_BINDING_RE.test(msg)) {
        skippedIds.add(t.id);
        continue;
      }
      if (!REV_RE.test(msg))
        throw new Error(`Failed to delete SAP profile "${t.id}": ${msg}`, { cause });
    }
  }
  throw new Error(
    `Failed to delete SAP profile (${spec.id ?? spec.label ?? spec.labelPrefix ?? "unknown"})`,
    { cause: lastErr },
  );
}

export function createSapUiHelpers(browser: Browser, screen: TestFixtures["screen"]) {
  return {
    openSapPanel: async () => {
      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      if ((await sapTabs.count()) > 0 && (await sapTabs.first().isVisible())) return;
      const toggle = screen.getByRole("button", "Toggle right panel");
      await expect(toggle).toBeVisible({ timeout: 90_000 });
      await toggle.tap();
      const openSurf = browser.locator('[aria-label="Open a surface"]');
      if ((await openSurf.count()) > 0) await openSurf.getByRole("button", /^SAP\b/).tap();
      else if ((await sapTabs.count()) === 0)
        await screen.getByRole("button", "SAP", { exact: true }).first().tap();
      await expect(sapTabs).toBeVisible({ timeout: 60_000 });
    },
    switchToSapTab: async () => {
      await screen.getByRole("button", "SAP", { exact: true }).first().tap();
      await expect(browser.locator('[aria-label="Разделы SAP"]')).toBeVisible();
    },
    openObjectAction: async (objectName: string, actionLabel: string) => {
      const tr = browser.locator(
        `[data-slot="sap-object-action-menu-trigger"][aria-label="Действия для ${objectName}"]`,
      );
      await expect(tr).toBeVisible();
      await tr.tap();
      const menu = browser.locator('[data-slot="sap-object-action-menu"]');
      await expect(menu).toBeVisible();
      await menu.getByRole("button", actionLabel, { exact: true }).tap();
    },
    sapViewSurface: (k: string) =>
      browser.locator(`[data-slot="sap-view-surface"][data-sap-view-key="${k}"]`),
    assertNoRawSapJsonTab: async () =>
      expect(await screen.getByText(/\.(sap-inspect|sap-table|sap-diff)\.json/i).count()).toBe(0),
  };
}

export async function createSapMcpClient(opts: {
  readonly sapRpc: SapRpcFn;
  readonly worktreePath: string;
  readonly threadId: string;
}): Promise<SapMcpClient> {
  const probeDir = NodePath.join(
    T3_HOME,
    "userdata/providers/antigravity",
    `e2e-sap-mcp-${NodeCrypto.randomUUID().slice(0, 8)}`,
  );
  NodeFS.mkdirSync(probeDir, { recursive: true });
  const close = () => {
    try {
      NodeFS.rmSync(probeDir, { recursive: true, force: true });
    } catch {}
  };
  let [mcpUrl, mcpToken] = ["", ""];
  try {
    await retrySettingsRpc(opts.sapRpc, (snap) =>
      opts.sapRpc(
        "sap.settingsSetAgentMcp",
        { revision: snap.revision, enabled: true },
        SETTINGS_CALLER,
      ),
    );
    const cfgPath = NodePath.join(probeDir, "config/plugins/sap-ade/mcp_config.json");
    const env = (
      JSON.parse(NodeFS.readFileSync(cfgPath, "utf8")) as {
        readonly mcpServers?: Record<string, { readonly env?: Record<string, string> }>;
      }
    ).mcpServers?.["sap-ade"]?.env;
    [mcpUrl, mcpToken] = [env?.SAP_ADE_MCP_URL ?? "", env?.SAP_ADE_MCP_TOKEN ?? ""];
    if (!mcpUrl || !mcpToken)
      throw new Error(`SAP ADE MCP bridge config missing URL/token in ${cfgPath}`);
  } finally {
    close();
  }
  let [reqId, sessionId] = [0, null as string | null];
  const postMcp = async <T = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${mcpToken}`,
        "x-sap-ade-worktree-root": opts.worktreePath,
        "x-sap-ade-thread-id": opts.threadId,
        ...(sessionId && { "mcp-session-id": sessionId }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++reqId,
        method,
        ...(params !== undefined && { params }),
      }),
    });
    sessionId = res.headers.get("mcp-session-id") ?? sessionId;
    const text = await res.text();
    if (!res.ok) throw new Error(`SAP MCP ${method} HTTP ${res.status}: ${text}`);
    const env = JSON.parse(text) as {
      readonly result?: T;
      readonly error?: { readonly code?: number; readonly message?: string };
    };
    if (env.error)
      throw new Error(
        `SAP MCP ${method} error (${env.error.code ?? "err"}): ${env.error.message ?? "unknown"}`,
      );
    return env.result as T;
  };
  await postMcp("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "sap-ade-e2e", version: "1.3.0" },
  });
  return {
    listTools: async () =>
      (await postMcp<{ readonly tools?: ReadonlyArray<SapMcpToolInfo> }>("tools/list", {})).tools ??
      [],
    callTool: async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ) => {
      const r = await postMcp<{
        readonly structuredContent?: unknown;
        readonly content?: ReadonlyArray<{ readonly text?: string }>;
        readonly isError?: boolean;
      }>("tools/call", { name, arguments: args });
      if (r.isError)
        throw new Error(
          `SAP MCP tool ${name} failed: ${r.content?.map((c) => c.text ?? "").join("\n") || JSON.stringify(r.structuredContent ?? r)}`,
        );
      if (r.structuredContent !== undefined) return r.structuredContent as T;
      const first = r.content?.find((c) => typeof c.text === "string")?.text;
      if (first) {
        try {
          return JSON.parse(first) as T;
        } catch {
          return { text: first } as unknown as T;
        }
      }
      return {} as T;
    },
    close,
  };
}
