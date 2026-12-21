import { PlusIcon, RefreshCwIcon, UploadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapSettingsPageProps, SapSettingsSectionId } from "../core/laneContracts";
import { createSapApiClient, SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcVariant,
  SapProjectSettings,
  SapSecretProtection,
  SapSettingsSnapshot,
  SapSettingsTestRequest,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import {
  applySelectedSystem,
  blankDraft,
  buildProfileInput,
  defaultEnvCapabilities,
  defaultGateway,
  defaultSystem,
  emptyLogin,
  formatEnvLabel,
  gatewayError,
  isDraftDirty,
  profileFiles,
  rebaseProfileEditor,
  resolveProfileEnvironment,
  targetTone,
  validateProfileDraft,
  type BranchCatalog,
  type CredentialFiles,
  type CredentialMode,
  type FieldErrors,
  type Login,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsDraft,
  type SettingsEditor,
  type SettingsProfile,
  type Snapshot,
} from "../core/models";
import { DEFAULT_SAP_WORKFLOW_SETTINGS, useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { useSapClient } from "../shell/useSapClient";
import { AdapterSettingsCard } from "./AdapterSettingsCard";
import {
  architecturePathForProfile,
  buildAtcProfileSyncPayload,
  createAtcProfileSyncController,
  hasAtcGatePolicyFields,
  normalizeArchitectureRulesPath,
  resolveAtcGatePolicy,
  resolveEffectiveArchitecturePath,
  type AtcProfileSyncFailure,
  type AtcProfileSyncTarget,
} from "./atcGatePolicy";
import {
  EnvironmentEditorForm,
  type EnvironmentEditorState,
  type EnvironmentFieldErrors,
} from "./EnvironmentEditorForm";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { SapArchitectureRulesModal } from "./SapArchitectureRulesModal";
import { SapProfileDetailScreen } from "./SapLandscapeScreens";
import { ProfileEditorForm } from "./ProfileEditorForm";
import { ProfileListCard } from "./ProfileListCard";
import {
  SAP_GLOBAL_SETTINGS_PROJECT_ID,
  resolveSapUiPreferences,
  resolveSapWorkflowSettings,
} from "./projectSettingsState";
import { SapSettingsScopeBar } from "./SapSettingsScopeBar";
import { SapSyncSection } from "./SapSyncSection";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import { settingsErrorMessage as messageOf } from "./settingsError";
import { BugReportingSettingsSection } from "./BugReportingSettingsSection";
import { useSapBugReportStore } from "../core/sapBugReportStore";
import type { BugReportingConfig } from "../core/models";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";
import { SapFoldedSettingsSection, SapSettingsSection } from "./SettingsLayout";
import { DiagnosticsSettingsRow } from "./DiagnosticsSettingsRow";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  computeSapMixedFields,
  type SapEnvironmentSettingsState,
  type SapMixedFieldsMap,
  type SapScopeEnvironmentOption,
  type SapSettingFieldKey,
} from "./sapSyncModel";

export { buildAtcProfileSyncPayload };

function createEditor(
  profile: SettingsProfile | undefined,
  snapshot: Snapshot | null,
): SettingsEditor {
  const keyringAvailable = snapshot?.keyringAvailable ?? false;
  return {
    credentialMode: profile?.credentialMode ?? (keyringAvailable ? "stored" : "files"),
    draft: profile ? { ...profile } : { ...blankDraft },
    files: profileFiles(profile),
    fromOutside: false,
    manual: false,
    original: profile,
    systems: null,
    tested: false,
  };
}

function createEnvEditor(
  profile: SettingsProfile,
  env: Exclude<SapEnvironment, "DEV">,
  snapshot: Snapshot | null,
): EnvironmentEditorState {
  const existing = resolveProfileEnvironment(profile, env);
  const keyringAvailable = snapshot?.keyringAvailable ?? false;
  return {
    profileId: profile.id,
    profileLabel: profile.label,
    env,
    existing,
    system: existing?.system ?? "",
    client: existing?.client ?? "",
    baseUrl: existing?.baseUrl ?? profile.baseUrl ?? defaultGateway,
    credentialMode: existing?.credentialMode ?? (keyringAvailable ? "stored" : "files"),
    files: {
      userFile: existing?.userFile ?? "",
      passwordFile: existing?.passwordFile ?? "",
    },
    login: emptyLogin,
    capabilities: existing?.capabilities ?? defaultEnvCapabilities(env),
    tested: false,
  };
}

export function buildEnvTestRequest(envEditor: EnvironmentEditorState): SapSettingsTestRequest {
  const user = envEditor.login.user.trim();
  const password = envEditor.login.password;
  return {
    profileId: envEditor.profileId,
    env: envEditor.env,
    environment: {
      env: envEditor.env,
      system: envEditor.system.trim(),
      client: envEditor.client.trim(),
      baseUrl: envEditor.baseUrl.trim(),
      ...(envEditor.credentialMode === "files"
        ? {
            userFile: envEditor.files.userFile.trim(),
            passwordFile: envEditor.files.passwordFile.trim(),
          }
        : user || password
          ? {
              credentials: {
                user,
                password,
              },
            }
          : {}),
    },
  };
}

function validateEnvEditor(editor: EnvironmentEditorState): EnvironmentFieldErrors {
  const errors: {
    baseUrl?: string;
    system?: string;
    client?: string;
    user?: string;
    password?: string;
    userFile?: string;
    passwordFile?: string;
  } = {};
  const urlError = gatewayError(editor.baseUrl);
  if (urlError) errors.baseUrl = urlError;
  if (!/^[\w-]+$/.test(editor.system.trim())) {
    errors.system = "Введите ID системы из настроек шлюза.";
  }
  if (!/^\d{3}$/.test(editor.client.trim())) {
    errors.client = "Введите три цифры клиента.";
  }
  if (editor.credentialMode === "files") {
    if (!editor.files.userFile.trim()) errors.userFile = "Укажите путь к файлу логина.";
    if (!editor.files.passwordFile.trim()) errors.passwordFile = "Укажите путь к файлу пароля.";
  } else {
    const needsCredentials =
      editor.existing?.credentialMode !== "stored" ||
      Boolean(editor.login.user || editor.login.password);
    if (needsCredentials) {
      if (!editor.login.user.trim() || /[:\r\n\x00]/.test(editor.login.user.trim())) {
        errors.user = "Введите логин SAP.";
      }
      if (!editor.login.password || /[\r\n\x00]/.test(editor.login.password)) {
        errors.password = "Введите пароль SAP.";
      }
    }
  }
  return errors;
}

function editorForProfile(
  snapshot: Snapshot,
  profileId: string | undefined,
  create: boolean,
): SettingsEditor | null {
  if (create) return createEditor(undefined, snapshot);
  if (!profileId) return null;
  const profile = (snapshot.profiles ?? []).find((item) => item.id === profileId);
  return profile ? createEditor(profile, snapshot) : null;
}

function editorHasDraft(editor: SettingsEditor | null, login: Login): boolean {
  if (!editor) return false;
  if (editor.original) return isDraftDirty(editor, login);
  return Boolean(
    editor.draft.label ||
    editor.draft.system ||
    editor.draft.client ||
    editor.draft.git ||
    editor.namespaces ||
    editor.files.userFile ||
    editor.files.passwordFile ||
    login.user ||
    login.password,
  );
}

function resolveScopedProjectQuery(
  selectedProjectId: string,
  scopeProjects: readonly {
    readonly id: string;
    readonly byEnvironmentId?:
      | Readonly<
          Record<
            string,
            { readonly projectId: string; readonly workspaceRoot?: string | undefined }
          >
        >
      | undefined;
  }[],
  envId: string,
): { readonly projectId: string; readonly workspaceRoot?: string | undefined } {
  if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
    return { projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID };
  }
  const project = scopeProjects.find((item) => item.id === selectedProjectId);
  const mapped = project?.byEnvironmentId?.[envId];
  if (mapped) return mapped;
  return { projectId: selectedProjectId };
}

