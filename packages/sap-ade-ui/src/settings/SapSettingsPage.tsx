import { RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapSettingsPageProps } from "../core/laneContracts";
import { SapRpcError } from "../core/sapApiClient";
import type { SapSecretProtection, SapSettingsSnapshot } from "../core/sapRpcTypes";
import {
  applySelectedSystem,
  blankDraft,
  buildProfileInput,
  defaultGateway,
  defaultSystem,
  emptyLogin,
  gatewayError,
  isDraftDirty,
  profileFiles,
  rebaseProfileEditor,
  targetTone,
  validateProfileDraft,
  type BranchCatalog,
  type CredentialFiles,
  type CredentialMode,
  type FieldErrors,
  type Login,
  type SettingsDraft,
  type SettingsEditor,
  type SettingsProfile,
  type Snapshot,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapModal } from "../core/ui/SapModal";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTextarea } from "../core/ui/SapInput";
import { useSapClient } from "../shell/useSapClient";
import { AdapterSettingsCard } from "./AdapterSettingsCard";
import { ProfileEditorForm } from "./ProfileEditorForm";
import { ProfileListCard } from "./ProfileListCard";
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

function editorForProfile(
  snapshot: Snapshot,
  profileId: string | undefined,
  create: boolean,
): SettingsEditor | null {
  if (create) return createEditor(undefined, snapshot);
  if (!profileId) return null;
  const profile = snapshot.profiles.find((item) => item.id === profileId);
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
  const [snapshot, setSnapshot] = useState<SapSettingsSnapshot | null>(null);
  const [protection, setProtection] = useState<SapSecretProtection | undefined>(undefined);
  const [healthExecutable, setHealthExecutable] = useState<string | undefined>(undefined);
  const [sidecarAvailable, setSidecarAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editor, setEditor] = useState<SettingsEditor | null>(null);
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
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null);
  const testAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);
  const branchAbort = useRef(new Map<string, AbortController>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP settings and the health protection status from the RPC service when the page mounts
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const [settingsResult, healthResult] = await Promise.allSettled([
        client.request("sap.settings", {}, { signal: controller.signal }),
        client.getHealth({ signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (settingsResult.status === "fulfilled") {
        setSnapshot(settingsResult.value);
        setEditor(
          editorForProfile(
            settingsResult.value,
            props.initialProfileId,
            props.initialCreateProfile === true,
          ),
        );
      } else {
        setError(messageOf(settingsResult.reason, "Не удалось загрузить настройки SAP."));
      }
      if (healthResult.status === "fulfilled") {
        setProtection(healthResult.value.secretProtection);
        setHealthExecutable(healthResult.value.goSidecar.executable);
        setSidecarAvailable(healthResult.value.goSidecar.available);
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

  const policy = credentialStoragePolicy(protection, snapshot?.keyringAvailable ?? false);
  const isPrdDraft = editor
    ? targetTone(`${editor.draft.system} ${editor.draft.label}`) === "danger"
    : false;
  const storedAllowed = storedCredentialsAllowed(policy, fileFallbackAccepted, isPrdDraft);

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
    setEditor(createEditor(profile, snapshot));
    setLogin(emptyLogin);
    setFieldErrors({});
    setError("");
    setMessage("");
    if (profile.git?.projectId) void loadBranches(profile.git.projectId);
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
          { refresh: true },
          { signal: controller.signal, timeoutMs: 45_000 },
        );
        if (controller.signal.aborted) return;
        setCatalogTruncated(result.truncated === true);
        setEditor((current) => {
          if (!current || current.draft.baseUrl !== baseUrl) return current;
          const chosen = result.systems.find(
            (system) =>
              system.id === current.draft.system && system.client === current.draft.client,
          );
          const suggested =
            baseUrl.replace(/\/+$/u, "") === defaultGateway
              ? result.systems.find((system) => system.id === defaultSystem)
              : result.systems.length === 1
                ? result.systems[0]
                : undefined;
          const draft =
            current.manual || chosen
              ? current.draft
              : suggested
                ? applySelectedSystem(suggested, current.draft, current.systems)
                : { ...current.draft, client: "", system: "" };
          return { ...current, draft, systems: result.systems };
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
        const result = await client.request("sap.settingsSaveProfile", {
          profile: buildProfileInput(editor, login),
          revision: snapshot.revision,
          verify,
        });
        setSnapshot(result.snapshot);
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

  const duplicateProfile = (profile: SettingsProfile) => {
    if (!snapshot) return;
    const previousIds = new Set(snapshot.profiles.map((item) => item.id));
    run("Копируем профиль SAP", async () => {
      const result = await client.request("sap.settingsDuplicateProfile", {
        id: profile.id,
        revision: snapshot.revision,
      });
      setSnapshot(result.snapshot);
      const copy = result.snapshot.profiles.find((item) => !previousIds.has(item.id));
      if (copy) {
        setEditor(createEditor(copy, result.snapshot));
        setLogin(emptyLogin);
        setFieldErrors({});
        if (copy.git?.projectId) void loadBranches(copy.git.projectId);
      }
      setMessage("Копия профиля создана.");
    });
  };

  const duplicate = () => {
    if (!editor?.original || !snapshot) return;
    const original = editor.original;
    const previousIds = new Set(snapshot.profiles.map((item) => item.id));
    run("Копируем профиль SAP", async () => {
      const result = await client.request("sap.settingsDuplicateProfile", {
        id: original.id,
        revision: snapshot.revision,
      });
      setSnapshot(result.snapshot);
      const copy = result.snapshot.profiles.find((item) => !previousIds.has(item.id));
      if (copy) {
        setEditor(createEditor(copy, result.snapshot));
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
      const result = await client.request("sap.settingsDeleteProfile", {
        id: deleteTarget.id,
        revision: snapshot.revision,
      });
      setSnapshot(result.snapshot);
      setDeleteTarget(null);
      closeEditor();
      setMessage("Профиль удалён.");
    });
  };

  const setDefault = (profile: SettingsProfile) => {
    run("Назначаем профиль по умолчанию", async () => {
      const next = await client.request("sap.settingsSetDefault", { profileId: profile.id });
      setSnapshot(next);
      setDefaultProfileId(profile.id);
      setMessage(`Профиль «${profile.label}» назначен по умолчанию.`);
    });
  };

  const importProfiles = () => {
    if (!snapshot) return;
    run("Переносим профили из JSON", async () => {
      const result = await client.request("sap.settingsImport", {
        json: importJson,
        revision: snapshot.revision,
      });
      setSnapshot(result.snapshot);
      setImportOpen(false);
      setImportJson("");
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
          {
            profile: buildProfileInput(editor, login),
            login,
            credentialMode: editor.credentialMode,
            files: editor.files,
          },
          { signal: controller.signal, timeoutMs: 45_000 },
        );
        if (controller.signal.aborted) return;
        if (result.ok) {
          setEditor((current) => (current ? { ...current, tested: true } : current));
          setMessage("Чтение подтверждено.");
        } else {
          setError(result.message ?? "Проверка входа не прошла.");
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

  const recentError = error;
  const refreshAction = (
    <SapButton disabled={Boolean(pending)} onClick={refresh} size="xs" variant="ghost">
      <RefreshCwIcon aria-hidden className={pending ? "animate-spin" : undefined} />
      Обновить
    </SapButton>
  );

  const page = (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto bg-background text-foreground"
      data-settings-page-scroll
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-5 pt-6 pb-12 sm:px-6">
        <SecretProtectionBanner
          fileFallbackAccepted={fileFallbackAccepted}
          hasStoredProfiles={
            snapshot?.profiles.some((profile) => profile.credentialMode === "stored") ?? false
          }
          headerAction={refreshAction}
          keyringAvailable={snapshot?.keyringAvailable ?? false}
          onFileFallbackChange={setFileFallbackAccepted}
          protection={protection ?? snapshot?.protection}
        />

        {recentError ? (
          <SapAlert title="Операция не выполнена" tone="danger">
            {recentError}
          </SapAlert>
        ) : null}
        {message ? <SapAlert tone="success">{message}</SapAlert> : null}

        {loading && !snapshot ? (
          <div className="flex flex-col gap-4">
            <SapSkeleton className="h-28" label="Загружаем настройки SAP" shape="card" />
            <SapSkeleton className="h-44" label="Загружаем профили SAP" shape="card" />
          </div>
        ) : !snapshot ? (
          <SapEmptyState
            description="Проверьте доступ к серверу T3Code и повторите загрузку."
            icon={SettingsIcon}
            title="Настройки SAP недоступны"
          />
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
        ) : (
          <div className="flex min-w-0 flex-col gap-8">
            <ProfileListCard
              defaultProfileId={defaultProfileId}
              disabled={Boolean(pending)}
              legacyCount={snapshot.legacyCount}
              legacyError={snapshot.legacyError}
              onCreate={beginCreate}
              onDelete={setDeleteTarget}
              onDuplicate={duplicateProfile}
              onEdit={beginEdit}
              onImport={() => setImportOpen(true)}
              onSetDefault={setDefault}
              profiles={snapshot.profiles}
            />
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

      <SapModal
        footer={
          <div className="flex items-center gap-1.5">
            <SapButton onClick={() => setImportOpen(false)} size="sm" variant="ghost">
              Отмена
            </SapButton>
            <SapButton
              disabled={Boolean(pending) || !importJson.trim()}
              loading={Boolean(pending)}
              onClick={importProfiles}
              size="sm"
              variant="default"
            >
              Перенести
            </SapButton>
          </div>
        }
        onOpenChange={setImportOpen}
        open={importOpen}
        subtitle="Вставьте JSON прежних настроек SAP"
        title="Импорт профилей"
      >
        <SapTextarea
          aria-label="JSON прежних настроек SAP"
          disabled={Boolean(pending)}
          mono
          onChange={(event) => setImportJson(event.currentTarget.value)}
          placeholder='{"profiles": []}'
          rows={10}
          value={importJson}
        />
      </SapModal>
    </div>
  );

  return page;
}
