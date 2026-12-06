import { CopyIcon, RefreshCwIcon, SaveIcon, Trash2Icon } from "lucide-react";
import type { InputHTMLAttributes } from "react";
import type { SapSettingsSnapshot } from "../core/sapRpcTypes";
import {
  applySelectedSystem,
  credentialsChanged,
  grantsNamespaceAccess,
  isDraftDirty,
  maxTimeoutSeconds,
  routeLabel,
  selectLimit,
  systemKey,
  targetTone,
  verificationLabels,
  visibleOptions,
  type BranchCatalog,
  type CredentialFiles,
  type CredentialMode,
  type FieldErrors,
  type GitChoice,
  type Login,
  type SettingsDraft,
  type SettingsEditor,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard, SapCardHeader } from "../core/ui/SapCard";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";

const credentialModes = [
  { label: "Хранилище ОС", value: "stored" },
  { label: "Файлы реквизитов", value: "files" },
] as const;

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
  readonly onFilesChange: (files: CredentialFiles) => void;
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

function DraftInput({
  autoComplete,
  disabled,
  error,
  label,
  maxLength,
  onChange,
  placeholder,
  type,
  value,
}: {
  readonly autoComplete?: string | undefined;
  readonly disabled: boolean;
  readonly error?: string | undefined;
  readonly label: string;
  readonly maxLength?: number | undefined;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly type?: InputHTMLAttributes<HTMLInputElement>["type"] | undefined;
  readonly value: string;
}) {
  return (
    <SapField error={error} label={label}>
      <SapInput
        aria-label={label}
        autoComplete={autoComplete}
        disabled={disabled}
        invalid={Boolean(error)}
        maxLength={maxLength}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder}
        type={type}
        value={value}
      />
    </SapField>
  );
}

