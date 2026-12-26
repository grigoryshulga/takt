// oxlint-disable effecttsgo/node-builtin-import -- Host ports and the MCP stdio bridge script live at the Node filesystem boundary.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { resolveSapAdeSpillThresholdBytes, type SapAdeAgentToolDefinition } from "@sap-ade/core";
import type {
  CoreFailure,
  RpcCaller,
  SapAdeMcpRoleProfile,
  SecretStorePort,
  StatusBarItemUpdate,
} from "@sap-ade/core/ports";
import { AuthOrchestrationOperateScope, type ProjectId, type ThreadId } from "@t3tools/contracts";
import { registerActiveSapTransportTrackerBridge } from "@t3tools/issue-tracker-sap-transport/server/bridge";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, type HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import {
  cleanupAntigravitySapAdeMcpPlugins,
  syncAntigravitySapAdeMcpPlugins,
} from "./antigravityPluginMaterializer.ts";
import { enrichSapBindingsSummaryFromLocalDb } from "./bindingsSummary.ts";
import { buildSapDiagnosticsReport, readDiagnosticsAuditTail } from "./diagnosticsReport.ts";
import {
  createSapAdeGoHostClient,
  GoHostJsonRpcError,
  type GoHostMcpIdentity,
  type SapAdeGoHostClient,
} from "./goHostClient.ts";
import {
  SapAdeHostServices,
  type SapAdeAuthenticatedClient,
  type SapAdeHostServicesShape,
} from "./hostServices.ts";
import {
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
  type SapAdeMcpBridgeDescriptor,
} from "./mcpSeam.ts";
import {
  renderSapAdeMcpStdioBridge,
  SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME,
} from "./mcpStdioBridgeSource.ts";
import {
  filterSapAdeAgentToolsForCatalog,
  isSapAdeForbiddenAgentTool,
  isSapAdeToolAllowedInCatalog,
  parseSapAdeMcpRoleProfile,
  resolveSapAdeMcpRoleProfile,
} from "./mcpToolCatalog.ts";
import { createSapAdeEditorHostPort, type SapAdeEditorHost } from "./ports/editorHost.ts";
import {
  createSapAdeEventBus,
  redactSapPayload,
  redactSapSecrets,
  type SapAdeEventBus,
} from "./ports/eventBus.ts";
import { createSapAdeSecretStore } from "./ports/secretStore.ts";
import { createSapAdeSettingsPort, type SapAdeSettingsPort } from "./ports/settingsJson.ts";
import type { SapAdeRpcOutcome } from "./ports/uiBridge.ts";
import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  defaultIsWslUncPath,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
  type SapAdeRpcCallerStoreValue,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import {
  createSapPrBridge,
  createSapPrWorkspaceProfileResolver,
  registerActiveSapPrBridge,
} from "./prBridge.ts";
import { executeReadOnlyProfileRpc, isReadOnlyProfileOverrideMethod } from "./profileReadOnly.ts";
import {
  classifySapContextBinding,
  createSapAdeProjectSettingsStore,
  type SapAdeProjectSettingsStore,
} from "./projectSettings.ts";
import {
  SAP_ADE_API_WS_PATH,
  SAP_ADE_HEALTH_PATH,
  SAP_ADE_MCP_PATH,
  SAP_ADE_RPC_BODY_MAX_BYTES,
  SAP_ADE_RPC_PREFIX,
  SAP_ADE_WS_PATH,
  SAP_ADE_WS_PING_INTERVAL_MS,
  type SapAdeHealthResponse,
  type SapAdePushTopic,
  type SapAdeRpcRequest,
  type SapAdeRpcResponse,
  type SapAdeWsServerFrame,
  type SapUiPreferences,
  type SapWorkflowSettings,
} from "./protocol.ts";
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  normalizeSapPrWritingStyle,
  resolveEffectiveSapPrWritingStyle,
  sanitizeSapPrWritingStyle,
} from "./prWritingStyle.ts";
import {
  createDynamicSapAdeRpcPolicy,
  isAgentCallerSurface,
  isSapAdeHumanOnlyRpc,
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_REQUIRED_OPERATE_SCOPE,
  type SapAdeRpcPolicyResolver,
} from "./rpcPolicy.ts";
import {
  formatSyncError,
  mergeCoreAndHostSyncImport,
  mergeHostIntoSyncExport,
  type SapSyncExportParams,
  type SapSyncImportParams,
  type SapSyncImportResult,
  type SapSyncSnapshot,
} from "./sapSyncBridge.ts";
import { resolveSapAdeSidecar, type SapAdeSidecarResolution } from "./sidecarPath.ts";
import { materializeTaktWorktreeSkills } from "./skillMaterializer.ts";
import { createSapTransportTrackerBridge } from "./transportTrackerBridge.ts";
import {
  createSapAdeUiContextStore,
  enrichSapTaskContextMcpResponse,
  extractSapTaskContextPayload,
  reconcileUiContextWithTaskContext,
  sanitizeSapUiContextInput,
  type SapAdeUiContextStore,
} from "./uiContextStore.ts";

export const SAP_ADE_VERSION = "0.8.0";
export type SapAdeEngineMode = "go";
export interface SapAdeGoHostLaunchOverride {
  readonly executable: string;
  readonly args?: readonly string[] | undefined;
  readonly maxFrameBytes?: number | undefined;
  readonly initializeTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly shutdownGraceMs?: number | undefined;
  readonly cancelGraceMs?: number | undefined;
}
export const resolveSapAdeEngineMode = (
  _env?: Readonly<Record<string, string | undefined>>,
): SapAdeEngineMode => "go";
export interface SapAdeHttpLayerOptions {
  readonly wsPingIntervalMs?: number;
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly mcpSpillThresholdBytes?: number | boolean | null | undefined;
  readonly goHost?: SapAdeGoHostLaunchOverride | undefined;
}
export interface SapAdeRuntime {
  readonly engine: SapAdeEngineMode;
  readonly goHost: SapAdeGoHostClient;
  readonly rpcPolicy: SapAdeRpcPolicyResolver;
  readonly mcpTools: readonly SapAdeAgentToolDefinition[];
  readonly host: SapAdeHostServicesShape;
  readonly bridge: SapAdeMcpBridgeDescriptor;
  readonly bridgeToken: string;
  readonly pubsub: PubSub.PubSub<SapAdePushEvent>;
  readonly editor: SapAdeEditorHost;
  readonly events: SapAdeEventBus;
  readonly secrets: SecretStorePort;
  readonly settings: SapAdeSettingsPort;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly uiContext: SapAdeUiContextStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly sidecar: SapAdeSidecarResolution;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly autoAttachInFlight: Map<string, Promise<AutoAttachOutcome>>;
  readonly logAutoAttachWarning: (message: string, meta?: Record<string, unknown>) => void;
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly goMcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly mcpSpillThresholdBytes?: number | boolean | null | undefined;
}

interface SapAdePushEvent {
  readonly topic: SapAdePushTopic;
  readonly payload: Record<string, unknown>;
  readonly timestamp: number;
}
interface DeferredEditorEvent {
  readonly topic: SapAdePushTopic;
  readonly payload: Record<string, unknown>;
}
type AutoAttachOutcome = "attached" | "already_bound" | "skipped";
type RpcOutcome = SapAdeRpcOutcome & {
  readonly code?: string | undefined;
  readonly failure?: CoreFailure | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
};

const decodeJsonBody = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const deferredEditorEvents = new NodeAsyncHooks.AsyncLocalStorage<DeferredEditorEvent[]>();
const SUPPORTED_MCP_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
const VALID_MCP_SID_RE = /^[\x21-\x7e]{1,256}$/;

const nowMs = (): number => Date.now(); // oxlint-disable-line effecttsgo/global-date -- wall-clock timestamp for RPC telemetry
const formatJson = (v: unknown): string => JSON.stringify(v);
const readExplicitAgentMcpSetting = (sapDir: string): boolean | undefined => {
  try {
    const p: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(sapDir, "settings.json"), "utf8"),
    );
    if (isRec(p) && typeof p.agentMcp === "boolean") return p.agentMcp;
  } catch {}
  return undefined;
};
const writeMcpBridgeScript = (bridgeScript: string): void => {
  NodeFS.writeFileSync(bridgeScript, renderSapAdeMcpStdioBridge(), { mode: 0o600 });
  try {
    NodeFS.chmodSync(bridgeScript, 0o600);
  } catch {}
};
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const omitUndef = <T extends Record<string, unknown>>(obj: T): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

const publishTo = (
  pubsub: PubSub.PubSub<SapAdePushEvent>,
  topic: SapAdePushTopic,
  payload: Record<string, unknown>,
) => {
  void Effect.runFork(PubSub.publish(pubsub, { topic, payload, timestamp: nowMs() }));
};
const jsonResp = (body: unknown, status = 200, headers?: Readonly<Record<string, string>>) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store", "content-type": "application/json", ...headers },
  });
const unauth = (): SapAdeRpcResponse<never> => ({
  ok: false,
  code: "auth_invalid",
  error: "Authentication required.",
});
const rpcErr = (
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: omitUndef({ code, message, data }),
});
const tokensMatch = (a: string, b: string) => {
  const l = Buffer.from(a, "utf8");
  const r = Buffer.from(b, "utf8");
  return l.length === r.length && NodeCrypto.timingSafeEqual(l, r);
};

const sanitizeFailure = (v: unknown): CoreFailure | undefined => {
  if (!isRec(v) || typeof v.code !== "string" || !v.code) return undefined;
  const { effect, retry } = v;
  if (!["none", "unknown", "partial", "confirmed"].includes(String(effect))) return undefined;
  if (!["none", "safe", "after_reconcile", "after_user_action"].includes(String(retry)))
    return undefined;
  return omitUndef({
    code: v.code,
    effect,
    retry,
    phase: str(v.phase),
    message: typeof v.message === "string" ? redactSapSecrets(v.message) : undefined,
    details: isRec(v.details) ? redactSapPayload(v.details) : undefined,
  }) as unknown as CoreFailure;
};

