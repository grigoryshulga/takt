import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { TransportAddMode, TransportDraft, TransportStatus, Workspace } from "../core/models";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTabs } from "../core/ui/SapTabs";
import type { SapTransportOptionsResult } from "../core/sapRpcTypes";
import type { SapAdeThreadIssueSummary } from "../core/wave1Contracts";
import { useWorktreeAction } from "./useWorktreeAction";

export function formatJiraTransportDescription(
  issue: Pick<SapAdeThreadIssueSummary, "displayKey" | "title"> | null | undefined,
): string {
  const displayKey = issue?.displayKey?.trim() ?? "";
  if (!displayKey) return "";
  const title = issue?.title?.trim() ?? "";
  const combined = title ? `${displayKey}: ${title}` : displayKey;
  return combined.replace(/\s+/g, " ").trim().slice(0, 60).trimEnd();
}

export interface TransportAddViewProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly initialMode?: TransportAddMode | undefined;
  readonly linkedIssue?: SapAdeThreadIssueSummary | null | undefined;
  onBound(number: string): void;
  onCreated(workspace: Workspace, number?: string | undefined): void;
  onCancel(): void;
  onRefresh(): void;
}

const modeItems = [
  { id: "list", label: "Из списка" },
  { id: "manual", label: "По номеру" },
  { id: "create", label: "Создать" },
];

