import { BugIcon, ExternalLinkIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  formatSapLandscapeError,
  type Profile,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpListItem, SapDumpsListResult } from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  evaluateSapEnvAvailability,
  resolveDefaultDataEnv,
  SapEnvSwitcher,
  useLandscapeEnvironments,
} from "../core/ui/SapEnvSwitcher";
import { SapInput } from "../core/ui/SapInput";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";

const UNSUPPORTED_RE = /unknown sap ade rpc method|method not found|not_found|unsupported/i;
const sapDateKey = (raw: string) => {
  const d = raw.replace(/\D/g, "");
  return d.length === 8 ? d : "";
};

export function todayIsoDate(): string {
  // oxlint-disable-next-line effecttsgo/global-date -- browser local date for ST22 date picker default
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const sapDateToIso = (raw: string | null | undefined): string => {
  const d = sapDateKey(raw ?? "");
  return d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : todayIsoDate();
};

export const isoDateToSap = (raw: string | null | undefined): string =>
  sapDateKey(raw ?? "") || sapDateKey(todayIsoDate());
export const normalizeDumpUserFilter = (raw: string | null | undefined): string =>
  (raw ?? "").trim().toUpperCase();
export const buildSapDumpRowKey = (item: SapDumpListItem, index: number): string =>
  `${[item.id, item.date, item.time, item.user, item.program, item.runtimeError, item.exception].join(":")}#${index}`;

export interface SapDumpsListPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly initialDate?: string | undefined;
  readonly initialProgram?: string | undefined;
  readonly initialUser?: string | undefined;
  readonly initialTargetEnv?: SapEnvironment | undefined;
  readonly initialResult?: SapDumpsListResult | undefined;
  readonly profileId?: string | undefined;
  readonly profile?: Profile | TargetProfile | undefined;
}