const rpcEnvelope = (isStateful: boolean, o: RpcOutcome): SapAdeRpcResponse => {
  if (o.error !== undefined) {
    return omitUndef({
      ok: false,
      code: o.code || "rpc_error",
      error: redactSapSecrets(o.error),
      reviewState: o.reviewState,
      failure: sanitizeFailure(o.failure),
      details: o.details,
    }) as unknown as SapAdeRpcResponse;
  }
  if (isStateful && isRec(o.data) && (o.data.state === "unknown" || o.data.state === "stale")) {
    return {
      ok: false,
      code: "rpc_error",
      error: redactSapSecrets(
        str(o.data.diagnostic) ??
          str(o.data.message) ??
          "The SAP ADE operation outcome is uncertain.",
      ),
      reviewState: o.data.state,
    };
  }
  return { ok: true, data: o.data };
};

const readJsonBody = (request: HttpServerRequest.HttpServerRequest) => {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > SAP_ADE_RPC_BODY_MAX_BYTES)
    return Effect.succeed({ ok: false as const, status: 413 as const });
  return Effect.suspend(() => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((c) =>
        Effect.suspend(() => {
          size += c.byteLength;
          if (size > SAP_ADE_RPC_BODY_MAX_BYTES) return Effect.fail("too_large" as const);
          chunks.push(c);
          return Effect.void;
        }),
      ),
      Effect.flatMap(() => {
        const body = new Uint8Array(size);
        let off = 0;
        for (const c of chunks) {
          body.set(c, off);
          off += c.byteLength;
        }
        return decodeJsonBody(new TextDecoder().decode(body)).pipe(
          Effect.mapError(() => "invalid" as const),
        );
      }),
      Effect.match({
        onFailure: (r) => ({
          ok: false as const,
          status: r === "too_large" ? (413 as const) : (400 as const),
        }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );
  });
};

export const isMaterializableWorkspace = (
  c:
    | { readonly kind?: string | undefined; readonly hostId?: string | undefined }
    | null
    | undefined,
): boolean =>
  c != null &&
  (c.kind === "worktree" || c.kind === "repo") &&
  (c.hostId === undefined || c.hostId === "local");

export const isMaterializableSapContextWorkspace = (
  ws: { readonly kind?: string | undefined; readonly hostId?: string | undefined } | null,
  wsData: Record<string, unknown> | null,
): boolean =>
  ws !== null
    ? isMaterializableWorkspace(ws)
    : wsData !== null &&
      (wsData.hostId === undefined || typeof wsData.hostId === "string") &&
      isMaterializableWorkspace({
        kind: typeof wsData.kind === "string" ? wsData.kind : undefined,
        hostId: typeof wsData.hostId === "string" ? wsData.hostId : undefined,
      });

const resolveWorkspaceRef = async (rt: SapAdeRuntime, wsId?: string) => {
  if (!wsId?.trim()) return null;
  const { workspaces } = await rt.workspace.listWorkspaces();
  const can = canonicalWorkspacePath(wsId);
  return (
    workspaces.find((c) => c.id === wsId || (c.path && canonicalWorkspacePath(c.path) === can)) ??
    null
  );
};

const resolveProjectIdentity = async (
  host: SapAdeHostServicesShape,
  rawId?: string,
  rawRoot?: string,
) => {
  const projectId = str(rawId);
  const workspaceRoot = rawRoot?.trim() ? canonicalWorkspacePath(rawRoot.trim()) : undefined;
  if (projectId && workspaceRoot) return { projectId, workspaceRoot };
  const active = (
    await Effect.runPromise(host.listProjects().pipe(Effect.orElseSucceed(() => [])))
  ).filter((p) => !p.deletedAt);
  const match = projectId
    ? active.find((e) => e.id === projectId)
    : workspaceRoot
      ? active.find((e) => canonicalWorkspacePath(e.workspaceRoot) === workspaceRoot)
      : undefined;
  return omitUndef({
    projectId: projectId ?? match?.id,
    workspaceRoot:
      workspaceRoot ?? (match ? canonicalWorkspacePath(match.workspaceRoot) : undefined),
  }) as { readonly projectId?: string; readonly workspaceRoot?: string };
};

const autoAttachNewWorktree = (
  rt: Pick<
    SapAdeRuntime,
    | "goHost"
    | "workspace"
    | "host"
    | "projectSettings"
    | "autoAttachInFlight"
    | "logAutoAttachWarning"
  > & { readonly publish: (t: SapAdePushTopic, p: Record<string, unknown>) => void },
  ev: {
    readonly workspaceId: string;
    readonly worktreePath: string;
    readonly threadId?: string | undefined;
    readonly projectId?: string | undefined;
    readonly waitForProjection?: boolean | undefined;
  },
): Promise<AutoAttachOutcome> => {
  if (defaultIsWslUncPath(ev.worktreePath)) return Promise.resolve("skipped");
  const canPath = canonicalWorkspacePath(ev.worktreePath);
  const wsId = ev.workspaceId || workspaceIdForPath(canPath);
  const existing = rt.autoAttachInFlight.get(wsId);
  if (existing) return existing;

  const task = (async (): Promise<AutoAttachOutcome> => {
    try {
      if (rt.projectSettings.isWorktreeDetached(wsId, canPath)) return "skipped";
      if (ev.threadId) {
        const t = await Effect.runPromise(
          rt.host.findThread(ev.threadId as ThreadId).pipe(Effect.orElseSucceed(() => null)),
        );
        if (t && (t.deletedAt || t.archivedAt)) return "skipped";
      }
      const findWs = async () =>
        (await rt.workspace.listWorkspaces()).workspaces.find(
          (c) => c.id === wsId || (c.path && canonicalWorkspacePath(c.path) === canPath),
        );
      let [ws, projects] = await Promise.all([
        findWs(),
        Effect.runPromise(rt.host.listProjects().pipe(Effect.orElseSucceed(() => []))),
      ]);
      if (!ws && ev.waitForProjection !== false) {
        for (const ms of [25, 50, 100, 200]) {
          await new Promise<void>((r) => setTimeout(r, ms)); // oxlint-disable-line effecttsgo/global-timers -- bounded retry waiting for new worktree visibility
          if ((ws = await findWs())) break;
        }
      }
      if (ws && ws.kind !== "worktree") return "skipped";
      if (!ws) {
        const fb = ev.projectId
          ? projects.find((c) => c.id === ev.projectId && !c.deletedAt)
          : undefined;
        if (
          !fb ||
          canPath === canonicalWorkspacePath(fb.workspaceRoot) ||
          !NodeFS.existsSync(canPath)
        ) {
          rt.logAutoAttachWarning(
            "SAP ADE auto-attach skipped: worktree not found in workspace registry.",
            { workspaceId: wsId, worktreePath: canPath },
          );
          return "skipped";
        }
        const name = NodePath.basename(canPath) || fb.title;
        rt.workspace.registerPendingWorktree({
          workspaceId: wsId,
          worktreePath: canPath,
          projectId: fb.id,
          name,
        });
        ws = {
          id: wsId,
          kind: "worktree",
          path: canPath,
          hostId: "local",
          projectId: fb.id,
          name,
          displayName: name,
          branch: null,
        };
      }
      const resPath = ws.path ? canonicalWorkspacePath(ws.path) : canPath;
      if (rt.projectSettings.isWorktreeDetached(ws.id, resPath)) return "skipped";
      let threadId = ev.threadId;
      let projectId = ev.projectId ?? ws.projectId;
      if (!threadId) {
        const m = (
          await Effect.runPromise(rt.host.listActiveThreads().pipe(Effect.orElseSucceed(() => [])))
        ).find(
          (c) =>
            !c.deletedAt &&
            !c.archivedAt &&
            c.worktreePath &&
            canonicalWorkspacePath(c.worktreePath) === resPath,
        );
        if (m) {
          threadId = m.id;
          projectId ??= m.projectId;
        }
      }
      const proj = projectId ? projects.find((c) => c.id === projectId && !c.deletedAt) : undefined;
      const cfg = rt.projectSettings.get(
        omitUndef({
          projectId,
          workspaceRoot: proj ? canonicalWorkspacePath(proj.workspaceRoot) : undefined,
        }),
      );
      if (!cfg.isSapRepository || !cfg.autoAttachWorktrees || !cfg.defaultProfileId)
        return "skipped";

      const caller = omitUndef({
        surface: "panel",
        contributionId: "sap",
        workspaceId: ws.id,
        threadId,
      }) as unknown as RpcCaller;
      const ctxRes = await runWithSapAdeRpcCaller(
        {
          sessionId: "sap-ade-auto-attach",
          canOperate: false,
          isMutating: false,
          caller: omitUndef({ workspaceId: ws.id, threadId }),
        },
        () =>
          rt.goHost.rpcCall("sap.context", { workspaceId: ws.id, worktreePath: resPath }, caller),
      );
      if (!ctxRes.ok) return "skipped";
      const status = classifySapContextBinding(ctxRes.data);
      if (status === "bound") {
        await materializeTaktWorktreeSkills(resPath).catch(() => {});
        return "already_bound";
      }
      if (status === "detached" || rt.projectSettings.isWorktreeDetached(ws.id, resPath))
        return "skipped";

      const att = await runWithSapAdeRpcCaller(
        {
          sessionId: "sap-ade-auto-attach",
          canOperate: true,
          isMutating: true,
          caller: omitUndef({ workspaceId: ws.id, threadId }),
        },
        () =>
          rt.goHost.rpcCall(
            "sap.attach",
            { workspaceId: ws.id, profileId: cfg.defaultProfileId },
            caller,
          ),
      );
      if (!att.ok) {
        rt.logAutoAttachWarning("SAP ADE auto-attach skipped: could not attach default profile.", {
          workspaceId: ws.id,
          profileId: cfg.defaultProfileId,
          reason: redactSapSecrets(att.error),
        });
        return "skipped";
      }
      await materializeTaktWorktreeSkills(resPath).catch(() => {});
      rt.publish(
        "sap.binding.changed",
        omitUndef({
          workspaceId: ws.id,
          worktreePath: resPath,
          threadId,
          profileId: cfg.defaultProfileId,
          autoAttached: true,
        }),
      );
      return "attached";
    } catch {
      return "skipped";
    } finally {
      rt.autoAttachInFlight.delete(wsId);
    }
  })();
  rt.autoAttachInFlight.set(wsId, task);
  return task;
};

