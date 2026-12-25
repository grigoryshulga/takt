// oxlint-disable effecttsgo/global-date -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import {
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapTransportImportHistoryResult,
  SapTransportImportSystem,
  SapTransportStmsStage,
  SapTransportStmsState,
} from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { cn } from "../core/ui/cn";

export const STMS_CACHE_TTL_MS = 300_000;

const UNSUPPORTED_STMS_RPC_PATTERN =
  /unknown sap ade rpc method|method not found|not_found|\b404\b/i;

interface StmsCacheEntry {
  readonly fetchedAt: number;
  readonly result: SapTransportImportHistoryResult;
}

const stmsHistoryCache = new Map<string, StmsCacheEntry>();
const stmsInFlight = new Map<string, Promise<SapTransportImportHistoryResult>>();

function cacheKey(workspaceId: string, transport: string): string {
  return `${workspaceId}\0${transport.trim().toUpperCase()}`;
}

export function clearStmsImportHistoryCache(): void {
  stmsHistoryCache.clear();
  stmsInFlight.clear();
}

export function getCachedStmsImportHistory(
  workspaceId: string,
  transport: string,
  now = Date.now(),
): SapTransportImportHistoryResult | null {
  const entry = stmsHistoryCache.get(cacheKey(workspaceId, transport));
  if (!entry) return null;
  if (now - entry.fetchedAt >= STMS_CACHE_TTL_MS) {
    stmsHistoryCache.delete(cacheKey(workspaceId, transport));
    return null;
  }
  return entry.result;
}

