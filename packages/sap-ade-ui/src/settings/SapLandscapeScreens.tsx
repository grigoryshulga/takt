import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Settings2Icon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  defaultEnvCapabilities,
  defaultGateway,
  formatEnvLabel,
  gatewayError,
  resolveProfileEnvironment,
  type CredentialMode,
  type GitChoice,
  type PublicLandscapeEnvironment,
  type SapEnvCapabilities,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsProfile,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapSettingsSnapshot, SapSettingsTestRequest } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsGroup } from "./SettingsLayout";
import { settingsErrorMessage as messageOf } from "./settingsError";

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];

const ENV_PILL_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  TEST: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_ROLE_LABELS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Чтение и запись",
  TEST: "Только чтение",
  PRD: "Ограничено",
};

const TOOL_CATALOG = [
  { key: "readSource", label: "Чтение кода" },
  { key: "activate", label: "Активация" },
  { key: "cts", label: "CTS" },
  { key: "se16Read", label: "SE16" },
  { key: "st22Dumps", label: "ST22" },
  { key: "atc", label: "ATC" },
  { key: "abapUnit", label: "ABAP Unit" },
] as const;

type ToolKey = (typeof TOOL_CATALOG)[number]["key"];

function isToolEnabledForEnv(
  env: SapEnvironment,
  capabilities: SapEnvCapabilities,
  tool: ToolKey,
): boolean {
  if (env === "DEV") return true;
  if (env === "TEST") {
    return tool === "readSource" || tool === "se16Read" || tool === "st22Dumps";
  }
  if (tool === "readSource") return capabilities.readSource;
  if (tool === "se16Read") return capabilities.se16Read;
  if (tool === "st22Dumps") return capabilities.st22Dumps;
  return false;
}

const CREDENTIAL_MODE_OPTIONS = [
  { value: "stored", label: "Системный Keyring / Хранилище" },
  { value: "files", label: "Файлы реквизитов (0600)" },
] as const;

const PROD_SWITCH_OPTIONS: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    key: "se16Read",
    title: "Разрешить чтение таблиц (SE16) в PRD",
    description: "Только выборочное чтение таблиц без изменений данных в продуктивной системе.",
  },
  {
    key: "st22Dumps",
    title: "Разрешить просмотр дампов (ST22) в PRD",
    description: "Доступ к диагностике runtime-дампов для анализа инцидентов в PRD.",
  },
  {
    key: "stmsStatus",
    title: "Разрешить просмотр статусов STMS в PRD",
    description: "Отображение статусов импорта транспортных запросов в маршруте STMS.",
  },
  {
    key: "readSource",
    title: "Разрешить чтение исходного кода в PRD",
    description: "Только просмотр исходного кода объектов без редактирования и активации.",
  },
];

interface ContourDraft {
  readonly baseUrl: string;
  readonly client: string;
  readonly system: string;
  readonly credentialMode: CredentialMode;
  readonly user: string;
  readonly password: string;
  readonly replaceSecret: boolean;
  readonly userFile: string;
  readonly passwordFile: string;
  readonly capabilities: SapEnvCapabilities;
}

export interface ContourTestState {
  readonly busy: boolean;
  readonly ok: boolean;
  readonly error: string | null;
}

export function buildContourTestRequest(params: {
  readonly profile: SettingsProfile;
  readonly env: SapEnvironment;
  readonly draft: ContourDraft;
  readonly initial: ContourDraft;
  readonly hasStoredSecret: boolean;
}): SapSettingsTestRequest {
  const { profile, env, draft, initial, hasStoredSecret } = params;
  const sendCredentials =
    shouldSendStoredCredentials(draft, initial, hasStoredSecret) && draft.password.length > 0;
  return {
    profileId: profile.id,
    env,
    environment: {
      env,
      system: draft.system.trim() || env,
      client: draft.client.trim(),
      baseUrl: draft.baseUrl.trim(),
      ...(draft.credentialMode === "files"
        ? {
            userFile: draft.userFile.trim(),
            passwordFile: draft.passwordFile.trim(),
          }
        : sendCredentials
          ? {
              credentials: {
                user: draft.user.trim(),
                password: draft.password,
              },
            }
          : {}),
    },
  };
}

export async function runContourSettingsTest(
  client: SapApiClient,
  request: SapSettingsTestRequest,
  baseUrl: string,
): Promise<ContourTestState> {
  try {
    const result = await client.request("sap.settingsTest", request, { timeoutMs: 45_000 });
    if (result.connected) {
      return { busy: false, ok: true, error: null };
    }
    return { busy: false, ok: false, error: `Ошибка подключения к ${baseUrl}` };
  } catch (failure) {
    return {
      busy: false,
      ok: false,
      error: messageOf(failure, `Таймаут подключения к ${baseUrl}`),
    };
  }
}