function getOrCreateEnvironmentClient(
  cache: Map<string, SapApiClient>,
  activeEnvId: string,
  activeClient: SapApiClient,
  env: SapScopeEnvironmentOption,
): SapApiClient | null {
  if (env.environmentId === activeEnvId) return activeClient;
  if (!env.connection) return null;
  const key = `${env.connection.environmentId}\0${env.connection.httpBaseUrl}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const created = createSapApiClient(env.connection);
  cache.set(key, created);
  return created;
}

function initialEnvMapFromProps(
  states: readonly SapEnvironmentSettingsState[] | undefined,
): Readonly<Record<string, SapEnvironmentSettingsState>> {
  if (!states || states.length === 0) return {};
  const map: Record<string, SapEnvironmentSettingsState> = {};
  for (const state of states) {
    map[state.environmentId] = state;
  }
  return map;
}

export function SapSettingsPage(props: SapSettingsPageProps) {
  const [localScopeProjectId, setLocalScopeProjectId] = useState<string>(
    props.selectedProjectId ?? SAP_SCOPE_ALL_PROJECTS,
  );
  const [localScopeEnvId, setLocalScopeEnvId] = useState<string>(
    props.selectedEnvironmentId ?? SAP_SCOPE_ALL_ENVIRONMENTS,
  );
  const selectedProjectId = props.selectedProjectId ?? localScopeProjectId;
  const selectedEnvironmentId = props.selectedEnvironmentId ?? localScopeEnvId;

  const scopeProjects = props.scopeProjects ?? [];
  const scopeEnvironments: readonly SapScopeEnvironmentOption[] =
    props.scopeEnvironments && props.scopeEnvironments.length > 0
      ? props.scopeEnvironments
      : [
          {
            environmentId: props.connection.environmentId,
            label: props.connection.environmentId,
            isLocal: true,
            online: true,
            kind: "local",
            connection: props.connection,
          },
        ];

  const isAllEnvironments = selectedEnvironmentId === SAP_SCOPE_ALL_ENVIRONMENTS;
  const activeScopeEnv = isAllEnvironments
    ? (scopeEnvironments.find((env) => env.environmentId === props.connection.environmentId) ??
      scopeEnvironments.find((env) => env.isLocal) ??
      scopeEnvironments[0])
    : (scopeEnvironments.find((env) => env.environmentId === selectedEnvironmentId) ??
      scopeEnvironments[0]);
  const activeConnection = activeScopeEnv?.connection ?? props.connection;
  const client = useSapClient(activeConnection);

  const initialEnvStates = props.initialEnvironmentStates ?? [];
  const initialActiveEnvState =
    initialEnvStates.find((item) => item.environmentId === activeConnection.environmentId) ??
    initialEnvStates[0] ??
    null;

  const storeWorkflow = useSapStore((state) => state.workflowSettings);
  const storeUi = useSapStore((state) => state.uiPreferences);
  const [snapshot, setSnapshot] = useState<SapSettingsSnapshot | null>(
    initialActiveEnvState?.snapshot ?? null,
  );
  const [envStatesById, setEnvStatesById] = useState<
    Readonly<Record<string, SapEnvironmentSettingsState>>
  >(() => initialEnvMapFromProps(props.initialEnvironmentStates));
  const [mixedBusyField, setMixedBusyField] = useState<SapSettingFieldKey | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    props.initialProfileId ??
      initialActiveEnvState?.selectedProfileId ??
      initialActiveEnvState?.snapshot.profiles?.[0]?.id ??
      "",
  );
  const [projectSettings, setProjectSettings] = useState<SapProjectSettings | null>(
    initialActiveEnvState
      ? {
          projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID,
          workspaceRoot: null,
          isSapRepository: true,
          defaultProfileId:
            initialActiveEnvState.selectedProfileId ??
            initialActiveEnvState.snapshot.profiles?.[0]?.id ??
            null,
          autoAttachWorktrees: false,
          workflow: initialActiveEnvState.workflow,
          ui: initialActiveEnvState.ui,
          updatedAt: null,
        }
      : null,
  );
  const [atcVariants, setAtcVariants] = useState<readonly SapAtcVariant[]>([]);
  const [atcDefaultVariant, setAtcDefaultVariant] = useState<string>("");
  const [protection, setProtection] = useState<SapSecretProtection | undefined>(
    initialActiveEnvState?.snapshot.protection,
  );
  const [healthExecutable, setHealthExecutable] = useState<string | undefined>(undefined);
  const [sidecarAvailable, setSidecarAvailable] = useState(false);
  const [loading, setLoading] = useState(props.initialEnvironmentStates === undefined);
  const settingsBannerScopeKey = `${selectedEnvironmentId}\0${selectedProjectId}`;
  const errorBanner = useScopedBanner(settingsBannerScopeKey);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const setErrorRef = useRef(setError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest scoped error setter without re-running settings load on environment scope toggle
  useEffect(() => {
    setErrorRef.current = setError;
  }, [setError]);
  const messageBanner = useScopedBanner(settingsBannerScopeKey);
  const message = messageBanner.value;
  const setMessage = messageBanner.set;
  const [editor, setEditor] = useState<SettingsEditor | null>(null);
  const [envEditor, setEnvEditor] = useState<EnvironmentEditorState | null>(null);
  const [envFieldErrors, setEnvFieldErrors] = useState<EnvironmentFieldErrors>({});
  const [savingEnv, setSavingEnv] = useState<SapEnvironment | null>(null);
  const [deleteEnvTarget, setDeleteEnvTarget] = useState<{
    readonly profileId: string;
    readonly profileLabel: string;
    readonly env: Exclude<SapEnvironment, "DEV">;
  } | null>(null);
  const [login, setLogin] = useState<Login>(emptyLogin);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogTruncated, setCatalogTruncated] = useState(false);
  const [systemSearch, setSystemSearch] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const [branchSearch, setBranchSearch] = useState("");
  const [branches, setBranches] = useState<Readonly<Record<string, BranchCatalog>>>({});
  const [fileFallbackAccepted, setFileFallbackAccepted] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SettingsProfile | null>(null);
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const [importConfirm, setImportConfirm] = useState(false);
  const [architectureRulesOpen, setArchitectureRulesOpen] = useState(false);
  const [architectureRulesPath, setArchitectureRulesPath] = useState<string | undefined>(undefined);
  const testAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);
  const branchAbort = useRef(new Map<string, AbortController>());
  const peerClientsRef = useRef(new Map<string, SapApiClient>());
  const lastLoadedScopeKeyRef = useRef<string | null>(null);
  const profileSyncRef = useRef(createAtcProfileSyncController());

  const getClientForEnvironment = (env: SapScopeEnvironmentOption): SapApiClient | null =>
    getOrCreateEnvironmentClient(
      peerClientsRef.current,
      activeConnection.environmentId,
      client,
      env,
    );

  const resolveProjectQueryForEnv = (
    envId: string,
  ): { readonly projectId: string; readonly workspaceRoot?: string | undefined } =>
    resolveScopedProjectQuery(selectedProjectId, scopeProjects, envId);

  const handleSelectProjectScope = (nextProjectId: string) => {
    setLocalScopeProjectId(nextProjectId);
    props.onSelectScope?.({ projectId: nextProjectId, environmentId: selectedEnvironmentId });
  };

  const handleSelectEnvironmentScope = (nextEnvironmentId: string) => {
    setLocalScopeEnvId(nextEnvironmentId);
    props.onSelectScope?.({ projectId: selectedProjectId, environmentId: nextEnvironmentId });
  };

  const profiles = snapshot?.profiles ?? [];
  const selectedProfile =
    profiles.find((item) => item.id === selectedProfileId) ?? profiles[0] ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP settings, scoped workflow/UI preferences, health protection status, and peer environment snapshots when the page or scope changes
  useEffect(() => {
    const scopeEnvFingerprint = scopeEnvironments
      .map((env) => `${env.environmentId}:${env.online !== false ? "1" : "0"}`)
      .join("|");
    const loadKey = `${activeConnection.environmentId}\n${selectedProjectId}\n${scopeEnvFingerprint}`;
    if (lastLoadedScopeKeyRef.current === loadKey) {
      return;
    }
    lastLoadedScopeKeyRef.current = loadKey;

    const controller = new AbortController();
    const activeProjectQuery = resolveScopedProjectQuery(
      selectedProjectId,
      scopeProjects,
      activeConnection.environmentId,
    );
    void (async () => {
      const [settingsResult, healthResult, projectSettingsResult] = await Promise.allSettled([
        client.request("sap.settings", {}, { signal: controller.signal }),
        client.getHealth({ signal: controller.signal }),
        client.request("sap.projectSettings.get", activeProjectQuery, {
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted) return;

      let loadedSnapshot: SapSettingsSnapshot | null = null;
      let loadedProjectSettings: SapProjectSettings | null = null;
      if (settingsResult.status === "fulfilled") {
        loadedSnapshot = settingsResult.value;
        setSnapshot(loadedSnapshot);
        const firstProfileId =
          (props.initialProfileId &&
            loadedSnapshot.profiles?.some((item) => item.id === props.initialProfileId) &&
            props.initialProfileId) ||
          loadedSnapshot.profiles?.[0]?.id ||
          "";
        setSelectedProfileId(firstProfileId);
        if (props.initialCreateProfile === true) {
          setEditor(editorForProfile(loadedSnapshot, undefined, true));
        }
      } else {
        setErrorRef.current(
          messageOf(settingsResult.reason, "Не удалось загрузить настройки SAP."),
        );
      }
      if (healthResult.status === "fulfilled") {
        setProtection(healthResult.value.secretProtection);
        setHealthExecutable(healthResult.value.goSidecar.executable);
        setSidecarAvailable(healthResult.value.goSidecar.available);
      }
      if (projectSettingsResult.status === "fulfilled") {
        loadedProjectSettings = projectSettingsResult.value;
        setProjectSettings(loadedProjectSettings);
        if (
          selectedProjectId === SAP_SCOPE_ALL_PROJECTS &&
          loadedProjectSettings.workflow !== undefined
        ) {
          useSapStore.getState().setWorkflowSettings(loadedProjectSettings.workflow);
        }
        if (
          selectedProjectId === SAP_SCOPE_ALL_PROJECTS &&
          loadedProjectSettings.ui !== undefined
        ) {
          useSapStore.getState().setUiPreferences(loadedProjectSettings.ui);
        }
      }

      const nextEnvStates: Record<string, SapEnvironmentSettingsState> = {};
      if (loadedSnapshot !== null && activeScopeEnv) {
        nextEnvStates[activeScopeEnv.environmentId] = {
          environmentId: activeScopeEnv.environmentId,
          label: activeScopeEnv.label,
          isLocal: activeScopeEnv.isLocal,
          online: activeScopeEnv.online,
          kind: activeScopeEnv.kind,
          snapshot: loadedSnapshot,
          workflow: resolveSapWorkflowSettings(loadedProjectSettings),
          ui: resolveSapUiPreferences(loadedProjectSettings),
          selectedProfileId: loadedSnapshot.profiles?.[0]?.id ?? null,
        };
      }

      if (scopeEnvironments.length > 1) {
        const peerResults = await Promise.allSettled(
          scopeEnvironments
            .filter(
              (env) =>
                env.environmentId !== activeConnection.environmentId &&
                env.online !== false &&
                env.connection !== undefined,
            )
            .map(async (env) => {
              const peerClient = getOrCreateEnvironmentClient(
                peerClientsRef.current,
                activeConnection.environmentId,
                client,
                env,
              );
              if (!peerClient) return null;
              const query = resolveScopedProjectQuery(
                selectedProjectId,
                scopeProjects,
                env.environmentId,
              );
              const [peerSettings, peerProject] = await Promise.all([
                peerClient.request("sap.settings", {}, { signal: controller.signal }),
                peerClient
                  .request("sap.projectSettings.get", query, { signal: controller.signal })
                  .catch(() => null),
              ]);
              return {
                environmentId: env.environmentId,
                label: env.label,
                isLocal: env.isLocal,
                online: env.online,
                kind: env.kind,
                snapshot: peerSettings,
                workflow: resolveSapWorkflowSettings(peerProject),
                ui: resolveSapUiPreferences(peerProject),
                selectedProfileId: peerSettings.profiles?.[0]?.id ?? null,
              } satisfies SapEnvironmentSettingsState;
            }),
        );
        if (!controller.signal.aborted) {
          for (const settled of peerResults) {
            if (settled.status === "fulfilled" && settled.value !== null) {
              nextEnvStates[settled.value.environmentId] = settled.value;
            }
          }
        }
      }

      if (!controller.signal.aborted && Object.keys(nextEnvStates).length > 0) {
        setEnvStatesById((current) => ({ ...current, ...nextEnvStates }));
      }
      setLoading(false);
    })().catch((failure) => {
      if (!controller.signal.aborted) {
        setErrorRef.current(messageOf(failure, "Не удалось загрузить настройки SAP."));
        setLoading(false);
      }
    });
    return () => {
      controller.abort();
      if (lastLoadedScopeKeyRef.current === loadKey) {
        lastLoadedScopeKeyRef.current = null;
      }
    };
  }, [
    activeConnection.environmentId,
    activeScopeEnv,
    client,
    props.initialCreateProfile,
    props.initialProfileId,
    scopeEnvironments,
    scopeProjects,
    selectedProjectId,
  ]);

  const activeProfileId = selectedProfile?.id ?? "";
  const activeProfileVariant = selectedProfile?.defaultCheckVariant ?? "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads available SAP ATC variants for the selected landscape profile
  useEffect(() => {
    if (!activeProfileId) {
      return;
    }
    const controller = new AbortController();
    void client
      .request(
        "sap.atc.variants",
        {
          profileId: activeProfileId,
          ...(props.activeWorkspaceId ? { workspaceId: props.activeWorkspaceId } : {}),
          targetEnv: "DEV",
        },
        { signal: controller.signal, timeoutMs: 20_000 },
      )
      .then((result) => {
        if (controller.signal.aborted) return;
        setAtcVariants(Array.isArray(result.variants) ? result.variants : []);
        setAtcDefaultVariant(result.defaultVariant || activeProfileVariant);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setAtcVariants([]);
        setAtcDefaultVariant(activeProfileVariant);
      });
    return () => controller.abort();
  }, [activeProfileId, activeProfileVariant, client, props.activeWorkspaceId]);

  const policy = credentialStoragePolicy(protection, snapshot?.keyringAvailable ?? false);
  const isPrdDraft = editor
    ? targetTone(`${editor.draft.system} ${editor.draft.label}`) === "danger"
    : envEditor
      ? envEditor.env === "PRD"
      : false;
  const storedAllowed = storedCredentialsAllowed(policy, fileFallbackAccepted, isPrdDraft);

  const effectiveWorkflow: SapWorkflowSettings = (() => {
    const isGlobalFallback =
      selectedProjectId === SAP_SCOPE_ALL_PROJECTS && projectSettings === null;
    const base = isGlobalFallback
      ? {
          ...resolveSapWorkflowSettings(projectSettings),
          ...storeWorkflow,
        }
      : resolveSapWorkflowSettings(projectSettings);
    const hasProjectPolicy = isGlobalFallback
      ? false
      : hasAtcGatePolicyFields(projectSettings?.workflow);
    const hasProfilePolicy = hasAtcGatePolicyFields(selectedProfile);
    const resolvedAtcPolicy = hasProjectPolicy
      ? resolveAtcGatePolicy(projectSettings?.workflow, DEFAULT_SAP_WORKFLOW_SETTINGS)
      : hasProfilePolicy
        ? resolveAtcGatePolicy(selectedProfile, DEFAULT_SAP_WORKFLOW_SETTINGS)
        : resolveAtcGatePolicy(base, DEFAULT_SAP_WORKFLOW_SETTINGS);
    const variantFallback =
      selectedProfile?.defaultCheckVariant && !base.atcCheckVariant
        ? selectedProfile.defaultCheckVariant
        : base.atcCheckVariant;
    return {
      ...base,
      ...resolvedAtcPolicy,
      atcCheckVariant: variantFallback,
    };
  })();
  const effectiveUi: SapUiPreferences =
    selectedProjectId === SAP_SCOPE_ALL_PROJECTS && projectSettings === null
      ? {
          ...resolveSapUiPreferences(projectSettings),
          ...storeUi,
        }
      : resolveSapUiPreferences(projectSettings);

  const orderedEnvStates: readonly SapEnvironmentSettingsState[] = (() => {
    const ordered: SapEnvironmentSettingsState[] = [];
    for (const env of scopeEnvironments) {
      const stored = envStatesById[env.environmentId];
      if (env.environmentId === activeConnection.environmentId && snapshot !== null) {
        ordered.push({
          environmentId: env.environmentId,
          label: env.label,
          isLocal: env.isLocal,
          online: env.online,
          kind: env.kind,
          snapshot,
          workflow: effectiveWorkflow,
          ui: effectiveUi,
          selectedProfileId: selectedProfile?.id ?? null,
        });
      } else if (stored) {
        ordered.push(stored);
      }
    }
    return ordered;
  })();

  const mixedFields: SapMixedFieldsMap =
    isAllEnvironments && orderedEnvStates.length >= 2
      ? computeSapMixedFields(orderedEnvStates)
      : {};

  const targetEnvironmentsForWrite = (): readonly SapScopeEnvironmentOption[] =>
    isAllEnvironments
      ? scopeEnvironments.filter((env) => env.online !== false)
      : activeScopeEnv
        ? [activeScopeEnv]
        : [];

  const run = (label: string, action: () => Promise<void>) => {
    if (pending) return;
    setPending(label);
    setError("");
    setMessage("");
    void (async () => {
      try {
        await action();
      } catch (failure) {
        setError(messageOf(failure, "Операция не выполнена."));
      } finally {
        setPending("");
      }
    })();
  };

  const persistPreferencesToTargets = (
    nextWorkflow: SapWorkflowSettings,
    nextUi: SapUiPreferences,
  ) => {
    if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
      useSapStore.getState().setWorkflowSettings(nextWorkflow);
      useSapStore.getState().setUiPreferences(nextUi);
    }
    const targets = targetEnvironmentsForWrite();
    const activeQuery = resolveProjectQueryForEnv(activeConnection.environmentId);
    void (async () => {
      try {
        const saved = await client.request("sap.projectSettings.set", {
          ...activeQuery,
          isSapRepository: projectSettings?.isSapRepository ?? true,
          defaultProfileId: projectSettings?.defaultProfileId ?? (selectedProfile?.id || null),
          autoAttachWorktrees: projectSettings?.autoAttachWorktrees ?? false,
          workflow: nextWorkflow,
          ui: nextUi,
        });
        setProjectSettings(saved);
        const peerTargets = targets.filter(
          (env) => env.environmentId !== activeConnection.environmentId,
        );
        if (peerTargets.length > 0) {
          await Promise.allSettled(
            peerTargets.map(async (env) => {
              const peerClient = getClientForEnvironment(env);
              if (!peerClient) return;
              const peerQuery = resolveProjectQueryForEnv(env.environmentId);
              const existingPeer = envStatesById[env.environmentId];
              await peerClient.request("sap.projectSettings.set", {
                ...peerQuery,
                isSapRepository: true,
                defaultProfileId: existingPeer?.selectedProfileId ?? null,
                autoAttachWorktrees: false,
                workflow: nextWorkflow,
                ui: nextUi,
              });
            }),
          );
          setEnvStatesById((current) => {
            const next: Record<string, SapEnvironmentSettingsState> = { ...current };
            for (const env of targets) {
              const existing = next[env.environmentId];
              if (existing) {
                next[env.environmentId] = {
                  ...existing,
                  workflow: nextWorkflow,
                  ui: nextUi,
                };
              }
            }
            return next;
          });
        }
      } catch (failure) {
        setError(messageOf(failure, "Не удалось сохранить настройки SAP ADE."));
      }
    })();
  };

  const handleSyncedProfileSnapshot = (envId: string, updated: SapSettingsSnapshot) => {
    if (envId === activeConnection.environmentId) {
      setSnapshot(updated);
    }
    setEnvStatesById((current) => {
      const existing = current[envId];
      if (!existing) return current;
      return {
        ...current,
        [envId]: { ...existing, snapshot: updated },
      };
    });
  };

  const resolveSyncProfile = (
    envId: string,
    targetSnapshot: SapSettingsSnapshot | null,
    selectedId: string | null | undefined,
  ): SettingsProfile | null => {
    if (envId === activeConnection.environmentId) {
      return selectedProfile ?? null;
    }
    return (
      targetSnapshot?.profiles.find((p) => p.id === selectedId) ??
      targetSnapshot?.profiles[0] ??
      null
    );
  };

  const profileForEnvironmentState = (
    envState: SapEnvironmentSettingsState,
  ): SettingsProfile | null => {
    if (envState.environmentId === activeConnection.environmentId && selectedProfile) {
      return selectedProfile;
    }
    const profiles = envState.snapshot.profiles ?? [];
    return (
      profiles.find((profile) => profile.id === envState.selectedProfileId) ?? profiles[0] ?? null
    );
  };

  const reportProfileSyncError = (failure: AtcProfileSyncFailure) => {
    setError(
      `Не удалось синхронизировать профиль SAP (${failure.envId}): ${messageOf(
        failure.cause,
        "ошибка сохранения профиля",
      )}. Изменения пути не сохранены в профиле.`,
    );
  };

  const syncTargetsProfileAtc = (
    nextWorkflow: SapWorkflowSettings,
    architecturePathOverride?: string,
  ) => {
    const targets: AtcProfileSyncTarget[] = targetEnvironmentsForWrite().map((env) => {
      const isActive = env.environmentId === activeConnection.environmentId;
      const envState = envStatesById[env.environmentId];
      const targetSnapshot = isActive ? snapshot : (envState?.snapshot ?? null);
      return {
        envId: env.environmentId,
        client: getClientForEnvironment(env) ?? client,
        snapshot: targetSnapshot,
        profile: resolveSyncProfile(env.environmentId, targetSnapshot, envState?.selectedProfileId),
        workflow: nextWorkflow,
        ...(architecturePathOverride !== undefined
          ? { architecturePath: architecturePathOverride }
          : {}),
      };
    });
    return profileSyncRef.current.enqueue(
      targets,
      handleSyncedProfileSnapshot,
      reportProfileSyncError,
    );
  };

  const handleWorkflowChange = (patch: Partial<SapWorkflowSettings>) => {
    const nextAtcPolicy = hasAtcGatePolicyFields(patch)
      ? resolveAtcGatePolicy(patch, effectiveWorkflow)
      : resolveAtcGatePolicy(effectiveWorkflow);
    const nextWorkflow: SapWorkflowSettings = {
      ...effectiveWorkflow,
      ...patch,
      ...nextAtcPolicy,
    };
    persistPreferencesToTargets(nextWorkflow, effectiveUi);
    if (hasAtcGatePolicyFields(patch)) {
      void syncTargetsProfileAtc(nextWorkflow);
    }
  };

  const handleArchitecturePathCommit = (path: string): Promise<boolean> => {
    const architectureRulesPath = normalizeArchitectureRulesPath(path);
    const nextWorkflow: SapWorkflowSettings = { ...effectiveWorkflow, architectureRulesPath };
    persistPreferencesToTargets(nextWorkflow, effectiveUi);
    const sync = selectedProfile
      ? syncTargetsProfileAtc(nextWorkflow, architectureRulesPath)
      : Promise.resolve([]);
    return sync.then((failures) => failures.length === 0);
  };

  const handleOpenArchitectureRules = (path: string) => {
    if (!selectedProfile) {
      setError("Выберите профиль SAP, чтобы открыть архитектурные правила.");
      return;
    }
    setArchitectureRulesPath(normalizeArchitectureRulesPath(path));
    setArchitectureRulesOpen(true);
  };

  const handleAtcVariantCommit = (variant: string) => {
    const nextWorkflow: SapWorkflowSettings = {
      ...effectiveWorkflow,
      atcCheckVariant: variant.trim(),
    };
    void syncTargetsProfileAtc(nextWorkflow);
  };

  const handleUiChange = (patch: Partial<SapUiPreferences>) => {
    const nextUi: SapUiPreferences = { ...effectiveUi, ...patch };
    persistPreferencesToTargets(effectiveWorkflow, nextUi);
  };

  const fanOutAdapterSetting = async (update: {
    readonly agentMcp?: boolean | undefined;
    readonly timeoutSeconds?: number | undefined;
  }): Promise<void> => {
    if (!isAllEnvironments) return;
    const peers = targetEnvironmentsForWrite().filter(
      (env) => env.environmentId !== activeConnection.environmentId,
    );
    if (peers.length === 0) return;
    await Promise.allSettled(
      peers.map(async (env) => {
        const peerClient = getClientForEnvironment(env);
        if (!peerClient) return;
        const peerState = envStatesById[env.environmentId];
        if (update.agentMcp !== undefined) {
          await peerClient.request("sap.settingsSetAgentMcp", { enabled: update.agentMcp });
        }
        if (update.timeoutSeconds !== undefined && peerState) {
          const updated = await peerClient.request("sap.settingsSetAdapter", {
            revision: peerState.snapshot.revision,
            timeoutSeconds: update.timeoutSeconds,
          });
          setEnvStatesById((current) => {
            const existing = current[env.environmentId];
            if (!existing) return current;
            return {
              ...current,
              [env.environmentId]: { ...existing, snapshot: updated },
            };
          });
        } else if (update.agentMcp !== undefined) {
          setEnvStatesById((current) => {
            const existing = current[env.environmentId];
            if (!existing) return current;
            return {
              ...current,
              [env.environmentId]: {
                ...existing,
                snapshot: { ...existing.snapshot, agentMcp: update.agentMcp },
              },
            };
          });
        }
      }),
    );
  };

  const applyFieldFromSourceEnvironment = async (
    fieldKey: SapSettingFieldKey,
    sourceEnvironmentId: string,
  ): Promise<void> => {
    const sourceState = orderedEnvStates.find((env) => env.environmentId === sourceEnvironmentId);
    if (!sourceState) return;
    const sourceProfile = profileForEnvironmentState(sourceState);
    const sourceArchitecturePath = resolveEffectiveArchitecturePath(
      sourceProfile?.architecturePath,
      sourceState.workflow.architectureRulesPath,
    );
    const targets = scopeEnvironments.filter((env) => env.online !== false);
    setMixedBusyField(fieldKey);
    setError("");
    try {
      if (fieldKey === "landscape") {
        const sourceOption = scopeEnvironments.find(
          (env) => env.environmentId === sourceEnvironmentId,
        );
        const sourceClient = sourceOption ? getClientForEnvironment(sourceOption) : null;
        if (!sourceClient) return;
        const exported = await sourceClient.request("sap.sync.exportSnapshot", {
          includeProjectSettings: false,
          includePolicies: true,
        });
        await Promise.all(
          targets
            .filter((env) => env.environmentId !== sourceEnvironmentId)
            .map(async (env) => {
              const targetClient = getClientForEnvironment(env);
              if (!targetClient) return;
              await targetClient.request("sap.sync.importSnapshot", {
                snapshot: exported.snapshot,
                strategy: "prefer-incoming",
                dryRun: false,
              });
              const refreshed = await targetClient.request("sap.settings", {});
              if (env.environmentId === activeConnection.environmentId) {
                setSnapshot(refreshed);
              }
              setEnvStatesById((current) => {
                const existing = current[env.environmentId];
                if (!existing) return current;
                return {
                  ...current,
                  [env.environmentId]: { ...existing, snapshot: refreshed },
                };
              });
            }),
        );
        setMessage(`Профили ландшафта применены ко всем окружениям из «${sourceState.label}».`);
        return;
      }

      if (fieldKey === "agentMcp") {
        const enabled = sourceState.snapshot.agentMcp === true;
        await Promise.all(
          targets.map(async (env) => {
            const targetClient = getClientForEnvironment(env);
            if (!targetClient) return;
            await targetClient.request("sap.settingsSetAgentMcp", { enabled });
          }),
        );
        if (snapshot) setSnapshot({ ...snapshot, agentMcp: enabled });
        setEnvStatesById((current) => {
          const next: Record<string, SapEnvironmentSettingsState> = { ...current };
          for (const env of targets) {
            const existing = next[env.environmentId];
            if (existing) {
              next[env.environmentId] = {
                ...existing,
                snapshot: { ...existing.snapshot, agentMcp: enabled },
              };
            }
          }
          return next;
        });
        setMessage("Настройка MCP применена ко всем окружениям.");
        return;
      }

      if (fieldKey === "timeoutSeconds") {
        const timeoutSeconds = sourceState.snapshot.timeoutSeconds;
        await Promise.all(
          targets.map(async (env) => {
            const targetClient = getClientForEnvironment(env);
            const state = orderedEnvStates.find((item) => item.environmentId === env.environmentId);
            if (!targetClient || !state) return;
            const updated = await targetClient.request("sap.settingsSetAdapter", {
              revision: state.snapshot.revision,
              timeoutSeconds,
            });
            if (env.environmentId === activeConnection.environmentId) {
              setSnapshot(updated);
            }
            setEnvStatesById((current) => {
              const existing = current[env.environmentId];
              if (!existing) return current;
              return {
                ...current,
                [env.environmentId]: { ...existing, snapshot: updated },
              };
            });
          }),
        );
        setMessage("Таймаут запросов SAP применён ко всем окружениям.");
        return;
      }

      if (fieldKey === "prWritingStyle") {
        const nextStyle = sourceState.snapshot.prWritingStyle ?? {
          mode: "inherit" as const,
          customInstructions: "",
        };
        await Promise.all(
          targets.map(async (env) => {
            const targetClient = getClientForEnvironment(env);
            const state = orderedEnvStates.find((item) => item.environmentId === env.environmentId);
            if (!targetClient || !state) return;
            const res = await targetClient.request("sap.settingsSetPrWritingStyle", {
              revision: state.snapshot.revision,
              mode: nextStyle.mode,
              customInstructions: nextStyle.customInstructions,
            });
            const updatedSnapshot = res.snapshot ?? {
              ...state.snapshot,
              ...(res.revision !== undefined ? { revision: res.revision } : {}),
              prWritingStyle: res.prWritingStyle ?? nextStyle,
              ...(res.effectivePrWritingStyle
                ? { effectivePrWritingStyle: res.effectivePrWritingStyle }
                : {}),
            };
            if (env.environmentId === activeConnection.environmentId) {
              setSnapshot(updatedSnapshot);
            }
            setEnvStatesById((current) => {
              const existing = current[env.environmentId];
              if (!existing) return current;
              return {
                ...current,
                [env.environmentId]: { ...existing, snapshot: updatedSnapshot },
              };
            });
          }),
        );
        setMessage("Инструкции для текстов SAP PR применены ко всем окружениям.");
        return;
      }

      const workflowPatch = ((): Partial<SapWorkflowSettings> => {
        switch (fieldKey) {
          case "atcCheck": {
            const policy = resolveAtcGatePolicy(sourceState.workflow);
            return {
              atcGateMode: policy.atcGateMode,
              atcGateThreshold: policy.atcGateThreshold,
              atcGateAction: policy.atcGateAction,
              atcCheckVariant: sourceState.workflow.atcCheckVariant,
            };
          }
          case "architectureRules":
            return {
              architectureRulesEnabled: sourceState.workflow.architectureRulesEnabled,
              architectureRulesPath: sourceArchitecturePath,
            };
          case "abapUnitGateMode":
            return { abapUnitGateMode: sourceState.workflow.abapUnitGateMode };
          case "autoGroup":
            return {
              autoGroupEnabled: sourceState.workflow.autoGroupEnabled,
              autoGroupMode: sourceState.workflow.autoGroupMode,
            };
          case "autoSettle":
            return {
              autoSettleTrigger: sourceState.workflow.autoSettleTrigger,
              autoSettleAction: sourceState.workflow.autoSettleAction,
            };
          case "agentSyncEnabled":
            return { agentSyncEnabled: sourceState.workflow.agentSyncEnabled };
          case "concurrentEditMode":
            return { concurrentEditMode: sourceState.workflow.concurrentEditMode };
          default:
            return {};
        }
      })();

      const uiPatch = ((): Partial<SapUiPreferences> => {
        switch (fieldKey) {
          case "diffAndSe16":
            return {
              diffLayout: sourceState.ui.diffLayout,
              se16RowLimit: sourceState.ui.se16RowLimit,
            };
          case "collapsePublicationSteps":
            return { collapsePublicationSteps: sourceState.ui.collapsePublicationSteps };
          default:
            return {};
        }
      })();

      let profileSyncFailed = false;
      await Promise.all(
        targets.map(async (env) => {
          const targetClient = getClientForEnvironment(env);
          const state = orderedEnvStates.find((item) => item.environmentId === env.environmentId);
          if (!targetClient || !state) return;
          const nextWorkflow: SapWorkflowSettings = { ...state.workflow, ...workflowPatch };
          const nextUi: SapUiPreferences = { ...state.ui, ...uiPatch };
          const query = resolveProjectQueryForEnv(env.environmentId);
          const saved = await targetClient.request("sap.projectSettings.set", {
            ...query,
            isSapRepository: true,
            defaultProfileId: state.selectedProfileId ?? null,
            autoAttachWorktrees: false,
            workflow: nextWorkflow,
            ui: nextUi,
          });
          if (env.environmentId === activeConnection.environmentId) {
            setProjectSettings(saved);
            if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
              useSapStore.getState().setWorkflowSettings(nextWorkflow);
              useSapStore.getState().setUiPreferences(nextUi);
            }
          }
          setEnvStatesById((current) => {
            const existing = current[env.environmentId];
            if (!existing) return current;
            return {
              ...current,
              [env.environmentId]: { ...existing, workflow: nextWorkflow, ui: nextUi },
            };
          });
          if (fieldKey === "architectureRules") {
            const failures = await profileSyncRef.current.enqueue(
              [
                {
                  envId: env.environmentId,
                  client: targetClient,
                  snapshot: state.snapshot,
                  profile: resolveSyncProfile(
                    env.environmentId,
                    state.snapshot,
                    state.selectedProfileId,
                  ),
                  workflow: nextWorkflow,
                  architecturePath: architecturePathForProfile(sourceArchitecturePath),
                },
              ],
              handleSyncedProfileSnapshot,
              reportProfileSyncError,
            );
            if (failures.length > 0) profileSyncFailed = true;
          }
          if (fieldKey === "atcCheck") {
            void profileSyncRef.current.enqueue(
              [
                {
                  envId: env.environmentId,
                  client: targetClient,
                  snapshot: state.snapshot,
                  profile: resolveSyncProfile(
                    env.environmentId,
                    state.snapshot,
                    state.selectedProfileId,
                  ),
                  workflow: nextWorkflow,
                },
              ],
              handleSyncedProfileSnapshot,
              reportProfileSyncError,
            );
          }
        }),
      );
      if (!profileSyncFailed) {
        setMessage(`Значение из «${sourceState.label}» применено ко всем окружениям.`);
      }
    } catch (failure) {
      setError(messageOf(failure, "Не удалось синхронизировать настройку между окружениями."));
    } finally {
      setMixedBusyField(null);
    }
  };

  const handleApplyMixedToAll = (fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => {
    void applyFieldFromSourceEnvironment(fieldKey, sourceEnvironmentId);
  };

  const handleResetMixed = (fieldKey: SapSettingFieldKey) => {
    const primaryEnvId =
      orderedEnvStates.find((env) => env.isLocal)?.environmentId ?? activeConnection.environmentId;
    void applyFieldFromSourceEnvironment(fieldKey, primaryEnvId);
  };

  const refresh = () => {
    const previous = snapshot;
    if (!previous) return;
    run("Загружаем настройки SAP", async () => {
      const next = await client.request("sap.settings", {});
      setSnapshot(next);
      if (editor && next.revision !== previous.revision) {
        const rebased = rebaseProfileEditor(editor, login, previous.revision, next);
        if (rebased.error) {
          setError(rebased.error);
          return;
        }
        if (rebased.editor) setEditor(rebased.editor);
        setMessage(
          "Актуальные настройки загружены. Проверьте изменения в форме перед сохранением.",
        );
        return;
      }
      setMessage("Актуальные настройки загружены.");
    });
  };

  const beginEdit = (profile: SettingsProfile) => {
    setEnvEditor(null);
    setEnvFieldErrors({});
    setEditor(createEditor(profile, snapshot));
    setLogin(emptyLogin);
    setFieldErrors({});
    setError("");
    setMessage("");
    if (profile.git?.projectId) void loadBranches(profile.git.projectId);
  };

  const beginConfigureEnv = (profile: SettingsProfile, env: SapEnvironment) => {
    if (env === "DEV") {
      beginEdit(profile);
      return;
    }
    setEditor(null);
    setFieldErrors({});
    setEnvEditor(createEnvEditor(profile, env, snapshot));
    setEnvFieldErrors({});
    setError("");
    setMessage("");
  };

  const toggleProdCapability = (
    profile: SettingsProfile,
    key: SapLandscapeCapabilityKey,
    enabled: boolean,
  ) => {
    if (!snapshot || savingEnv !== null) return;
    const prod = resolveProfileEnvironment(profile, "PRD");
    if (!prod) return;
    const nextCapabilities = { ...prod.capabilities, [key]: enabled };
    setSavingEnv("PRD");
    setError("");
    void (async () => {
      try {
        const next = await client.request("sap.settingsSaveEnvironment", {
          revision: snapshot.revision,
          profileId: profile.id,
          env: "PRD",
          environment: {
            system: prod.system,
            client: prod.client,
            baseUrl: prod.baseUrl,
            enabled: prod.enabled,
            credentialMode: prod.credentialMode,
            ...(prod.userFile ? { userFile: prod.userFile } : {}),
            ...(prod.passwordFile ? { passwordFile: prod.passwordFile } : {}),
            capabilities: nextCapabilities,
          },
          verify: false,
        });
        setSnapshot(next);
      } catch (failure) {
        setError(messageOf(failure, "Не удалось обновить права контура PRD."));
      } finally {
        setSavingEnv(null);
      }
    })();
  };

  const applyCatalog = (baseUrl: string) => {
    catalogAbort.current?.abort();
    const controller = new AbortController();
    catalogAbort.current = controller;
    setCatalogLoading(true);
    setError("");
    void (async () => {
      try {
        const result = await client.request(
          "sap.settingsCatalog",
          { baseUrl, refresh: true },
          { signal: controller.signal, timeoutMs: 45_000 },
        );
        if (controller.signal.aborted) return;
        const systems = Array.isArray(result.systems) ? result.systems : [];
        setCatalogTruncated(false);
        setEditor((current) => {
          if (!current || current.draft.baseUrl !== baseUrl) return current;
          const chosen = systems.find(
            (system) =>
              system.id === current.draft.system && system.client === current.draft.client,
          );
          const suggested =
            baseUrl.replace(/\/+$/u, "") === defaultGateway
              ? systems.find((system) => system.id === defaultSystem)
              : systems.length === 1
                ? systems[0]
                : undefined;
          const draft =
            current.manual || chosen
              ? current.draft
              : suggested
                ? applySelectedSystem(suggested, current.draft, current.systems)
                : { ...current.draft, client: "", system: "" };
          return { ...current, draft, systems };
        });
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(messageOf(failure, "Не удалось загрузить каталог систем."));
        }
      } finally {
        if (catalogAbort.current === controller) {
          catalogAbort.current = null;
          if (!controller.signal.aborted) setCatalogLoading(false);
        }
      }
    })();
  };

  const beginCreate = () => {
    setEnvEditor(null);
    setEnvFieldErrors({});
    const next = createEditor(undefined, snapshot);
    setEditor(next);
    setLogin(emptyLogin);
    setFieldErrors({});
    setError("");
    setMessage("");
    if (!gatewayError(next.draft.baseUrl)) applyCatalog(next.draft.baseUrl);
  };

  const closeEditor = () => {
    testAbort.current?.abort();
    testAbort.current = null;
    setTestBusy(false);
    catalogAbort.current?.abort();
    catalogAbort.current = null;
    setCatalogLoading(false);
    for (const controller of branchAbort.current.values()) controller.abort();
    branchAbort.current.clear();
    setEditor(null);
    setEnvEditor(null);
    setEnvFieldErrors({});
    setLogin(emptyLogin);
    setFieldErrors({});
    setBranches({});
    setProjectSearch("");
    setBranchSearch("");
    setSystemSearch("");
  };

  const requestCloseEditor = () => {
    if (editorHasDraft(editor, login)) setLeaveConfirm(true);
    else closeEditor();
  };

  const save = (verify: boolean) => {
    if (!editor || !snapshot) return;
    const errors = validateProfileDraft(editor, login);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    if (editor.credentialMode === "stored" && !storedAllowed) {
      setError(
        policy === "file-fallback" && isPrdDraft
          ? "Для PRD-профилей сохранение пароля в файл 0600 запрещено. Используйте хранилище T3Code, 1Password или файлы реквизитов."
          : "Хранилище паролей недоступно. Выберите файлы реквизитов.",
      );
      return;
    }
    run(verify ? "Проверяем чтение и сохраняем профиль" : "Сохраняем профиль SAP", async () => {
      try {
        const previousIds = new Set((snapshot.profiles ?? []).map((item) => item.id));
        const next = await client.request("sap.settingsSaveProfile", {
          profile: buildProfileInput(editor, login),
          revision: snapshot.revision,
          verify,
        });
        setSnapshot(next);
        const created = (next.profiles ?? []).find((item) => !previousIds.has(item.id));
        if (created) {
          setSelectedProfileId(created.id);
        }
        closeEditor();
        setMessage(verify ? "Профиль сохранён. Чтение подтверждено." : "Профиль сохранён.");
      } catch (failure) {
        if (failure instanceof SapRpcError) {
          const next = await client.request("sap.settings", {});
          if (next.revision !== snapshot.revision) {
            setSnapshot(next);
            const rebased = rebaseProfileEditor(editor, login, snapshot.revision, next);
            if (rebased.error) {
              setError(rebased.error);
              return;
            }
            if (rebased.editor) {
              setEditor(rebased.editor);
              setMessage(
                "Актуальные настройки загружены. Проверьте изменения в форме перед сохранением.",
              );
              return;
            }
          }
        }
        throw failure;
      }
    });
  };

  const testEnvConnection = () => {
    if (!envEditor || testBusy) return;
    const errors = validateEnvEditor(envEditor);
    setEnvFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const controller = new AbortController();
    testAbort.current = controller;
    setTestBusy(true);
    setError("");
    setMessage("");
    const request = buildEnvTestRequest(envEditor);
    void (async () => {
      try {
        const result = await client.request("sap.settingsTest", request, {
          signal: controller.signal,
          timeoutMs: 45_000,
        });
        if (controller.signal.aborted) return;
        if (result.connected) {
          setEnvEditor((current) => (current ? { ...current, tested: true } : current));
          setMessage("Чтение подтверждено.");
        } else {
          setEnvEditor((current) => (current ? { ...current, tested: false } : current));
          setError("Проверка входа не прошла.");
        }
      } catch (failure) {
        if (testAbort.current === controller && !controller.signal.aborted) {
          setEnvEditor((current) => (current ? { ...current, tested: false } : current));
          setError(messageOf(failure, "Проверка входа не прошла."));
        }
      } finally {
        if (testAbort.current === controller) {
          testAbort.current = null;
          if (!controller.signal.aborted) setTestBusy(false);
        }
      }
    })();
  };

  const saveEnv = (verify: boolean) => {
    if (!envEditor || !snapshot) return;
    const errors = validateEnvEditor(envEditor);
    setEnvFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const envLabel = formatEnvLabel(envEditor.env);
    run(`Сохраняем контур ${envLabel}`, async () => {
      const next = await client.request("sap.settingsSaveEnvironment", {
        revision: snapshot.revision,
        profileId: envEditor.profileId,
        env: envEditor.env,
        environment: {
          system: envEditor.system.trim(),
          client: envEditor.client.trim(),
          baseUrl: envEditor.baseUrl.trim(),
          enabled: true,
          credentialMode: envEditor.credentialMode,
          ...(envEditor.credentialMode === "files"
            ? {
                userFile: envEditor.files.userFile.trim(),
                passwordFile: envEditor.files.passwordFile.trim(),
              }
            : envEditor.login.user || envEditor.login.password
              ? { credentials: envEditor.login }
              : {}),
          capabilities: envEditor.capabilities,
        },
        verify,
      });
      setSnapshot(next);
      closeEditor();
      setMessage(`Контур ${envLabel} сохранён.`);
    });
  };

  const confirmDeleteEnv = () => {
    if (!deleteEnvTarget || !snapshot) return;
    const envLabel = formatEnvLabel(deleteEnvTarget.env);
    run(`Удаляем контур ${envLabel}`, async () => {
      const next = await client.request("sap.settingsDeleteEnvironment", {
        revision: snapshot.revision,
        profileId: deleteEnvTarget.profileId,
        env: deleteEnvTarget.env,
        confirmed: true,
      });
      setSnapshot(next);
      setDeleteEnvTarget(null);
      closeEditor();
      setMessage(`Контур ${envLabel} удалён.`);
    });
  };

  const duplicateProfile = (profile: SettingsProfile) => {
    if (!snapshot) return;
    const previousIds = new Set((snapshot.profiles ?? []).map((item) => item.id));
    run("Копируем профиль SAP", async () => {
      const next = await client.request("sap.settingsDuplicateProfile", {
        id: profile.id,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      const copy = (next.profiles ?? []).find((item) => !previousIds.has(item.id));
      if (copy) {
        setSelectedProfileId(copy.id);
        setEditor(createEditor(copy, next));
        setLogin(emptyLogin);
        setFieldErrors({});
        if (copy.git?.projectId) void loadBranches(copy.git.projectId);
      }
      setMessage("Копия профиля создана.");
    });
  };

  const setDefault = (profile: SettingsProfile) => {
    if (!snapshot || !profile.git) return;
    run("Назначаем Git-проект по умолчанию", async () => {
      const next = await client.request("sap.settingsSetDefault", {
        git: profile.git,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      setMessage(`Git-проект профиля «${profile.label}» назначен по умолчанию.`);
    });
  };

  const duplicate = () => {
    if (!editor?.original || !snapshot) return;
    const original = editor.original;
    const previousIds = new Set((snapshot.profiles ?? []).map((item) => item.id));
    run("Копируем профиль SAP", async () => {
      const next = await client.request("sap.settingsDuplicateProfile", {
        id: original.id,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      const copy = (next.profiles ?? []).find((item) => !previousIds.has(item.id));
      if (copy) {
        setSelectedProfileId(copy.id);
        setEditor(createEditor(copy, next));
        setLogin(emptyLogin);
        setFieldErrors({});
        if (copy.git?.projectId) void loadBranches(copy.git.projectId);
      }
      setMessage("Копия профиля создана.");
    });
  };

  const confirmDelete = () => {
    if (!deleteTarget || !snapshot) return;
    const deletedId = deleteTarget.id;
    run("Удаляем профиль SAP", async () => {
      const next = await client.request("sap.settingsDeleteProfile", {
        confirmed: true,
        id: deletedId,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      setDeleteTarget(null);
      closeEditor();
      setSelectedProfileId(next.profiles?.[0]?.id ?? "");
      if (isDetailView && deletedId === activeDetailProfileId) {
        navigateSection("landscape");
      }
      setMessage("Профиль удалён.");
    });
  };

  const importProfiles = () => {
    if (!snapshot) return;
    run("Переносим профили из прежних настроек", async () => {
      const next = await client.request("sap.settingsImport", {
        revision: snapshot.revision,
      });
      setSnapshot(next);
      setImportConfirm(false);
      if (!selectedProfileId && next.profiles?.[0]?.id) {
        setSelectedProfileId(next.profiles[0].id);
      }
      setMessage("Перенос профилей завершён.");
    });
  };

  const loadCatalog = () => {
    if (!editor) return;
    const urlError = gatewayError(editor.draft.baseUrl);
    if (urlError) {
      setFieldErrors((current) => ({ ...current, baseUrl: urlError }));
      return;
    }
    setFieldErrors((current) => {
      const { baseUrl: _baseUrl, ...rest } = current;
      return rest;
    });
    applyCatalog(editor.draft.baseUrl);
  };

  const loadBranches = (projectId: string) => {
    if (!projectId) return;
    branchAbort.current.get(projectId)?.abort();
    const controller = new AbortController();
    branchAbort.current.set(projectId, controller);
    void (async () => {
      try {
        const catalog = await client.request(
          "sap.settingsBranches",
          { projectId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setBranches((current) => ({ ...current, [projectId]: catalog }));
      } catch {
        if (!controller.signal.aborted) {
          setBranches((current) => ({
            ...current,
            [projectId]: { branches: [], currentBranch: null },
          }));
        }
      } finally {
        if (branchAbort.current.get(projectId) === controller) {
          branchAbort.current.delete(projectId);
        }
      }
    })();
  };

  const testConnection = () => {
    if (!editor || testBusy) return;
    const errors = validateProfileDraft(editor, login);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const controller = new AbortController();
    testAbort.current = controller;
    setTestBusy(true);
    setError("");
    setMessage("");
    void (async () => {
      try {
        const result = await client.request(
          "sap.settingsTest",
          { profile: buildProfileInput(editor, login) },
          { signal: controller.signal, timeoutMs: 45_000 },
        );
        if (controller.signal.aborted) return;
        if (result.connected) {
          setEditor((current) => (current ? { ...current, tested: true } : current));
          setMessage("Чтение подтверждено.");
        } else {
          setEditor((current) => (current ? { ...current, tested: false } : current));
          setError("Проверка входа не прошла.");
        }
      } catch (failure) {
        if (testAbort.current === controller && !controller.signal.aborted) {
          setEditor((current) => (current ? { ...current, tested: false } : current));
          setError(messageOf(failure, "Проверка входа не прошла."));
        }
      } finally {
        if (testAbort.current === controller) {
          testAbort.current = null;
          if (!controller.signal.aborted) setTestBusy(false);
        }
      }
    })();
  };

  const cancelTest = () => {
    testAbort.current?.abort();
    testAbort.current = null;
    setTestBusy(false);
  };

  const changeDraft = (draft: SettingsDraft) => {
    setEditor((current) => (current ? { ...current, draft, tested: false } : current));
    setFieldErrors({});
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight settings tests and catalog/branch requests when the page unmounts
  useEffect(() => {
    return () => {
      testAbort.current?.abort();
      catalogAbort.current?.abort();
      for (const controller of branchAbort.current.values()) controller.abort();
    };
  }, []);

  const profileOptions = profiles.map((item) => ({
    value: item.id,
    label: `Профиль: ${item.label}`,
  }));

  const section = props.section;
  const activeDetailProfileId = props.profileId;
  const detailProfile = activeDetailProfileId
    ? (profiles.find((item) => item.id === activeDetailProfileId) ?? null)
    : null;
  const isDetailView = section === "landscape" && Boolean(activeDetailProfileId);

  const navigateSection = (
    target: SapSettingsSectionId,
    opts?: { readonly profileId?: string | undefined },
  ) => {
    if (props.onNavigateSection) {
      props.onNavigateSection(target, opts);
      return;
    }
    if (opts?.profileId) {
      setSelectedProfileId(opts.profileId);
      const found = profiles.find((item) => item.id === opts.profileId);
      if (found) beginEdit(found);
    }
  };

  const refreshAction = (
    <SapButton
      disabled={Boolean(pending)}
      onClick={refresh}
      pending={Boolean(pending)}
      pendingLabel="Обновляем…"
      size="xs"
      variant="ghost"
    >
      <RefreshCwIcon aria-hidden />
      Обновить
    </SapButton>
  );

  const sectionMeta = ((): { readonly title: string; readonly description: string } => {
    switch (section) {
      case "landscape":
        return {
          title: "Профили и ландшафт",
          description: "Профили подключений SAP и их контуры.",
        };
      case "checks":
        return {
          title: "Проверки SAP PR",
          description:
            "Что Takt проверяет после активации объектов в DEV и перед продвижением SAP PR.",
        };
      case "automation":
        return {
          title: "Автоматизация и агент",
          description: "Поведение чатов, веток, интерфейса и тексты SAP PR.",
        };
      case "reporting":
        return {
          title: "Отчётность об ошибках",
          description: "Отправка обезличенных отчётов о сбоях Takt в GitLab.",
        };
      case "advanced":
        return {
          title: "Дополнительно",
          description: "Адаптер, секреты и перенос снимка настроек.",
        };
      default:
        return { title: "SAP ADE", description: "" };
    }
  })();

  const handleSavePrWritingStyle = async (next: {
    readonly mode: "inherit" | "custom";
    readonly customInstructions: string;
  }) => {
    if (!client) return;
    setError("");
    const applyToTargets =
      selectedEnvironmentId === SAP_SCOPE_ALL_ENVIRONMENTS && scopeEnvironments.length > 1
        ? scopeEnvironments.filter((env) => env.online !== false && env.connection)
        : [
            {
              environmentId: activeConnection.environmentId,
              label: activeConnection.environmentId,
              connection: activeConnection,
            },
          ];
    await Promise.all(
      applyToTargets.map(async (env) => {
        const targetClient =
          env.environmentId === activeConnection.environmentId
            ? client
            : getClientForEnvironment(env);
        if (!targetClient) return;
        const envSnapshot =
          env.environmentId === activeConnection.environmentId
            ? snapshot
            : envStatesById[env.environmentId]?.snapshot;
        const res = await targetClient.request("sap.settingsSetPrWritingStyle", {
          ...(envSnapshot ? { revision: envSnapshot.revision } : {}),
          mode: next.mode,
          customInstructions: next.customInstructions,
        });
        const updatedSnapshot =
          res.snapshot ??
          (envSnapshot
            ? {
                ...envSnapshot,
                ...(res.revision !== undefined ? { revision: res.revision } : {}),
                prWritingStyle: res.prWritingStyle ?? next,
                ...(res.effectivePrWritingStyle
                  ? { effectivePrWritingStyle: res.effectivePrWritingStyle }
                  : {}),
              }
            : undefined);
        if (updatedSnapshot) {
          if (env.environmentId === activeConnection.environmentId) {
            setSnapshot(updatedSnapshot);
          }
          setEnvStatesById((current) => {
            const existing = current[env.environmentId];
            if (!existing) return current;
            return {
              ...current,
              [env.environmentId]: { ...existing, snapshot: updatedSnapshot },
            };
          });
        }
      }),
    );
  };

  const noProfileHint =
    snapshot && profiles.length === 0 ? (
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/40 px-3.5 py-3 text-xs sm:px-4"
        data-slot="sap-settings-no-profile-hint"
      >
        <span className="text-muted-foreground">
          Сначала добавьте профиль SAP, чтобы применить настройки к системе.
        </span>
        <SapButton onClick={() => navigateSection("landscape")} size="xs" variant="outline">
          Профили и ландшафт
        </SapButton>
      </div>
    ) : null;

  const secretBanner = snapshot ? (
    <SecretProtectionBanner
      fileFallbackAccepted={fileFallbackAccepted}
      hasStoredProfiles={profiles.some((profile) => profile.credentialMode === "stored")}
      headerAction={section === "landscape" && policy === "allowed" ? undefined : refreshAction}
      keyringAvailable={snapshot.keyringAvailable}
      onFileFallbackChange={setFileFallbackAccepted}
      protection={protection ?? snapshot.protection}
    />
  ) : null;

  const diagnosticsSection = (
    <SapSettingsSection title="Диагностика">
      <DiagnosticsSettingsRow
        key={activeConnection.environmentId}
        collect={client ? () => client.request("sap.diagnostics.collect", {}) : null}
      />
    </SapSettingsSection>
  );

  const workflowSectionsProps = {
    atcDefaultVariant,
    atcVariants,
    disabled: Boolean(pending),
    effectivePrWritingStyle: snapshot?.effectivePrWritingStyle,
    mixedBusyField,
    mixedFields,
    onApplyMixedToAll: handleApplyMixedToAll,
    onArchitecturePathCommit: handleArchitecturePathCommit,
    onAtcVariantCommit: handleAtcVariantCommit,
    onOpenArchitectureRules: handleOpenArchitectureRules,
    onResetMixed: handleResetMixed,
    onSavePrWritingStyle: handleSavePrWritingStyle,
    onSelectScopeEnvironment: handleSelectEnvironmentScope,
    onUiChange: handleUiChange,
    onWorkflowChange: handleWorkflowChange,
    prWritingStyle: snapshot?.prWritingStyle,
    profileArchitecturePath: selectedProfile?.architecturePath,
    ui: effectiveUi,
    workflow: effectiveWorkflow,
  };

  const bugReportingSection = snapshot ? (
    <BugReportingSettingsSection
      key={activeConnection.environmentId}
      config={snapshot.bugReporting}
      disabled={Boolean(pending) || !client}
      onCheckGlab={async (params) => {
        if (!client) {
          return {
            ok: false,
            status: "network_error",
            message: "Нет активного подключения к окружению SAP.",
          };
        }
        return await client.request("sap.bugReports.checkGlab", params);
      }}
      onSave={async (next: BugReportingConfig) => {
        if (!client) return;
        setError("");
        try {
          const res = await client.request("sap.settingsSetBugReporting", {
            revision: snapshot.revision,
            mode: next.mode,
            ...(next.gitlabHost !== undefined ? { gitlabHost: next.gitlabHost } : {}),
            ...(next.gitlabProject !== undefined ? { gitlabProject: next.gitlabProject } : {}),
          });
          const nextConfig = res.bugReporting ?? next;
          if (res.snapshot) {
            setSnapshot(res.snapshot);
          } else {
            setSnapshot((current) =>
              current
                ? {
                    ...current,
                    revision: typeof res.revision === "number" ? res.revision : current.revision,
                    bugReporting: nextConfig,
                  }
                : current,
            );
          }
          useSapBugReportStore.getState().setConfig(activeConnection.environmentId, nextConfig);
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : "Не удалось сохранить настройки отправки отчётов об ошибках.",
          );
        }
      }}
    />
  ) : null;

  const adapterCard = snapshot ? (
    <AdapterSettingsCard
      activeWorkspaceId={props.activeWorkspaceId}
      client={client}
      health={
        protection
          ? {
              canOperate: true,
              enabled: true,
              goSidecar: {
                available: sidecarAvailable,
                executable: healthExecutable ?? "",
              },
              ok: true,
              secretProtection: protection,
              version: "unknown",
            }
          : null
      }
      key={`${snapshot.revision}:${snapshot.timeoutSeconds}`}
      mixedBusyField={mixedBusyField}
      mixedFields={mixedFields}
      onAgentMcpChanged={(enabled) => fanOutAdapterSetting({ agentMcp: enabled })}
      onApplyMixedToAll={handleApplyMixedToAll}
      onDetached={() => {
        setMessage("Профиль отвязан от треда.");
      }}
      onFeedback={setMessage}
      onResetMixed={handleResetMixed}
      onSelectScopeEnvironment={handleSelectEnvironmentScope}
      onSnapshot={setSnapshot}
      onTimeoutChanged={(timeoutSeconds) => fanOutAdapterSetting({ timeoutSeconds })}
      snapshot={snapshot}
    />
  ) : null;

  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto bg-background text-foreground"
      data-settings-page-scroll
    >
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-5 pt-6 pb-12 sm:px-6">
        <SapSettingsScopeBar
          disabled={Boolean(pending) || mixedBusyField !== null}
          environments={scopeEnvironments}
          onSelectEnvironment={handleSelectEnvironmentScope}
          onSelectProject={handleSelectProjectScope}
          projects={scopeProjects}
          selectedEnvironmentId={selectedEnvironmentId}
          selectedProjectId={selectedProjectId}
        />

        {!isDetailView || editor ? (
          <div
            className="flex flex-wrap items-start justify-between gap-3 px-1"
            data-slot="sap-settings-header"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <h1 className="font-semibold text-foreground text-lg tracking-tight">
                {sectionMeta.title}
              </h1>
              {sectionMeta.description ? (
                <p className="text-muted-foreground text-xs">{sectionMeta.description}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {section === undefined && profiles.length > 0 && !editor && !envEditor ? (
                <div className="w-44 shrink-0">
                  <SapSelect
                    ariaLabel="Профиль ландшафта SAP"
                    disabled={Boolean(pending)}
                    onValueChange={setSelectedProfileId}
                    options={profileOptions}
                    size="compact"
                    value={selectedProfile?.id ?? ""}
                  />
                </div>
              ) : null}
              {section === "landscape" && !editor && !envEditor ? (
                <>
                  <SapButton
                    disabled={Boolean(pending) || !snapshot}
                    onClick={refresh}
                    pending={Boolean(pending)}
                    pendingLabel="Обновляем…"
                    size="sm"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3.5" />
                    Обновить
                  </SapButton>
                  {(snapshot?.legacyCount ?? 0) > 0 ? (
                    <SapButton
                      disabled={Boolean(pending)}
                      onClick={() => setImportConfirm(true)}
                      size="sm"
                      variant="outline"
                    >
                      <UploadIcon aria-hidden className="size-3.5" />
                      Импорт JSON
                    </SapButton>
                  ) : null}
                  {profiles.length > 0 ? (
                    <SapButton
                      disabled={Boolean(pending) || !snapshot}
                      onClick={beginCreate}
                      size="sm"
                      variant="default"
                    >
                      <PlusIcon aria-hidden className="size-3.5" />
                      Добавить профиль
                    </SapButton>
                  ) : null}
                </>
              ) : null}
              {section === undefined &&
              !editor &&
              !envEditor &&
              (snapshot?.legacyCount ?? 0) > 0 ? (
                <SapButton
                  disabled={Boolean(pending)}
                  onClick={() => setImportConfirm(true)}
                  size="sm"
                  variant="outline"
                >
                  <UploadIcon aria-hidden className="size-3.5" />
                  Импорт JSON
                </SapButton>
              ) : null}
              {section === undefined && !editor && !envEditor ? (
                <SapButton
                  disabled={Boolean(pending) || !snapshot}
                  onClick={beginCreate}
                  size="sm"
                  variant="outline"
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  Добавить
                </SapButton>
              ) : null}
            </div>
          </div>
        ) : null}

        {section === undefined && policy !== "allowed" ? (
          <SecretProtectionBanner
            fileFallbackAccepted={fileFallbackAccepted}
            hasStoredProfiles={profiles.some((profile) => profile.credentialMode === "stored")}
            headerAction={refreshAction}
            keyringAvailable={snapshot?.keyringAvailable ?? false}
            onFileFallbackChange={setFileFallbackAccepted}
            protection={protection ?? snapshot?.protection}
          />
        ) : null}

        {error ? (
          <SapAlert
            onDismiss={errorBanner.clear}
            title={
              section !== undefined && !snapshot
                ? "Не удалось загрузить настройки SAP"
                : "Операция не выполнена"
            }
            tone="danger"
          >
            <div className="space-y-2">
              <p>{error}</p>
              {section !== undefined && !snapshot ? (
                <SapButton onClick={refresh} size="xs" variant="outline">
                  Обновить
                </SapButton>
              ) : null}
            </div>
          </SapAlert>
        ) : null}
        {message ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={messageBanner.seq}
            onDismiss={messageBanner.clear}
            tone="success"
          >
            {message}
          </SapAlert>
        ) : null}

        {loading && !snapshot ? (
          <div className="flex flex-col gap-4">
            <SapSkeleton className="h-44" label="Загружаем ландшафт SAP" shape="card" />
            <SapSkeleton className="h-14" label="Загружаем статус хранилища" shape="card" />
          </div>
        ) : !snapshot ? (
          <div className="flex flex-col gap-6">
            <SapEmptyState title="Настройки недоступны" />
            {diagnosticsSection}
          </div>
        ) : editor ? (
          <ProfileEditorForm
            branchSearch={branchSearch}
            branches={branches}
            catalogLoading={catalogLoading}
            catalogTruncated={catalogTruncated}
            credentialPolicy={policy}
            disabled={Boolean(pending)}
            editor={editor}
            fieldErrors={fieldErrors}
            login={login}
            onBack={requestCloseEditor}
            onBranchSearchChange={setBranchSearch}
            onCancelTest={cancelTest}
            onCredentialModeChange={(mode: CredentialMode) => {
              setLogin(emptyLogin);
              setEditor((current) =>
                current ? { ...current, credentialMode: mode, tested: false } : current,
              );
            }}
            onDelete={() => editor.original && setDeleteTarget(editor.original)}
            onDraftChange={changeDraft}
            onDuplicate={duplicate}
            onFilesChange={(files: CredentialFiles) =>
              setEditor((current) => (current ? { ...current, files, tested: false } : current))
            }
            onLoadBranches={loadBranches}
            onLoadCatalog={loadCatalog}
            onLoginChange={(next) => {
              setLogin(next);
              setEditor((current) => (current ? { ...current, tested: false } : current));
            }}
            onManualChange={(manual) =>
              setEditor((current) => (current ? { ...current, manual } : current))
            }
            onNamespacesChange={(value) =>
              setEditor((current) =>
                current ? { ...current, namespaces: value, tested: false } : current,
              )
            }
            onProjectSearchChange={setProjectSearch}
            onSave={save}
            onSystemSearchChange={setSystemSearch}
            onTest={testConnection}
            projectSearch={projectSearch}
            snapshot={snapshot}
            storedAllowed={storedAllowed}
            systemSearch={systemSearch}
            testBusy={testBusy}
          />
        ) : envEditor ? (
          <EnvironmentEditorForm
            credentialPolicy={policy}
            disabled={Boolean(pending)}
            editor={envEditor}
            fieldErrors={envFieldErrors}
            onBack={closeEditor}
            onCancelTest={cancelTest}
            onChange={(next) => {
              setEnvEditor(next);
              setEnvFieldErrors({});
            }}
            onDelete={
              envEditor.existing
                ? () =>
                    setDeleteEnvTarget({
                      profileId: envEditor.profileId,
                      profileLabel: envEditor.profileLabel,
                      env: envEditor.env,
                    })
                : undefined
            }
            onSave={saveEnv}
            onTest={testEnvConnection}
            storedAllowed={storedAllowed}
            testBusy={testBusy}
          />
        ) : section === "landscape" ? (
          isDetailView ? (
            <SapProfileDetailScreen
              client={client}
              credentialPolicy={policy}
              defaultGit={snapshot.defaultGit}
              disabled={Boolean(pending)}
              key={detailProfile?.id ?? "missing"}
              mixedBusy={mixedBusyField === "landscape"}
              mixedLandscape={mixedFields.landscape}
              onApplyMixedToAll={handleApplyMixedToAll}
              onBack={() => navigateSection("landscape")}
              onDeleteContour={(env) => {
                if (!detailProfile) return;
                setDeleteEnvTarget({
                  profileId: detailProfile.id,
                  profileLabel: detailProfile.label,
                  env,
                });
              }}
              onDeleteProfile={setDeleteTarget}
              onDuplicate={duplicateProfile}
              onEditParams={beginEdit}
              onError={setError}
              onFeedback={setMessage}
              onResetMixed={handleResetMixed}
              onSelectScopeEnvironment={handleSelectEnvironmentScope}
              onSetDefault={setDefault}
              onSnapshot={setSnapshot}
              onToggleProdCapability={(key, enabled) => {
                if (detailProfile) toggleProdCapability(detailProfile, key, enabled);
              }}
              profile={detailProfile}
              savingEnv={savingEnv}
              snapshot={snapshot}
              storedAllowed={storedAllowed}
            />
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              {secretBanner}
              <ProfileListCard
                defaultGit={snapshot.defaultGit}
                disabled={Boolean(pending)}
                legacyCount={snapshot.legacyCount}
                legacyError={snapshot.legacyError}
                onCreate={beginCreate}
                onDelete={setDeleteTarget}
                onDuplicate={duplicateProfile}
                onEdit={(profile) => navigateSection("landscape", { profileId: profile.id })}
                onImport={() => setImportConfirm(true)}
                onSetDefault={setDefault}
                profiles={profiles}
              />
            </div>
          )
        ) : section === "checks" ? (
          <div className="flex min-w-0 flex-col gap-4">
            {noProfileHint}
            <SapWorkflowSettingsSections {...workflowSectionsProps} checksFlat group="checks" />
          </div>
        ) : section === "automation" ? (
          <div className="flex min-w-0 flex-col gap-6">
            {noProfileHint}
            <SapWorkflowSettingsSections {...workflowSectionsProps} group="automation" />
          </div>
        ) : section === "reporting" ? (
          <div className="flex min-w-0 flex-col gap-4">
            {isAllEnvironments && scopeEnvironments.length > 1 ? (
              <p className="px-1 text-muted-foreground text-xs">
                Настройки отчётов об ошибках хранятся для каждого окружения отдельно.
              </p>
            ) : null}
            {bugReportingSection}
          </div>
        ) : section === "advanced" ? (
          <div className="flex min-w-0 flex-col gap-6">
            {adapterCard}
            {secretBanner}
            <SapSyncSection
              client={client}
              disabled={Boolean(pending)}
              flat
              keyringAvailable={snapshot.keyringAvailable}
              onFeedback={setMessage}
              onSynced={refresh}
              profiles={profiles}
              protection={protection ?? snapshot.protection}
              revision={snapshot.revision}
            />
            {diagnosticsSection}
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-6">
            {selectedProfile ? (
              <LandscapeProfileCard
                disabled={Boolean(pending)}
                mixedBusy={mixedBusyField === "landscape"}
                mixedLandscape={mixedFields.landscape}
                onApplyMixedToAll={handleApplyMixedToAll}
                onConfigureEnv={(env) => beginConfigureEnv(selectedProfile, env)}
                onResetMixed={handleResetMixed}
                onSelectScopeEnvironment={handleSelectEnvironmentScope}
                onToggleProdCapability={(key, enabled) =>
                  toggleProdCapability(selectedProfile, key, enabled)
                }
                profile={selectedProfile}
                savingEnv={savingEnv}
              />
            ) : (
              <div className="rounded-xl border border-border/60 bg-card/40 p-4">
                <SapEmptyState
                  action={
                    <SapButton
                      disabled={Boolean(pending)}
                      onClick={beginCreate}
                      size="xs"
                      variant="outline"
                    >
                      <PlusIcon aria-hidden />
                      Добавить профиль
                    </SapButton>
                  }
                  compact
                  description="Добавьте профиль ландшафта SAP (DEV → TEST → PRD), чтобы настроить подключения и проверки."
                  title="Нет настроенных профилей SAP"
                />
              </div>
            )}

            <SapWorkflowSettingsSections {...workflowSectionsProps} />

            {diagnosticsSection}

            {bugReportingSection}

            <SapFoldedSettingsSection
              summary="Адаптер, реквизиты и перенос снимка"
              title="Дополнительно"
            >
              <div className="flex flex-col gap-4">
                {policy === "allowed" ? secretBanner : null}
                {adapterCard}
                {profiles.length > 0 ? (
                  <ProfileListCard
                    defaultGit={snapshot.defaultGit}
                    disabled={Boolean(pending)}
                    legacyCount={snapshot.legacyCount}
                    legacyError={snapshot.legacyError}
                    onCreate={beginCreate}
                    onDelete={setDeleteTarget}
                    onDuplicate={duplicateProfile}
                    onEdit={beginEdit}
                    onImport={() => setImportConfirm(true)}
                    onSetDefault={setDefault}
                    profiles={profiles}
                  />
                ) : null}
                <SapSyncSection
                  client={client}
                  disabled={Boolean(pending)}
                  keyringAvailable={snapshot.keyringAvailable}
                  onFeedback={setMessage}
                  onSynced={refresh}
                  profiles={profiles}
                  protection={protection ?? snapshot.protection}
                  revision={snapshot.revision}
                />
              </div>
            </SapFoldedSettingsSection>
          </div>
        )}
      </div>

      <SapConfirmDialog
        busy={Boolean(pending)}
        confirmLabel="Удалить профиль"
        description={
          deleteTarget
            ? `Профиль «${deleteTarget.label}» будет удалён. Привязанные треды потеряют маршрут.`
            : ""
        }
        onConfirm={confirmDelete}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        open={deleteTarget !== null}
        title="Удалить профиль SAP?"
        tone="danger"
      />

      <SapConfirmDialog
        busy={Boolean(pending)}
        confirmLabel={
          deleteEnvTarget ? `Удалить ${formatEnvLabel(deleteEnvTarget.env)}` : "Удалить"
        }
        description={
          deleteEnvTarget
            ? `Контур ${formatEnvLabel(deleteEnvTarget.env)} будет удалён из профиля «${deleteEnvTarget.profileLabel}».`
            : ""
        }
        onConfirm={confirmDeleteEnv}
        onOpenChange={(open) => {
          if (!open) setDeleteEnvTarget(null);
        }}
        open={deleteEnvTarget !== null}
        title="Удалить контур из ландшафта?"
        tone="danger"
      />

      <SapConfirmDialog
        confirmLabel="Сбросить"
        description="Несохранённые изменения профиля будут потеряны."
        onConfirm={() => {
          setLeaveConfirm(false);
          closeEditor();
        }}
        onOpenChange={setLeaveConfirm}
        open={leaveConfirm}
        title="Отменить несохранённые изменения?"
        tone="danger"
      />

      {selectedProfile ? (
        <SapArchitectureRulesModal
          client={client}
          onClose={() => setArchitectureRulesOpen(false)}
          onSaved={(result) => {
            setMessage(`Правила сохранены: ${result.path}`);
          }}
          open={architectureRulesOpen}
          path={architectureRulesPath}
          profileId={selectedProfile.id}
        />
      ) : null}

      <SapConfirmDialog
        busy={Boolean(pending)}
        confirmLabel="Перенести"
        description={`Перенести ${snapshot?.legacyCount ?? 0} профилей из прежних настроек SAP?`}
        onConfirm={importProfiles}
        onOpenChange={setImportConfirm}
        open={importConfirm}
        title="Импорт прежних профилей SAP"
      />
    </div>
  );
}
