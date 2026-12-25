// oxlint-disable effecttsgo/global-date -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import { BugIcon, RefreshCwIcon, SearchIcon, SendIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  formatEnvLabel,
  formatSapLandscapeError,
  type Profile,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
import { dispatchSapAgentActionViaNav } from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpListItem, SapDumpsListResult } from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { formatSapTimeColon, normalizeSapDateKey } from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapEnvSwitcher,
  evaluateSapEnvAvailability,
  resolveDefaultDataEnv,
  useLandscapeEnvironments,
} from "../core/ui/SapEnvSwitcher";
import { SapInput } from "../core/ui/SapInput";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { buildFallbackDumpMarkdown } from "./SapDumpPane";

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

export function normalizeDumpUserFilter(raw: string | null | undefined): string {
  const normalized = (raw ?? "").trim().toUpperCase();
  return normalized === "*" ? "" : normalized;
}

export function buildSapDumpRowKey(item: SapDumpListItem, index: number): string {
  const baseKey = [
    item.id,
    item.date,
    item.time,
    item.user,
    item.program,
    item.runtimeError,
    item.exception,
  ].join(":");
  return `${baseKey}#${index}`;
}

function formatDumpsEmptyDescription(filter: {
  readonly date: string;
  readonly program: string;
  readonly user: string;
}): string {
  const dateLabel = formatDumpDateDisplay(filter.date);
  if (filter.program && filter.user) {
    return `За ${dateLabel} для ${filter.program} (пользователь ${filter.user}) дампов не найдено.`;
  }
  if (filter.program) {
    return `За ${dateLabel} для ${filter.program} дампов не найдено.`;
  }
  if (filter.user) {
    return `За ${dateLabel} для пользователя ${filter.user} дампов не найдено.`;
  }
  return `За ${dateLabel} дампов не найдено.`;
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
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const fallbackProfile = profile && "environments" in profile ? (profile as Profile) : null;
  const landscapeEnvs = useLandscapeEnvironments(
    client,
    slice?.workspace?.profile ?? fallbackProfile,
  );
  const defaultEnv = resolveDefaultDataEnv(landscapeEnvs, "st22Dumps");
  const [selectedEnv, setSelectedEnv] = useState<SapEnvironment | null>(initialTargetEnv ?? null);
  const targetEnv: SapEnvironment = (() => {
    if (selectedEnv === null) return defaultEnv;
    if (
      selectedEnv === "DEV_DATA" &&
      !evaluateSapEnvAvailability({
        env: "DEV_DATA",
        environments: landscapeEnvs,
        capability: "st22Dumps",
      }).available
    ) {
      return "DEV";
    }
    return selectedEnv;
  })();
  const [sendingDumpKey, setSendingDumpKey] = useState<string | null>(null);
  const sendingDumpRef = useRef<string | null>(null);
  const [dateInput, setDateInput] = useState(() => sapDateToIso(initialDate));
  const [programInput, setProgramInput] = useState(initialProgram);
  const [userInput, setUserInput] = useState(() => normalizeDumpUserFilter(initialUser));
  const [appliedFilter, setAppliedFilter] = useState(() => ({
    date: isoDateToSap(initialDate),
    program: initialProgram.trim().toUpperCase(),
    user: normalizeDumpUserFilter(initialUser),
  }));
  const [result, setResult] = useState<SapDumpsListResult | null>(initialResult ?? null);
  const [loading, setLoading] = useState(initialResult === undefined);
  const showDelayedSkeleton = useDelayedLoading(loading);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const sendAbortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ST22 chat dispatch on unmount
  useEffect(
    () => () => {
      sendAbortRef.current?.abort();
      sendAbortRef.current = null;
      sendingDumpRef.current = null;
    },
    [],
  );

  const load = useCallback(
    async (filter: { readonly date: string; readonly program: string; readonly user: string }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError("");
      try {
        const normalizedUser = normalizeDumpUserFilter(filter.user);
        const response = await client.request(
          "sap.dumps.list",
          {
            workspaceId,
            ...(profileId ? { profileId } : {}),
            ...(targetEnv !== "DEV" ? { targetEnv } : {}),
            ...(filter.date ? { date: filter.date } : {}),
            ...(normalizedUser ? { user: normalizedUser } : {}),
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
            : formatSapLandscapeError(cause, targetEnv, "Не удалось загрузить список дампов ST22."),
        );
        setLoading(false);
      }
    },
    [client, profileId, targetEnv, workspaceId],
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
    const normalizedUser = normalizeDumpUserFilter(userInput);
    if (normalizedUser !== userInput) {
      setUserInput(normalizedUser);
    }
    const nextFilter = {
      date: isoDateToSap(dateInput),
      program: programInput.trim().toUpperCase(),
      user: normalizedUser,
    };
    setAppliedFilter(nextFilter);
    setReloadNonce((n) => n + 1);
  };

  const applyUserFilter = (rawUser: string) => {
    const normalizedUser = normalizeDumpUserFilter(rawUser);
    setUserInput(normalizedUser);
    setAppliedFilter({
      date: isoDateToSap(dateInput),
      program: programInput.trim().toUpperCase(),
      user: normalizedUser,
    });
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

  const sendDumpToChat = async (item: SapDumpListItem, dumpKey: string) => {
    if (sendingDumpRef.current !== null) return;
    sendAbortRef.current?.abort();
    const controller = new AbortController();
    sendAbortRef.current = controller;
    sendingDumpRef.current = dumpKey;
    setSendingDumpKey(dumpKey);
    try {
      let markdown = `## ST22 Dump [${formatEnvLabel(targetEnv)}]: ${item.runtimeError}${item.exception ? ` (${item.exception})` : ""}\n- Объект / программа: ${item.objectType && item.objectName ? `${item.objectType} ${item.objectName}` : item.program}\n- Пользователь: ${item.user} · ${formatDumpDateDisplay(item.date)} ${formatSapTimeColon(item.time)}${item.summary || item.title ? `\n\n${item.summary || item.title}` : ""}`;
      try {
        const detail = await client.request(
          "sap.dumps.read",
          {
            workspaceId,
            ...(profileId ? { profileId } : {}),
            ...(targetEnv !== "DEV" ? { targetEnv } : {}),
            date: item.date,
            time: item.time,
            user: item.user,
            includeSnap: true,
          },
          {
            signal: controller.signal,
            timeoutMs: 30_000,
            caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        if (detail.available) {
          markdown = detail.agentMarkdown.trim() || buildFallbackDumpMarkdown(detail);
        }
      } catch {
        if (controller.signal.aborted) return;
        // Fall back to summary markdown when detailed read is unavailable.
      }
      if (controller.signal.aborted) return;
      await dispatchSapAgentActionViaNav(
        nav,
        {
          kind: "st22_analyze",
          dump: {
            date: item.date,
            time: item.time,
            user: item.user,
            runtimeError: item.runtimeError,
            exception: item.exception,
            program: item.program,
            objectType: item.objectType,
            objectName: item.objectName,
          },
          markdown,
          environment: targetEnv === "DEV_DATA" ? "DEV" : targetEnv,
          explicit: true,
        },
        useSapStore.getState().agentDeliveryMode,
      );
    } finally {
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
        sendingDumpRef.current = null;
        setSendingDumpKey(null);
      }
    }
  };

  const items = result?.available ? result.items : [];
  const defaultUser = normalizeDumpUserFilter(result?.defaultUser);
  const isAllUsers = appliedFilter.user === "";
  const isMyUsers = Boolean(defaultUser) && appliedFilter.user === defaultUser;
  const allCount = result?.available && isAllUsers ? items.length : undefined;
  const myCount = result?.available
    ? isMyUsers
      ? items.length
      : isAllUsers && defaultUser
        ? items.filter((item) => item.user.trim().toUpperCase() === defaultUser).length
        : undefined
    : undefined;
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
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2 overflow-hidden")}
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <BugIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-semibold text-foreground text-xs">Дампы ST22</span>
          {result?.available ? (
            <SapBadge size="sm" variant={items.length > 0 ? "warning" : "outline"}>
              {items.length}
            </SapBadge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SapEnvSwitcher
            ariaLabel="Контур чтения дампов ST22"
            capability="st22Dumps"
            disabled={loading}
            environments={landscapeEnvs}
            includeDevData
            onChange={(nextEnv) => {
              setSelectedEnv(nextEnv);
              setReloadNonce((n) => n + 1);
            }}
            value={targetEnv}
          />
          <SapIconButton
            disabled={loading}
            icon={RefreshCwIcon}
            label="Обновить список дампов ST22"
            onClick={() => setReloadNonce((n) => n + 1)}
            pending={loading}
            size="icon-xs"
          />
        </div>
      </div>

      {targetEnv === "TEST" || targetEnv === "PRD" ? (
        <div
          className={cn(
            "flex shrink-0 items-center gap-2 border-border/50 border-b px-3.5 py-1.5 text-2xs",
            targetEnv === "PRD"
              ? "bg-[var(--sap-env-prd-surface)]/55 text-[var(--sap-env-prd-fg)]"
              : "bg-[var(--sap-env-test-surface)]/55 text-[var(--sap-env-test-fg)]",
          )}
          data-sap-env-status={targetEnv}
          data-slot="sap-dumps-env-status"
        >
          <span className="font-medium">{targetEnv === "PRD" ? "PRD" : "TEST"}</span>
          <span>{targetEnv === "PRD" ? "Ограниченный доступ" : "Только чтение"}</span>
          <span className="text-muted-foreground">
            {targetEnv === "PRD" ? "отправка в чат вручную" : "дампы ST22"}
          </span>
        </div>
      ) : null}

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
          className="h-7 min-w-44 flex-1 rounded-md font-mono text-xs sm:h-7"
          onChange={(event) => setProgramInput(event.currentTarget.value)}
          placeholder="Программа / объект"
          value={programInput}
        />
        <SapInput
          aria-label="Фильтр по пользователю"
          className="h-7 w-40 rounded-md font-mono text-xs sm:h-7"
          onChange={(event) => setUserInput(event.currentTarget.value)}
          placeholder="Все пользователи"
          value={userInput}
        />
        {defaultUser ? (
          <SapTabs
            ariaLabel="Быстрый фильтр по пользователю"
            dataSlot="sap-dumps-user-toggle"
            items={[
              {
                id: "all",
                label: "Все",
                badge: allCount,
                disabled: loading,
              },
              {
                id: "mine",
                label: "Мои",
                ariaLabel: `Мои (${defaultUser})`,
                tooltip: `Только мои дампы (${defaultUser})`,
                badge: myCount,
                disabled: loading,
              },
            ]}
            onValueChange={(id) => applyUserFilter(id === "mine" ? defaultUser : "")}
            selectionMode="toggle"
            size="sm"
            value={isMyUsers ? "mine" : isAllUsers ? "all" : ""}
          />
        ) : null}
        <SapButton
          disabled={loading}
          pending={loading}
          pendingLabel="Ищем…"
          size="xs"
          type="submit"
          variant="outline"
        >
          <SearchIcon aria-hidden className="size-3" />
          Найти
        </SapButton>
      </form>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 py-3">
        {(loading && !result) || (showDelayedSkeleton && Boolean(result)) ? (
          <SapInspectorTabSkeleton count={result ? 3 : 5} label="Загружаем дампы ST22" />
        ) : null}

        {error ? (
          <SapAlert
            action={
              <SapButton
                disabled={loading}
                onClick={() => setReloadNonce((n) => n + 1)}
                pending={loading}
                pendingLabel="Повторяем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            size="compact"
            title="Дампы ST22"
            tone="warning"
          >
            {error}
          </SapAlert>
        ) : null}

        {unavailableMessage ? (
          <SapAlert
            action={
              <SapButton
                disabled={loading}
                onClick={() => setReloadNonce((n) => n + 1)}
                pending={loading}
                pendingLabel="Повторяем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            size="compact"
            title="ST22 недоступен"
            tone="warning"
          >
            {unavailableMessage}
          </SapAlert>
        ) : null}

        {!loading && !error && !unavailableMessage && items.length === 0 ? (
          <SapEmptyState
            compact
            description={formatDumpsEmptyDescription(appliedFilter)}
            title="Дампов ST22 нет"
          />
        ) : null}

        {items.length > 0 ? (
          <div
            className="divide-y divide-border/50 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40"
            data-slot="sap-dumps-list"
          >
            {items.map((item, index) => {
              const dumpKey = buildSapDumpRowKey(item, index);
              const targetLabel =
                item.objectType && item.objectName
                  ? `${item.objectType} ${item.objectName}`
                  : item.program;
              return (
                <div
                  className="flex w-full min-w-0 items-start justify-between gap-2 px-3 py-2 transition-colors hover:bg-accent/50"
                  data-dump-id={item.id}
                  data-slot="sap-dump-row"
                  key={dumpKey}
                >
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                  <SapButton
                    className="mt-0.5 shrink-0"
                    data-slot="sap-dump-send-chat"
                    disabled={sendingDumpKey !== null}
                    onClick={() => void sendDumpToChat(item, dumpKey)}
                    pending={sendingDumpKey === dumpKey}
                    pendingLabel="Отправка…"
                    size="xs"
                    variant="outline"
                  >
                    <SendIcon aria-hidden className="size-3" />
                    В чат
                  </SapButton>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
