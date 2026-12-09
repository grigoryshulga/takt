// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import type {
  CorePathsConfig,
  SapAdeAgentToolDefinition,
  SapAdeCoreInstance,
  SapAdeCoreOptions,
  SapAdeMcpRoleProfile,
} from "@sap-ade/core";
import {
  createSapAdeCore,
  loadSapAdeAgentToolCatalog,
  resolveSapAdeSpillThresholdBytes,
  spillSapAdeMcpPayload,
} from "@sap-ade/core";
import type {
  AuditSink,
  RpcCaller,
  SecretStorePort,
  StatusBarItemUpdate,
} from "@sap-ade/core/ports";
import { AuthOrchestrationOperateScope, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SapAdeHostServices,
  type SapAdeAuthenticatedClient,
  type SapAdeHostServicesShape,
} from "./hostServices.ts";
import {
  SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME,
  renderSapAdeMcpStdioBridge,
} from "./mcpStdioBridgeSource.ts";
import {
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
  type SapAdeMcpBridgeDescriptor,
} from "./mcpSeam.ts";
import {
  SAP_ADE_AGENT_TOOLS,
  filterSapAdeAgentTools,
  filterSapAdeAgentToolsForCatalog,
  isSapAdeToolAllowedInCatalog,
  isSapAdeToolAllowedInProfile,
  parseSapAdeMcpRoleProfile,
  resolveSapAdeMcpRoleProfile,
} from "./mcpToolCatalog.ts";
import {
  createSapAdeGoHostClient,
  type GoHostMcpIdentity,
  type SapAdeGoHostClient,
} from "./goHostClient.ts";
import {
  collectSapBindingsSummary,
  transportMetaKey,
  type SapAdeTransportMetaEntry,
} from "./bindingsSummary.ts";
import { listTransportsForProfile } from "./profileTransports.ts";
import { executeReadOnlyProfileRpc, isReadOnlyProfileOverrideMethod } from "./profileReadOnly.ts";
import {
  classifySapContextBinding,
  createSapAdeProjectSettingsStore,
  type SapAdeProjectSettingsStore,
} from "./projectSettings.ts";
import { materializeSapWorktreeSkill } from "./skillMaterializer.ts";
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
  type SapAdeThreadIssueSummary,
  type SapAdeWsServerFrame,
  type SapProjectSettings,
} from "./protocol.ts";
import {
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_REQUIRED_OPERATE_SCOPE,
  createDynamicSapAdeRpcPolicy,
  createStaticSapAdeRpcPolicy,
  type SapAdeRpcPolicyResolver,
} from "./rpcPolicy.ts";
import { resolveSapAdeSidecar, type SapAdeSidecarResolution } from "./sidecarPath.ts";
import { createSapAdeEditorHostPort, type SapAdeEditorHost } from "./ports/editorHost.ts";
import { createSapAdeEventBus, redactSapSecrets, type SapAdeEventBus } from "./ports/eventBus.ts";
import { createSapAdeSecretStore } from "./ports/secretStore.ts";
import { createSapAdeSettingsPort, type SapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeSqliteStorage, type SapAdeSqliteStorage } from "./ports/storageSqlite.ts";
import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  defaultIsWslUncPath,
  runWithSapAdeRpcCaller,
  sapAdeRpcCallerStore,
  workspaceIdForPath,
  type SapAdeRpcCallerStoreValue,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import {
  createSapAdeUiBridge,
  type SapAdeRpcOutcome,
  type SapAdeUiBridge,
} from "./ports/uiBridge.ts";

export const SAP_ADE_VERSION = "0.5.0";

export const SAP_ADE_MCP_INSTRUCTIONS = [
  "SAP ADE worktree MCP server for the SAP system bound to this Git worktree.",
  "",
  "- Call `sap_task_context` first to confirm the bound SAP profile, system/client, and linked transports.",
  "- Read efficiently: use `sap_outline` or `sap_class_overview` before `sap_read_source`, `sap_table_definition` before `sap_table_data`, and `sap_operations_catalog` before `sap_operation_read` or `sap_operation_propose`.",
  '- Edit loop (batch-first): `sap_checkout` -> edit local ABAP file -> `sap_format` (`write: true`) -> `sap_check` -> propose. Default to one `sap_propose_publish_batch` approval whenever a task needs a new transport (`createTransport` or step 1 `sap_create_transport` + `"$NEW_TRANSPORT"`) or spans multiple objects/DDIC/class parts/activation; use `sap_request_approval`, `sap_propose_local_changes`, `sap_operation_propose`, or `sap_request_transport` only for isolated single-step proposals.',
  "- Human-confirmed writes (ADR-0003): SAP mutations are never applied directly. After proposing a change or transport, share `[Review in Diff SAP](sap://diff/<id>)` (or `[Open Approvals](sap://worktree/approvals)`) and stop. Do not poll `*_status` in a loop while waiting for developer confirmation.",
  "- Read `.agents/skills/sap-worktree/SKILL.md` (the `sap-worktree` skill) for the full workflow, write-tool selection matrix, ABAP 7.02 rules, and `sap://` deep-link syntax.",
].join("\n");

const decodeJsonBody = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const MCP_STRUCTURED_CONTENT_MAX = 256 * 1024;
const MCP_SPILL_TIMEOUT_MS = 10_000;

export type SapAdeCoreFactory = (options: SapAdeCoreOptions) => SapAdeCoreInstance;

export type SapAdeEngineMode = "js" | "go";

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
  override?: SapAdeEngineMode | undefined,
  env?: Readonly<Record<string, string | undefined>>,
): SapAdeEngineMode => {
  if (override === "go" || override === "js") return override;
  if (env?.SAP_ADE_ENGINE?.trim().toLowerCase() === "go") return "go";
  return "js";
};

