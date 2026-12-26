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
  const key = issue?.displayKey?.trim() ?? "";
  if (!key) return "";
  const title = issue?.title?.trim() ?? "";
  return (title ? `${key}: ${title}` : key).replace(/\s+/g, " ").trim().slice(0, 60).trimEnd();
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

const MODES = [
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
  const issue =
    linkedIssue ??
    (workspace as Workspace & { readonly issues?: readonly SapAdeThreadIssueSummary[] })
      .issues?.[0] ??
    null;
  const prefill = formatJiraTransportDescription(issue);
  const [mode, setMode] = useState<TransportAddMode>(initialMode);
  const [status, setStatus] = useState<TransportStatus>("D");
  const [opts, setOpts] = useState<{
    data: SapTransportOptionsResult | null;
    pending: boolean;
    error: string;
  }>({ data: null, pending: false, error: "" });
  const [choice, setChoice] = useState("");
  const [query, setQuery] = useState("");
  const [number, setNumber] = useState("");
  const [draft, setDraft] = useState<TransportDraft>(() => ({ text: prefill, packageName: "" }));
  const editedRef = useRef(false);
  const action = useWorktreeAction(workspaceId);
  const abortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pre-fills transport description once when a linked issue arrives
  useEffect(() => {
    if (prefill && !editedRef.current)
      setDraft((c) => (c.text === "" ? { ...c, text: prefill } : c));
  }, [prefill]);

  const loadOptions = useCallback(
    async (nextStatus: TransportStatus) => {
      setStatus(nextStatus);
      setChoice("");
      setOpts({ data: null, pending: true, error: "" });
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const data = await client.request(
          "sap.transportOptions",
          { workspaceId, status: nextStatus },
          { signal: ctrl.signal },
        );
        if (!ctrl.signal.aborted) setOpts({ data, pending: false, error: "" });
      } catch (e) {
        if (!ctrl.signal.aborted)
          setOpts({
            data: null,
            pending: false,
            error: e instanceof Error && e.message ? e.message : "Не удалось прочитать список SAP.",
          });
      }
    },
    [client, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads SAP transport catalog on mount
  useEffect(() => {
    let active = true;
    if (initialMode === "list")
      void Promise.resolve().then(() => {
        if (active) void loadOptions("D");
      });
    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, [initialMode, loadOptions]);

  const submit = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (mode === "create") {
        const text = draft.text.trim();
        const packageName = draft.packageName.trim();
        if (!text) return "Укажите описание запроса.";
        if (text.length > 60) return "Описание запроса длиннее 60 символов.";
        if (packageName.length > 30) return "Имя пакета длиннее 30 символов.";
        try {
          const res = await client.request(
            "sap.createTransport",
            { workspaceId, text, packageName },
            { signal },
          );
          if (!isCurrent()) return;
          onCreated(res.workspace, res.number);
          return res.number
            ? `Запрос ${res.number} создан и привязан.`
            : "Запрос создан и привязан.";
        } finally {
          onRefresh();
        }
      }
      const tr = (mode === "manual" ? number : choice).trim();
      if (!tr) return "Укажите номер запроса.";
      const res = await client.request(
        "sap.bindTransport",
        { workspaceId, number: tr },
        { signal },
      );
      if (!isCurrent()) return;
      onBound(res.number || tr);
      return `Запрос ${res.number || tr} привязан.`;
    });

  const term = query.trim().toLocaleLowerCase();
  const available = (opts.data?.transports ?? [])
    .filter(
      (t) =>
        !workspace.transports.includes(t.number) &&
        (!term || `${t.number} ${t.text}`.toLocaleLowerCase().includes(term)),
    )
    .slice(0, 500);
  const unresolved = Boolean(workspace.transportCreation);
  const canSubmit =
    mode === "create"
      ? Boolean(draft.text.trim()) && !unresolved
      : mode === "manual"
        ? Boolean(number.trim())
        : Boolean(choice);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-xs">Добавить запрос</span>
        <SapButton onClick={onCancel} size="xs" variant="ghost">
          Отмена
        </SapButton>
      </div>
      <SapTabs
        ariaLabel="Способ добавления запроса"
        items={MODES.map((m) => ({
          ...m,
          ...(m.id === "create" && unresolved ? { disabled: true } : {}),
        }))}
        onValueChange={(next) => {
          if (next !== "list" && next !== "manual" && next !== "create") return;
          setMode(next);
          action.clear();
          if (next === "list" && !opts.data && !opts.pending) void loadOptions(status);
        }}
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
              onChange={(e) => {
                editedRef.current = true;
                setDraft({ ...draft, text: e.currentTarget.value });
              }}
              value={draft.text}
            />
          </SapField>
          <SapField label="Пакет SAP">
            <SapInput
              disabled={action.busy || unresolved}
              maxLength={30}
              onChange={(e) => setDraft({ ...draft, packageName: e.currentTarget.value })}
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
            onChange={(e) => setNumber(e.currentTarget.value)}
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
              disabled={action.busy || opts.pending}
              onValueChange={(v) => void loadOptions(v === "R" ? "R" : "D")}
              options={[
                { value: "D", label: "Изменяемые" },
                { value: "R", label: "Выпущенные" },
              ]}
              value={status}
            />
            <SapIconButton
              disabled={action.busy || opts.pending}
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
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setChoice("");
            }}
            placeholder="Номер или описание"
            value={query}
          />
          <SapSelect
            ariaLabel="Запрос SAP"
            disabled={action.busy || opts.pending || available.length === 0}
            onValueChange={setChoice}
            options={available.map((t) => ({
              value: t.number,
              label: t.text ? `${t.number} ${t.text}` : t.number,
            }))}
            placeholder={
              opts.pending
                ? "Читаем запросы SAP…"
                : opts.error
                  ? "Список SAP недоступен"
                  : available.length
                    ? "Выбрать запрос"
                    : "Нет доступных запросов"
            }
            value={choice}
          />
          {opts.data?.limitReached ? (
            <p className="text-2xs text-muted-foreground">Показаны первые 500 запросов SAP.</p>
          ) : null}
          {opts.error ? (
            <SapAlert title="Список запросов SAP недоступен" tone="warning">
              {opts.error}
            </SapAlert>
          ) : null}
        </div>
      )}

      <div className="flex justify-end">
        <SapButton
          disabled={action.busy || !canSubmit}
          loading={action.busy}
          onClick={() => void submit()}
          size="sm"
        >
          {mode === "create" ? "Создать" : "Привязать"}
        </SapButton>
      </div>
    </div>
  );
}