export function isStmsTrackableTransport(
  transport: string | null | undefined,
): transport is string {
  if (!transport) return false;
  const code = transport.trim();
  return code.length > 0 && code.toUpperCase() !== "$TMP";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStmsUnsupportedError(cause: unknown): boolean {
  if (cause instanceof SapRpcError) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  if (isRecord(cause)) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : isRecord(cause) && typeof cause.message === "string"
          ? cause.message
          : "";
  return UNSUPPORTED_STMS_RPC_PATTERN.test(message);
}

export type StmsVisualTone = "ok" | "warning" | "error" | "pending";

export type CanonicalStmsDisplayEnv = "DEV" | "TEST" | "PRD";

export const CANONICAL_STMS_ROUTE_ENVS: readonly CanonicalStmsDisplayEnv[] = ["DEV", "TEST", "PRD"];

export interface CanonicalStmsRouteBadge {
  readonly env: CanonicalStmsDisplayEnv;
  readonly label: CanonicalStmsDisplayEnv;
  readonly state: SapTransportStmsState;
  readonly tone: StmsVisualTone;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly available: boolean;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
  readonly tooltip: string;
}

export function normalizeStmsDisplayEnv(raw: string | null | undefined): CanonicalStmsDisplayEnv {
  const upper = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (upper === "PRD" || upper === "PROD" || upper.includes("PROD") || /\bPRD\b/.test(upper)) {
    return "PRD";
  }
  if (
    upper === "TEST" ||
    upper === "TST" ||
    upper.startsWith("QA") ||
    upper.includes("TEST") ||
    /\b(?:TST|QA[A-Z0-9]?)\b/.test(upper)
  ) {
    return "TEST";
  }
  return "DEV";
}

export function formatCanonicalStmsStageTooltip(stage: {
  readonly env: CanonicalStmsDisplayEnv;
  readonly state: SapTransportStmsState;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
}): string {
  const parts: string[] = [stage.env];
  const sys = stage.system.trim().toUpperCase();
  const isAliasOfStage =
    !sys ||
    sys === stage.env ||
    (stage.env === "TEST" && sys.startsWith("QA")) ||
    (stage.env === "PRD" && sys === "PROD");
  if (!isAliasOfStage) {
    parts.push(sys);
  }
  if (stage.capabilityBlocked) {
    parts.push(stage.note?.trim() || "STMS недоступен по настройкам профиля");
    return parts.join(" · ");
  }
  if (typeof stage.rc === "number" && Number.isFinite(stage.rc)) {
    parts.push(`RC ${stage.rc}`);
  } else if (stage.state === "ok") {
    parts.push("Выполнен");
  } else if (stage.state === "warning") {
    parts.push("Предупреждение");
  } else if (stage.state === "error") {
    parts.push("Ошибка импорта");
  } else {
    parts.push("Ожидает импорта");
  }
  const formattedTime = formatStmsTimestamp(stage.importedAt);
  if (formattedTime) {
    parts.push(formattedTime);
  }
  if (stage.note?.trim()) {
    parts.push(stage.note.trim());
  }
  return parts.join(" · ");
}

function isNonStmsEnv(raw: string | null | undefined): boolean {
  const upper = String(raw ?? "")
    .trim()
    .toUpperCase();
  return (
    upper === "DEV_DATA" ||
    upper === "DEV-DATA" ||
    upper === "DEV-D" ||
    upper === "DEV_D" ||
    upper === "DEVDATA"
  );
}

export function buildCanonicalStmsRoute(input: {
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly importHistory?: SapTransportImportHistoryResult | null | undefined;
  readonly status?: string | undefined;
}): readonly CanonicalStmsRouteBadge[] {
  const byEnv = new Map<
    CanonicalStmsDisplayEnv,
    {
      readonly state: SapTransportStmsState;
      readonly rc: number | null;
      readonly importedAt: string | null;
      readonly system: string;
      readonly available: boolean;
      readonly capabilityBlocked: boolean;
      readonly note?: string | undefined;
    }
  >();

  if (Array.isArray(input.route) && input.route.length > 0) {
    for (const raw of input.route) {
      if (!raw || typeof raw !== "object") continue;
      if (isNonStmsEnv(raw.env)) continue;
      const env = normalizeStmsDisplayEnv(raw.env);
      if (byEnv.has(env)) continue;
      const state: SapTransportStmsState = raw.capabilityBlocked
        ? "pending"
        : raw.state === "ok" ||
            raw.state === "warning" ||
            raw.state === "error" ||
            raw.state === "pending"
          ? raw.state
          : "pending";
      const note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : undefined;
      byEnv.set(env, {
        state,
        rc: typeof raw.rc === "number" && Number.isFinite(raw.rc) ? raw.rc : null,
        importedAt:
          typeof raw.importedAt === "string" && raw.importedAt.trim()
            ? raw.importedAt.trim()
            : null,
        system: typeof raw.system === "string" ? raw.system.trim().toUpperCase() : "",
        available: Boolean(raw.available),
        capabilityBlocked: Boolean(raw.capabilityBlocked),
        ...(note ? { note } : {}),
      });
    }
  } else if (
    input.importHistory?.available &&
    !input.importHistory.local &&
    Array.isArray(input.importHistory.systems)
  ) {
    for (const sys of input.importHistory.systems) {
      if (!sys) continue;
      if (isNonStmsEnv(sys.role) || isNonStmsEnv(sys.system)) continue;
      const env = normalizeStmsDisplayEnv(sys.role || sys.system);
      if (byEnv.has(env)) continue;
      const tone = resolveStmsSystemTone(sys);
      byEnv.set(env, {
        state: tone,
        rc: typeof sys.maxRc === "number" && Number.isFinite(sys.maxRc) ? sys.maxRc : null,
        importedAt: sys.lastImportedAt ?? null,
        system: sys.system.trim().toUpperCase(),
        available: true,
        capabilityBlocked: false,
      });
    }
  }

  // In DEV, an existing CTS request has at least DEV present even before STMS export if route is absent.
  if (!byEnv.has("DEV") && input.status) {
    const released =
      input.status.trim().toUpperCase() === "R" || input.status.trim().toUpperCase() === "RELEASED";
    byEnv.set("DEV", {
      state: "ok",
      rc: released ? 0 : null,
      importedAt: null,
      system: "DEV",
      available: true,
      capabilityBlocked: false,
    });
  }

  return CANONICAL_STMS_ROUTE_ENVS.map((env) => {
    const matched = byEnv.get(env);
    const state: SapTransportStmsState = matched?.state ?? "pending";
    const stage = {
      env,
      state,
      rc: matched?.rc ?? null,
      importedAt: matched?.importedAt ?? null,
      system: matched?.system ?? "",
      available: matched?.available ?? false,
      capabilityBlocked: matched?.capabilityBlocked ?? false,
      ...(matched?.note ? { note: matched.note } : {}),
    };
    return {
      env,
      label: env,
      state,
      tone: state,
      rc: stage.rc,
      importedAt: stage.importedAt,
      system: stage.system,
      available: stage.available,
      capabilityBlocked: stage.capabilityBlocked,
      ...(stage.note ? { note: stage.note } : {}),
      tooltip: formatCanonicalStmsStageTooltip(stage),
    };
  });
}

export interface TransportStmsRouteBadgesProps {
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly importHistory?: SapTransportImportHistoryResult | null | undefined;
  readonly status?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Canonical DEV -> TEST -> PRD route indicator.
 * STRICT INVARIANT: pills render ONLY pure env labels (`DEV`, `TEST`, `PRD`) — status is encoded
 * strictly via semantic color tokens, while RC / timestamps / capability notes stay in tooltips.
 */
export function TransportStmsRouteBadges({
  route,
  importHistory,
  status,
  className,
}: TransportStmsRouteBadgesProps) {
  const badges = buildCanonicalStmsRoute({ route, importHistory, status });

  return (
    <div
      aria-label="Маршрут STMS: DEV → TEST → PRD"
      className={cn("inline-flex shrink-0 items-center gap-1 font-mono text-3xs", className)}
      data-slot="sap-stms-route"
    >
      {badges.map((badge, idx) => (
        <Fragment key={badge.env}>
          {idx > 0 ? (
            <ArrowRightIcon aria-hidden className="size-2.5 shrink-0 text-muted-foreground/60" />
          ) : null}
          <SapTooltip label={badge.tooltip}>
            <span
              className={cn(
                "inline-flex h-4.5 items-center gap-1 rounded-sm border px-1.5 font-medium leading-none tracking-tight",
                SYSTEM_PILL_CLASSES[badge.tone],
              )}
              data-slot="sap-stms-route-pill"
              data-stms-blocked={badge.capabilityBlocked ? "true" : undefined}
              data-stms-env={badge.env}
              data-stms-tone={badge.tone}
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", SYSTEM_DOT_CLASSES[badge.tone])}
              />
              <span className="sap-cap-trim">{badge.label}</span>
            </span>
          </SapTooltip>
        </Fragment>
      ))}
    </div>
  );
}

export function resolveStmsSystemTone(
  system: Pick<SapTransportImportSystem, "status" | "maxRc">,
): StmsVisualTone {
  if (system.status === "error" || (system.maxRc !== null && system.maxRc >= 8)) return "error";
  if (system.status === "warning" || (system.maxRc !== null && system.maxRc >= 4)) {
    return "warning";
  }
  if (system.status === "ok" || system.maxRc === 0) return "ok";
  return "pending";
}

export function resolveStmsRcTone(rc: number | null): StmsVisualTone {
  if (rc === null) return "pending";
  if (rc >= 8) return "error";
  if (rc >= 4) return "warning";
  return "ok";
}

const SYSTEM_PILL_CLASSES: Readonly<Record<StmsVisualTone, string>> = {
  ok: "border-success/32 bg-success/8 text-success-foreground dark:bg-success/16",
  warning: "border-warning/32 bg-warning/8 text-warning-foreground dark:bg-warning/16",
  error: "border-error/32 bg-error/8 text-error-foreground dark:bg-error/16",
  pending: "border-border/60 bg-muted/50 text-muted-foreground",
};

const SYSTEM_DOT_CLASSES: Readonly<Record<StmsVisualTone, string>> = {
  ok: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  pending: "bg-muted-foreground/60",
};

const TONE_BADGE_VARIANT: Readonly<
  Record<StmsVisualTone, "success" | "warning" | "error" | "outline">
> = {
  ok: "success",
  warning: "warning",
  error: "error",
  pending: "outline",
};

function formatStmsTimestamp(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(parsed));
  } catch {
    return trimmed;
  }
}