export interface SapAdeHttpLayerOptions {
  /** Tests use a short interval; production keeps the 25 second keepalive. */
  readonly wsPingIntervalMs?: number;
  /** Optional external AuditSink hooks (e.g. corporate telemetry) forwarded into @sap-ade/core. */
  readonly auditSinks?: readonly AuditSink[];
  /** Optional default MCP tool role profile (`full`, `read-only`, `abap-author`, `cts-ops`). */
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  /** Optional MCP context-spilling threshold in bytes (`0` or `false` disables spilling). */
  readonly mcpSpillThresholdBytes?: number | boolean | null | undefined;
  /** Engine selection override (`go` or `js`; defaults to `SAP_ADE_ENGINE` env or `js`). */
  readonly engine?: SapAdeEngineMode | undefined;
  /** Launch override for the RFC-0001 Go host process (used by tests and custom binaries). */
  readonly goHost?: SapAdeGoHostLaunchOverride | undefined;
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

/**
 * Buffers `sap.view.opened` until the enclosing RPC settles: core calls
 * `openEditor` before its final focus check and `reviews.set(token, ...)`, so
 * pushing mid-RPC lets the panel switch to Diff SAP, unmount the caller, and
 * abort the HTTP call before the provenance token is registered.
 */
const deferredEditorEventsStore = new NodeAsyncHooks.AsyncLocalStorage<
  Array<DeferredEditorEvent>
>();

export interface SapAdeRuntime {
  readonly engine: SapAdeEngineMode;
  readonly core?: SapAdeCoreInstance | undefined;
  readonly goHost?: SapAdeGoHostClient | undefined;
  readonly rpcPolicy: SapAdeRpcPolicyResolver;
  readonly mcpTools?: readonly SapAdeAgentToolDefinition[] | undefined;
  readonly host: SapAdeHostServicesShape;
  readonly bridge: SapAdeMcpBridgeDescriptor;
  readonly bridgeToken: string;
  readonly pubsub: PubSub.PubSub<SapAdePushEvent>;
  readonly ui: SapAdeUiBridge;
  readonly editor: SapAdeEditorHost;
  readonly events: SapAdeEventBus;
  readonly settings?: SapAdeSettingsPort | undefined;
  readonly secrets: SecretStorePort;
  readonly storage?: SapAdeSqliteStorage | undefined;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly sidecar: SapAdeSidecarResolution;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly autoAttachInFlight: Map<string, Promise<boolean>>;
  readonly logAutoAttachWarning: (message: string, meta?: Record<string, unknown>) => void;
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly goMcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly mcpSpillThresholdBytes?: number | boolean | null | undefined;
}

const isSapAdeEnabled = (flags: FeatureFlags.FeatureFlagValues): boolean =>
  (flags as FeatureFlags.FeatureFlagValues & { readonly sapAde?: boolean }).sapAde === true;

// @effect-diagnostics-next-line globalDate:off -- WebSocket event and ping frames carry wall-clock timestamps by contract.
const nowMs = (): number => Date.now();

const chmodQuietly = (path: string, mode: number): void => {
  try {
    NodeFS.chmodSync(path, mode);
  } catch {
    // The write mode already applied on a fresh file.
  }
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const publishTo = (
  pubsub: PubSub.PubSub<SapAdePushEvent>,
  topic: SapAdePushTopic,
  payload: Record<string, unknown>,
): void => {
  void Effect.runFork(PubSub.publish(pubsub, { topic, payload, timestamp: nowMs() }));
};

const toThreadRecord = (record: {
  readonly id: ThreadId;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly issues?: ReadonlyArray<SapAdeThreadIssueSummary> | undefined;
}) => ({
  id: record.id,
  projectId: record.projectId,
  title: record.title,
  branch: record.branch,
  worktreePath: record.worktreePath,
  archivedAt: record.archivedAt,
  deletedAt: record.deletedAt,
  ...(record.issues === undefined ? {} : { issues: record.issues }),
});

const makeWorkspacePort = (host: SapAdeHostServicesShape, stateDir: string) =>
  createSapAdeWorkspacePort({
    projectStore: {
      list: async () =>
        (await Effect.runPromise(host.listProjects())).map((project) => ({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          deletedAt: project.deletedAt,
        })),
    },
    projectionStore: {
      listActiveThreads: async () =>
        (await Effect.runPromise(host.listActiveThreads())).map(toThreadRecord),
    },
    git: {
      createWorktree: async (input) =>
        Effect.runPromise(
          host.createGitWorktree({
            projectCwd: input.projectCwd,
            branch: input.branch,
            ...(input.newBranch === undefined ? {} : { newBranch: input.newBranch }),
            ...(input.path === undefined ? {} : { path: input.path }),
          }),
        ),
    },
    worktreesDir: NodePath.join(stateDir, "sap-ade", "worktrees"),
  });

const makeSecretStore = (host: SapAdeHostServicesShape): SecretStorePort => {
  const isAvailable = host.serverSecretStore.isAvailable;
  const resolveExternalSecret = host.resolveExternalSecret;
  const hasExternalSecretProviders = host.hasExternalSecretProviders;
  return createSapAdeSecretStore({
    serverSecretStore: {
      get: (name) => Effect.runPromise(host.serverSecretStore.get(name)),
      set: (name, bytes) => Effect.runPromise(host.serverSecretStore.set(name, bytes)),
      remove: (name) => Effect.runPromise(host.serverSecretStore.remove(name)),
      ...(isAvailable === undefined ? {} : { isAvailable: () => Effect.runPromise(isAvailable()) }),
    },
    resolveExternal:
      resolveExternalSecret === undefined
        ? null
        : (reference) => Effect.runPromise(resolveExternalSecret(reference)),
    ...(hasExternalSecretProviders === undefined
      ? {}
      : { hasExternalProviders: () => Effect.runPromise(hasExternalSecretProviders()) }),
  });
};

const adapterBinDirFor = (
  sidecar: SapAdeSidecarResolution,
  platform: NodeJS.Platform,
  arch: string,
  configuredExecutable: string,
): string | undefined => {
  if (sidecar.available) {
    const directory = NodePath.dirname(sidecar.executable);
    return NodePath.basename(directory) === `${platform}-${arch}`
      ? NodePath.dirname(directory)
      : directory;
  }
  return configuredExecutable.length > 0 && NodePath.isAbsolute(configuredExecutable)
    ? NodePath.dirname(configuredExecutable)
    : undefined;
};

const resolveRuntimeSpillThreshold = (
  override: number | boolean | null | undefined,
  settingsValue: number,
  env: Readonly<Record<string, string | undefined>>,
): number => {
  if (override !== undefined) return resolveSapAdeSpillThresholdBytes(override, {});
  if (
    typeof env.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES === "string" &&
    env.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES.trim().length > 0
  ) {
    return resolveSapAdeSpillThresholdBytes(undefined, env);
  }
  return resolveSapAdeSpillThresholdBytes(settingsValue, {});
};
const numericStatusBarText = (item: StatusBarItemUpdate | undefined): number | undefined => {
  if (item?.text === undefined) return undefined;
  const parsed = Number.parseInt(item.text, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const statusBarItemWorkspaceId = (item: StatusBarItemUpdate): string | undefined => {
  const value = (item as StatusBarItemUpdate & { readonly workspaceId?: unknown }).workspaceId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

interface TaskClosePostToJiraDeps {
  readonly host: SapAdeHostServicesShape;
  readonly workspace: SapAdeWorkspacePort;
  readonly ui: SapAdeUiBridge;
  readonly storage?: SapAdeSqliteStorage | undefined;
  readonly goHost?: SapAdeGoHostClient | undefined;
}

const handleTaskClosePostToJira = async (
  deps: TaskClosePostToJiraDeps,
  input: unknown,
  signal?: AbortSignal,
): Promise<SapAdeRpcOutcome> => {
  const params = isPlainRecord(input) ? input : {};
  if (params.confirmed !== true) {
    return {
      error: "Отправка итога в Jira требует явного подтверждения разработчика (confirmed: true).",
    };
  }
  const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId.trim() : "";
  if (workspaceId.length === 0) {
    return { error: "Укажите worktree для отправки итога в Jira." };
  }
  const rawJiraKey = typeof params.jiraKey === "string" ? params.jiraKey.trim() : "";
  if (!/^[A-Z][A-Z0-9]+-\d+$/i.test(rawJiraKey)) {
    return { error: "Укажите корректный ключ задачи Jira, например LT-1234." };
  }
  const jiraKey = rawJiraKey.toUpperCase();
  const markdown = typeof params.markdown === "string" ? params.markdown.trim() : "";
  if (markdown.length === 0) {
    return { error: "Текст итога для отправки в Jira не может быть пустым." };
  }
  if (deps.host.postTaskCloseToJira === undefined) {
    return { error: "Интеграция Jira не настроена для этого проекта." };
  }

  const { workspaces } = await deps.workspace.listWorkspaces();
  const canonicalRequested = canonicalWorkspacePath(workspaceId);
  const ws = workspaces.find(
    (candidate) =>
      candidate.id === workspaceId ||
      (candidate.path !== undefined &&
        canonicalWorkspacePath(candidate.path) === canonicalRequested),
  );
  const resolvedWorkspaceId = ws?.id ?? workspaceId;

  const caller = sapAdeRpcCallerStore.getStore()?.caller;
  const focused = await deps.workspace.readFocusedContext();
  if (focused === null || focused.workspaceId !== resolvedWorkspaceId) {
    return {
      error: "Откройте нужное worktree и повторите отправку итога в Jira.",
    };
  }
  const verifiedThreadId =
    typeof caller?.threadId === "string" && caller.threadId.trim().length > 0
      ? (caller.threadId.trim() as ThreadId)
      : undefined;

  const outcomeId = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(resolvedWorkspaceId))
    .digest("hex");
  let verifiedMarkdown: string | undefined;
  if (deps.goHost !== undefined) {
    try {
      const receiptResponse = await deps.goHost.rpcCall(
        "sap.taskClose.get",
        { id: outcomeId },
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId: resolvedWorkspaceId,
        },
        signal,
      );
      if (
        receiptResponse.ok &&
        isPlainRecord(receiptResponse.data) &&
        typeof receiptResponse.data.markdown === "string" &&
        receiptResponse.data.markdown.trim().length > 0
      ) {
        verifiedMarkdown = receiptResponse.data.markdown.trim();
      }
    } catch {
      // Treat receipt lookup failure as missing receipt.
    }
  } else if (deps.ui.handlers.has("sap.taskClose.get")) {
    const receiptResult = await deps.ui.invoke(
      "sap.taskClose.get",
      { id: outcomeId },
      {
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: resolvedWorkspaceId,
        },
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (
      receiptResult.error === undefined &&
      isPlainRecord(receiptResult.data) &&
      typeof receiptResult.data.markdown === "string" &&
      receiptResult.data.markdown.trim().length > 0
    ) {
      verifiedMarkdown = receiptResult.data.markdown.trim();
    }
  } else if (deps.storage !== undefined) {
    const storedOutcome = await deps.storage.get(`sap-task-outcome-${outcomeId}`);
    if (
      isPlainRecord(storedOutcome) &&
      typeof storedOutcome.markdown === "string" &&
      storedOutcome.markdown.trim().length > 0
    ) {
      verifiedMarkdown = storedOutcome.markdown.trim();
    }
  }
  if (verifiedMarkdown === undefined) {
    return { error: "Для этого worktree нет подтверждённого итога SAP-задачи." };
  }
  if (markdown !== verifiedMarkdown) {
    return {
      error: "Текст итога не совпадает с подтверждённой квитанцией SAP-задачи.",
    };
  }

  try {
    const result = await Effect.runPromise(
      deps.host.postTaskCloseToJira({
        ...(verifiedThreadId === undefined ? {} : { threadId: verifiedThreadId }),
        ...(ws?.projectId === undefined ? {} : { projectId: ws.projectId as ProjectId }),
        ...(ws?.path === undefined ? {} : { worktreePath: ws.path }),
        jiraKey,
        markdown: verifiedMarkdown,
      }),
    );
    return { data: result };
  } catch (error) {
    return {
      error: redactSapSecrets(
        error instanceof Error ? error.message : "Не удалось отправить итог в Jira.",
      ),
    };
  }
};

const workspaceBindingStorageKey = (workspaceId: string): string =>
  `workspace-${NodeCrypto.createHash("sha256").update(workspaceId).digest("hex")}`;

const resolveProjectIdentity = async (
  host: SapAdeHostServicesShape,
  rawProjectId: string | undefined,
  rawWorkspaceRoot: string | undefined,
): Promise<{ readonly projectId?: string; readonly workspaceRoot?: string }> => {
  const projectId =
    typeof rawProjectId === "string" && rawProjectId.trim().length > 0
      ? rawProjectId.trim()
      : undefined;
  const workspaceRoot =
    typeof rawWorkspaceRoot === "string" && rawWorkspaceRoot.trim().length > 0
      ? canonicalWorkspacePath(rawWorkspaceRoot.trim())
      : undefined;

  if (projectId !== undefined && workspaceRoot !== undefined) {
    return { projectId, workspaceRoot };
  }
  const projects = await Effect.runPromise(
    host.listProjects().pipe(Effect.orElseSucceed(() => [])),
  );
  const active = projects.filter((entry) => entry.deletedAt === null);
  if (projectId !== undefined) {
    const match = active.find((entry) => entry.id === projectId);
    return {
      projectId,
      ...(match !== undefined
        ? { workspaceRoot: canonicalWorkspacePath(match.workspaceRoot) }
        : {}),
    };
  }
  if (workspaceRoot !== undefined) {
    const match = active.find(
      (entry) => canonicalWorkspacePath(entry.workspaceRoot) === workspaceRoot,
    );
    return {
      ...(match !== undefined ? { projectId: match.id } : {}),
      workspaceRoot,
    };
  }
  return {};
};

const handleProjectSettingsGet = async (
  runtime: SapAdeRuntime,
  input: unknown,
): Promise<SapAdeRpcOutcome> => {
  const params = isPlainRecord(input) ? input : {};
  const rawProjectId = typeof params.projectId === "string" ? params.projectId.trim() : undefined;
  const rawWorkspaceRoot =
    typeof params.workspaceRoot === "string" ? params.workspaceRoot.trim() : undefined;
  if (
    (rawProjectId === undefined || rawProjectId.length === 0) &&
    (rawWorkspaceRoot === undefined || rawWorkspaceRoot.length === 0)
  ) {
    return { error: "Укажите проект (projectId или workspaceRoot)." };
  }
  const identity = await resolveProjectIdentity(runtime.host, rawProjectId, rawWorkspaceRoot);
  const data: SapProjectSettings = runtime.projectSettings.get(identity);
  return { data };
};

const handleProjectSettingsSet = async (
  runtime: SapAdeRuntime,
  input: unknown,
): Promise<SapAdeRpcOutcome> => {
  const params = isPlainRecord(input) ? input : {};
  const rawProjectId = typeof params.projectId === "string" ? params.projectId.trim() : undefined;
  const rawWorkspaceRoot =
    typeof params.workspaceRoot === "string" ? params.workspaceRoot.trim() : undefined;
  if (
    (rawProjectId === undefined || rawProjectId.length === 0) &&
    (rawWorkspaceRoot === undefined || rawWorkspaceRoot.length === 0)
  ) {
    return { error: "Укажите проект (projectId или workspaceRoot)." };
  }
  if (typeof params.isSapRepository !== "boolean") {
    return { error: "Укажите корректное значение флага SAP-репозитория (isSapRepository)." };
  }
  if (typeof params.autoAttachWorktrees !== "boolean") {
    return { error: "Укажите корректное значение автопривязки worktree (autoAttachWorktrees)." };
  }
  if (
    params.defaultProfileId !== undefined &&
    params.defaultProfileId !== null &&
    typeof params.defaultProfileId !== "string"
  ) {
    return { error: "Укажите корректный идентификатор профиля SAP (defaultProfileId)." };
  }

  const identity = await resolveProjectIdentity(runtime.host, rawProjectId, rawWorkspaceRoot);
  try {
    const saved = runtime.projectSettings.set({
      ...identity,
      isSapRepository: params.isSapRepository,
      defaultProfileId:
        typeof params.defaultProfileId === "string" ? params.defaultProfileId.trim() || null : null,
      autoAttachWorktrees: params.autoAttachWorktrees,
    });
    publishTo(runtime.pubsub, "sap.settings.changed", {
      key: "projectSettings",
      ...(saved.projectId === null ? {} : { projectId: saved.projectId }),
      ...(saved.workspaceRoot === null ? {} : { workspaceRoot: saved.workspaceRoot }),
    });
    if (saved.isSapRepository && saved.autoAttachWorktrees && saved.defaultProfileId !== null) {
      void autoAttachProjectWorktrees(runtime, saved);
    }
    return { data: saved };
  } catch (error) {
    return {
      error: redactSapSecrets(
        error instanceof Error ? error.message : "Не удалось сохранить настройки проекта SAP ADE.",
      ),
    };
  }
};

interface AutoAttachWorktreeDeps {
  readonly engine: SapAdeEngineMode;
  readonly goHost?: SapAdeGoHostClient | undefined;
  readonly ui: SapAdeUiBridge;
  readonly storage?: SapAdeSqliteStorage | undefined;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly logWarning: (message: string, meta?: Record<string, unknown>) => void;
  readonly inFlight: Map<string, Promise<boolean>>;
}

const AUTO_ATTACH_PROJECTION_RETRY_DELAYS_MS = [25, 50, 100, 200] as const;

const sleepMs = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    // @effect-diagnostics-next-line globalTimers:off -- Bounded backoff waits for ProjectionStore catch-up outside Effect services.
    setTimeout(resolve, ms);
  });

const buildAutoAttachDeps = (runtime: SapAdeRuntime): AutoAttachWorktreeDeps => ({
  engine: runtime.engine,
  ...(runtime.goHost === undefined ? {} : { goHost: runtime.goHost }),
  ui: runtime.ui,
  ...(runtime.storage === undefined ? {} : { storage: runtime.storage }),
  workspace: runtime.workspace,
  host: runtime.host,
  projectSettings: runtime.projectSettings,
  publish: (topic, payload) => publishTo(runtime.pubsub, topic, payload),
  logWarning: runtime.logAutoAttachWarning,
  inFlight: runtime.autoAttachInFlight,
});

const autoAttachNewWorktree = (
  deps: AutoAttachWorktreeDeps,
  event: {
    readonly workspaceId: string;
    readonly worktreePath: string;
    readonly threadId?: string | undefined;
    readonly projectId?: string | undefined;
    readonly waitForProjection?: boolean | undefined;
  },
): Promise<boolean> => {
  if (defaultIsWslUncPath(event.worktreePath)) return Promise.resolve(false);
  const canonicalPath = canonicalWorkspacePath(event.worktreePath);
  const effectiveWorkspaceId = event.workspaceId || workspaceIdForPath(canonicalPath);
  const existingTask = deps.inFlight.get(effectiveWorkspaceId);
  if (existingTask !== undefined) return existingTask;

  const task = (async (): Promise<boolean> => {
    try {
      if (deps.projectSettings.isWorktreeDetached(effectiveWorkspaceId, canonicalPath)) {
        return false;
      }

      if (event.threadId !== undefined) {
        const directThread = await Effect.runPromise(
          deps.host.findThread(event.threadId as ThreadId).pipe(Effect.orElseSucceed(() => null)),
        );
        if (
          directThread !== null &&
          (directThread.deletedAt !== null || directThread.archivedAt !== null)
        ) {
          return false;
        }
      }

      const findWorkspaceInCatalog = async () => {
        const { workspaces } = await deps.workspace.listWorkspaces();
        return workspaces.find(
          (candidate) =>
            candidate.id === effectiveWorkspaceId ||
            (candidate.path !== undefined &&
              canonicalWorkspacePath(candidate.path) === canonicalPath),
        );
      };

      let [ws, projects] = await Promise.all([
        findWorkspaceInCatalog(),
        Effect.runPromise(deps.host.listProjects().pipe(Effect.orElseSucceed(() => []))),
      ]);

      if (ws === undefined && event.waitForProjection !== false) {
        for (const delayMs of AUTO_ATTACH_PROJECTION_RETRY_DELAYS_MS) {
          await sleepMs(delayMs);
          ws = await findWorkspaceInCatalog();
          if (ws !== undefined) break;
        }
      }

      if (ws !== undefined && ws.kind !== "worktree") {
        return false;
      }

      if (ws === undefined) {
        const fallbackProject =
          event.projectId === undefined
            ? undefined
            : projects.find(
                (candidate) => candidate.id === event.projectId && candidate.deletedAt === null,
              );
        if (
          fallbackProject !== undefined &&
          canonicalPath !== canonicalWorkspacePath(fallbackProject.workspaceRoot) &&
          NodeFS.existsSync(canonicalPath)
        ) {
          const fallbackName = NodePath.basename(canonicalPath) || fallbackProject.title;
          deps.workspace.registerPendingWorktree({
            workspaceId: effectiveWorkspaceId,
            worktreePath: canonicalPath,
            projectId: fallbackProject.id,
            name: fallbackName,
          });
          ws = {
            id: effectiveWorkspaceId,
            kind: "worktree",
            path: canonicalPath,
            hostId: "local",
            projectId: fallbackProject.id,
            name: fallbackName,
            displayName: fallbackName,
            branch: null,
          };
        } else {
          deps.logWarning(
            "SAP ADE auto-attach skipped: worktree not found in workspace registry.",
            {
              workspaceId: effectiveWorkspaceId,
              worktreePath: canonicalPath,
              ...(event.projectId === undefined ? {} : { projectId: event.projectId }),
            },
          );
          return false;
        }
      }

      const resolvedWorkspaceId = ws.id;
      const resolvedWorktreePath =
        ws.path !== undefined ? canonicalWorkspacePath(ws.path) : canonicalPath;
      if (deps.projectSettings.isWorktreeDetached(resolvedWorkspaceId, resolvedWorktreePath)) {
        return false;
      }

      let resolvedThreadId = event.threadId;
      let resolvedProjectId = event.projectId ?? ws.projectId;
      if (resolvedThreadId === undefined || resolvedProjectId === undefined) {
        if (resolvedThreadId !== undefined) {
          const thread = await Effect.runPromise(
            deps.host
              .findThread(resolvedThreadId as ThreadId)
              .pipe(Effect.orElseSucceed(() => null)),
          );
          if (thread !== null && resolvedProjectId === undefined) {
            resolvedProjectId = thread.projectId;
          }
        } else {
          const activeThreads = await Effect.runPromise(
            deps.host.listActiveThreads().pipe(Effect.orElseSucceed(() => [])),
          );
          const matchedThread = activeThreads.find(
            (candidate) =>
              candidate.deletedAt === null &&
              candidate.archivedAt === null &&
              candidate.worktreePath !== null &&
              canonicalWorkspacePath(candidate.worktreePath) === resolvedWorktreePath,
          );
          if (matchedThread !== undefined) {
            resolvedThreadId = matchedThread.id;
            if (resolvedProjectId === undefined) {
              resolvedProjectId = matchedThread.projectId;
            }
          }
        }
      }

      const project =
        resolvedProjectId === undefined
          ? undefined
          : projects.find(
              (candidate) => candidate.id === resolvedProjectId && candidate.deletedAt === null,
            );
      const projectConfig = deps.projectSettings.get({
        ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
        ...(project === undefined
          ? {}
          : { workspaceRoot: canonicalWorkspacePath(project.workspaceRoot) }),
      });
      if (
        !projectConfig.isSapRepository ||
        !projectConfig.autoAttachWorktrees ||
        projectConfig.defaultProfileId === null
      ) {
        return false;
      }

      const profileId = projectConfig.defaultProfileId;
      const caller: RpcCaller = {
        surface: "panel",
        contributionId: "sap",
        workspaceId: resolvedWorkspaceId,
        ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
      };

      if (deps.engine === "go") {
        if (deps.goHost === undefined) return false;
        const contextResponse = await runWithSapAdeRpcCaller(
          {
            sessionId: "sap-ade-auto-attach",
            canOperate: false,
            isMutating: false,
            caller: {
              workspaceId: resolvedWorkspaceId,
              ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
            },
          },
          () =>
            deps.goHost!.rpcCall(
              "sap.context",
              { workspaceId: resolvedWorkspaceId, worktreePath: resolvedWorktreePath },
              caller,
            ),
        );
        if (!contextResponse.ok) {
          deps.logWarning("SAP ADE auto-attach skipped: could not inspect worktree binding.", {
            workspaceId: resolvedWorkspaceId,
            profileId,
            reason: redactSapSecrets(contextResponse.error),
          });
          return false;
        }
        const status = classifySapContextBinding(contextResponse.data);
        if (status === "bound" || status === "detached") {
          return false;
        }
        if (deps.projectSettings.isWorktreeDetached(resolvedWorkspaceId, resolvedWorktreePath)) {
          return false;
        }
        const attachResponse = await runWithSapAdeRpcCaller(
          {
            sessionId: "sap-ade-auto-attach",
            canOperate: true,
            isMutating: true,
            caller: {
              workspaceId: resolvedWorkspaceId,
              ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
            },
          },
          () =>
            deps.goHost!.rpcCall(
              "sap.attach",
              { workspaceId: resolvedWorkspaceId, profileId },
              caller,
            ),
        );
        if (!attachResponse.ok) {
          deps.logWarning("SAP ADE auto-attach skipped: could not attach default profile.", {
            workspaceId: resolvedWorkspaceId,
            profileId,
            reason: redactSapSecrets(attachResponse.error),
          });
          return false;
        }
      } else {
        if (deps.storage !== undefined) {
          const existing = await deps.storage
            .get(workspaceBindingStorageKey(resolvedWorkspaceId))
            .catch(() => undefined);
          if (isPlainRecord(existing)) {
            if (existing.detached === true) return false;
            const existingProfile = isPlainRecord(existing.profile) ? existing.profile : null;
            if (
              existingProfile !== null &&
              typeof existingProfile.id === "string" &&
              existingProfile.id.trim().length > 0
            ) {
              return false;
            }
          }
        }
        if (deps.projectSettings.isWorktreeDetached(resolvedWorkspaceId, resolvedWorktreePath)) {
          return false;
        }
        const attachOutcome = await runWithSapAdeRpcCaller(
          {
            sessionId: "sap-ade-auto-attach",
            canOperate: true,
            isMutating: true,
            caller: {
              workspaceId: resolvedWorkspaceId,
              ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
            },
          },
          () =>
            deps.ui.invoke(
              "sap.attach",
              { workspaceId: resolvedWorkspaceId, profileId },
              { caller },
            ),
        );
        if (attachOutcome.error !== undefined) {
          deps.logWarning("SAP ADE auto-attach skipped: could not attach default profile.", {
            workspaceId: resolvedWorkspaceId,
            profileId,
            reason: redactSapSecrets(attachOutcome.error),
          });
          return false;
        }
      }

      await materializeSapWorktreeSkill(resolvedWorktreePath).catch((error) => {
        deps.logWarning("SAP ADE auto-attach could not materialize sap-worktree skill.", {
          workspaceId: resolvedWorkspaceId,
          reason: redactSapSecrets(error instanceof Error ? error.message : String(error)),
        });
      });
      deps.publish("sap.binding.changed", {
        workspaceId: resolvedWorkspaceId,
        worktreePath: resolvedWorktreePath,
        ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
        profileId,
        autoAttached: true,
      });
      return true;
    } catch (error) {
      deps.logWarning("SAP ADE auto-attach failed unexpectedly.", {
        workspaceId: effectiveWorkspaceId,
        reason: redactSapSecrets(error instanceof Error ? error.message : String(error)),
      });
      return false;
    } finally {
      deps.inFlight.delete(effectiveWorkspaceId);
    }
  })();

  deps.inFlight.set(effectiveWorkspaceId, task);
  return task;
};

const autoAttachProjectWorktrees = async (
  runtime: SapAdeRuntime,
  saved: SapProjectSettings,
): Promise<void> => {
  try {
    const [{ workspaces }, activeThreads, projects] = await Promise.all([
      runtime.workspace.listWorkspaces(),
      Effect.runPromise(runtime.host.listActiveThreads().pipe(Effect.orElseSucceed(() => []))),
      Effect.runPromise(runtime.host.listProjects().pipe(Effect.orElseSucceed(() => []))),
    ]);

    const matchingProjectIds = new Set<string>();
    if (saved.projectId !== null) matchingProjectIds.add(saved.projectId);
    const savedRoot =
      saved.workspaceRoot === null ? null : canonicalWorkspacePath(saved.workspaceRoot);
    if (savedRoot !== null) {
      for (const project of projects) {
        if (
          project.deletedAt === null &&
          canonicalWorkspacePath(project.workspaceRoot) === savedRoot
        ) {
          matchingProjectIds.add(project.id);
        }
      }
    }
    if (matchingProjectIds.size === 0) return;

    const candidates = new Map<
      string,
      {
        readonly workspaceId: string;
        readonly worktreePath: string;
        readonly projectId: string;
        threadId?: string | undefined;
      }
    >();

    for (const ws of workspaces) {
      if (ws.kind !== "worktree" || ws.path === undefined) continue;
      if (ws.projectId === undefined || !matchingProjectIds.has(ws.projectId)) continue;
      const canonicalPath = canonicalWorkspacePath(ws.path);
      candidates.set(canonicalPath, {
        workspaceId: ws.id,
        worktreePath: canonicalPath,
        projectId: ws.projectId,
      });
    }

    for (const thread of activeThreads) {
      if (
        thread.deletedAt !== null ||
        thread.archivedAt !== null ||
        thread.worktreePath === null ||
        !matchingProjectIds.has(thread.projectId)
      ) {
        continue;
      }
      const canonicalPath = canonicalWorkspacePath(thread.worktreePath);
      const existing = candidates.get(canonicalPath);
      if (existing !== undefined) {
        existing.threadId ??= thread.id;
      } else {
        candidates.set(canonicalPath, {
          workspaceId: workspaceIdForPath(canonicalPath),
          worktreePath: canonicalPath,
          projectId: thread.projectId,
          threadId: thread.id,
        });
      }
    }

    const deps = buildAutoAttachDeps(runtime);
    for (const candidate of candidates.values()) {
      if (
        runtime.projectSettings.isWorktreeDetached(candidate.workspaceId, candidate.worktreePath)
      ) {
        continue;
      }
      await autoAttachNewWorktree(deps, {
        workspaceId: candidate.workspaceId,
        worktreePath: candidate.worktreePath,
        ...(candidate.threadId === undefined ? {} : { threadId: candidate.threadId }),
        projectId: candidate.projectId,
        waitForProjection: false,
      });
    }
  } catch (error) {
    runtime.logAutoAttachWarning("SAP ADE auto-attach scan failed unexpectedly.", {
      ...(saved.projectId === null ? {} : { projectId: saved.projectId }),
      reason: redactSapSecrets(error instanceof Error ? error.message : String(error)),
    });
  }
};

const makeRuntime = Effect.fn("SapAde.makeRuntime")(function* (
  factory: SapAdeCoreFactory,
  options: SapAdeHttpLayerOptions = {},
) {
  const host = yield* SapAdeHostServices;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const executablePath = yield* HostProcess.ExecutablePath;
  const env = yield* HostProcess.Environment;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const effectContext = yield* Effect.context<never>();

  const engine = resolveSapAdeEngineMode(options.engine, env);
  const sapDirectory = NodePath.join(host.stateDir, "sap-ade");
  NodeFS.mkdirSync(sapDirectory, { recursive: true, mode: 0o700 });

  const pubsub = yield* PubSub.unbounded<SapAdePushEvent>();
  const secrets = makeSecretStore(host);
  const events = createSapAdeEventBus({
    log: (message, meta) => {
      Effect.runForkWith(effectContext)(Effect.logInfo(message, meta));
    },
  });
  const publish = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    publishTo(pubsub, topic, payload);
  };
  const publishEditorEvent = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    const deferred = deferredEditorEventsStore.getStore();
    if (deferred !== undefined && topic === "sap.view.opened") {
      deferred.push({ topic, payload });
      return;
    }
    publish(topic, payload);
  };
  const ui = createSapAdeUiBridge({ publish });
  const projectSettings = createSapAdeProjectSettingsStore({
    filePath: NodePath.join(sapDirectory, "project-settings.json"),
  });
  const workspace = makeWorkspacePort(host, host.stateDir);
  const editor = createSapAdeEditorHostPort({
    publish: publishEditorEvent,
    resolveWorkspacePath: async (workspaceId) => {
      const { workspaces } = await workspace.listWorkspaces();
      return workspaces.find((entry) => entry.id === workspaceId)?.path;
    },
  });

  const envMcpRoleProfile = parseSapAdeMcpRoleProfile(env.SAP_ADE_MCP_ROLE_PROFILE) ?? undefined;
  const configuredMcpRoleProfile =
    options.mcpRoleProfile !== undefined
      ? resolveSapAdeMcpRoleProfile(options.mcpRoleProfile)
      : envMcpRoleProfile;

  let core: SapAdeCoreInstance | undefined;
  let goHost: SapAdeGoHostClient | undefined;
  let storage: SapAdeSqliteStorage | undefined;
  let settings: SapAdeSettingsPort | undefined;
  let sidecar: SapAdeSidecarResolution;
  let rpcPolicy: SapAdeRpcPolicyResolver;
  let mcpTools: readonly SapAdeAgentToolDefinition[] | undefined;
  let goMcpRoleProfile: SapAdeMcpRoleProfile | undefined;
  let refreshGoMcpBridge: (() => void) | undefined;

  if (engine === "go") {
    sidecar =
      options.goHost !== undefined
        ? { available: true, executable: options.goHost.executable, source: "configured" }
        : resolveSapAdeSidecar({
            platform,
            arch,
            env,
            ...(env.SAP_ADE_SIDECAR_PATH ? { configuredPath: env.SAP_ADE_SIDECAR_PATH } : {}),
            ...(host.resourcesPath === undefined ? {} : { resourcesPath: host.resourcesPath }),
          });
    if (!sidecar.available) {
      return yield* Effect.die(
        new Error("SAP_ADE_ENGINE=go requires sap-ade-sidecar, but no executable was found."),
      );
    }

    const initialSpillThresholdBytes = resolveRuntimeSpillThreshold(
      options.mcpSpillThresholdBytes,
      8192,
      env,
    );
    const goHostOverride = options.goHost;
    const resolvedExecutable = sidecar.executable;

    goHost = yield* Effect.acquireRelease(
      Effect.promise(() =>
        createSapAdeGoHostClient({
          executable: resolvedExecutable,
          ...(goHostOverride?.args === undefined ? {} : { args: goHostOverride.args }),
          stateDir: sapDirectory,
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
            contextSpillThresholdBytes: initialSpillThresholdBytes,
            contextSpillMaxFiles: 50,
            contextSpillMaxAgeMs: 86_400_000,
            mcpRoleProfile: configuredMcpRoleProfile ?? "full",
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
              }
              const nextProfile = parseSapAdeMcpRoleProfile(payload.mcpRoleProfile);
              if (nextProfile !== null && nextProfile !== goMcpRoleProfile) {
                goMcpRoleProfile = nextProfile;
                refreshGoMcpBridge?.();
              }
            }
            publish(topic as SapAdePushTopic, payload);
          },
          onUiNotify: (params) => {
            publish("sap.notification", {
              title: redactSapSecrets(params.title),
              ...(params.body !== undefined ? { body: redactSapSecrets(params.body) } : {}),
              message: redactSapSecrets(params.body ?? params.title),
              ...(params.tone !== undefined ? { tone: params.tone } : {}),
            });
          },
          onUiStatusBar: ({ items }) => {
            const workspaceId = items
              .map(statusBarItemWorkspaceId)
              .find((value) => value !== undefined);
            const pendingApprovals = numericStatusBarText(
              items.find((item) => item.id === "sap-approvals"),
            );
            const activeAgentRequests = numericStatusBarText(
              items.find((item) => item.id === "agent-mcp"),
            );
            for (const item of items) {
              publish("sap.status.changed", {
                ...(workspaceId === undefined ? {} : { workspaceId }),
                ...(pendingApprovals === undefined ? {} : { pendingApprovals }),
                ...(activeAgentRequests === undefined ? {} : { activeAgentRequests }),
                id: item.id,
                visible: item.visible,
                item,
              });
            }
          },
          onUiOpenPanel: (params) => {
            publish("sap.panel.open", {
              panel: params.panel,
              openedAt: nowMs(),
              ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
              ...(params.threadId !== undefined ? { threadId: params.threadId } : {}),
            });
          },
          onEditorOpenLocalFile: (params) => {
            publish("sap.openLocalFile", {
              workspaceId: params.workspaceId,
              relativePath: params.relativePath,
              ...(params.readonly !== undefined ? { readonly: params.readonly } : {}),
            });
          },
          onEditorOpenSapView: (params) =>
            editor
              .openSapView({
                workspaceId: params.workspaceId,
                viewKind: params.viewKind,
                snapshotPath: params.snapshotPath,
                ...(params.viewId === undefined ? {} : { viewId: params.viewId }),
                ...(params.token === undefined ? {} : { token: params.token }),
                ...(params.document === undefined ? {} : { document: params.document }),
              })
              .then((res) => {
                if (!res.opened) {
                  publishEditorEvent("sap.view.opened", {
                    workspaceId: params.workspaceId,
                    viewKind: params.viewKind,
                    viewId: params.viewId ?? params.token ?? "",
                    token: params.token ?? null,
                    snapshotPath: params.snapshotPath,
                    document: params.document ?? null,
                  });
                }
              }),
          onHostLog: (params) => {
            events.log(params.message, { level: params.level, ...params.meta });
          },
          onStderr: (line) => {
            events.log(`sap-ade-sidecar stderr: ${line}`, { level: "warn" });
          },
          ...(goHostOverride?.maxFrameBytes === undefined
            ? {}
            : { maxFrameBytes: goHostOverride.maxFrameBytes }),
          ...(goHostOverride?.initializeTimeoutMs === undefined
            ? {}
            : { initializeTimeoutMs: goHostOverride.initializeTimeoutMs }),
          ...(goHostOverride?.requestTimeoutMs === undefined
            ? {}
            : { requestTimeoutMs: goHostOverride.requestTimeoutMs }),
          ...(goHostOverride?.shutdownGraceMs === undefined
            ? {}
            : { shutdownGraceMs: goHostOverride.shutdownGraceMs }),
          ...(goHostOverride?.cancelGraceMs === undefined
            ? {}
            : { cancelGraceMs: goHostOverride.cancelGraceMs }),
        }),
      ),
      (client) => Effect.promise(() => client.shutdown()),
    );

    const activeGoHost = goHost;
    const initialGoSettings = yield* Effect.promise(() =>
      activeGoHost.settingsGetAll().catch(() => ({}) as Record<string, unknown>),
    );
    setSapAdeMcpEnabled(
      typeof initialGoSettings.agentMcp === "boolean" ? initialGoSettings.agentMcp : true,
    );
    goMcpRoleProfile = parseSapAdeMcpRoleProfile(initialGoSettings.mcpRoleProfile) ?? "full";
    rpcPolicy = createDynamicSapAdeRpcPolicy(
      activeGoHost.rpcManifest,
      SAP_ADE_HOST_OWNED_RPC_MANIFEST,
    );
    mcpTools = activeGoHost.mcpTools;
  } else {
    storage = yield* Effect.acquireRelease(
      Effect.sync(() =>
        createSapAdeSqliteStorage({ dbPath: NodePath.join(sapDirectory, "state.sqlite") }),
      ),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    settings = createSapAdeSettingsPort({
      settingsPath: NodePath.join(sapDirectory, "settings.json"),
    });

    setSapAdeMcpEnabled(settings.values.agentMcp);
    const activeSettings = settings;
    const unsubscribeSettings = activeSettings.onDidChange(({ key }) => {
      if (key === "agentMcp") setSapAdeMcpEnabled(activeSettings.values.agentMcp);
    });
    yield* Effect.acquireRelease(Effect.succeed(unsubscribeSettings), (unsubscribe) =>
      Effect.sync(() => {
        unsubscribe();
      }),
    );

    sidecar = resolveSapAdeSidecar({
      platform,
      arch,
      env,
      configuredPath: activeSettings.values.executable,
      ...(host.resourcesPath === undefined ? {} : { resourcesPath: host.resourcesPath }),
    });
    const adapterBinDir = adapterBinDirFor(
      sidecar,
      platform,
      arch,
      activeSettings.values.executable,
    );
    const initialSpillThresholdBytes = resolveRuntimeSpillThreshold(
      options.mcpSpillThresholdBytes,
      activeSettings.values.mcpSpillThresholdBytes,
      env,
    );
    const coreConfig: Partial<CorePathsConfig> = {
      ...(adapterBinDir === undefined ? {} : { adapterBinDir }),
      mcpRoleProfile: configuredMcpRoleProfile ?? activeSettings.values.mcpRoleProfile,
      contextSpillThresholdBytes: initialSpillThresholdBytes,
    };

    const activeStorage = storage;
    core = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const created = factory({
          ports: {
            storage: activeStorage,
            secrets,
            settings: activeSettings,
            workspace,
            ui: ui.port,
            events,
            editor,
          },
          config: coreConfig,
          ...(options.auditSinks === undefined ? {} : { auditSinks: options.auditSinks }),
        });
        yield* Effect.promise(() => Promise.resolve(created.ready));
        return created;
      }),
      (created) => Effect.promise(() => created.dispose()),
    );

    if (!ui.handlers.has("sap.diff.readSnapshot")) {
      ui.port.handleRpc("sap.diff.readSnapshot", async (input) => {
        const params = isPlainRecord(input) ? input : {};
        const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId : undefined;
        const reference =
          typeof params.token === "string"
            ? params.token
            : typeof params.viewId === "string"
              ? params.viewId
              : undefined;
        if (workspaceId === undefined || reference === undefined) {
          return { error: "A workspace and snapshot token are required." };
        }
        const record = editor.findView(workspaceId, reference);
        if (record === undefined) {
          return { error: "The SAP ADE snapshot is no longer open." };
        }
        return {
          data: {
            rawText: record.rawText,
            contentBytes: record.contentBytes,
            contentDigest: record.contentDigest,
            document: record.document,
          },
        };
      });
    }

    if (!ui.handlers.has("sap.bindings.summary")) {
      ui.port.handleRpc("sap.bindings.summary", async () => {
        const data = await collectSapBindingsSummary({
          workspace,
          settings: activeSettings,
          storage: activeStorage,
        });
        return { data };
      });
    }

    if (!ui.handlers.has("sap.taskClose.postToJira")) {
      ui.port.handleRpc("sap.taskClose.postToJira", async (input, ctx) =>
        handleTaskClosePostToJira(
          { host, workspace, ui, storage: activeStorage },
          input,
          ctx.signal,
        ),
      );
    }

    rpcPolicy = createStaticSapAdeRpcPolicy();
  }

  const activeGoHostForEvents = goHost;
  const activeStorageForEvents = storage;
  const autoAttachInFlight = new Map<string, Promise<boolean>>();
  const logAutoAttachWarning = (message: string, meta?: Record<string, unknown>): void => {
    events.log(message, { level: "warn", ...meta });
    Effect.runForkWith(effectContext)(Effect.logWarning(message, meta));
  };
  yield* host
    .subscribeWorkspaceEvents((event) => {
      const worktreePath =
        event.path === undefined ? undefined : canonicalWorkspacePath(event.path);
      const workspaceId = worktreePath === undefined ? undefined : workspaceIdForPath(worktreePath);
      publish("sap.binding.changed", {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(worktreePath === undefined ? {} : { worktreePath }),
        ...(event.threadId === undefined ? {} : { threadId: event.threadId }),
      });
      if (event.type === "workspace.changed") {
        workspace.emitWorkspaceChanged(workspaceId === undefined ? undefined : { workspaceId });
        if (activeGoHostForEvents !== undefined) {
          activeGoHostForEvents.notifyWorkspaceChanged(
            workspaceId === undefined ? {} : { workspaceId },
          );
        }
        if (worktreePath !== undefined && workspaceId !== undefined) {
          void autoAttachNewWorktree(
            {
              engine,
              ...(activeGoHostForEvents === undefined ? {} : { goHost: activeGoHostForEvents }),
              ui,
              ...(activeStorageForEvents === undefined ? {} : { storage: activeStorageForEvents }),
              workspace,
              host,
              projectSettings,
              publish,
              logWarning: logAutoAttachWarning,
              inFlight: autoAttachInFlight,
            },
            {
              workspaceId,
              worktreePath,
              ...(event.threadId === undefined ? {} : { threadId: event.threadId }),
              ...(event.projectId === undefined ? {} : { projectId: event.projectId }),
            },
          );
        }
        if (activeGoHostForEvents !== undefined) {
          return;
        }
        if (
          activeStorageForEvents !== undefined &&
          event.threadId !== undefined &&
          worktreePath !== undefined &&
          workspaceId !== undefined &&
          host.linkTransportJiraIssue !== undefined
        ) {
          const linkIssue = host.linkTransportJiraIssue;
          const threadId = event.threadId as ThreadId;
          void activeStorageForEvents
            .get(transportMetaKey(workspaceId))
            .then(async (meta) => {
              if (!isPlainRecord(meta)) return;
              for (const [trkorr, entry] of Object.entries(meta)) {
                if (!isPlainRecord(entry) || typeof entry.description !== "string") continue;
                const description = entry.description.trim();
                if (description.length === 0) continue;
                await Effect.runPromiseWith(effectContext)(
                  linkIssue({
                    threadId,
                    worktreePath,
                    transportNumber: trkorr,
                    transportText: description,
                  }),
                ).catch(() => null);
              }
            })
            .catch(() => undefined);
        }
        return;
      }
      if (workspaceId !== undefined || worktreePath !== undefined) {
        projectSettings.clearWorktreeDetached(workspaceId ?? "", worktreePath);
      }
      if (workspaceId !== undefined) {
        editor.clearWorkspace(workspaceId);
      }
      const removed: { workspaceId?: string; workspaceListId?: string } = {};
      if (workspaceId !== undefined) removed.workspaceId = workspaceId;
      if (event.threadId !== undefined) removed.workspaceListId = event.threadId;
      workspace.emitWorkspaceRemoved(removed);
      if (activeGoHostForEvents !== undefined) {
        activeGoHostForEvents.notifyWorkspaceRemoved(removed);
      }
    })
    .pipe(Effect.forkScoped);

  const effectiveRoleProfile = (): SapAdeMcpRoleProfile =>
    configuredMcpRoleProfile ?? settings?.values.mcpRoleProfile ?? goMcpRoleProfile ?? "full";

  const bridgeToken = NodeCrypto.randomBytes(32).toString("base64url");
  const bridgeScriptPath = NodePath.join(sapDirectory, SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME);
  NodeFS.writeFileSync(bridgeScriptPath, renderSapAdeMcpStdioBridge(), { mode: 0o600 });
  chmodQuietly(bridgeScriptPath, 0o600);

  const port =
    Option.isSome(httpServer) && NetAddress.isInetAddress(httpServer.value.address)
      ? httpServer.value.address.port
      : undefined;
  if (port === undefined || port === 0) {
    yield* Effect.logWarning("sap-ade.mcp.bridge.port-unavailable", {
      reason: port === 0 ? "port-zero" : "no-http-server",
    });
  }
  const buildBridge = (): SapAdeMcpBridgeDescriptor => {
    const profile = effectiveRoleProfile();
    return {
      url: `http://127.0.0.1:${port ?? 0}${SAP_ADE_MCP_PATH}`,
      token: bridgeToken,
      nodeCommand: executablePath,
      scriptPath: bridgeScriptPath,
      electronRunAsNode: host.mode === "desktop",
      ...(profile === "full" ? {} : { roleProfile: profile }),
    };
  };
  const bridge: SapAdeMcpBridgeDescriptor = buildBridge();
  const settingsForBridge = settings;
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      registerActiveSapAdeMcpBridge(bridge);
      if (engine === "go") {
        refreshGoMcpBridge = () => {
          registerActiveSapAdeMcpBridge(buildBridge());
        };
      }
      if (settingsForBridge === undefined) return undefined;
      return settingsForBridge.onDidChange(({ key }) => {
        if (key === "mcpRoleProfile") registerActiveSapAdeMcpBridge(buildBridge());
      });
    }),
    (unsubscribeProfile) =>
      Effect.sync(() => {
        refreshGoMcpBridge = undefined;
        unsubscribeProfile?.();
        registerActiveSapAdeMcpBridge(undefined);
      }),
  );

  const runtime: SapAdeRuntime = {
    engine,
    ...(core === undefined ? {} : { core }),
    ...(goHost === undefined ? {} : { goHost }),
    rpcPolicy,
    ...(mcpTools === undefined ? {} : { mcpTools }),
    host,
    bridge,
    bridgeToken,
    pubsub,
    ui,
    editor,
    events,
    ...(settings === undefined ? {} : { settings }),
    secrets,
    ...(storage === undefined ? {} : { storage }),
    projectSettings,
    workspace,
    sidecar,
    env,
    autoAttachInFlight,
    logAutoAttachWarning,
    ...(configuredMcpRoleProfile === undefined ? {} : { mcpRoleProfile: configuredMcpRoleProfile }),
    get goMcpRoleProfile(): SapAdeMcpRoleProfile | undefined {
      return goMcpRoleProfile;
    },
    ...(options.mcpSpillThresholdBytes === undefined
      ? {}
      : { mcpSpillThresholdBytes: options.mcpSpillThresholdBytes }),
  };
  return runtime;
});

