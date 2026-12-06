import { KeyRoundIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { SapSecretBackend, SapSecretProtection } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapCheckbox } from "../core/ui/SapCheckbox";

export type CredentialStoragePolicy = "allowed" | "file-fallback" | "blocked";

const backendLabels: Readonly<Record<SapSecretBackend, string>> = {
  "1password": "1Password (op://)",
  "file-0600": "Файл 0600",
  keychain: "OS Keyring",
  none: "Нет",
  safeStorage: "safeStorage",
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
}

export function SecretProtectionBanner({
  protection,
  keyringAvailable,
  fileFallbackAccepted,
  onFileFallbackChange,
  hasStoredProfiles = false,
}: SecretProtectionBannerProps) {
  const policy = credentialStoragePolicy(protection, keyringAvailable);
  const backend = protection?.backend;
  const label = backend ? backendLabels[backend] : keyringAvailable ? "OS Keyring" : "Нет данных";
  if (policy === "allowed") {
    return (
      <SapAlert
        action={
          <SapBadge variant="success">
            <ShieldCheckIcon aria-hidden />
            {label}
          </SapBadge>
        }
        title="Реквизиты защищены"
        tone="success"
      >
        {backend === "1password"
          ? "Пароли читаются из 1Password по ссылкам op://."
          : "Пароли хранятся в защищённом хранилище операционной системы."}
      </SapAlert>
    );
  }
  if (policy === "file-fallback") {
    return (
      <SapAlert title="Хранилище ОС недоступно" tone="warning">
        <div className="flex flex-col gap-2">
          <p>
            Сервер использует файл с правами 0600. Это допустимо для DEV и QAS, но не для
            PRD-паролей. Рекомендуется 1Password или файлы реквизитов.
          </p>
          {hasStoredProfiles ? <p>Сохранённые профили из хранилища временно недоступны.</p> : null}
          <SapCheckbox
            checked={fileFallbackAccepted}
            description="Разрешает сохранять логин и пароль в файл 0600 для не-PRD профилей."
            label="Разрешить хранение реквизитов в файле"
            onCheckedChange={onFileFallbackChange}
          />
        </div>
      </SapAlert>
    );
  }
  return (
    <SapAlert
      action={
        <SapBadge variant="error">
          <ShieldAlertIcon aria-hidden />
          {label}
        </SapBadge>
      }
      title="Защита реквизитов недоступна"
      tone="danger"
    >
      <div className="flex flex-col gap-1">
        <p>
          Разблокируйте OS Keyring, включите 1Password или используйте файлы реквизитов с
          ограниченным доступом.
        </p>
        <p className="flex items-center gap-1 text-2xs">
          <KeyRoundIcon aria-hidden className="size-3" />
          Сохранение паролей в хранилище заблокировано.
        </p>
      </div>
    </SapAlert>
  );
}
