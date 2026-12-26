// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- Browser-side fetch inside browser.evaluate runs in Chromium with session cookies; node:crypto/fs/path manage isolated E2E fixtures.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Browser } from "@e2e-dev/web";
import { CommandId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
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

export const LOCAL_MODIFIED_CLASS_SOURCE =
  [
    ...MOCK_CLASS_SOURCE.slice(0, 15),
    '    " Local E2E change for Diff SAP',
    "    rv_order_id = 'ORD-0005'.",
    ...MOCK_CLASS_SOURCE.slice(16),
  ].join("\n") + "\n";

const decodeLaunched = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);

export async function assertGoSidecarEngine(): Promise<void> {
  const engineMode = await runPromise(
    Effect.map(HostProcess.Environment, (env) => env.SAP_ADE_ENGINE?.trim().toLowerCase() ?? ""),
  );
  expect(engineMode === "" || engineMode === "go").toBe(true);
}

export const createProjectThread = (projectPath: string, title: string, baseUrl: string) =>
  runPromise(
    Effect.flatMap(rpcClient(T3_HOME, baseUrl), (client) =>
      Effect.gen(function* () {
        const { projects } = yield* client["orchestration.getArchivedShellSnapshot"]({});
        const projectId = projects.find((entry) => entry.workspaceRoot === projectPath)?.id;
        if (!projectId) {
          throw new Error(`Scenario project not found for workspaceRoot: ${projectPath}`);
        }
        const suffix = NodeCrypto.randomUUID();
        const threadId = ThreadId.make(`scenario:sap-ade:${suffix}`);
        yield* client["orchestration.dispatchCommand"]({
          type: "thread.create",
          commandId: CommandId.make(`scenario:sap-ade:create:${suffix}`),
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
      const cli = makeState(T3_HOME).cli;
      const started = yield* cli(
        [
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
        ],
        [0, 2],
      ).pipe(
        Effect.retry({
          schedule: Schedule.spaced("250 millis"),
          times: 40,
          while: (error) => error.message.includes("is not advertised by provider devReplay"),
        }),
      );
      const { threadId } = yield* decodeLaunched(started.stdout);
      const wtList = yield* run("git", ["worktree", "list", "--porcelain"], { cwd: project });
      const worktrees = wtList.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length).trim())
        .filter((entry) => entry.length > 0);
      const worktreePath = worktrees.find((entry) => entry !== project) ?? project;
      return { threadId, worktreePath };
    }),
  );

export const commitFileInRepo = (
  repoPath: string,
  relativePath: string,
  content: string,
  message: string,
) =>
  runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fullPath = path.join(repoPath, relativePath);
      yield* fs.makeDirectory(path.dirname(fullPath), { recursive: true });
      yield* fs.writeFileString(fullPath, content);
      const author = ["-c", "user.name=Scenario", "-c", "user.email=scenario@example.invalid"];
      yield* run("git", ["add", relativePath], { cwd: repoPath });
      yield* run("git", [...author, "commit", "--quiet", "--message", message], { cwd: repoPath });
    }),
  );

export interface SapRpcRawResponse {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly code?: string;
  readonly httpStatus: number;
}

export type SapRpcRawFn = (
  method: string,
  params?: JsonObject,
  caller?: JsonObject,
) => Promise<SapRpcRawResponse>;

export type SapRpcFn = <T = unknown>(
  method: string,
  params?: JsonObject,
  caller?: JsonObject,
) => Promise<T>;