const unauthorized = (): SapAdeRpcResponse<never> => ({
  ok: false,
  code: "auth_invalid",
  error: "Authentication required.",
});

const insufficientScope = (): SapAdeRpcResponse<never> => ({
  ok: false,
  code: "insufficient_scope",
  error: "Insufficient permissions to modify SAP or worktree state.",
  requiredScope: SAP_ADE_REQUIRED_OPERATE_SCOPE,
});

const rpcEnvelope = (isStateful: boolean, outcome: SapAdeRpcOutcome): SapAdeRpcResponse => {
  if (outcome.error !== undefined) {
    return {
      ok: false,
      code: "rpc_error",
      error: redactSapSecrets(outcome.error),
      ...(outcome.reviewState === undefined ? {} : { reviewState: outcome.reviewState }),
    };
  }
  if (isStateful && isPlainRecord(outcome.data)) {
    const state = outcome.data.state;
    if (state === "unknown" || state === "stale") {
      const message =
        typeof outcome.data.message === "string"
          ? outcome.data.message
          : "The SAP ADE operation outcome is uncertain.";
      return {
        ok: false,
        code: "rpc_error",
        error: redactSapSecrets(message),
        reviewState: state,
      };
    }
  }
  return { ok: true, data: outcome.data };
};

const readBearer = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const header = request.headers["authorization"];
  if (typeof header !== "string") return undefined;
  return /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
};

