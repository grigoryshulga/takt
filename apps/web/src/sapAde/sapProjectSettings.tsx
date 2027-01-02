/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import { useSapClient } from "@sap-ade/ui/client";
import type { SettingsProfile } from "@sap-ade/ui/models";
import {
  SAP_PROJECT_PROFILE_NONE,
  buildSapProjectSettingsPayload,
  findSelectedSapProfile,
  formatSapProfileOptionLabel,
  isMissingDefaultSapProfile,
  nextSettingsForAutoAttachToggle,
  nextSettingsForProfileChange,
  nextSettingsForRepositoryToggle,
  sapProjectSettingsDraftFrom,
  type SapProjectSettingsDraft,
} from "@sap-ade/ui/project-settings";
import type { SapProjectSettings } from "@sap-ade/ui/rpc-types";
import { SapLogoIcon } from "@sap-ade/ui/ui";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { useSapAdeAvailability, useSapAdeConnection } from "../sapAde";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { useEnvironments } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { setCachedIsSapRepository } from "./sapProjectRepositoryState";

const SETTINGS_CALLER = {
  surface: "settings",
  contributionId: "sap",
} as const;

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export interface SapProjectCheckoutDescriptor {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | null | undefined;
  readonly workspaceRoot: string;
  readonly physicalProjectKey: string;
  readonly isScratch?: boolean | undefined;
}

export interface SapProjectSettingsCardProps {
  readonly member: SapProjectCheckoutDescriptor;
  readonly connection: SapConnectionConfig;
  readonly apiClient?: SapApiClient | undefined;
  readonly isConnected: boolean;
  readonly canOperate: boolean;
  readonly showCheckout: boolean;
  readonly onNavigateSapSettings: (environmentId: EnvironmentId) => void;
}

