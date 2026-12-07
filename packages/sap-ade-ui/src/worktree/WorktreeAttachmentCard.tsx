import { DatabaseIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { AttachableWorktree, AvailableProfile, Workspace } from "../core/models";
import { visibleOptions } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { useWorktreeAction } from "./useWorktreeAction";
import { attachmentProfileOptions, attachParams, errorText } from "./worktreeHelpers";

export interface AttachmentPickerProps {
  readonly name: string;
  readonly branch: string;
  readonly profiles: readonly AvailableProfile[] | null;
  readonly selectedProfileId: string;
  readonly query: string;
  readonly disabled: boolean;
  readonly error: string;
  onSelect(profileId: string): void;
  onQueryChange(value: string): void;
  onRefresh(): void;
  onAttach(): void;
  onVerify(profileId: string): void;
  onCreateProfile(): void;
  onOpenSettings(): void;
}

export function AttachmentPicker({
  name,
  branch,
  profiles,
  selectedProfileId,
  query,
  disabled,
  error,
  onSelect,
  onQueryChange,
  onRefresh,
  onAttach,
  onVerify,
  onCreateProfile,
  onOpenSettings,
}: AttachmentPickerProps) {
  const options = attachmentProfileOptions(profiles ?? []);
  const selected = options.find((option) => option.value === selectedProfileId);
  const unverified = selected?.unverified === true;
  const searchable = options.length > 8;
  const visible = visibleOptions(
    options.map((option) => ({ label: option.label, value: option.value })),
    searchable ? query : "",
    selectedProfileId,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both p-2.5">
      <SapCard className="border-border/60 bg-card/40 dark:bg-card" padding="sm">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-semibold text-xs">{name}</span>
              {branch ? (
                <SapBadge className="font-mono" size="sm" variant="outline">
                  {branch}
                </SapBadge>
              ) : null}
            </div>
            <p className="mt-1 text-muted-foreground text-xs">
              Привяжите рабочий каталог к профилю SAP. Маршрут фиксируется за worktree.
            </p>
          </div>
          <SapIconButton
            icon={SettingsIcon}
            label="Настройки SAP"
            onClick={onOpenSettings}
            size="icon-sm"
          />
        </div>
      </SapCard>

      {error ? (
        <SapAlert title="Не удалось привязать worktree" tone="danger">
          {error}
        </SapAlert>
      ) : null}

      {profiles === null ? (
        <SapSkeleton label="Загружаем профили SAP" />
      ) : profiles.length === 0 ? (
        <SapEmptyState
          action={
            <SapButton disabled={disabled} onClick={onCreateProfile} size="sm">
              Новый профиль SAP
            </SapButton>
          }
          description="Создайте профиль SAP, чтобы привязать к нему этот worktree."
          icon={DatabaseIcon}
          title="Нет профилей SAP"
        />
      ) : (
        <div className="flex flex-col gap-2">
          <SapField label="Целевая SAP-система">
            <div className="flex min-w-0 items-center gap-1">
              <SapSelect
                ariaLabel="Целевая SAP-система"
                disabled={disabled}
                onValueChange={onSelect}
                options={visible}
                placeholder="Выберите профиль SAP"
                value={selectedProfileId}
              />
              <SapIconButton
                disabled={disabled}
                icon={RefreshCwIcon}
                label="Обновить профили SAP"
                onClick={onRefresh}
                size="icon-sm"
              />
            </div>
          </SapField>
          {searchable ? (
            <SapInput
              aria-label="Поиск профиля SAP"
              className="h-7 rounded-md text-xs sm:h-7"
              disabled={disabled}
              onChange={(event) => onQueryChange(event.currentTarget.value)}
              placeholder="Поиск профиля"
              type="search"
              value={query}
            />
          ) : null}
          {unverified && selected ? (
            <SapAlert
              action={
                <SapButton
                  disabled={disabled}
                  onClick={() => onVerify(selected.profile.id)}
                  size="xs"
                  variant="outline"
                >
                  Проверить профиль
                </SapButton>
              }
              title="Профиль SAP не проверен"
              tone="warning"
            >
              Привязка заблокирована, пока соединение с системой не подтверждено.
            </SapAlert>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <SapButton disabled={disabled || !selected || unverified} onClick={onAttach} size="sm">
              Привязать
            </SapButton>
          </div>
        </div>
      )}
    </div>
  );
}

export interface WorktreeAttachmentCardProps {
  readonly workspaceId: string;
  readonly attachable: AttachableWorktree;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  onAttached(workspace: Workspace): void;
}

export async function loadAttachmentProfiles(
  client: SapApiClient,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly AvailableProfile[]> {
  const result = await client.request(
    "sap.attachmentOptions",
    { workspaceId },
    signal ? { signal } : undefined,
  );
  return Array.isArray(result) ? result : [];
}

export function resolveSelectedProfileId(
  profiles: readonly AvailableProfile[],
  current: string,
): string {
  return profiles.some((profile) => profile.id === current)
    ? current
    : profiles.length === 1
      ? (profiles[0]?.id ?? "")
      : "";
}

export async function attachWorktreeProfile(
  client: SapApiClient,
  workspaceId: string,
  profile: AvailableProfile,
  signal?: AbortSignal,
): Promise<Workspace> {
  return client.request(
    "sap.attach",
    attachParams(workspaceId, profile),
    signal ? { signal } : undefined,
  );
}

export function WorktreeAttachmentCard({
  workspaceId,
  attachable,
  client,
  nav,
  onAttached,
}: WorktreeAttachmentCardProps) {
  const [profiles, setProfiles] = useState<readonly AvailableProfile[] | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [query, setQuery] = useState("");
  const action = useWorktreeAction();
  const setActionError = action.setError;
  const controllerRef = useRef<AbortController | null>(null);

  const loadProfiles = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setProfiles(null);
    try {
      const list = await loadAttachmentProfiles(client, attachable.workspaceId, controller.signal);
      if (controller.signal.aborted) return;
      setProfiles(list);
      setSelectedProfileId((current) => resolveSelectedProfileId(list, current));
    } catch (error) {
      if (controller.signal.aborted) return;
      setProfiles([]);
      setActionError(errorText(error, "Не удалось загрузить профили SAP."));
    }
  }, [attachable.workspaceId, client, setActionError]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP profile catalog for the unbound worktree
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void loadProfiles();
    return () => controllerRef.current?.abort();
  }, [loadProfiles]);

  const selected = (profiles ?? []).find((profile) => profile.id === selectedProfileId);
  const attach = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Выберите профиль SAP.";
      const result = await attachWorktreeProfile(client, workspaceId, selected, signal);
      if (!isCurrent()) return;
      onAttached(result);
      return "Профиль SAP привязан к worktree.";
    });

  return (
    <AttachmentPicker
      branch={attachable.branch}
      disabled={action.busy}
      error={action.error}
      name={attachable.name}
      onAttach={() => void attach()}
      onCreateProfile={() => nav.openSettings({ create: true })}
      onOpenSettings={() => nav.openSettings()}
      onQueryChange={setQuery}
      onRefresh={() => void loadProfiles()}
      onSelect={setSelectedProfileId}
      onVerify={(profileId) => nav.openSettings({ profileId })}
      profiles={profiles}
      query={query}
      selectedProfileId={selectedProfileId}
    />
  );
}
