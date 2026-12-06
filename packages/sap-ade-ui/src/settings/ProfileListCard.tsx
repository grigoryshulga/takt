import { CopyIcon, DatabaseIcon, PlusIcon, StarIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { routeLabel, verificationLabels, type SettingsProfile } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCard, SapCardHeader } from "../core/ui/SapCard";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { cn } from "../core/ui/cn";

const verificationVariant = {
  legacy: "outline",
  unverified: "warning",
  verified: "success",
} as const;

export interface ProfileListCardProps {
  readonly profiles: readonly SettingsProfile[];
  readonly defaultProfileId?: string | null | undefined;
  readonly disabled: boolean;
  readonly legacyCount: number;
  readonly legacyError: string | null;
  readonly onCreate: () => void;
  readonly onDelete: (profile: SettingsProfile) => void;
  readonly onDuplicate: (profile: SettingsProfile) => void;
  readonly onEdit: (profile: SettingsProfile) => void;
  readonly onImport: () => void;
  readonly onSetDefault: (profile: SettingsProfile) => void;
}

export function ProfileListCard({
  profiles,
  defaultProfileId,
  disabled,
  legacyCount,
  legacyError,
  onCreate,
  onDelete,
  onDuplicate,
  onEdit,
  onImport,
  onSetDefault,
}: ProfileListCardProps) {
  return (
    <SapCard padding="sm">
      <SapCardHeader
        actions={
          <div className="flex items-center gap-1">
            {legacyCount > 0 ? (
              <SapIconButton
                disabled={disabled}
                icon={UploadIcon}
                label="Перенести профили из JSON"
                onClick={onImport}
                size="icon-sm"
              />
            ) : null}
            <SapIconButton
              disabled={disabled}
              icon={PlusIcon}
              label="Добавить профиль SAP"
              onClick={onCreate}
              size="icon-sm"
            />
          </div>
        }
        subtitle="Профили маршрутов, реквизиты и проекты Git"
        title="Профили SAP"
      />
      <div className="mt-2 flex flex-col gap-1">
        {profiles.length === 0 ? (
          <SapEmptyState
            action={
              <SapButton disabled={disabled} onClick={onCreate} size="sm" variant="outline">
                <PlusIcon aria-hidden />
                Новый профиль SAP
              </SapButton>
            }
            compact
            description="Добавьте маршрут SAP, чтобы привязывать worktree и готовить изменения."
            icon={DatabaseIcon}
            title="Нет профилей SAP"
          />
        ) : (
          profiles.map((profile) => (
            <div
              className="flex min-w-0 items-center gap-1 rounded-lg border border-border/64 px-2 py-1.5"
              key={profile.id}
            >
              <button
                className={cn(
                  "flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
                disabled={disabled}
                onClick={() => onEdit(profile)}
                type="button"
              >
                <span className="flex min-w-0 items-center gap-1">
                  <span className="min-w-0 truncate font-medium text-xs">{profile.label}</span>
                  {profile.id === defaultProfileId ? (
                    <SapBadge size="sm" variant="outline">
                      по умолчанию
                    </SapBadge>
                  ) : null}
                  <SapBadge size="sm" variant={verificationVariant[profile.verification]}>
                    {verificationLabels[profile.verification]}
                  </SapBadge>
                </span>
                <span className="flex min-w-0 items-center gap-1 text-muted-foreground text-2xs">
                  <span className="min-w-0 truncate">{routeLabel(profile)}</span>
                  <span className="truncate">{profile.baseUrl}</span>
                  <span>{profile.credentialMode === "files" ? "файлы" : "хранилище"}</span>
                </span>
              </button>
              <SapIconButton
                disabled={disabled}
                icon={StarIcon}
                label="Сделать профилем по умолчанию"
                onClick={() => onSetDefault(profile)}
                size="icon-sm"
              />
              <SapIconButton
                disabled={disabled}
                icon={CopyIcon}
                label="Дублировать профиль"
                onClick={() => onDuplicate(profile)}
                size="icon-sm"
              />
              <SapIconButton
                disabled={disabled}
                icon={Trash2Icon}
                label="Удалить профиль"
                onClick={() => onDelete(profile)}
                size="icon-sm"
                variant="ghost"
              />
            </div>
          ))
        )}
      </div>
      {legacyError ? (
        <p className="mt-2 text-warning-foreground text-xs">
          Прежние настройки SAP не прочитаны: {legacyError}
        </p>
      ) : null}
    </SapCard>
  );
}