export function createContourDraft(
  profile: SettingsProfile,
  env: SapEnvironment,
  existing: PublicLandscapeEnvironment | null,
  keyringAvailable: boolean,
): ContourDraft {
  if (env === "DEV") {
    return {
      baseUrl: existing?.baseUrl ?? profile.baseUrl ?? defaultGateway,
      client: existing?.client ?? profile.client ?? "",
      system: existing?.system ?? profile.system ?? "",
      credentialMode:
        existing?.credentialMode ??
        profile.credentialMode ??
        (keyringAvailable ? "stored" : "files"),
      user: existing?.user ?? "",
      password: "",
      replaceSecret: false,
      userFile: existing?.userFile ?? profile.userFile ?? "",
      passwordFile: existing?.passwordFile ?? profile.passwordFile ?? "",
      capabilities: existing?.capabilities ?? defaultEnvCapabilities("DEV"),
    };
  }
  return {
    baseUrl: existing?.baseUrl ?? profile.baseUrl ?? defaultGateway,
    client: existing?.client ?? "",
    system: existing?.system ?? "",
    credentialMode: existing?.credentialMode ?? (keyringAvailable ? "stored" : "files"),
    user: existing?.user ?? "",
    password: "",
    replaceSecret: existing === null,
    userFile: existing?.userFile ?? "",
    passwordFile: existing?.passwordFile ?? "",
    capabilities: existing?.capabilities ?? defaultEnvCapabilities(env),
  };
}

interface ContourFieldErrors {
  readonly baseUrl?: string;
  readonly client?: string;
  readonly system?: string;
  readonly user?: string;
  readonly password?: string;
  readonly userFile?: string;
  readonly passwordFile?: string;
}

function shouldSendStoredCredentials(
  draft: ContourDraft,
  initial: ContourDraft,
  hasStoredSecret: boolean,
): boolean {
  if (draft.credentialMode !== "stored") return false;
  const userChanged = draft.user.trim() !== initial.user.trim();
  return !hasStoredSecret || draft.replaceSecret || userChanged || draft.password.length > 0;
}

function validateContourDraft(
  draft: ContourDraft,
  initial: ContourDraft,
  hasStoredSecret: boolean,
): ContourFieldErrors {
  const errors: {
    baseUrl?: string;
    client?: string;
    system?: string;
    user?: string;
    password?: string;
    userFile?: string;
    passwordFile?: string;
  } = {};
  const urlError = gatewayError(draft.baseUrl);
  if (urlError) errors.baseUrl = urlError;
  if (!/^[\w-]+$/.test(draft.system.trim())) {
    errors.system = "Введите ID системы из настроек шлюза.";
  }
  if (!/^\d{3}$/.test(draft.client.trim())) {
    errors.client = "Введите три цифры клиента.";
  }
  if (draft.credentialMode === "files") {
    if (!draft.userFile.trim()) errors.userFile = "Укажите путь к файлу логина.";
    if (!draft.passwordFile.trim()) errors.passwordFile = "Укажите путь к файлу пароля.";
  } else if (shouldSendStoredCredentials(draft, initial, hasStoredSecret)) {
    const trimmedUser = draft.user.trim();
    if (!trimmedUser || /[:\r\n\x00]/.test(trimmedUser)) {
      errors.user = "Введите логин SAP.";
    }
    if (!draft.password || /[\r\n\x00]/.test(draft.password)) {
      errors.password = "Введите пароль SAP.";
    }
  }
  return errors;
}

function isContourDraftDirty(draft: ContourDraft, initial: ContourDraft): boolean {
  return (
    draft.baseUrl !== initial.baseUrl ||
    draft.client !== initial.client ||
    draft.system !== initial.system ||
    draft.credentialMode !== initial.credentialMode ||
    draft.user !== initial.user ||
    draft.password.length > 0 ||
    draft.userFile !== initial.userFile ||
    draft.passwordFile !== initial.passwordFile
  );
}

