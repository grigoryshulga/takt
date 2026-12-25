import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DatabaseIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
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
  type SettingsDraft,
  type SettingsProfile,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapSettingsSnapshot, SapSettingsTestRequest } from "../core/sapRpcTypes";
import type { BranchCatalog } from "../core/models";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { SapField, SapInput } from "../core/ui/SapInput";
import { GitFields } from "./ProfileEditorForm";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";
import type { CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsGroup } from "./SettingsLayout";
import { settingsErrorMessage as messageOf } from "./settingsError";

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "TEST", "PRD"];
const STMS_ROUTE_ENVS: readonly ("DEV" | "TEST" | "PRD")[] = ["DEV", "TEST", "PRD"];

const ENV_ROLE_LABELS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Чтение и запись",
  DEV_DATA: "Только чтение",
  TEST: "Только чтение",
  PRD: "Ограничено",
};

function formatContourDisplayName(env: SapEnvironment): string {
  return env === "DEV_DATA" ? "DEV Данные" : formatEnvLabel(env);
}

const PROD_SWITCH_OPTIONS: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly label: string;
}[] = [
  { key: "se16Read", label: "Чтение таблиц (SE16)" },
  { key: "st22Dumps", label: "Просмотр дампов (ST22)" },
  { key: "stmsStatus", label: "Статусы переносов (STMS)" },
  { key: "readSource", label: "Чтение исходного кода" },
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

interface ProfileMetaDraft {
  readonly label: string;
  readonly namespaces: string;
  readonly git: GitChoice | null;
}

interface ProfileMetaErrors {
  readonly label?: string | undefined;
  readonly namespaces?: string | undefined;
}

export interface ContourTestState {
  readonly busy: boolean;
  readonly ok: boolean;
  readonly error: string | null;
}

function isEnvConfigured(
  profile: SettingsProfile | null,
  env: Exclude<SapEnvironment, "DEV">,
): boolean {
  if (!profile) return false;
  const entry = resolveProfileEnvironment(profile, env);
  return entry !== null && entry.enabled !== false;
}

function sameGit(left: GitChoice | null | undefined, right: GitChoice | null | undefined): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.projectId === right.projectId && left.baseBranch === right.baseBranch;
}

function sameCapabilities(left: SapEnvCapabilities, right: SapEnvCapabilities): boolean {
  return (
    left.se16Read === right.se16Read &&
    left.st22Dumps === right.st22Dumps &&
    left.stmsStatus === right.stmsStatus &&
    left.readSource === right.readSource
  );
}

function parseNamespaces(raw: string): string[] {
  return raw.trim() ? raw.split(",").map((value) => value.trim().toUpperCase()) : [];
}

function namespacesEqual(raw: string, saved: readonly string[] | undefined): boolean {
  const normalize = (values: readonly string[]) => [...new Set(values)].sort().join(",");
  return normalize(parseNamespaces(raw)) === normalize(saved ?? []);
}

function validateProfileMeta(meta: ProfileMetaDraft): ProfileMetaErrors {
  const errors: { label?: string; namespaces?: string } = {};
  if (!meta.label.trim()) {
    errors.label = "Введите название профиля.";
  }
  const namespaces = parseNamespaces(meta.namespaces);
  if (namespaces.length > 32 || namespaces.some((value) => !/^\/[A-Z0-9_]{1,30}\/$/.test(value))) {
    errors.namespaces = "Введите пространства имён через запятую, например /ACME/, /CORP/.";
  }
  return errors;
}

function effectiveCredentialModeFor(draft: ContourDraft, initial: ContourDraft): CredentialMode {
  if (draft.credentialMode === "stored") return "stored";
  const userEntered = draft.user.trim() !== initial.user.trim() && draft.user.trim().length > 0;
  if (draft.replaceSecret || draft.password.length > 0 || userEntered) {
    return "stored";
  }
  return "files";
}

function shouldSendStoredCredentials(
  draft: ContourDraft,
  initial: ContourDraft,
  hasStoredSecret: boolean,
): boolean {
  if (effectiveCredentialModeFor(draft, initial) !== "stored") return false;
  const userChanged = draft.user.trim() !== initial.user.trim();
  return !hasStoredSecret || draft.replaceSecret || userChanged || draft.password.length > 0;
}