export function SapProjectSettingsCard({
  member,
  connection,
  apiClient,
  isConnected,
  canOperate,
  showCheckout,
  onNavigateSapSettings,
}: SapProjectSettingsCardProps) {
  const defaultSapApi = useSapClient(connection);
  const sapApi = apiClient ?? defaultSapApi;

  const [loadState, setLoadState] = useState<{
    readonly key: string;
    readonly settings: SapProjectSettings | null;
    readonly profiles: readonly SettingsProfile[];
    readonly error: string | null;
  }>({
    key: "",
    settings: null,
    profiles: [],
    error: null,
  });
  const [saving, setSaving] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestKey = `${member.environmentId}\n${member.id}\n${member.workspaceRoot}\n${reloadNonce}`;
  const isCurrent = loadState.key === requestKey;
  const settings = isCurrent ? loadState.settings : null;
  const profiles = isCurrent ? loadState.profiles : [];
  const loadError = isCurrent ? loadState.error : null;
  const loading = !isCurrent;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP project settings and profiles from the project's environment RPC service
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      sapApi.request(
        "sap.projectSettings.get",
        { projectId: member.id, workspaceRoot: member.workspaceRoot },
        { signal: controller.signal, caller: SETTINGS_CALLER },
      ),
      sapApi.request("sap.settings", {}, { signal: controller.signal, caller: SETTINGS_CALLER }),
    ])
      .then(([projectSettings, sapSettings]) => {
        if (controller.signal.aborted) return;
        setCachedIsSapRepository(
          member.environmentId,
          member.id,
          projectSettings.isSapRepository === true,
        );
        setLoadState({
          key: requestKey,
          settings: projectSettings,
          profiles: sapSettings.profiles ?? [],
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadState({
          key: requestKey,
          settings: null,
          profiles: [],
          error: errorMessageOf(error, "Не удалось загрузить настройки SAP ADE для проекта."),
        });
      });
    return () => controller.abort();
  }, [sapApi, member.id, member.workspaceRoot, requestKey]);

  const persistDraft = async (nextDraft: SapProjectSettingsDraft) => {
    setSaving(true);
    try {
      const saved = await sapApi.request(
        "sap.projectSettings.set",
        buildSapProjectSettingsPayload(
          { projectId: member.id, workspaceRoot: member.workspaceRoot },
          nextDraft,
        ),
        { caller: SETTINGS_CALLER },
      );
      setCachedIsSapRepository(member.environmentId, member.id, saved.isSapRepository === true);
      setLoadState((current) =>
        current.key === requestKey ? { ...current, settings: saved } : current,
      );
    } catch (error: unknown) {
      toastManager.add({
        type: "error",
        title: "Не удалось сохранить настройки SAP ADE",
        description: errorMessageOf(error, "Произошла ошибка при сохранении."),
      });
    } finally {
      setSaving(false);
    }
  };

  const sectionDescription = showCheckout
    ? `${member.environmentLabel ?? member.environmentId} · ${member.workspaceRoot}`
    : undefined;

  const headerAction =
    profiles.length > 0 ? (
      <Button
        size="xs"
        variant="ghost"
        type="button"
        onClick={() => onNavigateSapSettings(member.environmentId)}
      >
        Профили SAP
        <ExternalLinkIcon aria-hidden />
      </Button>
    ) : undefined;

  if (loading && settings === null) {
    return (
      <SettingsSection
        id="project-sap-ade"
        title="SAP ADE Settings"
        icon={<SapLogoIcon className="size-4 shrink-0" />}
        description={sectionDescription}
      >
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          Загружаем настройки SAP ADE…
        </p>
      </SettingsSection>
    );
  }

  if (settings === null && loadError !== null) {
    return (
      <SettingsSection
        id="project-sap-ade"
        title="SAP ADE Settings"
        icon={<SapLogoIcon className="size-4 shrink-0" />}
        description={sectionDescription}
      >
        <SettingsRow
          title="Не удалось загрузить настройки SAP ADE"
          description={loadError}
          control={
            <Button
              size="xs"
              variant="outline"
              type="button"
              onClick={() => setReloadNonce((value) => value + 1)}
            >
              Повторить
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  const draft = sapProjectSettingsDraftFrom(settings);
  const selectedProfile = findSelectedSapProfile(profiles, draft.defaultProfileId);
  const missingProfile = isMissingDefaultSapProfile(profiles, draft.defaultProfileId);
  const controlsDisabled = !canOperate || !isConnected || saving;
  const selectValue = selectedProfile ? selectedProfile.id : SAP_PROJECT_PROFILE_NONE;

  return (
    <SettingsSection
      id="project-sap-ade"
      title="SAP ADE Settings"
      icon={<SapLogoIcon className="size-4 shrink-0" />}
      description={sectionDescription}
      headerAction={headerAction}
    >
      <SettingsRow
        title="SAP-репозиторий"
        description="Помечает проект как SAP ABAP репозиторий и включает настройки автопривязки новых worktree."
        control={
          <Switch
            checked={draft.isSapRepository}
            disabled={controlsDisabled}
            aria-label="SAP-репозиторий"
            onCheckedChange={(checked) => {
              void persistDraft(nextSettingsForRepositoryToggle(draft, Boolean(checked)));
            }}
          />
        }
      />

      {draft.isSapRepository ? (
        <>
          <SettingsRow
            title="Профиль SAP по умолчанию"
            description={
              profiles.length === 0
                ? "В этом окружении ещё не настроены профили SAP. Добавьте профиль в глобальных настройках SAP."
                : missingProfile
                  ? "Выбранный ранее профиль удалён или недоступен. Выберите актуальный профиль SAP."
                  : selectedProfile
                    ? `Новые worktree будут использовать ${formatSapProfileOptionLabel(selectedProfile)}.`
                    : "Выберите профиль SAP, к которому будут привязываться новые worktree проекта."
            }
            control={
              profiles.length === 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => onNavigateSapSettings(member.environmentId)}
                >
                  Настроить профили SAP
                  <ExternalLinkIcon aria-hidden />
                </Button>
              ) : (
                <Select
                  value={selectValue}
                  disabled={controlsDisabled}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    void persistDraft(nextSettingsForProfileChange(draft, value));
                  }}
                >
                  <SelectTrigger size="sm" aria-label="Профиль SAP по умолчанию">
                    <SelectValue>
                      {selectedProfile
                        ? formatSapProfileOptionLabel(selectedProfile)
                        : missingProfile
                          ? "Профиль недоступен: выберите новый"
                          : "Не выбран"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value={SAP_PROJECT_PROFILE_NONE}>
                      Не выбран
                    </SelectItem>
                    {profiles.map((profile) => (
                      <SelectItem key={profile.id} hideIndicator value={profile.id}>
                        {formatSapProfileOptionLabel(profile)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )
            }
          />

          <SettingsRow
            title="Автоматически привязывать новые worktree"
            description={
              selectedProfile
                ? "Новые треды этого проекта будут автоматически привязаны к профилю по умолчанию. Уже привязанные и отвязанные вручную треды не изменяются."
                : "Выберите профиль SAP по умолчанию, чтобы включить автоматическую привязку новых worktree."
            }
            control={
              <Switch
                checked={draft.autoAttachWorktrees && selectedProfile !== null}
                disabled={controlsDisabled || selectedProfile === null}
                aria-label="Автоматически привязывать новые worktree"
                onCheckedChange={(checked) => {
                  void persistDraft(nextSettingsForAutoAttachToggle(draft, Boolean(checked)));
                }}
              />
            }
          />
        </>
      ) : null}

      {!canOperate ? (
        <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
          Это подключение не имеет прав на изменение настроек SAP ADE в данном окружении.
        </p>
      ) : null}
    </SettingsSection>
  );
}

function CheckoutSapProjectSettings({
  member,
  showCheckout,
}: {
  readonly member: SidebarProjectGroupMember;
  readonly showCheckout: boolean;
}) {
  const navigate = useNavigate();
  const availability = useSapAdeAvailability(member.environmentId);
  const connection = useSapAdeConnection(member.environmentId);
  const { environments } = useEnvironments();
  const isConnected =
    environments.find((entry) => entry.environmentId === member.environmentId)?.connection.phase ===
    "connected";
  const canOperate = useEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope);

  return (
    <AvailableSapProjectSettings
      availability={availability}
      member={member}
      connection={connection}
      isConnected={isConnected}
      canOperate={canOperate}
      showCheckout={showCheckout}
      onNavigateSapSettings={(targetEnvironmentId) => {
        void navigate({
          to: "/settings/sap/landscape",
          search: { machine: targetEnvironmentId, project: undefined, checkout: undefined },
        });
      }}
    />
  );
}

export function AvailableSapProjectSettings({
  availability,
  connection,
  ...props
}: Omit<SapProjectSettingsCardProps, "connection"> & {
  readonly availability: ReturnType<typeof useSapAdeAvailability>;
  readonly connection: SapConnectionConfig | null;
}) {
  if (availability !== "enabled" || connection === null) return null;
  return (
    <T3SapHostProvider
      availability={availability}
      environment={{ hasOperateScope: () => props.canOperate }}
      environmentId={props.member.environmentId}
      isConnected={props.isConnected}
      navigation={{
        openSettings: () => props.onNavigateSapSettings(props.member.environmentId),
      }}
      reuseIfPresent
    >
      <SapProjectSettingsCard {...props} connection={connection} />
    </T3SapHostProvider>
  );
}

/** SAP ADE project-level configuration rendered inside ProjectSettingsPanel. */
export function SapProjectSettingsSection({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const checkouts = members.filter((member) => !member.isScratch);
  if (checkouts.length === 0) return null;
  return checkouts.map((member) => (
    <CheckoutSapProjectSettings
      key={member.physicalProjectKey}
      member={member}
      showCheckout={checkouts.length > 1}
    />
  ));
}
