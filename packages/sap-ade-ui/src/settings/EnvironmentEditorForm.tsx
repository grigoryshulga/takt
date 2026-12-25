import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";
import {
  defaultEnvCapabilities,
  formatEnvLabel,
  type CredentialFiles,
  type CredentialMode,
  type Login,
  type PublicLandscapeEnvironment,
  type SapEnvCapabilities,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapField, SapInput } from "../core/ui/SapInput";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsSection } from "./SettingsLayout";

const PROD_CAPABILITY_OPTIONS: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly label: string;
}[] = [
  { key: "se16Read", label: "Чтение таблиц (SE16)" },
  { key: "st22Dumps", label: "Просмотр дампов (ST22)" },
  { key: "stmsStatus", label: "Статусы переносов (STMS)" },
  { key: "readSource", label: "Чтение исходного кода" },
];

export interface EnvironmentEditorState {
  readonly profileId: string;
  readonly profileLabel: string;
  readonly env: Exclude<SapEnvironment, "DEV">;
  readonly existing: PublicLandscapeEnvironment | null;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly credentialMode: CredentialMode;
  readonly files: CredentialFiles;
  readonly login: Login;
  readonly capabilities: SapEnvCapabilities;
  readonly tested: boolean;
}

export interface EnvironmentFieldErrors {
  readonly baseUrl?: string | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
}

export interface EnvironmentEditorFormProps {
  readonly editor: EnvironmentEditorState;
  readonly fieldErrors: EnvironmentFieldErrors;
  readonly disabled: boolean;
  readonly testBusy: boolean;
  readonly storedAllowed: boolean;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly onBack: () => void;
  readonly onChange: (next: EnvironmentEditorState) => void;
  readonly onTest: () => void;
  readonly onCancelTest: () => void;
  readonly onSave: (verify: boolean) => void;
  readonly onDelete?: (() => void) | undefined;
}