const makeRuntime = Effect.fn("SapAde.makeRuntime")(function* (
  options: SapAdeHttpLayerOptions = {},
) {
  const host = yield* SapAdeHostServices;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const executablePath = yield* HostProcess.ExecutablePath;
  const env = yield* HostProcess.Environment;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const effectContext = yield* Effect.context<never>();
  const runHost = Effect.runPromiseWith(effectContext);

  const sapDir = NodePath.join(host.stateDir, "sap-ade");
  NodeFS.mkdirSync(sapDir, { recursive: true, mode: 0o700 });
  const pubsub = yield* PubSub.unbounded<SapAdePushEvent>();
  const secrets = createSapAdeSecretStore({
    serverSecretStore: {
      get: (n) => runHost(host.serverSecretStore.get(n)),
      set: (n, b) => runHost(host.serverSecretStore.set(n, b)),
      remove: (n) => runHost(host.serverSecretStore.remove(n)),
      ...(host.serverSecretStore.isAvailable
        ? { isAvailable: () => runHost(host.serverSecretStore.isAvailable!()) }
        : {}),
    },
    resolveExternal: host.resolveExternalSecret
      ? (ref) => runHost(host.resolveExternalSecret!(ref))
      : null,
    ...(host.hasExternalSecretProviders
      ? { hasExternalProviders: () => runHost(host.hasExternalSecretProviders!()) }
      : {}),
  });
  const events = createSapAdeEventBus({
    log: (m, meta) => {
      Effect.runForkWith(effectContext)(Effect.logInfo(m, meta));
    },
  });
  const rawEngine = env.SAP_ADE_ENGINE?.trim().toLowerCase();
  if (rawEngine && rawEngine !== "go") {
    const msg =
      rawEngine === "js"
        ? "SAP_ADE_ENGINE=js is no longer supported (JS core was removed in v0.8.0); running on the Go engine (sap-ade-sidecar)."
        : `Unsupported SAP_ADE_ENGINE="${env.SAP_ADE_ENGINE ?? ""}"; SAP ADE runs exclusively on the Go engine.`;
    events.log(msg, { level: "warn" });
    yield* Effect.logWarning(msg);
  }
  const listeners = new Set<(topic: SapAdePushTopic, payload: Record<string, unknown>) => void>();
  let disposed = false;
  const subscribeTopic = (l: (t: SapAdePushTopic, p: Record<string, unknown>) => void) => {
    if (disposed) return () => {};
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  const publish = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    publishTo(pubsub, topic, payload);
    if (!disposed)
      for (const l of listeners) {
        try {
          l(topic, payload);
        } catch {}
      }
  };
  const publishEditor = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    const def = deferredEditorEvents.getStore();
    if (def && topic === "sap.view.opened") def.push({ topic, payload });
    else publish(topic, payload);
  };

  const projectSettings = createSapAdeProjectSettingsStore({
    filePath: NodePath.join(sapDir, "project-settings.json"),
  });
  const workspace = createSapAdeWorkspacePort({
    projectStore: {
      list: async () =>
        (await runHost(host.listProjects())).map((p) => ({
          id: p.id,
          title: p.title,
          workspaceRoot: p.workspaceRoot,
          deletedAt: p.deletedAt,
        })),
    },
    projectionStore: {
      listActiveThreads: async () =>
        (await runHost(host.listActiveThreads())).map((r) => ({
          id: r.id,
          projectId: r.projectId,
          title: r.title,
          branch: r.branch,
          worktreePath: r.worktreePath,
          archivedAt: r.archivedAt,
          deletedAt: r.deletedAt,
          ...(r.issues ? { issues: r.issues } : {}),
        })),
    },
    git: { createWorktree: (i) => runHost(host.createGitWorktree(i)) },
    worktreesDir: NodePath.join(sapDir, "worktrees"),
  });
  const editor = createSapAdeEditorHostPort({
    publish: publishEditor,
    resolveWorkspacePath: async (id) =>
      (await workspace.listWorkspaces()).workspaces.find((e) => e.id === id)?.path,
  });

  const configuredProfile =
    options.mcpRoleProfile !== undefined
      ? resolveSapAdeMcpRoleProfile(options.mcpRoleProfile)
      : (parseSapAdeMcpRoleProfile(env.SAP_ADE_MCP_ROLE_PROFILE) ?? undefined);
  let goMcpRoleProfile: SapAdeMcpRoleProfile | undefined;
  let refreshBridge: (() => void) | undefined;
  const syncPlugins = (enabled: boolean) =>
    syncAntigravitySapAdeMcpPlugins({
      stateDir: host.stateDir,
      bridge: getActiveSapAdeMcpBridge(),
      enabled,
    });

  const sidecar: SapAdeSidecarResolution = options.goHost
    ? { available: true, executable: options.goHost.executable, source: "configured" }
    : resolveSapAdeSidecar(
        omitUndef({
          platform,
          arch,
          env,
          configuredPath: env.SAP_ADE_SIDECAR_PATH,
          resourcesPath: host.resourcesPath,
        }) as unknown as Parameters<typeof resolveSapAdeSidecar>[0],
      );
  if (!sidecar.available)
    return yield* Effect.die(
      new Error("SAP ADE requires sap-ade-sidecar, but no executable was found."),
    );

  const spillThreshold =
    options.mcpSpillThresholdBytes !== undefined
      ? resolveSapAdeSpillThresholdBytes(options.mcpSpillThresholdBytes, {})
      : env.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES?.trim()
        ? resolveSapAdeSpillThresholdBytes(undefined, env)
        : resolveSapAdeSpillThresholdBytes(8192, {});

  const goHost = yield* Effect.acquireRelease(
    Effect.promise(() =>
      createSapAdeGoHostClient({
        ...omitUndef({
          args: options.goHost?.args,
          maxFrameBytes: options.goHost?.maxFrameBytes,
          initializeTimeoutMs: options.goHost?.initializeTimeoutMs,
          requestTimeoutMs: options.goHost?.requestTimeoutMs,
          shutdownGraceMs: options.goHost?.shutdownGraceMs,
          cancelGraceMs: options.goHost?.cancelGraceMs,
        }),
        executable: sidecar.executable,
        stateDir: sapDir,
        hostName: "T3Code",
        capabilities: {
          hostStorage: false,
          hostSettings: false,
          focusViaCaller: true,
          openPanel: true,
          statusBar: true,
          registerCommands: false,
        },
        config: {
          mcpServerName: "sap-ade",
          diffDirectory: ".sap-ade-diffs",
          historyDirectory: ".sap-ade-history",
          viewDirectory: ".sap-ade-views",
          contextDirectory: ".sap-ade/context",
          contextSpillThresholdBytes: spillThreshold,
          contextSpillMaxFiles: 50,
          contextSpillMaxAgeMs: 86_400_000,
          mcpRoleProfile: configuredProfile ?? "full",
          publicationGitSubdir: "sap-ade-publications",
          legacyPublicationGitSubdirs: ["orca-sap-publications"],
          auditLogFile: "audit.jsonl",
          policyFileName: ".sap-ade-policy.json",
        },
        env,
        secrets,
        workspace,
        onUiEvent: (topic, payload) => {
          if (topic === "sap.settings.changed") {
            if (typeof payload.agentMcp === "boolean") {
              setSapAdeMcpEnabled(payload.agentMcp);
              syncPlugins(payload.agentMcp);
            }
            const np = parseSapAdeMcpRoleProfile(payload.mcpRoleProfile);
            if (np && np !== goMcpRoleProfile) {
              goMcpRoleProfile = np;
              refreshBridge?.();
            }
          }
          publish(topic as SapAdePushTopic, redactSapPayload(payload));
        },
        onUiNotify: (p) =>
          publish(
            "sap.notification",
            omitUndef({
              title: redactSapSecrets(p.title),
              body: p.body !== undefined ? redactSapSecrets(p.body) : undefined,
              message: redactSapSecrets(p.body ?? p.title),
              tone: p.tone,
            }),
          ),
        onUiStatusBar: ({ items }) => {
          const numText = (item?: StatusBarItemUpdate) => {
            const n = item?.text !== undefined ? Number.parseInt(item.text, 10) : Number.NaN;
            return Number.isFinite(n) && n >= 0 ? n : undefined;
          };
          const base = omitUndef({
            workspaceId: items
              .map((i) => str((i as { readonly workspaceId?: unknown }).workspaceId))
              .find(Boolean),
            pendingApprovals: numText(items.find((i) => i.id === "sap-approvals")),
            activeAgentRequests: numText(items.find((i) => i.id === "agent-mcp")),
          });
          for (const item of items)
            publish("sap.status.changed", { ...base, id: item.id, visible: item.visible, item });
        },
        onUiOpenPanel: (p) =>
          publish(
            "sap.panel.open",
            omitUndef({
              panel: p.panel,
              openedAt: nowMs(),
              workspaceId: p.workspaceId,
              threadId: p.threadId,
            }),
          ),
        onEditorOpenLocalFile: (p) =>
          publish(
            "sap.openLocalFile",
            omitUndef({
              workspaceId: p.workspaceId,
              relativePath: p.relativePath,
              readonly: p.readonly,
            }),
          ),
        onEditorOpenSapView: (p) =>
          editor
            .openSapView(
              omitUndef({
                workspaceId: p.workspaceId,
                viewKind: p.viewKind,
                snapshotPath: p.snapshotPath,
                viewId: p.viewId,
                token: p.token,
                document: p.document,
              }) as unknown as Parameters<typeof editor.openSapView>[0],
            )
            .then((res) => {
              if (!res.opened)
                publishEditor("sap.view.opened", {
                  workspaceId: p.workspaceId,
                  viewKind: p.viewKind,
                  viewId: p.viewId ?? p.token ?? "",
                  token: p.token ?? null,
                  snapshotPath: p.snapshotPath,
                  document: p.document ?? null,
                });
            }),
        onHostLog: (p) => events.log(p.message, { level: p.level, ...p.meta }),
        onStderr: (line) => events.log(`sap-ade-sidecar stderr: ${line}`, { level: "warn" }),
      }),
    ),
    (client) => Effect.promise(() => client.shutdown()),
  );

  const initGo = yield* Effect.promise(() =>
    goHost.settingsGetAll().catch(() => ({}) as Record<string, unknown>),
  );
  setSapAdeMcpEnabled(readExplicitAgentMcpSetting(sapDir) ?? true);
  goMcpRoleProfile = parseSapAdeMcpRoleProfile(initGo.mcpRoleProfile) ?? "full";

  const rpcPolicy = createDynamicSapAdeRpcPolicy(
    goHost.rpcManifest,
    SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  );
  const settings = createSapAdeSettingsPort({
    settingsPath: NodePath.join(sapDir, "settings.json"),
  });
  const uiContext = createSapAdeUiContextStore();
  const autoAttachInFlight = new Map<string, Promise<AutoAttachOutcome>>();
  const logAutoAttachWarning = (message: string, meta?: Record<string, unknown>) => {
    events.log(message, { level: "warn", ...meta });
    Effect.runForkWith(effectContext)(Effect.logWarning(message, meta));
  };

  yield* host
    .subscribeWorkspaceEvents((ev) => {
      const wtPath = ev.path ? canonicalWorkspacePath(ev.path) : undefined;
      const wsId = wtPath ? workspaceIdForPath(wtPath) : undefined;
      publish(
        "sap.binding.changed",
        omitUndef({ workspaceId: wsId, worktreePath: wtPath, threadId: ev.threadId }),
      );
      if (ev.type === "workspace.changed") {
        workspace.emitWorkspaceChanged(wsId ? { workspaceId: wsId } : undefined);
        goHost.notifyWorkspaceChanged(wsId ? { workspaceId: wsId } : {});
        if (wtPath && wsId)
          void autoAttachNewWorktree(
            {
              goHost,
              workspace,
              host,
              projectSettings,
              publish,
              logAutoAttachWarning,
              autoAttachInFlight,
            },
            {
              workspaceId: wsId,
              worktreePath: wtPath,
              threadId: ev.threadId,
              projectId: ev.projectId,
            },
          );
        return;
      }
      if (wsId || wtPath) projectSettings.clearWorktreeDetached(wsId ?? "", wtPath);
      if (wsId) {
        editor.clearWorkspace(wsId);
        uiContext.clearWorkspace(wsId);
      }
      const rem = omitUndef({ workspaceId: wsId, workspaceListId: ev.threadId });
      workspace.emitWorkspaceRemoved(rem);
      goHost.notifyWorkspaceRemoved(rem);
    })
    .pipe(Effect.forkScoped);

  const effectiveProfile = (): SapAdeMcpRoleProfile =>
    configuredProfile ?? goMcpRoleProfile ?? "full";
  const bridgeToken = NodeCrypto.randomBytes(32).toString("base64url");
  const bridgeScript = NodePath.join(sapDir, SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME);
  writeMcpBridgeScript(bridgeScript);
  const port =
    Option.isSome(httpServer) && NetAddress.isInetAddress(httpServer.value.address)
      ? httpServer.value.address.port
      : undefined;
  if (!port)
    yield* Effect.logWarning("sap-ade.mcp.bridge.port-unavailable", {
      reason: port === 0 ? "port-zero" : "no-http-server",
    });
  const buildBridge = (): SapAdeMcpBridgeDescriptor => {
    const profile = effectiveProfile();
    return {
      url: `http://127.0.0.1:${port ?? 0}${SAP_ADE_MCP_PATH}`,
      token: bridgeToken,
      nodeCommand: executablePath,
      scriptPath: bridgeScript,
      electronRunAsNode: host.mode === "desktop",
      ...(profile === "full" ? {} : { roleProfile: profile }),
    };
  };
  const bridge = buildBridge();
  const trackerBridge = createSapTransportTrackerBridge({
    goHost,
    projectSettings,
    workspace,
    host,
    getRoleProfile: effectiveProfile,
    publish,
  });
  const prBridge = createSapPrBridge({
    goHost,
    subscribeTopic,
    resolveProfilesForWorkspace: createSapPrWorkspaceProfileResolver({
      goHost,
      projectSettings,
      workspace,
      host,
      subscribeTopic,
    }),
  });

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      registerActiveSapAdeMcpBridge(bridge);
      syncPlugins(isSapAdeMcpEnabled());
      registerActiveSapTransportTrackerBridge(trackerBridge);
      registerActiveSapPrBridge(prBridge);
      refreshBridge = () => {
        registerActiveSapAdeMcpBridge(buildBridge());
        syncPlugins(isSapAdeMcpEnabled());
      };
    }),
    () =>
      Effect.sync(() => {
        refreshBridge = undefined;
        registerActiveSapAdeMcpBridge(undefined);
        registerActiveSapTransportTrackerBridge(null);
        registerActiveSapPrBridge(null);
        disposed = true;
        listeners.clear();
        cleanupAntigravitySapAdeMcpPlugins(host.stateDir);
      }),
  );

  return {
    engine: "go" as const,
    goHost,
    rpcPolicy,
    mcpTools: goHost.mcpTools,
    host,
    bridge,
    bridgeToken,
    pubsub,
    editor,
    events,
    secrets,
    settings,
    projectSettings,
    uiContext,
    workspace,
    sidecar,
    platform,
    arch,
    env,
    autoAttachInFlight,
    logAutoAttachWarning,
    ...(configuredProfile ? { mcpRoleProfile: configuredProfile } : {}),
    get goMcpRoleProfile() {
      return goMcpRoleProfile;
    },
    ...(options.mcpSpillThresholdBytes !== undefined
      ? { mcpSpillThresholdBytes: options.mcpSpillThresholdBytes }
      : {}),
  } satisfies SapAdeRuntime;
});

