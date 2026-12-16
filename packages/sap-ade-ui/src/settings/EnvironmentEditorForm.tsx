import { ArrowLeftIcon } from "lucide-react";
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
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

const credentialModes = [
  { label: "Хранилище T3Code", value: "stored" },
  { label: "Файлы реквизитов", value: "files" },
] as const;

const PROD_CAPABILITY_OPTIONS: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly label: string;
}[] = [
  { key: "st22Dumps", label: "ST22 дампы" },
  { key: "stmsStatus", label: "STMS статусы" },
  { key: "se16Read", label: "SE16 таблицы" },
  { key: "readSource", label: "Исходный код" },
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
  const envLabel = formatEnvLabel(editor.env);
  const isProd = editor.env === "PRD";
  const prdFileFallbackBlocked = credentialPolicy === "file-fallback" && isProd;
  const effectiveStoredAllowed = storedAllowed && !prdFileFallbackBlocked;
  const saveNeedsStorage = !effectiveStoredAllowed && editor.credentialMode === "stored";
  const cannotSave = disabled || testBusy || saveNeedsStorage;

  return (
    <SapSettingsSection
      description={
        isProd
          ? "Запись заблокирована на сервере. Укажите подключение и разрешённые виды чтения."
          : "Только чтение: SE16, ST22, просмотр кода и статусы STMS."
      }
      headerAction={
        <SapButton onClick={onBack} size="xs" variant="ghost">
          <ArrowLeftIcon aria-hidden />
          Назад
        </SapButton>
      }
      title={`Контур ${envLabel} · ${editor.profileLabel}`}
      titleAction={
        <SapBadge variant={isProd ? "error" : "warning"}>
          {isProd ? "Ограничено" : "Только чтение"}
        </SapBadge>
      }
    >
      <div className="space-y-3 px-3 py-3.5 sm:px-4">
        <div className="font-medium text-foreground text-sm">Подключение контура {envLabel}</div>
        <SapField error={fieldErrors.baseUrl} label="URL шлюза SAP">
          <SapInput
            aria-label="URL шлюза SAP"
            disabled={disabled}
            invalid={Boolean(fieldErrors.baseUrl)}
            onChange={(event) =>
              onChange({ ...editor, baseUrl: event.currentTarget.value, tested: false })
            }
            placeholder={isProd ? "https://sap-prd.local" : "https://sap-test.local"}
            value={editor.baseUrl}
          />
        </SapField>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <SapField error={fieldErrors.system} label="ID системы">
            <SapInput
              aria-label="ID системы"
              disabled={disabled}
              invalid={Boolean(fieldErrors.system)}
              onChange={(event) =>
                onChange({ ...editor, system: event.currentTarget.value, tested: false })
              }
              placeholder={isProd ? "erp-prd" : "erp-test"}
              value={editor.system}
            />
          </SapField>
          <SapField error={fieldErrors.client} label="Клиент">
            <SapInput
              aria-label="Клиент"
              disabled={disabled}
              invalid={Boolean(fieldErrors.client)}
              maxLength={3}
              onChange={(event) =>
                onChange({ ...editor, client: event.currentTarget.value, tested: false })
              }
              placeholder="100"
              value={editor.client}
            />
          </SapField>
        </div>
      </div>

      <SapSettingsRow
        control={
          <div className="w-full @min-[32rem]/sap-settings-row:w-72">
            <SapSelect
              ariaLabel="Источник реквизитов"
              disabled={disabled}
              onValueChange={(value) =>
                onChange({
                  ...editor,
                  credentialMode: value === "files" ? "files" : "stored",
                  tested: false,
                })
              }
              options={credentialModes.map((mode) => ({
                ...mode,
                disabled: mode.value === "stored" && !effectiveStoredAllowed,
              }))}
              value={editor.credentialMode}
            />
          </div>
        }
        title="Источник реквизитов"
      />

      <div className="space-y-3 px-3 py-3.5 sm:px-4">
        <div className="font-medium text-foreground text-sm">Реквизиты входа</div>
        {editor.credentialMode === "files" ? (
          <div className="flex min-w-0 flex-col gap-2.5">
            <SapField error={fieldErrors.userFile} label="Файл логина">
              <SapInput
                aria-label="Файл логина"
                disabled={disabled}
                invalid={Boolean(fieldErrors.userFile)}
                onChange={(event) =>
                  onChange({
                    ...editor,
                    files: { ...editor.files, userFile: event.currentTarget.value },
                    tested: false,
                  })
                }
                placeholder="/home/user/.sap/user"
                value={editor.files.userFile}
              />
            </SapField>
            <SapField error={fieldErrors.passwordFile} label="Файл пароля">
              <SapInput
                aria-label="Файл пароля"
                disabled={disabled}
                invalid={Boolean(fieldErrors.passwordFile)}
                onChange={(event) =>
                  onChange({
                    ...editor,
                    files: { ...editor.files, passwordFile: event.currentTarget.value },
                    tested: false,
                  })
                }
                placeholder="/home/user/.sap/password"
                value={editor.files.passwordFile}
              />
            </SapField>
            <p className="text-muted-foreground text-2xs">Абсолютные пути, права 0600, вне Git.</p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <SapField error={fieldErrors.user} label="Логин">
                <SapInput
                  aria-label="Логин"
                  autoComplete="username"
                  disabled={disabled}
                  invalid={Boolean(fieldErrors.user)}
                  maxLength={256}
                  onChange={(event) =>
                    onChange({
                      ...editor,
                      login: { ...editor.login, user: event.currentTarget.value },
                      tested: false,
                    })
                  }
                  value={editor.login.user}
                />
              </SapField>
              <SapField error={fieldErrors.password} label="Пароль">
                <SapInput
                  aria-label="Пароль"
                  autoComplete="new-password"
                  disabled={disabled}
                  invalid={Boolean(fieldErrors.password)}
                  maxLength={4096}
                  onChange={(event) =>
                    onChange({
                      ...editor,
                      login: { ...editor.login, password: event.currentTarget.value },
                      tested: false,
                    })
                  }
                  type="password"
                  value={editor.login.password}
                />
              </SapField>
            </div>
            {editor.existing?.credentialMode === "stored" ? (
              <p className="text-muted-foreground text-2xs">
                Оставьте пустым, чтобы сохранить текущий пароль.
              </p>
            ) : null}
          </div>
        )}

        {prdFileFallbackBlocked ? (
          <SapAlert title="PROD и файл 0600 несовместимы" tone="danger">
            Для PROD-контура сохранение пароля в файл 0600 запрещено. Используйте хранилище T3Code,
            1Password или файлы реквизитов.
          </SapAlert>
        ) : saveNeedsStorage ? (
          <SapAlert title="Хранилище паролей недоступно" tone="warning">
            Выберите файлы реквизитов или включите разрешение на файл 0600 для не-PROD контуров.
          </SapAlert>
        ) : null}
      </div>

      {isProd ? (
        <div className="space-y-2.5 px-3 py-3.5 sm:px-4">
          <div className="font-medium text-foreground text-sm">Разрешённые операции чтения</div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {PROD_CAPABILITY_OPTIONS.map((option) => (
              <SapCheckbox
                checked={
                  editor.capabilities[option.key] ?? defaultEnvCapabilities("PRD")[option.key]
                }
                disabled={disabled}
                id={`env-editor-cap-${option.key}`}
                key={option.key}
                label={option.label}
                onCheckedChange={(checked) =>
                  onChange({
                    ...editor,
                    capabilities: { ...editor.capabilities, [option.key]: checked },
                  })
                }
              />
            ))}
          </div>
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
                {`Удалить контур ${envLabel}…`}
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
