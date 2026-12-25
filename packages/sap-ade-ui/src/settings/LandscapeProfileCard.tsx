import { PlusIcon } from "lucide-react";
import {
  defaultEnvCapabilities,
  formatEnvLabel,
  resolveProfileEnvironment,
  type PublicLandscapeEnvironment,
  type SapEnvCapabilities,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsProfile,
} from "../core/models";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { cn } from "../core/ui/cn";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsSection } from "./SettingsLayout";

const PROD_CAPABILITY_OPTIONS: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly label: string;
}[] = [
  { key: "st22Dumps", label: "ST22 дампы" },
  { key: "stmsStatus", label: "STMS статусы" },
  { key: "se16Read", label: "SE16 таблицы" },
  { key: "readSource", label: "Исходный код" },
];

const ENV_DESCRIPTIONS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Код, активация, CTS, SE16, ST22, ATC и ABAP Unit.",
  DEV_DATA: "Только чтение: SE16 и ST22. Не участвует в маршруте STMS.",
  TEST: "Только чтение: SE16, ST22, просмотр кода и статусы STMS.",
  PRD: "Запись заблокирована на сервере. Доступны только отмеченные чтения:",
};

const ENV_ROLE_LABELS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Чтение и запись",
  DEV_DATA: "Только чтение",
  TEST: "Только чтение",
  PRD: "Ограничено",
};

const ENV_DOT_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const ENV_ROLE_TEXT_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "text-[var(--sap-env-dev-fg)]",
  DEV_DATA: "text-[var(--sap-env-dev-fg)]",
  TEST: "text-[var(--sap-env-test-fg)]",
  PRD: "text-[var(--sap-env-prd-fg)]",
};

function formatHostDisplay(baseUrl: string | undefined): string {
  const raw = (baseUrl ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.host || raw;
  } catch {
    return raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
}

function formatEnvMeta(envConfig: PublicLandscapeEnvironment | null): string {
  if (!envConfig) return "Не настроен";
  const host = formatHostDisplay(envConfig.baseUrl);
  const user = envConfig.user?.trim() ?? "";
  if (host && user) return `${host} (${user})`;
  if (host) return host;
  if (user) return user;
  return "Подключение настроено";
}

export interface LandscapeProfileCardProps {
  readonly profile: SettingsProfile;
  readonly disabled: boolean;
  readonly savingEnv?: SapEnvironment | null | undefined;
  readonly mixedLandscape?: SapMixedFieldState | undefined;
  readonly mixedBusy?: boolean | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onConfigureEnv: (env: SapEnvironment) => void;
  readonly onToggleProdCapability: (key: SapLandscapeCapabilityKey, enabled: boolean) => void;
}

export function LandscapeProfileCard({
  profile,
  disabled,
  savingEnv = null,
  mixedLandscape,
  mixedBusy = false,
  onApplyMixedToAll,
  onResetMixed,
  onSelectScopeEnvironment,
  onConfigureEnv,
  onToggleProdCapability,
}: LandscapeProfileCardProps) {
  const devEnv = resolveProfileEnvironment(profile, "DEV");
  const devDataEnv = resolveProfileEnvironment(profile, "DEV_DATA");
  const testEnv = resolveProfileEnvironment(profile, "TEST");
  const prodEnv = resolveProfileEnvironment(profile, "PRD");
  const rows: readonly {
    readonly env: SapEnvironment;
    readonly config: PublicLandscapeEnvironment | null;
  }[] = [
    { env: "DEV", config: devEnv },
    ...(devDataEnv && devDataEnv.enabled !== false
      ? [{ env: "DEV_DATA" as const, config: devDataEnv }]
      : []),
    { env: "TEST", config: testEnv },
    { env: "PRD", config: prodEnv },
  ];

  const prodCapabilities: SapEnvCapabilities =
    prodEnv?.capabilities ?? defaultEnvCapabilities("PRD");

  return (
    <SapSettingsSection
      headerAction={
        <span
          className="font-mono text-2xs text-muted-foreground tracking-tight"
          data-slot="sap-landscape-trace"
        >
          DEV → TEST → PRD
        </span>
      }
      title={
        <span>
          {"Ландшафт ("}
          <span>{profile.label}</span>
          {")"}
        </span>
      }
      titleAction={
        <SapMixedIndicator
          busy={disabled || mixedBusy}
          mixed={mixedLandscape}
          onApplyToAll={onApplyMixedToAll}
          onResetDifferences={onResetMixed}
          onSelectEnvironment={onSelectScopeEnvironment}
        />
      }
    >
      {rows.map(({ env, config }) => {
        const label = formatEnvLabel(env);
        const configured = config !== null && config.enabled !== false;
        const isProd = env === "PRD";
        const busy = disabled || savingEnv === env;
        return (
          <div
            className="flex flex-col gap-2.5 px-3 py-3 sm:px-4"
            data-sap-landscape-env={env}
            data-slot="sap-landscape-row"
            key={env}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      configured ? ENV_DOT_CLASS[env] : "bg-muted-foreground/35",
                    )}
                  />
                  <span className="font-semibold text-foreground text-xs">{label}</span>
                  <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                    {formatEnvMeta(configured ? config : null)}
                  </span>
                </div>
                <p className="text-muted-foreground text-xs leading-normal">
                  {ENV_DESCRIPTIONS[env]}
                </p>
              </div>

              <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                <span
                  className={cn(
                    "whitespace-nowrap font-medium text-xs",
                    configured ? ENV_ROLE_TEXT_CLASS[env] : "text-muted-foreground",
                  )}
                >
                  {ENV_ROLE_LABELS[env]}
                </span>
                <SapButton
                  disabled={busy}
                  onClick={() => onConfigureEnv(env)}
                  size="xs"
                  variant="outline"
                >
                  {configured || env === "DEV" ? (
                    "Настроить"
                  ) : (
                    <>
                      <PlusIcon aria-hidden className="size-3" />
                      {`Добавить контур ${label}`}
                    </>
                  )}
                </SapButton>
              </div>
            </div>

            {isProd ? (
              <div
                className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5"
                data-slot="sap-prod-capabilities"
              >
                {PROD_CAPABILITY_OPTIONS.map((option) => (
                  <SapCheckbox
                    checked={prodCapabilities[option.key]}
                    className="text-xs [&_span.font-medium]:font-normal [&_span.font-medium]:text-xs"
                    disabled={busy || !configured}
                    id={`sap-prod-cap-${profile.id}-${option.key}`}
                    key={option.key}
                    label={option.label}
                    onCheckedChange={(checked) => onToggleProdCapability(option.key, checked)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </SapSettingsSection>
  );
}
