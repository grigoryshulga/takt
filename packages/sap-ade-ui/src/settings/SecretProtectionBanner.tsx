import { ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { SapSecretBackend, SapSecretProtection } from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

export type CredentialStoragePolicy = "allowed" | "file-fallback" | "blocked";

const BACKEND_LABELS: Readonly<Record<SapSecretBackend, string>> = {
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
  const b = protection?.backend;
  if (b === "keychain" || b === "safeStorage" || b === "1password") return "allowed";
  if (b === "none") return "blocked";
  if (b === "file-0600") return "file-fallback";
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

export function storageBlockMessage(policy: CredentialStoragePolicy, isProd: boolean): string {
  if (policy === "file-fallback" && isProd) {
    return "Для PRD-профилей сохранение пароля в файл 0600 запрещено. Настройте системный Keyring или 1Password (op://).";
  }
  if (policy === "file-fallback") {
    return "Хранилище ОС недоступно. Разрешите хранение в файле 0600 для не-PRD профилей или настройте системный Keyring.";
  }
  return "Сохранение паролей в хранилище заблокировано. Настройте системный Keyring или 1Password (op://).";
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
  const label = protection?.backend
    ? BACKEND_LABELS[protection.backend]
    : keyringAvailable
      ? "Хранилище T3Code"
      : "";

  if (policy === "allowed") {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/40 px-3.5 py-2.5 text-foreground text-xs shadow-xs/5 sm:px-4"
        data-slot="sap-secret-status"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
          <span className="truncate font-medium text-foreground">Реквизиты защищены</span>
          {label ? <span className="font-mono text-2xs text-muted-foreground">{label}</span> : null}
        </div>
        {headerAction ? <div className="flex shrink-0 items-center">{headerAction}</div> : null}
      </div>
    );
  }

  if (policy === "file-fallback") {
    return (
      <SapSettingsSection headerAction={headerAction} title="Защита реквизитов">
        <SapSettingsRow
          className="bg-warning-surface/50"
          control={
            label ? (
              <SapBadge variant="warning">
                <ShieldAlertIcon aria-hidden />
                {label}
              </SapBadge>
            ) : undefined
          }
          description={
            <div className="space-y-1 text-warning-foreground">
              <p>Файл 0600 допустим только для DEV/TEST, но не для PRD.</p>
              {hasStoredProfiles ? (
                <p className="text-warning-foreground/85">
                  Сохранённые профили из хранилища временно недоступны.
                </p>
              ) : null}
            </div>
          }
          title={<span className="text-warning-foreground">Хранилище ОС недоступно</span>}
        />
        <div className="px-3 py-2.5 sm:px-4">
          <SapCheckbox
            checked={fileFallbackAccepted}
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
        description={
          <p className="text-error-foreground/90">
            Сохранение паролей в хранилище заблокировано. Настройте системный Keyring или 1Password
            (op://).
          </p>
        }
        title={<span className="text-error-foreground">Защита реквизитов недоступна</span>}
      />
    </SapSettingsSection>
  );
}
