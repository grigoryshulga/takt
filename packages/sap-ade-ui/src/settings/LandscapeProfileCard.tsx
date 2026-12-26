import { PlusIcon } from "lucide-react";
import {
  defaultEnvCapabilities,
  formatEnvLabel,
  resolveProfileEnvironment,
  type PublicLandscapeEnvironment,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsProfile,
} from "../core/models";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsSection } from "./SettingsLayout";

const PROD_CAPS: readonly { readonly key: SapLandscapeCapabilityKey; readonly label: string }[] = [
  { key: "st22Dumps", label: "ST22 дампы" },
  { key: "stmsStatus", label: "STMS статусы" },
  { key: "se16Read", label: "SE16 таблицы" },
  { key: "readSource", label: "Исходный код" },
];

const ENV_META: Readonly<
  Record<SapEnvironment, { desc: string; role: string; dot: string; text: string }>
> = {
  DEV: {
    desc: "Код, активация, CTS, SE16, ST22, ATC и ABAP Unit.",
    role: "Чтение и запись",
    dot: "bg-[var(--sap-env-dev)]",
    text: "text-[var(--sap-env-dev-fg)]",
  },
  DEV_DATA: {
    desc: "Только чтение: SE16 и ST22. Не участвует в маршруте STMS.",
    role: "Только чтение",
    dot: "bg-[var(--sap-env-dev)]",
    text: "text-[var(--sap-env-dev-fg)]",
  },
  TEST: {
    desc: "Только чтение: SE16, ST22, просмотр кода и статусы STMS.",
    role: "Только чтение",
    dot: "bg-[var(--sap-env-test)]",
    text: "text-[var(--sap-env-test-fg)]",
  },
  PRD: {
    desc: "Запись заблокирована на сервере. Доступны только отмеченные чтения:",
    role: "Ограничено",
    dot: "bg-[var(--sap-env-prd)]",
    text: "text-[var(--sap-env-prd-fg)]",
  },
};

function formatEnvMeta(cfg: PublicLandscapeEnvironment | null): string {
  if (!cfg) return "Не настроен";
  let host = (cfg.baseUrl ?? "").trim();
  if (host) {
    try {
      host = new URL(host).host || host;
    } catch {
      host = host.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    }
  }
  const user = cfg.user?.trim() ?? "";
  return host && user ? `${host} (${user})` : host || user || "Подключение настроено";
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
  const devDataEnv = resolveProfileEnvironment(profile, "DEV_DATA");
  const prodEnv = resolveProfileEnvironment(profile, "PRD");
  const envs: readonly SapEnvironment[] = [
    "DEV",
    ...(devDataEnv && devDataEnv.enabled !== false ? (["DEV_DATA"] as const) : []),
    "TEST",
    "PRD",
  ];
  const prodCaps = prodEnv?.capabilities ?? defaultEnvCapabilities("PRD");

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
      title={<span>{`Ландшафт (${profile.label})`}</span>}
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
      {envs.map((env) => {
        const cfg = resolveProfileEnvironment(profile, env);
        const configured = cfg !== null && cfg.enabled !== false;
        const label = formatEnvLabel(env);
        const meta = ENV_META[env];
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
                      configured ? meta.dot : "bg-muted-foreground/35",
                    )}
                  />
                  <span className="font-semibold text-foreground text-xs">{label}</span>
                  <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                    {formatEnvMeta(configured ? cfg : null)}
                  </span>
                </div>
                <p className="text-muted-foreground text-xs leading-normal">{meta.desc}</p>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                <span
                  className={cn(
                    "whitespace-nowrap font-medium text-xs",
                    configured ? meta.text : "text-muted-foreground",
                  )}
                >
                  {meta.role}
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
            {env === "PRD" ? (
              <div
                className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5"
                data-slot="sap-prod-capabilities"
              >
                {PROD_CAPS.map((o) => (
                  <SapCheckbox
                    checked={prodCaps[o.key]}
                    className="text-xs [&_span.font-medium]:font-normal [&_span.font-medium]:text-xs"
                    disabled={busy || !configured}
                    id={`sap-prod-cap-${profile.id}-${o.key}`}
                    key={o.key}
                    label={o.label}
                    onCheckedChange={(checked) => onToggleProdCapability(o.key, checked)}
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