export function TransportAddView({
  workspaceId,
  workspace,
  client,
  initialMode = "list",
  linkedIssue,
  onBound,
  onCreated,
  onCancel,
  onRefresh,
}: TransportAddViewProps) {
  const effectiveIssue =
    linkedIssue ??
    (workspace as Workspace & { readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined })
      .issues?.[0] ??
    null;
  const prefilledText = formatJiraTransportDescription(effectiveIssue);
  const [mode, setMode] = useState<TransportAddMode>(initialMode);
  const [status, setStatus] = useState<TransportStatus>("D");
  const [options, setOptions] = useState<SapTransportOptionsResult | null>(null);
  const [optionsPending, setOptionsPending] = useState(false);
  const [optionsError, setOptionsError] = useState("");
  const [choice, setChoice] = useState("");
  const [query, setQuery] = useState("");
  const [number, setNumber] = useState("");
  const [draft, setDraft] = useState<TransportDraft>(() => ({
    text: prefilledText,
    packageName: "",
  }));
  const userEditedTextRef = useRef(false);
  const action = useWorktreeAction(workspaceId);
  const abortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pre-fills transport description once when a linked Jira issue arrives asynchronously
  useEffect(() => {
    if (!prefilledText || userEditedTextRef.current) return;
    setDraft((current) => (current.text === "" ? { ...current, text: prefilledText } : current));
  }, [prefilledText]);

  const loadOptions = useCallback(
    async (nextStatus: TransportStatus) => {
      setStatus(nextStatus);
      setChoice("");
      setOptionsPending(true);
      setOptionsError("");
      setOptions(null);
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;
      try {
        const result = await client.request(
          "sap.transportOptions",
          { workspaceId, status: nextStatus },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setOptions(result);
      } catch (error) {
        if (controller.signal.aborted) return;
        setOptionsError(
          error instanceof Error && error.message
            ? error.message
            : "Не удалось прочитать список SAP.",
        );
      } finally {
        if (!controller.signal.aborted) setOptionsPending(false);
      }
    },
    [client, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP transport catalog for the Add Transport picker
  useEffect(() => {
    if (initialMode !== "list") return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void loadOptions("D");
    return () => abortRef.current?.abort();
  }, [initialMode, loadOptions]);

  const pickMode = (next: string) => {
    if (next !== "list" && next !== "manual" && next !== "create") return;
    setMode(next);
    action.clear();
    if (next === "list" && options === null && !optionsPending) void loadOptions(status);
  };

  const bind = (requestNumber: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const trimmed = requestNumber.trim();
      if (!trimmed) return "Укажите номер запроса.";
      const result = await client.request(
        "sap.bindTransport",
        { workspaceId, number: trimmed },
        { signal },
      );
      if (!isCurrent()) return;
      onBound(result.number || trimmed);
      return `Запрос ${result.number || trimmed} привязан.`;
    });

  const create = () =>
    action.run(async ({ isCurrent, signal }) => {
      const text = draft.text.trim();
      const packageName = draft.packageName.trim();
      if (!text) return "Укажите описание запроса.";
      if (text.length > 60) return "Описание запроса длиннее 60 символов.";
      if (packageName.length > 30) return "Имя пакета длиннее 30 символов.";
      try {
        const result = await client.request(
          "sap.createTransport",
          { workspaceId, text, packageName },
          { signal },
        );
        if (!isCurrent()) return;
        onCreated(result.workspace, result.number);
        return result.number
          ? `Запрос ${result.number} создан и привязан.`
          : "Запрос создан и привязан.";
      } finally {
        onRefresh();
      }
    });

  const available = (options?.transports ?? [])
    .filter((transport) => !workspace.transports.includes(transport.number))
    .filter((transport) => {
      const term = query.trim().toLocaleLowerCase();
      return !term || `${transport.number} ${transport.text}`.toLocaleLowerCase().includes(term);
    })
    .slice(0, 500);

  const canBind =
    mode === "manual" ? Boolean(number.trim()) : mode === "list" ? Boolean(choice) : false;
  const unresolved = Boolean(workspace.transportCreation);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-xs">Добавить запрос</span>
        <SapButton onClick={onCancel} size="xs" variant="ghost">
          Отмена
        </SapButton>
      </div>
      <SapTabs
        ariaLabel="Способ добавления запроса"
        items={modeItems.map((item) => ({
          ...item,
          ...(item.id === "create" && unresolved ? { disabled: true } : {}),
        }))}
        onValueChange={pickMode}
        size="sm"
        value={mode}
      />
      {action.error ? (
        <SapAlert onDismiss={action.clearError} title="Не удалось добавить запрос" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {action.uncertain ? (
        <SapAlert title="Требуется сверка" tone="danger">
          {action.uncertain}
        </SapAlert>
      ) : null}
      {action.notice ? (
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          dismissKey={action.noticeSeq}
          onDismiss={action.clearNotice}
          tone="success"
        >
          {action.notice}
        </SapAlert>
      ) : null}

      {mode === "create" ? (
        <div className="flex flex-col gap-2">
          <SapField label="Описание запроса">
            <SapInput
              disabled={action.busy || unresolved}
              maxLength={60}
              onChange={(event) => {
                userEditedTextRef.current = true;
                setDraft({ ...draft, text: event.currentTarget.value });
              }}
              value={draft.text}
            />
          </SapField>
          <SapField label="Пакет SAP">
            <SapInput
              disabled={action.busy || unresolved}
              maxLength={30}
              onChange={(event) => setDraft({ ...draft, packageName: event.currentTarget.value })}
              value={draft.packageName}
            />
          </SapField>
          {unresolved ? (
            <SapAlert tone="warning">Сначала завершите предыдущее создание запроса.</SapAlert>
          ) : null}
        </div>
      ) : mode === "manual" ? (
        <SapField label="Номер запроса">
          <SapInput
            className="h-7 rounded-md font-mono text-xs sm:h-7"
            disabled={action.busy}
            onChange={(event) => setNumber(event.currentTarget.value)}
            placeholder="DEVK900123"
            value={number}
          />
        </SapField>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1">
            <SapSelect
              ariaLabel="Статус запросов SAP"
              className="flex-1"
              disabled={action.busy || optionsPending}
              onValueChange={(value) => void loadOptions(value === "R" ? "R" : "D")}
              options={[
                { value: "D", label: "Изменяемые" },
                { value: "R", label: "Выпущенные" },
              ]}
              value={status}
            />
            <SapIconButton
              disabled={action.busy || optionsPending}
              icon={RefreshCwIcon}
              label="Обновить список запросов SAP"
              onClick={() => void loadOptions(status)}
              size="icon-sm"
            />
          </div>
          <SapSearchInput
            aria-label="Поиск запроса"
            className="h-7 rounded-md text-xs sm:h-7"
            disabled={action.busy}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setChoice("");
            }}
            placeholder="Номер или описание"
            value={query}
          />
          <SapSelect
            ariaLabel="Запрос SAP"
            disabled={action.busy || optionsPending || available.length === 0}
            onValueChange={setChoice}
            options={available.map((transport) => ({
              value: transport.number,
              label: transport.text ? `${transport.number} ${transport.text}` : transport.number,
            }))}
            placeholder={
              optionsPending
                ? "Читаем запросы SAP…"
                : optionsError
                  ? "Список SAP недоступен"
                  : available.length
                    ? "Выбрать запрос"
                    : "Нет доступных запросов"
            }
            value={choice}
          />
          {options?.limitReached ? (
            <p className="text-2xs text-muted-foreground">Показаны первые 500 запросов SAP.</p>
          ) : null}
          {optionsError ? (
            <SapAlert title="Список запросов SAP недоступен" tone="warning">
              {optionsError}
            </SapAlert>
          ) : null}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <SapButton
          disabled={
            action.busy || (mode === "create" ? !draft.text.trim() || unresolved : !canBind)
          }
          loading={action.busy}
          onClick={() =>
            mode === "create" ? void create() : void bind(mode === "manual" ? number : choice)
          }
          size="sm"
        >
          {mode === "create" ? "Создать" : "Привязать"}
        </SapButton>
      </div>
    </div>
  );
}
