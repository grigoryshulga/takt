// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import type { SapAdeAgentToolDefinition, SapAdeMcpRoleProfile } from "@sap-ade/core";
import { resolveSapAdeSpillThresholdBytes } from "@sap-ade/core";
import type {
  CoreFailure,
  RpcCaller,
  SapJobsListResult,
  SapPrGetResult,
  SapPrListResult,
  SapPullRequest,
  SecretStorePort,
  StatusBarItemUpdate,
} from "@sap-ade/core/ports";
import {
  sapPrRecovery,
  summarizeSapPrStatus,
  type SapPrStatusBinding,
  type SapPrStatusError,
} from "./sapPrStatus.ts";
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
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  cleanupAntigravitySapAdeMcpPlugins,
  syncAntigravitySapAdeMcpPlugins,
} from "./antigravityPluginMaterializer.ts";
import { enrichSapBindingsSummaryFromLocalDb } from "./bindingsSummary.ts";
import { buildSapDiagnosticsReport, readDiagnosticsAuditTail } from "./diagnosticsReport.ts";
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
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
  type SapAdeMcpBridgeDescriptor,
} from "./mcpSeam.ts";
import {
  SAP_ADE_AGENT_TOOLS,
  filterSapAdeAgentToolsForCatalog,
  isSapAdeForbiddenAgentTool,
  isSapAdeToolAllowedInCatalog,
  parseSapAdeMcpRoleProfile,
  resolveSapAdeMcpRoleProfile,
} from "./mcpToolCatalog.ts";
import {
  createSapAdeGoHostClient,
  GoHostJsonRpcError,
  type GoHostMcpIdentity,
  type SapAdeGoHostClient,
} from "./goHostClient.ts";
import { executeReadOnlyProfileRpc, isReadOnlyProfileOverrideMethod } from "./profileReadOnly.ts";
import {
  classifySapContextBinding,
  createSapAdeProjectSettingsStore,
  type SapAdeProjectSettingsStore,
} from "./projectSettings.ts";
import { materializeTaktWorktreeSkills } from "./skillMaterializer.ts";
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
  type SapUiPreferences,
  type SapWorkflowSettings,
} from "./protocol.ts";
import {
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_REQUIRED_OPERATE_SCOPE,
  createDynamicSapAdeRpcPolicy,
  isAgentCallerSurface,
  isSapAdeHumanOnlyRpc,
  type SapAdeRpcPolicyResolver,
} from "./rpcPolicy.ts";
import {
  createSapPrBridge,
  createSapPrWorkspaceProfileResolver,
  registerActiveSapPrBridge,
} from "./prBridge.ts";
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  normalizeSapPrWritingStyle,
  resolveEffectiveSapPrWritingStyle,
  sanitizeSapPrWritingStyle,
} from "./prWritingStyle.ts";
import { resolveSapAdeSidecar, type SapAdeSidecarResolution } from "./sidecarPath.ts";
import {
  createSapAdeUiContextStore,
  enrichSapTaskContextMcpResponse,
  extractSapTaskContextPayload,
  reconcileUiContextWithTaskContext,
  sanitizeSapUiContextInput,
  type SapAdeUiContextStore,
} from "./uiContextStore.ts";
import { createSapAdeEditorHostPort, type SapAdeEditorHost } from "./ports/editorHost.ts";
import {
  createSapAdeEventBus,
  redactSapPayload,
  redactSapSecrets,
  type SapAdeEventBus,
} from "./ports/eventBus.ts";
import { createSapAdeSecretStore } from "./ports/secretStore.ts";
import { createSapAdeSettingsPort, type SapAdeSettingsPort } from "./ports/settingsJson.ts";
import {
  assertNoPlaintextSecrets,
  computeSapSyncDigest,
  createSapSyncBridge,
  extractSanitizedProfilesFromSettingsPayload,
  filterInternalProjectSettings,
  formatSyncError,
  isCoreSyncUnsupportedError,
  mergeCoreAndHostSyncImport,
  normalizeSapSyncGlobalSettings,
  normalizeSapSyncProfile,
  normalizeSapSyncProjectSetting,
  sanitizeSapSyncPolicies,
  sanitizeSapSyncSnapshot,
  type SapSyncExportParams,
  type SapSyncImportParams,
  type SapSyncProfile,
  type SapSyncProjectSetting,
  type SapSyncSnapshot,
} from "./sapSyncBridge.ts";
import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  defaultIsWslUncPath,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
  type SapAdeRpcCallerStoreValue,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import type { SapAdeRpcOutcome } from "./ports/uiBridge.ts";
import { createSapTransportTrackerBridge } from "./transportTrackerBridge.ts";

export const SAP_ADE_VERSION = "0.8.0";

const decodeJsonBody = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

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
  /** Tests use a short interval; production keeps the 25 second keepalive. */
  readonly wsPingIntervalMs?: number;
  /** Optional default MCP tool role profile (`full`, `read-only`, `abap-author`, `cts-ops`). */
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  /** Optional MCP context-spilling threshold in bytes (`0` or `false` disables spilling). */
  readonly mcpSpillThresholdBytes?: number | boolean | null | undefined;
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

type AutoAttachOutcome = "attached" | "already_bound" | "skipped";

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

const isSapAdeEnabled = (flags: FeatureFlags.FeatureFlagValues): boolean =>
  (flags as FeatureFlags.FeatureFlagValues & { readonly sapAde?: boolean }).sapAde === true;

// oxlint-disable-next-line effecttsgo/global-date -- WebSocket event and ping frames carry wall-clock timestamps by contract.
const nowMs = (): number => Date.now();

const chmodQuietly = (path: string, mode: number): void => {
  try {
    NodeFS.chmodSync(path, mode);
  } catch {
    // The write mode already applied on a fresh file.
  }
};