function unavailableResult(
  transport: string,
  error?: string | null | undefined,
): SapTransportImportHistoryResult {
  return {
    transport,
    available: false,
    cachedAt: new Date().toISOString(),
    error: error ?? null,
    systems: [],
  };
}

function normalizeStmsRole(role: string): string {
  const upper = role.trim().toUpperCase();
  if (upper.startsWith("QA")) return "TEST";
  if (upper === "PROD") return "PRD";
  return role;
}

function normalizeStmsSystemName(system: string): string {
  const upper = system.trim().toUpperCase();
  if (upper.startsWith("QA")) return "TEST";
  if (upper === "PROD") return "PRD";
  return system;
}

function normalizeStmsResult(raw: unknown, transport: string): SapTransportImportHistoryResult {
  if (!isRecord(raw) || typeof raw.available !== "boolean") {
    return unavailableResult(transport);
  }
  const systems = Array.isArray(raw.systems)
    ? (raw.systems as readonly SapTransportImportSystem[]).map((sys) => {
        if (!sys) return sys;
        const normalizedRole =
          typeof sys.role === "string" ? normalizeStmsRole(sys.role) : sys.role;
        const normalizedSystem =
          typeof sys.system === "string" ? normalizeStmsSystemName(sys.system) : sys.system;
        return normalizedRole === sys.role && normalizedSystem === sys.system
          ? sys
          : { ...sys, role: normalizedRole, system: normalizedSystem };
      })
    : [];
  return {
    transport:
      typeof raw.transport === "string" && raw.transport.trim() ? raw.transport : transport,
    available: raw.available,
    ...(typeof raw.local === "boolean" ? { local: raw.local } : {}),
    cachedAt: typeof raw.cachedAt === "string" ? raw.cachedAt : new Date().toISOString(),
    error: typeof raw.error === "string" ? raw.error : null,
    systems,
  };
}

