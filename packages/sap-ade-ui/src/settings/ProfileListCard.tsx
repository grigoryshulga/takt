import {
  CopyIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ServerIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatEnvLabel,
  resolveProfileEnvironment,
  type GitChoice,
  type SapEnvironment,
  type SettingsProfile,
} from "../core/models";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSettingsGroup } from "./SettingsLayout";

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];

const ENV_PILL_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  TEST: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

function profileEnvList(profile: SettingsProfile): readonly SapEnvironment[] {
  const configured = ENV_ORDER.filter((env) => {
    const entry = resolveProfileEnvironment(profile, env);
    return entry !== null && entry.enabled !== false;
  });
  return configured.length > 0 ? configured : ["DEV"];
}

function profileConnectionStatus(profile: SettingsProfile): {
  readonly label: string;
  readonly dotClass: string;
  readonly textClass: string;
} {
  if (profile.verification === "verified") {
    return {
      label: "Подключено",
      dotClass: "bg-success",
      textClass: "text-muted-foreground",
    };
  }
  if (profile.verification === "unverified") {
    return {
      label: "Нет связи",
      dotClass: "bg-[var(--sap-env-prd)]",
      textClass: "text-[var(--sap-env-prd-fg)]",
    };
  }
  return {
    label: "Не настроено",
    dotClass: "bg-muted-foreground/60",
    textClass: "text-muted-foreground",
  };
}

