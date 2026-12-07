import { CopyIcon, DatabaseIcon, PlusIcon, StarIcon, Trash2Icon, UploadIcon } from "lucide-react";
import {
  routeLabel,
  verificationLabels,
  type GitChoice,
  type SettingsProfile,
} from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSettingsSection } from "./SettingsLayout";

const verificationVariant = {
  legacy: "outline",
  unverified: "warning",
  verified: "success",
} as const;

export interface ProfileListCardProps {
  readonly profiles: readonly SettingsProfile[];
  readonly defaultGit?: GitChoice | null | undefined;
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
  defaultGit,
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
    <SapSettingsSection
      description="Профили маршрутов, реквизиты и проекты Git"
      headerAction={
        <div className="flex items-center gap-1.5">
          {legacyCount > 0 ? (
            <SapButton disabled={disabled} onClick={onImport} size="xs" variant="outline">
              <UploadIcon aria-hidden />
              Перенести из JSON
            </SapButton>
          ) : null}
          <SapButton disabled={disabled} onClick={onCreate} size="xs" variant="outline">
            <PlusIcon aria-hidden />
            Добавить профиль
          </SapButton>
        </div>
      }
      title="Профили SAP"
    >
      {profiles.length === 0 ? (
        <div className="px-3 py-4 sm:px-4">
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
        </div>
      ) : (
        profiles.map((profile) => {
          const isDefault = Boolean(
            profile.git &&
            defaultGit &&
            profile.git.projectId === defaultGit.projectId &&
            profile.git.baseBranch === defaultGit.baseBranch,
          );
          return (
            <div
              className="flex min-w-0 items-center justify-between gap-3 px-3 py-3 transition-colors hover:bg-accent/35 sm:px-4"
              key={profile.id}
            >
              <button
                className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                disabled={disabled}
                onClick={() => onEdit(profile)}
                type="button"
              >
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="min-w-0 truncate font-medium text-foreground text-sm">
                    {profile.label}
                  </span>
                  {isDefault ? (
                    <SapBadge size="sm" variant="outline">
                      по умолчанию
                    </SapBadge>
                  ) : null}
                  <SapBadge size="sm" variant={verificationVariant[profile.verification]}>
                    {verificationLabels[profile.verification]}
                  </SapBadge>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                  <span className="font-mono text-2xs tabular-nums">{routeLabel(profile)}</span>
                  <span aria-hidden className="text-border">
                    ·
                  </span>
                  <span className="min-w-0 truncate font-mono text-2xs">{profile.baseUrl}</span>
                  <span aria-hidden className="text-border">
                    ·
                  </span>
                  <span>{profile.credentialMode === "files" ? "файлы" : "хранилище"}</span>
                </span>
              </button>
              <div className="flex shrink-0 items-center gap-1">
                {profile.git && !isDefault ? (
                  <SapIconButton
                    disabled={disabled}
                    icon={StarIcon}
                    label="Сделать Git-проект по умолчанию"
                    onClick={() => onSetDefault(profile)}
                    size="icon-sm"
                  />
                ) : null}
                <SapIconButton
                  disabled={disabled}
                  icon={CopyIcon}
                  label="Дублировать профиль"
                  onClick={() => onDuplicate(profile)}
                  size="icon-sm"
                />
                <SapButton
                  disabled={disabled}
                  onClick={() => onEdit(profile)}
                  size="xs"
                  variant="ghost"
                >
                  Изменить
                </SapButton>
                <SapIconButton
                  disabled={disabled}
                  icon={Trash2Icon}
                  label="Удалить профиль"
                  onClick={() => onDelete(profile)}
                  size="icon-sm"
                  variant="ghost"
                />
              </div>
            </div>
          );
        })
      )}
      {legacyError ? (
        <p className="px-3 py-2.5 text-warning-foreground text-xs sm:px-4">
          Прежние настройки SAP не прочитаны: {legacyError}
        </p>
      ) : null}
    </SapSettingsSection>
  );
}
