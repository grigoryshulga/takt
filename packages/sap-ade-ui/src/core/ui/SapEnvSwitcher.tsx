import { DatabaseIcon, LockIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  DEV_DATA_TOOLTIP,
  formatEnvLabel,
  resolveProfileEnvironment,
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

const CAPABILITY_LABELS: Readonly<Record<SapLandscapeCapabilityKey, string>> = {
  se16Read: "SE16",
  st22Dumps: "ST22 дампы",
  readSource: "Чтение исходного кода",
  stmsStatus: "STMS статусы",
};

const ACTIVE_PILL_CLASSES: Readonly<Record<SapEnvSwitcherOptionId, string>> = {
  GIT: "border-border/70 bg-popover text-foreground shadow-xs/10",
  DEV: "border-[var(--sap-env-dev)]/60 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/60 bg-[var(--sap-env-dev-surface)]/75 text-[var(--sap-env-dev-fg)]",
  TEST: "border-[var(--sap-env-test)]/70 bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/70 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ACTIVE_DOT_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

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

export function isDevDataConfigured(
  environments?: SapLandscapeEnvironmentsMap | null | undefined,
): boolean {
  const entry = environments?.DEV_DATA;
  return Boolean(entry && entry.enabled !== false);
}

export function resolveDefaultDataEnv(
  environments: SapLandscapeEnvironmentsMap | null | undefined,
  capability: SapLandscapeCapabilityKey,
): SapEnvironment {
  if (
    isDevDataConfigured(environments) &&
    evaluateSapEnvAvailability({ env: "DEV_DATA", environments, capability }).available
  ) {
    return "DEV_DATA";
  }
  return "DEV";
}

export function evaluateSapEnvAvailability(input: {
  readonly env: SapEnvironment;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly capability?: SapLandscapeCapabilityKey | undefined;
}): SapEnvOptionAvailability {
  const label = formatEnvLabel(input.env);
  const envConfig = input.environments?.[input.env] ?? null;

  if (input.env === "DEV") {
    const enabled = envConfig ? envConfig.enabled !== false : true;
    const capAllowed =
      !input.capability || !envConfig ? true : envConfig.capabilities[input.capability] !== false;
    const available = enabled && capAllowed;
    return {
      env: "DEV",
      label,
      available,
      configured: true,
      capabilityAllowed: capAllowed,
      ...(available
        ? {}
        : {
            disabledReason: !enabled
              ? "Контур DEV отключён в настройках ландшафта."
              : `${CAPABILITY_LABELS[input.capability!]} в DEV отключён в настройках ландшафта.`,
          }),
    };
  }

  if (!envConfig || envConfig.enabled === false) {
    return {
      env: input.env,
      label,
      available: false,
      configured: false,
      capabilityAllowed: false,
      disabledReason: `Контур ${label} не настроен в профиле ландшафта.`,
    };
  }

  const capAllowed = !input.capability || envConfig.capabilities[input.capability] === true;
  if (!capAllowed) {
    return {
      env: input.env,
      label,
      available: false,
      configured: true,
      capabilityAllowed: false,
      disabledReason: `${CAPABILITY_LABELS[input.capability!]} в ${label} отключён в настройках ландшафта.`,
    };
  }

  return {
    env: input.env,
    label,
    available: true,
    configured: true,
    capabilityAllowed: true,
  };
}

export function extractProfileLandscapeEnvironments(
  profile: Profile | SettingsProfile | null | undefined,
): SapLandscapeEnvironmentsMap {
  if (!profile) return {};
  const dev = resolveProfileEnvironment(profile, "DEV");
  const devData = resolveProfileEnvironment(profile, "DEV_DATA");
  const test = resolveProfileEnvironment(profile, "TEST");
  const prd = resolveProfileEnvironment(profile, "PRD");
  return {
    ...(dev ? { DEV: dev } : {}),
    ...(devData ? { DEV_DATA: devData } : {}),
    ...(test ? { TEST: test } : {}),
    ...(prd ? { PRD: prd } : {}),
  };
}

export function useLandscapeEnvironments(
  client: SapApiClient,
  profile: Profile | SettingsProfile | null | undefined,
): SapLandscapeEnvironmentsMap {
  const inlineEnvs = extractProfileLandscapeEnvironments(profile);
  const hasInlineMultiEnv = Boolean(
    profile?.environments?.DEV_DATA || profile?.environments?.TEST || profile?.environments?.PRD,
  );
  const profileId = profile?.id ?? "";
  const [loaded, setLoaded] = useState<{
    readonly profileId: string;
    readonly envs: SapLandscapeEnvironmentsMap;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates configured TEST/PROD landscape environments from sap.settings when workspace.profile omits them
  useEffect(() => {
    if (hasInlineMultiEnv) return;
    const controller = new AbortController();
    void client
      .request("sap.settings", {}, { signal: controller.signal })
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        const matched =
          (profileId ? snapshot.profiles?.find((item) => item.id === profileId) : undefined) ??
          snapshot.profiles?.[0];
        if (!matched) return;
        setLoaded({
          profileId,
          envs: extractProfileLandscapeEnvironments(matched),
        });
      })
      .catch(() => {
        // Keep inline DEV fallback when sap.settings is unavailable.
      });
    return () => controller.abort();
  }, [client, hasInlineMultiEnv, profileId]);

  if (hasInlineMultiEnv) return inlineEnvs;
  if (loaded && loaded.profileId === profileId) {
    return { ...inlineEnvs, ...loaded.envs };
  }
  return inlineEnvs;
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
  const envList: SapEnvironment[] = showDev
    ? showDevData
      ? ["DEV", "DEV_DATA", "TEST", "PRD"]
      : ["DEV", "TEST", "PRD"]
    : ["TEST", "PRD"];
  const options: Array<{
    readonly id: SapEnvSwitcherOptionId;
    readonly label: string;
    readonly available: boolean;
    readonly disabledReason?: string | undefined;
    readonly tooltip?: string | undefined;
    readonly env?: SapEnvironment | undefined;
  }> = [
    ...(includeGitBase ? [{ id: "GIT" as const, label: "Git", available: true }] : []),
    ...envList.map((env) => {
      const status = evaluateSapEnvAvailability({ env, environments, capability });
      return {
        id: env,
        label: status.label,
        available: status.available,
        disabledReason: status.disabledReason,
        tooltip: status.disabledReason ?? (env === "DEV_DATA" ? DEV_DATA_TOOLTIP : undefined),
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
        {options.map((option) => {
          const selected = option.id === value;
          const isDisabled = disabled || !option.available;
          const isDevData = option.env === "DEV_DATA";
          const button = (
            <button
              aria-label={
                option.disabledReason
                  ? `${option.label}: ${option.disabledReason}`
                  : isDevData
                    ? DEV_DATA_TOOLTIP
                    : option.label
              }
              aria-pressed={selected}
              className={cn(
                "inline-flex h-5 shrink-0 select-none items-center gap-1 rounded-[calc(var(--control-radius)-2px)] border px-1.5 font-medium text-3xs leading-none tracking-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                isDevData && "font-mono",
                selected
                  ? ACTIVE_PILL_CLASSES[option.id]
                  : "border-transparent text-muted-foreground hover:bg-popover/50 hover:text-foreground",
                isDisabled &&
                  !selected &&
                  "cursor-not-allowed opacity-55 hover:bg-transparent hover:text-muted-foreground",
                !isDisabled && "cursor-pointer",
              )}
              data-active={selected ? "true" : "false"}
              data-env-option={option.id}
              data-locked={!option.available ? "true" : "false"}
              data-readonly={isDevData ? "true" : undefined}
              disabled={isDisabled}
              key={option.id}
              onClick={() => {
                if (!isDisabled) onChange(option.id as T);
              }}
              type="button"
            >
              {isDevData ? (
                <DatabaseIcon aria-hidden className="size-2.5 shrink-0" />
              ) : selected && option.env ? (
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", ACTIVE_DOT_CLASSES[option.env])}
                />
              ) : null}
              <span className="sap-cap-trim">{option.label}</span>
              {!option.available ? (
                <LockIcon aria-hidden className="size-2.5 shrink-0 opacity-80" />
              ) : null}
            </button>
          );

          return option.tooltip ? (
            <SapTooltip key={option.id} label={option.tooltip}>
              <span className="inline-flex">{button}</span>
            </SapTooltip>
          ) : (
            button
          );
        })}
      </div>
    </div>
  );
}