export function createBrowserSapRpcRaw(browser: Browser): SapRpcRawFn {
  return async (
    method: string,
    params: JsonObject = {},
    caller?: JsonObject,
  ): Promise<SapRpcRawResponse> => {
    const payload: JsonObject = caller ? { method, params, caller } : { method, params };
    const raw = await browser.evaluate(async (arg: JsonValue) => {
      const input = arg as {
        readonly method: string;
        readonly params: JsonObject;
        readonly caller?: JsonObject;
      };
      const response = await fetch(`/api/sap-ade/rpc/${encodeURIComponent(input.method)}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          params: input.params,
          caller: input.caller ?? { surface: "panel", contributionId: "sap" },
        }),
      });
      const text = await response.text();
      if (!text) {
        return {
          ok: false,
          code: `http_${response.status}`,
          error: `Empty response body (HTTP ${response.status})`,
          httpStatus: response.status,
        };
      }
      const parsed = JSON.parse(text) as Record<string, JsonValue>;
      return {
        ...parsed,
        ok: Boolean(parsed.ok),
        httpStatus: response.status,
      } as JsonValue;
    }, payload);
    return raw as unknown as SapRpcRawResponse;
  };
}

export function createBrowserSapRpc(browser: Browser): SapRpcFn {
  const rawRpc = createBrowserSapRpcRaw(browser);
  return async <T = unknown>(
    method: string,
    params: JsonObject = {},
    caller?: JsonObject,
  ): Promise<T> => {
    const result = await rawRpc(method, params, caller);
    if (!result?.ok) {
      throw new Error(
        `SAP RPC ${method} failed (${result?.code ?? "error"}): ${result?.error ?? "unknown error"}`,
      );
    }
    return result.data as T;
  };
}

const isRevisionConflictError = (cause: unknown): boolean => {
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /revision|conflict|stale|outdated|changed|409|изменились в другом окне|обновите их перед сохранением/i.test(
    message,
  );
};

interface SettingsSnapshotShape {
  readonly revision: number;
  readonly profiles: ReadonlyArray<{ readonly id: string; readonly label?: string }>;
}

export async function seedSapProfile(
  sapRpc: SapRpcFn,
  sapMock: SapMockServer,
): Promise<{ readonly profileId: string; readonly profileLabel: string }> {
  const caller: JsonObject = { surface: "settings", contributionId: "sap" };
  const profileLabel = `${sapMock.label} #${NodeCrypto.randomUUID().slice(0, 6)}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const snapshot = await sapRpc<SettingsSnapshotShape>("sap.settings", {}, caller);
    try {
      const saved = await sapRpc<SettingsSnapshotShape>(
        "sap.settingsSaveProfile",
        {
          revision: snapshot.revision,
          verify: true,
          profile: {
            label: profileLabel,
            system: sapMock.systemId,
            client: sapMock.client,
            baseUrl: sapMock.baseUrl,
            credentials: { user: "DEVUSER", password: "secret" },
          },
        },
        caller,
      );
      const matched = saved.profiles.find((p) => p.label === profileLabel);
      if (!matched?.id) {
        throw new Error(`Saved SAP profile "${profileLabel}" not returned in snapshot`);
      }
      return { profileId: matched.id, profileLabel };
    } catch (cause) {
      lastError = cause;
      if (!isRevisionConflictError(cause)) throw cause;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to save SAP profile "${profileLabel}" after revision retries`);
}

export async function attachThreadWorktreeToProfile(
  sapRpc: SapRpcFn,
  thread: { readonly threadId: string; readonly worktreePath: string },
  profileId: string,
): Promise<string> {
  const attached = await sapRpc<{ readonly workspaceId?: string; readonly id?: string }>(
    "sap.attach",
    { workspaceId: thread.worktreePath, profileId },
    {
      surface: "panel",
      contributionId: "sap",
      workspaceId: thread.worktreePath,
      threadId: thread.threadId,
    },
  );
  return attached.workspaceId ?? attached.id ?? thread.worktreePath;
}

export async function seedSapProfileAndAttachThread(
  sapRpc: SapRpcFn,
  sapMock: SapMockServer,
  thread: { readonly threadId: string; readonly worktreePath: string },
): Promise<{
  readonly profileId: string;
  readonly profileLabel: string;
  readonly workspaceId: string;
}> {
  const { profileId, profileLabel } = await seedSapProfile(sapRpc, sapMock);
  try {
    const workspaceId = await attachThreadWorktreeToProfile(sapRpc, thread, profileId);
    return { profileId, profileLabel, workspaceId };
  } catch (error) {
    await cleanupSapProfile(sapRpc, {
      id: profileId,
      threadId: thread.threadId,
      workspaceId: thread.worktreePath,
    }).catch(() => {});
    throw error;
  }
}

async function detachWorkspacesForProfile(
  sapRpc: SapRpcFn,
  profileId: string,
  caller: JsonObject,
  options?: {
    readonly threadId?: string | undefined;
    readonly workspaceId?: string | undefined;
  },
): Promise<number> {
  const seenWorkspaceIds = new Set<string>();
  let detachedCount = 0;
  const detachOne = async (workspaceId: string) => {
    const trimmed = workspaceId.trim();
    if (trimmed.length === 0 || seenWorkspaceIds.has(trimmed)) return;
    seenWorkspaceIds.add(trimmed);
    const detachCaller: JsonObject = {
      surface: options?.threadId ? "panel" : "settings",
      contributionId: "sap",
      workspaceId: trimmed,
      ...(options?.threadId ? { threadId: options.threadId } : {}),
    };
    try {
      await sapRpc(
        "sap.settingsDetach",
        { workspaceId: trimmed, profileId, confirmed: true },
        detachCaller,
      );
      detachedCount += 1;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause ?? "");
      if (!/not_found|not found|not bound|not attached|не привязан|не найден/i.test(message)) {
        throw cause;
      }
    }
  };

  const summary = await sapRpc("sap.bindings.summary", {}, caller);
  if (typeof summary === "object" && summary !== null && !Array.isArray(summary)) {
    const wanted = profileId.trim().toLowerCase();
    for (const [pathKey, rawEntry] of Object.entries(summary as Record<string, unknown>)) {
      if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) continue;
      const entry = rawEntry as Record<string, unknown>;
      const entryProfileId = typeof entry.profileId === "string" ? entry.profileId.trim() : "";
      if (entryProfileId.toLowerCase() !== wanted) continue;
      const workspaceId =
        typeof entry.workspaceId === "string" && entry.workspaceId.trim().length > 0
          ? entry.workspaceId.trim()
          : pathKey.trim();
      await detachOne(workspaceId);
    }
  }
  if (options?.workspaceId && seenWorkspaceIds.size === 0) {
    await detachOne(options.workspaceId);
  }
  return detachedCount;
}

const BLOCKING_THREAD_ERROR_RE = /треде\s+[«"'“]([^»"'”]+)[»"'”]|thread\s+[«"'“]([^»"'”]+)[»"'”]/i;

function extractBlockingThreadId(message: string): string | undefined {
  const match = message.match(BLOCKING_THREAD_ERROR_RE);
  const raw = (match?.[1] ?? match?.[2])?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

async function clearThreadBinding(sapRpc: SapRpcFn, threadId: string): Promise<boolean> {
  const trimmed = threadId.trim();
  if (trimmed.length === 0) return false;
  try {
    await sapRpc(
      "sap.binding.set",
      { threadId: trimmed, profileId: "" },
      { surface: "panel", contributionId: "sap", threadId: trimmed },
    );
    return true;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause ?? "");
    if (/not_found|not found|not bound|not attached|не привязан|не найден/i.test(message)) {
      return false;
    }
    throw cause;
  }
}

export async function cleanupSapProfile(
  sapRpc: SapRpcFn,
  profileIdOrLabel: {
    readonly id?: string | undefined;
    readonly label?: string | undefined;
    readonly threadId?: string | undefined;
    readonly workspaceId?: string | undefined;
  },
): Promise<void> {
  const caller: JsonObject = { surface: "settings", contributionId: "sap" };
  const retriedBlockingThreads = new Set<string>();
  let explicitThreadCleared = false;
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    let snapshot = await sapRpc<SettingsSnapshotShape>("sap.settings", {}, caller);
    const target = snapshot.profiles.find(
      (profile) =>
        (profileIdOrLabel.id !== undefined && profile.id === profileIdOrLabel.id) ||
        (profileIdOrLabel.label !== undefined && profile.label === profileIdOrLabel.label),
    );
    if (!target) return;

    try {
      let detachedThread = false;
      if (!explicitThreadCleared && profileIdOrLabel.threadId) {
        explicitThreadCleared = true;
        detachedThread = await clearThreadBinding(sapRpc, profileIdOrLabel.threadId);
      }
      const detachedCount = await detachWorkspacesForProfile(sapRpc, target.id, caller, {
        threadId: profileIdOrLabel.threadId,
        workspaceId: profileIdOrLabel.workspaceId,
      });
      if (detachedCount > 0 || detachedThread) {
        snapshot = await sapRpc<SettingsSnapshotShape>("sap.settings", {}, caller);
        if (!snapshot.profiles.some((profile) => profile.id === target.id)) return;
      }
      await sapRpc(
        "sap.settingsDeleteProfile",
        { id: target.id, revision: snapshot.revision, confirmed: true },
        caller,
      );
      return;
    } catch (cause) {
      lastError = cause;
      const message = cause instanceof Error ? cause.message : String(cause ?? "");
      if (/not_found|not found/i.test(message)) return;
      const blockingThreadId = extractBlockingThreadId(message);
      if (blockingThreadId !== undefined && !retriedBlockingThreads.has(blockingThreadId)) {
        retriedBlockingThreads.add(blockingThreadId);
        await clearThreadBinding(sapRpc, blockingThreadId);
        continue;
      }
      if (!isRevisionConflictError(cause)) {
        throw new Error(
          `Failed to delete SAP profile "${target.id}"${target.label ? ` (${target.label})` : ""}: ${message}`,
          { cause },
        );
      }
    }
  }
  throw new Error(
    `Failed to delete SAP profile (${profileIdOrLabel.id ?? profileIdOrLabel.label ?? "unknown"}) after retries`,
    { cause: lastError },
  );
}

export function createSapUiHelpers(browser: Browser, screen: TestFixtures["screen"]) {
  const openSapPanel = async () => {
    const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
    if ((await sapTabs.count()) > 0 && (await sapTabs.first().isVisible())) {
      return;
    }
    const toggleBtn = screen.getByRole("button", "Toggle right panel");
    await expect(toggleBtn).toBeVisible({ timeout: 90_000 });
    await toggleBtn.tap();
    const openSurface = browser.locator('[aria-label="Open a surface"]');
    if ((await openSurface.count()) > 0) {
      await openSurface.getByRole("button", /^SAP\b/).tap();
    } else if ((await sapTabs.count()) === 0) {
      await screen.getByRole("button", "SAP", { exact: true }).first().tap();
    }
    await expect(sapTabs).toBeVisible({ timeout: 60_000 });
  };

  const switchToSapTab = async () => {
    await screen.getByRole("button", "SAP", { exact: true }).first().tap();
    await expect(browser.locator('[aria-label="Разделы SAP"]')).toBeVisible();
  };

  const openObjectAction = async (objectName: string, actionLabel: string) => {
    const trigger = browser.locator(
      `[data-slot="sap-object-action-menu-trigger"][aria-label="Действия для ${objectName}"]`,
    );
    await expect(trigger).toBeVisible();
    await trigger.tap();
    const menu = browser.locator('[data-slot="sap-object-action-menu"]');
    await expect(menu).toBeVisible();
    await menu.getByRole("button", actionLabel, { exact: true }).tap();
  };

  const sapViewSurface = (viewKey: string) =>
    browser.locator(`[data-slot="sap-view-surface"][data-sap-view-key="${viewKey}"]`);

  const assertNoRawSapJsonTab = async () => {
    const rawJsonEntries = screen.getByText(/\.(sap-inspect|sap-table|sap-diff)\.json/i);
    expect(await rawJsonEntries.count()).toBe(0);
  };

  return {
    openSapPanel,
    switchToSapTab,
    openObjectAction,
    sapViewSurface,
    assertNoRawSapJsonTab,
  };
}

export interface SapMcpToolInfo {
  readonly name: string;
  readonly description?: string;
}

export interface SapMcpClient {
  readonly listTools: () => Promise<ReadonlyArray<SapMcpToolInfo>>;
  readonly callTool: <T = Record<string, unknown>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  readonly close: () => void;
}

/**
 * Connects directly to the running server's real `/mcp/sap-ade` endpoint using the
 * materialized Antigravity plugin bridge descriptor for an isolated temporary probe profile.
 */
export async function createSapMcpClient(options: {
  readonly sapRpc: SapRpcFn;
  readonly worktreePath: string;
  readonly threadId: string;
}): Promise<SapMcpClient> {
  const probeProfileDir = NodePath.join(
    T3_HOME,
    "userdata",
    "providers",
    "antigravity",
    `e2e-sap-mcp-${NodeCrypto.randomUUID().slice(0, 8)}`,
  );
  NodeFS.mkdirSync(probeProfileDir, { recursive: true });

  const cleanupProbe = () => {
    try {
      NodeFS.rmSync(probeProfileDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of probe directory.
    }
  };

  let mcpUrl = "";
  let mcpToken = "";
  try {
    const caller: JsonObject = { surface: "settings", contributionId: "sap" };
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const snapshot = await options.sapRpc<SettingsSnapshotShape>("sap.settings", {}, caller);
      try {
        await options.sapRpc(
          "sap.settingsSetAgentMcp",
          { revision: snapshot.revision, enabled: true },
          caller,
        );
        lastError = undefined;
        break;
      } catch (cause) {
        lastError = cause;
        if (!isRevisionConflictError(cause)) throw cause;
      }
    }
    if (lastError !== undefined) throw lastError;

    const mcpConfigPath = NodePath.join(
      probeProfileDir,
      "config",
      "plugins",
      "sap-ade",
      "mcp_config.json",
    );
    const parsed = JSON.parse(NodeFS.readFileSync(mcpConfigPath, "utf8")) as {
      readonly mcpServers?: Readonly<
        Record<string, { readonly env?: Readonly<Record<string, string>> }>
      >;
    };
    const env = parsed.mcpServers?.["sap-ade"]?.env;
    mcpUrl = env?.SAP_ADE_MCP_URL ?? "";
    mcpToken = env?.SAP_ADE_MCP_TOKEN ?? "";
    if (!mcpUrl || !mcpToken) {
      throw new Error(`SAP ADE MCP bridge config missing URL/token in ${mcpConfigPath}`);
    }
  } finally {
    cleanupProbe();
  }

  let requestId = 0;
  let mcpSessionId: string | null = null;
  const postMcp = async <T = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> => {
    requestId += 1;
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${mcpToken}`,
        "x-sap-ade-worktree-root": options.worktreePath,
        "x-sap-ade-thread-id": options.threadId,
        ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method,
        ...(params === undefined ? {} : { params }),
      }),
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) mcpSessionId = nextSession;
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`SAP MCP ${method} HTTP ${response.status}: ${text}`);
    }
    const envelope = JSON.parse(text) as {
      readonly result?: T;
      readonly error?: { readonly code?: number; readonly message?: string };
    };
    if (envelope.error) {
      throw new Error(
        `SAP MCP ${method} error (${envelope.error.code ?? "err"}): ${envelope.error.message ?? "unknown"}`,
      );
    }
    return envelope.result as T;
  };

  await postMcp("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "sap-ade-e2e", version: "1.3.0" },
  });

  return {
    listTools: async () => {
      const result = await postMcp<{ readonly tools?: ReadonlyArray<SapMcpToolInfo> }>(
        "tools/list",
        {},
      );
      return result.tools ?? [];
    },
    callTool: async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<T> => {
      const result = await postMcp<{
        readonly structuredContent?: unknown;
        readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
        readonly isError?: boolean;
      }>("tools/call", { name, arguments: args });
      if (result.isError) {
        const errText =
          result.content?.map((item) => item.text ?? "").join("\n") ||
          JSON.stringify(result.structuredContent ?? result);
        throw new Error(`SAP MCP tool ${name} returned error: ${errText}`);
      }
      if (result.structuredContent !== undefined) {
        return result.structuredContent as T;
      }
      const firstText = result.content?.find((item) => typeof item.text === "string")?.text;
      if (firstText) {
        try {
          return JSON.parse(firstText) as T;
        } catch {
          return { text: firstText } as unknown as T;
        }
      }
      return {} as T;
    },
    close: cleanupProbe,
  };
}
