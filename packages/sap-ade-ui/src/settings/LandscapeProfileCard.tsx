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

const CAPS: readonly [SapLandscapeCapabilityKey, string][] = [
  ["st22Dumps", "ST22 дампы"],
  ["stmsStatus", "STMS статусы"],
  ["se16Read", "SE16 таблицы"],
  ["readSource", "Исходный код"],
];
const META: Readonly<Record<SapEnvironment, readonly [string, string, string, string]>> = {
  DEV: [
    "Код, активация, CTS, SE16, ST22, ATC и ABAP Unit.",
    "Чтение и запись",
    "bg-[var(--sap-env-dev)]",
    "text-[var(--sap-env-dev-fg)]",
  ],
  DEV_DATA: [
    "Только чтение: SE16 и ST22. Не участвует в маршруте STMS.",
    "Только чтение",
    "bg-[var(--sap-env-dev)]",
    "text-[var(--sap-env-dev-fg)]",
  ],
  SAND: [
    "Песочница для экспериментов и исполнения ABAP-кода (codeexec). Не участвует в STMS.",
    "Песочница",
    "bg-[var(--sap-env-sand)]",
    "text-[var(--sap-env-sand-fg)]",
  ],
  TEST: [
    "Только чтение: SE16, ST22, просмотр кода и статусы STMS.",
    "Только чтение",
    "bg-[var(--sap-env-test)]",
    "text-[var(--sap-env-test-fg)]",
  ],
  PRD: [
    "Запись заблокирована на сервере. Доступны только отмеченные чтения:",
    "Ограничено",
    "bg-[var(--sap-env-prd)]",
    "text-[var(--sap-env-prd-fg)]",
  ],
};
const fmtMeta = (cfg: PublicLandscapeEnvironment | null) => {
  if (!cfg) return "Не настроен";
  let h = (cfg.baseUrl ?? "").trim();
  if (h) {
    try {
      h = new URL(h).host || h;
    } catch {
      h = h.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    }
  }
  const u = cfg.user?.trim() ?? "";
  return h && u ? `${h} (${u})` : h || u || "Подключение настроено";
};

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

export function LandscapeProfileCard(p: LandscapeProfileCardProps) {
  const devData = resolveProfileEnvironment(p.profile, "DEV_DATA");
  const prodCaps =
    resolveProfileEnvironment(p.profile, "PRD")?.capabilities ?? defaultEnvCapabilities("PRD");
  const envs: readonly SapEnvironment[] = [
    "DEV",
    ...(devData && devData.enabled !== false ? (["DEV_DATA"] as const) : []),
    "SAND",
    "TEST",
    "PRD",
  ];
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
      title={<span>{`Ландшафт (${p.profile.label})`}</span>}
      titleAction={
        <SapMixedIndicator
          busy={p.disabled || Boolean(p.mixedBusy)}
          mixed={p.mixedLandscape}
          onApplyToAll={p.onApplyMixedToAll}
          onResetDifferences={p.onResetMixed}
          onSelectEnvironment={p.onSelectScopeEnvironment}
        />
      }
    >
      {envs.map((env) => {
        const cfg = resolveProfileEnvironment(p.profile, env),
          ok = cfg !== null && cfg.enabled !== false;
        const lbl = formatEnvLabel(env),
          [desc, role, dot, text] = META[env],
          busy = p.disabled || p.savingEnv === env;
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
                      ok ? dot : "bg-muted-foreground/35",
                    )}
                  />
                  <span className="font-semibold text-foreground text-xs">{lbl}</span>
                  <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                    {fmtMeta(ok ? cfg : null)}
                  </span>
                </div>
                <p className="text-muted-foreground text-xs leading-normal">{desc}</p>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                <span
                  className={cn(
                    "whitespace-nowrap font-medium text-xs",
                    ok ? text : "text-muted-foreground",
                  )}
                >
                  {role}
                </span>
                <SapButton
                  disabled={busy}
                  onClick={() => p.onConfigureEnv(env)}
                  size="xs"
                  variant="outline"
                >
                  {ok || env === "DEV" ? (
                    "Настроить"
                  ) : (
                    <>
                      <PlusIcon aria-hidden className="size-3" />
                      {`Добавить контур ${lbl}`}
                    </>
                  )}
                </SapButton>
              </div>
            </div>
            {env === "PRD" && (
              <div
                className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5"
                data-slot="sap-prod-capabilities"
              >
                {CAPS.map(([k, l]) => (
                  <SapCheckbox
                    checked={prodCaps[k]}
                    className="text-xs [&_span.font-medium]:font-normal [&_span.font-medium]:text-xs"
                    disabled={busy || !ok}
                    id={`sap-prod-cap-${p.profile.id}-${k}`}
                    key={k}
                    label={l}
                    onCheckedChange={(c) => p.onToggleProdCapability(k, c)}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </SapSettingsSection>
  );
}