const readExplicitAgentMcpSetting = (sapDirectory: string): boolean | undefined => {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(sapDirectory, "settings.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) && typeof parsed.agentMcp === "boolean"
      ? parsed.agentMcp
      : undefined;
  } catch {
    return undefined;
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

const resolveRuntimeSpillThreshold = (
  override: number | boolean | null | undefined,
  defaultValue: number,
  env: Readonly<Record<string, string | undefined>>,
): number => {
  if (override !== undefined) return resolveSapAdeSpillThresholdBytes(override, {});
  if (
    typeof env.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES === "string" &&
    env.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES.trim().length > 0
  ) {
    return resolveSapAdeSpillThresholdBytes(undefined, env);
  }
  return resolveSapAdeSpillThresholdBytes(defaultValue, {});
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
  if (params.workflow !== undefined && !isPlainRecord(params.workflow)) {
    return { error: "Укажите корректные настройки автоматизации (workflow)." };
  }
  if (params.ui !== undefined && !isPlainRecord(params.ui)) {
    return { error: "Укажите корректные настройки интерфейса (ui)." };
  }
  let normalizedPrWritingStyle: ReturnType<typeof normalizeSapPrWritingStyle> | undefined;
  if (params.prWritingStyle !== undefined) {
    try {
      normalizedPrWritingStyle = normalizeSapPrWritingStyle(params.prWritingStyle);
    } catch (error) {
      return {
        error: redactSapSecrets(
          error instanceof Error ? error.message : "Укажите корректные настройки стиля SAP PR.",
        ),
      };
    }
  }
  const hasWorkflowOrUiUpdate =
    params.workflow !== undefined ||
    params.ui !== undefined ||
    normalizedPrWritingStyle !== undefined;
  if (params.isSapRepository !== undefined && typeof params.isSapRepository !== "boolean") {
    return { error: "Укажите корректное значение флага SAP-репозитория (isSapRepository)." };
  }
  if (!hasWorkflowOrUiUpdate && typeof params.isSapRepository !== "boolean") {
    return { error: "Укажите корректное значение флага SAP-репозитория (isSapRepository)." };
  }
  if (params.autoAttachWorktrees !== undefined && typeof params.autoAttachWorktrees !== "boolean") {
    return { error: "Укажите корректное значение автопривязки worktree (autoAttachWorktrees)." };
  }
  if (!hasWorkflowOrUiUpdate && typeof params.autoAttachWorktrees !== "boolean") {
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
  const existing = hasWorkflowOrUiUpdate ? runtime.projectSettings.get(identity) : null;
  try {
    const saved = runtime.projectSettings.set({
      ...identity,
      isSapRepository:
        typeof params.isSapRepository === "boolean"
          ? params.isSapRepository
          : (existing?.isSapRepository ?? false),
      defaultProfileId:
        params.defaultProfileId === undefined
          ? (existing?.defaultProfileId ?? null)
          : typeof params.defaultProfileId === "string"
            ? params.defaultProfileId.trim() || null
            : null,
      autoAttachWorktrees:
        typeof params.autoAttachWorktrees === "boolean"
          ? params.autoAttachWorktrees
          : (existing?.autoAttachWorktrees ?? false),
      ...(params.workflow === undefined
        ? {}
        : { workflow: params.workflow as Partial<SapWorkflowSettings> }),
      ...(params.ui === undefined ? {} : { ui: params.ui as Partial<SapUiPreferences> }),
      ...(normalizedPrWritingStyle === undefined
        ? {}
        : { prWritingStyle: normalizedPrWritingStyle }),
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

const coreManifestSupportsMethod = (runtime: SapAdeRuntime, method: string): boolean =>
  runtime.goHost.rpcManifest.some((entry) => entry.method === method);

const buildRuntimeSyncBridge = (runtime: SapAdeRuntime, caller: RpcCaller, signal: AbortSignal) => {
  const sapDirectory = NodePath.join(runtime.host.stateDir, "sap-ade");
  return createSapSyncBridge({
    settings: runtime.settings,
    projectSettings: runtime.projectSettings,
    secrets: runtime.secrets,
    syncStatePath: NodePath.join(sapDirectory, "sync-state.json"),
    onLog: (message, meta) => {
      runtime.events.log(message, { level: "info", ...meta });
    },
    profiles: {
      loadState: async () => {
        const response = await runtime.goHost.rpcCall("sap.settings", {}, caller, signal);
        if (!response.ok) {
          throw new Error(redactSapSecrets(response.error));
        }
        return extractSanitizedProfilesFromSettingsPayload(response.data);
      },
      saveProfile: async (profile, revision) => {
        const response = await runtime.goHost.rpcCall(
          "sap.settingsSaveProfile",
          {
            revision,
            verify: false,
            profile: {
              id: profile.id,
              label: profile.label,
              system: profile.system,
              client: profile.client,
              baseUrl: profile.baseUrl,
              defaultEnv: profile.defaultEnv,
              ...(profile.allowedNamespaces !== undefined
                ? { allowedNamespaces: profile.allowedNamespaces }
                : {}),
              git: profile.git,
              ...(profile.readOnly !== undefined ? { readOnly: profile.readOnly } : {}),
              ...(profile.allowWrites !== undefined ? { allowWrites: profile.allowWrites } : {}),
              ...(profile.architecturePath !== undefined
                ? { architecturePath: profile.architecturePath }
                : {}),
              ...(profile.atcGateMode !== undefined ? { atcGateMode: profile.atcGateMode } : {}),
              ...(profile.atcGateThreshold !== undefined
                ? { atcGateThreshold: profile.atcGateThreshold }
                : {}),
              ...(profile.atcGateAction !== undefined
                ? { atcGateAction: profile.atcGateAction }
                : {}),
              ...(profile.defaultCheckVariant !== undefined
                ? { defaultCheckVariant: profile.defaultCheckVariant }
                : {}),
            },
          },
          caller,
          signal,
        );
        if (!response.ok) {
          throw new Error(redactSapSecrets(response.error));
        }
        const nextRev =
          isPlainRecord(response.data) && typeof response.data.revision === "number"
            ? response.data.revision
            : undefined;
        return nextRev !== undefined ? { revision: nextRev } : undefined;
      },
      saveEnvironment: async (profileId, env, environment, revision) => {
        const response = await runtime.goHost.rpcCall(
          "sap.settingsSaveEnvironment",
          {
            revision,
            profileId,
            env,
            verify: false,
            environment: {
              system: environment.system,
              client: environment.client,
              baseUrl: environment.baseUrl,
              enabled: environment.enabled,
              ...(environment.capabilities !== undefined
                ? { capabilities: environment.capabilities }
                : {}),
            },
          },
          caller,
          signal,
        );
        if (!response.ok) {
          throw new Error(redactSapSecrets(response.error));
        }
        const nextRev =
          isPlainRecord(response.data) && typeof response.data.revision === "number"
            ? response.data.revision
            : undefined;
        return nextRev !== undefined ? { revision: nextRev } : undefined;
      },
      saveGlobalAdapter: async (input) => {
        let nextRevision: number | undefined;
        let workingRevision = input.revision;
        if (input.agentMcp !== undefined) {
          await runtime.goHost
            .rpcCall("sap.settingsSetAgentMcp", { enabled: input.agentMcp }, caller, signal)
            .catch(() => null);
        }
        if (input.timeoutSeconds !== undefined) {
          const res = await runtime.goHost
            .rpcCall(
              "sap.settingsSetAdapter",
              { revision: workingRevision, timeoutSeconds: input.timeoutSeconds },
              caller,
              signal,
            )
            .catch(() => null);
          if (res?.ok && isPlainRecord(res.data) && typeof res.data.revision === "number") {
            workingRevision = res.data.revision;
            nextRevision = res.data.revision;
          }
        }
        if (input.defaultGit !== undefined && input.defaultGit !== null) {
          const res = await runtime.goHost
            .rpcCall(
              "sap.settingsSetDefault",
              { revision: workingRevision, git: input.defaultGit },
              caller,
              signal,
            )
            .catch(() => null);
          if (res?.ok && isPlainRecord(res.data) && typeof res.data.revision === "number") {
            workingRevision = res.data.revision;
            nextRevision = res.data.revision;
          }
        }
        if (input.bugReporting !== undefined) {
          const res = await runtime.goHost
            .rpcCall(
              "sap.settingsSetBugReporting",
              {
                revision: workingRevision,
                mode: input.bugReporting.mode,
                ...(input.bugReporting.gitlabHost !== undefined
                  ? { gitlabHost: input.bugReporting.gitlabHost }
                  : {}),
                ...(input.bugReporting.gitlabProject !== undefined
                  ? { gitlabProject: input.bugReporting.gitlabProject }
                  : {}),
                ...(input.bugReporting.endpointUrl !== undefined
                  ? { endpointUrl: input.bugReporting.endpointUrl }
                  : {}),
              },
              caller,
              signal,
            )
            .catch(() => null);
          if (res?.ok && isPlainRecord(res.data) && typeof res.data.revision === "number") {
            workingRevision = res.data.revision;
            nextRevision = res.data.revision;
          }
        }
        if (input.prWritingStyle !== undefined) {
          const res = await runtime.goHost
            .rpcCall(
              "sap.settingsSetPrWritingStyle",
              {
                revision: workingRevision,
                mode: input.prWritingStyle.mode,
                customInstructions: input.prWritingStyle.customInstructions,
              },
              caller,
              signal,
            )
            .catch(() => null);
          if (res?.ok && isPlainRecord(res.data) && typeof res.data.revision === "number") {
            workingRevision = res.data.revision;
            nextRevision = res.data.revision;
          }
        }
        return nextRevision !== undefined ? { revision: nextRevision } : undefined;
      },
    },
  });
};

const handleSyncExportSnapshot = async (
  runtime: SapAdeRuntime,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<SapAdeRpcExecutionOutcome> => {
  const params = isPlainRecord(rawParams) ? (rawParams as SapSyncExportParams) : {};
  const bridge = buildRuntimeSyncBridge(runtime, caller, signal);
  try {
    if (coreManifestSupportsMethod(runtime, "sap.sync.exportSnapshot")) {
      const coreOutcome = await executeCoreRpc(
        runtime,
        "sap.sync.exportSnapshot",
        params,
        caller,
        signal,
      );
      if (coreOutcome.error === undefined && isPlainRecord(coreOutcome.data)) {
        const coreSnapshot = isPlainRecord(coreOutcome.data.snapshot)
          ? (coreOutcome.data.snapshot as unknown as SapSyncSnapshot)
          : null;
        if (coreSnapshot !== null && coreSnapshot.schemaVersion === 1) {
          const hostExport = await bridge.exportSnapshot(params);
          const mergedSettings = normalizeSapSyncGlobalSettings({
            ...coreSnapshot.settings,
            agentMcp: hostExport.snapshot.settings.agentMcp,
            mcpRoleProfile: hostExport.snapshot.settings.mcpRoleProfile,
            mcpSpillThresholdBytes: hostExport.snapshot.settings.mcpSpillThresholdBytes,
          });
          const mergedProfiles = (Array.isArray(coreSnapshot.profiles) ? coreSnapshot.profiles : [])
            .map((entry) => normalizeSapSyncProfile(entry))
            .filter((entry): entry is SapSyncProfile => entry !== null)
            .toSorted((a, b) => a.id.localeCompare(b.id));
          const rawMergedProjects =
            params.includeProjectSettings === false
              ? []
              : hostExport.snapshot.projectSettings.length > 0
                ? hostExport.snapshot.projectSettings
                : Array.isArray(coreSnapshot.projectSettings)
                  ? coreSnapshot.projectSettings
                  : [];
          const mergedProjects = rawMergedProjects
            .map((entry) => normalizeSapSyncProjectSetting(entry))
            .filter((entry): entry is SapSyncProjectSetting => entry !== null)
            .toSorted((a, b) => a.projectId.localeCompare(b.projectId));
          const mergedPolicies =
            params.includePolicies === false
              ? undefined
              : sanitizeSapSyncPolicies(coreSnapshot.policies);
          const mergedBase = {
            schemaVersion: 1 as const,
            revision: Math.max(coreSnapshot.revision, hostExport.snapshot.revision),
            updatedAt: coreSnapshot.updatedAt || hostExport.snapshot.updatedAt,
            settings: mergedSettings,
            profiles: mergedProfiles,
            projectSettings: filterInternalProjectSettings(mergedProjects),
            ...(mergedPolicies !== undefined ? { policies: mergedPolicies } : {}),
          };
          const sanitizedBase = sanitizeSapSyncSnapshot({
            ...mergedBase,
            digest: "",
          });
          const snapshot: SapSyncSnapshot = {
            ...sanitizedBase,
            digest: computeSapSyncDigest(sanitizedBase),
          };
          assertNoPlaintextSecrets(snapshot);
          return { data: { snapshot } };
        }
      } else if (
        coreOutcome.error !== undefined &&
        !isCoreSyncUnsupportedError(coreOutcome.error)
      ) {
        return coreOutcome;
      }
    }
    const result = await bridge.exportSnapshot(params);
    return { data: result };
  } catch (error) {
    return { error: formatSyncError(error, "Не удалось экспортировать снимок настроек SAP.") };
  }
};

const handleSyncImportSnapshot = async (
  runtime: SapAdeRuntime,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<SapAdeRpcExecutionOutcome> => {
  if (!isPlainRecord(rawParams) || !isPlainRecord(rawParams.snapshot)) {
    return { error: "Укажите снимок настроек SAP (snapshot) для импорта." };
  }
  const params = rawParams as unknown as SapSyncImportParams;
  const bridge = buildRuntimeSyncBridge(runtime, caller, signal);
  try {
    let result: Awaited<ReturnType<typeof bridge.importSnapshot>> | null = null;
    if (coreManifestSupportsMethod(runtime, "sap.sync.importSnapshot")) {
      const coreOutcome = await executeCoreRpc(
        runtime,
        "sap.sync.importSnapshot",
        params,
        caller,
        signal,
      );
      if (coreOutcome.error === undefined && isPlainRecord(coreOutcome.data)) {
        const coreResult = coreOutcome.data as unknown as Awaited<
          ReturnType<typeof bridge.importSnapshot>
        >;
        const sapDirectory = NodePath.join(runtime.host.stateDir, "sap-ade");
        result = await mergeCoreAndHostSyncImport(
          coreResult,
          {
            settings: runtime.settings,
            projectSettings: runtime.projectSettings,
            secrets: runtime.secrets,
            syncStatePath: NodePath.join(sapDirectory, "sync-state.json"),
            onLog: (message, meta) => {
              runtime.events.log(message, { level: "info", ...meta });
            },
          },
          params,
        );
      } else if (
        coreOutcome.error !== undefined &&
        !isCoreSyncUnsupportedError(coreOutcome.error)
      ) {
        return coreOutcome;
      }
    }

    if (result === null) {
      result = await bridge.importSnapshot(params);
    }

    if (!result.dryRun && result.changed) {
      const nextAgentMcp = result.snapshot.settings.agentMcp;
      setSapAdeMcpEnabled(nextAgentMcp);
      syncAntigravitySapAdeMcpPlugins({
        stateDir: runtime.host.stateDir,
        bridge: getActiveSapAdeMcpBridge(),
        enabled: nextAgentMcp,
      });
      publishTo(runtime.pubsub, "sap.settings.changed", {
        key: "sync",
        revision: result.revisionAfter,
        agentMcp: nextAgentMcp,
        mcpRoleProfile: result.snapshot.settings.mcpRoleProfile,
      });
    }

    return { data: result };
  } catch (error) {
    return { error: formatSyncError(error, "Не удалось импортировать снимок настроек SAP.") };
  }
};

interface AutoAttachWorktreeDeps {
  readonly goHost: SapAdeGoHostClient;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly logWarning: (message: string, meta?: Record<string, unknown>) => void;
  readonly inFlight: Map<string, Promise<AutoAttachOutcome>>;
}

const AUTO_ATTACH_PROJECTION_RETRY_DELAYS_MS = [25, 50, 100, 200] as const;

const sleepMs = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- Bounded backoff waits for ProjectionStore catch-up outside Effect services.
    setTimeout(resolve, ms);
  });

const buildAutoAttachDeps = (runtime: SapAdeRuntime): AutoAttachWorktreeDeps => ({
  goHost: runtime.goHost,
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
): Promise<AutoAttachOutcome> => {
  if (defaultIsWslUncPath(event.worktreePath)) return Promise.resolve("skipped");
  const canonicalPath = canonicalWorkspacePath(event.worktreePath);
  const effectiveWorkspaceId = event.workspaceId || workspaceIdForPath(canonicalPath);
  const existingTask = deps.inFlight.get(effectiveWorkspaceId);
  if (existingTask !== undefined) return existingTask;

  const task = (async (): Promise<AutoAttachOutcome> => {
    try {
      if (deps.projectSettings.isWorktreeDetached(effectiveWorkspaceId, canonicalPath)) {
        return "skipped";
      }

      if (event.threadId !== undefined) {
        const directThread = await Effect.runPromise(
          deps.host.findThread(event.threadId as ThreadId).pipe(Effect.orElseSucceed(() => null)),
        );
        if (
          directThread !== null &&
          (directThread.deletedAt !== null || directThread.archivedAt !== null)
        ) {
          return "skipped";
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
        return "skipped";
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
          return "skipped";
        }
      }

      const resolvedWorkspaceId = ws.id;
      const resolvedWorktreePath =
        ws.path !== undefined ? canonicalWorkspacePath(ws.path) : canonicalPath;
      if (deps.projectSettings.isWorktreeDetached(resolvedWorkspaceId, resolvedWorktreePath)) {
        return "skipped";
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
        return "skipped";
      }

      const profileId = projectConfig.defaultProfileId;
      const caller: RpcCaller = {
        surface: "panel",
        contributionId: "sap",
        workspaceId: resolvedWorkspaceId,
        ...(resolvedThreadId === undefined ? {} : { threadId: resolvedThreadId }),
      };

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
          deps.goHost.rpcCall(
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
        return "skipped";
      }
      const status = classifySapContextBinding(contextResponse.data);
      if (status === "bound") {
        await materializeTaktWorktreeSkills(resolvedWorktreePath).catch((error) => {
          deps.logWarning("SAP ADE skill materialization failed for bound worktree.", {
            workspaceId: resolvedWorkspaceId,
            profileId,
            reason: redactSapSecrets(error instanceof Error ? error.message : String(error)),
          });
        });
        return "already_bound";
      }
      if (status === "detached") {
        return "skipped";
      }
      if (deps.projectSettings.isWorktreeDetached(resolvedWorkspaceId, resolvedWorktreePath)) {
        return "skipped";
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
          deps.goHost.rpcCall(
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
        return "skipped";
      }

      await materializeTaktWorktreeSkills(resolvedWorktreePath).catch((error) => {
        deps.logWarning("SAP ADE auto-attach could not materialize takt-worktree skill.", {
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
      return "attached";
    } catch (error) {
      deps.logWarning("SAP ADE auto-attach failed unexpectedly.", {
        workspaceId: effectiveWorkspaceId,
        reason: redactSapSecrets(error instanceof Error ? error.message : String(error)),
      });
      return "skipped";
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
  options: SapAdeHttpLayerOptions = {},
) {
  const host = yield* SapAdeHostServices;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const executablePath = yield* HostProcess.ExecutablePath;
  const env = yield* HostProcess.Environment;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const effectContext = yield* Effect.context<never>();

  const engine = resolveSapAdeEngineMode(env);
  const sapDirectory = NodePath.join(host.stateDir, "sap-ade");
  NodeFS.mkdirSync(sapDirectory, { recursive: true, mode: 0o700 });

  const pubsub = yield* PubSub.unbounded<SapAdePushEvent>();
  const secrets = makeSecretStore(host);
  const events = createSapAdeEventBus({
    log: (message, meta) => {
      Effect.runForkWith(effectContext)(Effect.logInfo(message, meta));
    },
  });

  const rawEngine = env.SAP_ADE_ENGINE?.trim().toLowerCase();
  if (rawEngine !== undefined && rawEngine.length > 0 && rawEngine !== "go") {
    const message =
      rawEngine === "js"
        ? "SAP_ADE_ENGINE=js is no longer supported (JS core was removed in v0.8.0); running on the Go engine (sap-ade-sidecar)."
        : `Unsupported SAP_ADE_ENGINE="${env.SAP_ADE_ENGINE ?? ""}"; SAP ADE runs exclusively on the Go engine (sap-ade-sidecar).`;
    events.log(message, { level: "warn", configuredEngine: env.SAP_ADE_ENGINE });
    yield* Effect.logWarning(message, { configuredEngine: env.SAP_ADE_ENGINE });
  }

  const topicListeners = new Set<
    (topic: SapAdePushTopic, payload: Record<string, unknown>) => void
  >();
  let topicListenersDisposed = false;
  const subscribeTopic = (
    listener: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void,
  ): (() => void) => {
    if (topicListenersDisposed) return () => {};
    topicListeners.add(listener);
    return () => {
      topicListeners.delete(listener);
    };
  };
  const publish = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    publishTo(pubsub, topic, payload);
    if (topicListenersDisposed) return;
    for (const listener of topicListeners) {
      try {
        listener(topic, payload);
      } catch {
        // Isolate subscriber errors so push fan-out stays resilient.
      }
    }
  };
  const publishEditorEvent = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    const deferred = deferredEditorEventsStore.getStore();
    if (deferred !== undefined && topic === "sap.view.opened") {
      deferred.push({ topic, payload });
      return;
    }
    publish(topic, payload);
  };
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

  let goMcpRoleProfile: SapAdeMcpRoleProfile | undefined;
  let refreshGoMcpBridge: (() => void) | undefined;

  const syncAntigravityPlugins = (enabled: boolean): void => {
    syncAntigravitySapAdeMcpPlugins({
      stateDir: host.stateDir,
      bridge: getActiveSapAdeMcpBridge(),
      enabled,
    });
  };

  const sidecar: SapAdeSidecarResolution =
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
      new Error("SAP ADE requires sap-ade-sidecar, but no executable was found."),
    );
  }

  const initialSpillThresholdBytes = resolveRuntimeSpillThreshold(
    options.mcpSpillThresholdBytes,
    8192,
    env,
  );
  const goHostOverride = options.goHost;
  const resolvedExecutable = sidecar.executable;

  const goHost = yield* Effect.acquireRelease(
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
              syncAntigravityPlugins(payload.agentMcp);
            }
            const nextProfile = parseSapAdeMcpRoleProfile(payload.mcpRoleProfile);
            if (nextProfile !== null && nextProfile !== goMcpRoleProfile) {
              goMcpRoleProfile = nextProfile;
              refreshGoMcpBridge?.();
            }
          }
          publish(topic as SapAdePushTopic, redactSapPayload(payload));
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

  const initialGoSettings = yield* Effect.promise(() =>
    goHost.settingsGetAll().catch(() => ({}) as Record<string, unknown>),
  );
  // Go sidecar defaults agentMcp to false when unset on disk; T3 Code enables it unless explicitly disabled.
  setSapAdeMcpEnabled(readExplicitAgentMcpSetting(sapDirectory) ?? true);
  goMcpRoleProfile = parseSapAdeMcpRoleProfile(initialGoSettings.mcpRoleProfile) ?? "full";
  const rpcPolicy = createDynamicSapAdeRpcPolicy(
    goHost.rpcManifest,
    SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  );
  const mcpTools = goHost.mcpTools;

  const settings = createSapAdeSettingsPort({
    settingsPath: NodePath.join(sapDirectory, "settings.json"),
  });
  const uiContext = createSapAdeUiContextStore();
  const autoAttachInFlight = new Map<string, Promise<AutoAttachOutcome>>();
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
        goHost.notifyWorkspaceChanged(workspaceId === undefined ? {} : { workspaceId });
        if (worktreePath !== undefined && workspaceId !== undefined) {
          void autoAttachNewWorktree(
            {
              goHost,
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
        return;
      }
      if (workspaceId !== undefined || worktreePath !== undefined) {
        projectSettings.clearWorktreeDetached(workspaceId ?? "", worktreePath);
      }
      if (workspaceId !== undefined) {
        editor.clearWorkspace(workspaceId);
        uiContext.clearWorkspace(workspaceId);
      }
      const removed: { workspaceId?: string; workspaceListId?: string } = {};
      if (workspaceId !== undefined) removed.workspaceId = workspaceId;
      if (event.threadId !== undefined) removed.workspaceListId = event.threadId;
      workspace.emitWorkspaceRemoved(removed);
      goHost.notifyWorkspaceRemoved(removed);
    })
    .pipe(Effect.forkScoped);

  const effectiveRoleProfile = (): SapAdeMcpRoleProfile =>
    configuredMcpRoleProfile ?? goMcpRoleProfile ?? "full";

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
  const transportTrackerBridge = createSapTransportTrackerBridge({
    goHost,
    projectSettings,
    workspace,
    host,
    getRoleProfile: effectiveRoleProfile,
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
      syncAntigravityPlugins(isSapAdeMcpEnabled());
      registerActiveSapTransportTrackerBridge(transportTrackerBridge);
      registerActiveSapPrBridge(prBridge);
      refreshGoMcpBridge = () => {
        registerActiveSapAdeMcpBridge(buildBridge());
        syncAntigravityPlugins(isSapAdeMcpEnabled());
      };
    }),
    () =>
      Effect.sync(() => {
        refreshGoMcpBridge = undefined;
        registerActiveSapAdeMcpBridge(undefined);
        registerActiveSapTransportTrackerBridge(null);
        registerActiveSapPrBridge(null);
        topicListenersDisposed = true;
        topicListeners.clear();
        cleanupAntigravitySapAdeMcpPlugins(host.stateDir);
      }),
  );

  const runtime: SapAdeRuntime = {
    engine,
    goHost,
    rpcPolicy,
    mcpTools,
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

const sanitizeCoreFailure = (value: unknown): CoreFailure | undefined => {
  if (!isPlainRecord(value)) return undefined;
  const code = typeof value.code === "string" && value.code.length > 0 ? value.code : undefined;
  const effect = value.effect;
  const retry = value.retry;
  if (
    code === undefined ||
    (effect !== "none" && effect !== "unknown" && effect !== "partial" && effect !== "confirmed") ||
    (retry !== "none" &&
      retry !== "safe" &&
      retry !== "after_reconcile" &&
      retry !== "after_user_action")
  ) {
    return undefined;
  }
  const phase = typeof value.phase === "string" && value.phase.length > 0 ? value.phase : undefined;
  const message = typeof value.message === "string" ? redactSapSecrets(value.message) : undefined;
  const details = isPlainRecord(value.details)
    ? (redactSapPayload(value.details) as Record<string, unknown>)
    : undefined;
  return {
    code,
    effect,
    retry,
    ...(phase === undefined ? {} : { phase }),
    ...(message === undefined ? {} : { message }),
    ...(details === undefined ? {} : { details }),
  };
};

type SapAdeRpcExecutionOutcome = SapAdeRpcOutcome & {
  readonly code?: string | undefined;
  readonly failure?: CoreFailure | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
};

const rpcEnvelope = (
  isStateful: boolean,
  outcome: SapAdeRpcExecutionOutcome,
): SapAdeRpcResponse => {
  if (outcome.error !== undefined) {
    const code =
      typeof outcome.code === "string" && outcome.code.length > 0 ? outcome.code : "rpc_error";
    const sanitizedFailure = sanitizeCoreFailure(outcome.failure);
    return {
      ok: false,
      code,
      error: redactSapSecrets(outcome.error),
      ...(outcome.reviewState === undefined ? {} : { reviewState: outcome.reviewState }),
      ...(sanitizedFailure === undefined ? {} : { failure: sanitizedFailure }),
      ...(outcome.details === undefined ? {} : { details: outcome.details }),
    };
  }
  if (isStateful && isPlainRecord(outcome.data)) {
    const state = outcome.data.state;
    if (state === "unknown" || state === "stale") {
      const message =
        nonEmptyString(outcome.data.diagnostic) ??
        nonEmptyString(outcome.data.message) ??
        "The SAP ADE operation outcome is uncertain.";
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

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>,
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      ...extraHeaders,
    },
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

interface MaterializableWorkspaceCandidate {
  readonly kind?: string | undefined;
  readonly hostId?: string | undefined;
}

export const isMaterializableWorkspace = (
  candidate: MaterializableWorkspaceCandidate | null | undefined,
): boolean =>
  candidate !== null &&
  candidate !== undefined &&
  (candidate.kind === "worktree" || candidate.kind === "repo") &&
  (candidate.hostId === undefined || candidate.hostId === "local");

export const isMaterializableSapContextWorkspace = (
  ws: MaterializableWorkspaceCandidate | null,
  workspaceData: Record<string, unknown> | null,
): boolean => {
  if (ws !== null) return isMaterializableWorkspace(ws);
  if (workspaceData === null) return false;
  if (workspaceData.hostId !== undefined && typeof workspaceData.hostId !== "string") {
    return false;
  }
  return isMaterializableWorkspace({
    kind: typeof workspaceData.kind === "string" ? workspaceData.kind : undefined,
    hostId: typeof workspaceData.hostId === "string" ? workspaceData.hostId : undefined,
  });
};

const resolveWorkspaceRef = async (
  runtime: SapAdeRuntime,
  workspaceId: string | undefined,
): Promise<{
  readonly id: string;
  readonly path?: string | undefined;
  readonly kind?: string | undefined;
  readonly hostId?: string | undefined;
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

const sanitizeAtcCheckParams = (rawParams: Record<string, unknown>): Record<string, unknown> => {
  const {
    trkorr: rawTrkorr,
    package: rawPackage,
    objectType: rawObjectType,
    objectName: rawObjectName,
    checkVariant: rawCheckVariant,
    profileId: rawProfileId,
    ...rest
  } = rawParams;
  const cleaned: Record<string, unknown> = { ...rest };
  const profileId = nonEmptyString(rawProfileId);
  if (profileId !== undefined) cleaned.profileId = profileId;
  const checkVariant = nonEmptyString(rawCheckVariant);
  if (checkVariant !== undefined) cleaned.checkVariant = checkVariant;

  const objectName = nonEmptyString(rawObjectName);
  const objectType = nonEmptyString(rawObjectType);
  const trkorr = nonEmptyString(rawTrkorr);
  const pkg = nonEmptyString(rawPackage);

  if (objectName !== undefined) {
    if (objectType !== undefined) cleaned.objectType = objectType;
    cleaned.objectName = objectName;
  } else if (trkorr !== undefined) {
    cleaned.trkorr = trkorr;
  } else if (pkg !== undefined) {
    cleaned.package = pkg;
  }
  return cleaned;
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
  if (method.startsWith("sap.binding.")) {
    const normalizedCaller: RpcCaller = {
      surface: caller.surface,
      ...(caller.contributionId === undefined ? {} : { contributionId: caller.contributionId }),
      ...(caller.workspaceId === undefined ? {} : { workspaceId: caller.workspaceId }),
      ...(caller.threadId === undefined ? {} : { threadId: caller.threadId }),
    };
    return { caller: normalizedCaller, params: rawParams };
  }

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

    // For read-only sap.context, a brand-new draft thread or a freshly created first worktree
    // may not yet exist in ProjectionStore when the SAP right panel mounts. Resolve against the
    // workspace catalog (or register an existing worktree directory under a known project) unless
    // a persisted active thread explicitly points elsewhere.
    const requestedCandidate =
      nonEmptyString(rawParams.workspaceId) ??
      nonEmptyString(rawParams.workspaceRoot) ??
      nonEmptyString(caller.workspaceId);
    if (requestedCandidate !== undefined) {
      let persistedThreadMismatch = false;
      if (caller.threadId !== undefined) {
        const persisted = await Effect.runPromise(
          runtime.host
            .findThread(caller.threadId as ThreadId)
            .pipe(Effect.orElseSucceed(() => null)),
        );
        if (persisted !== null && persisted.deletedAt === null && persisted.archivedAt === null) {
          const projects = await Effect.runPromise(
            runtime.host.listProjects().pipe(Effect.orElseSucceed(() => [])),
          );
          const ownerProject = projects.find(
            (candidate) => candidate.id === persisted.projectId && candidate.deletedAt === null,
          );
          if (ownerProject !== undefined) {
            const expectedPath = canonicalWorkspacePath(
              persisted.worktreePath ?? ownerProject.workspaceRoot,
            );
            const expectedId = workspaceIdForPath(expectedPath);
            if (
              requestedCandidate !== expectedId &&
              canonicalWorkspacePath(requestedCandidate) !== expectedPath
            ) {
              persistedThreadMismatch = true;
            }
          }
        }
      }

      if (!persistedThreadMismatch) {
        let matched = await resolveWorkspaceRef(runtime, requestedCandidate);
        if (matched === null && !requestedCandidate.startsWith("wt:")) {
          const canonicalCandidate = canonicalWorkspacePath(requestedCandidate);
          if (!defaultIsWslUncPath(canonicalCandidate) && NodeFS.existsSync(canonicalCandidate)) {
            const requestedProjectId = nonEmptyString(rawParams.projectId);
            const projects = await Effect.runPromise(
              runtime.host.listProjects().pipe(Effect.orElseSucceed(() => [])),
            );
            const ownerProject =
              requestedProjectId !== undefined
                ? projects.find(
                    (candidate) =>
                      candidate.id === requestedProjectId && candidate.deletedAt === null,
                  )
                : projects.find(
                    (candidate) =>
                      candidate.deletedAt === null &&
                      canonicalWorkspacePath(candidate.workspaceRoot) === canonicalCandidate,
                  );
            if (ownerProject !== undefined) {
              const ownerRoot = canonicalWorkspacePath(ownerProject.workspaceRoot);
              if (canonicalCandidate !== ownerRoot) {
                const candidateId = workspaceIdForPath(canonicalCandidate);
                runtime.workspace.registerPendingWorktree({
                  workspaceId: candidateId,
                  worktreePath: canonicalCandidate,
                  projectId: ownerProject.id,
                  name: NodePath.basename(canonicalCandidate) || ownerProject.title,
                });
                matched = await resolveWorkspaceRef(runtime, candidateId);
              }
            }
          }
        }

        if (matched !== null) {
          return {
            caller: { ...normalizedCaller, workspaceId: matched.id },
            params: { ...rawParams, workspaceId: matched.id },
          };
        }
      }
    }

    if ("workspaceId" in rawParams || "workspaceRoot" in rawParams) {
      const { workspaceId: _wid, workspaceRoot: _wroot, ...rest } = rawParams;
      return { caller: normalizedCaller, params: rest };
    }
    return { caller: normalizedCaller, params: rawParams };
  }

  const params = method === "sap.atc.check" ? sanitizeAtcCheckParams(rawParams) : rawParams;

  const rawWorkspaceId = nonEmptyString(params.workspaceId);
  if (rawWorkspaceId !== undefined && !rawWorkspaceId.startsWith("wt:")) {
    if (
      focused !== null &&
      canonicalWorkspacePath(rawWorkspaceId) === canonicalWorkspacePath(caller.workspaceId ?? "")
    ) {
      return {
        caller: normalizedCaller,
        params: { ...params, workspaceId: focused.workspaceId },
      };
    }
    const ws = await resolveWorkspaceRef(runtime, rawWorkspaceId);
    if (ws !== null && ws.id !== rawWorkspaceId) {
      return {
        caller: normalizedCaller,
        params: { ...params, workspaceId: ws.id },
      };
    }
  }

  return { caller: normalizedCaller, params };
};

const executeCoreRpc = async (
  runtime: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<SapAdeRpcExecutionOutcome> => {
  const params = isPlainRecord(rawParams) ? rawParams : {};

  if (
    isReadOnlyProfileOverrideMethod(method) &&
    typeof params.profileId === "string" &&
    params.profileId.trim().length > 0
  ) {
    try {
      const data = await executeReadOnlyProfileRpc(
        {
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

  const { caller: goCaller, params: goParams } = await normalizeGoRpcInput(
    runtime,
    method,
    rawParams,
    caller,
  );
  try {
    const response = await runtime.goHost.rpcCall(method, goParams, goCaller, signal);
    if (response.ok) {
      return {
        data:
          method === "sap.bindings.summary"
            ? await enrichSapBindingsSummaryFromLocalDb(
                response.data,
                NodePath.join(runtime.host.stateDir, "sap-ade"),
              )
            : response.data,
      };
    }
    const rawData = (response as { readonly data?: unknown }).data;
    const rawDetails = isPlainRecord(rawData)
      ? rawData
      : isPlainRecord(response.details)
        ? response.details
        : undefined;
    const sanitizedFailure = sanitizeCoreFailure(response.failure);
    return {
      error: redactSapSecrets(response.error),
      ...(typeof response.code === "string" && response.code.length > 0
        ? { code: response.code }
        : {}),
      ...(response.reviewState === undefined ? {} : { reviewState: response.reviewState }),
      ...(sanitizedFailure === undefined ? {} : { failure: sanitizedFailure }),
      ...(rawDetails === undefined ? {} : { details: redactSapPayload(rawDetails) }),
    };
  } catch (error) {
    return {
      error: redactSapSecrets(
        error instanceof Error ? error.message : "SAP ADE Go host request failed.",
      ),
    };
  }
};

const resolveScopeFromContextPayload = (data: unknown): string | undefined => {
  if (!isPlainRecord(data)) return undefined;
  const directProfile = isPlainRecord(data.profile) ? data.profile : null;
  const workspaceData = isPlainRecord(data.workspace) ? data.workspace : null;
  const nestedProfile =
    workspaceData !== null && isPlainRecord(workspaceData.profile) ? workspaceData.profile : null;
  const candidate =
    nonEmptyString(directProfile?.system) ??
    nonEmptyString(nestedProfile?.system) ??
    nonEmptyString(data.system) ??
    nonEmptyString(directProfile?.id) ??
    nonEmptyString(nestedProfile?.id);
  return candidate?.toLowerCase();
};

const resolveWorkspaceSapScope = async (
  runtime: SapAdeRuntime,
  workspaceId: string | undefined,
  worktreePath: string | undefined,
  threadId: string | undefined,
  hintData?: unknown,
): Promise<string | undefined> => {
  const fromHint = resolveScopeFromContextPayload(hintData);
  if (fromHint !== undefined) return fromHint;
  const effectiveWsId =
    workspaceId ??
    (worktreePath !== undefined
      ? workspaceIdForPath(canonicalWorkspacePath(worktreePath))
      : undefined);
  if (effectiveWsId !== undefined) {
    const contextCaller: RpcCaller = {
      surface: "panel",
      contributionId: "sap",
      workspaceId: effectiveWsId,
      ...(threadId === undefined ? {} : { threadId }),
    };
    const ctxRes = await runWithSapAdeRpcCaller(
      {
        sessionId: "sap-ade-issue-link",
        canOperate: false,
        isMutating: false,
        caller: {
          workspaceId: effectiveWsId,
          ...(threadId === undefined ? {} : { threadId }),
        },
      },
      () =>
        runtime.goHost
          .rpcCall(
            "sap.context",
            {
              workspaceId: effectiveWsId,
              ...(worktreePath === undefined
                ? {}
                : { worktreePath: canonicalWorkspacePath(worktreePath) }),
            },
            contextCaller,
          )
          .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" })),
    );
    if (ctxRes.ok) {
      const fromContext = resolveScopeFromContextPayload(ctxRes.data);
      if (fromContext !== undefined) return fromContext;
    }
  }
  if (worktreePath !== undefined) {
    const summaryRes = await runtime.goHost
      .rpcCall("sap.bindings.summary", {}, { surface: "panel", contributionId: "sap" })
      .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" }));
    if (summaryRes.ok && isPlainRecord(summaryRes.data)) {
      const canonical = canonicalWorkspacePath(worktreePath);
      const entry = summaryRes.data[canonical];
      if (isPlainRecord(entry)) {
        const fromSummary = nonEmptyString(entry.systemId) ?? nonEmptyString(entry.profileId);
        if (fromSummary !== undefined) return fromSummary.toLowerCase();
      }
    }
  }
  return undefined;
};

const linkBoundSapTransportIssue = async (
  runtime: SapAdeRuntime,
  input: {
    readonly threadId?: string | undefined;
    readonly projectId?: string | undefined;
    readonly worktreePath?: string | undefined;
    readonly workspaceId?: string | undefined;
    readonly scope?: string | undefined;
    readonly transportNumber: string;
    readonly transportText?: string | undefined;
    readonly hintData?: unknown;
  },
): Promise<void> => {
  if (runtime.host.linkSapTransportIssue === undefined) return;
  const trkorr = input.transportNumber.trim().toUpperCase();
  if (trkorr.length === 0 || trkorr.startsWith("$")) return;
  const resolvedScope =
    nonEmptyString(input.scope)?.toLowerCase() ??
    (await resolveWorkspaceSapScope(
      runtime,
      input.workspaceId,
      input.worktreePath,
      input.threadId,
      input.hintData,
    ));
  await Effect.runPromise(
    runtime.host.linkSapTransportIssue({
      ...(input.threadId === undefined ? {} : { threadId: input.threadId as ThreadId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId as ProjectId }),
      ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
      ...(resolvedScope === undefined ? {} : { scope: resolvedScope }),
      transportNumber: trkorr,
      ...(input.transportText === undefined ? {} : { transportText: input.transportText }),
      source: "manual",
    }),
  ).catch(() => null);
};

interface ExtractedTransportCandidate {
  readonly number: string;
  readonly text: string;
}

const extractOperationTransports = (
  data: Record<string, unknown>,
): ReadonlyArray<ExtractedTransportCandidate> => {
  const byNumber = new Map<string, string>();
  const add = (rawNumber: unknown, rawText?: unknown) => {
    if (typeof rawNumber !== "string") return;
    const normalized = rawNumber.trim().toUpperCase();
    if (normalized.length === 0 || normalized.startsWith("$")) return;
    if (!/^[A-Z0-9]{4,20}$/u.test(normalized)) return;
    const text = typeof rawText === "string" ? rawText.trim() : "";
    const existing = byNumber.get(normalized);
    if (existing === undefined || (existing.length === 0 && text.length > 0)) {
      byNumber.set(normalized, text);
    }
  };
  const inspect = (record: Record<string, unknown>) => {
    if (typeof record.createdTransport === "string") {
      add(record.createdTransport, record.text ?? record.description);
    } else if (isPlainRecord(record.createdTransport)) {
      add(
        record.createdTransport.number ??
          record.createdTransport.trkorr ??
          record.createdTransport.key,
        record.createdTransport.text ?? record.createdTransport.description,
      );
    }
    add(record.transport, record.text ?? record.description);
    add(record.trkorr, record.text ?? record.description);
    add(record.number, record.text ?? record.description);
    if (isPlainRecord(record.result)) inspect(record.result);
    if (isPlainRecord(record.summary)) inspect(record.summary);
    if (isPlainRecord(record.params)) {
      add(record.params.transport, record.params.text ?? record.params.description);
    }
    if (Array.isArray(record.steps)) {
      for (const step of record.steps) {
        if (!isPlainRecord(step)) continue;
        if (
          step.state === "error" ||
          step.state === "failed_preflight" ||
          step.state === "unattempted"
        ) {
          continue;
        }
        inspect(step);
      }
    }
  };
  inspect(data);
  return [...byNumber.entries()].map(([number, text]) => ({ number, text }));
};

const extractMcpBindTransportCandidate = (
  toolArgs: unknown,
  mcpResult: unknown,
): ExtractedTransportCandidate | null => {
  const argRecord = isPlainRecord(toolArgs) ? toolArgs : {};
  let parsedPayload: Record<string, unknown> | null = null;
  if (isPlainRecord(mcpResult)) {
    if (isPlainRecord(mcpResult.structuredContent)) {
      parsedPayload = mcpResult.structuredContent;
    } else if (Array.isArray(mcpResult.content)) {
      const first = mcpResult.content[0];
      if (isPlainRecord(first) && typeof first.text === "string") {
        try {
          const parsed: unknown = JSON.parse(first.text);
          if (isPlainRecord(parsed)) parsedPayload = parsed;
        } catch {
          // Plain-text MCP response; fall back to tool arguments below.
        }
      }
    }
  }
  const rawNumber =
    nonEmptyString(parsedPayload?.number) ??
    nonEmptyString(parsedPayload?.trkorr) ??
    nonEmptyString(parsedPayload?.transport) ??
    nonEmptyString(argRecord.number) ??
    nonEmptyString(argRecord.trkorr) ??
    nonEmptyString(argRecord.transport);
  if (rawNumber === undefined) return null;
  const text =
    nonEmptyString(parsedPayload?.text) ??
    nonEmptyString(parsedPayload?.description) ??
    nonEmptyString(argRecord.text) ??
    "";
  return { number: rawNumber.toUpperCase(), text };
};

const DIAGNOSTICS_SETTINGS_TIMEOUT_MS = 3_000;

const readPackageVersion = (filePath: string): string | undefined => {
  try {
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? nonEmptyString(parsed.version) : undefined;
  } catch {
    return undefined;
  }
};

const resolveHostAppVersion = (runtime: SapAdeRuntime): string => {
  const fromEnv =
    nonEmptyString(runtime.env.T3CODE_APP_VERSION) ??
    nonEmptyString(runtime.env.APP_VERSION) ??
    nonEmptyString(runtime.env.npm_package_version);
  if (fromEnv !== undefined) return fromEnv;

  const baseDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const candidates = [
    ...(runtime.host.resourcesPath
      ? [
          NodePath.join(runtime.host.resourcesPath, "package.json"),
          NodePath.resolve(runtime.host.resourcesPath, "..", "package.json"),
        ]
      : []),
    NodePath.resolve(baseDir, "../../../apps/desktop/package.json"),
    NodePath.resolve(baseDir, "../../../apps/server/package.json"),
    NodePath.resolve(baseDir, "../package.json"),
  ];
  for (const candidate of candidates) {
    const version = readPackageVersion(candidate);
    if (version !== undefined) return version;
  }
  return SAP_ADE_VERSION;
};

/** Host-owned, worktree-free diagnostics; every source degrades to an explicit "unavailable". */
const handleDiagnosticsCollect = async (
  runtime: SapAdeRuntime,
  rawParams: unknown,
  caller: RpcCaller,
  signal: AbortSignal,
): Promise<SapAdeRpcExecutionOutcome> => {
  const params = isPlainRecord(rawParams) ? rawParams : {};
  const settingsSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(DIAGNOSTICS_SETTINGS_TIMEOUT_MS),
  ]);
  const [secretProtection, settingsOutcome] = await Promise.all([
    runtime.secrets.protectionStatus().catch(() => null),
    runtime.goHost.exited
      ? Promise.resolve(null)
      : executeCoreRpc(
          runtime,
          "sap.settings",
          {},
          { surface: caller.surface },
          settingsSignal,
        ).catch(() => null),
  ]);
  const sidecarAvailable = runtime.sidecar.available && !runtime.goHost.exited;
  const report = buildSapDiagnosticsReport({
    generatedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    appVersion: resolveHostAppVersion(runtime),
    adapterVersion: SAP_ADE_VERSION,
    hostMode: runtime.host.mode === "desktop" ? "desktop" : "web",
    os: { platform: runtime.platform, release: NodeOS.release(), arch: runtime.arch },
    nodeVersion: process.version,
    sidecar: { available: sidecarAvailable, version: runtime.goHost.coreVersion },
    secretProtection,
    settingsSnapshot: settingsOutcome?.error === undefined ? settingsOutcome?.data : undefined,
    auditJsonl: readDiagnosticsAuditTail(
      NodePath.join(runtime.host.stateDir, "sap-ade", "audit.jsonl"),
    ),
    errorLimit: params.errorLimit,
  });
  return { data: report };
};

const invokeSapAdeRpc = async (
  runtime: SapAdeRuntime,
  method: string,
  rawParams: unknown,
  caller: RpcCaller,
  callerThreadId: string | undefined,
  signal: AbortSignal,
): Promise<SapAdeRpcExecutionOutcome> => {
  const params = isPlainRecord(rawParams) ? rawParams : {};

  if (method === "sap.binding.assignOwner" && isAgentCallerSurface(caller)) {
    return {
      code: "FORBIDDEN",
      error: "Недостаточно прав для этого действия.",
    };
  }

  if (isSapAdeHumanOnlyRpc(method) && isAgentCallerSurface(caller)) {
    return {
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
      error: `ADR-0003: "${method}" requires direct human confirmation and cannot be invoked by an agent caller.`,
    };
  }

  if (
    method === "sap.binding.get" ||
    method === "sap.binding.set" ||
    method === "sap.binding.assignOwner"
  ) {
    const trustedThreadId = nonEmptyString(callerThreadId) ?? nonEmptyString(caller.threadId);
    if (trustedThreadId === undefined) {
      return {
        code: "THREAD_REQUIRED",
        error: "Откройте тред Takt и повторите действие.",
      };
    }
    const paramThreadId = typeof params.threadId === "string" ? params.threadId.trim() : undefined;
    if (
      paramThreadId !== undefined &&
      paramThreadId.length > 0 &&
      paramThreadId !== trustedThreadId
    ) {
      return {
        code: "THREAD_SCOPE_MISMATCH",
        error: "Тред недоступен в этой сессии. Откройте его заново.",
      };
    }
  }

  if (method === "sap.projectSettings.get") {
    return await handleProjectSettingsGet(runtime, rawParams);
  }
  if (method === "sap.projectSettings.set") {
    return await handleProjectSettingsSet(runtime, rawParams);
  }
  if (method === "sap.uiContext.set") {
    const rawWorkspaceId = nonEmptyString(params.workspaceId) ?? nonEmptyString(caller.workspaceId);
    const resolvedWs = rawWorkspaceId ? await resolveWorkspaceRef(runtime, rawWorkspaceId) : null;
    const normalized = sanitizeSapUiContextInput(rawParams, {
      workspaceId: resolvedWs?.id ?? rawWorkspaceId,
      threadId: callerThreadId ?? caller.threadId,
    });
    if (normalized === null) {
      return { error: "workspaceId is required for sap.uiContext.set" };
    }
    const stored = runtime.uiContext.set(
      resolvedWs?.id ? { ...normalized, workspaceId: resolvedWs.id } : normalized,
    );
    return { data: { ok: true, updatedAt: stored.updatedAt } };
  }
  if (method === "sap.uiContext.get") {
    const rawWorkspaceId = nonEmptyString(params.workspaceId) ?? nonEmptyString(caller.workspaceId);
    const resolvedWs = rawWorkspaceId ? await resolveWorkspaceRef(runtime, rawWorkspaceId) : null;
    const threadId = nonEmptyString(params.threadId) ?? callerThreadId ?? caller.threadId;
    const record = runtime.uiContext.get({
      workspaceId: resolvedWs?.id ?? rawWorkspaceId,
      threadId,
    });
    return { data: { uiContext: record } };
  }
  if (method === "sap.sync.exportSnapshot") {
    return await handleSyncExportSnapshot(runtime, rawParams, caller, signal);
  }
  if (method === "sap.diagnostics.collect") {
    return await handleDiagnosticsCollect(runtime, rawParams, caller, signal);
  }
  if (method === "sap.sync.importSnapshot") {
    return await handleSyncImportSnapshot(runtime, rawParams, caller, signal);
  }

  let validatedPrWritingStyle: ReturnType<typeof normalizeSapPrWritingStyle> | undefined;
  let coreParams: unknown = rawParams;
  if (method === "sap.settingsSetPrWritingStyle") {
    try {
      validatedPrWritingStyle = normalizeSapPrWritingStyle({
        mode: params.mode,
        customInstructions: params.customInstructions,
      });
    } catch (error) {
      return {
        error: redactSapSecrets(
          error instanceof Error ? error.message : "Invalid prWritingStyle configuration.",
        ),
      };
    }
    coreParams = {
      ...(params.revision === undefined ? {} : { revision: params.revision }),
      mode: validatedPrWritingStyle.mode,
      customInstructions: validatedPrWritingStyle.customInstructions,
    };
  }

  let outcome = await executeCoreRpc(runtime, method, coreParams, caller, signal);

  if (outcome.error !== undefined) return outcome;

  const resolveWritingStyleForRpc = async (
    sapConfig: ReturnType<typeof sanitizeSapPrWritingStyle>,
  ) => {
    const inherited =
      runtime.host.getSourceControlWritingStyle === undefined
        ? null
        : await Effect.runPromise(
            runtime.host.getSourceControlWritingStyle().pipe(Effect.orElseSucceed(() => null)),
          );
    return resolveEffectiveSapPrWritingStyle(sapConfig, inherited);
  };

  if (method === "sap.settingsSetPrWritingStyle") {
    publishTo(runtime.pubsub, "sap.settings.changed", { scope: "prWritingStyle" });
    if (isPlainRecord(outcome.data) && validatedPrWritingStyle !== undefined) {
      const effectivePrWritingStyle = await resolveWritingStyleForRpc(validatedPrWritingStyle);
      return {
        ...outcome,
        data: {
          ...outcome.data,
          prWritingStyle: validatedPrWritingStyle,
          effectivePrWritingStyle,
        },
      };
    }
    return outcome;
  }

  if (
    method === "sap.settings" &&
    isPlainRecord(outcome.data) &&
    runtime.host.getSourceControlWritingStyle !== undefined
  ) {
    const sapConfig =
      outcome.data.prWritingStyle !== undefined
        ? sanitizeSapPrWritingStyle(outcome.data.prWritingStyle)
        : DEFAULT_SAP_PR_WRITING_STYLE;
    return {
      ...outcome,
      data: {
        ...outcome.data,
        effectivePrWritingStyle: await resolveWritingStyleForRpc(sapConfig),
      },
    };
  }

  if (method === "sap.settingsSetAgentMcp") {
    const data = isPlainRecord(outcome.data) ? outcome.data : undefined;
    const enabled =
      typeof params.enabled === "boolean"
        ? params.enabled
        : typeof data?.agentMcp === "boolean"
          ? data.agentMcp
          : undefined;
    if (enabled !== undefined) {
      setSapAdeMcpEnabled(enabled);
      syncAntigravitySapAdeMcpPlugins({
        stateDir: runtime.host.stateDir,
        bridge: getActiveSapAdeMcpBridge(),
        enabled,
      });
    }
    return outcome;
  }

  if (method === "sap.settingsSetBugReporting") {
    publishTo(runtime.pubsub, "sap.settings.changed", { scope: "bugReporting" });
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
        await materializeTaktWorktreeSkills(ws.path).catch(() => undefined);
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
      if (isMaterializableWorkspace(ws) && ws.path !== undefined) {
        await materializeTaktWorktreeSkills(ws.path).catch(() => undefined);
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
    const enrichContextWithWritingStyle = async (
      contextData: Record<string, unknown>,
      projectPrWritingStyle?: ReturnType<typeof sanitizeSapPrWritingStyle>,
    ): Promise<Record<string, unknown>> => {
      if (runtime.host.getSourceControlWritingStyle === undefined) return contextData;
      const sapConfig =
        projectPrWritingStyle?.mode === "custom"
          ? projectPrWritingStyle
          : contextData.prWritingStyle !== undefined
            ? sanitizeSapPrWritingStyle(contextData.prWritingStyle)
            : DEFAULT_SAP_PR_WRITING_STYLE;
      return {
        ...contextData,
        effectivePrWritingStyle: await resolveWritingStyleForRpc(sapConfig),
      };
    };
    let data = outcome.data;
    let workspaceData = isPlainRecord(data.workspace) ? data.workspace : null;
    const attachableData = isPlainRecord(data.attachable) ? data.attachable : null;
    if (workspaceData === null && attachableData === null && data.workspaceId === null) {
      return {
        ...outcome,
        data: await enrichContextWithWritingStyle(data),
      };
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
        const attachOutcome = await autoAttachNewWorktree(buildAutoAttachDeps(runtime), {
          workspaceId: ws.id,
          worktreePath: canonicalWorktree,
          ...(callerThreadId === undefined ? {} : { threadId: callerThreadId }),
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
          waitForProjection: false,
        });
        if (attachOutcome === "attached" || attachOutcome === "already_bound") {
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
      isMaterializableSapContextWorkspace(ws, workspaceData)
    ) {
      await materializeTaktWorktreeSkills(effectiveWorktreePath).catch(() => undefined);
    }

    const issues = await resolveLinkedIssues(runtime, callerThreadId, effectiveWorktreePath);
    const projectStyleConfig =
      ws?.projectId !== undefined
        ? runtime.projectSettings.get({ projectId: ws.projectId }).prWritingStyle
        : undefined;
    if (issues.length === 0 && workspaceData === null) {
      return {
        ...outcome,
        data: await enrichContextWithWritingStyle(data, projectStyleConfig),
      };
    }
    const baseData: Record<string, unknown> = {
      ...data,
      issues,
      ...(workspaceData === null ? {} : { workspace: { ...workspaceData, issues } }),
    };
    return {
      ...outcome,
      data: await enrichContextWithWritingStyle(baseData, projectStyleConfig),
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
    const wsId =
      (typeof params.workspaceId === "string" ? params.workspaceId : undefined) ??
      (typeof data.workspaceId === "string" ? data.workspaceId : undefined) ??
      caller.workspaceId;
    const ws = await resolveWorkspaceRef(runtime, wsId);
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
    if (trkorr.length > 0) {
      await linkBoundSapTransportIssue(runtime, {
        threadId: callerThreadId,
        projectId: ws?.projectId,
        worktreePath: ws?.path,
        workspaceId: ws?.id ?? wsId,
        transportNumber: trkorr,
        transportText,
        hintData: data,
      });
      if (runtime.host.syncSapThreadAutoGroup !== undefined && !trkorr.startsWith("$")) {
        await Effect.runPromise(
          runtime.host.syncSapThreadAutoGroup({
            ...(callerThreadId === undefined ? {} : { threadId: callerThreadId as ThreadId }),
            ...(ws?.path === undefined ? {} : { worktreePath: ws.path }),
            transportId: trkorr,
            ...(transportText.trim().length === 0 ? {} : { transportTitle: transportText }),
          }),
        ).catch(() => false);
      }
    }
    return outcome;
  }

  if (
    (method === "sap.operations.confirm" || method === "sap.publish.submit") &&
    isPlainRecord(outcome.data)
  ) {
    const data = outcome.data;
    const state = typeof data.state === "string" ? data.state.toLowerCase() : "";
    if (state !== "error" && state !== "unknown" && state !== "stale" && state !== "dismissed") {
      const candidates = extractOperationTransports(data);
      if (candidates.length > 0) {
        const wsId =
          (typeof params.workspaceId === "string" ? params.workspaceId : undefined) ??
          (typeof data.workspaceId === "string" ? data.workspaceId : undefined) ??
          caller.workspaceId;
        const ws = await resolveWorkspaceRef(runtime, wsId);
        for (const candidate of candidates) {
          await linkBoundSapTransportIssue(runtime, {
            threadId: callerThreadId,
            projectId: ws?.projectId,
            worktreePath: ws?.path,
            workspaceId: ws?.id ?? wsId,
            transportNumber: candidate.number,
            transportText: candidate.text,
            hintData: data,
          });
          if (
            runtime.host.syncSapThreadAutoGroup !== undefined &&
            !candidate.number.startsWith("$")
          ) {
            await Effect.runPromise(
              runtime.host.syncSapThreadAutoGroup({
                ...(callerThreadId === undefined ? {} : { threadId: callerThreadId as ThreadId }),
                ...(ws?.path === undefined ? {} : { worktreePath: ws.path }),
                transportId: candidate.number,
                ...(candidate.text.trim().length === 0 ? {} : { transportTitle: candidate.text }),
              }),
            ).catch(() => false);
          }
        }
      }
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

const SUPPORTED_MCP_PROTOCOL_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-11-25";
const VALID_MCP_SESSION_ID_PATTERN = /^[\x21-\x7e]{1,256}$/;

const jsonRpcError = (
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: {
    code,
    message,
    ...(data === undefined ? {} : { data }),
  },
});

const resolveRequestMcpRoleProfile = (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
): SapAdeMcpRoleProfile =>
  identity.roleProfile ?? runtime.mcpRoleProfile ?? runtime.goMcpRoleProfile ?? "full";

const sapPrToolResult = (
  id: SapAdeJsonRpcMessage["id"],
  data: Record<string, unknown>,
  isError = false,
) => {
  const structuredContent = redactSapPayload(data);
  return {
    jsonrpc: "2.0",
    id,
    result: {
      ...(isError ? { isError: true } : {}),
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      structuredContent,
    },
  };
};

const readSapPrBinding = async (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
  signal: AbortSignal,
) => {
  const workspaceId = workspaceIdForPath(identity.worktreeRoot);
  const caller: RpcCaller = {
    surface: "agent",
    contributionId: "sap",
    workspaceId,
    ...(identity.threadId === undefined ? {} : { threadId: identity.threadId }),
  };
  const context = await runtime.goHost.rpcCall(
    "sap.context",
    { workspaceId, workspaceRoot: identity.worktreeRoot },
    caller,
    signal,
  );
  const data = context.ok && isPlainRecord(context.data) ? context.data : null;
  const profile = data !== null && isPlainRecord(data.profile) ? data.profile : null;
  const profileId = nonEmptyString(profile?.id);
  const environment = nonEmptyString(profile?.defaultEnv ?? data?.defaultEnv) ?? null;
  const binding: SapPrStatusBinding | null =
    profileId === undefined
      ? null
      : {
          ...(identity.threadId === undefined ? {} : { threadId: identity.threadId }),
          profileId,
          system: nonEmptyString(profile?.system) ?? null,
          environment,
          readOnly: environment === "TEST" || environment === "PRD",
        };
  return { binding, workspaceId, caller, context };
};

const readSapPrBelonging = (
  pr: SapPullRequest | null | undefined,
  workspaceId: string,
  profileId: string,
): pr is SapPullRequest =>
  pr !== null && pr !== undefined && pr.workspaceId === workspaceId && pr.profileId === profileId;

const isActiveSapPrState = (state: string): boolean => state !== "closed" && state !== "merged";

const readSapPrStatus = async (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
  rawArgs: unknown,
  signal: AbortSignal,
) => {
  const args = isPlainRecord(rawArgs) ? rawArgs : {};
  const { binding, workspaceId, caller, context } = await readSapPrBinding(
    runtime,
    identity,
    signal,
  );
  const errors: SapPrStatusError[] = [];
  if (binding === null) {
    errors.push({
      code: context.ok ? "PROFILE_NOT_FOUND" : context.code,
      ...(context.ok ? {} : { sourceCode: context.code }),
      message: context.ok ? "No SAP profile is bound to this thread." : context.error,
      action: "Call sap_task_context to verify or select an SAP profile for this thread.",
    });
    return summarizeSapPrStatus(null, binding, [], null, errors);
  }

  const location = { workspaceId, profileId: binding.profileId };
  const thread =
    identity.threadId === undefined
      ? null
      : await Effect.runPromise(runtime.host.findThread(identity.threadId as ThreadId));
  const linkedNumbers = [
    ...new Set(
      (thread?.sapPrLinks ?? [])
        .filter((link) => link.profileId === binding.profileId.toLowerCase())
        .map((link) => link.number),
    ),
  ];

  let pr: SapPullRequest | null = null;
  const explicitNumber = typeof args.prNumber === "number" ? args.prNumber : undefined;
  const targetNumber =
    explicitNumber ?? (linkedNumbers.length === 1 ? linkedNumbers[0] : undefined);

  if (targetNumber !== undefined) {
    const response = await runtime.goHost.rpcCall(
      "sap.pr.get",
      { ...location, prNumber: targetNumber },
      caller,
      signal,
    );
    if (!response.ok) {
      errors.push({
        code: response.code === "PR_NOT_FOUND" ? "SAP_PR_NOT_FOUND" : response.code,
        sourceCode: response.code,
        message: response.error,
        action: "Check the SAP PR number and the bound profile.",
      });
    } else {
      const candidate = (response.data as SapPrGetResult).pr;
      if (readSapPrBelonging(candidate, workspaceId, binding.profileId)) {
        pr = candidate;
      } else {
        errors.push({
          code: "SAP_PR_NOT_FOUND",
          message: "The SAP PR does not belong to this worktree and profile.",
          action: "Pass a PR number from this worktree and profile.",
        });
      }
    }
  } else {
    const activeRes = await runtime.goHost.rpcCall(
      "sap.pr.list",
      { ...location, includeClosed: false, limit: 20 },
      caller,
      signal,
    );
    if (!activeRes.ok) {
      errors.push({
        code: activeRes.code,
        sourceCode: activeRes.code,
        message: activeRes.error,
        action: "Check the SAP PR list and bound profile.",
      });
    } else {
      const allActive = ((activeRes.data as SapPrListResult).prs ?? []).filter((candidate) =>
        readSapPrBelonging(candidate, workspaceId, binding.profileId),
      );
      const scopedActive =
        linkedNumbers.length > 1
          ? allActive.filter((candidate) => linkedNumbers.includes(candidate.number))
          : allActive;
      const openActive = scopedActive.filter((candidate) => isActiveSapPrState(candidate.state));
      if (openActive.length === 1) {
        pr = openActive[0] ?? null;
      } else if (openActive.length > 1) {
        errors.push({
          code: "SAP_PR_TARGET_AMBIGUOUS",
          message: "Multiple active SAP PRs match this thread and profile.",
          action: "Pass prNumber to select a specific SAP PR.",
        });
      } else if (linkedNumbers.length > 1) {
        errors.push({
          code: "SAP_PR_TARGET_AMBIGUOUS",
          message: "Multiple SAP PRs are linked to this thread.",
          action: "Pass prNumber to select a specific SAP PR.",
        });
      } else {
        const closedRes = await runtime.goHost.rpcCall(
          "sap.pr.list",
          { ...location, includeClosed: true, limit: 2 },
          caller,
          signal,
        );
        if (closedRes.ok) {
          const allPrs = ((closedRes.data as SapPrListResult).prs ?? []).filter((candidate) =>
            readSapPrBelonging(candidate, workspaceId, binding.profileId),
          );
          if (allPrs.length === 1) {
            pr = allPrs[0] ?? null;
          } else if (allPrs.length > 1) {
            errors.push({
              code: "SAP_PR_TARGET_AMBIGUOUS",
              message: "Multiple SAP PRs match this thread and profile.",
              action: "Pass prNumber to select a specific SAP PR.",
            });
          }
        }
      }
    }
  }

  const jobs =
    pr === null
      ? null
      : await runtime.goHost.rpcCall(
          "sap.jobs.list",
          { ...location, prId: pr.id, includeFinished: true, limit: 20 },
          caller,
          signal,
        );
  if (jobs !== null && !jobs.ok) {
    errors.push({
      code: "PR_JOBS_UNAVAILABLE",
      sourceCode: jobs.code,
      message: jobs.error,
      action: "Retry sap_pr_status or check merge progress in the native SAP PR panel.",
    });
  }
  const workflow = runtime.projectSettings.get({
    ...(thread === null ? {} : { projectId: thread.projectId }),
    workspaceRoot: identity.worktreeRoot,
  }).workflow;
  return summarizeSapPrStatus(
    pr,
    binding,
    jobs?.ok ? (jobs.data as SapJobsListResult).jobs : [],
    workflow?.atcGateMode ?? null,
    errors,
  );
};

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
  let forwardedMessage: SapAdeJsonRpcMessage = message;

  if (message.method === "tools/call") {
    const params = isPlainRecord(message.params) ? message.params : {};
    if (typeof params.name === "string" && isSapAdeForbiddenAgentTool(params.name)) {
      return isNotification
        ? null
        : jsonRpcError(
            message.id,
            -32602,
            params.name === "sap_pr_merge"
              ? "ADR-0003: SAP PR merge requires direct human confirmation."
              : `Unknown tool "${params.name}".`,
          );
    }
    if (activeProfile !== "full") {
      if (typeof params.name !== "string") {
        return isNotification
          ? null
          : jsonRpcError(message.id, -32602, "tools/call requires a tool name.");
      }
      if (!isSapAdeToolAllowedInCatalog(params.name, runtime.mcpTools, activeProfile)) {
        return isNotification
          ? null
          : jsonRpcError(
              message.id,
              -32602,
              `Tool "${params.name}" is not available in the "${activeProfile}" MCP profile.`,
            );
      }
    }
    if (
      (params.name === "sap_call_abap" || params.name === "sap_execute_function_module") &&
      isPlainRecord(params.arguments) &&
      params.arguments.commit === true
    ) {
      if (isNotification) return null;
      return sapPrToolResult(
        message.id,
        {
          code: "SANDBOX_COMMIT_UNSUPPORTED",
          message:
            "Запись в песочницу (commit: true) недоступна в Takt 1.4.0. Используйте безопасный режим commit: false.",
        },
        true,
      );
    }
    if (params.name === "sap_pr_status") {
      if (isNotification) return null;
      const args = params.arguments;
      if (
        args !== undefined &&
        (!isPlainRecord(args) ||
          Object.keys(args).some((key) => key !== "prNumber") ||
          (args.prNumber !== undefined &&
            (typeof args.prNumber !== "number" ||
              !Number.isInteger(args.prNumber) ||
              args.prNumber < 1 ||
              args.prNumber > 1_000_000)))
      ) {
        return jsonRpcError(message.id, -32602, "Expected an optional positive integer prNumber.");
      }
      return sapPrToolResult(
        message.id,
        await readSapPrStatus(runtime, identity, args, cancellationSignal),
      );
    }
    if (params.name === "sap_pr_commit") {
      if (isNotification) return null;
      const args = isPlainRecord(params.arguments) ? params.arguments : {};
      if (args.transport !== undefined && args.createTransport === true) {
        return jsonRpcError(
          message.id,
          -32602,
          "Pass either transport or createTransport, not both.",
        );
      }
      const hasExistingPr = typeof args.prNumber === "number" || typeof args.prId === "string";
      const hasParentStack =
        (args.dependsOn !== undefined && args.dependsOn !== null) ||
        (args.dependsOnNumber !== undefined && args.dependsOnNumber !== null);
      if (hasExistingPr && (args.createNew === true || hasParentStack)) {
        return jsonRpcError(
          message.id,
          -32602,
          "Pass either prNumber or createNew/dependsOn, not both.",
        );
      }
      if (Array.isArray(args.steps) && (args.steps.length < 1 || args.steps.length > 25)) {
        return jsonRpcError(message.id, -32602, "sap_pr_commit accepts between 1 and 25 steps.");
      }
      const { binding, workspaceId, caller } = await readSapPrBinding(
        runtime,
        identity,
        cancellationSignal,
      );
      if (binding?.readOnly && (binding.environment === "TEST" || binding.environment === "PRD")) {
        const code = binding.environment === "PRD" ? "PRD_READ_ONLY" : "TEST_READ_ONLY";
        return sapPrToolResult(
          message.id,
          {
            code,
            sourceCode: "LANDSCAPE_WRITE_FORBIDDEN",
            message: `В ${binding.environment} разрешено только чтение. Выберите DEV для записи.`,
          },
          true,
        );
      }
      if (
        binding !== null &&
        args.createNew !== true &&
        (typeof args.prNumber === "number" || typeof args.prId === "string")
      ) {
        const target = await runtime.goHost.rpcCall(
          "sap.pr.get",
          {
            workspaceId,
            profileId: binding.profileId,
            ...(typeof args.prId === "string" ? { prId: args.prId } : { prNumber: args.prNumber }),
          },
          caller,
          cancellationSignal,
        );
        const pr = target.ok ? (target.data as SapPrGetResult).pr : null;
        if (readSapPrBelonging(pr, workspaceId, binding.profileId) && pr.state === "closed") {
          return sapPrToolResult(
            message.id,
            { code: "PR_CLOSED_CREATE_NEW", message: sapPrRecovery },
            true,
          );
        }
      }
      if (typeof args.dependsOn === "number" && Number.isInteger(args.dependsOn)) {
        const { dependsOn, ...restArgs } = args;
        forwardedMessage = {
          ...message,
          params: {
            ...params,
            arguments: {
              ...restArgs,
              ...(restArgs.dependsOnNumber === undefined ? { dependsOnNumber: dependsOn } : {}),
            },
          },
        };
      }
    }
  }
  const mcpIdentity: GoHostMcpIdentity = {
    worktreeRoot: identity.worktreeRoot,
    ...(identity.threadId === undefined ? {} : { threadId: identity.threadId }),
    ...(activeProfile === "full" ? {} : { roleProfile: activeProfile }),
  };
  const result = await runtime.goHost.mcpRequest(
    mcpIdentity,
    forwardedMessage as Record<string, unknown>,
    cancellationSignal,
  );
  if (result.response === null || result.response === undefined) {
    return null;
  }
  if (
    message.method === "initialize" &&
    isPlainRecord(result.response) &&
    isPlainRecord(result.response.result)
  ) {
    return {
      ...result.response,
      result: {
        ...result.response.result,
        instructions:
          "Start with sap_task_context. Submit SAP changes with sap_pr_commit and check status with sap_pr_status. The developer merges SAP PRs in the native pull request panel.",
      },
    };
  }
  if (
    message.method === "tools/list" &&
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
        tools: filterSapAdeAgentToolsForCatalog(tools, activeProfile).map((entry) => {
          if (entry.name === "sap_pr_status" || entry.name === "sap_pr_commit") {
            const override = SAP_ADE_AGENT_TOOLS.find((tool) => tool.name === entry.name);
            return override ? { ...entry, ...override } : entry;
          }
          return entry;
        }),
      },
    };
  }
  if (
    message.method === "tools/call" &&
    isPlainRecord(message.params) &&
    message.params.name === "sap_task_context" &&
    isPlainRecord(result.response) &&
    result.response.error === undefined &&
    isPlainRecord(result.response.result) &&
    result.response.result.isError !== true
  ) {
    const ws = await resolveWorkspaceRef(runtime, identity.worktreeRoot);
    const uiContext = runtime.uiContext.get({
      threadId: identity.threadId,
      workspaceId: ws?.id ?? workspaceIdForPath(identity.worktreeRoot),
    });
    if (uiContext !== null) {
      const reconciled = reconcileUiContextWithTaskContext(
        uiContext,
        extractSapTaskContextPayload(result.response),
      );
      if (reconciled !== uiContext) {
        runtime.uiContext.set(reconciled);
      }
      return enrichSapTaskContextMcpResponse(result.response, reconciled);
    }
  }
  if (
    message.method === "tools/call" &&
    isPlainRecord(message.params) &&
    message.params.name === "sap_bind_transport" &&
    isPlainRecord(result.response) &&
    result.response.error === undefined &&
    isPlainRecord(result.response.result) &&
    result.response.result.isError !== true
  ) {
    const candidate = extractMcpBindTransportCandidate(
      message.params.arguments,
      result.response.result,
    );
    if (candidate !== null) {
      const ws = await resolveWorkspaceRef(runtime, identity.worktreeRoot);
      await linkBoundSapTransportIssue(runtime, {
        threadId: identity.threadId,
        projectId: ws?.projectId,
        worktreePath: ws?.path ?? identity.worktreeRoot,
        workspaceId: ws?.id ?? workspaceIdForPath(identity.worktreeRoot),
        transportNumber: candidate.number,
        transportText: candidate.text,
      });
      if (runtime.host.syncSapThreadAutoGroup !== undefined && !candidate.number.startsWith("$")) {
        await Effect.runPromise(
          runtime.host.syncSapThreadAutoGroup({
            ...(identity.threadId === undefined ? {} : { threadId: identity.threadId as ThreadId }),
            worktreePath: ws?.path ?? identity.worktreeRoot,
            transportId: candidate.number,
            ...(candidate.text.trim().length === 0 ? {} : { transportTitle: candidate.text }),
          }),
        ).catch(() => false);
      }
    }
  }
  return result.response;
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

      const rawSessionHeader = request.headers["mcp-session-id"];
      const incomingSessionId =
        typeof rawSessionHeader === "string" && rawSessionHeader.trim().length > 0
          ? rawSessionHeader.trim()
          : undefined;
      if (
        incomingSessionId !== undefined &&
        !VALID_MCP_SESSION_ID_PATTERN.test(incomingSessionId)
      ) {
        return jsonResponse(
          jsonRpcError(message.id, -32600, "Invalid Mcp-Session-Id header."),
          400,
        );
      }

      const rawProtocolHeader = request.headers["mcp-protocol-version"];
      const incomingProtocolVersion =
        typeof rawProtocolHeader === "string" && rawProtocolHeader.trim().length > 0
          ? rawProtocolHeader.trim()
          : undefined;
      if (
        message.method !== "initialize" &&
        incomingProtocolVersion !== undefined &&
        !SUPPORTED_MCP_PROTOCOL_VERSIONS.has(incomingProtocolVersion)
      ) {
        return jsonResponse(
          jsonRpcError(
            message.id,
            -32600,
            `Unsupported MCP-Protocol-Version: ${incomingProtocolVersion}.`,
          ),
          400,
        );
      }

      const effectiveIdentity: SapAdeMcpIdentity =
        sessionProfile === undefined
          ? identity.identity
          : { ...identity.identity, roleProfile: sessionProfile };
      const response = yield* Effect.promise(async (signal) => {
        try {
          return await dispatchMcp(runtime, effectiveIdentity, message, signal);
        } catch (error) {
          if (message.id === undefined) return null;
          if (error instanceof GoHostJsonRpcError) {
            const redactedData = isPlainRecord(error.data)
              ? redactSapPayload(error.data)
              : error.data;
            return jsonRpcError(
              message.id,
              error.code,
              redactSapSecrets(error.message),
              redactedData,
            );
          }
          return jsonRpcError(
            message.id,
            -32603,
            redactSapSecrets(error instanceof Error ? error.message : "SAP ADE MCP call failed."),
          );
        }
      });

      const responseHeaders: Record<string, string> = {};
      if (
        message.method === "initialize" &&
        isPlainRecord(response) &&
        isPlainRecord(response.result) &&
        response.error === undefined
      ) {
        const negotiated =
          typeof response.result.protocolVersion === "string" &&
          response.result.protocolVersion.trim().length > 0
            ? response.result.protocolVersion.trim()
            : DEFAULT_MCP_PROTOCOL_VERSION;
        responseHeaders["mcp-protocol-version"] = negotiated;
        responseHeaders["mcp-session-id"] = incomingSessionId ?? NodeCrypto.randomUUID();
      } else {
        if (incomingSessionId !== undefined) {
          responseHeaders["mcp-session-id"] = incomingSessionId;
        }
        if (incomingProtocolVersion !== undefined) {
          responseHeaders["mcp-protocol-version"] = incomingProtocolVersion;
        }
      }

      if (response === null) {
        return HttpServerResponse.empty({
          status: 202,
          headers: { "cache-control": "no-store", ...responseHeaders },
        });
      }
      return jsonResponse(response, 200, responseHeaders);
    }),
  );

export const makeSapAdeHttpLayer = (options: SapAdeHttpLayerOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const flags = yield* FeatureFlags.FeatureFlags;
      if (!isSapAdeEnabled(flags)) return Layer.empty as Layer.Layer<never>;
      const pingIntervalMs = options.wsPingIntervalMs ?? SAP_ADE_WS_PING_INTERVAL_MS;
      const runtime = yield* makeRuntime(options);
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
