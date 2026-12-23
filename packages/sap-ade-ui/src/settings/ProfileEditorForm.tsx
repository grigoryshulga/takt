import { ArrowLeftIcon, ChevronRightIcon, ListIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import type { SapSettingsSnapshot } from "../core/sapRpcTypes";
import {
  applySelectedSystem,
  credentialsChanged,
  grantsNamespaceAccess,
  isDraftDirty,
  selectLimit,
  systemKey,
  targetTone,
  visibleOptions,
  type BranchCatalog,
  type CredentialMode,
  type FieldErrors,
  type GitChoice,
  type Login,
  type SettingsDraft,
  type SettingsEditor,
} from "../core/models";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsGroup } from "./SettingsLayout";

export interface ProfileEditorFormProps {
  readonly editor: SettingsEditor;
  readonly snapshot: SapSettingsSnapshot;
  readonly login: Login;
  readonly fieldErrors: FieldErrors;
  readonly disabled: boolean;
  readonly testBusy: boolean;
  readonly catalogLoading: boolean;
  readonly catalogTruncated: boolean;
  readonly systemSearch: string;
  readonly projectSearch: string;
  readonly branchSearch: string;
  readonly branches: Readonly<Record<string, BranchCatalog>>;
  readonly storedAllowed: boolean;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly onBack: () => void;
  readonly onDraftChange: (draft: SettingsDraft) => void;
  readonly onManualChange: (manual: boolean) => void;
  readonly onNamespacesChange: (value: string) => void;
  readonly onCredentialModeChange: (mode: CredentialMode) => void;
  readonly onLoginChange: (login: Login) => void;
  readonly onSystemSearchChange: (value: string) => void;
  readonly onProjectSearchChange: (value: string) => void;
  readonly onBranchSearchChange: (value: string) => void;
  readonly onLoadCatalog: () => void;
  readonly onLoadBranches: (projectId: string) => void;
  readonly onTest: () => void;
  readonly onCancelTest: () => void;
  readonly onSave: (verify: boolean) => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}

export function GitFields({
  branches,
  branchSearch,
  disabled,
  draft,
  onBranchSearchChange,
  onDraftChange,
  onLoadBranches,
  onProjectSearchChange,
  projectSearch,
  snapshot,
}: {
  readonly branches: Readonly<Record<string, BranchCatalog>>;
  readonly branchSearch: string;
  readonly disabled: boolean;
  readonly draft: SettingsDraft;
  readonly onBranchSearchChange: (value: string) => void;
  readonly onDraftChange: (draft: SettingsDraft) => void;
  readonly onLoadBranches: (projectId: string) => void;
  readonly onProjectSearchChange: (value: string) => void;
  readonly projectSearch: string;
  readonly snapshot: SapSettingsSnapshot;
}) {
  const projectId = draft.git?.projectId ?? "";
  const baseBranch = draft.git?.baseBranch ?? "";
  const project = snapshot.projects.find((item) => item.id === projectId);
  const branchCatalog = projectId ? branches[projectId] : undefined;
  const branchNames = branchCatalog?.branches ?? [];
  const projectOptions = snapshot.projects.map((item) => ({
    label: item.path ? `${item.name} (${item.path})` : item.name,
    value: item.id,
  }));
  const branchOptions = branchNames.map((name) => ({ label: name, value: name }));
  const largeProjects = snapshot.projects.length > selectLimit;
  const largeBranches = branchNames.length > selectLimit;
  const updateGit = (git: GitChoice | null) => onDraftChange({ ...draft, git });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {largeProjects ? (
        <SapSearchInput
          aria-label="Поиск Git-проекта"
          disabled={disabled}
          onChange={(event) => onProjectSearchChange(event.currentTarget.value)}
          placeholder="Поиск Git-проекта"
          size="compact"
          value={projectSearch}
        />
      ) : null}
      <SapField label="Git-проект">
        <SapSelect
          ariaLabel="Git-проект"
          disabled={disabled}
          onValueChange={(value) => {
            onProjectSearchChange("");
            updateGit(value ? { baseBranch: "", projectId: value } : null);
            if (value) onLoadBranches(value);
          }}
          options={[
            { label: "По умолчанию", value: "" },
            ...visibleOptions(projectOptions, largeProjects ? projectSearch : "", projectId, 1),
          ]}
          value={projectId}
        />
      </SapField>
      {project ? (
        <>
          {largeBranches ? (
            <SapSearchInput
              aria-label="Поиск базовой ветки"
              disabled={disabled}
              onChange={(event) => onBranchSearchChange(event.currentTarget.value)}
              placeholder="Поиск базовой ветки"
              size="compact"
              value={branchSearch}
            />
          ) : null}
          <SapField
            hint={
              branchCatalog?.currentBranch
                ? `Текущая ветка: ${branchCatalog.currentBranch}`
                : undefined
            }
            label="Базовая ветка"
          >
            <SapSelect
              ariaLabel="Базовая ветка"
              disabled={disabled || branchCatalog === undefined}
              onValueChange={(value) => updateGit({ baseBranch: value, projectId })}
              options={[
                { label: "По умолчанию", value: "" },
                ...visibleOptions(branchOptions, largeBranches ? branchSearch : "", baseBranch, 1),
              ]}
              value={baseBranch}
            />
          </SapField>
          {branchCatalog === undefined ? (
            <p className="text-muted-foreground text-2xs">Загружаем локальные ветки.</p>
          ) : branchNames.length === 0 ? (
            <p className="text-muted-foreground text-2xs">В проекте нет локальных веток.</p>
          ) : null}
        </>
      ) : null}
      {snapshot.projectsTruncated ? (
        <p className="text-warning-foreground text-2xs">Список Git-проектов неполный.</p>
      ) : null}
      {snapshot.projects.length === 0 ? (
        <p className="text-muted-foreground text-2xs">Нет Git-проектов.</p>
      ) : null}
    </div>
  );
}