function ProfileHeaderMenu({
  isDefault,
  hasGit,
  disabled,
  onSetDefault,
  onDuplicate,
  onEditParams,
  onDelete,
}: {
  readonly isDefault: boolean;
  readonly hasGit: boolean;
  readonly disabled: boolean;
  readonly onSetDefault: () => void;
  readonly onDuplicate: () => void;
  readonly onEditParams: () => void;
  readonly onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses profile detail overflow menu on outside click or Escape key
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
        data-slot="sap-profile-detail-menu"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        size="icon-sm"
        variant="outline"
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </SapButton>
      {open ? (
        <div
          className="dropdown-glass absolute top-full right-0 z-[130] mt-1 min-w-52 rounded-lg border border-border/60 p-1 shadow-md"
          data-slot="sap-profile-detail-menu-popup"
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
              onEditParams();
            }}
            role="menuitem"
            type="button"
          >
            <Settings2Icon aria-hidden className="size-3.5 text-muted-foreground" />
            Параметры профиля и Git
          </button>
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

interface LandscapeEnvironmentSectionProps {
  readonly profile: SettingsProfile;
  readonly env: SapEnvironment;
  readonly existing: PublicLandscapeEnvironment | null;
  readonly draft: ContourDraft;
  readonly fieldErrors?: ContourFieldErrors | undefined;
  readonly expanded: boolean;
  readonly configured: boolean;
  readonly testing: boolean;
  readonly testError: string | null;
  readonly testOk: boolean;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly storedAllowed: boolean;
  readonly mixedLandscape?: SapMixedFieldState | undefined;
  readonly mixedBusy?: boolean | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onToggleExpand: () => void;
  readonly onDraftChange: (next: ContourDraft) => void;
  readonly onTest: () => void;
  readonly onSaveContour: () => void;
  readonly onToggleProdCapability: (key: SapLandscapeCapabilityKey, enabled: boolean) => void;
  readonly onDeleteContour?: (() => void) | undefined;
}

function LandscapeEnvironmentSection({
  profile,
  env,
  existing,
  draft,
  fieldErrors = {},
  expanded,
  configured,
  testing,
  testError,
  testOk,
  saving,
  disabled,
  credentialPolicy,
  storedAllowed,
  mixedLandscape,
  mixedBusy = false,
  onApplyMixedToAll,
  onResetMixed,
  onSelectScopeEnvironment,
  onToggleExpand,
  onDraftChange,
  onTest,
  onSaveContour,
  onToggleProdCapability,
  onDeleteContour,
}: LandscapeEnvironmentSectionProps) {
  const isProd = env === "PRD";
  const isDev = env === "DEV";
  const envLabel = formatEnvLabel(env);
  const prdFileFallbackBlocked = credentialPolicy === "file-fallback" && isProd;
  const effectiveStoredAllowed = storedAllowed && !prdFileFallbackBlocked;
  const busy = disabled || saving;
  const capabilities = existing?.capabilities ?? draft.capabilities;

  const statusInfo = (() => {
    if (testError) {
      return {
        label: "Ошибка подключения",
        dotClass: "bg-[var(--sap-env-prd)]",
        textClass: "text-[var(--sap-env-prd-fg)]",
      };
    }
    if (testOk) {
      return { label: "Подключено", dotClass: "bg-success", textClass: "text-muted-foreground" };
    }
    if (!configured && !isDev) {
      return {
        label: "Не настроено",
        dotClass: "bg-muted-foreground/50",
        textClass: "text-muted-foreground",
      };
    }
    const verification = existing?.verification ?? (isDev ? profile.verification : undefined);
    if (verification === "verified") {
      return { label: "Подключено", dotClass: "bg-success", textClass: "text-muted-foreground" };
    }
    if (verification === "unverified") {
      return {
        label: "Нет связи",
        dotClass: "bg-[var(--sap-env-prd)]",
        textClass: "text-[var(--sap-env-prd-fg)]",
      };
    }
    return {
      label: "Не настроено",
      dotClass: "bg-muted-foreground/50",
      textClass: "text-muted-foreground",
    };
  })();

  const hasStoredSecret =
    existing?.credentialMode === "stored" || (isDev && profile.credentialMode === "stored");

  return (
    <div
      className="flex min-w-0 flex-col"
      data-sap-landscape-env={env}
      data-slot="sap-profile-contour"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3.5 py-3 sm:px-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span
            className={cn(
              "inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 font-medium text-2xs leading-none tracking-tight",
              ENV_PILL_CLASSES[env],
            )}
            data-sap-env={env.toLowerCase()}
          >
            {envLabel}
          </span>
          {!expanded && (configured || isDev) && draft.baseUrl ? (
            <span className="min-w-0 max-w-full truncate font-mono text-2xs text-muted-foreground">
              {draft.baseUrl}
            </span>
          ) : null}
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap",
              statusInfo.textClass,
            )}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", statusInfo.dotClass)}
            />
            {statusInfo.label}
          </span>
          {isProd && expanded ? (
            <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none">
              {ENV_ROLE_LABELS[env]}
            </span>
          ) : null}
          {!expanded && configured && !isDev ? (
            <span className="shrink-0 text-muted-foreground text-xs">{ENV_ROLE_LABELS[env]}</span>
          ) : null}
          {isDev ? (
            <SapMixedIndicator
              busy={busy || mixedBusy}
              mixed={mixedLandscape}
              onApplyToAll={onApplyMixedToAll}
              onResetDifferences={onResetMixed}
              onSelectEnvironment={onSelectScopeEnvironment}
            />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!configured && !isDev && !expanded ? (
            <SapButton disabled={busy} onClick={onToggleExpand} size="xs" variant="outline">
              <PlusIcon aria-hidden className="size-3" />
              {`Добавить контур ${envLabel}`}
            </SapButton>
          ) : (
            <>
              <SapButton
                disabled={busy || testing}
                onClick={onTest}
                pending={testing}
                pendingLabel="Проверяем…"
                size="xs"
                variant="ghost"
              >
                {testError ? "Повторить" : "Проверить"}
              </SapButton>
              <button
                aria-expanded={expanded}
                aria-label={
                  expanded ? `Свернуть контур ${envLabel}` : `Развернуть контур ${envLabel}`
                }
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={onToggleExpand}
                type="button"
              >
                {expanded ? (
                  <ChevronDownIcon aria-hidden className="size-4" />
                ) : (
                  <ChevronRightIcon aria-hidden className="size-4" />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {testError ? (
        <div className="px-3.5 pb-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/35 bg-error-surface/40 px-3 py-2 font-mono text-2xs text-error-foreground break-all">
            <span>{testError}</span>
          </div>
        </div>
      ) : null}

      {expanded ? (
        <div className="flex min-w-0 flex-col gap-4 px-3.5 pb-4 sm:px-4">
          <div className="space-y-2.5">
            <div className="font-medium text-foreground text-xs">Подключение</div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
              <div className="sm:col-span-2">
                <SapField error={fieldErrors.baseUrl} label="URL системы">
                  <SapInput
                    aria-label={`URL системы ${envLabel}`}
                    className="font-mono text-xs"
                    disabled={busy}
                    invalid={Boolean(fieldErrors.baseUrl)}
                    onChange={(event) =>
                      onDraftChange({ ...draft, baseUrl: event.currentTarget.value })
                    }
                    placeholder={
                      isProd
                        ? "https://sap-prd.internal.example:44300"
                        : env === "TEST"
                          ? "https://sap-test.internal.example:44300"
                          : "https://sap-dev.internal.example:44300"
                    }
                    value={draft.baseUrl}
                  />
                </SapField>
              </div>
              <SapField error={fieldErrors.client} label="Мандант">
                <SapInput
                  aria-label={`Мандант ${envLabel}`}
                  className="font-mono text-xs tabular-nums"
                  disabled={busy}
                  invalid={Boolean(fieldErrors.client)}
                  maxLength={3}
                  onChange={(event) =>
                    onDraftChange({ ...draft, client: event.currentTarget.value })
                  }
                  placeholder="100"
                  value={draft.client}
                />
              </SapField>
              <SapField error={fieldErrors.system} label="Система">
                <SapInput
                  aria-label={`ID системы ${envLabel}`}
                  className="font-mono text-xs"
                  disabled={busy}
                  invalid={Boolean(fieldErrors.system)}
                  onChange={(event) =>
                    onDraftChange({ ...draft, system: event.currentTarget.value })
                  }
                  placeholder={isProd ? "PRD" : env === "TEST" ? "TEST" : "DEV"}
                  value={draft.system}
                />
              </SapField>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="font-medium text-foreground text-xs">Учётные данные</div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,0.8fr)_minmax(0,1.2fr)]">
              <SapField label="Хранилище">
                <SapSelect
                  ariaLabel={`Хранилище учётных данных ${envLabel}`}
                  disabled={busy}
                  onValueChange={(value) =>
                    onDraftChange({
                      ...draft,
                      credentialMode: value === "files" ? "files" : "stored",
                    })
                  }
                  options={CREDENTIAL_MODE_OPTIONS.map((option) => ({
                    ...option,
                    disabled: option.value === "stored" && !effectiveStoredAllowed,
                  }))}
                  size="compact"
                  value={draft.credentialMode}
                />
              </SapField>
              {draft.credentialMode === "stored" ? (
                <>
                  <SapField error={fieldErrors.user} label="Пользователь">
                    <SapInput
                      aria-label={`Пользователь ${envLabel}`}
                      autoComplete="username"
                      className="font-mono text-xs"
                      disabled={busy}
                      invalid={Boolean(fieldErrors.user)}
                      onChange={(event) =>
                        onDraftChange({ ...draft, user: event.currentTarget.value })
                      }
                      placeholder="ABAP_USER"
                      value={draft.user}
                    />
                  </SapField>
                  <SapField error={fieldErrors.password} label="Секрет">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {draft.replaceSecret || !hasStoredSecret ? (
                        <SapInput
                          aria-label={`Пароль ${envLabel}`}
                          autoComplete="new-password"
                          className="min-w-0 flex-1 font-mono text-xs"
                          disabled={busy}
                          invalid={Boolean(fieldErrors.password)}
                          onChange={(event) =>
                            onDraftChange({ ...draft, password: event.currentTarget.value })
                          }
                          placeholder="Введите новый пароль"
                          type="password"
                          value={draft.password}
                        />
                      ) : (
                        <div
                          className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--control-radius)] border border-input bg-muted/40 px-2.5 font-mono text-xs text-muted-foreground tracking-widest select-none"
                          data-slot="sap-secret-masked"
                        >
                          ••••••••••
                        </div>
                      )}
                      {hasStoredSecret ? (
                        <SapButton
                          disabled={busy}
                          onClick={() =>
                            onDraftChange({
                              ...draft,
                              replaceSecret: !draft.replaceSecret,
                              password: "",
                            })
                          }
                          size="xs"
                          variant="outline"
                        >
                          {draft.replaceSecret ? "Отмена" : "Заменить"}
                        </SapButton>
                      ) : null}
                    </div>
                  </SapField>
                </>
              ) : (
                <>
                  <SapField error={fieldErrors.userFile} label="Файл логина">
                    <SapInput
                      aria-label={`Файл логина ${envLabel}`}
                      className="font-mono text-xs"
                      disabled={busy}
                      invalid={Boolean(fieldErrors.userFile)}
                      onChange={(event) =>
                        onDraftChange({ ...draft, userFile: event.currentTarget.value })
                      }
                      placeholder="/home/user/.sap/user"
                      value={draft.userFile}
                    />
                  </SapField>
                  <SapField error={fieldErrors.passwordFile} label="Файл пароля">
                    <SapInput
                      aria-label={`Файл пароля ${envLabel}`}
                      className="font-mono text-xs"
                      disabled={busy}
                      invalid={Boolean(fieldErrors.passwordFile)}
                      onChange={(event) =>
                        onDraftChange({ ...draft, passwordFile: event.currentTarget.value })
                      }
                      placeholder="/home/user/.sap/password"
                      value={draft.passwordFile}
                    />
                  </SapField>
                </>
              )}
            </div>
            {prdFileFallbackBlocked ? (
              <SapAlert size="compact" title="PRD и файл 0600 несовместимы" tone="danger">
                Для PRD-контура сохранение пароля в файл 0600 запрещено. Используйте системное
                хранилище, 1Password или файлы реквизитов.
              </SapAlert>
            ) : null}
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium text-foreground text-xs">
                {isProd ? "Режим и Production-capability" : "Режим и доступные инструменты"}
              </div>
              <div
                aria-label={`Режим контура ${envLabel}`}
                className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[var(--control-radius)] bg-muted/85 p-0.5"
              >
                {ENV_ORDER.map((modeEnv) => {
                  const selected = modeEnv === env;
                  return (
                    <span
                      className={cn(
                        "inline-flex h-6 shrink-0 items-center rounded-md px-2 font-medium text-2xs leading-none whitespace-nowrap",
                        selected
                          ? "border border-border/50 bg-popover text-foreground shadow-xs/10"
                          : "text-muted-foreground/75",
                      )}
                      data-active={selected}
                      key={modeEnv}
                    >
                      {ENV_ROLE_LABELS[modeEnv]}
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5" data-slot="sap-contour-tools">
              {TOOL_CATALOG.map((tool) => {
                const enabled = isToolEnabledForEnv(env, capabilities, tool.key);
                return (
                  <span
                    className={cn(
                      "inline-flex h-6 items-center gap-1.5 rounded-md border px-2 font-medium text-2xs leading-none",
                      enabled
                        ? "border-border/60 bg-[var(--sap-env-test-surface)]/65 text-foreground"
                        : "border-border/40 bg-muted/40 text-muted-foreground/70",
                    )}
                    data-enabled={enabled}
                    key={tool.key}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        enabled ? "bg-[var(--sap-env-test)]" : "bg-muted-foreground/40",
                      )}
                    />
                    {tool.label}
                  </span>
                );
              })}
            </div>

            {isProd ? (
              <div
                className="divide-y divide-border/40 border-t border-border/40 pt-1"
                data-slot="sap-prod-capabilities"
              >
                {PROD_SWITCH_OPTIONS.map((option) => (
                  <div className="flex items-center justify-between gap-4 py-2.5" key={option.key}>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium text-foreground text-xs">{option.title}</div>
                      <p className="text-muted-foreground text-2xs leading-normal">
                        {option.description}
                      </p>
                    </div>
                    <SapSwitch
                      aria-label={option.title}
                      checked={capabilities[option.key]}
                      disabled={busy || !configured}
                      onCheckedChange={(checked) => onToggleProdCapability(option.key, checked)}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2.5">
            <div>
              {!isDev && existing && onDeleteContour ? (
                <SapButton
                  disabled={busy}
                  onClick={onDeleteContour}
                  size="xs"
                  variant="destructive-outline"
                >
                  {`Удалить контур ${envLabel}…`}
                </SapButton>
              ) : null}
            </div>
            <SapButton
              disabled={busy || (draft.credentialMode === "stored" && !effectiveStoredAllowed)}
              loading={saving}
              onClick={onSaveContour}
              size="xs"
              variant="outline"
            >
              {configured || isDev ? `Сохранить ${envLabel}` : `Добавить ${envLabel}`}
            </SapButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface SapProfileDetailScreenProps {
  readonly profile: SettingsProfile | null;
  readonly snapshot: SapSettingsSnapshot;
  readonly client: SapApiClient;
  readonly defaultGit?: GitChoice | null | undefined;
  readonly disabled: boolean;
  readonly savingEnv: SapEnvironment | null;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly storedAllowed: boolean;
  readonly mixedLandscape?: SapMixedFieldState | undefined;
  readonly mixedBusy?: boolean | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onBack: () => void;
  readonly onSnapshot: (next: SapSettingsSnapshot) => void;
  readonly onFeedback: (message: string) => void;
  readonly onError: (message: string) => void;
  readonly onSetDefault: (profile: SettingsProfile) => void;
  readonly onDuplicate: (profile: SettingsProfile) => void;
  readonly onEditParams: (profile: SettingsProfile) => void;
  readonly onDeleteProfile: (profile: SettingsProfile) => void;
  readonly onDeleteContour: (env: Exclude<SapEnvironment, "DEV">) => void;
  readonly onToggleProdCapability: (key: SapLandscapeCapabilityKey, enabled: boolean) => void;
}

export function SapProfileDetailScreen({
  profile,
  snapshot,
  client,
  defaultGit,
  disabled,
  savingEnv,
  credentialPolicy,
  storedAllowed,
  mixedLandscape,
  mixedBusy = false,
  onApplyMixedToAll,
  onResetMixed,
  onSelectScopeEnvironment,
  onBack,
  onSnapshot,
  onFeedback,
  onError,
  onSetDefault,
  onDuplicate,
  onEditParams,
  onDeleteProfile,
  onDeleteContour,
  onToggleProdCapability,
}: SapProfileDetailScreenProps) {
  const [expandedEnvs, setExpandedEnvs] = useState<Readonly<Record<SapEnvironment, boolean>>>(
    () => ({
      DEV: true,
      TEST: false,
      PRD: Boolean(profile && resolveProfileEnvironment(profile, "PRD")),
    }),
  );
  const [drafts, setDrafts] = useState<Partial<Record<SapEnvironment, ContourDraft>>>({});
  const [fieldErrorsByEnv, setFieldErrorsByEnv] = useState<
    Partial<Record<SapEnvironment, ContourFieldErrors>>
  >({});
  const [testState, setTestState] = useState<Partial<Record<SapEnvironment, ContourTestState>>>({});
  const [savingContour, setSavingContour] = useState<SapEnvironment | null>(null);

  if (!profile) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/60 bg-card/40 px-4 py-5 shadow-xs/5"
        data-slot="sap-profile-not-found"
      >
        <div className="space-y-1">
          <h1 className="font-semibold text-base text-foreground">Профиль не найден</h1>
          <p className="text-muted-foreground text-xs">
            Профиль удалён или недоступен в текущем окружении.
          </p>
        </div>
        <SapButton onClick={onBack} size="sm" variant="outline">
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </SapButton>
      </div>
    );
  }

  const isDefault = Boolean(
    profile.git &&
    defaultGit &&
    profile.git.projectId === defaultGit.projectId &&
    profile.git.baseBranch === defaultGit.baseBranch,
  );

  const initialFor = (env: SapEnvironment): ContourDraft => {
    const existing = resolveProfileEnvironment(profile, env);
    return createContourDraft(profile, env, existing, snapshot.keyringAvailable);
  };

  const draftFor = (env: SapEnvironment): ContourDraft => drafts[env] ?? initialFor(env);

  const configuredEnvs = ENV_ORDER.filter((env) => {
    if (env === "DEV") return true;
    const entry = resolveProfileEnvironment(profile, env);
    return entry !== null && entry.enabled !== false;
  });

  const dirtyEnvs = ENV_ORDER.filter((env) => {
    const current = drafts[env];
    return current ? isContourDraftDirty(current, initialFor(env)) : false;
  });

  const hasStoredSecretFor = (env: SapEnvironment): boolean => {
    const existing = resolveProfileEnvironment(profile, env);
    return (
      existing?.credentialMode === "stored" ||
      (env === "DEV" && profile.credentialMode === "stored")
    );
  };

  const testContour = async (env: SapEnvironment) => {
    const draft = draftFor(env);
    const initial = initialFor(env);
    const hasStoredSecret = hasStoredSecretFor(env);
    const validationErrors = validateContourDraft(draft, initial, hasStoredSecret);
    setFieldErrorsByEnv((current) => ({ ...current, [env]: validationErrors }));
    if (Object.keys(validationErrors).length > 0) {
      setExpandedEnvs((current) => ({ ...current, [env]: true }));
      return;
    }
    const request = buildContourTestRequest({
      profile,
      env,
      draft,
      initial,
      hasStoredSecret,
    });
    setTestState((current) => ({
      ...current,
      [env]: { busy: true, ok: false, error: null },
    }));
    const outcome = await runContourSettingsTest(client, request, draft.baseUrl);
    setTestState((current) => ({
      ...current,
      [env]: outcome,
    }));
    if (outcome.ok) {
      onFeedback(`Подключение ${formatEnvLabel(env)} подтверждено.`);
    }
  };

  const saveContour = async (
    env: SapEnvironment,
    revisionOverride?: number,
  ): Promise<number | null> => {
    const draft = draftFor(env);
    const initial = initialFor(env);
    const hasStoredSecret = hasStoredSecretFor(env);
    const validationErrors = validateContourDraft(draft, initial, hasStoredSecret);
    setFieldErrorsByEnv((current) => ({ ...current, [env]: validationErrors }));
    if (Object.keys(validationErrors).length > 0) {
      setExpandedEnvs((current) => ({ ...current, [env]: true }));
      return null;
    }
    const sendCredentials =
      shouldSendStoredCredentials(draft, initial, hasStoredSecret) && draft.password.length > 0;
    const revision = revisionOverride ?? snapshot.revision;
    const envLabel = formatEnvLabel(env);
    setSavingContour(env);
    onError("");
    try {
      let next: SapSettingsSnapshot;
      if (env === "DEV") {
        next = await client.request("sap.settingsSaveProfile", {
          revision,
          verify: false,
          profile: {
            id: profile.id,
            label: profile.label,
            system: draft.system.trim() || profile.system,
            client: draft.client.trim() || profile.client,
            baseUrl: draft.baseUrl.trim() || profile.baseUrl,
            ...(profile.defaultEnv ? { defaultEnv: profile.defaultEnv } : {}),
            ...(profile.allowedNamespaces ? { allowedNamespaces: profile.allowedNamespaces } : {}),
            ...(profile.architecturePath !== undefined
              ? { architecturePath: profile.architecturePath }
              : {}),
            git: profile.git ?? null,
            ...(draft.credentialMode === "files"
              ? {
                  userFile: draft.userFile.trim(),
                  passwordFile: draft.passwordFile.trim(),
                }
              : sendCredentials
                ? {
                    credentials: {
                      user: draft.user.trim(),
                      password: draft.password,
                    },
                  }
                : {}),
          },
        });
      } else {
        next = await client.request("sap.settingsSaveEnvironment", {
          revision,
          profileId: profile.id,
          env,
          environment: {
            system: draft.system.trim() || env,
            client: draft.client.trim(),
            baseUrl: draft.baseUrl.trim(),
            enabled: true,
            credentialMode: draft.credentialMode,
            ...(draft.credentialMode === "files"
              ? {
                  userFile: draft.userFile.trim(),
                  passwordFile: draft.passwordFile.trim(),
                }
              : sendCredentials
                ? {
                    credentials: {
                      user: draft.user.trim(),
                      password: draft.password,
                    },
                  }
                : {}),
            capabilities:
              resolveProfileEnvironment(profile, env)?.capabilities ?? draft.capabilities,
          },
          verify: false,
        });
      }
      onSnapshot(next);
      setDrafts((current) => {
        const copy = { ...current };
        delete copy[env];
        return copy;
      });
      setFieldErrorsByEnv((current) => {
        const copy = { ...current };
        delete copy[env];
        return copy;
      });
      onFeedback(`Контур ${envLabel} сохранён.`);
      return next.revision;
    } catch (failure) {
      onError(messageOf(failure, `Не удалось сохранить контур ${envLabel}.`));
      return null;
    } finally {
      setSavingContour(null);
    }
  };

  const handleHeaderSave = () => {
    if (dirtyEnvs.length === 0) return;
    void (async () => {
      let currentRevision = snapshot.revision;
      for (const env of dirtyEnvs) {
        const nextRevision = await saveContour(env, currentRevision);
        if (nextRevision === null) break;
        currentRevision = nextRevision;
      }
    })();
  };

  const handleTestAll = () => {
    void (async () => {
      for (const env of configuredEnvs) {
        await testContour(env);
      }
    })();
  };

  const anyTesting = Object.values(testState).some((item) => item?.busy);

  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="sap-profile-detail">
      <div className="flex flex-col gap-2 px-1">
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </button>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="font-semibold text-foreground text-lg tracking-tight">
              {profile.label}
            </h1>
            {isDefault ? (
              <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none">
                По умолчанию
              </span>
            ) : null}
            <span className="truncate text-muted-foreground text-xs">{profile.system}</span>
            <div className="flex shrink-0 items-center gap-1">
              {configuredEnvs.map((env) => (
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
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <SapButton
              disabled={disabled || anyTesting}
              onClick={handleTestAll}
              pending={anyTesting}
              pendingLabel="Проверяем…"
              size="sm"
              variant="outline"
            >
              Проверить подключение
            </SapButton>
            <SapButton
              disabled={disabled || savingContour !== null || dirtyEnvs.length === 0}
              loading={savingContour !== null}
              onClick={handleHeaderSave}
              size="sm"
              variant="default"
            >
              Сохранить
            </SapButton>
            <ProfileHeaderMenu
              disabled={disabled}
              hasGit={Boolean(profile.git)}
              isDefault={isDefault}
              onDelete={() => onDeleteProfile(profile)}
              onDuplicate={() => onDuplicate(profile)}
              onEditParams={() => onEditParams(profile)}
              onSetDefault={() => onSetDefault(profile)}
            />
          </div>
        </div>
      </div>

      <SapSettingsGroup>
        {ENV_ORDER.map((env) => {
          const existing = resolveProfileEnvironment(profile, env);
          const configured = env === "DEV" || (existing !== null && existing.enabled !== false);
          const ts = testState[env];
          return (
            <LandscapeEnvironmentSection
              configured={configured}
              credentialPolicy={credentialPolicy}
              disabled={disabled}
              draft={draftFor(env)}
              env={env}
              existing={existing}
              expanded={expandedEnvs[env]}
              fieldErrors={fieldErrorsByEnv[env]}
              key={env}
              mixedBusy={mixedBusy}
              mixedLandscape={env === "DEV" ? mixedLandscape : undefined}
              onApplyMixedToAll={onApplyMixedToAll}
              onDeleteContour={env === "DEV" ? undefined : () => onDeleteContour(env)}
              onDraftChange={(next) => {
                setDrafts((current) => ({ ...current, [env]: next }));
                setFieldErrorsByEnv((current) => {
                  if (!current[env]) return current;
                  const copy = { ...current };
                  delete copy[env];
                  return copy;
                });
              }}
              onResetMixed={onResetMixed}
              onSaveContour={() => void saveContour(env)}
              onSelectScopeEnvironment={onSelectScopeEnvironment}
              onTest={() => void testContour(env)}
              onToggleExpand={() =>
                setExpandedEnvs((current) => ({ ...current, [env]: !current[env] }))
              }
              onToggleProdCapability={onToggleProdCapability}
              profile={profile}
              saving={savingContour === env || savingEnv === env}
              storedAllowed={storedAllowed}
              testError={ts?.error ?? null}
              testing={Boolean(ts?.busy)}
              testOk={Boolean(ts?.ok)}
            />
          );
        })}
      </SapSettingsGroup>
    </div>
  );
}