async function fetchStmsImportHistory(
  client: SapApiClient,
  workspaceId: string,
  transport: string,
  refresh: boolean,
): Promise<SapTransportImportHistoryResult> {
  const key = cacheKey(workspaceId, transport);
  if (!refresh) {
    const cached = getCachedStmsImportHistory(workspaceId, transport);
    if (cached) return cached;
    const inflight = stmsInFlight.get(key);
    if (inflight) return inflight;
  }

  let request: Promise<SapTransportImportHistoryResult> | null = null;
  const run = (async (): Promise<SapTransportImportHistoryResult> => {
    try {
      const response = await client.request(
        "sap.transport.importHistory",
        {
          workspaceId,
          transport,
          ...(refresh ? { refresh: true } : {}),
        },
        {
          caller: { surface: "panel", contributionId: "sap", workspaceId },
        },
      );
      const normalized = normalizeStmsResult(response, transport);
      stmsHistoryCache.set(key, { fetchedAt: Date.now(), result: normalized });
      return normalized;
    } catch (cause) {
      const fallback = unavailableResult(
        transport,
        isStmsUnsupportedError(cause)
          ? "История пролива STMS недоступна на текущем сервере SAP ADE."
          : cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось получить историю пролива STMS.",
      );
      stmsHistoryCache.set(key, { fetchedAt: Date.now(), result: fallback });
      return fallback;
    } finally {
      if (request !== null && stmsInFlight.get(key) === request) {
        stmsInFlight.delete(key);
      }
    }
  })();
  request = run;
  stmsInFlight.set(key, run);
  return run;
}

export interface TransportStmsBadgeProps {
  readonly workspaceId: string;
  readonly transport: string;
  readonly client: SapApiClient;
  readonly className?: string | undefined;
}