const tokensMatch = (candidate: string, expected: string): boolean => {
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
};

const jsonResponse = (body: unknown, status = 200): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store", "content-type": "application/json" },
  });

const readJsonBody = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: 400 | 413 },
  never
> => {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > SAP_ADE_RPC_BODY_MAX_BYTES) {
    return Effect.succeed({ ok: false as const, status: 413 as const });
  }
  return Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > SAP_ADE_RPC_BODY_MAX_BYTES) {
            return Effect.fail("too_large" as const);
          }
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.flatMap(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return decodeJsonBody(new TextDecoder().decode(body)).pipe(
          Effect.mapError(() => "invalid" as const),
        );
      }),
      Effect.match({
        onFailure: (reason) => ({
          ok: false as const,
          status: reason === "too_large" ? (413 as const) : (400 as const),
        }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );
  });
};

const authenticate = (
  host: SapAdeHostServicesShape,
  request: HttpServerRequest.HttpServerRequest,
) => host.authenticateHttp(request).pipe(Effect.option);

const healthRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("GET", SAP_ADE_HEALTH_PATH, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const auth = yield* authenticate(host, request);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.jsonUnsafe(unauthorized(), {
          status: 401,
          headers: { "cache-control": "no-store" },
        });
      }
      const client = auth.value;
      const secretProtection = yield* Effect.promise(() => runtime.secrets.protectionStatus());
      const body: SapAdeHealthResponse = {
        ok: true,
        enabled: true,
        version: SAP_ADE_VERSION,
        canOperate: client.scopes.has(AuthOrchestrationOperateScope),
        secretProtection,
        goSidecar: {
          available: runtime.sidecar.available,
          executable: runtime.sidecar.executable,
        },
      };
      return jsonResponse(body);
    }),
  );

