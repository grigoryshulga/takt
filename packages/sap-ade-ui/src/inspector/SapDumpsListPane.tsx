import { BugIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TargetProfile } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpListItem, SapDumpsListResult } from "../core/sapRpcTypes";
import { formatSapTimeColon, normalizeSapDateKey } from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";

const UNSUPPORTED_DUMPS_RPC_PATTERN =
  /unknown sap ade rpc method|method not found|not_found|\b404\b/i;

export function todayIsoDate(): string {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function sapDateToIso(raw: string | null | undefined): string {
  const digits = normalizeSapDateKey(raw);
  if (!digits) return todayIsoDate();
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export function isoDateToSap(raw: string | null | undefined): string {
  const digits = normalizeSapDateKey(raw);
  return digits ?? normalizeSapDateKey(todayIsoDate()) ?? "";
}

function isUnsupportedDumpsError(cause: unknown): boolean {
  if (cause instanceof SapRpcError) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return UNSUPPORTED_DUMPS_RPC_PATTERN.test(message);
}

function formatDumpDateDisplay(raw: string): string {
  const digits = normalizeSapDateKey(raw);
  if (!digits) return raw;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export interface SapDumpsListPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly initialDate?: string | undefined;
  readonly initialProgram?: string | undefined;
  readonly initialUser?: string | undefined;
  readonly profileId?: string | undefined;
  readonly profile?: TargetProfile | undefined;
}

export function SapDumpsListPane({
  workspaceId,
  client,
  nav,
  initialDate,
  initialProgram = "",
  initialUser = "",
  profileId,
  profile,
}: SapDumpsListPaneProps) {
  const [dateInput, setDateInput] = useState(() => sapDateToIso(initialDate));
  const [programInput, setProgramInput] = useState(initialProgram);
  const [userInput, setUserInput] = useState(initialUser);
  const [appliedFilter, setAppliedFilter] = useState(() => ({
    date: isoDateToSap(initialDate),
    program: initialProgram.trim().toUpperCase(),
    user: initialUser.trim().toUpperCase(),
  }));
  const [result, setResult] = useState<SapDumpsListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (filter: { readonly date: string; readonly program: string; readonly user: string }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError("");
      try {
        const response = await client.request(
          "sap.dumps.list",
          {
            workspaceId,
            ...(profileId ? { profileId } : {}),
            ...(filter.date ? { date: filter.date } : {}),
            ...(filter.user ? { user: filter.user } : {}),
            ...(filter.program ? { program: filter.program } : {}),
            maxRows: 50,
          },
          {
            signal: controller.signal,
            timeoutMs: 60_000,
            caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        setResult(response);
        setLoading(false);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setResult(null);
        setError(
          isUnsupportedDumpsError(cause)
            ? "Просмотр дампов ST22 недоступен на текущем сервере SAP ADE."
            : cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось загрузить список дампов ST22.",
        );
        setLoading(false);
      }
    },
    [client, profileId, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ST22 dumps from SAP when filters or refresh change
  useEffect(() => {
    if (reloadNonce < 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- initiates RPC request owned by this pane
    void load(appliedFilter);
    return () => {
      abortRef.current?.abort();
    };
  }, [appliedFilter, load, reloadNonce]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextFilter = {
      date: isoDateToSap(dateInput),
      program: programInput.trim().toUpperCase(),
      user: userInput.trim().toUpperCase(),
    };
    setAppliedFilter(nextFilter);
    setReloadNonce((n) => n + 1);
  };

  const openDumpItem = (item: SapDumpListItem) => {
    nav.openDump?.({
      date: item.date,
      time: item.time,
      user: item.user,
      runtimeError: item.runtimeError,
      ...(profileId ? { profileId } : {}),
    });
  };

  const effectiveProfile =
    result?.system && result?.client ? { system: result.system, client: result.client } : profile;
  const items = result?.available ? result.items : [];
  const unavailableMessage =
    result && !result.available
      ? result.error?.trim() || "Список дампов ST22 недоступен в текущей системе."
      : "";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-dumps-list-pane"
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-muted/20 px-3.5 py-2"
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <BugIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-semibold text-foreground text-xs">Дампы ST22</span>
          {effectiveProfile ? <SapTargetBadge profile={effectiveProfile} /> : null}
          {result?.available ? (
            <SapBadge size="sm" variant={items.length > 0 ? "warning" : "outline"}>
              {items.length}
            </SapBadge>
          ) : null}
        </div>
        <SapIconButton
          className={loading ? "[&_svg]:animate-spin" : undefined}
          disabled={loading}
          icon={RefreshCwIcon}
          label="Обновить список дампов ST22"
          onClick={() => setReloadNonce((n) => n + 1)}
          size="icon-sm"
        />
      </div>

      <form
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-border/50 border-b bg-background px-3.5 py-2"
        onSubmit={handleSubmit}
      >
        <SapInput
          aria-label="Дата дампов ST22"
          className="h-7 w-36 rounded-md font-mono text-xs sm:h-7"
          onChange={(event) => setDateInput(event.currentTarget.value)}
          type="date"
          value={dateInput}
        />
        <SapInput
          aria-label="Фильтр по программе или объекту"
          className="h-7 min-w-36 flex-1 rounded-md font-mono text-xs sm:h-7"
          onChange={(event) => setProgramInput(event.currentTarget.value)}
          placeholder="Программа / объект (напр. ZCL_ORDER)"
          value={programInput}
        />
        <SapInput
          aria-label="Фильтр по пользователю"
          className="h-7 w-36 rounded-md font-mono text-xs sm:h-7"
          onChange={(event) => setUserInput(event.currentTarget.value)}
          placeholder={
            result?.defaultUser ? `Пользователь (${result.defaultUser})` : "Пользователь"
          }
          value={userInput}
        />
        <SapButton disabled={loading} size="xs" type="submit" variant="outline">
          <SearchIcon aria-hidden className="size-3" />
          Найти
        </SapButton>
      </form>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 py-3">
        {loading && !result ? (
          <SapSkeleton className="h-3 w-48" label="Загружаем дампы ST22" />
        ) : null}

        {error ? (
          <SapAlert
            action={
              <SapButton onClick={() => setReloadNonce((n) => n + 1)} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            title="Дампы ST22"
            tone="warning"
          >
            {error}
          </SapAlert>
        ) : null}

        {unavailableMessage ? (
          <SapAlert
            action={
              <SapButton onClick={() => setReloadNonce((n) => n + 1)} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            title="ST22 недоступен"
            tone="warning"
          >
            {unavailableMessage}
          </SapAlert>
        ) : null}

        {!loading && !error && !unavailableMessage && items.length === 0 ? (
          <SapEmptyState
            compact
            description={
              appliedFilter.program
                ? `За ${formatDumpDateDisplay(appliedFilter.date)} для ${appliedFilter.program} дампов не найдено.`
                : `За ${formatDumpDateDisplay(appliedFilter.date)} дампов не найдено.`
            }
            title="Дампов ST22 нет"
          />
        ) : null}

        {items.length > 0 ? (
          <div
            className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/50"
            data-slot="sap-dumps-list"
          >
            {items.map((item) => {
              const targetLabel =
                item.objectType && item.objectName
                  ? `${item.objectType} ${item.objectName}`
                  : item.program;
              return (
                <button
                  className="flex w-full min-w-0 cursor-pointer flex-col gap-1 px-3 py-2 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-dump-id={item.id}
                  data-slot="sap-dump-row"
                  key={`${item.id}:${item.date}:${item.time}:${item.user}`}
                  onClick={() => openDumpItem(item)}
                  type="button"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <SapBadge size="sm" variant="error">
                        {item.runtimeError}
                      </SapBadge>
                      {item.exception ? (
                        <span className="truncate font-mono text-2xs text-muted-foreground">
                          {item.exception}
                        </span>
                      ) : null}
                    </div>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                      {`${formatDumpDateDisplay(item.date)} ${formatSapTimeColon(item.time)}`}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs">
                    {targetLabel ? (
                      <span className="truncate font-medium font-mono text-foreground">
                        {targetLabel}
                      </span>
                    ) : null}
                    {item.program && item.objectName && item.program !== item.objectName ? (
                      <span className="truncate font-mono text-muted-foreground">
                        {item.program}
                      </span>
                    ) : null}
                    <span className="font-mono text-muted-foreground">{item.user}</span>
                  </div>

                  {item.summary || item.title ? (
                    <p className="line-clamp-2 break-words text-2xs text-muted-foreground leading-snug">
                      {item.summary || item.title}
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