export function ProfileEditorForm(props: ProfileEditorFormProps) {
  const {
    editor,
    snapshot,
    login,
    fieldErrors,
    disabled,
    testBusy,
    catalogLoading,
    catalogTruncated,
    systemSearch,
    projectSearch,
    branchSearch,
    branches,
    storedAllowed,
    credentialPolicy,
  } = props;
  const original = editor.original;
  const draft = editor.draft;
  const hasSavedSecret =
    original?.credentialMode === "stored" || original?.credentialMode === "files";
  const [replacingSecret, setReplacingSecret] = useState(!hasSavedSecret);
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(fieldErrors.namespaces));
  const systems = editor.systems ?? [];
  const selectedSystem = systemKey({
    client: draft.client,
    id: draft.system,
    label: "",
  });
  const systemOptions = systems.map((system) => ({
    label: `${system.label} (${system.id}, клиент ${system.client})`,
    value: systemKey(system),
  }));
  const selectedExists = systemOptions.some((option) => option.value === selectedSystem);
  const largeCatalog = systems.length > selectLimit;
  const visibleSystems = visibleOptions(
    systemOptions,
    largeCatalog ? systemSearch : "",
    selectedSystem,
  );
  const changedCredentials = credentialsChanged(editor, login);
  const canKeepVerification =
    Boolean(original) &&
    original?.verification !== "unverified" &&
    !changedCredentials &&
    !grantsNamespaceAccess(editor);
  const shouldVerify = editor.tested || !canKeepVerification;
  const isPrdDraft = targetTone(`${draft.system} ${draft.label}`) === "danger";
  const prdFileFallbackBlocked = credentialPolicy === "file-fallback" && isPrdDraft;
  const effectiveStoredAllowed = storedAllowed && !prdFileFallbackBlocked;
  const editingCredentials = replacingSecret || !hasSavedSecret;
  const willWriteStored =
    editingCredentials ||
    (editor.credentialMode === "stored" && !hasSavedSecret) ||
    login.password.length > 0;
  const saveNeedsStorage = !effectiveStoredAllowed && willWriteStored;
  const unchangedVerified =
    original?.verification === "verified" && !editor.tested && !isDraftDirty(editor, login);
  const gitLoading = Boolean(draft.git && branches[draft.git.projectId] === undefined);
  const cannotSave = disabled || testBusy || saveNeedsStorage || unchangedVerified || gitLoading;
  const title = original ? `Профиль ${original.label}` : "Новый профиль SAP";
  const showAdvanced = advancedOpen || Boolean(fieldErrors.namespaces);

  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="sap-new-profile">
      <div className="flex flex-col gap-1.5 px-1">
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={props.onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </button>
        <h1 className="font-semibold text-foreground text-lg tracking-tight">{title}</h1>
      </div>

      <SapSettingsGroup>
        <div className="px-3.5 py-3.5 sm:px-4">
          <SapField error={fieldErrors.label} label="Название профиля">
            <SapInput
              aria-label="Название профиля"
              disabled={disabled}
              invalid={Boolean(fieldErrors.label)}
              onChange={(event) =>
                props.onDraftChange({ ...draft, label: event.currentTarget.value })
              }
              placeholder="SAP ERP"
              value={draft.label}
            />
          </SapField>
        </div>

        <div className="flex min-w-0 flex-col gap-3 px-3.5 py-3.5 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="inline-flex h-5 shrink-0 items-center rounded-sm border border-border/60 bg-[var(--sap-env-dev-surface)] px-1.5 font-mono font-medium text-2xs text-[var(--sap-env-dev-fg)] leading-none tracking-tight"
                data-sap-env="dev"
              >
                DEV
              </span>
              <span className="font-medium text-foreground text-xs">Контур разработки</span>
              <span className="hidden text-muted-foreground text-2xs sm:inline">
                Чтение и запись
              </span>
            </div>
            {!original ? (
              <SapButton
                disabled={disabled}
                onClick={() => {
                  const nextManual = !editor.manual;
                  props.onManualChange(nextManual);
                  if (!nextManual && editor.systems === null) {
                    props.onLoadCatalog();
                  }
                }}
                size="xs"
                variant="ghost"
              >
                <ListIcon aria-hidden className="size-3.5" />
                {editor.manual ? "Выбрать из каталога" : "Ввести вручную"}
              </SapButton>
            ) : null}
          </div>

          {editor.manual || original ? (
            <div className="grid grid-cols-[minmax(0,1fr)_5.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_6.875rem_5rem] sm:gap-2.5">
              <SapField
                className="col-span-2 sm:col-span-1"
                error={fieldErrors.baseUrl}
                label="URL системы"
              >
                <SapInput
                  aria-label="URL системы"
                  className="font-mono text-xs"
                  disabled={disabled || Boolean(original)}
                  invalid={Boolean(fieldErrors.baseUrl)}
                  onChange={(event) =>
                    props.onDraftChange({ ...draft, baseUrl: event.currentTarget.value })
                  }
                  placeholder="https://sap-dev.example.com"
                  value={draft.baseUrl}
                />
              </SapField>
              <SapField error={fieldErrors.system} label="Система">
                <SapInput
                  aria-label="Система"
                  className="font-mono text-xs"
                  disabled={disabled || Boolean(original)}
                  invalid={Boolean(fieldErrors.system)}
                  onChange={(event) =>
                    props.onDraftChange({ ...draft, system: event.currentTarget.value })
                  }
                  placeholder="S4D"
                  value={draft.system}
                />
              </SapField>
              <SapField error={fieldErrors.client} label="Мандант">
                <SapInput
                  aria-label="Мандант"
                  className="font-mono text-xs tabular-nums"
                  disabled={disabled || Boolean(original)}
                  invalid={Boolean(fieldErrors.client)}
                  maxLength={3}
                  onChange={(event) =>
                    props.onDraftChange({ ...draft, client: event.currentTarget.value })
                  }
                  placeholder="100"
                  value={draft.client}
                />
              </SapField>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2.5">
              <SapField error={fieldErrors.baseUrl} label="URL системы">
                <SapInput
                  aria-label="URL системы"
                  className="font-mono text-xs"
                  disabled={disabled}
                  invalid={Boolean(fieldErrors.baseUrl)}
                  onChange={(event) =>
                    props.onDraftChange({
                      ...draft,
                      baseUrl: event.currentTarget.value,
                      client: "",
                      system: "",
                    })
                  }
                  placeholder="https://sap-dev.example.com"
                  value={draft.baseUrl}
                />
              </SapField>
              {largeCatalog ? (
                <SapSearchInput
                  aria-label="Поиск системы или клиента"
                  disabled={disabled || catalogLoading}
                  onChange={(event) => props.onSystemSearchChange(event.currentTarget.value)}
                  placeholder="Поиск системы или клиента"
                  size="compact"
                  value={systemSearch}
                />
              ) : null}
              <SapField
                error={fieldErrors.system}
                hint={catalogTruncated ? "Каталог систем неполный." : undefined}
                label="Система и мандант"
              >
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <SapSelect
                      ariaLabel="Система и мандант"
                      disabled={disabled || catalogLoading || visibleSystems.length === 0}
                      onValueChange={(value) => {
                        const system = systems.find((item) => systemKey(item) === value);
                        if (!system) return;
                        props.onDraftChange(applySelectedSystem(system, draft, editor.systems));
                      }}
                      options={
                        visibleSystems.length > 0
                          ? visibleSystems
                          : [
                              {
                                label:
                                  systems.length === 0
                                    ? "Загрузите список систем"
                                    : "Системы не найдены",
                                value: "",
                              },
                            ]
                      }
                      value={selectedExists ? selectedSystem : ""}
                    />
                  </div>
                  <SapButton
                    disabled={disabled || catalogLoading}
                    onClick={props.onLoadCatalog}
                    pending={catalogLoading}
                    pendingLabel="Загружаем…"
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden />
                    {systems.length > 0 ? "Обновить" : "Загрузить"}
                  </SapButton>
                </div>
              </SapField>
              {systems.length > selectLimit ? (
                <p className="text-muted-foreground text-2xs tabular-nums">
                  Показано до {selectLimit} из {systems.length}
                </p>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
            <SapField error={fieldErrors.user} label="Пользователь">
              <SapInput
                aria-label="Пользователь"
                autoComplete="username"
                className="font-mono text-xs"
                disabled={disabled}
                invalid={Boolean(fieldErrors.user)}
                maxLength={256}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (hasSavedSecret && !replacingSecret) {
                    if (value.trim().length > 0) {
                      setReplacingSecret(true);
                      props.onCredentialModeChange("stored");
                      props.onLoginChange({ ...login, user: value });
                    } else {
                      props.onCredentialModeChange(original?.credentialMode ?? "stored");
                      props.onLoginChange({ user: "", password: "" });
                    }
                    return;
                  }
                  props.onLoginChange({ ...login, user: value });
                }}
                placeholder="ABAP_USER"
                value={login.user}
              />
            </SapField>
            <SapField error={fieldErrors.password} label="Пароль">
              <div className="flex min-w-0 items-center gap-1.5">
                {editingCredentials ? (
                  <SapInput
                    aria-label="Пароль"
                    autoComplete="new-password"
                    className="min-w-0 flex-1 font-mono text-xs"
                    disabled={disabled}
                    invalid={Boolean(fieldErrors.password)}
                    maxLength={4096}
                    onChange={(event) => {
                      if (editor.credentialMode !== "stored") {
                        props.onCredentialModeChange("stored");
                      }
                      props.onLoginChange({ ...login, password: event.currentTarget.value });
                    }}
                    placeholder={hasSavedSecret ? "Введите новый пароль" : "Введите пароль"}
                    type="password"
                    value={login.password}
                  />
                ) : (
                  <div
                    className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--control-radius)] border border-input bg-muted/70 px-2.5 font-mono text-xs text-muted-foreground tracking-widest select-none"
                    data-slot="sap-secret-masked"
                  >
                    ••••••••••
                  </div>
                )}
                {hasSavedSecret ? (
                  <SapButton
                    disabled={disabled}
                    onClick={() => {
                      const nextReplacing = !replacingSecret;
                      setReplacingSecret(nextReplacing);
                      if (nextReplacing) {
                        props.onCredentialModeChange("stored");
                        props.onLoginChange({ ...login, password: "" });
                      } else {
                        props.onCredentialModeChange(original?.credentialMode ?? "stored");
                        props.onLoginChange({ user: "", password: "" });
                      }
                    }}
                    size="xs"
                    variant="outline"
                  >
                    {replacingSecret ? "Отмена" : "Заменить"}
                  </SapButton>
                ) : null}
              </div>
            </SapField>
          </div>

          {!original ? (
            <p className="text-muted-foreground text-2xs leading-relaxed">
              Пароль сохраняется в системном хранилище (Keyring). Контуры TEST и PRD можно добавить
              после создания профиля.
            </p>
          ) : null}

          {prdFileFallbackBlocked ? (
            <SapAlert size="compact" title="PRD и файл 0600 несовместимы" tone="danger">
              Для PRD-профилей сохранение пароля в файл 0600 запрещено. Настройте системный Keyring
              или 1Password (op://).
            </SapAlert>
          ) : saveNeedsStorage ? (
            <SapAlert size="compact" title="Хранилище паролей недоступно" tone="warning">
              {credentialPolicy === "file-fallback"
                ? "Разрешите хранение в файле 0600 для не-PRD профилей или настройте системный Keyring."
                : "Сохранение паролей в хранилище заблокировано. Настройте системный Keyring или 1Password (op://)."}
            </SapAlert>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {original ? (
              <>
                <SapButton
                  disabled={disabled || isDraftDirty(editor, login)}
                  onClick={props.onDuplicate}
                  size="xs"
                  variant="outline"
                >
                  Дублировать
                </SapButton>
                <SapButton
                  disabled={disabled}
                  onClick={props.onDelete}
                  size="xs"
                  variant="destructive-outline"
                >
                  Удалить
                </SapButton>
              </>
            ) : null}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <SapButton
              disabled={disabled || saveNeedsStorage || testBusy}
              onClick={props.onTest}
              pending={testBusy}
              pendingLabel="Проверяем…"
              size="sm"
              variant="outline"
            >
              Проверить
            </SapButton>
            {testBusy ? (
              <SapButton onClick={props.onCancelTest} size="sm" variant="ghost">
                Отменить проверку
              </SapButton>
            ) : null}
            <SapButton
              disabled={cannotSave}
              loading={disabled}
              onClick={() => props.onSave(shouldVerify)}
              size="sm"
              variant="default"
            >
              {original ? "Сохранить" : "Создать профиль"}
            </SapButton>
          </div>
        </div>
      </SapSettingsGroup>

      {editor.tested ? (
        <p className="px-1 text-success-foreground text-xs">Чтение подтверждено.</p>
      ) : null}

      <SapSettingsGroup divided={false}>
        <button
          aria-expanded={showAdvanced}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
          data-slot="sap-profile-advanced-trigger"
          onClick={() => setAdvancedOpen((current) => !current)}
          type="button"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="shrink-0 font-medium text-foreground text-sm">Дополнительно</span>
            <span className="hidden min-w-0 truncate text-muted-foreground text-xs sm:inline">
              Пространства имён заказчика, Git-проект и базовая ветка
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              showAdvanced && "rotate-90",
            )}
          />
        </button>
        {showAdvanced ? (
          <div
            className="flex min-w-0 flex-col gap-3 border-t border-border/50 px-3.5 py-3.5 sm:px-4"
            data-slot="sap-profile-advanced-body"
          >
            <SapField error={fieldErrors.namespaces} label="Пространства имён заказчика">
              <SapInput
                aria-label="Пространства имён заказчика"
                disabled={disabled}
                invalid={Boolean(fieldErrors.namespaces)}
                onChange={(event) => props.onNamespacesChange(event.currentTarget.value)}
                placeholder="/ACME/, /CORP/"
                value={editor.namespaces ?? original?.allowedNamespaces?.join(", ") ?? ""}
              />
            </SapField>
            <GitFields
              branchSearch={branchSearch}
              branches={branches}
              disabled={disabled}
              draft={draft}
              onBranchSearchChange={props.onBranchSearchChange}
              onDraftChange={props.onDraftChange}
              onLoadBranches={props.onLoadBranches}
              onProjectSearchChange={props.onProjectSearchChange}
              projectSearch={projectSearch}
              snapshot={snapshot}
            />
          </div>
        ) : null}
      </SapSettingsGroup>
    </div>
  );
}