const resolveWorkspaceRef = async (
  runtime: SapAdeRuntime,
  workspaceId: string | undefined,
): Promise<{
  readonly id: string;
  readonly path?: string | undefined;
  readonly kind?: string | undefined;
  readonly projectId?: string | undefined;
  readonly branch?: string | null | undefined;
} | null> => {
  if (workspaceId === undefined || workspaceId.trim().length === 0) return null;
  const { workspaces } = await runtime.workspace.listWorkspaces();
  const canonicalRequested = canonicalWorkspacePath(workspaceId);
  const found = workspaces.find(
    (candidate) =>
      candidate.id === workspaceId ||
      (candidate.path !== undefined &&
        canonicalWorkspacePath(candidate.path) === canonicalRequested),
  );
  return found ?? null;
};

const resolveLinkedIssues = async (
  runtime: SapAdeRuntime,
  threadId: string | undefined,
  worktreePath: string | undefined,
): Promise<ReadonlyArray<SapAdeThreadIssueSummary>> => {
  if (threadId !== undefined && threadId.trim().length > 0) {
    const thread = await Effect.runPromise(
      runtime.host.findThread(threadId.trim() as ThreadId).pipe(Effect.orElseSucceed(() => null)),
    );
    if (thread?.issues !== undefined && thread.issues.length > 0) {
      return thread.issues;
    }
  }
  if (worktreePath !== undefined && worktreePath.trim().length > 0) {
    const canonical = canonicalWorkspacePath(worktreePath);
    const threads = await Effect.runPromise(
      runtime.host.listActiveThreads().pipe(Effect.orElseSucceed(() => [])),
    );
    const match = threads.find(
      (candidate) =>
        candidate.deletedAt === null &&
        candidate.archivedAt === null &&
        candidate.worktreePath !== null &&
        canonicalWorkspacePath(candidate.worktreePath) === canonical &&
        candidate.issues !== undefined &&
        candidate.issues.length > 0,
    );
    if (match?.issues !== undefined) return match.issues;
  }
  return [];
};

