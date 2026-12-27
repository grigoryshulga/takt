import {
  ChevronRightIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ServerIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import {
  resolveProfileEnvironment,
  type GitChoice,
  type SapEnvironment,
  type SettingsProfile,
} from "../core/models";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSettingsGroup, useOutsideDismiss } from "./SettingsLayout";

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "SAND", "TEST", "PRD"];
const ITEM =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const ROW =
  "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 px-3 py-2.5 transition-colors hover:bg-accent/25 sm:flex sm:items-center sm:justify-between sm:gap-3 sm:px-4 sm:py-3";

export function ProfileOverflowMenu({
  isDefault,
  hasGit,
  disabled,
  slotPrefix,
  buttonVariant = "ghost",
  onSetDefault,
  onDuplicate,
  onDelete,
}: {
  readonly isDefault: boolean;
  readonly hasGit: boolean;
  readonly disabled: boolean;
  readonly slotPrefix: string;
  readonly buttonVariant?: "ghost" | "outline" | undefined;
  readonly onSetDefault: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useOutsideDismiss(open, () => setOpen(false));
  const items = [
    ...(hasGit && !isDefault
      ? [
          {
            label: "Сделать по умолчанию",
            icon: StarIcon,
            cls: "text-foreground hover:bg-accent",
            fn: onSetDefault,
          },
        ]
      : []),
    {
      label: "Дублировать",
      icon: CopyIcon,
      cls: "text-foreground hover:bg-accent",
      fn: onDuplicate,
    },
    {
      label: "Удалить",
      icon: Trash2Icon,
      cls: "text-error-foreground hover:bg-error-surface/60",
      fn: onDelete,
    },
  ];
  return (
    <div className="relative inline-flex" ref={rootRef}>
      <SapButton
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Действия с профилем"
        data-slot={slotPrefix}
        disabled={disabled}
        onClick={() => setOpen((c) => !c)}
        size="icon-sm"
        variant={buttonVariant}
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </SapButton>
      {open && (
        <div
          className="dropdown-glass absolute top-full right-0 z-[130] mt-1 min-w-44 rounded-lg border border-border/60 p-1 shadow-md"
          data-slot={`${slotPrefix}-popup`}
          role="menu"
        >
          {items.map((it) => (
            <button
              className={cn(ITEM, it.cls)}
              key={it.label}
              onClick={() => {
                setOpen(false);
                it.fn();
              }}
              role="menuitem"
              type="button"
            >
              <it.icon aria-hidden className="size-3.5" />
              {it.label}
            </button>
          ))}
        </div>
      )}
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
  if (!profiles.length) {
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
        {legacyCount > 0 && (
          <div className="mt-4 flex justify-center">
            <SapButton disabled={disabled} onClick={onImport} size="xs" variant="outline">
              <UploadIcon aria-hidden className="size-3.5" />
              Импорт JSON ({legacyCount})
            </SapButton>
          </div>
        )}
        {legacyError && (
          <p className="mt-3 text-center text-warning-foreground text-xs">
            Прежние настройки SAP не прочитаны: {legacyError}
          </p>
        )}
      </div>
    );
  }

  const labelOf = (p: SettingsProfile) => p.label.trim() || p.id.trim();
  const labelCounts = new Map<string, number>(),
    labelDisplay = new Map<string, string>(),
    labelSysCounts = new Map<string, number>();
  for (const p of profiles) {
    const t = labelOf(p),
      k = t.toLowerCase(),
      sk = `${k}\0${p.system.trim().toLowerCase()}`;
    labelCounts.set(k, (labelCounts.get(k) ?? 0) + 1);
    if (!labelDisplay.has(k)) labelDisplay.set(k, t);
    labelSysCounts.set(sk, (labelSysCounts.get(sk) ?? 0) + 1);
  }
  const dupes = [...labelCounts.entries()]
    .filter(([, n]) => n > 1)
    .map(([k]) => labelDisplay.get(k) ?? k);

  return (
    <div className="space-y-2.5" data-slot="sap-profile-list">
      {dupes.length > 0 && (
        <div
          className="rounded-lg border border-warning/30 bg-warning-surface/50 px-3 py-2 text-warning-foreground text-xs"
          data-slot="sap-profile-duplicate-warning"
          role="status"
        >
          Обнаружены профили с одинаковым названием: {dupes.join(", ")}. В переключателе они
          различаются по системе.
        </div>
      )}
      <SapSettingsGroup className="overflow-visible">
        {profiles.map((profile) => {
          const isDefault = Boolean(
            profile.git &&
            defaultGit &&
            profile.git.projectId === defaultGit.projectId &&
            profile.git.baseBranch === defaultGit.baseBranch,
          );
          const envs = ENV_ORDER.filter((env) => {
            const e = resolveProfileEnvironment(profile, env);
            return e !== null && e.enabled !== false;
          });
          const shownEnvs = envs.length ? envs : (["DEV"] as const);
          const st =
            profile.verification === "verified"
              ? ["Подключено", "bg-success", "text-muted-foreground"]
              : profile.verification === "unverified"
                ? ["Ошибка подключения", "bg-error", "text-error-foreground"]
                : ["Не настроено", "bg-muted-foreground/60", "text-muted-foreground"];
          const labelText = labelOf(profile),
            sk = `${labelText.toLowerCase()}\0${profile.system.trim().toLowerCase()}`;
          const sysText =
            (labelSysCounts.get(sk) ?? 0) > 1
              ? `${profile.system || "SAP"} (${profile.id})`
              : profile.system || "SAP";
          return (
            <div className={ROW} data-sap-profile-row={profile.id} key={profile.id}>
              <button
                className="order-1 flex min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-1"
                disabled={disabled}
                onClick={() => onEdit(profile)}
                type="button"
              >
                <span className="flex min-w-0 max-w-full items-center gap-2">
                  <span className="min-w-0 truncate font-medium text-foreground text-sm">
                    {labelText}
                  </span>
                  {isDefault && (
                    <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none">
                      По умолчанию
                    </span>
                  )}
                </span>
                <span className="hidden min-w-0 truncate font-mono text-muted-foreground text-xs sm:block">
                  {sysText}
                </span>
              </button>
              <button
                className="order-3 col-span-2 flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md text-left outline-none sm:order-2 sm:col-span-1 sm:shrink-0 sm:justify-end sm:gap-3"
                disabled={disabled}
                onClick={() => onEdit(profile)}
                tabIndex={-1}
                type="button"
              >
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-mono text-2xs text-muted-foreground sm:hidden">
                    {sysText}
                  </span>
                  {shownEnvs.map((env) => (
                    <SapContourBadge env={env} key={env} />
                  ))}
                </span>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap",
                    st[2],
                  )}
                >
                  <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", st[1])} />
                  {st[0]}
                </span>
              </button>
              <div className="order-2 flex shrink-0 items-center gap-0.5 sm:order-3">
                <ProfileOverflowMenu
                  disabled={disabled}
                  hasGit={Boolean(profile.git)}
                  isDefault={isDefault}
                  onDelete={() => onDelete(profile)}
                  onDuplicate={() => onDuplicate(profile)}
                  onSetDefault={() => onSetDefault(profile)}
                  slotPrefix="sap-profile-row-menu"
                />
                <button
                  aria-hidden
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => onEdit(profile)}
                  tabIndex={-1}
                  type="button"
                >
                  <ChevronRightIcon aria-hidden className="size-4" />
                </button>
              </div>
            </div>
          );
        })}
        {legacyError && (
          <p className="px-3.5 py-2.5 text-warning-foreground text-xs sm:px-4">
            Прежние настройки SAP не прочитаны: {legacyError}
          </p>
        )}
      </SapSettingsGroup>
    </div>
  );
}