export function EnvironmentEditorForm({
  editor,
  fieldErrors,
  disabled,
  testBusy,
  storedAllowed,
  credentialPolicy,
  onBack,
  onChange,
  onTest,
  onCancelTest,
  onSave,
  onDelete,
}: EnvironmentEditorFormProps) {
  const envLabel = editor.env === "DEV_DATA" ? "DEV Данные" : formatEnvLabel(editor.env);
  const isProd = editor.env === "PRD";
  const isDevData = editor.env === "DEV_DATA";
  const hasSavedSecret =
    editor.existing?.credentialMode === "stored" || editor.existing?.credentialMode === "files";
  const [replacingSecret, setReplacingSecret] = useState(!hasSavedSecret);
  const prdFileFallbackBlocked = credentialPolicy === "file-fallback" && isProd;
  const effectiveStoredAllowed = storedAllowed && !prdFileFallbackBlocked;
  const editingCredentials = replacingSecret || !hasSavedSecret;
  const willWriteStored =
    editingCredentials ||
    (editor.credentialMode === "stored" && !hasSavedSecret) ||
    editor.login.password.length > 0;
  const saveNeedsStorage = !effectiveStoredAllowed && willWriteStored;
  const cannotSave = disabled || testBusy || saveNeedsStorage;

  return (
    <SapSettingsSection
      description={
        isProd
          ? "Запись заблокирована на сервере. Укажите подключение и разрешённые виды чтения."
          : isDevData
            ? "Только чтение: таблицы SE16 и дампы ST22. Запись, активация и STMS заблокированы."
            : "Только чтение: SE16, ST22, просмотр кода и статусы STMS."
      }
      headerAction={
        <SapButton onClick={onBack} size="xs" variant="ghost">
          <ArrowLeftIcon aria-hidden />
          Назад
        </SapButton>
      }
      title={`Контур ${envLabel} (${editor.profileLabel})`}
      titleAction={
        <SapBadge variant={isProd ? "error" : "warning"}>
          {isProd ? "Ограничено" : "Только чтение"}
        </SapBadge>
      }
    >
      <div className="space-y-2.5 px-3 py-3.5 sm:px-4">
        <div className="grid grid-cols-[minmax(0,1fr)_5.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_6.875rem_5rem] sm:gap-2.5">
          <SapField
            className="col-span-2 sm:col-span-1"
            error={fieldErrors.baseUrl}
            label="URL системы"
          >
            <SapInput
              aria-label="URL системы"
              className="font-mono text-xs"
              disabled={disabled}
              invalid={Boolean(fieldErrors.baseUrl)}
              onChange={(event) =>
                onChange({ ...editor, baseUrl: event.currentTarget.value, tested: false })
              }
              placeholder={
                isProd
                  ? "https://sap-prd.example.com"
                  : isDevData
                    ? "https://sap-dev.example.com"
                    : "https://sap-test.example.com"
              }
              value={editor.baseUrl}
            />
          </SapField>
          <SapField error={fieldErrors.system} label="Система">
            <SapInput
              aria-label="Система"
              className="font-mono text-xs"
              disabled={disabled}
              invalid={Boolean(fieldErrors.system)}
              onChange={(event) =>
                onChange({ ...editor, system: event.currentTarget.value, tested: false })
              }
              placeholder={isProd ? "S4P" : isDevData ? "S4D" : "S4T"}
              value={editor.system}
            />
          </SapField>
          <SapField error={fieldErrors.client} label="Мандант">
            <SapInput
              aria-label="Мандант"
              className="font-mono text-xs tabular-nums"
              disabled={disabled}
              invalid={Boolean(fieldErrors.client)}
              maxLength={3}
              onChange={(event) =>
                onChange({ ...editor, client: event.currentTarget.value, tested: false })
              }
              placeholder={isDevData ? "3 цифры" : "100"}
              value={editor.client}
            />
          </SapField>
        </div>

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
                    onChange({
                      ...editor,
                      credentialMode: "stored",
                      login: { ...editor.login, user: value },
                      tested: false,
                    });
                  } else {
                    onChange({
                      ...editor,
                      credentialMode: editor.existing?.credentialMode ?? "stored",
                      login: { user: "", password: "" },
                      tested: false,
                    });
                  }
                  return;
                }
                onChange({
                  ...editor,
                  login: { ...editor.login, user: value },
                  tested: false,
                });
              }}
              placeholder="ABAP_USER"
              value={editor.login.user}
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
                  onChange={(event) =>
                    onChange({
                      ...editor,
                      credentialMode: "stored",
                      login: { ...editor.login, password: event.currentTarget.value },
                      tested: false,
                    })
                  }
                  placeholder={hasSavedSecret ? "Введите новый пароль" : "Введите пароль"}
                  type="password"
                  value={editor.login.password}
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
                      onChange({
                        ...editor,
                        credentialMode: "stored",
                        login: { ...editor.login, password: "" },
                        tested: false,
                      });
                    } else {
                      onChange({
                        ...editor,
                        credentialMode: editor.existing?.credentialMode ?? "stored",
                        login: { user: "", password: "" },
                        tested: false,
                      });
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

        {prdFileFallbackBlocked ? (
          <SapAlert size="compact" title="PRD и файл 0600 несовместимы" tone="danger">
            Для PRD-контура сохранение пароля в файл 0600 запрещено. Настройте системный Keyring или
            1Password (op://).
          </SapAlert>
        ) : saveNeedsStorage ? (
          <SapAlert size="compact" title="Хранилище паролей недоступно" tone="warning">
            {credentialPolicy === "file-fallback"
              ? "Разрешите хранение в файле 0600 для не-PRD контуров или настройте системный Keyring."
              : "Сохранение паролей в хранилище заблокировано. Настройте системный Keyring или 1Password (op://)."}
          </SapAlert>
        ) : null}
      </div>

      {isProd ? (
        <div className="space-y-1 px-3 py-3 sm:px-4" data-slot="sap-prod-capabilities">
          <div className="pb-1 font-medium text-foreground text-xs">Разрешения в PRD</div>
          {PROD_CAPABILITY_OPTIONS.map((option) => (
            <div className="flex items-center justify-between gap-4 py-1" key={option.key}>
              <span className="min-w-0 text-foreground text-xs">{option.label}</span>
              <SapSwitch
                aria-label={option.label}
                checked={
                  editor.capabilities[option.key] ?? defaultEnvCapabilities("PRD")[option.key]
                }
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange({
                    ...editor,
                    capabilities: { ...editor.capabilities, [option.key]: checked },
                  })
                }
              />
            </div>
          ))}
        </div>
      ) : null}

      <div className="space-y-2 px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {editor.existing && onDelete ? (
              <SapButton
                disabled={disabled}
                onClick={onDelete}
                size="xs"
                variant="destructive-outline"
              >
                {`Удалить контур ${envLabel}`}
              </SapButton>
            ) : null}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <SapButton
              disabled={disabled || saveNeedsStorage || testBusy}
              onClick={onTest}
              pending={testBusy}
              pendingLabel="Проверяем…"
              size="sm"
              variant="outline"
            >
              Проверить
            </SapButton>
            {testBusy ? (
              <SapButton onClick={onCancelTest} size="sm" variant="ghost">
                Отменить проверку
              </SapButton>
            ) : null}
            <SapButton
              disabled={cannotSave}
              loading={disabled}
              onClick={() => onSave(true)}
              size="sm"
              variant="default"
            >
              Сохранить контур
            </SapButton>
          </div>
        </div>
        {editor.tested ? (
          <p className="text-success-foreground text-xs">Чтение подтверждено.</p>
        ) : null}
      </div>
    </SapSettingsSection>
  );
}
