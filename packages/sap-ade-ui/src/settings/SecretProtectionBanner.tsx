import { KeyRoundIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { SapSecretBackend, SapSecretProtection } from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

export type CredentialStoragePolicy = "allowed" | "file-fallback" | "blocked";

const backendLabels: Readonly<Record<SapSecretBackend, string>> = {
  "1password": "1Password (op://)",
  "file-0600": "Файл 0600",
  keychain: "OS Keyring",
  none: "Нет",
  safeStorage: "Хранилище T3Code",
};

export function credentialStoragePolicy(
  protection: SapSecretProtection | undefined,
  keyringAvailable: boolean,
): CredentialStoragePolicy {
  const backend = protection?.backend;
  if (backend === "keychain" || backend === "safeStorage" || backend === "1password") {
    return "allowed";
  }
  if (backend === "none") return "blocked";
  if (backend === "file-0600") return "file-fallback";
  return keyringAvailable ? "allowed" : "blocked";
}

export function storedCredentialsAllowed(
  policy: CredentialStoragePolicy,
  fileFallbackAccepted: boolean,
  isPrdDraft: boolean,
): boolean {
  return (
    policy === "allowed" || (policy === "file-fallback" && fileFallbackAccepted && !isPrdDraft)
  );
}

export interface SecretProtectionBannerProps {
  readonly protection: SapSecretProtection | undefined;
  readonly keyringAvailable: boolean;
  readonly fileFallbackAccepted: boolean;
  readonly onFileFallbackChange: (accepted: boolean) => void;
  readonly hasStoredProfiles?: boolean | undefined;
  readonly headerAction?: ReactNode | undefined;
}

export function SecretProtectionBanner({
  protection,
  keyringAvailable,
  fileFallbackAccepted,
  onFileFallbackChange,
  hasStoredProfiles = false,
  headerAction,
}: SecretProtectionBannerProps) {
  const policy = credentialStoragePolicy(protection, keyringAvailable);
  const backend = protection?.backend;
  const label = backend
    ? backendLabels[backend]
    : keyringAvailable
      ? "Хранилище T3Code"
      : "Нет данных";

  if (policy === "allowed") {
    return (
      <SapSettingsSection headerAction={headerAction} title="Защита реквизитов">
        <SapSettingsRow
          control={
            <SapBadge variant="success">
              <ShieldCheckIcon aria-hidden />
              {label}
            </SapBadge>
          }
          description={
            backend === "1password"
              ? "Пароли читаются из 1Password по ссылкам op://."
              : "Пароли хранятся в защищённом хранилище секретов T3Code."
          }
          title="Реквизиты защищены"
        />
      </SapSettingsSection>
    );
  }

  if (policy === "file-fallback") {
    return (
      <SapSettingsSection headerAction={headerAction} title="Защита реквизитов">
        <SapSettingsRow
          className="bg-warning-surface/50"
          control={
            <SapBadge variant="warning">
              <ShieldAlertIcon aria-hidden />
              {label}
            </SapBadge>
          }
          description={
            <div className="space-y-1">
              <p className="text-warning-foreground">
                Сервер использует файл с правами 0600. Это допустимо для DEV и QAS, но не для
                PRD-паролей. Рекомендуется 1Password или файлы реквизитов.
              </p>
              {hasStoredProfiles ? (
                <p className="text-warning-foreground/85">
                  Сохранённые профили из хранилища временно недоступны.
                </p>
              ) : null}
            </div>
          }
          title={<span className="text-warning-foreground">Хранилище ОС недоступно</span>}
        />
        <div className="px-3 py-3 sm:px-4">
          <SapCheckbox
            checked={fileFallbackAccepted}
            description="Разрешает сохранять логин и пароль в файл 0600 для не-PRD профилей."
            label="Разрешить хранение реквизитов в файле"
            onCheckedChange={onFileFallbackChange}
          />
        </div>
      </SapSettingsSection>
    );
  }

  return (
    <SapSettingsSection headerAction={headerAction} title="Защита реквизитов">
      <SapSettingsRow
        className="rounded-xl bg-error-surface/50"
        control={
          <SapBadge variant="error">
            <ShieldAlertIcon aria-hidden />
            {label}
          </SapBadge>
        }
        description={
          <div className="space-y-1 text-error-foreground/90">
            <p>
              Настройте хранилище секретов T3Code, включите 1Password или используйте файлы
              реквизитов с ограниченным доступом.
            </p>
            <p className="flex items-center gap-1 text-2xs">
              <KeyRoundIcon aria-hidden className="size-3 shrink-0" />
              Сохранение паролей в хранилище заблокировано.
            </p>
          </div>
        }
        title={<span className="text-error-foreground">Защита реквизитов недоступна</span>}
      />
    </SapSettingsSection>
  );
}