export function buildContourTestRequest(params: {
  readonly profile: SettingsProfile;
  readonly env: SapEnvironment;
  readonly draft: ContourDraft;
  readonly initial: ContourDraft;
  readonly hasStoredSecret: boolean;
}): SapSettingsTestRequest {
  const { profile, env, draft, initial, hasStoredSecret } = params;
  const effectiveMode = effectiveCredentialModeFor(draft, initial);
  const sendCredentials =
    effectiveMode === "stored" &&
    shouldSendStoredCredentials(draft, initial, hasStoredSecret) &&
    draft.password.length > 0;
  return {
    profileId: profile.id,
    env,
    environment: {
      env,
      system: draft.system.trim() || env,
      client: draft.client.trim(),
      baseUrl: draft.baseUrl.trim(),
      ...(effectiveMode === "files"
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
  _keyringAvailable: boolean,
): ContourDraft {
  if (env === "DEV") {
    return {
      baseUrl: existing?.baseUrl ?? profile.baseUrl ?? defaultGateway,
      client: existing?.client ?? profile.client ?? "",
      system: existing?.system ?? profile.system ?? "",
      credentialMode: existing?.credentialMode ?? profile.credentialMode ?? "stored",
      user: existing?.user ?? "",
      password: "",
      replaceSecret: false,
      userFile: existing?.userFile ?? profile.userFile ?? "",
      passwordFile: existing?.passwordFile ?? profile.passwordFile ?? "",
      capabilities: existing?.capabilities ?? defaultEnvCapabilities("DEV"),
    };
  }
  if (env === "DEV_DATA") {
    const devEnv = resolveProfileEnvironment(profile, "DEV");
    return {
      baseUrl: existing?.baseUrl ?? devEnv?.baseUrl ?? profile.baseUrl ?? defaultGateway,
      client: existing?.client ?? "",
      system: existing?.system ?? devEnv?.system ?? profile.system ?? "",
      credentialMode: existing?.credentialMode ?? "stored",
      user: existing?.user ?? "",
      password: "",
      replaceSecret: existing === null,
      userFile: existing?.userFile ?? "",
      passwordFile: existing?.passwordFile ?? "",
      capabilities: existing?.capabilities ?? defaultEnvCapabilities("DEV_DATA"),
    };
  }
  return {
    baseUrl: existing?.baseUrl ?? profile.baseUrl ?? defaultGateway,
    client: existing?.client ?? "",
    system: existing?.system ?? "",
    credentialMode: existing?.credentialMode ?? "stored",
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
  } = {};
  const urlError = gatewayError(draft.baseUrl);
  if (urlError) errors.baseUrl = urlError;
  if (!/^[\w-]+$/.test(draft.system.trim())) {
    errors.system = "Введите ID системы из настроек шлюза.";
  }
  if (!/^\d{3}$/.test(draft.client.trim())) {
    errors.client = "Введите три цифры клиента.";
  }
  const effectiveMode = effectiveCredentialModeFor(draft, initial);
  if (effectiveMode === "stored" && shouldSendStoredCredentials(draft, initial, hasStoredSecret)) {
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

function isContourDraftDirty(
  draft: ContourDraft,
  initial: ContourDraft,
  env: SapEnvironment,
): boolean {
  const capabilitiesDirty =
    env === "PRD" && !sameCapabilities(draft.capabilities, initial.capabilities);
  return (
    draft.baseUrl !== initial.baseUrl ||
    draft.client !== initial.client ||
    draft.system !== initial.system ||
    draft.credentialMode !== initial.credentialMode ||
    draft.user !== initial.user ||
    draft.password.length > 0 ||
    capabilitiesDirty
  );
}

function storageBlockMessage(policy: CredentialStoragePolicy, isProd: boolean): string {
  if (policy === "file-fallback" && isProd) {
    return "Для PRD-контура сохранение пароля в файл 0600 запрещено. Настройте системный Keyring или 1Password (op://).";
  }
  if (policy === "file-fallback") {
    return "Хранилище ОС недоступно. Разрешите хранение в файле 0600 для не-PRD контуров или настройте системный Keyring.";
  }
  return "Сохранение паролей в хранилище заблокировано. Настройте системный Keyring или 1Password (op://).";
}

function ProfileHeaderMenu({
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
          className="dropdown-glass absolute top-full right-0 z-[130] mt-1 min-w-48 rounded-lg border border-border/60 p-1 shadow-md"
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
  readonly initial: ContourDraft;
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
  readonly onDismissTestError?: (() => void) | undefined;
  readonly onDeleteContour?: (() => void) | undefined;
  readonly onAddDevData?: (() => void) | undefined;
  readonly onCancelAdd?: (() => void) | undefined;
  readonly onSaveSingleContour?: (() => void) | undefined;
  readonly prefilledFromDev?: { readonly baseUrl: boolean; readonly system: boolean } | undefined;
}

function LandscapeEnvironmentSection({
  profile,
  env,
  existing,
  initial,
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
  onDismissTestError,
  onDeleteContour,
  onAddDevData,
  onCancelAdd,
  onSaveSingleContour,
  prefilledFromDev,
}: LandscapeEnvironmentSectionProps) {
  const isProd = env === "PRD";
  const isDev = env === "DEV";
  const isDevData = env === "DEV_DATA";
  const envLabel = formatEnvLabel(env);
  const envDisplayName = formatContourDisplayName(env);
  const prdFileFallbackBlocked = credentialPolicy === "file-fallback" && isProd;
  const effectiveStoredAllowed = storedAllowed && !prdFileFallbackBlocked;
  const busy = disabled || saving;

  const hasStoredSecret =
    existing?.credentialMode === "stored" || (isDev && profile.credentialMode === "stored");
  const isLegacyFiles =
    existing?.credentialMode === "files" || (isDev && profile.credentialMode === "files");
  const hasSavedSecret = hasStoredSecret || isLegacyFiles;
  const editingPassword = draft.replaceSecret || !hasSavedSecret;
  const effectiveMode = effectiveCredentialModeFor(draft, initial);
  const willWriteStored =
    effectiveMode === "stored" && shouldSendStoredCredentials(draft, initial, hasStoredSecret);

  const statusInfo = (() => {
    if (testing) {
      return {
        label: "Проверка…",
        dotClass: "bg-muted-foreground/60",
        textClass: "text-muted-foreground",
      };
    }
    if (testError) {
      return {
        label: "Ошибка подключения",
        dotClass: "bg-error",
        textClass: "text-error-foreground",
      };
    }
    if (testOk) {
      return { label: "Подключено", dotClass: "bg-success", textClass: "text-muted-foreground" };
    }
    if (!configured && !isDev) {
      return {
        label: isDevData ? "Не проверено" : "Не настроено",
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
        label: "Ошибка подключения",
        dotClass: "bg-error",
        textClass: "text-error-foreground",
      };
    }
    return {
      label: isDevData ? "Не проверено" : "Не настроено",
      dotClass: "bg-muted-foreground/50",
      textClass: "text-muted-foreground",
    };
  })();

  return (
    <div
      className="flex min-w-0 flex-col"
      data-sap-landscape-env={env}
      data-slot="sap-profile-contour"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
          <SapContourBadge env={env} />
          {isDevData ? (
            <span className="shrink-0 font-medium text-foreground text-xs">DEV Данные</span>
          ) : null}
          {!expanded && (configured || isDev) && draft.baseUrl ? (
            <span className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground sm:inline">
              {draft.baseUrl}
            </span>
          ) : null}
          <span
            className={cn(
              "inline-flex min-w-0 shrink-0 items-center gap-1.5 text-2xs whitespace-nowrap sm:text-xs",
              statusInfo.textClass,
            )}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", statusInfo.dotClass)}
            />
            <span className="truncate">{statusInfo.label}</span>
          </span>
          {isDevData ? (
            <span
              className="hidden h-5 shrink-0 items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)]/50 px-1.5 font-medium text-2xs text-[var(--sap-env-dev-fg)] leading-none sm:inline-flex"
              data-slot="sap-dev-data-readonly-badge"
            >
              <LockIcon aria-hidden className="size-2.5 shrink-0" />
              <span>Только чтение</span>
            </span>
          ) : (
            <span className="hidden shrink-0 text-muted-foreground text-2xs sm:inline">
              {ENV_ROLE_LABELS[env]}
            </span>
          )}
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

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {!configured && !isDev && !expanded ? (
            <SapButton disabled={busy} onClick={onToggleExpand} size="xs" variant="outline">
              <PlusIcon aria-hidden className="size-3" />
              <span className="hidden sm:inline">{`Добавить контур ${envDisplayName}`}</span>
              <span className="sm:hidden">{`Добавить ${envLabel}`}</span>
            </SapButton>
          ) : (
            <>
              <SapButton
                disabled={busy || testing}
                onClick={onTest}
                pending={testing}
                pendingLabel="Проверяем…"
                size="xs"
                variant={testError || testing ? "outline" : "ghost"}
              >
                {testError ? "Повторить" : "Проверить"}
              </SapButton>
              <button
                aria-expanded={expanded}
                aria-label={
                  expanded
                    ? `Свернуть контур ${envDisplayName}`
                    : `Развернуть контур ${envDisplayName}`
                }
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
        <div className="px-3 pb-2.5 sm:px-4" data-slot="sap-contour-test-error">
          <div className="flex items-start justify-between gap-2 rounded-lg border border-error/45 bg-error-surface px-3 py-2 font-mono text-2xs text-error-foreground break-words">
            <span className="min-w-0 flex-1">{testError}</span>
            {onDismissTestError ? (
              <button
                aria-label="Скрыть ошибку подключения"
                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-error-foreground/80 outline-none hover:bg-error/15 hover:text-error-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={onDismissTestError}
                type="button"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {expanded ? (
        <div className="flex min-w-0 flex-col gap-2.5 px-3 pb-3.5 sm:px-4">
          <div className="grid grid-cols-[minmax(0,1fr)_5.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_6.875rem_5rem] sm:gap-2.5">
            <SapField
              className="col-span-2 sm:col-span-1"
              error={fieldErrors.baseUrl}
              label={
                prefilledFromDev?.baseUrl ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span>URL системы</span>
                    <span
                      className="rounded-xs bg-[var(--sap-env-dev-surface)] px-1 py-0.5 font-mono text-3xs font-medium text-[var(--sap-env-dev-fg)] leading-none"
                      data-slot="sap-prefill-tag"
                    >
                      из DEV
                    </span>
                  </span>
                ) : (
                  "URL системы"
                )
              }
            >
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
                    ? "https://sap-prd.example.com"
                    : env === "TEST"
                      ? "https://sap-test.example.com"
                      : "https://sap-dev.example.com"
                }
                value={draft.baseUrl}
              />
            </SapField>
            <SapField
              error={fieldErrors.system}
              label={
                prefilledFromDev?.system ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span>Система</span>
                    <span
                      className="rounded-xs bg-[var(--sap-env-dev-surface)] px-1 py-0.5 font-mono text-3xs font-medium text-[var(--sap-env-dev-fg)] leading-none"
                      data-slot="sap-prefill-tag"
                    >
                      из DEV
                    </span>
                  </span>
                ) : (
                  "Система"
                )
              }
            >
              <SapInput
                aria-label={`ID системы ${envLabel}`}
                className="font-mono text-xs"
                disabled={busy}
                invalid={Boolean(fieldErrors.system)}
                onChange={(event) => onDraftChange({ ...draft, system: event.currentTarget.value })}
                placeholder={isProd ? "S4P" : env === "TEST" ? "S4T" : "S4D"}
                value={draft.system}
              />
            </SapField>
            <SapField error={fieldErrors.client} label="Мандант">
              <SapInput
                aria-label={`Мандант ${envLabel}`}
                className="font-mono text-xs tabular-nums"
                disabled={busy}
                invalid={Boolean(fieldErrors.client)}
                maxLength={3}
                onChange={(event) => onDraftChange({ ...draft, client: event.currentTarget.value })}
                placeholder={isDevData ? "3 цифры" : "100"}
                value={draft.client}
              />
            </SapField>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
            <SapField error={fieldErrors.user} label="Пользователь">
              <SapInput
                aria-label={`Пользователь ${envLabel}`}
                autoComplete="username"
                className="font-mono text-xs"
                disabled={busy}
                invalid={Boolean(fieldErrors.user)}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (hasSavedSecret && !draft.replaceSecret) {
                    if (value.trim() !== initial.user.trim()) {
                      onDraftChange({
                        ...draft,
                        user: value,
                        replaceSecret: true,
                        credentialMode: "stored",
                        password: "",
                      });
                    } else {
                      onDraftChange({
                        ...draft,
                        user: value,
                        credentialMode: initial.credentialMode,
                      });
                    }
                    return;
                  }
                  onDraftChange({ ...draft, user: value });
                }}
                placeholder="ABAP_USER"
                value={draft.user}
              />
            </SapField>
            <SapField error={fieldErrors.password} label="Пароль">
              <div className="flex min-w-0 items-center gap-1.5">
                {editingPassword ? (
                  <SapInput
                    aria-label={`Пароль ${envLabel}`}
                    autoComplete="new-password"
                    className="min-w-0 flex-1 font-mono text-xs"
                    disabled={busy}
                    invalid={Boolean(fieldErrors.password)}
                    onChange={(event) =>
                      onDraftChange({
                        ...draft,
                        credentialMode: "stored",
                        password: event.currentTarget.value,
                      })
                    }
                    placeholder={hasSavedSecret ? "Введите новый пароль" : "Введите пароль"}
                    type="password"
                    value={draft.password}
                  />
                ) : (
                  <div
                    className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--control-radius)] border border-input bg-muted/70 px-2.5 font-mono text-xs text-muted-foreground tracking-widest select-none"
                    data-slot="sap-secret-masked"
                  >
                    ••••••••••
                  </div>
                )}
                {hasSavedSecret ? (
                  <SapButton
                    disabled={busy}
                    onClick={() => {
                      const nextReplacing = !draft.replaceSecret;
                      onDraftChange(
                        nextReplacing
                          ? {
                              ...draft,
                              replaceSecret: true,
                              credentialMode: "stored",
                              password: "",
                            }
                          : {
                              ...draft,
                              replaceSecret: false,
                              credentialMode: initial.credentialMode,
                              user: initial.user,
                              password: "",
                            },
                      );
                    }}
                    size="xs"
                    variant="outline"
                  >
                    {draft.replaceSecret ? "Отмена" : "Заменить"}
                  </SapButton>
                ) : null}
              </div>
            </SapField>
          </div>

          {prdFileFallbackBlocked ? (
            <SapAlert size="compact" title="PRD и файл 0600 несовместимы" tone="danger">
              {storageBlockMessage(credentialPolicy, true)}
            </SapAlert>
          ) : !effectiveStoredAllowed && willWriteStored ? (
            <SapAlert size="compact" title="Хранилище паролей недоступно" tone="warning">
              {storageBlockMessage(credentialPolicy, false)}
            </SapAlert>
          ) : null}
        </div>
      ) : null}

      {expanded && isProd ? (
        <div
          className="space-y-1 border-t border-border/50 px-3 py-2.5 sm:px-4"
          data-slot="sap-prod-capabilities"
        >
          <div className="pb-0.5 font-medium text-foreground text-xs">Разрешения в PRD</div>
          {PROD_SWITCH_OPTIONS.map((option) => (
            <div className="flex items-center justify-between gap-4 py-1" key={option.key}>
              <span className="min-w-0 text-foreground text-xs">{option.label}</span>
              <SapSwitch
                aria-label={option.label}
                checked={draft.capabilities[option.key]}
                disabled={busy}
                onCheckedChange={(checked) =>
                  onDraftChange({
                    ...draft,
                    capabilities: { ...draft.capabilities, [option.key]: checked },
                  })
                }
              />
            </div>
          ))}
        </div>
      ) : null}

      {expanded && isDevData && !configured ? (
        <div className="space-y-2 border-t border-border/50 px-3 py-2.5 sm:px-4">
          <p className="text-muted-foreground text-2xs leading-snug">
            Запись, активация и транспортные операции в «DEV Данные» заблокированы. Доступны только
            чтение SE16 и дампы ST22.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {onCancelAdd ? (
              <SapButton
                data-slot="sap-cancel-add-dev-data"
                disabled={busy}
                onClick={onCancelAdd}
                size="xs"
                variant="ghost"
              >
                Отмена
              </SapButton>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-1.5">
              <SapButton
                disabled={busy || testing}
                onClick={onTest}
                pending={testing}
                pendingLabel="Проверяем…"
                size="xs"
                variant="outline"
              >
                Проверить
              </SapButton>
              {onSaveSingleContour ? (
                <SapButton
                  data-slot="sap-save-dev-data-contour"
                  disabled={busy}
                  loading={saving}
                  onClick={onSaveSingleContour}
                  size="xs"
                  variant="default"
                >
                  Сохранить контур
                </SapButton>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {expanded && !isDev && existing && onDeleteContour ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2 sm:px-4">
          <SapButton
            className="text-error-foreground hover:bg-error-surface/60 hover:text-error-foreground"
            data-slot={isDevData ? "sap-delete-dev-data-button" : undefined}
            disabled={busy}
            onClick={onDeleteContour}
            size="xs"
            variant="ghost"
          >
            <Trash2Icon aria-hidden className="size-3.5" />
            {`Удалить контур ${envDisplayName}`}
          </SapButton>
          {isDevData ? (
            <span className="text-muted-foreground text-2xs">
              Выбирается по умолчанию в SE16 и ST22
            </span>
          ) : null}
        </div>
      ) : null}

      {isDev && onAddDevData ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2 sm:px-4"
          data-slot="sap-dev-data-discovery"
        >
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
            <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">Отдельный мандант для чтения таблиц SE16 и дампов ST22</span>
          </span>
          <SapButton
            className="shrink-0 border-[var(--sap-env-dev)]/50 text-[var(--sap-env-dev-fg)]"
            data-slot="sap-add-dev-data-button"
            disabled={busy}
            onClick={onAddDevData}
            size="xs"
            variant="outline"
          >
            <PlusIcon aria-hidden className="size-3" />
            Добавить DEV Данные
          </SapButton>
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
  readonly branches?: Readonly<Record<string, BranchCatalog>> | undefined;
  readonly branchSearch?: string | undefined;
  readonly projectSearch?: string | undefined;
  readonly onBranchSearchChange?: ((value: string) => void) | undefined;
  readonly onProjectSearchChange?: ((value: string) => void) | undefined;
  readonly onLoadBranches?: ((projectId: string) => void) | undefined;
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
  readonly onDeleteProfile: (profile: SettingsProfile) => void;
  readonly onDeleteContour: (env: Exclude<SapEnvironment, "DEV">) => void;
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
  branches = {},
  branchSearch = "",
  projectSearch = "",
  onBranchSearchChange,
  onProjectSearchChange,
  onLoadBranches,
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
  onDeleteProfile,
  onDeleteContour,
}: SapProfileDetailScreenProps) {
  const [expandedEnvs, setExpandedEnvs] = useState<Readonly<Record<SapEnvironment, boolean>>>(
    () => ({
      DEV: true,
      DEV_DATA: Boolean(profile && isEnvConfigured(profile, "DEV_DATA")),
      TEST: false,
      PRD: Boolean(profile && resolveProfileEnvironment(profile, "PRD")),
    }),
  );
  const [addingDevData, setAddingDevData] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [metaDraft, setMetaDraft] = useState<ProfileMetaDraft | null>(null);
  const [metaErrors, setMetaErrors] = useState<ProfileMetaErrors>({});
  const [drafts, setDrafts] = useState<Partial<Record<SapEnvironment, ContourDraft>>>({});
  const [fieldErrorsByEnv, setFieldErrorsByEnv] = useState<
    Partial<Record<SapEnvironment, ContourFieldErrors>>
  >({});
  const [testState, setTestState] = useState<Partial<Record<SapEnvironment, ContourTestState>>>({});
  const [prevConfigured, setPrevConfigured] = useState<
    Readonly<Record<Exclude<SapEnvironment, "DEV">, boolean>>
  >(() => ({
    DEV_DATA: isEnvConfigured(profile, "DEV_DATA"),
    TEST: isEnvConfigured(profile, "TEST"),
    PRD: isEnvConfigured(profile, "PRD"),
  }));
  const [savingAll, setSavingAll] = useState(false);

  if (profile) {
    const nextDevData = isEnvConfigured(profile, "DEV_DATA");
    const nextTest = isEnvConfigured(profile, "TEST");
    const nextPrd = isEnvConfigured(profile, "PRD");
    if (
      nextDevData !== prevConfigured.DEV_DATA ||
      nextTest !== prevConfigured.TEST ||
      nextPrd !== prevConfigured.PRD
    ) {
      const removedEnvs: Exclude<SapEnvironment, "DEV">[] = [];
      if (prevConfigured.DEV_DATA && !nextDevData) removedEnvs.push("DEV_DATA");
      if (prevConfigured.TEST && !nextTest) removedEnvs.push("TEST");
      if (prevConfigured.PRD && !nextPrd) removedEnvs.push("PRD");
      setPrevConfigured({ DEV_DATA: nextDevData, TEST: nextTest, PRD: nextPrd });
      if (nextDevData && addingDevData) {
        setAddingDevData(false);
      }
      if (removedEnvs.length > 0) {
        if (removedEnvs.includes("DEV_DATA")) {
          setAddingDevData(false);
        }
        setDrafts((current) => {
          const copy = { ...current };
          for (const env of removedEnvs) delete copy[env];
          return copy;
        });
        setFieldErrorsByEnv((current) => {
          const copy = { ...current };
          for (const env of removedEnvs) delete copy[env];
          return copy;
        });
        setTestState((current) => {
          const copy = { ...current };
          for (const env of removedEnvs) delete copy[env];
          return copy;
        });
        setExpandedEnvs((current) => {
          const next = { ...current };
          for (const env of removedEnvs) next[env] = false;
          return next;
        });
      }
    }
  }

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

  const initialMeta: ProfileMetaDraft = {
    label: profile.label,
    namespaces: profile.allowedNamespaces?.join(", ") ?? "",
    git: profile.git ?? null,
  };
  const currentMeta = metaDraft ?? initialMeta;
  const isMetaDirty =
    metaDraft !== null &&
    (currentMeta.label !== initialMeta.label ||
      !namespacesEqual(currentMeta.namespaces, profile.allowedNamespaces) ||
      !sameGit(currentMeta.git, initialMeta.git));

  const initialFor = (env: SapEnvironment): ContourDraft => {
    const existing = resolveProfileEnvironment(profile, env);
    return createContourDraft(profile, env, existing, snapshot.keyringAvailable);
  };

  const draftFor = (env: SapEnvironment): ContourDraft => drafts[env] ?? initialFor(env);

  const devDataConfigured = isEnvConfigured(profile, "DEV_DATA");
  const showDevDataRow = devDataConfigured || addingDevData;
  const visibleEnvs: readonly SapEnvironment[] = showDevDataRow
    ? ENV_ORDER
    : (["DEV", "TEST", "PRD"] as const);

  const configuredEnvs = ENV_ORDER.filter((env) => {
    if (env === "DEV") return true;
    if (env === "DEV_DATA" && addingDevData) return true;
    const entry = resolveProfileEnvironment(profile, env);
    return entry !== null && entry.enabled !== false;
  });

  const dirtyEnvs = ENV_ORDER.filter((env) => {
    if (env === "DEV_DATA" && !showDevDataRow) return false;
    const current = drafts[env];
    return current ? isContourDraftDirty(current, initialFor(env), env) : false;
  });

  const anyDirty = isMetaDirty || dirtyEnvs.length > 0;

  const handleStartAddDevData = () => {
    const devDraft = draftFor("DEV");
    setAddingDevData(true);
    setDrafts((current) => ({
      ...current,
      DEV_DATA: {
        baseUrl: devDraft.baseUrl,
        client: "",
        system: devDraft.system,
        credentialMode: "stored",
        user: "",
        password: "",
        replaceSecret: true,
        userFile: "",
        passwordFile: "",
        capabilities: defaultEnvCapabilities("DEV_DATA"),
      },
    }));
    setFieldErrorsByEnv((current) => {
      const copy = { ...current };
      delete copy.DEV_DATA;
      return copy;
    });
    setTestState((current) => {
      const copy = { ...current };
      delete copy.DEV_DATA;
      return copy;
    });
    setExpandedEnvs((current) => ({ ...current, DEV: false, DEV_DATA: true }));
  };

  const handleCancelAddDevData = () => {
    setAddingDevData(false);
    setDrafts((current) => {
      const copy = { ...current };
      delete copy.DEV_DATA;
      return copy;
    });
    setFieldErrorsByEnv((current) => {
      const copy = { ...current };
      delete copy.DEV_DATA;
      return copy;
    });
    setTestState((current) => {
      const copy = { ...current };
      delete copy.DEV_DATA;
      return copy;
    });
    setExpandedEnvs((current) => ({ ...current, DEV_DATA: false }));
  };

  const saveSingleNonDevContour = (env: Exclude<SapEnvironment, "DEV">) => {
    if (savingAll || disabled) return;
    const draft = draftFor(env);
    const initial = initialFor(env);
    const hasStoredSecret = hasStoredSecretFor(env);
    const errors = validateContourDraft(draft, initial, hasStoredSecret);
    setFieldErrorsByEnv((current) => ({ ...current, [env]: errors }));
    if (Object.keys(errors).length > 0) {
      setExpandedEnvs((current) => ({ ...current, [env]: true }));
      return;
    }
    const effectiveMode = effectiveCredentialModeFor(draft, initial);
    const isProd = env === "PRD";
    const prdBlocked = credentialPolicy === "file-fallback" && isProd;
    const effectiveAllowed = storedAllowed && !prdBlocked;
    const willWriteStored =
      effectiveMode === "stored" && shouldSendStoredCredentials(draft, initial, hasStoredSecret);
    if (willWriteStored && !effectiveAllowed) {
      setExpandedEnvs((current) => ({ ...current, [env]: true }));
      onError(storageBlockMessage(credentialPolicy, isProd));
      return;
    }
    setSavingAll(true);
    onError("");
    void (async () => {
      try {
        const sendCredentials =
          effectiveMode === "stored" &&
          shouldSendStoredCredentials(draft, initial, hasStoredSecret) &&
          draft.password.length > 0;
        const next = await client.request("sap.settingsSaveEnvironment", {
          revision: snapshot.revision,
          profileId: profile.id,
          env,
          environment: {
            system: draft.system.trim() || env,
            client: draft.client.trim(),
            baseUrl: draft.baseUrl.trim(),
            enabled: true,
            credentialMode: effectiveMode,
            ...(effectiveMode === "files"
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
            capabilities: draft.capabilities,
          },
          verify: false,
        });
        onSnapshot(next);
        if (env === "DEV_DATA") {
          setAddingDevData(false);
          setExpandedEnvs((current) => ({ ...current, DEV_DATA: true }));
        }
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
        onFeedback(`Контур ${formatContourDisplayName(env)} сохранён.`);
      } catch (failure) {
        onError(messageOf(failure, "Не удалось сохранить изменения профиля."));
      } finally {
        setSavingAll(false);
      }
    })();
  };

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

  const handleHeaderSave = () => {
    if (!anyDirty || savingAll || disabled) return;

    const nextMetaErrors = isMetaDirty ? validateProfileMeta(currentMeta) : {};
    setMetaErrors(nextMetaErrors);

    const saveProfileNeeded = isMetaDirty || dirtyEnvs.includes("DEV");
    const nonDevDirty = dirtyEnvs.filter(
      (env): env is Exclude<SapEnvironment, "DEV"> => env !== "DEV",
    );

    const nextContourErrors: Partial<Record<SapEnvironment, ContourFieldErrors>> = {};
    const expandTargets: Partial<Record<SapEnvironment, boolean>> = {};
    let hasValidationError = Object.keys(nextMetaErrors).length > 0;
    if (hasValidationError) {
      setAdvancedOpen(true);
    }

    const envsToValidate: SapEnvironment[] = [
      ...(dirtyEnvs.includes("DEV") ? (["DEV"] as const) : []),
      ...nonDevDirty,
    ];
    for (const env of envsToValidate) {
      const draft = draftFor(env);
      const initial = initialFor(env);
      const hasStoredSecret = hasStoredSecretFor(env);
      const errors = validateContourDraft(draft, initial, hasStoredSecret);
      nextContourErrors[env] = errors;
      if (Object.keys(errors).length > 0) {
        hasValidationError = true;
        expandTargets[env] = true;
      }
    }
    setFieldErrorsByEnv(nextContourErrors);
    if (Object.keys(expandTargets).length > 0) {
      setExpandedEnvs((current) => ({ ...current, ...expandTargets }));
    }
    if (hasValidationError) return;

    for (const env of envsToValidate) {
      const draft = draftFor(env);
      const initial = initialFor(env);
      const hasStoredSecret = hasStoredSecretFor(env);
      const effectiveMode = effectiveCredentialModeFor(draft, initial);
      const isProd = env === "PRD";
      const prdBlocked = credentialPolicy === "file-fallback" && isProd;
      const effectiveAllowed = storedAllowed && !prdBlocked;
      const willWriteStored =
        effectiveMode === "stored" && shouldSendStoredCredentials(draft, initial, hasStoredSecret);
      if (willWriteStored && !effectiveAllowed) {
        setExpandedEnvs((current) => ({ ...current, [env]: true }));
        onError(storageBlockMessage(credentialPolicy, isProd));
        return;
      }
    }

    setSavingAll(true);
    onError("");
    void (async () => {
      let currentRevision = snapshot.revision;
      const savedLabels: string[] = [];
      try {
        if (saveProfileNeeded) {
          const devDraft = draftFor("DEV");
          const devInitial = initialFor("DEV");
          const devHasStored = hasStoredSecretFor("DEV");
          const devEffectiveMode = effectiveCredentialModeFor(devDraft, devInitial);
          const devSendStored =
            devEffectiveMode === "stored" &&
            shouldSendStoredCredentials(devDraft, devInitial, devHasStored) &&
            devDraft.password.length > 0;
          const nextNamespaces = parseNamespaces(currentMeta.namespaces);
          const namespacesChanged = !namespacesEqual(
            currentMeta.namespaces,
            profile.allowedNamespaces,
          );
          const next = await client.request("sap.settingsSaveProfile", {
            revision: currentRevision,
            verify: false,
            profile: {
              id: profile.id,
              label: currentMeta.label.trim(),
              system: devDraft.system.trim() || profile.system,
              client: devDraft.client.trim() || profile.client,
              baseUrl: devDraft.baseUrl.trim() || profile.baseUrl,
              ...(profile.defaultEnv ? { defaultEnv: profile.defaultEnv } : {}),
              ...(namespacesChanged
                ? { allowedNamespaces: nextNamespaces }
                : profile.allowedNamespaces
                  ? { allowedNamespaces: profile.allowedNamespaces }
                  : {}),
              ...(profile.architecturePath !== undefined
                ? { architecturePath: profile.architecturePath }
                : {}),
              git: currentMeta.git,
              ...(devEffectiveMode === "files"
                ? {
                    userFile: devDraft.userFile.trim(),
                    passwordFile: devDraft.passwordFile.trim(),
                  }
                : devSendStored
                  ? {
                      credentials: {
                        user: devDraft.user.trim(),
                        password: devDraft.password,
                      },
                    }
                  : {}),
            },
          });
          currentRevision = next.revision;
          onSnapshot(next);
          setMetaDraft(null);
          setMetaErrors({});
          setDrafts((current) => {
            const copy = { ...current };
            delete copy.DEV;
            return copy;
          });
          setFieldErrorsByEnv((current) => {
            const copy = { ...current };
            delete copy.DEV;
            return copy;
          });
          savedLabels.push("DEV");
        }

        for (const env of nonDevDirty) {
          const draft = draftFor(env);
          const initial = initialFor(env);
          const hasStoredSecret = hasStoredSecretFor(env);
          const effectiveMode = effectiveCredentialModeFor(draft, initial);
          const sendCredentials =
            effectiveMode === "stored" &&
            shouldSendStoredCredentials(draft, initial, hasStoredSecret) &&
            draft.password.length > 0;
          const next = await client.request("sap.settingsSaveEnvironment", {
            revision: currentRevision,
            profileId: profile.id,
            env,
            environment: {
              system: draft.system.trim() || env,
              client: draft.client.trim(),
              baseUrl: draft.baseUrl.trim(),
              enabled: true,
              credentialMode: effectiveMode,
              ...(effectiveMode === "files"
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
              capabilities: draft.capabilities,
            },
            verify: false,
          });
          currentRevision = next.revision;
          onSnapshot(next);
          if (env === "DEV_DATA") setAddingDevData(false);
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
          savedLabels.push(formatContourDisplayName(env));
        }

        onFeedback(
          savedLabels.length === 1 && !isMetaDirty
            ? `Контур ${savedLabels[0]} сохранён.`
            : "Профиль сохранён.",
        );
      } catch (failure) {
        onError(messageOf(failure, "Не удалось сохранить изменения профиля."));
      } finally {
        setSavingAll(false);
      }
    })();
  };

  const gitDraft: SettingsDraft = {
    label: currentMeta.label,
    system: draftFor("DEV").system,
    client: draftFor("DEV").client,
    baseUrl: draftFor("DEV").baseUrl,
    git: currentMeta.git,
  };

  const handleToggleAdvanced = () => {
    const nextOpen = !advancedOpen;
    setAdvancedOpen(nextOpen);
    if (nextOpen && currentMeta.git?.projectId && !branches[currentMeta.git.projectId]) {
      onLoadBranches?.(currentMeta.git.projectId);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-slot="sap-profile-detail">
      <div className="flex flex-col gap-1.5 px-1">
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </button>

        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <h1 className="min-w-0 truncate font-semibold text-base text-foreground tracking-tight sm:text-lg">
              {profile.label}
            </h1>
            {isDefault ? (
              <span className="hidden shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none sm:inline-flex">
                По умолчанию
              </span>
            ) : null}
            <span className="hidden shrink-0 truncate font-mono text-muted-foreground text-xs sm:inline">
              {profile.system}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {configuredEnvs.map((env) => (
                <SapContourBadge env={env} key={env} />
              ))}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <SapButton
              disabled={disabled || savingAll || !anyDirty}
              loading={savingAll}
              onClick={handleHeaderSave}
              size="sm"
              variant="default"
            >
              Сохранить
            </SapButton>
            <ProfileHeaderMenu
              disabled={disabled || savingAll}
              hasGit={Boolean(profile.git)}
              isDefault={isDefault}
              onDelete={() => onDeleteProfile(profile)}
              onDuplicate={() => onDuplicate(profile)}
              onSetDefault={() => onSetDefault(profile)}
            />
          </div>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5 text-2xs text-muted-foreground"
          data-slot="sap-profile-stms-route"
        >
          <span>Маршрут переносов STMS:</span>
          {STMS_ROUTE_ENVS.map((stageEnv, idx) => (
            <span className="inline-flex items-center gap-1.5" key={stageEnv}>
              {idx > 0 ? (
                <span aria-hidden className="text-muted-foreground/70">
                  →
                </span>
              ) : null}
              <SapContourBadge env={stageEnv} size="sm" />
            </span>
          ))}
        </div>
      </div>

      <SapSettingsGroup>
        {visibleEnvs.map((env) => {
          const existing = resolveProfileEnvironment(profile, env);
          const configured = env === "DEV" || (existing !== null && existing.enabled !== false);
          const ts = testState[env];
          const devDraft = draftFor("DEV");
          const currentDraft = draftFor(env);
          const prefilledFromDev =
            env === "DEV_DATA" && addingDevData
              ? {
                  baseUrl:
                    Boolean(devDraft.baseUrl.trim()) &&
                    currentDraft.baseUrl.trim() === devDraft.baseUrl.trim(),
                  system:
                    Boolean(devDraft.system.trim()) &&
                    currentDraft.system.trim() === devDraft.system.trim(),
                }
              : undefined;
          return (
            <LandscapeEnvironmentSection
              configured={configured}
              credentialPolicy={credentialPolicy}
              disabled={disabled || savingAll}
              draft={currentDraft}
              env={env}
              existing={existing}
              expanded={expandedEnvs[env]}
              fieldErrors={fieldErrorsByEnv[env]}
              initial={initialFor(env)}
              key={env}
              mixedBusy={mixedBusy}
              mixedLandscape={env === "DEV" ? mixedLandscape : undefined}
              onAddDevData={env === "DEV" && !showDevDataRow ? handleStartAddDevData : undefined}
              onApplyMixedToAll={onApplyMixedToAll}
              onCancelAdd={env === "DEV_DATA" && addingDevData ? handleCancelAddDevData : undefined}
              onDeleteContour={env === "DEV" ? undefined : () => onDeleteContour(env)}
              onDismissTestError={() =>
                setTestState((current) => {
                  const copy = { ...current };
                  delete copy[env];
                  return copy;
                })
              }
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
              onSaveSingleContour={
                env === "DEV_DATA" && addingDevData
                  ? () => saveSingleNonDevContour("DEV_DATA")
                  : undefined
              }
              onSelectScopeEnvironment={onSelectScopeEnvironment}
              onTest={() => void testContour(env)}
              onToggleExpand={() =>
                setExpandedEnvs((current) => ({ ...current, [env]: !current[env] }))
              }
              prefilledFromDev={prefilledFromDev}
              profile={profile}
              saving={savingAll || savingEnv === env}
              storedAllowed={storedAllowed}
              testError={ts?.error ?? null}
              testing={Boolean(ts?.busy)}
              testOk={Boolean(ts?.ok)}
            />
          );
        })}
      </SapSettingsGroup>

      <SapSettingsGroup divided={false}>
        <button
          aria-expanded={advancedOpen}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
          data-slot="sap-profile-advanced-trigger"
          onClick={handleToggleAdvanced}
          type="button"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="shrink-0 font-medium text-foreground text-sm">Дополнительно</span>
            <span className="hidden min-w-0 truncate text-muted-foreground text-xs sm:inline">
              Название профиля, пространства имён, Git-проект и базовая ветка
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              advancedOpen && "rotate-90",
            )}
          />
        </button>
        {advancedOpen ? (
          <div
            className="flex min-w-0 flex-col gap-3 border-t border-border/50 px-3 py-3.5 sm:px-4"
            data-slot="sap-profile-advanced-body"
          >
            <SapField error={metaErrors.label} label="Название профиля">
              <SapInput
                aria-label="Название профиля"
                disabled={disabled || savingAll}
                invalid={Boolean(metaErrors.label)}
                onChange={(event) => {
                  const label = event.currentTarget.value;
                  setMetaDraft({ ...currentMeta, label });
                  setMetaErrors((current) => ({ ...current, label: undefined }));
                }}
                placeholder="SAP ERP"
                value={currentMeta.label}
              />
            </SapField>
            <SapField error={metaErrors.namespaces} label="Пространства имён заказчика">
              <SapInput
                aria-label="Пространства имён заказчика"
                disabled={disabled || savingAll}
                invalid={Boolean(metaErrors.namespaces)}
                onChange={(event) => {
                  const namespaces = event.currentTarget.value;
                  setMetaDraft({ ...currentMeta, namespaces });
                  setMetaErrors((current) => ({ ...current, namespaces: undefined }));
                }}
                placeholder="/ACME/, /CORP/"
                value={currentMeta.namespaces}
              />
            </SapField>
            <GitFields
              branchSearch={branchSearch}
              branches={branches}
              disabled={disabled || savingAll}
              draft={gitDraft}
              onBranchSearchChange={(value) => onBranchSearchChange?.(value)}
              onDraftChange={(next) => {
                setMetaDraft({ ...currentMeta, git: next.git });
              }}
              onLoadBranches={(projectId) => onLoadBranches?.(projectId)}
              onProjectSearchChange={(value) => onProjectSearchChange?.(value)}
              projectSearch={projectSearch}
              snapshot={snapshot}
            />
          </div>
        ) : null}
      </SapSettingsGroup>
    </div>
  );
}