const executeCoreRpc = async (
  rt: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<RpcOutcome> => {
  const params = isRec(rawParams) ? rawParams : {};
  if (isReadOnlyProfileOverrideMethod(method) && str(params.profileId)) {
    try {
      return {
        data: await executeReadOnlyProfileRpc(
          { goHost: rt.goHost, secrets: rt.secrets, sidecar: rt.sidecar, workspace: rt.workspace },
          method,
          params,
          signal,
        ),
      };
    } catch (err) {
      return {
        error: redactSapSecrets(
          err instanceof Error
            ? err.message
            : "Не удалось выполнить чтение SAP с выбранным профилем.",
        ),
      };
    }
  }
  let goCaller: RpcCaller = caller;
  let goParams: unknown = rawParams;
  if (!method.startsWith("sap.binding.")) {
    const focused = await rt.workspace.readFocusedContext();
    goCaller = omitUndef({
      surface: caller.surface,
      contributionId: caller.contributionId,
      workspaceId: focused?.workspaceId,
      threadId: caller.threadId,
    }) as unknown as RpcCaller;
    if (isRec(rawParams)) {
      if (method === "sap.context") {
        if (focused)
          goParams =
            rawParams.workspaceId !== focused.workspaceId
              ? { ...rawParams, workspaceId: focused.workspaceId }
              : rawParams;
        else {
          const cand =
            str(rawParams.workspaceId) ?? str(rawParams.workspaceRoot) ?? str(caller.workspaceId);
          let mismatch = false;
          if (cand && caller.threadId) {
            const persisted = await Effect.runPromise(
              rt.host
                .findThread(caller.threadId as ThreadId)
                .pipe(Effect.orElseSucceed(() => null)),
            );
            if (persisted && !persisted.deletedAt && !persisted.archivedAt) {
              const owner = (
                await Effect.runPromise(rt.host.listProjects().pipe(Effect.orElseSucceed(() => [])))
              ).find((p) => p.id === persisted.projectId && !p.deletedAt);
              if (owner) {
                const expPath = canonicalWorkspacePath(
                  persisted.worktreePath ?? owner.workspaceRoot,
                );
                if (
                  cand !== workspaceIdForPath(expPath) &&
                  canonicalWorkspacePath(cand) !== expPath
                ) {
                  mismatch = true;
                }
              }
            }
          }
          let matched = cand && !mismatch ? await resolveWorkspaceRef(rt, cand) : null;
          if (!matched && cand && !mismatch && !cand.startsWith("wt:")) {
            const cPath = canonicalWorkspacePath(cand);
            if (!defaultIsWslUncPath(cPath) && NodeFS.existsSync(cPath)) {
              const projs = await Effect.runPromise(
                rt.host.listProjects().pipe(Effect.orElseSucceed(() => [])),
              );
              const owner = str(rawParams.projectId)
                ? projs.find((p) => p.id === str(rawParams.projectId) && !p.deletedAt)
                : projs.find(
                    (p) => !p.deletedAt && canonicalWorkspacePath(p.workspaceRoot) === cPath,
                  );
              if (owner && cPath !== canonicalWorkspacePath(owner.workspaceRoot)) {
                const cid = workspaceIdForPath(cPath);
                rt.workspace.registerPendingWorktree({
                  workspaceId: cid,
                  worktreePath: cPath,
                  projectId: owner.id,
                  name: NodePath.basename(cPath) || owner.title,
                });
                matched = await resolveWorkspaceRef(rt, cid);
              }
            }
          }
          if (matched) {
            goCaller = { ...goCaller, workspaceId: matched.id };
            goParams = { ...rawParams, workspaceId: matched.id };
          } else {
            const { workspaceId: _w, workspaceRoot: _r, ...rest } = rawParams;
            goParams = rest;
          }
        }
      } else {
        let next = rawParams;
        if (method === "sap.atc.check") {
          const {
            trkorr,
            package: pkg,
            objectType,
            objectName,
            checkVariant,
            profileId,
            ...rest
          } = rawParams;
          next = {
            ...rest,
            ...omitUndef({
              profileId: str(profileId),
              checkVariant: str(checkVariant),
              ...(str(objectName)
                ? { objectType: str(objectType), objectName: str(objectName) }
                : str(trkorr)
                  ? { trkorr: str(trkorr) }
                  : { package: str(pkg) }),
            }),
          };
        }
        const rawWsId = str(next.workspaceId);
        if (rawWsId && !rawWsId.startsWith("wt:")) {
          const ws =
            focused &&
            canonicalWorkspacePath(rawWsId) === canonicalWorkspacePath(caller.workspaceId ?? "")
              ? { id: focused.workspaceId }
              : await resolveWorkspaceRef(rt, rawWsId);
          if (ws && ws.id !== rawWsId) next = { ...next, workspaceId: ws.id };
        }
        goParams = next;
      }
    }
  }
  try {
    const res = await rt.goHost.rpcCall(method, goParams, goCaller, signal);
    if (res.ok)
      return {
        data:
          method === "sap.bindings.summary"
            ? await enrichSapBindingsSummaryFromLocalDb(
                res.data,
                NodePath.join(rt.host.stateDir, "sap-ade"),
              )
            : res.data,
      };
    const rawDet = isRec((res as { readonly data?: unknown }).data)
      ? (res as { readonly data?: Record<string, unknown> }).data
      : isRec(res.details)
        ? res.details
        : undefined;
    return omitUndef({
      error: redactSapSecrets(res.error),
      code: res.code,
      reviewState: res.reviewState,
      failure: sanitizeFailure(res.failure),
      details: rawDet ? redactSapPayload(rawDet) : undefined,
    }) as RpcOutcome;
  } catch (err) {
    return {
      error: redactSapSecrets(
        err instanceof Error ? err.message : "SAP ADE Go host request failed.",
      ),
    };
  }
};

const linkBoundTransport = async (
  rt: SapAdeRuntime,
  input: {
    readonly threadId?: string | undefined;
    readonly projectId?: string | undefined;
    readonly worktreePath?: string | undefined;
    readonly workspaceId?: string | undefined;
    readonly transportNumber: string;
    readonly transportText?: string | undefined;
    readonly hintData?: unknown;
  },
) => {
  const trkorr = input.transportNumber.trim().toUpperCase();
  if (!trkorr || trkorr.startsWith("$")) return;
  if (rt.host.linkSapTransportIssue) {
    const scopeOf = (d: unknown) => {
      if (!isRec(d)) return undefined;
      const p = isRec(d.profile)
        ? d.profile
        : isRec(d.workspace) && isRec(d.workspace.profile)
          ? d.workspace.profile
          : null;
      return (str(p?.system) ?? str(d.system) ?? str(p?.id))?.toLowerCase();
    };
    let scope = scopeOf(input.hintData);
    const wsId =
      input.workspaceId ??
      (input.worktreePath
        ? workspaceIdForPath(canonicalWorkspacePath(input.worktreePath))
        : undefined);
    if (!scope && wsId) {
      const ctx = await runWithSapAdeRpcCaller(
        {
          sessionId: "sap-ade-issue-link",
          canOperate: false,
          isMutating: false,
          caller: omitUndef({ workspaceId: wsId, threadId: input.threadId }),
        },
        () =>
          rt.goHost
            .rpcCall(
              "sap.context",
              omitUndef({
                workspaceId: wsId,
                worktreePath: input.worktreePath
                  ? canonicalWorkspacePath(input.worktreePath)
                  : undefined,
              }),
              omitUndef({
                surface: "panel",
                contributionId: "sap",
                workspaceId: wsId,
                threadId: input.threadId,
              }) as unknown as RpcCaller,
            )
            .catch(() => null),
      );
      if (ctx?.ok) scope = scopeOf(ctx.data);
    }
    await Effect.runPromise(
      rt.host.linkSapTransportIssue({
        ...omitUndef({
          threadId: input.threadId as ThreadId | undefined,
          projectId: input.projectId as ProjectId | undefined,
          worktreePath: input.worktreePath,
          scope,
          transportText: input.transportText,
        }),
        transportNumber: trkorr,
        source: "manual",
      }),
    ).catch(() => null);
  }
  if (rt.host.syncSapThreadAutoGroup) {
    await Effect.runPromise(
      rt.host.syncSapThreadAutoGroup(
        omitUndef({
          threadId: input.threadId as ThreadId | undefined,
          worktreePath: input.worktreePath,
          transportId: trkorr,
          transportTitle: input.transportText?.trim() || undefined,
        }),
      ),
    ).catch(() => false);
  }
};

const invokeSapAdeRpc = async (
  rt: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  callerThreadId: string | undefined,
  signal: AbortSignal,
): Promise<RpcOutcome> => {
  const params = isRec(rawParams) ? rawParams : {};
  if (method === "sap.binding.assignOwner" && isAgentCallerSurface(caller))
    return { code: "FORBIDDEN", error: "Недостаточно прав для этого действия." };
  if (isSapAdeHumanOnlyRpc(method) && isAgentCallerSurface(caller))
    return {
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
      error: `ADR-0003: "${method}" requires direct human confirmation and cannot be invoked by an agent caller.`,
    };
  if (
    method === "sap.binding.get" ||
    method === "sap.binding.set" ||
    method === "sap.binding.assignOwner"
  ) {
    const trusted = str(callerThreadId) ?? str(caller.threadId);
    if (!trusted)
      return { code: "THREAD_REQUIRED", error: "Откройте тред Takt и повторите действие." };
    if (str(params.threadId) && str(params.threadId) !== trusted)
      return {
        code: "THREAD_SCOPE_MISMATCH",
        error: "Тред недоступен в этой сессии. Откройте его заново.",
      };
  }

  if (method === "sap.projectSettings.get") {
    if (!str(params.projectId) && !str(params.workspaceRoot))
      return { error: "Укажите проект (projectId или workspaceRoot)." };
    return {
      data: rt.projectSettings.get(
        await resolveProjectIdentity(rt.host, str(params.projectId), str(params.workspaceRoot)),
      ),
    };
  }
  if (method === "sap.projectSettings.set") {
    if (!str(params.projectId) && !str(params.workspaceRoot))
      return { error: "Укажите проект (projectId или workspaceRoot)." };
    if (params.workflow !== undefined && !isRec(params.workflow))
      return { error: "Укажите корректные настройки автоматизации (workflow)." };
    if (params.ui !== undefined && !isRec(params.ui))
      return { error: "Укажите корректные настройки интерфейса (ui)." };
    let style: ReturnType<typeof normalizeSapPrWritingStyle> | undefined;
    if (params.prWritingStyle !== undefined) {
      try {
        style = normalizeSapPrWritingStyle(params.prWritingStyle);
      } catch (e) {
        return {
          error: redactSapSecrets(e instanceof Error ? e.message : "Invalid prWritingStyle."),
        };
      }
    }
    const partial = params.workflow !== undefined || params.ui !== undefined || style !== undefined;
    if (
      (!partial && typeof params.isSapRepository !== "boolean") ||
      (params.isSapRepository !== undefined && typeof params.isSapRepository !== "boolean")
    )
      return { error: "Укажите корректное значение флага SAP-репозитория (isSapRepository)." };
    if (
      (!partial && typeof params.autoAttachWorktrees !== "boolean") ||
      (params.autoAttachWorktrees !== undefined && typeof params.autoAttachWorktrees !== "boolean")
    )
      return { error: "Укажите корректное значение автопривязки worktree (autoAttachWorktrees)." };
    if (
      params.defaultProfileId !== undefined &&
      params.defaultProfileId !== null &&
      typeof params.defaultProfileId !== "string"
    )
      return { error: "Укажите корректный идентификатор профиля SAP (defaultProfileId)." };
    const id = await resolveProjectIdentity(
      rt.host,
      str(params.projectId),
      str(params.workspaceRoot),
    );
    const ex = partial ? rt.projectSettings.get(id) : null;
    try {
      const saved = rt.projectSettings.set({
        ...id,
        isSapRepository:
          typeof params.isSapRepository === "boolean"
            ? params.isSapRepository
            : (ex?.isSapRepository ?? false),
        defaultProfileId:
          params.defaultProfileId === undefined
            ? (ex?.defaultProfileId ?? null)
            : (str(params.defaultProfileId) ?? null),
        autoAttachWorktrees:
          typeof params.autoAttachWorktrees === "boolean"
            ? params.autoAttachWorktrees
            : (ex?.autoAttachWorktrees ?? false),
        ...(params.workflow ? { workflow: params.workflow as Partial<SapWorkflowSettings> } : {}),
        ...(params.ui ? { ui: params.ui as Partial<SapUiPreferences> } : {}),
        ...(style ? { prWritingStyle: style } : {}),
      });
      publishTo(
        rt.pubsub,
        "sap.settings.changed",
        omitUndef({
          key: "projectSettings",
          projectId: saved.projectId ?? undefined,
          workspaceRoot: saved.workspaceRoot ?? undefined,
        }),
      );
      if (saved.isSapRepository && saved.autoAttachWorktrees && saved.defaultProfileId) {
        void (async () => {
          const [{ workspaces }, threads] = await Promise.all([
            rt.workspace.listWorkspaces(),
            Effect.runPromise(rt.host.listActiveThreads().pipe(Effect.orElseSucceed(() => []))),
          ]);
          const deps = {
            ...rt,
            publish: (t: SapAdePushTopic, p: Record<string, unknown>) => publishTo(rt.pubsub, t, p),
          };
          for (const ws of workspaces)
            if (
              ws.kind === "worktree" &&
              ws.path &&
              ws.projectId === saved.projectId &&
              !rt.projectSettings.isWorktreeDetached(ws.id, ws.path)
            ) {
              const th = threads.find(
                (x) =>
                  !x.deletedAt &&
                  !x.archivedAt &&
                  x.worktreePath &&
                  canonicalWorkspacePath(x.worktreePath) === canonicalWorkspacePath(ws.path!),
              );
              await autoAttachNewWorktree(deps, {
                workspaceId: ws.id,
                worktreePath: canonicalWorkspacePath(ws.path),
                projectId: ws.projectId,
                threadId: th?.id,
                waitForProjection: false,
              });
            }
        })().catch(() => {});
      }
      return { data: saved };
    } catch (e) {
      return {
        error: redactSapSecrets(
          e instanceof Error ? e.message : "Не удалось сохранить настройки проекта SAP ADE.",
        ),
      };
    }
  }
  if (method === "sap.uiContext.set" || method === "sap.uiContext.get") {
    const rawWs = str(params.workspaceId) ?? str(caller.workspaceId);
    const ws = rawWs ? await resolveWorkspaceRef(rt, rawWs) : null;
    if (method === "sap.uiContext.get")
      return {
        data: {
          uiContext: rt.uiContext.get({
            workspaceId: ws?.id ?? rawWs,
            threadId: str(params.threadId) ?? callerThreadId ?? caller.threadId,
          }),
        },
      };
    const norm = sanitizeSapUiContextInput(rawParams, {
      workspaceId: ws?.id ?? rawWs,
      threadId: callerThreadId ?? caller.threadId,
    });
    if (!norm) return { error: "workspaceId is required for sap.uiContext.set" };
    return {
      data: {
        ok: true,
        updatedAt: rt.uiContext.set(ws?.id ? { ...norm, workspaceId: ws.id } : norm).updatedAt,
      },
    };
  }
  if (method === "sap.sync.exportSnapshot" || method === "sap.sync.importSnapshot") {
    try {
      if (method === "sap.sync.importSnapshot" && (!isRec(rawParams) || !isRec(rawParams.snapshot)))
        return { error: "Укажите снимок настроек SAP (snapshot) для импорта." };
      const core = await executeCoreRpc(rt, method, rawParams, caller, signal);
      if (core.error !== undefined) return core;
      if (method === "sap.sync.exportSnapshot") {
        return isRec(core.data) && isRec(core.data.snapshot)
          ? {
              data: {
                snapshot: mergeHostIntoSyncExport(
                  core.data.snapshot as unknown as SapSyncSnapshot,
                  rt.settings,
                  rt.projectSettings,
                  params as SapSyncExportParams,
                ),
              },
            }
          : core;
      }
      const res = await mergeCoreAndHostSyncImport(
        core.data as SapSyncImportResult,
        { settings: rt.settings, projectSettings: rt.projectSettings },
        rawParams as unknown as SapSyncImportParams,
      );
      if (!res.dryRun && res.changed) {
        setSapAdeMcpEnabled(res.snapshot.settings.agentMcp);
        syncAntigravitySapAdeMcpPlugins({
          stateDir: rt.host.stateDir,
          bridge: getActiveSapAdeMcpBridge(),
          enabled: res.snapshot.settings.agentMcp,
        });
        publishTo(rt.pubsub, "sap.settings.changed", {
          key: "sync",
          revision: res.revisionAfter,
          agentMcp: res.snapshot.settings.agentMcp,
          mcpRoleProfile: res.snapshot.settings.mcpRoleProfile,
        });
      }
      return { data: res };
    } catch (e) {
      return { error: formatSyncError(e, "Ошибка синхронизации настроек SAP.") };
    }
  }
  if (method === "sap.diagnostics.collect") {
    const [secretProtection, settingsRes] = await Promise.all([
      rt.secrets.protectionStatus().catch(() => null),
      rt.goHost.exited
        ? Promise.resolve(null)
        : executeCoreRpc(
            rt,
            "sap.settings",
            {},
            { surface: caller.surface },
            AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
          ).catch(() => null),
    ]);
    const baseDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
    const appVersion =
      str(rt.env.T3CODE_APP_VERSION) ??
      str(rt.env.APP_VERSION) ??
      str(rt.env.npm_package_version) ??
      [
        NodePath.resolve(baseDir, "../../../apps/desktop/package.json"),
        NodePath.resolve(baseDir, "../../../apps/server/package.json"),
      ]
        .map((p) => {
          try {
            const j: unknown = JSON.parse(NodeFS.readFileSync(p, "utf8"));
            return isRec(j) ? str(j.version) : undefined;
          } catch {
            return undefined;
          }
        })
        .find(Boolean) ??
      SAP_ADE_VERSION;
    return {
      data: buildSapDiagnosticsReport({
        generatedAt: DateTime.formatIso(DateTime.nowUnsafe()),
        appVersion,
        adapterVersion: SAP_ADE_VERSION,
        hostMode: rt.host.mode === "desktop" ? "desktop" : "web",
        os: { platform: rt.platform, release: NodeOS.release(), arch: rt.arch },
        nodeVersion: process.version,
        sidecar: {
          available: rt.sidecar.available && !rt.goHost.exited,
          version: rt.goHost.coreVersion,
        },
        secretProtection,
        settingsSnapshot: settingsRes?.error === undefined ? settingsRes?.data : undefined,
        auditJsonl: readDiagnosticsAuditTail(
          NodePath.join(rt.host.stateDir, "sap-ade", "audit.jsonl"),
        ),
        errorLimit: params.errorLimit,
      }),
    };
  }

  let validatedStyle: ReturnType<typeof normalizeSapPrWritingStyle> | undefined;
  let coreParams: unknown = rawParams;
  if (method === "sap.settingsSetPrWritingStyle") {
    try {
      validatedStyle = normalizeSapPrWritingStyle({
        mode: params.mode,
        customInstructions: params.customInstructions,
      });
    } catch (e) {
      return {
        error: redactSapSecrets(
          e instanceof Error ? e.message : "Invalid prWritingStyle configuration.",
        ),
      };
    }
    coreParams = omitUndef({
      revision: params.revision,
      mode: validatedStyle.mode,
      customInstructions: validatedStyle.customInstructions,
    });
  }

  let outcome = await executeCoreRpc(rt, method, coreParams, caller, signal);
  if (outcome.error !== undefined) return outcome;
  const resolveStyle = async (cfg: ReturnType<typeof sanitizeSapPrWritingStyle>) =>
    resolveEffectiveSapPrWritingStyle(
      cfg,
      rt.host.getSourceControlWritingStyle
        ? await Effect.runPromise(
            rt.host.getSourceControlWritingStyle().pipe(Effect.orElseSucceed(() => null)),
          )
        : null,
    );

  if (method === "sap.settingsSetPrWritingStyle") {
    publishTo(rt.pubsub, "sap.settings.changed", { scope: "prWritingStyle" });
    return isRec(outcome.data) && validatedStyle
      ? {
          ...outcome,
          data: {
            ...outcome.data,
            prWritingStyle: validatedStyle,
            effectivePrWritingStyle: await resolveStyle(validatedStyle),
          },
        }
      : outcome;
  }
  if (method === "sap.settings" && isRec(outcome.data) && rt.host.getSourceControlWritingStyle) {
    return {
      ...outcome,
      data: {
        ...outcome.data,
        effectivePrWritingStyle: await resolveStyle(
          outcome.data.prWritingStyle !== undefined
            ? sanitizeSapPrWritingStyle(outcome.data.prWritingStyle)
            : DEFAULT_SAP_PR_WRITING_STYLE,
        ),
      },
    };
  }
  if (method === "sap.settingsSetAgentMcp") {
    const enabled =
      typeof params.enabled === "boolean"
        ? params.enabled
        : isRec(outcome.data) && typeof outcome.data.agentMcp === "boolean"
          ? outcome.data.agentMcp
          : undefined;
    if (enabled !== undefined) {
      setSapAdeMcpEnabled(enabled);
      syncAntigravitySapAdeMcpPlugins({
        stateDir: rt.host.stateDir,
        bridge: getActiveSapAdeMcpBridge(),
        enabled,
      });
    }
  } else if (method === "sap.settingsSetBugReporting") {
    publishTo(rt.pubsub, "sap.settings.changed", { scope: "bugReporting" });
  } else if (method === "sap.create" || method === "sap.attach") {
    const d = isRec(outcome.data) ? outcome.data : {};
    const rawWs =
      (method === "sap.attach" ? str(params.workspaceId) : undefined) ??
      str(d.workspaceId) ??
      (isRec(d.workspace) ? str(d.workspace.id) : undefined) ??
      caller.workspaceId;
    const ws = await resolveWorkspaceRef(rt, rawWs);
    if (ws) {
      rt.projectSettings.clearWorktreeDetached(ws.id, ws.path);
      if (ws.path && (method === "sap.create" || isMaterializableWorkspace(ws)))
        await materializeTaktWorktreeSkills(ws.path).catch(() => {});
      if (method === "sap.create")
        return {
          ...outcome,
          data: {
            ...d,
            workspaceId: ws.id,
            ...(ws.path ? { worktreePath: ws.path } : {}),
            branch: ws.branch ?? (typeof d.branch === "string" ? d.branch : null),
          },
        };
    } else if (rawWs) rt.projectSettings.clearWorktreeDetached(rawWs);
  } else if (method === "sap.settingsDetach") {
    const rawWs = str(params.workspaceId) ?? caller.workspaceId;
    const ws = await resolveWorkspaceRef(rt, rawWs);
    if (ws) rt.projectSettings.markWorktreeDetached(ws.id, ws.path);
    else if (rawWs) rt.projectSettings.markWorktreeDetached(rawWs);
  } else if (method === "sap.context" && isRec(outcome.data)) {
    let data = outcome.data;
    let wsData = isRec(data.workspace) ? data.workspace : null;
    const wsId =
      str(wsData?.id) ??
      str(data.workspaceId) ??
      (isRec(data.attachable) ? str(data.attachable.workspaceId) : undefined) ??
      str(params.workspaceId) ??
      str(params.workspaceRoot) ??
      caller.workspaceId;
    const ws = wsId ? await resolveWorkspaceRef(rt, wsId) : null;
    const wtPath = str(wsData?.path) ?? ws?.path;
    if (
      classifySapContextBinding(data) === "unbound" &&
      ws?.kind === "worktree" &&
      wtPath &&
      !rt.projectSettings.isWorktreeDetached(ws.id, wtPath)
    ) {
      const res = await autoAttachNewWorktree(
        { ...rt, publish: (t, p) => publishTo(rt.pubsub, t, p) },
        {
          workspaceId: ws.id,
          worktreePath: canonicalWorkspacePath(wtPath),
          threadId: callerThreadId,
          projectId: str(params.projectId) ?? ws.projectId,
          waitForProjection: false,
        },
      );
      if (res === "attached" || res === "already_bound") {
        const ref = await executeCoreRpc(rt, method, rawParams, caller, signal);
        if (ref.error === undefined && isRec(ref.data)) {
          outcome = ref;
          data = ref.data;
          wsData = isRec(data.workspace) ? data.workspace : null;
        }
      }
    }
    const effPath = str(wsData?.path) ?? wtPath;
    if (
      classifySapContextBinding(data) === "bound" &&
      effPath &&
      isMaterializableSapContextWorkspace(ws, wsData)
    )
      await materializeTaktWorktreeSkills(effPath).catch(() => {});
    const thread = callerThreadId
      ? await Effect.runPromise(
          rt.host.findThread(callerThreadId as ThreadId).pipe(Effect.orElseSucceed(() => null)),
        )
      : null;
    const issues = thread?.issues?.length
      ? thread.issues
      : effPath
        ? ((
            await Effect.runPromise(
              rt.host.listActiveThreads().pipe(Effect.orElseSucceed(() => [])),
            )
          ).find(
            (x) =>
              !x.deletedAt &&
              !x.archivedAt &&
              x.worktreePath &&
              canonicalWorkspacePath(x.worktreePath) === canonicalWorkspacePath(effPath) &&
              x.issues?.length,
          )?.issues ?? [])
        : [];
    const projStyle = ws?.projectId
      ? rt.projectSettings.get({ projectId: ws.projectId }).prWritingStyle
      : undefined;
    const base =
      issues.length === 0 && !wsData
        ? data
        : { ...data, issues, ...(wsData ? { workspace: { ...wsData, issues } } : {}) };
    return {
      ...outcome,
      data: rt.host.getSourceControlWritingStyle
        ? {
            ...base,
            effectivePrWritingStyle: await resolveStyle(
              projStyle?.mode === "custom"
                ? projStyle
                : base.prWritingStyle !== undefined
                  ? sanitizeSapPrWritingStyle(base.prWritingStyle)
                  : DEFAULT_SAP_PR_WRITING_STYLE,
            ),
          }
        : base,
    };
  } else if (method === "sap.bindTransport" || method === "sap.createTransport") {
    const d = isRec(outcome.data) ? outcome.data : {};
    const trkorr = (str(d.number) ?? str(d.trkorr) ?? str(params.number) ?? "").toUpperCase();
    const text = str(d.text) ?? str(d.description) ?? str(params.text) ?? "";
    const wsId = str(params.workspaceId) ?? str(d.workspaceId) ?? caller.workspaceId;
    const ws = await resolveWorkspaceRef(rt, wsId);
    if (rt.host.linkTransportJiraIssue && trkorr && text) {
      await Effect.runPromise(
        rt.host.linkTransportJiraIssue({
          ...omitUndef({
            threadId: callerThreadId as ThreadId | undefined,
            projectId: ws?.projectId as ProjectId | undefined,
            worktreePath: ws?.path,
          }),
          transportNumber: trkorr,
          transportText: text,
        }),
      ).catch(() => null);
    }
    if (trkorr)
      await linkBoundTransport(rt, {
        threadId: callerThreadId,
        projectId: ws?.projectId,
        worktreePath: ws?.path,
        workspaceId: ws?.id ?? wsId,
        transportNumber: trkorr,
        transportText: text,
        hintData: d,
      });
  } else if (
    (method === "sap.operations.confirm" || method === "sap.publish.submit") &&
    isRec(outcome.data) &&
    !["error", "unknown", "stale", "dismissed"].includes(
      String(outcome.data.state ?? "").toLowerCase(),
    )
  ) {
    const trs = new Map<string, string>();
    const scan = (rec: Record<string, unknown>) => {
      const add = (n: unknown, t?: unknown) => {
        const s = str(n)?.toUpperCase();
        if (s && /^[A-Z0-9]{4,20}$/u.test(s) && !trs.has(s)) trs.set(s, str(t) ?? "");
      };
      if (isRec(rec.createdTransport)) {
        add(
          rec.createdTransport.number ?? rec.createdTransport.trkorr ?? rec.createdTransport.key,
          rec.createdTransport.text ?? rec.createdTransport.description,
        );
      } else add(rec.createdTransport, rec.text ?? rec.description);
      add(rec.transport, rec.text ?? rec.description);
      add(rec.trkorr, rec.text ?? rec.description);
      add(rec.number, rec.text ?? rec.description);
      if (isRec(rec.result)) scan(rec.result);
      if (isRec(rec.summary)) scan(rec.summary);
      if (isRec(rec.params)) add(rec.params.transport, rec.params.text ?? rec.params.description);
      if (Array.isArray(rec.steps)) {
        for (const s of rec.steps) {
          if (
            isRec(s) &&
            !["error", "failed_preflight", "unattempted"].includes(String(s.state ?? ""))
          ) {
            scan(s);
          }
        }
      }
    };
    scan(outcome.data);
    if (trs.size > 0) {
      const wsId = str(params.workspaceId) ?? str(outcome.data.workspaceId) ?? caller.workspaceId;
      const ws = await resolveWorkspaceRef(rt, wsId);
      for (const [number, text] of trs) {
        await linkBoundTransport(rt, {
          threadId: callerThreadId,
          projectId: ws?.projectId,
          worktreePath: ws?.path,
          workspaceId: ws?.id ?? wsId,
          transportNumber: number,
          transportText: text,
          hintData: outcome.data,
        });
      }
    }
  }
  return outcome;
};

const healthRoute = (rt: SapAdeRuntime) =>
  HttpRouter.add("GET", SAP_ADE_HEALTH_PATH, (req) =>
    Effect.gen(function* () {
      const auth = yield* rt.host.authenticateHttp(req).pipe(Effect.option);
      if (Option.isNone(auth) || !auth.value) return jsonResp(unauth(), 401);
      const body: SapAdeHealthResponse = {
        ok: true,
        enabled: true,
        version: SAP_ADE_VERSION,
        canOperate: auth.value.scopes.has(AuthOrchestrationOperateScope),
        secretProtection: yield* Effect.promise(() => rt.secrets.protectionStatus()),
        goSidecar: { available: rt.sidecar.available, executable: rt.sidecar.executable },
      };
      return jsonResp(body);
    }),
  );

const rpcRoute = (rt: SapAdeRuntime) =>
  HttpRouter.add("POST", `${SAP_ADE_RPC_PREFIX}:method`, (req) =>
    Effect.gen(function* () {
      const method = (yield* HttpRouter.params)["method"] ?? "";
      const auth = yield* rt.host.authenticateHttp(req).pipe(Effect.option);
      if (Option.isNone(auth) || !auth.value) return jsonResp(unauth(), 401);
      const canOperate = auth.value.scopes.has(AuthOrchestrationOperateScope);
      const access = rt.rpcPolicy.classify(method);
      if (access === "unknown")
        return jsonResp(
          {
            ok: false,
            code: "not_found",
            error: `Unknown SAP ADE RPC: ${method}`,
          } satisfies SapAdeRpcResponse,
          404,
        );
      if (access === "operate" && !canOperate)
        return jsonResp(
          {
            ok: false,
            code: "insufficient_scope",
            error: "Insufficient permissions to modify SAP or worktree state.",
            requiredScope: SAP_ADE_REQUIRED_OPERATE_SCOPE,
          } satisfies SapAdeRpcResponse,
          403,
        );
      const body = yield* readJsonBody(req);
      if (!body.ok)
        return jsonResp(
          {
            ok: false,
            code: "rpc_error",
            error:
              body.status === 413
                ? "The SAP ADE request body is too large."
                : "The SAP ADE request body could not be read.",
          } satisfies SapAdeRpcResponse,
          body.status,
        );
      if (!isRec(body.value))
        return jsonResp(
          {
            ok: false,
            code: "rpc_error",
            error: "The SAP ADE request body must be a JSON object.",
          } satisfies SapAdeRpcResponse,
          400,
        );

      const parsed = body.value as SapAdeRpcRequest;
      const pp = isRec(parsed.params) ? parsed.params : {};
      const wsId =
        str(parsed.caller?.workspaceId) ??
        (method === "sap.context" ? (str(pp.workspaceId) ?? str(pp.workspaceRoot)) : undefined);
      const tid =
        str(parsed.caller?.threadId) ?? (method === "sap.context" ? str(pp.threadId) : undefined);
      const caller = omitUndef({
        surface: parsed.caller?.surface ?? "panel",
        contributionId: parsed.caller?.contributionId,
        workspaceId: wsId,
        threadId: tid,
      }) as unknown as RpcCaller;
      const storeVal: SapAdeRpcCallerStoreValue = {
        sessionId: auth.value.sessionId,
        canOperate,
        isMutating: access === "operate",
        caller: omitUndef({ workspaceId: wsId, threadId: tid }),
      };
      const deferred: DeferredEditorEvent[] = [];
      const result = yield* Effect.promise((sig) =>
        deferredEditorEvents.run(deferred, () =>
          runWithSapAdeRpcCaller(storeVal, () =>
            invokeSapAdeRpc(rt, method, parsed.params ?? {}, caller, tid, sig),
          ),
        ),
      );
      const isStateful = rt.rpcPolicy.isStateful(method);
      const env = rpcEnvelope(isStateful, result);
      if (env.ok && !(isStateful && isRec(result.data) && result.data.state === "error"))
        for (const e of deferred) publishTo(rt.pubsub, e.topic, e.payload);
      return jsonResp(env);
    }),
  );

const websocketRoute = <const Path extends `/${string}`>(
  rt: SapAdeRuntime,
  path: Path,
  pingMs: number,
) =>
  HttpRouter.add("GET", path, (req) =>
    Effect.gen(function* () {
      const auth = yield* rt.host.authenticateWsUpgrade(req).pipe(Effect.option);
      if (Option.isNone(auth) || !auth.value) return HttpServerResponse.empty({ status: 401 });
      const subWs = (() => {
        try {
          return str(new URL(req.url, "http://localhost").searchParams.get("workspaceId"));
        } catch {
          return undefined;
        }
      })();
      const socket = yield* req.upgrade;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const reader = yield* socket.reader;
          const writer = yield* socket.writer;
          const write = (f: SapAdeWsServerFrame) => writer.write(JSON.stringify(f));
          yield* write({
            type: "ready",
            canOperate: auth.value!.scopes.has(AuthOrchestrationOperateScope),
            timestamp: nowMs(),
          });
          const events = Stream.runForEach(Stream.fromPubSub(rt.pubsub), (e) =>
            subWs &&
            typeof e.payload.workspaceId === "string" &&
            e.payload.workspaceId &&
            e.payload.workspaceId !== subWs
              ? Effect.void
              : write({
                  type: "event",
                  topic: e.topic,
                  payload: e.payload,
                  timestamp: e.timestamp,
                }),
          );
          const ping = Effect.forever(
            Effect.sleep(`${pingMs} millis`).pipe(
              Effect.andThen(Effect.suspend(() => write({ type: "ping", timestamp: nowMs() }))),
            ),
          );
          yield* Effect.raceFirst(events, Effect.raceFirst(ping, Effect.forever(reader.pull))).pipe(
            Effect.ignore,
          );
        }),
      );
      return HttpServerResponse.empty();
    }),
  );

