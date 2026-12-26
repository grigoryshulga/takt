import { useEffect, useState } from "react";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapTransportImportHistoryResult,
  SapTransportImportSystem,
  SapTransportStmsStage,
  SapTransportStmsState,
} from "../core/sapRpcTypes";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export const STMS_CACHE_TTL_MS = 300_000;
const UNSUPPORTED_RE = /\b(unknown method|method not found|not implemented|unsupported)\b/i;
const cache = new Map<
  string,
  { readonly data: SapTransportImportHistoryResult; readonly at: number }
>();

export const clearStmsImportHistoryCache = (): void => cache.clear();
export function getCachedStmsImportHistory(key: string): SapTransportImportHistoryResult | null {
  const hit = cache.get(key);
  // oxlint-disable-next-line effecttsgo/global-date -- browser-side cache TTL check
  if (!hit || Date.now() - hit.at > STMS_CACHE_TTL_MS) return (cache.delete(key), null);
  return hit.data;
}
export function isStmsTrackableTransport(trkorr: string, status?: string): boolean {
  const tr = trkorr.trim().toUpperCase();
  return Boolean(tr && tr !== "$TMP" && tr !== "LOCAL" && status?.trim().toUpperCase() !== "L");
}
export function isStmsUnsupportedError(cause: unknown): boolean {
  if (
    cause instanceof SapRpcError &&
    (cause.code === "method_not_found" || cause.code === "not_implemented")
  )
    return true;
  return UNSUPPORTED_RE.test(
    cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "",
  );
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
  const u = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (u === "PRD" || u === "PROD" || u.includes("PROD") || /\bPRD\b/.test(u)) return "PRD";
  if (
    u === "TEST" ||
    u === "TST" ||
    u.startsWith("QA") ||
    u.includes("TEST") ||
    /\b(?:TST|QA[A-Z0-9]?)\b/.test(u)
  )
    return "TEST";
  return "DEV";
}
const isNonStmsEnv = (raw: string | null | undefined): boolean =>
  ["DEV_DATA", "DEV-DATA", "DEV-D", "DEV_D", "DEVDATA"].includes(
    String(raw ?? "")
      .trim()
      .toUpperCase(),
  );