function ProfileRowMenu({
  isDefault,
  hasGit,
  disabled,
  onSetDefault,
  onDuplicate,
  onDelete,
}: {
  readonly isDefault: boolean;
  readonly hasGit: boolean;
  readonly disabled: boolean;
  readonly onSetDefault: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses profile row overflow menu on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative inline-flex" ref={rootRef}>
      <SapButton
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Действия с профилем"
        data-slot="sap-profile-row-menu"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        size="icon-sm"
        variant="ghost"
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </SapButton>
      {open ? (
        <div
          className="dropdown-glass absolute top-full right-0 z-[130] mt-1 min-w-44 rounded-lg border border-border/60 p-1 shadow-md"
          data-slot="sap-profile-row-menu-popup"
          role="menu"
        >
          {hasGit && !isDefault ? (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => {
                setOpen(false);
                onSetDefault();
              }}
              role="menuitem"
              type="button"
            >
              <StarIcon aria-hidden className="size-3.5 text-muted-foreground" />
              Сделать по умолчанию
            </button>
          ) : null}
          <button
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              onDuplicate();
            }}
            role="menuitem"
            type="button"
          >
            <CopyIcon aria-hidden className="size-3.5 text-muted-foreground" />
            Дублировать
          </button>
          <button
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-error-foreground text-xs outline-none hover:bg-error-surface/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
            role="menuitem"
            type="button"
          >
            <Trash2Icon aria-hidden className="size-3.5" />
            Удалить
          </button>
        </div>
      ) : null}
    </div>
  );
}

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
  if (profiles.length === 0) {
    return (
      <div
        className="rounded-xl border border-border/60 bg-card/40 px-4 py-10 text-foreground shadow-xs/5"
        data-slot="sap-profile-list-empty"
      >
        <SapEmptyState
          action={
            <SapButton disabled={disabled} onClick={onCreate} size="sm" variant="default">
              <PlusIcon aria-hidden className="size-3.5" />
              Добавить профиль
            </SapButton>
          }
          description="Добавьте профиль подключения SAP, чтобы настроить контуры DEV, TEST и PRD."
          icon={ServerIcon}
          title="Нет настроенных профилей SAP"
        />
        {legacyCount > 0 ? (
          <div className="mt-4 flex justify-center">
            <SapButton disabled={disabled} onClick={onImport} size="xs" variant="outline">
              <UploadIcon aria-hidden className="size-3.5" />
              Импорт JSON ({legacyCount})
            </SapButton>
          </div>
        ) : null}
        {legacyError ? (
          <p className="mt-3 text-center text-warning-foreground text-xs">
            Прежние настройки SAP не прочитаны: {legacyError}
          </p>
        ) : null}
      </div>
    );
  }

  const normalizedLabelOf = (profile: SettingsProfile) =>
    profile.label.trim().length > 0 ? profile.label.trim() : profile.id.trim();
  const labelCounts = new Map<string, number>();
  const labelDisplay = new Map<string, string>();
  const labelSystemCounts = new Map<string, number>();
  for (const profile of profiles) {
    const labelText = normalizedLabelOf(profile);
    const labelKey = labelText.toLowerCase();
    labelCounts.set(labelKey, (labelCounts.get(labelKey) ?? 0) + 1);
    if (!labelDisplay.has(labelKey)) labelDisplay.set(labelKey, labelText);
    const labelSystemKey = `${labelKey}\u0000${profile.system.trim().toLowerCase()}`;
    labelSystemCounts.set(labelSystemKey, (labelSystemCounts.get(labelSystemKey) ?? 0) + 1);
  }
  const duplicateLabels = [...labelCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => labelDisplay.get(key) ?? key);

  return (
    <div className="space-y-2.5" data-slot="sap-profile-list">
      {duplicateLabels.length > 0 ? (
        <div
          className="rounded-lg border border-warning/30 bg-warning-surface/50 px-3 py-2 text-warning-foreground text-xs"
          data-slot="sap-profile-duplicate-warning"
          role="status"
        >
          Обнаружены профили с одинаковым названием: {duplicateLabels.join(", ")}. В переключателе
          они различаются по системе.
        </div>
      ) : null}
      <SapSettingsGroup className="overflow-visible">
        {profiles.map((profile) => {
          const isDefault = Boolean(
            profile.git &&
            defaultGit &&
            profile.git.projectId === defaultGit.projectId &&
            profile.git.baseBranch === defaultGit.baseBranch,
          );
          const envs = profileEnvList(profile);
          const status = profileConnectionStatus(profile);
          const labelText = normalizedLabelOf(profile);
          const labelSystemKey = `${labelText.toLowerCase()}\u0000${profile.system.trim().toLowerCase()}`;
          const isDuplicateLabelAndSystem = (labelSystemCounts.get(labelSystemKey) ?? 0) > 1;
          return (
            <div
              className="flex min-w-0 flex-col gap-2 px-3.5 py-3 transition-colors hover:bg-accent/25 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4"
              data-sap-profile-row={profile.id}
              key={profile.id}
            >
              <div className="flex min-w-0 items-center justify-between gap-2 sm:flex-1">
                <button
                  className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  disabled={disabled}
                  onClick={() => onEdit(profile)}
                  type="button"
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 truncate font-medium text-foreground text-sm">
                      {labelText}
                    </span>
                    {isDefault ? (
                      <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none">
                        По умолчанию
                      </span>
                    ) : null}
                  </span>
                  <span className="min-w-0 truncate text-muted-foreground text-xs">
                    {isDuplicateLabelAndSystem
                      ? `${profile.system || "SAP"} (${profile.id})`
                      : profile.system || "SAP"}
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1 sm:hidden">
                  <SapButton
                    disabled={disabled}
                    onClick={() => onEdit(profile)}
                    size="xs"
                    variant="outline"
                  >
                    Настроить
                  </SapButton>
                  <ProfileRowMenu
                    disabled={disabled}
                    hasGit={Boolean(profile.git)}
                    isDefault={isDefault}
                    onDelete={() => onDelete(profile)}
                    onDuplicate={() => onDuplicate(profile)}
                    onSetDefault={() => onSetDefault(profile)}
                  />
                </div>
              </div>

              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 sm:shrink-0 sm:justify-end">
                <div className="flex shrink-0 items-center gap-1">
                  {envs.map((env) => (
                    <span
                      className={cn(
                        "inline-flex h-5 items-center rounded-sm px-1.5 font-medium text-2xs leading-none tracking-tight",
                        ENV_PILL_CLASSES[env],
                      )}
                      data-sap-env={env.toLowerCase()}
                      key={env}
                    >
                      {formatEnvLabel(env)}
                    </span>
                  ))}
                </div>

                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap",
                    status.textClass,
                  )}
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", status.dotClass)}
                  />
                  {status.label}
                </span>

                <div className="hidden shrink-0 items-center gap-1 sm:flex">
                  <SapButton
                    disabled={disabled}
                    onClick={() => onEdit(profile)}
                    size="xs"
                    variant="outline"
                  >
                    Настроить
                  </SapButton>
                  <ProfileRowMenu
                    disabled={disabled}
                    hasGit={Boolean(profile.git)}
                    isDefault={isDefault}
                    onDelete={() => onDelete(profile)}
                    onDuplicate={() => onDuplicate(profile)}
                    onSetDefault={() => onSetDefault(profile)}
                  />
                </div>
              </div>
            </div>
          );
        })}
        {legacyError ? (
          <p className="px-3.5 py-2.5 text-warning-foreground text-xs sm:px-4">
            Прежние настройки SAP не прочитаны: {legacyError}
          </p>
        ) : null}
      </SapSettingsGroup>
    </div>
  );
}