const mcpRoute = (rt: SapAdeRuntime) =>
  HttpRouter.add("POST", SAP_ADE_MCP_PATH, (req) =>
    Effect.gen(function* () {
      if (req.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
      const bearer =
        typeof req.headers["authorization"] === "string"
          ? /^Bearer\s+(.+)$/i.exec(req.headers["authorization"])?.[1]?.trim()
          : undefined;
      if (!bearer) return jsonResp(unauth(), 401);
      const forbid = () =>
        jsonResp(
          {
            ok: false,
            code: "insufficient_scope",
            error: "The worktree is not registered for SAP ADE.",
          },
          403,
        );

      let id: { readonly worktreeRoot: string; readonly threadId?: string | undefined };
      if (tokensMatch(bearer, rt.bridgeToken)) {
        const rawRoot = str(req.headers["x-sap-ade-worktree-root"]);
        if (!rawRoot) return forbid();
        const root = canonicalWorkspacePath(rawRoot);
        const { workspaces, truncated } = yield* Effect.promise(() =>
          rt.workspace.listWorkspaces(),
        );
        if (defaultIsWslUncPath(root) || truncated || !workspaces.some((w) => w.path === root))
          return forbid();
        id = omitUndef({
          worktreeRoot: root,
          threadId: str(req.headers["x-sap-ade-thread-id"]),
        }) as unknown as typeof id;
      } else {
        const scope = yield* rt.host.resolveMcpSessionToken(bearer).pipe(Effect.option);
        if (Option.isNone(scope) || !scope.value) return jsonResp(unauth(), 401);
        const th = yield* rt.host.findThread(scope.value.threadId).pipe(Effect.option);
        if (Option.isNone(th) || !th.value || th.value.deletedAt || th.value.archivedAt)
          return forbid();
        const proj = (yield* rt.host.listProjects()).find(
          (c) => c.id === th.value!.projectId && !c.deletedAt,
        );
        if (!proj) return forbid();
        const root = canonicalWorkspacePath(th.value.worktreePath ?? proj.workspaceRoot);
        if (defaultIsWslUncPath(root)) return forbid();
        id = { worktreeRoot: root, threadId: th.value.id };
      }

      const rawProf =
        str(req.headers["x-sap-ade-mcp-profile"]) ??
        (() => {
          try {
            return str(new URL(req.url, "http://localhost").searchParams.get("profile"));
          } catch {
            return undefined;
          }
        })();
      const sessionProfile = rawProf ? parseSapAdeMcpRoleProfile(rawProf) : null;
      if (rawProf && !sessionProfile)
        return jsonResp(
          {
            ok: false,
            code: "rpc_error",
            error: `Unsupported SAP ADE MCP role profile: ${rawProf}.`,
          },
          400,
        );

      const body = yield* readJsonBody(req);
      if (!body.ok)
        return jsonResp(
          {
            ok: false,
            code: "rpc_error",
            error:
              body.status === 413
                ? "The MCP request body is too large."
                : "The MCP request body could not be read.",
          },
          body.status,
        );
      if (!isRec(body.value))
        return jsonResp(
          { ok: false, code: "rpc_error", error: "The MCP request body must be a JSON object." },
          400,
        );
      const msg = body.value as {
        readonly id?: string | number | null;
        readonly method?: string;
        readonly params?: unknown;
      };

      const inSid = str(req.headers["mcp-session-id"]);
      if (inSid && !VALID_MCP_SID_RE.test(inSid))
        return jsonResp(rpcErr(msg.id, -32600, "Invalid Mcp-Session-Id header."), 400);
      const inPv = str(req.headers["mcp-protocol-version"]);
      if (msg.method !== "initialize" && inPv && !SUPPORTED_MCP_VERSIONS.has(inPv))
        return jsonResp(rpcErr(msg.id, -32600, `Unsupported MCP-Protocol-Version: ${inPv}.`), 400);

      const profile = sessionProfile ?? rt.mcpRoleProfile ?? rt.goMcpRoleProfile ?? "full";
      const response = yield* Effect.promise(async (sig) => {
        try {
          const isNotif = msg.id === undefined;
          if (typeof msg.method !== "string")
            return isNotif ? null : rpcErr(msg.id, -32600, "Invalid Request");
          if (msg.method === "tools/call") {
            const p = isRec(msg.params) ? msg.params : {};
            if (typeof p.name === "string" && isSapAdeForbiddenAgentTool(p.name))
              return isNotif
                ? null
                : rpcErr(
                    msg.id,
                    -32602,
                    p.name === "sap_pr_merge"
                      ? "ADR-0003: SAP PR merge requires direct human confirmation."
                      : `Unknown tool "${p.name}".`,
                  );
            if (
              profile !== "full" &&
              (typeof p.name !== "string" ||
                !isSapAdeToolAllowedInCatalog(p.name, rt.mcpTools, profile))
            )
              return isNotif
                ? null
                : rpcErr(
                    msg.id,
                    -32602,
                    `Tool "${String(p.name ?? "")}" is not available in the "${profile}" MCP profile.`,
                  );
            if (
              (p.name === "sap_call_abap" || p.name === "sap_execute_function_module") &&
              isRec(p.arguments) &&
              p.arguments.commit === true
            ) {
              if (isNotif) return null;
              const sc = redactSapPayload({
                code: "SANDBOX_COMMIT_UNSUPPORTED",
                message:
                  "Запись в песочницу (commit: true) недоступна. Используйте безопасный режим commit: false.",
              });
              return {
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  isError: true,
                  content: [{ type: "text", text: formatJson(sc) }],
                  structuredContent: sc,
                },
              };
            }
          }
          const mcpId = omitUndef({
            worktreeRoot: id.worktreeRoot,
            threadId: id.threadId,
            roleProfile: profile === "full" ? undefined : profile,
          }) as unknown as GoHostMcpIdentity;
          const { response: res } = await rt.goHost.mcpRequest(
            mcpId,
            msg as Record<string, unknown>,
            sig,
          );
          if (res == null) return null;
          if (msg.method === "initialize" && isRec(res) && isRec(res.result))
            return {
              ...res,
              result: {
                ...res.result,
                instructions:
                  "Start with sap_task_context. Submit SAP changes with sap_pr_commit and check status with sap_pr_status. The developer merges SAP PRs in the native pull request panel.",
              },
            };
          if (
            msg.method === "tools/list" &&
            isRec(res) &&
            isRec(res.result) &&
            Array.isArray(res.result.tools)
          )
            return {
              ...res,
              result: {
                ...res.result,
                tools: filterSapAdeAgentToolsForCatalog(
                  res.result.tools.filter(
                    (e): e is SapAdeAgentToolDefinition => isRec(e) && typeof e.name === "string",
                  ),
                  profile,
                ),
              },
            };
          if (
            msg.method === "tools/call" &&
            isRec(msg.params) &&
            isRec(res) &&
            res.error === undefined &&
            isRec(res.result) &&
            res.result.isError !== true
          ) {
            if (msg.params.name === "sap_task_context") {
              const ws = await resolveWorkspaceRef(rt, id.worktreeRoot);
              const uiCtx = rt.uiContext.get({
                threadId: id.threadId,
                workspaceId: ws?.id ?? workspaceIdForPath(id.worktreeRoot),
              });
              if (uiCtx) {
                const rec = reconcileUiContextWithTaskContext(
                  uiCtx,
                  extractSapTaskContextPayload(res),
                );
                if (rec !== uiCtx) rt.uiContext.set(rec);
                return enrichSapTaskContextMcpResponse(res, rec);
              }
            } else if (msg.params.name === "sap_bind_transport") {
              const args = isRec(msg.params.arguments) ? msg.params.arguments : {};
              const payload = extractSapTaskContextPayload(res);
              const num =
                str(payload?.number) ??
                str(payload?.trkorr) ??
                str(payload?.transport) ??
                str(args.number) ??
                str(args.trkorr) ??
                str(args.transport);
              if (num) {
                const ws = await resolveWorkspaceRef(rt, id.worktreeRoot);
                await linkBoundTransport(rt, {
                  threadId: id.threadId,
                  projectId: ws?.projectId,
                  worktreePath: ws?.path ?? id.worktreeRoot,
                  workspaceId: ws?.id ?? workspaceIdForPath(id.worktreeRoot),
                  transportNumber: num.toUpperCase(),
                  transportText:
                    str(payload?.text) ?? str(payload?.description) ?? str(args.text) ?? "",
                });
              }
            }
          }
          return res;
        } catch (err) {
          if (msg.id === undefined) return null;
          if (err instanceof GoHostJsonRpcError)
            return rpcErr(
              msg.id,
              err.code,
              redactSapSecrets(err.message),
              isRec(err.data) ? redactSapPayload(err.data) : err.data,
            );
          return rpcErr(
            msg.id,
            -32603,
            redactSapSecrets(err instanceof Error ? err.message : "SAP ADE MCP call failed."),
          );
        }
      });

      const headers: Record<string, string> = {};
      if (
        msg.method === "initialize" &&
        isRec(response) &&
        isRec(response.result) &&
        response.error === undefined
      ) {
        headers["mcp-protocol-version"] = str(response.result.protocolVersion) ?? "2025-11-25";
        headers["mcp-session-id"] = inSid ?? NodeCrypto.randomUUID();
      } else {
        if (inSid) headers["mcp-session-id"] = inSid;
        if (inPv) headers["mcp-protocol-version"] = inPv;
      }
      return response === null
        ? HttpServerResponse.empty({
            status: 202,
            headers: { "cache-control": "no-store", ...headers },
          })
        : jsonResp(response, 200, headers);
    }),
  );

export const makeSapAdeHttpLayer = (options: SapAdeHttpLayerOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const flags = yield* FeatureFlags.FeatureFlags;
      if ((flags as FeatureFlags.FeatureFlagValues & { readonly sapAde?: boolean }).sapAde !== true)
        return Layer.empty as Layer.Layer<never>;
      const pingMs = options.wsPingIntervalMs ?? SAP_ADE_WS_PING_INTERVAL_MS;
      const rt = yield* makeRuntime(options);
      return Layer.mergeAll(
        healthRoute(rt),
        rpcRoute(rt),
        websocketRoute(rt, SAP_ADE_WS_PATH, pingMs),
        websocketRoute(rt, SAP_ADE_API_WS_PATH, pingMs),
        mcpRoute(rt),
      );
    }),
  );

export const layer = makeSapAdeHttpLayer();
export type SapAdeClient = SapAdeAuthenticatedClient;
