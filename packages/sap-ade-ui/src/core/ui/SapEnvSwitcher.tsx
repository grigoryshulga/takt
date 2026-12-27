import { DatabaseIcon, LockIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  DEV_DATA_TOOLTIP,
  formatEnvLabel,
  resolveProfileEnvironment,
  SAND_TOOLTIP,
  type Profile,
  type PublicLandscapeEnvironment,
  type SapEnvDisplayLabel,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsProfile,
} from "../models";
import type { SapApiClient } from "../sapApiClient";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";

export type SapEnvSwitcherOptionId = "GIT" | SapEnvironment;
export type SapLandscapeEnvironmentsMap = Readonly<
  Partial<Record<SapEnvironment, PublicLandscapeEnvironment>>
>;
export interface SapEnvOptionAvailability {
  readonly env: SapEnvironment;
  readonly label: SapEnvDisplayLabel;
  readonly available: boolean;
  readonly configured: boolean;
  readonly capabilityAllowed: boolean;
  readonly disabledReason?: string | undefined;
}

const CAP_LABELS: Readonly<Record<SapLandscapeCapabilityKey, string>> = {
  se16Read: "SE16",
  st22Dumps: "ST22 дампы",
  readSource: "Чтение исходного кода",
  stmsStatus: "STMS статусы",
};
const PILL_CLS: Readonly<Record<SapEnvSwitcherOptionId, string>> = {
  GIT: "border-border/70 bg-popover text-foreground shadow-xs/10",
  DEV: "border-[var(--sap-env-dev)]/60 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/60 bg-[var(--sap-env-dev-surface)]/75 text-[var(--sap-env-dev-fg)]",
  SAND: "border-[var(--sap-env-sand)]/65 bg-[var(--sap-env-sand-surface)] text-[var(--sap-env-sand-fg)]",
  TEST: "border-[var(--sap-env-test)]/70 bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/70 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};
const DOT_CLS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  SAND: "bg-[var(--sap-env-sand)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

export const isDevDataConfigured = (envs?: SapLandscapeEnvironmentsMap | null): boolean =>
  Boolean(envs?.DEV_DATA && envs.DEV_DATA.enabled !== false);

export const isSandConfigured = (envs?: SapLandscapeEnvironmentsMap | null): boolean =>
  Boolean(envs?.SAND && envs.SAND.enabled !== false);

export const resolveDefaultDataEnv = (
  environments: SapLandscapeEnvironmentsMap | null | undefined,
  capability: SapLandscapeCapabilityKey,
): SapEnvironment =>
  isDevDataConfigured(environments) &&
  evaluateSapEnvAvailability({ env: "DEV_DATA", environments, capability }).available
    ? "DEV_DATA"
    : "DEV";

export function evaluateSapEnvAvailability({
  env,
  environments,
  capability,
}: {
  readonly env: SapEnvironment;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly capability?: SapLandscapeCapabilityKey | undefined;
}): SapEnvOptionAvailability {
  const label = formatEnvLabel(env);
  const cfg = environments?.[env] ?? null;
  if (env === "DEV") {
    const enabled = cfg ? cfg.enabled !== false : true;
    const capAllowed = !capability || !cfg || cfg.capabilities[capability] !== false;
    const available = enabled && capAllowed;
    return {
      env,
      label,
      available,
      configured: true,
      capabilityAllowed: capAllowed,
      ...(available
        ? {}
        : {
            disabledReason: !enabled
              ? "Контур DEV отключён в настройках ландшафта."
              : `${CAP_LABELS[capability!]} в DEV отключён в настройках ландшафта.`,
          }),
    };
  }
  if (!cfg || cfg.enabled === false) {
    return {
      env,
      label,
      available: false,
      configured: false,
      capabilityAllowed: false,
      disabledReason: `Контур ${label} не настроен в профиле ландшафта.`,
    };
  }
  const capAllowed = !capability || cfg.capabilities[capability] === true;
  return capAllowed
    ? { env, label, available: true, configured: true, capabilityAllowed: true }
    : {
        env,
        label,
        available: false,
        configured: true,
        capabilityAllowed: false,
        disabledReason: `${CAP_LABELS[capability!]} в ${label} отключён в настройках ландшафта.`,
      };
}

export function extractProfileLandscapeEnvironments(
  profile: Profile | SettingsProfile | null | undefined,
): SapLandscapeEnvironmentsMap {
  if (!profile) return {};
  const out: Partial<Record<SapEnvironment, PublicLandscapeEnvironment>> = {};
  for (const env of ["DEV", "DEV_DATA", "SAND", "TEST", "PRD"] as const) {
    const resolved = resolveProfileEnvironment(profile, env);
    if (resolved) out[env] = resolved;
  }
  return out;
}

export function useLandscapeEnvironments(
  client: SapApiClient,
  profile: Profile | SettingsProfile | null | undefined,
): SapLandscapeEnvironmentsMap {
  const inlineEnvs = extractProfileLandscapeEnvironments(profile);
  const hasMulti = Boolean(
    profile?.environments?.DEV_DATA ||
    profile?.environments?.SAND ||
    profile?.environments?.TEST ||
    profile?.environments?.PRD,
  );
  const profileId = profile?.id ?? "";
  const [loaded, setLoaded] = useState<{
    readonly profileId: string;
    readonly envs: SapLandscapeEnvironmentsMap;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates configured TEST/PRD landscape environments from sap.settings when workspace.profile omits them
  useEffect(() => {
    if (hasMulti) return;
    const ctrl = new AbortController();
    void client
      .request("sap.settings", {}, { signal: ctrl.signal })
      .then((snap) => {
        if (ctrl.signal.aborted) return;
        const m =
          (profileId ? snap.profiles?.find((i) => i.id === profileId) : undefined) ??
          snap.profiles?.[0];
        if (m) setLoaded({ profileId, envs: extractProfileLandscapeEnvironments(m) });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [client, hasMulti, profileId]);

  return !hasMulti && loaded?.profileId === profileId
    ? { ...inlineEnvs, ...loaded.envs }
    : inlineEnvs;
}

export interface SapEnvSwitcherProps<T extends SapEnvSwitcherOptionId = SapEnvironment> {
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly capability?: SapLandscapeCapabilityKey | undefined;
  readonly includeGitBase?: boolean | undefined;
  readonly includeDevData?: boolean | undefined;
  readonly showDev?: boolean | undefined;
  readonly prefixLabel?: string | undefined;
  readonly prefixClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function SapEnvSwitcher<T extends SapEnvSwitcherOptionId = SapEnvironment>({
  value,
  onChange,
  environments,
  capability,
  includeGitBase = false,
  includeDevData = false,
  showDev = !includeGitBase,
  prefixLabel,
  prefixClassName,
  disabled = false,
  ariaLabel = "Контур ландшафта SAP",
  className,
}: SapEnvSwitcherProps<T>) {
  const showDevData = includeDevData && showDev && isDevDataConfigured(environments);
  const showSand = isSandConfigured(environments);
  const envs: SapEnvironment[] = [
    ...(showDev ? (["DEV"] as const) : []),
    ...(showDevData ? (["DEV_DATA"] as const) : []),
    ...(showSand ? (["SAND"] as const) : []),
    "TEST",
    "PRD",
  ];
  const options = [
    ...(includeGitBase
      ? [
          {
            id: "GIT" as const,
            label: "Git",
            available: true,
            disabledReason: undefined,
            tooltip: undefined,
            env: undefined,
          },
        ]
      : []),
    ...envs.map((env) => {
      const s = evaluateSapEnvAvailability({ env, environments, capability });
      return {
        id: env as SapEnvSwitcherOptionId,
        label: s.label,
        available: s.available,
        disabledReason: s.disabledReason,
        tooltip:
          s.disabledReason ??
          (env === "DEV_DATA" ? DEV_DATA_TOOLTIP : env === "SAND" ? SAND_TOOLTIP : undefined),
        env,
      };
    }),
  ];

  return (
    <div
      className={cn("inline-flex shrink-0 items-center gap-1.5", className)}
      data-slot="sap-env-switcher"
    >
      {prefixLabel ? (
        <span
          className={cn("shrink-0 text-2xs text-muted-foreground select-none", prefixClassName)}
        >
          {prefixLabel}
        </span>
      ) : null}
      <div
        aria-label={ariaLabel}
        className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-[var(--control-radius)] border border-border/60 bg-muted/70 p-0.5"
        role="group"
      >
        {options.map((o) => {
          const selected = o.id === value;
          const isDis = disabled || !o.available;
          const isDD = o.env === "DEV_DATA";
          const btn = (
            <button
              aria-label={
                o.disabledReason
                  ? `${o.label}: ${o.disabledReason}`
                  : isDD
                    ? DEV_DATA_TOOLTIP
                    : o.label
              }
              aria-pressed={selected}
              className={cn(
                "inline-flex h-5 shrink-0 select-none items-center gap-1 rounded-[calc(var(--control-radius)-2px)] border px-1.5 font-medium text-3xs leading-none tracking-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                isDD && "font-mono",
                selected
                  ? PILL_CLS[o.id]
                  : "border-transparent text-muted-foreground hover:bg-popover/50 hover:text-foreground",
                isDis &&
                  !selected &&
                  "cursor-not-allowed opacity-55 hover:bg-transparent hover:text-muted-foreground",
                !isDis && "cursor-pointer",
              )}
              data-active={selected ? "true" : "false"}
              data-env-option={o.id}
              data-locked={!o.available ? "true" : "false"}
              data-readonly={isDD ? "true" : undefined}
              disabled={isDis}
              key={o.id}
              onClick={() => {
                if (!isDis) onChange(o.id as T);
              }}
              type="button"
            >
              {isDD ? (
                <DatabaseIcon aria-hidden className="size-2.5 shrink-0" />
              ) : selected && o.env ? (
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", DOT_CLS[o.env])}
                />
              ) : null}
              <span className="sap-cap-trim">{o.label}</span>
              {!o.available ? (
                <LockIcon aria-hidden className="size-2.5 shrink-0 opacity-80" />
              ) : null}
            </button>
          );
          return o.tooltip ? (
            <SapTooltip key={o.id} label={o.tooltip}>
              <span className="inline-flex">{btn}</span>
            </SapTooltip>
          ) : (
            btn
          );
        })}
      </div>
    </div>
  );
}