const persistTransportMeta = async (
  runtime: SapAdeRuntime,
  workspaceId: string,
  trkorr: string,
  entry: SapAdeTransportMetaEntry,
): Promise<void> => {
  if (runtime.storage === undefined) return;
  const key = transportMetaKey(workspaceId);
  const existing = await runtime.storage.get(key).catch(() => undefined);
  const record: Record<string, unknown> = isPlainRecord(existing) ? { ...existing } : {};
  const prior = isPlainRecord(record[trkorr]) ? record[trkorr] : {};
  record[trkorr] = {
    ...prior,
    ...(entry.description !== undefined ? { description: entry.description } : {}),
    ...(entry.status !== undefined ? { status: entry.status } : {}),
    ...(entry.objectCount !== undefined ? { objectCount: entry.objectCount } : {}),
  };
  await runtime.storage.set(key, record).catch(() => undefined);
};

const normalizeGoRpcInput = async (
  runtime: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
): Promise<{
  readonly caller: RpcCaller;
  readonly params: unknown;
}> => {
  // With focusViaCaller: true, Go trusts caller.workspaceId directly. Validate focus and
  // threadId through workspace.readFocusedContext() first, and normalize raw paths to wt:<hash>.
  const focused = await runtime.workspace.readFocusedContext();
  const normalizedCaller: RpcCaller = {
    surface: caller.surface,
    ...(caller.contributionId === undefined ? {} : { contributionId: caller.contributionId }),
    ...(focused !== null ? { workspaceId: focused.workspaceId } : {}),
    ...(caller.threadId === undefined ? {} : { threadId: caller.threadId }),
  };

  if (!isPlainRecord(rawParams)) {
    return { caller: normalizedCaller, params: rawParams };
  }

  if (method === "sap.context") {
    if (focused !== null) {
      if (rawParams.workspaceId !== focused.workspaceId) {
        return {
          caller: normalizedCaller,
          params: { ...rawParams, workspaceId: focused.workspaceId },
        };
      }
      return { caller: normalizedCaller, params: rawParams };
    }
    if ("workspaceId" in rawParams || "workspaceRoot" in rawParams) {
      const { workspaceId: _wid, workspaceRoot: _wroot, ...rest } = rawParams;
      return { caller: normalizedCaller, params: rest };
    }
    return { caller: normalizedCaller, params: rawParams };
  }

  const rawWorkspaceId = nonEmptyString(rawParams.workspaceId);
  if (rawWorkspaceId !== undefined && !rawWorkspaceId.startsWith("wt:")) {
    if (
      focused !== null &&
      canonicalWorkspacePath(rawWorkspaceId) === canonicalWorkspacePath(caller.workspaceId ?? "")
    ) {
      return {
        caller: normalizedCaller,
        params: { ...rawParams, workspaceId: focused.workspaceId },
      };
    }
    const ws = await resolveWorkspaceRef(runtime, rawWorkspaceId);
    if (ws !== null && ws.id !== rawWorkspaceId) {
      return {
        caller: normalizedCaller,
        params: { ...rawParams, workspaceId: ws.id },
      };
    }
  }

  return { caller: normalizedCaller, params: rawParams };
};

const executeCoreRpc = async (
  runtime: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<SapAdeRpcOutcome> => {
  const params = isPlainRecord(rawParams) ? rawParams : {};

  if (
    isReadOnlyProfileOverrideMethod(method) &&
    typeof params.profileId === "string" &&
    params.profileId.trim().length > 0
  ) {
    try {
      const data = await executeReadOnlyProfileRpc(
        {
          settings: runtime.settings,
          storage: runtime.storage,
          goHost: runtime.goHost,
          secrets: runtime.secrets,
          sidecar: runtime.sidecar,
          workspace: runtime.workspace,
        },
        method,
        params,
        signal,
      );
      return { data };
    } catch (error) {
      return {
        error: redactSapSecrets(
          error instanceof Error
            ? error.message
            : "Не удалось выполнить чтение SAP с выбранным профилем.",
        ),
      };
    }
  }

  if (runtime.engine === "go" && runtime.goHost !== undefined) {
    if (method === "sap.taskClose.postToJira") {
      return await handleTaskClosePostToJira(
        {
          host: runtime.host,
          workspace: runtime.workspace,
          ui: runtime.ui,
          goHost: runtime.goHost,
        },
        rawParams,
        signal,
      );
    }
    const { caller: goCaller, params: goParams } = await normalizeGoRpcInput(
      runtime,
      method,
      rawParams,
      caller,
    );
    try {
      const response = await runtime.goHost.rpcCall(method, goParams, goCaller, signal);
      return response.ok
        ? { data: response.data }
        : {
            error: redactSapSecrets(response.error),
            ...(response.reviewState === undefined ? {} : { reviewState: response.reviewState }),
          };
    } catch (error) {
      return {
        error: redactSapSecrets(
          error instanceof Error ? error.message : "SAP ADE Go host request failed.",
        ),
      };
    }
  }

  if (
    method === "sap.transportOptions" &&
    runtime.settings !== undefined &&
    runtime.storage !== undefined
  ) {
    const profileId = typeof params.profileId === "string" ? params.profileId.trim() : "";
    const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId.trim() : "";
    if (profileId.length > 0 && workspaceId.length === 0) {
      const status =
        params.status === "R"
          ? "R"
          : params.status === "D" || params.status === undefined
            ? "D"
            : null;
      if (status === null) {
        return { error: "Выберите статус транспорта." };
      }
      try {
        const data = await listTransportsForProfile(
          {
            settings: runtime.settings,
            storage: runtime.storage,
            secrets: runtime.secrets,
            sidecar: runtime.sidecar,
          },
          { profileId, status, signal },
        );
        return { data };
      } catch (error) {
        return {
          error: redactSapSecrets(
            error instanceof Error ? error.message : "Не удалось загрузить список транспортов SAP.",
          ),
        };
      }
    }
  }

  return await runtime.ui.invoke(method, rawParams, { caller, signal });
};

const invokeSapAdeRpc = async (
  runtime: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  callerThreadId: string | undefined,
  signal: AbortSignal,
): Promise<SapAdeRpcOutcome> => {
  const params = isPlainRecord(rawParams) ? rawParams : {};

  if (method === "sap.projectSettings.get") {
    return await handleProjectSettingsGet(runtime, rawParams);
  }
  if (method === "sap.projectSettings.set") {
    return await handleProjectSettingsSet(runtime, rawParams);
  }

  let outcome = await executeCoreRpc(runtime, method, rawParams, caller, signal);

  if (outcome.error !== undefined) return outcome;

  if (runtime.engine === "go" && method === "sap.settingsSetAgentMcp") {
    const data = isPlainRecord(outcome.data) ? outcome.data : undefined;
    const enabled =
      typeof params.enabled === "boolean"
        ? params.enabled
        : typeof data?.agentMcp === "boolean"
          ? data.agentMcp
          : undefined;
    if (enabled !== undefined) {
      setSapAdeMcpEnabled(enabled);
    }
    return outcome;
  }

  if (method === "sap.create") {
    const data = isPlainRecord(outcome.data) ? outcome.data : {};
    const nestedWorkspace = isPlainRecord(data.workspace) ? data.workspace : undefined;
    const rawWorkspaceId =
      typeof data.workspaceId === "string"
        ? data.workspaceId
        : typeof nestedWorkspace?.id === "string"
          ? nestedWorkspace.id
          : caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, rawWorkspaceId);
    if (ws !== null) {
      runtime.projectSettings.clearWorktreeDetached(ws.id, ws.path);
      if (ws.path !== undefined) {
        await materializeSapWorktreeSkill(ws.path).catch(() => undefined);
      }
      return {
        ...outcome,
        data: {
          ...data,
          workspaceId: ws.id,
          ...(ws.path === undefined ? {} : { worktreePath: ws.path }),
          branch: ws.branch ?? (typeof data.branch === "string" ? data.branch : null),
        },
      };
    }
    return outcome;
  }

  if (method === "sap.attach") {
    const data = isPlainRecord(outcome.data) ? outcome.data : {};
    const nestedWorkspace = isPlainRecord(data.workspace) ? data.workspace : undefined;
    const rawWorkspaceId =
      typeof params.workspaceId === "string"
        ? params.workspaceId
        : typeof data.workspaceId === "string"
          ? data.workspaceId
          : typeof nestedWorkspace?.id === "string"
            ? nestedWorkspace.id
            : caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, rawWorkspaceId);
    if (ws !== null) {
      runtime.projectSettings.clearWorktreeDetached(ws.id, ws.path);
      if (ws.kind === "worktree" && ws.path !== undefined) {
        await materializeSapWorktreeSkill(ws.path).catch(() => undefined);
      }
    } else if (rawWorkspaceId !== undefined) {
      runtime.projectSettings.clearWorktreeDetached(rawWorkspaceId);
    }
    return outcome;
  }

  if (method === "sap.settingsDetach") {
    const rawWorkspaceId =
      typeof params.workspaceId === "string" ? params.workspaceId : caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, rawWorkspaceId);
    if (ws !== null) {
      runtime.projectSettings.markWorktreeDetached(ws.id, ws.path);
    } else if (rawWorkspaceId !== undefined && rawWorkspaceId.trim().length > 0) {
      runtime.projectSettings.markWorktreeDetached(rawWorkspaceId.trim());
    }
    return outcome;
  }

  if (method === "sap.context" && isPlainRecord(outcome.data)) {
    let data = outcome.data;
    let workspaceData = isPlainRecord(data.workspace) ? data.workspace : null;
    const attachableData = isPlainRecord(data.attachable) ? data.attachable : null;
    if (workspaceData === null && attachableData === null && data.workspaceId === null) {
      return outcome;
    }
    const wsId =
      (typeof workspaceData?.id === "string" ? workspaceData.id : undefined) ??
      (typeof data.workspaceId === "string" ? data.workspaceId : undefined) ??
      (typeof attachableData?.workspaceId === "string" ? attachableData.workspaceId : undefined) ??
      (typeof params.workspaceId === "string" ? params.workspaceId : undefined) ??
      (typeof params.workspaceRoot === "string" ? params.workspaceRoot : undefined) ??
      caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, wsId);
    const worktreePath =
      (typeof workspaceData?.path === "string" ? workspaceData.path : undefined) ?? ws?.path;

    if (
      classifySapContextBinding(data) === "unbound" &&
      ws !== null &&
      ws.kind === "worktree" &&
      worktreePath !== undefined
    ) {
      const canonicalWorktree = canonicalWorkspacePath(worktreePath);
      const resolvedProjectId = nonEmptyString(params.projectId) ?? ws.projectId;
      const projects = await Effect.runPromise(
        runtime.host.listProjects().pipe(Effect.orElseSucceed(() => [])),
      );
      const project =
        resolvedProjectId === undefined
          ? undefined
          : projects.find(
              (candidate) => candidate.id === resolvedProjectId && candidate.deletedAt === null,
            );
      const projectConfig = runtime.projectSettings.get({
        ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
        ...(project === undefined
          ? {}
          : { workspaceRoot: canonicalWorkspacePath(project.workspaceRoot) }),
      });
      if (
        projectConfig.isSapRepository &&
        projectConfig.autoAttachWorktrees &&
        projectConfig.defaultProfileId !== null &&
        !runtime.projectSettings.isWorktreeDetached(ws.id, canonicalWorktree)
      ) {
        const attached = await autoAttachNewWorktree(buildAutoAttachDeps(runtime), {
          workspaceId: ws.id,
          worktreePath: canonicalWorktree,
          ...(callerThreadId === undefined ? {} : { threadId: callerThreadId }),
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
          waitForProjection: false,
        });
        if (attached) {
          const refreshed = await executeCoreRpc(runtime, method, rawParams, caller, signal);
          if (refreshed.error === undefined && isPlainRecord(refreshed.data)) {
            outcome = refreshed;
            data = refreshed.data;
            workspaceData = isPlainRecord(data.workspace) ? data.workspace : null;
          }
        }
      }
    }

    const effectiveWorktreePath =
      (typeof workspaceData?.path === "string" ? workspaceData.path : undefined) ?? worktreePath;

    if (
      classifySapContextBinding(data) === "bound" &&
      effectiveWorktreePath !== undefined &&
      (workspaceData?.kind === "worktree" || ws?.kind === "worktree")
    ) {
      await materializeSapWorktreeSkill(effectiveWorktreePath).catch(() => undefined);
    }

    const issues = await resolveLinkedIssues(runtime, callerThreadId, effectiveWorktreePath);
    if (issues.length === 0 && workspaceData === null) return outcome;
    return {
      ...outcome,
      data: {
        ...data,
        issues,
        ...(workspaceData === null ? {} : { workspace: { ...workspaceData, issues } }),
      },
    };
  }

  if (method === "sap.taskClose.prepare" && isPlainRecord(outcome.data)) {
    const data = outcome.data;
    const wsId =
      (typeof params.workspaceId === "string" ? params.workspaceId : undefined) ??
      caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, wsId);
    const issues = await resolveLinkedIssues(runtime, callerThreadId, ws?.path);
    const existingSuggested =
      typeof data.suggestedIssue === "string" && data.suggestedIssue.trim().length > 0
        ? data.suggestedIssue.trim()
        : typeof data.suggestedJiraKey === "string" && data.suggestedJiraKey.trim().length > 0
          ? data.suggestedJiraKey.trim()
          : undefined;
    const fallbackJiraKey = issues[0]?.displayKey;
    const resolvedSuggested = existingSuggested ?? fallbackJiraKey;
    return {
      ...outcome,
      data: {
        ...data,
        issues,
        ...(resolvedSuggested !== undefined
          ? { suggestedIssue: resolvedSuggested, suggestedJiraKey: resolvedSuggested }
          : {}),
      },
    };
  }

  if (method === "sap.bindTransport" || method === "sap.createTransport") {
    const data = isPlainRecord(outcome.data) ? outcome.data : {};
    const rawTrkorr =
      typeof data.number === "string"
        ? data.number
        : typeof data.trkorr === "string"
          ? data.trkorr
          : typeof params.number === "string"
            ? params.number
            : "";
    const trkorr = rawTrkorr.trim().toUpperCase();
    const transportText =
      typeof data.text === "string"
        ? data.text
        : typeof data.description === "string"
          ? data.description
          : typeof params.text === "string"
            ? params.text
            : "";
    const status: "D" | "R" | "unknown" =
      data.status === "R" ? "R" : data.status === "unknown" ? "unknown" : "D";
    const objectCount =
      typeof data.total === "number" && Number.isFinite(data.total)
        ? Math.max(0, Math.trunc(data.total))
        : typeof data.objectCount === "number" && Number.isFinite(data.objectCount)
          ? Math.max(0, Math.trunc(data.objectCount))
          : Array.isArray(data.objects)
            ? data.objects.length
            : 0;
    const wsId =
      (typeof params.workspaceId === "string" ? params.workspaceId : undefined) ??
      (typeof data.workspaceId === "string" ? data.workspaceId : undefined) ??
      caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, wsId);
    const resolvedWorkspaceId = ws?.id ?? wsId;
    if (resolvedWorkspaceId !== undefined && trkorr.length > 0) {
      await persistTransportMeta(runtime, resolvedWorkspaceId, trkorr, {
        description: transportText,
        status,
        objectCount,
      });
    }
    if (
      runtime.host.linkTransportJiraIssue !== undefined &&
      trkorr.length > 0 &&
      transportText.trim().length > 0
    ) {
      await Effect.runPromise(
        runtime.host.linkTransportJiraIssue({
          ...(callerThreadId === undefined ? {} : { threadId: callerThreadId as ThreadId }),
          ...(ws?.projectId === undefined ? {} : { projectId: ws.projectId as ProjectId }),
          ...(ws?.path === undefined ? {} : { worktreePath: ws.path }),
          transportNumber: trkorr,
          transportText,
        }),
      ).catch(() => null);
    }
    return outcome;
  }

  return outcome;
};

const rpcRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("POST", `${SAP_ADE_RPC_PREFIX}:method`, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const params = yield* HttpRouter.params;
      const method = params["method"] ?? "";

      const auth = yield* authenticate(host, request);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.jsonUnsafe(unauthorized(), {
          status: 401,
          headers: { "cache-control": "no-store" },
        });
      }
      const client = auth.value;
      const canOperate = client.scopes.has(AuthOrchestrationOperateScope);
      const access = runtime.rpcPolicy.classify(method);
      if (access === "unknown") {
        return jsonResponse(
          {
            ok: false,
            code: "not_found",
            error: `Unknown SAP ADE RPC: ${method}`,
          } satisfies SapAdeRpcResponse,
          404,
        );
      }
      const isMutating = access === "operate";
      if (isMutating && !canOperate) {
        return HttpServerResponse.jsonUnsafe(insufficientScope(), {
          status: 403,
          headers: { "cache-control": "no-store" },
        });
      }

      const body = yield* readJsonBody(request);
      if (!body.ok) {
        return jsonResponse(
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
      }
      if (!isPlainRecord(body.value)) {
        return jsonResponse(
          {
            ok: false,
            code: "rpc_error",
            error: "The SAP ADE request body must be a JSON object.",
          } satisfies SapAdeRpcResponse,
          400,
        );
      }
      const parsed = body.value as SapAdeRpcRequest;
      const parsedParams = isPlainRecord(parsed.params) ? parsed.params : {};
      const fallbackContextWorkspaceId =
        method === "sap.context"
          ? (nonEmptyString(parsedParams.workspaceId) ?? nonEmptyString(parsedParams.workspaceRoot))
          : undefined;
      const fallbackContextThreadId =
        method === "sap.context" ? nonEmptyString(parsedParams.threadId) : undefined;
      const effectiveCallerWorkspaceId =
        nonEmptyString(parsed.caller?.workspaceId) ?? fallbackContextWorkspaceId;
      const effectiveCallerThreadId =
        nonEmptyString(parsed.caller?.threadId) ?? fallbackContextThreadId;

      const caller: RpcCaller = {
        surface: parsed.caller?.surface ?? "panel",
        ...(parsed.caller?.contributionId === undefined
          ? {}
          : { contributionId: parsed.caller.contributionId }),
        ...(effectiveCallerWorkspaceId === undefined
          ? {}
          : { workspaceId: effectiveCallerWorkspaceId }),
        ...(effectiveCallerThreadId === undefined ? {} : { threadId: effectiveCallerThreadId }),
      };

      const storeValue: SapAdeRpcCallerStoreValue = {
        sessionId: client.sessionId,
        canOperate,
        isMutating,
        caller: {
          ...(effectiveCallerWorkspaceId === undefined
            ? {}
            : { workspaceId: effectiveCallerWorkspaceId }),
          ...(effectiveCallerThreadId === undefined ? {} : { threadId: effectiveCallerThreadId }),
        },
      };

      const deferredEditorEvents: Array<DeferredEditorEvent> = [];
      const result = yield* Effect.promise((signal) =>
        deferredEditorEventsStore.run(deferredEditorEvents, () =>
          runWithSapAdeRpcCaller(storeValue, () =>
            invokeSapAdeRpc(
              runtime,
              method,
              parsed.params ?? {},
              caller,
              effectiveCallerThreadId,
              signal,
            ),
          ),
        ),
      );

      const isStateful = runtime.rpcPolicy.isStateful(method);
      const envelope = rpcEnvelope(isStateful, result);
      const statefulError =
        isStateful && isPlainRecord(result.data) && result.data.state === "error";
      if (envelope.ok && !statefulError) {
        for (const event of deferredEditorEvents) {
          publishTo(runtime.pubsub, event.topic, event.payload);
        }
      }

      return jsonResponse(envelope);
    }),
  );

const websocketRoute = <const Path extends `/${string}`>(
  runtime: SapAdeRuntime,
  path: Path,
  pingIntervalMs: number,
) =>
  HttpRouter.add("GET", path, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const auth = yield* host.authenticateWsUpgrade(request).pipe(Effect.option);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.empty({ status: 401 });
      }
      const canOperate = auth.value.scopes.has(AuthOrchestrationOperateScope);
      const subscribedWorkspaceId = (() => {
        try {
          const value = new URL(request.url, "http://localhost").searchParams
            .get("workspaceId")
            ?.trim();
          return value && value.length > 0 ? value : undefined;
        } catch {
          return undefined;
        }
      })();
      const socket = yield* request.upgrade;
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Owning the reader is what surfaces a client close and tears down the
          // PubSub subscription and ping fiber with it.
          const reader = yield* socket.reader;
          const writer = yield* socket.writer;
          const write = (frame: SapAdeWsServerFrame) => writer.write(JSON.stringify(frame));

          yield* write({ type: "ready", canOperate, timestamp: nowMs() });
          const events = Stream.runForEach(Stream.fromPubSub(runtime.pubsub), (event) => {
            if (
              subscribedWorkspaceId !== undefined &&
              typeof event.payload.workspaceId === "string" &&
              event.payload.workspaceId.length > 0 &&
              event.payload.workspaceId !== subscribedWorkspaceId
            ) {
              return Effect.void;
            }
            return write({
              type: "event",
              topic: event.topic,
              payload: event.payload,
              timestamp: event.timestamp,
            });
          });
          const ping = Effect.forever(
            Effect.sleep(`${pingIntervalMs} millis`).pipe(
              Effect.andThen(Effect.suspend(() => write({ type: "ping", timestamp: nowMs() }))),
            ),
          );
          const read = Effect.forever(reader.pull);
          yield* Effect.raceFirst(events, Effect.raceFirst(ping, read)).pipe(Effect.ignore);
        }),
      );
      return HttpServerResponse.empty();
    }),
  );

interface SapAdeMcpIdentity {
  readonly worktreeRoot: string;
  readonly threadId?: string | undefined;
  readonly roleProfile?: SapAdeMcpRoleProfile | undefined;
}

type SapAdeMcpIdentityOutcome =
  | { readonly kind: "ok"; readonly identity: SapAdeMcpIdentity }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "forbidden" };

const resolveMcpIdentity = Effect.fn("SapAde.resolveMcpIdentity")(function* (
  runtime: SapAdeRuntime,
  host: SapAdeHostServicesShape,
  request: HttpServerRequest.HttpServerRequest,
  bearer: string,
): Effect.fn.Return<SapAdeMcpIdentityOutcome> {
  if (tokensMatch(bearer, runtime.bridgeToken)) {
    const rawRoot = request.headers["x-sap-ade-worktree-root"];
    if (typeof rawRoot !== "string" || rawRoot.length === 0) return { kind: "forbidden" };
    const root = canonicalWorkspacePath(rawRoot);
    if (defaultIsWslUncPath(root)) return { kind: "forbidden" };
    const { workspaces, truncated } = yield* Effect.promise(() =>
      runtime.workspace.listWorkspaces(),
    );
    if (truncated || !workspaces.some((workspace) => workspace.path === root)) {
      return { kind: "forbidden" };
    }
    const threadHeader = request.headers["x-sap-ade-thread-id"];
    return {
      kind: "ok",
      identity: {
        worktreeRoot: root,
        ...(typeof threadHeader === "string" && threadHeader.length > 0
          ? { threadId: threadHeader }
          : {}),
      },
    };
  }

  const scope = yield* host.resolveMcpSessionToken(bearer).pipe(Effect.option);
  if (Option.isNone(scope) || scope.value === null) return { kind: "unauthenticated" };
  const thread = yield* host.findThread(scope.value.threadId).pipe(Effect.option);
  if (Option.isNone(thread) || thread.value === null) return { kind: "forbidden" };
  const threadRecord = thread.value;
  if (threadRecord.deletedAt !== null || threadRecord.archivedAt !== null) {
    return { kind: "forbidden" };
  }
  const project = (yield* host.listProjects()).find(
    (candidate) => candidate.id === threadRecord.projectId,
  );
  if (project === undefined || project.deletedAt !== null) return { kind: "forbidden" };
  const root = canonicalWorkspacePath(threadRecord.worktreePath ?? project.workspaceRoot);
  if (defaultIsWslUncPath(root)) return { kind: "forbidden" };
  return { kind: "ok", identity: { worktreeRoot: root, threadId: threadRecord.id } };
});