export function SapDumpsListPane({
  workspaceId,
  client,
  nav,
  initialDate,
  initialProgram = "",
  initialUser = "",
  initialTargetEnv,
  initialResult,
  profileId,
  profile,
}: SapDumpsListPaneProps) {
  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const landscapeEnvs = useLandscapeEnvironments(
    client,
    slice?.workspace?.profile ??
      (profile && "environments" in profile ? (profile as Profile) : null),
  );
  const defaultEnv = resolveDefaultDataEnv(landscapeEnvs, "st22Dumps");
  const [selectedEnv, setSelectedEnv] = useState<SapEnvironment | null>(initialTargetEnv ?? null);
  const targetEnv: SapEnvironment =
    selectedEnv === null
      ? defaultEnv
      : selectedEnv === "DEV_DATA" &&
          !evaluateSapEnvAvailability({
            env: "DEV_DATA",
            environments: landscapeEnvs,
            capability: "st22Dumps",
          }).available
        ? "DEV"
        : selectedEnv;

  const [inputs, setInputs] = useState(() => ({
    date: sapDateToIso(initialDate),
    program: initialProgram,
    user: normalizeDumpUserFilter(initialUser),
  }));
  const [applied, setApplied] = useState(() => ({
    date: isoDateToSap(initialDate),
    program: initialProgram.trim().toUpperCase(),
    user: normalizeDumpUserFilter(initialUser),
  }));
  const [state, setState] = useState<{
    result: SapDumpsListResult | null;
    loading: boolean;
    error: string;
  }>({ result: initialResult ?? null, loading: initialResult === undefined, error: "" });
  const [nonce, setNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const showSkeleton = useDelayedLoading(state.loading && !state.result);

  const load = useCallback(
    async (f: { readonly date: string; readonly program: string; readonly user: string }) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setState((s) => ({ ...s, loading: true, error: "" }));
      try {
        const result = await client.request(
          "sap.dumps.list",
          {
            workspaceId,
            ...(profileId ? { profileId } : {}),
            ...(targetEnv !== "DEV" ? { targetEnv } : {}),
            ...(f.date ? { date: f.date } : {}),
            ...(f.user ? { user: f.user } : {}),
            ...(f.program ? { program: f.program } : {}),
            maxRows: 50,
          },
          {
            signal: ctrl.signal,
            timeoutMs: 60_000,
            caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
          },
        );
        if (!ctrl.signal.aborted) setState({ result, loading: false, error: "" });
      } catch (cause) {
        if (ctrl.signal.aborted) return;
        const unsupported =
          (cause instanceof SapRpcError &&
            (cause.httpStatus === 404 || cause.code === "not_found")) ||
          UNSUPPORTED_RE.test(cause instanceof Error ? cause.message : String(cause ?? ""));
        setState({
          result: null,
          loading: false,
          error: unsupported
            ? "Список дампов ST22 недоступен на текущем сервере SAP ADE."
            : formatSapLandscapeError(cause, targetEnv, "Не удалось загрузить дампы ST22."),
        });
      }
    },
    [client, profileId, targetEnv, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches ST22 dumps when filters, env, or refresh change
  useEffect(() => {
    if (nonce === 0 && initialResult !== undefined && selectedEnv === (initialTargetEnv ?? null))
      return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void load(applied);
    });
    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, [applied, initialResult, initialTargetEnv, load, nonce, selectedEnv]);

  const applyFilters = () => {
    setApplied({
      date: isoDateToSap(inputs.date),
      program: inputs.program.trim().toUpperCase(),
      user: normalizeDumpUserFilter(inputs.user),
    });
    setNonce((n) => n + 1);
  };
  const dumps = state.result?.items ?? [];

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-slot="sap-dumps-list-pane"
    >
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "flex-wrap justify-between gap-2")}
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <BugIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
          <span className="truncate font-medium text-xs">Дампы ST22</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SapEnvSwitcher
            ariaLabel="Контур ST22"
            capability="st22Dumps"
            environments={landscapeEnvs}
            includeDevData
            onChange={(env) => {
              setSelectedEnv(env);
              setNonce((n) => n + 1);
            }}
            value={targetEnv}
          />
          <SapButton
            disabled={state.loading}
            onClick={() => setNonce((n) => n + 1)}
            pending={state.loading}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-border/60 border-b px-2.5 py-2">
        <SapInput
          aria-label="Дата дампов ST22"
          className="h-7 w-32 text-xs"
          onChange={(e) => {
            const value = e.currentTarget.value;
            setInputs((s) => ({ ...s, date: value }));
          }}
          type="date"
          value={inputs.date}
        />
        <SapInput
          aria-label="Фильтр по программе или объекту"
          className="h-7 min-w-24 flex-1 text-xs"
          onChange={(e) => {
            const value = e.currentTarget.value;
            setInputs((s) => ({ ...s, program: value }));
          }}
          onKeyDown={(e) => e.key === "Enter" && applyFilters()}
          placeholder="Программа"
          value={inputs.program}
        />
        <SapInput
          aria-label="Фильтр по пользователю"
          className="h-7 w-24 text-xs"
          onChange={(e) => {
            const value = e.currentTarget.value;
            setInputs((s) => ({ ...s, user: value }));
          }}
          onKeyDown={(e) => e.key === "Enter" && applyFilters()}
          placeholder="Юзер"
          value={inputs.user}
        />
        <SapButton onClick={applyFilters} size="xs" variant="outline">
          <SearchIcon aria-hidden className="size-3" />
          Найти
        </SapButton>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2.5">
        {showSkeleton ? (
          <SapTreeListSkeleton count={5} label="Загрузка дампов ST22" />
        ) : state.error ? (
          <SapAlert size="compact" title="Ошибка ST22" tone="danger">
            {state.error}
          </SapAlert>
        ) : dumps.length === 0 ? (
          <SapEmptyState compact title="Дампов ST22 не найдено" />
        ) : (
          dumps.map((item, idx) => (
            <button
              className="flex min-w-0 cursor-pointer flex-col gap-1 rounded-md border border-border/60 bg-card/40 p-2.5 text-left transition-colors hover:bg-accent/50"
              data-slot="sap-dump-row"
              key={buildSapDumpRowKey(item, idx)}
              onClick={() =>
                nav.openDump?.({
                  date: item.date,
                  time: item.time,
                  user: item.user,
                  runtimeError: item.runtimeError,
                  ...(profileId ? { profileId } : {}),
                })
              }
              type="button"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono font-medium text-xs text-error-foreground">
                  {item.runtimeError || item.exception || "ST22 DUMP"}
                </span>
                <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </div>
              {item.exception && item.exception !== item.runtimeError ? (
                <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                  {item.exception}
                </span>
              ) : null}
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-2xs text-muted-foreground">
                <span className="truncate">{item.program}</span>
                <span>{item.user}</span>
                <span className="tabular-nums">{`${item.date} ${item.time}`}</span>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
