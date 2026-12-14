import { PlusIcon, RefreshCwIcon, UploadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapSettingsPageProps } from "../core/laneContracts";
import { SapRpcError } from "../core/sapApiClient";
import type {
  SapAtcVariant,
  SapProjectSettings,
  SapSecretProtection,
  SapSettingsSnapshot,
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
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { useSapClient } from "../shell/useSapClient";
import { AdapterSettingsCard } from "./AdapterSettingsCard";
import {
  EnvironmentEditorForm,
  type EnvironmentEditorState,
  type EnvironmentFieldErrors,
} from "./EnvironmentEditorForm";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { ProfileEditorForm } from "./ProfileEditorForm";
import { ProfileListCard } from "./ProfileListCard";
import {
  SAP_GLOBAL_SETTINGS_PROJECT_ID,
  resolveSapUiPreferences,
  resolveSapWorkflowSettings,
} from "./projectSettingsState";
import { SapSyncSection } from "./SapSyncSection";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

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

export function SapSettingsPage(props: SapSettingsPageProps) {
  const client = useSapClient(props.connection);
  const storeWorkflow = useSapStore((state) => state.workflowSettings);
  const storeUi = useSapStore((state) => state.uiPreferences);
  const [snapshot, setSnapshot] = useState<SapSettingsSnapshot | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(props.initialProfileId ?? "");
  const [projectSettings, setProjectSettings] = useState<SapProjectSettings | null>(null);
  const [atcVariants, setAtcVariants] = useState<readonly SapAtcVariant[]>([]);
  const [atcDefaultVariant, setAtcDefaultVariant] = useState<string>("");
  const [protection, setProtection] = useState<SapSecretProtection | undefined>(undefined);
  const [healthExecutable, setHealthExecutable] = useState<string | undefined>(undefined);
  const [sidecarAvailable, setSidecarAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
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
  const testAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);
  const branchAbort = useRef(new Map<string, AbortController>());

  const profiles = snapshot?.profiles ?? [];
  const selectedProfile =
    profiles.find((item) => item.id === selectedProfileId) ?? profiles[0] ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP settings, global workflow/UI preferences, and health protection status when the page mounts
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const [settingsResult, healthResult, projectSettingsResult] = await Promise.allSettled([
        client.request("sap.settings", {}, { signal: controller.signal }),
        client.getHealth({ signal: controller.signal }),
        client.request(
          "sap.projectSettings.get",
          { projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID },
          { signal: controller.signal },
        ),
      ]);
      if (controller.signal.aborted) return;
      if (settingsResult.status === "fulfilled") {
        const nextSnapshot = settingsResult.value;
        setSnapshot(nextSnapshot);
        const firstProfileId =
          (props.initialProfileId &&
            nextSnapshot.profiles?.some((item) => item.id === props.initialProfileId) &&
            props.initialProfileId) ||
          nextSnapshot.profiles?.[0]?.id ||
          "";
        setSelectedProfileId(firstProfileId);
        if (props.initialCreateProfile === true) {
          setEditor(editorForProfile(nextSnapshot, undefined, true));
        }
      } else {
        setError(messageOf(settingsResult.reason, "Не удалось загрузить настройки SAP."));
      }
      if (healthResult.status === "fulfilled") {
        setProtection(healthResult.value.secretProtection);
        setHealthExecutable(healthResult.value.goSidecar.executable);
        setSidecarAvailable(healthResult.value.goSidecar.available);
      }
      if (projectSettingsResult.status === "fulfilled") {
        setProjectSettings(projectSettingsResult.value);
        if (projectSettingsResult.value.workflow) {
          useSapStore.getState().setWorkflowSettings(projectSettingsResult.value.workflow);
        }
        if (projectSettingsResult.value.ui) {
          useSapStore.getState().setUiPreferences(projectSettingsResult.value.ui);
        }
      }
      setLoading(false);
    })().catch((failure) => {
      if (!controller.signal.aborted) {
        setError(messageOf(failure, "Не удалось загрузить настройки SAP."));
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [client, props.initialCreateProfile, props.initialProfileId]);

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

  const effectiveWorkflow: SapWorkflowSettings = {
    ...resolveSapWorkflowSettings(projectSettings),
    ...storeWorkflow,
    ...(selectedProfile?.atcGateMode && !projectSettings?.workflow?.atcGateMode
      ? { atcGateMode: selectedProfile.atcGateMode }
      : {}),
    ...(selectedProfile?.defaultCheckVariant &&
    !projectSettings?.workflow?.atcCheckVariant &&
    !storeWorkflow.atcCheckVariant
      ? { atcCheckVariant: selectedProfile.defaultCheckVariant }
      : {}),
  };
  const effectiveUi: SapUiPreferences = {
    ...resolveSapUiPreferences(projectSettings),
    ...storeUi,
  };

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

  const persistGlobalPreferences = (
    nextWorkflow: SapWorkflowSettings,
    nextUi: SapUiPreferences,
  ) => {
    useSapStore.getState().setWorkflowSettings(nextWorkflow);
    useSapStore.getState().setUiPreferences(nextUi);
    void client
      .request("sap.projectSettings.set", {
        projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID,
        isSapRepository: projectSettings?.isSapRepository ?? true,
        defaultProfileId: projectSettings?.defaultProfileId ?? (selectedProfile?.id || null),
        autoAttachWorktrees: projectSettings?.autoAttachWorktrees ?? false,
        workflow: nextWorkflow,
        ui: nextUi,
      })
      .then((saved) => {
        setProjectSettings(saved);
      })
      .catch((failure) => {
        setError(messageOf(failure, "Не удалось сохранить настройки SAP ADE."));
      });
  };

  const handleWorkflowChange = (patch: Partial<SapWorkflowSettings>) => {
    const nextWorkflow: SapWorkflowSettings = { ...effectiveWorkflow, ...patch };
    persistGlobalPreferences(nextWorkflow, effectiveUi);
  };

  const handleUiChange = (patch: Partial<SapUiPreferences>) => {
    const nextUi: SapUiPreferences = { ...effectiveUi, ...patch };
    persistGlobalPreferences(effectiveWorkflow, nextUi);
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
        setError(messageOf(failure, "Не удалось обновить права контура PROD."));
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
          ? "Для PROD-профилей сохранение пароля в файл 0600 запрещено. Используйте хранилище T3Code, 1Password или файлы реквизитов."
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
    const profilePayload: Record<string, unknown> = {
      label: `${envEditor.profileLabel} ${formatEnvLabel(envEditor.env)}`,
      system: envEditor.system.trim(),
      client: envEditor.client.trim(),
      baseUrl: envEditor.baseUrl.trim(),
      ...(envEditor.credentialMode === "files"
        ? {
            userFile: envEditor.files.userFile.trim(),
            passwordFile: envEditor.files.passwordFile.trim(),
          }
        : envEditor.login.user || envEditor.login.password
          ? { credentials: envEditor.login }
          : {}),
    };
    void (async () => {
      try {
        const result = await client.request(
          "sap.settingsTest",
          { profile: profilePayload },
          { signal: controller.signal, timeoutMs: 45_000 },
        );
        if (controller.signal.aborted) return;
        if (result.connected) {
          setEnvEditor((current) => (current ? { ...current, tested: true } : current));
          setMessage("Чтение подтверждено.");
        } else {
          setError("Проверка входа не прошла.");
        }
      } catch (failure) {
        if (testAbort.current === controller && !controller.signal.aborted) {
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
    run("Удаляем профиль SAP", async () => {
      const next = await client.request("sap.settingsDeleteProfile", {
        confirmed: true,
        id: deleteTarget.id,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      setDeleteTarget(null);
      closeEditor();
      setSelectedProfileId(next.profiles?.[0]?.id ?? "");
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
          setError("Проверка входа не прошла.");
        }
      } catch (failure) {
        if (testAbort.current === controller && !controller.signal.aborted) {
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

  const refreshAction = (
    <SapButton disabled={Boolean(pending)} onClick={refresh} size="xs" variant="ghost">
      <RefreshCwIcon aria-hidden className={pending ? "animate-spin" : undefined} />
      Обновить
    </SapButton>
  );

  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto bg-background text-foreground"
      data-settings-page-scroll
    >
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-5 pt-6 pb-12 sm:px-6">
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-1"
          data-slot="sap-settings-header"
        >
          <h1 className="font-semibold text-foreground text-lg tracking-tight">SAP ADE</h1>
          <div className="flex shrink-0 items-center gap-2">
            {profiles.length > 0 && !editor && !envEditor ? (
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
            {!editor && !envEditor && (snapshot?.legacyCount ?? 0) > 0 ? (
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
            {!editor && !envEditor ? (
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

        {policy !== "allowed" ? (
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
          <SapAlert title="Операция не выполнена" tone="danger">
            {error}
          </SapAlert>
        ) : null}
        {message ? <SapAlert tone="success">{message}</SapAlert> : null}

        {loading && !snapshot ? (
          <div className="flex flex-col gap-4">
            <SapSkeleton className="h-44" label="Загружаем ландшафт SAP" shape="card" />
            <SapSkeleton className="h-36" label="Загружаем настройки проверок" shape="card" />
          </div>
        ) : !snapshot ? (
          <SapEmptyState title="Настройки недоступны" />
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
        ) : (
          <div className="flex min-w-0 flex-col gap-6">
            {selectedProfile ? (
              <LandscapeProfileCard
                disabled={Boolean(pending)}
                onConfigureEnv={(env) => beginConfigureEnv(selectedProfile, env)}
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
                  description="Добавьте профиль ландшафта SAP (DEV → TEST → PROD), чтобы настроить подключения и проверки."
                  title="Нет настроенных профилей SAP"
                />
              </div>
            )}

            <SapWorkflowSettingsSections
              atcDefaultVariant={atcDefaultVariant}
              atcVariants={atcVariants}
              disabled={Boolean(pending)}
              onUiChange={handleUiChange}
              onWorkflowChange={handleWorkflowChange}
              profileArchitecturePath={selectedProfile?.architecturePath}
              ui={effectiveUi}
              workflow={effectiveWorkflow}
            />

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

            <div className="rounded-xl border border-border/60 bg-card/40 px-3 py-2.5 sm:px-4">
              <SapCollapsible title="Дополнительно: адаптер и реквизиты">
                <div className="flex flex-col gap-4 pt-3">
                  {policy === "allowed" ? (
                    <SecretProtectionBanner
                      fileFallbackAccepted={fileFallbackAccepted}
                      hasStoredProfiles={profiles.some(
                        (profile) => profile.credentialMode === "stored",
                      )}
                      headerAction={refreshAction}
                      keyringAvailable={snapshot.keyringAvailable}
                      onFileFallbackChange={setFileFallbackAccepted}
                      protection={protection ?? snapshot.protection}
                    />
                  ) : null}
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
                    onDetached={() => {
                      setMessage("Профиль отвязан от worktree.");
                    }}
                    onFeedback={setMessage}
                    onSnapshot={setSnapshot}
                    snapshot={snapshot}
                  />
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
                </div>
              </SapCollapsible>
            </div>
          </div>
        )}
      </div>

      <SapConfirmDialog
        busy={Boolean(pending)}
        confirmLabel="Удалить профиль"
        description={
          deleteTarget
            ? `Профиль «${deleteTarget.label}» будет удалён. Привязанные worktree потеряют маршрут.`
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