interface SapAdeJsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: unknown;
}

const jsonRpcResult = (id: string | number | null | undefined, result: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});

const jsonRpcError = (id: string | number | null | undefined, code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const mcpResultContent = (value: unknown, isError = false): Record<string, unknown> => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  if (isError) return { content: [{ type: "text", text }], isError: true };
  const structured =
    text.length > MCP_STRUCTURED_CONTENT_MAX
      ? undefined
      : value !== null && typeof value === "object" && !Array.isArray(value)
        ? value
        : { data: value ?? null };
  return {
    content: [{ type: "text", text }],
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
};

const resolveMcpToolCatalog = async (
  core: SapAdeCoreInstance,
  scope: unknown,
  roleProfile: SapAdeMcpRoleProfile,
): Promise<ReadonlyArray<{ readonly name: string }>> => {
  if (core.agentMcp.listTools !== undefined) {
    const tools = await core.agentMcp.listTools(roleProfile === "full" ? scope : { roleProfile });
    if (tools.length > 0) return tools as ReadonlyArray<{ readonly name: string }>;
  }
  const vendorTools = await loadSapAdeAgentToolCatalog(roleProfile).catch(() => null);
  return vendorTools !== null && vendorTools.length > 0 ? vendorTools : SAP_ADE_AGENT_TOOLS;
};

const resolveRequestMcpRoleProfile = (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
): SapAdeMcpRoleProfile =>
  identity.roleProfile ??
  runtime.mcpRoleProfile ??
  runtime.settings?.values.mcpRoleProfile ??
  runtime.goMcpRoleProfile ??
  "full";

const dispatchMcp = async (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
  message: SapAdeJsonRpcMessage,
  cancellationSignal: AbortSignal,
): Promise<unknown> => {
  const isNotification = message.id === undefined;
  if (typeof message.method !== "string") {
    return isNotification ? null : jsonRpcError(message.id, -32600, "Invalid Request");
  }

  const activeProfile = resolveRequestMcpRoleProfile(runtime, identity);

  if (runtime.engine === "go" && runtime.goHost !== undefined) {
    if (message.method === "tools/call" && activeProfile !== "full") {
      const params = isPlainRecord(message.params) ? message.params : {};
      if (typeof params.name !== "string") {
        return isNotification
          ? null
          : jsonRpcError(message.id, -32602, "tools/call requires a tool name.");
      }
      if (!isSapAdeToolAllowedInCatalog(params.name, runtime.mcpTools ?? [], activeProfile)) {
        return isNotification
          ? null
          : jsonRpcError(
              message.id,
              -32602,
              `Tool "${params.name}" is not available in the "${activeProfile}" MCP profile.`,
            );
      }
    }
    const mcpIdentity: GoHostMcpIdentity = {
      worktreeRoot: identity.worktreeRoot,
      ...(identity.threadId === undefined ? {} : { threadId: identity.threadId }),
      ...(activeProfile === "full" ? {} : { roleProfile: activeProfile }),
    };
    const result = await runtime.goHost.mcpRequest(
      mcpIdentity,
      message as Record<string, unknown>,
      cancellationSignal,
    );
    if (result.response === null || result.response === undefined) {
      return null;
    }
    if (
      message.method === "tools/list" &&
      activeProfile !== "full" &&
      isPlainRecord(result.response) &&
      isPlainRecord(result.response.result) &&
      Array.isArray(result.response.result.tools)
    ) {
      const tools = result.response.result.tools.filter(
        (entry): entry is SapAdeAgentToolDefinition =>
          isPlainRecord(entry) && typeof entry.name === "string",
      );
      return {
        ...result.response,
        result: {
          ...result.response.result,
          tools: filterSapAdeAgentToolsForCatalog(tools, activeProfile),
        },
      };
    }
    return result.response;
  }

  if (isNotification) return null;

  const core = runtime.core;
  const settings = runtime.settings;
  if (core === undefined || settings === undefined) {
    return jsonRpcError(message.id, -32603, "SAP ADE runtime is not initialized.");
  }

  const scope = await core.agentMcp.open(
    identity.worktreeRoot,
    identity.threadId === undefined ? undefined : { threadId: identity.threadId },
  );
  const timeoutMs = await core.agentMcp.timeoutMs(scope);
  const signal =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? AbortSignal.any([cancellationSignal, AbortSignal.timeout(Math.floor(timeoutMs))])
      : cancellationSignal;
  const coreWithJsonRpc = core as SapAdeCoreInstance & {
    readonly agentMcp?: {
      readonly handleJsonRpc?: (
        scope: unknown,
        message: SapAdeJsonRpcMessage,
        signal: AbortSignal,
      ) => Promise<unknown>;
    };
  };
  if (coreWithJsonRpc.agentMcp?.handleJsonRpc !== undefined) {
    return coreWithJsonRpc.agentMcp.handleJsonRpc(scope, message, signal);
  }

  switch (message.method) {
    case "initialize": {
      const params = (message.params ?? {}) as { readonly protocolVersion?: unknown };
      return jsonRpcResult(message.id, {
        protocolVersion:
          typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "sap-ade", version: SAP_ADE_VERSION },
        instructions: SAP_ADE_MCP_INSTRUCTIONS,
      });
    }
    case "ping":
      return jsonRpcResult(message.id, {});
    case "tools/list": {
      const tools = await resolveMcpToolCatalog(core, scope, activeProfile);
      return jsonRpcResult(message.id, { tools: filterSapAdeAgentTools(tools, activeProfile) });
    }
    case "tools/call": {
      const params = (message.params ?? {}) as {
        readonly name?: unknown;
        readonly arguments?: unknown;
      };
      if (typeof params.name !== "string") {
        return jsonRpcError(message.id, -32602, "tools/call requires a tool name.");
      }
      if (activeProfile !== "full" && !isSapAdeToolAllowedInProfile(params.name, activeProfile)) {
        return jsonRpcError(
          message.id,
          -32602,
          `Tool "${params.name}" is not available in the "${activeProfile}" MCP profile.`,
        );
      }
      const input = isPlainRecord(params.arguments) ? params.arguments : {};
      try {
        const rawValue = await core.agentMcp.call(scope, params.name, input, signal);
        const thresholdBytes = resolveRuntimeSpillThreshold(
          runtime.mcpSpillThresholdBytes,
          settings.values.mcpSpillThresholdBytes,
          runtime.env,
        );
        // Spilling runs local git/filesystem I/O after the SAP tool already succeeded;
        // give it its own bounded timeout instead of sharing the spent tool-call deadline.
        const spillSignal = AbortSignal.any([
          cancellationSignal,
          AbortSignal.timeout(MCP_SPILL_TIMEOUT_MS),
        ]);
        const spilled = await spillSapAdeMcpPayload({
          worktreeRoot: identity.worktreeRoot,
          tool: params.name,
          input,
          value: rawValue,
          thresholdBytes,
          signal: spillSignal,
        });
        return jsonRpcResult(message.id, mcpResultContent(spilled.value));
      } catch (error) {
        const messageText = redactSapSecrets(
          error instanceof Error ? error.message : "SAP ADE MCP tool failed.",
        );
        return jsonRpcResult(message.id, mcpResultContent(messageText, true));
      }
    }
    default:
      return jsonRpcError(message.id, -32601, `Unsupported MCP method: ${message.method}`);
  }
};

const mcpRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("POST", SAP_ADE_MCP_PATH, (request) =>
    Effect.gen(function* () {
      if (request.headers.origin !== undefined) {
        return HttpServerResponse.empty({ status: 403 });
      }
      const bearer = readBearer(request);
      if (bearer === undefined) {
        return jsonResponse(
          { ok: false, code: "auth_invalid", error: "Authentication required." },
          401,
        );
      }
      const identity = yield* resolveMcpIdentity(runtime, runtime.host, request, bearer);
      if (identity.kind === "unauthenticated") {
        return jsonResponse(
          { ok: false, code: "auth_invalid", error: "Authentication required." },
          401,
        );
      }
      if (identity.kind === "forbidden") {
        return jsonResponse(
          {
            ok: false,
            code: "insufficient_scope",
            error: "The worktree is not registered for SAP ADE.",
          },
          403,
        );
      }

      const rawHeaderProfile = request.headers["x-sap-ade-mcp-profile"];
      const rawQueryProfile = (() => {
        try {
          return new URL(request.url, "http://localhost").searchParams.get("profile") ?? undefined;
        } catch {
          return undefined;
        }
      })();
      const rawSessionProfile =
        typeof rawHeaderProfile === "string" && rawHeaderProfile.trim().length > 0
          ? rawHeaderProfile
          : rawQueryProfile !== undefined && rawQueryProfile.trim().length > 0
            ? rawQueryProfile
            : undefined;
      let sessionProfile: SapAdeMcpRoleProfile | undefined;
      if (rawSessionProfile !== undefined) {
        const parsedProfile = parseSapAdeMcpRoleProfile(rawSessionProfile);
        if (parsedProfile === null) {
          return jsonResponse(
            {
              ok: false,
              code: "rpc_error",
              error: `Unsupported SAP ADE MCP role profile: ${rawSessionProfile}.`,
            },
            400,
          );
        }
        sessionProfile = parsedProfile;
      }

      const body = yield* readJsonBody(request);
      if (!body.ok) {
        return jsonResponse(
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
      }
      if (!isPlainRecord(body.value)) {
        return jsonResponse(
          { ok: false, code: "rpc_error", error: "The MCP request body must be a JSON object." },
          400,
        );
      }
      const message = body.value as SapAdeJsonRpcMessage;
      const effectiveIdentity: SapAdeMcpIdentity =
        sessionProfile === undefined
          ? identity.identity
          : { ...identity.identity, roleProfile: sessionProfile };
      const response = yield* Effect.promise(async (signal) => {
        try {
          return await dispatchMcp(runtime, effectiveIdentity, message, signal);
        } catch (error) {
          return jsonRpcError(
            message.id,
            -32603,
            redactSapSecrets(error instanceof Error ? error.message : "SAP ADE MCP call failed."),
          );
        }
      });
      if (response === null) return HttpServerResponse.empty({ status: 202 });
      return jsonResponse(response);
    }),
  );

export const makeSapAdeHttpLayer = (
  factory: SapAdeCoreFactory = createSapAdeCore,
  options: SapAdeHttpLayerOptions = {},
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const flags = yield* FeatureFlags.FeatureFlags;
      if (!isSapAdeEnabled(flags)) return Layer.empty as Layer.Layer<never>;
      const pingIntervalMs = options.wsPingIntervalMs ?? SAP_ADE_WS_PING_INTERVAL_MS;
      const runtime = yield* makeRuntime(factory, options);
      return Layer.mergeAll(
        healthRoute(runtime),
        rpcRoute(runtime),
        websocketRoute(runtime, SAP_ADE_WS_PATH, pingIntervalMs),
        websocketRoute(runtime, SAP_ADE_API_WS_PATH, pingIntervalMs),
        mcpRoute(runtime),
      );
    }),
  );

export const layer = makeSapAdeHttpLayer();

export type SapAdeClient = SapAdeAuthenticatedClient;