function formatStmsTime(raw: string | null): string {
  if (!raw?.trim()) return "";
  // oxlint-disable-next-line effecttsgo/global-date -- browser-side timestamp formatting
  const d = new Date(raw);
  return Number.isNaN(d.getTime())
    ? raw.trim()
    : d.toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export const resolveStmsRcTone = (rc: number | null): StmsVisualTone =>
  rc === null || !Number.isFinite(rc) ? "pending" : rc >= 8 ? "error" : rc >= 4 ? "warning" : "ok";

export const resolveStmsSystemTone = (sys: SapTransportImportSystem): StmsVisualTone =>
  sys.status === "error" || sys.status === "warning" || sys.status === "ok"
    ? sys.status
    : typeof sys.maxRc === "number"
      ? resolveStmsRcTone(sys.maxRc)
      : "pending";

export function formatCanonicalStmsStageTooltip(s: {
  readonly env: CanonicalStmsDisplayEnv;
  readonly state: SapTransportStmsState;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
}): string {
  const sys = s.system.trim().toUpperCase();
  const parts: string[] = [s.env];
  if (
    sys &&
    sys !== s.env &&
    !(s.env === "TEST" && sys.startsWith("QA")) &&
    !(s.env === "PRD" && sys === "PROD")
  )
    parts.push(sys);
  if (s.capabilityBlocked)
    return [...parts, s.note?.trim() || "STMS недоступен по настройкам профиля"].join(" · ");
  parts.push(
    typeof s.rc === "number" && Number.isFinite(s.rc)
      ? `RC ${s.rc}`
      : s.state === "ok"
        ? "Выполнен"
        : s.state === "warning"
          ? "Предупреждение"
          : s.state === "error"
            ? "Ошибка импорта"
            : "Ожидает импорта",
  );
  const t = formatStmsTime(s.importedAt);
  if (t) parts.push(t);
  if (s.note?.trim()) parts.push(s.note.trim());
  return parts.join(" · ");
}

export function buildCanonicalStmsRoute(i: {
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly importHistory?: SapTransportImportHistoryResult | null | undefined;
  readonly status?: string | undefined;
}): readonly CanonicalStmsRouteBadge[] {
  const byEnv = new Map<
    CanonicalStmsDisplayEnv,
    Omit<CanonicalStmsRouteBadge, "env" | "label" | "tone" | "tooltip">
  >();
  if (Array.isArray(i.route) && i.route.length) {
    for (const r of i.route) {
      if (!r || isNonStmsEnv(r.env)) continue;
      const env = normalizeStmsDisplayEnv(r.env);
      if (byEnv.has(env)) continue;
      const state: SapTransportStmsState = r.capabilityBlocked
        ? "pending"
        : r.state === "ok" || r.state === "warning" || r.state === "error"
          ? r.state
          : "pending";
      const note = r.note?.trim() || undefined;
      byEnv.set(env, {
        state,
        rc: typeof r.rc === "number" && Number.isFinite(r.rc) ? r.rc : null,
        importedAt: r.importedAt?.trim() || null,
        system: (r.system ?? "").trim().toUpperCase(),
        available: Boolean(r.available),
        capabilityBlocked: Boolean(r.capabilityBlocked),
        ...(note ? { note } : {}),
      });
    }
  } else if (
    i.importHistory?.available &&
    !i.importHistory.local &&
    Array.isArray(i.importHistory.systems)
  ) {
    for (const sys of i.importHistory.systems) {
      if (!sys || isNonStmsEnv(sys.role) || isNonStmsEnv(sys.system)) continue;
      const env = normalizeStmsDisplayEnv(sys.role || sys.system);
      if (!byEnv.has(env))
        byEnv.set(env, {
          state: resolveStmsSystemTone(sys),
          rc: typeof sys.maxRc === "number" && Number.isFinite(sys.maxRc) ? sys.maxRc : null,
          importedAt: sys.lastImportedAt ?? null,
          system: sys.system.trim().toUpperCase(),
          available: true,
          capabilityBlocked: false,
        });
    }
  }
  if (!byEnv.has("DEV")) {
    const rel = (i.status ?? "").trim().toUpperCase() === "R";
    byEnv.set("DEV", {
      state: rel ? "ok" : "pending",
      rc: rel ? 0 : null,
      importedAt: null,
      system: "DEV",
      available: true,
      capabilityBlocked: false,
    });
  }
  return CANONICAL_STMS_ROUTE_ENVS.map((env) => {
    const e = byEnv.get(env) ?? {
      state: "pending" as const,
      rc: null,
      importedAt: null,
      system: env,
      available: false,
      capabilityBlocked: false,
    };
    const tone: StmsVisualTone = e.capabilityBlocked
      ? "pending"
      : e.rc !== null
        ? resolveStmsRcTone(e.rc)
        : e.state;
    return { env, label: env, ...e, tone, tooltip: formatCanonicalStmsStageTooltip({ env, ...e }) };
  });
}

const TONE_CLASS: Record<StmsVisualTone, string> = {
  ok: "border-success/40 bg-success/12 text-success-foreground",
  warning: "border-warning/45 bg-warning/15 text-warning-foreground",
  error: "border-error/45 bg-error/14 text-error-foreground",
  pending: "border-border/60 bg-muted/45 text-muted-foreground",
};

export interface TransportStmsRouteBadgesProps {
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly importHistory?: SapTransportImportHistoryResult | null | undefined;
  readonly status?: string | undefined;
  readonly className?: string | undefined;
}

export function TransportStmsRouteBadges({
  route,
  importHistory,
  status,
  className,
}: TransportStmsRouteBadgesProps) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      data-slot="sap-stms-route-badges"
    >
      {buildCanonicalStmsRoute({ route, importHistory, status }).map((b) => (
        <SapTooltip key={b.env} label={b.tooltip}>
          <span
            className={cn(
              "inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-3xs font-medium leading-none",
              TONE_CLASS[b.tone],
            )}
            data-stms-env={b.env}
            data-stms-tone={b.tone}
          >
            {b.label}
          </span>
        </SapTooltip>
      ))}
    </span>
  );
}

export interface TransportStmsBadgeProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly status?: string | undefined;
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly className?: string | undefined;
}

export function TransportStmsBadge({
  client,
  workspaceId,
  trkorr,
  status,
  route,
  className,
}: TransportStmsBadgeProps) {
  const key = `${workspaceId}:${trkorr.trim().toUpperCase()}`;
  const [history, setHistory] = useState<SapTransportImportHistoryResult | null>(() =>
    getCachedStmsImportHistory(key),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily loads STMS import history when route is absent
  useEffect(() => {
    if (route?.length || !isStmsTrackableTransport(trkorr, status)) return;
    let cancelled = false;
    const cached = getCachedStmsImportHistory(key);
    if (cached) {
      void Promise.resolve().then(() => {
        if (!cancelled) setHistory(cached);
      });
      return () => {
        cancelled = true;
      };
    }
    void client
      .request("sap.transport.importHistory", { workspaceId, transport: trkorr })
      .then((res) => {
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side cache timestamp
        cache.set(key, { data: res, at: Date.now() });
        if (!cancelled) setHistory(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, key, route?.length, status, trkorr, workspaceId]);

  return isStmsTrackableTransport(trkorr, status) ? (
    <TransportStmsRouteBadges
      className={className}
      importHistory={history}
      route={route}
      status={status}
    />
  ) : null;
}