export function TransportStmsBadge({
  workspaceId,
  transport,
  client,
  className,
}: TransportStmsBadgeProps) {
  const trackable = isStmsTrackableTransport(transport);
  const normalizedTransport = trackable ? transport.trim().toUpperCase() : "";
  const [result, setResult] = useState<SapTransportImportHistoryResult | null>(() =>
    trackable ? getCachedStmsImportHistory(workspaceId, normalizedTransport) : null,
  );
  const [loading, setLoading] = useState(
    () => trackable && getCachedStmsImportHistory(workspaceId, normalizedTransport) === null,
  );
  const [expanded, setExpanded] = useState(false);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- guards state updates after unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (refresh: boolean): Promise<SapTransportImportHistoryResult | null> => {
      if (!trackable || !workspaceId) return null;
      const seq = ++requestSeqRef.current;
      if (!refresh) {
        const cached = getCachedStmsImportHistory(workspaceId, normalizedTransport);
        if (cached) {
          setResult(cached);
          setLoading(false);
          return cached;
        }
      }
      setLoading(true);
      const next = await fetchStmsImportHistory(client, workspaceId, normalizedTransport, refresh);
      if (!mountedRef.current || requestSeqRef.current !== seq) return next;
      setResult(next);
      setLoading(false);
      return next;
    },
    [client, normalizedTransport, trackable, workspaceId],
  );

  const refreshAction = useAsyncAction(async () => {
    const next = await load(true);
    if (!next || !next.available) {
      throw new Error(next?.error ?? "История пролива STMS недоступна.");
    }
    return next;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads STMS import chain once per open using the 5-minute client cache (no polling)
  useEffect(() => {
    if (!trackable || !workspaceId) return;
    // oxlint-disable-next-line react/set-state-in-effect -- initiates cached RPC fetch for this transport
    void load(false);
  }, [load, trackable, workspaceId]);

  if (!trackable) return null;

  const isBusy = loading || refreshAction.pending;
  const systems = result?.available && !result.local ? result.systems : [];
  const available = Boolean(result?.available && !result.local && systems.length > 0);
  const unavailableTooltip =
    result?.error?.trim() || "История пролива STMS недоступна для этого запроса";

  const chainTooltip = available
    ? systems
        .map((sys) => {
          const rcPart = sys.maxRc !== null ? `RC=${sys.maxRc}` : "ожидает";
          const envLabel = normalizeStmsDisplayEnv(sys.role || sys.system);
          const sysPart =
            sys.system && sys.system.toUpperCase() !== envLabel ? ` (${sys.system})` : "";
          return `${envLabel}${sysPart}: ${rcPart}`;
        })
        .join(" → ")
    : unavailableTooltip;

  return (
    <div
      className={cn("inline-flex max-w-full flex-col gap-1", expanded && "w-full", className)}
      data-slot="sap-stms-wrapper"
      data-transport={normalizedTransport}
    >
      <div className="inline-flex flex-wrap items-center gap-1">
        {isBusy && !result ? (
          <div
            className="inline-flex items-center gap-1"
            data-slot="sap-stms-badge"
            data-stms-state="loading"
          >
            <SapSkeleton className="h-4.5 w-24" label="Загрузка статуса STMS" shape="pill" />
          </div>
        ) : available ? (
          <SapTooltip label={`STMS: ${chainTooltip}. Нажмите для подробностей.`}>
            <button
              aria-expanded={expanded}
              className="inline-flex cursor-pointer flex-wrap items-center gap-1 rounded-md border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-3xs transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="sap-stms-badge"
              data-stms-state="available"
              onClick={() => setExpanded((current) => !current)}
              type="button"
            >
              <span className="font-semibold text-muted-foreground">STMS</span>
              {systems.map((sys, idx) => {
                const tone = resolveStmsSystemTone(sys);
                const envLabel = normalizeStmsDisplayEnv(sys.role || sys.system);
                return (
                  <Fragment key={`${sys.system}:${sys.role}`}>
                    {idx > 0 ? (
                      <ArrowRightIcon
                        aria-hidden
                        className="size-2.5 shrink-0 text-muted-foreground/70"
                      />
                    ) : null}
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-xs border px-1 py-px font-medium leading-none",
                        SYSTEM_PILL_CLASSES[tone],
                      )}
                      data-slot="sap-stms-system-pill"
                      data-stms-env={envLabel}
                      data-stms-system={sys.system}
                      data-stms-tone={tone}
                    >
                      <span
                        aria-hidden
                        className={cn("size-1.5 shrink-0 rounded-full", SYSTEM_DOT_CLASSES[tone])}
                      />
                      <span>{envLabel}</span>
                    </span>
                  </Fragment>
                );
              })}
              {expanded ? (
                <ChevronDownIcon aria-hidden className="size-2.5 text-muted-foreground" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-2.5 text-muted-foreground" />
              )}
            </button>
          </SapTooltip>
        ) : (
          <SapTooltip label={unavailableTooltip}>
            <span
              className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground"
              data-slot="sap-stms-badge"
              data-stms-state="unavailable"
            >
              STMS -
            </span>
          </SapTooltip>
        )}

        <SapIconButton
          icon={RefreshCwIcon}
          label={`Обновить статус STMS для ${normalizedTransport}`}
          onClick={() => void refreshAction.run()}
          pending={isBusy}
          size="icon-xs"
        />
      </div>

      {expanded && available ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/40 p-2.5 text-2xs"
          data-slot="sap-stms-details"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="font-semibold text-foreground">Пролив STMS</span>
              <span className="font-mono text-muted-foreground">{normalizedTransport}</span>
              {result?.cachedAt ? (
                <span className="text-3xs text-muted-foreground tabular-nums">
                  · {formatStmsTimestamp(result.cachedAt)}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <SapButton
                actionStatus={refreshAction.status}
                errorLabel="Ошибка"
                onClick={() => void refreshAction.run()}
                pending={isBusy}
                pendingLabel="Обновляем…"
                size="xs"
                successLabel="Обновлено"
                variant="outline"
              >
                <RefreshCwIcon aria-hidden className="size-3" />
                Обновить
              </SapButton>
              <SapIconButton
                icon={XIcon}
                label="Скрыть детали STMS"
                onClick={() => setExpanded(false)}
                size="icon-xs"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            {systems.map((sys) => {
              const tone = resolveStmsSystemTone(sys);
              const importedAt = formatStmsTimestamp(sys.lastImportedAt);
              return (
                <div
                  className="flex flex-col gap-1 rounded-md border border-border/50 bg-background/70 px-2 py-1.5"
                  data-slot="sap-stms-system-card"
                  data-stms-system={sys.system}
                  key={sys.system}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-semibold text-foreground">{sys.system}</span>
                      {sys.role ? (
                        <span className="text-3xs text-muted-foreground">{sys.role}</span>
                      ) : null}
                      <SapBadge size="sm" variant={TONE_BADGE_VARIANT[tone]}>
                        {sys.maxRc !== null ? `RC=${sys.maxRc}` : "Ожидает"}
                      </SapBadge>
                    </div>
                    {importedAt ? (
                      <span className="font-mono text-3xs text-muted-foreground tabular-nums">
                        {importedAt}
                      </span>
                    ) : null}
                  </div>

                  {sys.steps.length > 0 ? (
                    <div className="flex flex-col gap-0.5 border-border/40 border-t pt-1">
                      {sys.steps.map((step) => {
                        const stepTone = resolveStmsRcTone(step.rc);
                        const stepTime = formatStmsTimestamp(step.timestamp);
                        return (
                          <div
                            className="flex min-w-0 items-center justify-between gap-2 text-3xs"
                            key={`${sys.system}:${step.step}:${step.timestamp ?? ""}:${step.description}`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <span className="shrink-0 font-mono text-muted-foreground">
                                {step.step}
                              </span>
                              <span className="min-w-0 truncate text-foreground">
                                {step.description || step.step}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                              {stepTime ? (
                                <span className="font-mono text-muted-foreground">{stepTime}</span>
                              ) : null}
                              <SapBadge size="sm" variant={TONE_BADGE_VARIANT[stepTone]}>
                                {step.rc !== null ? `RC=${step.rc}` : "-"}
                              </SapBadge>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="text-3xs text-muted-foreground">
                      Шаги импорта не зафиксированы
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