function GitFields({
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
    label: item.path ? `${item.name} · ${item.path}` : item.name,
    value: item.id,
  }));
  const branchOptions = branchNames.map((name) => ({ label: name, value: name }));
  const largeProjects = snapshot.projects.length > selectLimit;
  const largeBranches = branchNames.length > selectLimit;
  const updateGit = (git: GitChoice | null) => onDraftChange({ ...draft, git });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {largeProjects ? (
        <SapSearchInput
          aria-label="Поиск Git-проекта"
          disabled={disabled}
          onChange={(event) => onProjectSearchChange(event.currentTarget.value)}
          placeholder="Поиск Git-проекта"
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
            { label: "По умолчанию Orca", value: "" },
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
                { label: "По умолчанию Orca", value: "" },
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
        <p className="text-muted-foreground text-2xs">
          Добавьте локальный Git-репозиторий в Projects, чтобы выбрать базовую ветку.
        </p>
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
  const systems = editor.systems ?? [];
  const selectedSystem = systemKey({
    client: draft.client,
    id: draft.system,
    label: "",
  });
  const systemOptions = systems.map((system) => ({
    label: `${system.label} · ${system.id} · клиент ${system.client}`,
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
  const saveNeedsStorage = !effectiveStoredAllowed && editor.credentialMode === "stored";
  const unchangedVerified =
    original?.verification === "verified" && !editor.tested && !isDraftDirty(editor, login);
  const gitLoading = Boolean(draft.git && branches[draft.git.projectId] === undefined);
  const cannotSave = disabled || testBusy || saveNeedsStorage || unchangedVerified || gitLoading;
  const title = original ? `Профиль ${original.label}` : "Новый профиль SAP";
  const changedNamespace = grantsNamespaceAccess(editor);
  return (
    <SapCard padding="sm">
      <SapCardHeader
        actions={
          <SapButton onClick={props.onBack} size="xs" variant="ghost">
            Назад
          </SapButton>
        }
        subtitle={
          original ? `${routeLabel(original)} · ${original.baseUrl}` : "Маршрут и реквизиты"
        }
        title={
          <span className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 truncate">{title}</span>
            {original ? (
              <SapBadge variant={original.verification === "verified" ? "success" : "warning"}>
                {verificationLabels[original.verification]}
              </SapBadge>
            ) : (
              <SapBadge variant="outline">Новый</SapBadge>
            )}
          </span>
        }
      />

      <div className="mt-2 flex min-w-0 flex-col gap-3">
        {!original ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/64 p-2">
            <span className="font-medium text-xs">Система SAP</span>
            <DraftInput
              disabled={disabled}
              error={fieldErrors.baseUrl}
              label="URL шлюза SAP"
              onChange={(value) =>
                props.onDraftChange({ ...draft, baseUrl: value, client: "", system: "" })
              }
              placeholder="https://sap-mcp.example.com"
              value={draft.baseUrl}
            />
            {!editor.manual ? (
              <div className="flex min-w-0 flex-col gap-2">
                {largeCatalog ? (
                  <SapSearchInput
                    aria-label="Поиск системы или клиента"
                    disabled={disabled || catalogLoading}
                    onChange={(event) => props.onSystemSearchChange(event.currentTarget.value)}
                    placeholder="Поиск системы или клиента"
                    value={systemSearch}
                  />
                ) : null}
                <SapField
                  error={fieldErrors.system}
                  hint={catalogTruncated ? "Каталог систем неполный." : undefined}
                  label="Система и клиент"
                >
                  <SapSelect
                    ariaLabel="Система и клиент"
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
                </SapField>
                <div className="flex items-center justify-between gap-2">
                  <SapButton
                    disabled={disabled || catalogLoading}
                    loading={catalogLoading}
                    onClick={props.onLoadCatalog}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden />
                    {systems.length > 0 ? "Обновить каталог" : "Загрузить каталог"}
                  </SapButton>
                  <SapButton
                    disabled={disabled}
                    onClick={() => props.onManualChange(true)}
                    size="xs"
                    variant="ghost"
                  >
                    Ввести вручную
                  </SapButton>
                </div>
                {systems.length > 0 ? (
                  <p className="text-muted-foreground text-2xs">
                    В каталоге {systems.length} систем. В списке до {selectLimit} совпадений.
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="flex min-w-0 flex-col gap-2">
                <DraftInput
                  disabled={disabled}
                  error={fieldErrors.system}
                  label="ID системы"
                  onChange={(value) => props.onDraftChange({ ...draft, system: value })}
                  placeholder="erp-dev-100"
                  value={draft.system}
                />
                <DraftInput
                  disabled={disabled}
                  error={fieldErrors.client}
                  label="Клиент"
                  maxLength={3}
                  onChange={(value) => props.onDraftChange({ ...draft, client: value })}
                  placeholder="100"
                  value={draft.client}
                />
                <SapButton
                  disabled={disabled}
                  onClick={() => props.onManualChange(false)}
                  size="xs"
                  variant="ghost"
                >
                  Выбрать из каталога
                </SapButton>
              </div>
            )}
          </div>
        ) : null}

        <DraftInput
          disabled={disabled}
          error={fieldErrors.label}
          label="Название профиля"
          onChange={(value) => props.onDraftChange({ ...draft, label: value })}
          value={draft.label}
        />

        <SapField
          error={fieldErrors.namespaces}
          hint="Пространства имён заказчика, которые разрешено менять, например /ACME/, /CORP/."
          label="Пространства имён заказчика"
        >
          <SapInput
            aria-label="Пространства имён заказчика"
            disabled={disabled}
            invalid={Boolean(fieldErrors.namespaces)}
            onChange={(event) => props.onNamespacesChange(event.currentTarget.value)}
            placeholder="/ACME/, /CORP/"
            value={editor.namespaces ?? original?.allowedNamespaces?.join(", ") ?? ""}
          />
        </SapField>

        <SapField label="Источник реквизитов">
          <SapSelect
            ariaLabel="Источник реквизитов"
            disabled={disabled}
            onValueChange={(value) =>
              props.onCredentialModeChange(value === "files" ? "files" : "stored")
            }
            options={credentialModes.map((mode) => ({
              ...mode,
              disabled: mode.value === "stored" && !effectiveStoredAllowed,
            }))}
            value={editor.credentialMode}
          />
        </SapField>

        {editor.credentialMode === "files" ? (
          <div className="flex min-w-0 flex-col gap-2">
            <DraftInput
              disabled={disabled}
              error={fieldErrors.userFile}
              label="Файл логина"
              onChange={(value) => props.onFilesChange({ ...editor.files, userFile: value })}
              placeholder="/home/user/.sap/user"
              value={editor.files.userFile}
            />
            <DraftInput
              disabled={disabled}
              error={fieldErrors.passwordFile}
              label="Файл пароля"
              onChange={(value) => props.onFilesChange({ ...editor.files, passwordFile: value })}
              placeholder="/home/user/.sap/password"
              value={editor.files.passwordFile}
            />
            <p className="text-muted-foreground text-2xs">
              Укажите абсолютные пути. В каждом файле одна строка, права 0600, вне Git.
            </p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-2">
            <DraftInput
              autoComplete="username"
              disabled={disabled}
              error={fieldErrors.user}
              label="Логин"
              maxLength={256}
              onChange={(value) => props.onLoginChange({ ...login, user: value })}
              value={login.user}
            />
            <DraftInput
              autoComplete="new-password"
              disabled={disabled}
              error={fieldErrors.password}
              label="Пароль"
              maxLength={4096}
              onChange={(value) => props.onLoginChange({ ...login, password: value })}
              type="password"
              value={login.password}
            />
            {original?.credentialMode === "stored" ? (
              <p className="text-muted-foreground text-2xs">
                Пароль уже сохранён. Заполните оба поля только для замены.
              </p>
            ) : null}
          </div>
        )}

        {prdFileFallbackBlocked ? (
          <SapAlert title="PRD и файл 0600 несовместимы" tone="danger">
            Для PRD-профилей сохранение пароля в файл 0600 запрещено. Используйте OS Keyring,
            1Password или файлы реквизитов.
          </SapAlert>
        ) : saveNeedsStorage ? (
          <SapAlert title="Хранилище паролей недоступно" tone="warning">
            Выберите файлы реквизитов или включите разрешение на файл 0600 для не-PRD профилей.
          </SapAlert>
        ) : null}
        {!canKeepVerification ? (
          <p className="text-muted-foreground text-2xs">
            {changedCredentials || changedNamespace
              ? "Маршрут, реквизиты или пространства имён изменились. Сохранение выполнит проверку чтения."
              : "Требуется повторная проверка чтения."}
          </p>
        ) : null}

        <SapCollapsible title="Git-проект профиля">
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
        </SapCollapsible>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <SapButton
            disabled={disabled || saveNeedsStorage || testBusy}
            loading={testBusy}
            onClick={props.onTest}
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
            <SaveIcon aria-hidden />
            {shouldVerify ? "Проверить и сохранить" : "Сохранить"}
          </SapButton>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {original ? (
            <>
              <SapButton
                disabled={disabled || isDraftDirty(editor, login)}
                onClick={props.onDuplicate}
                size="xs"
                variant="outline"
              >
                <CopyIcon aria-hidden />
                Дублировать профиль
              </SapButton>
              <SapButton
                disabled={disabled}
                onClick={props.onDelete}
                size="xs"
                variant="destructive-outline"
              >
                <Trash2Icon aria-hidden />
                Удалить профиль…
              </SapButton>
            </>
          ) : null}
        </div>
        {editor.tested ? (
          <p className="text-success-foreground text-xs">Чтение подтверждено.</p>
        ) : original ? (
          <p className="text-muted-foreground text-2xs">
            {canKeepVerification ? "Чтение подтверждено ранее." : "Требуется проверка."}
          </p>
        ) : null}
        <p className="text-muted-foreground text-2xs">
          Таймаут запросов настраивается в разделе адаптера, максимум {maxTimeoutSeconds} с.
        </p>
      </div>
    </SapCard>
  );
}
