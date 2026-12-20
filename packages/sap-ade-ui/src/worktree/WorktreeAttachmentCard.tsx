import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { AttachableWorktree, AvailableProfile, Workspace } from "../core/models";
import { visibleOptions } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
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
  readonly errorTitle?: string | undefined;
  readonly loadError?: string | undefined;
  readonly onDismissError?: (() => void) | undefined;
  readonly onRetryLoad?: (() => void) | undefined;
  onSelect(profileId: string): void;
  onQueryChange(value: string): void;
  onRefresh(): void;
  onAttach(): void;
  onVerify(profileId: string): void;
  onCreateProfile(): void;
  onOpenSettings(): void;
}

export function isUnboundOrNoProfilesError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { readonly code?: unknown }).code ?? "").toUpperCase()
      : "";
  if (
    code === "PROFILE_NOT_FOUND" ||
    code.startsWith("BINDING_") ||
    code === "NOT_FOUND" ||
    code === "WORKTREE_UNBOUND"
  ) {
    return true;
  }
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { readonly message?: unknown }).message ?? "")
          : "";
  const lower = message.toLowerCase();
  return (
    lower.includes("откройте нужное worktree") ||
    (lower.includes("профил") && lower.includes("не найден")) ||
    lower.includes("нет профил") ||
    lower.includes("profile_not_found") ||
    lower.includes("unbound")
  );
}

export function AttachmentPicker({
  name,
  branch,
  profiles,
  selectedProfileId,
  query,
  disabled,
  error,
  errorTitle = "Не удалось привязать worktree",
  loadError,
  onDismissError,
  onRetryLoad,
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
      <div className="flex min-w-0 items-center gap-1.5 border-border/50 border-b pb-2">
        <span className="truncate font-medium text-xs">{name}</span>
        {branch ? (
          <SapBadge className="font-mono" size="sm" variant="outline">
            {branch}
          </SapBadge>
        ) : null}
      </div>

      {error ? (
        <SapAlert onDismiss={onDismissError} title={errorTitle} tone="danger">
          {error}
        </SapAlert>
      ) : null}

      {loadError ? (
        <SapAlert
          action={
            onRetryLoad ? (
              <SapButton disabled={disabled} onClick={onRetryLoad} size="xs" variant="outline">
                Повторить
              </SapButton>
            ) : undefined
          }
          title="Не удалось загрузить профили SAP"
          tone="warning"
        >
          {loadError}
        </SapAlert>
      ) : null}

      {profiles === null ? (
        <SapSkeleton label="Загружаем профили SAP" />
      ) : loadError ? null : profiles.length === 0 ? (
        <SapEmptyState
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <SapButton disabled={disabled} onClick={onCreateProfile} size="xs" variant="outline">
                Добавить профиль
              </SapButton>
              <SapButton disabled={disabled} onClick={onOpenSettings} size="xs" variant="ghost">
                Настройки SAP
              </SapButton>
            </div>
          }
          compact
          description="Создайте или проверьте профиль в настройках SAP, чтобы привязать эту рабочую область."
          title="Профили SAP не настроены"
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

function extractAttachmentProfiles(result: unknown): readonly AvailableProfile[] {
  if (Array.isArray(result)) return result as readonly AvailableProfile[];
  if (
    result &&
    typeof result === "object" &&
    Array.isArray((result as { readonly profiles?: unknown }).profiles)
  ) {
    return (result as { readonly profiles: readonly AvailableProfile[] }).profiles;
  }
  return [];
}

export async function loadAttachmentProfiles(
  client: SapApiClient,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly AvailableProfile[]> {
  const trimmedWorkspaceId = workspaceId.trim();
  if (trimmedWorkspaceId.length > 0) {
    try {
      const result = (await client.request(
        "sap.attachmentOptions",
        { workspaceId: trimmedWorkspaceId },
        signal ? { signal } : undefined,
      )) as unknown;
      const list = extractAttachmentProfiles(result);
      if (list.length > 0) return list;
    } catch {
      if (signal?.aborted) return [];
      // Fall back to sap.settings when attachmentOptions fails for an unbound draft/worktree.
    }
  }
  if (signal?.aborted) return [];
  const settings = await client.request("sap.settings", {}, signal ? { signal } : undefined);
  const profiles = Array.isArray(settings?.profiles) ? settings.profiles : [];
  return profiles.map((profile) => ({
    id: profile.id,
    label: profile.label,
    system: profile.system,
    client: profile.client,
    baseUrl: profile.baseUrl,
    verification: profile.verification,
    ...(profile.defaultEnv !== undefined ? { defaultEnv: profile.defaultEnv } : {}),
    ...(profile.availableEnvs !== undefined ? { availableEnvs: profile.availableEnvs } : {}),
    ...(profile.environments !== undefined ? { environments: profile.environments } : {}),
  }));
}

export const LAST_WORKTREE_PROFILE_STORAGE_KEY = "sap-ade:last-worktree-profile-id";

export function readLastWorktreeProfileId(): string {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "";
    return window.localStorage.getItem(LAST_WORKTREE_PROFILE_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function writeLastWorktreeProfileId(profileId: string): void {
  const trimmed = profileId.trim();
  if (!trimmed) return;
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(LAST_WORKTREE_PROFILE_STORAGE_KEY, trimmed);
  } catch {
    // Ignore restricted storage environments.
  }
}

export function resolveSelectedProfileId(
  profiles: readonly AvailableProfile[],
  current: string,
  rememberedProfileId?: string | null | undefined,
): string {
  if (current && profiles.some((profile) => profile.id === current)) {
    return current;
  }
  const remembered = rememberedProfileId?.trim();
  if (remembered && profiles.some((profile) => profile.id === remembered)) {
    return remembered;
  }
  return profiles.length === 1 ? (profiles[0]?.id ?? "") : "";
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
  const [loadError, setLoadError] = useState("");
  const action = useWorktreeAction(workspaceId);
  const controllerRef = useRef<AbortController | null>(null);

  const loadProfiles = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setProfiles(null);
    setLoadError("");
    try {
      const list = await loadAttachmentProfiles(client, attachable.workspaceId, controller.signal);
      if (controller.signal.aborted) return;
      setProfiles(list);
      const remembered = readLastWorktreeProfileId();
      setSelectedProfileId((current) => resolveSelectedProfileId(list, current, remembered));
    } catch (error) {
      if (controller.signal.aborted) return;
      setProfiles([]);
      setLoadError(
        isUnboundOrNoProfilesError(error)
          ? ""
          : errorText(error, "Не удалось загрузить профили SAP."),
      );
    }
  }, [attachable.workspaceId, client]);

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
      writeLastWorktreeProfileId(selected.id);
      onAttached(result);
      return "Профиль SAP привязан к worktree.";
    });

  return (
    <AttachmentPicker
      branch={attachable.branch}
      disabled={action.busy}
      error={action.error}
      loadError={loadError}
      name={attachable.name}
      onAttach={() => void attach()}
      onCreateProfile={() => nav.openSettings({ create: true })}
      onDismissError={action.clearError}
      onOpenSettings={() => nav.openSettings()}
      onQueryChange={setQuery}
      onRefresh={() => void loadProfiles()}
      onRetryLoad={() => void loadProfiles()}
      onSelect={(profileId) => {
        setSelectedProfileId(profileId);
        writeLastWorktreeProfileId(profileId);
      }}
      onVerify={(profileId) => nav.openSettings({ profileId })}
      profiles={profiles}
      query={query}
      selectedProfileId={selectedProfileId}
    />
  );
}
