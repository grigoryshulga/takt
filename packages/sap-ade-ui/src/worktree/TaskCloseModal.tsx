import { CopyIcon, DownloadIcon, FileTextIcon, RefreshCwIcon, SendIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { TargetProfile, Workspace } from "../core/models";
import { relativeTimeRu } from "../core/models";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapModal } from "../core/ui/SapModal";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { copyToClipboard, downloadMarkdownFile } from "../core/ui/fileActions";
import type {
  SapTaskCloseGetResult,
  SapTaskCloseOutcome,
  SapTaskClosePreview,
  SapTaskCloseReceipt,
} from "../core/sapRpcTypes";
import type {
  SapAdeThreadIssueSummary,
  SapTaskClosePostToJiraParams,
  SapTaskClosePostToJiraResult,
} from "../core/wave1Contracts";
import { errorText } from "./worktreeHelpers";

interface RawSapClientRequest {
  (
    method: string,
    params: unknown,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<unknown>;
}

export function resolveFallbackJiraKey(sources: {
  readonly suggestedJiraKey?: string | null | undefined;
  readonly linkedIssues?: readonly SapAdeThreadIssueSummary[] | undefined;
  readonly previewIssues?: readonly SapAdeThreadIssueSummary[] | undefined;
  readonly storeIssues?: readonly SapAdeThreadIssueSummary[] | undefined;
}): string {
  const candidates = [
    sources.suggestedJiraKey,
    sources.linkedIssues?.[0]?.displayKey,
    sources.previewIssues?.[0]?.displayKey,
    sources.storeIssues?.[0]?.displayKey,
  ];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export async function postTaskCloseToJira(
  client: SapApiClient,
  params: SapTaskClosePostToJiraParams,
  options?: { readonly signal?: AbortSignal | undefined },
): Promise<SapTaskClosePostToJiraResult> {
  const rawRequest = client.request as unknown as RawSapClientRequest;
  const response = await rawRequest("sap.taskClose.postToJira", params, options);
  return response as SapTaskClosePostToJiraResult;
}

const outcomeLabels: Readonly<Record<string, string>> = {
  active: "Активен",
  draft: "Черновик SAP",
  "draft-reset": "Черновик сброшен",
  failed: "Ошибка",
  skipped: "Пропущен",
};

const pageSize = 10;

export interface TaskCloseModalProps {
  readonly open: boolean;
  readonly mode: "close" | "history";
  readonly workspaceId: string;
  readonly profile?: TargetProfile | undefined;
  readonly linkedIssues?: readonly SapAdeThreadIssueSummary[] | undefined;
  readonly client: SapApiClient;
  onClose(): void;
}

export function TaskCloseModal({
  open,
  mode,
  workspaceId,
  profile,
  linkedIssues,
  client,
  onClose,
}: TaskCloseModalProps) {
  const storeWorkspace = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.workspace ?? null,
  );
  const storeIssues = (
    storeWorkspace as
      | (Workspace & { readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined })
      | null
  )?.issues;
  const [preview, setPreview] = useState<SapTaskClosePreview | null>(null);
  const [document, setDocument] = useState<SapTaskCloseGetResult | null>(null);
  const [receipts, setReceipts] = useState<readonly SapTaskCloseReceipt[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [jiraKey, setJiraKey] = useState("");
  const [allowDrafts, setAllowDrafts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [postingJira, setPostingJira] = useState(false);
  const [jiraPosted, setJiraPosted] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  const prepare = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    setPreview(null);
    setJiraPosted(null);
    try {
      const result = await client.request(
        "sap.taskClose.prepare",
        { workspaceId, allowDrafts },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setPreview(result);
      setDocument(null);
      const previewIssues = (
        result as SapTaskClosePreview & {
          readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined;
        }
      ).issues;
      const fallbackJiraKey = resolveFallbackJiraKey({
        suggestedJiraKey: result.suggestedJiraKey,
        linkedIssues,
        previewIssues,
        storeIssues,
      });
      setJiraKey((current) => current || fallbackJiraKey);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorText(cause, "Не удалось подготовить итог SAP-задачи."));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [allowDrafts, client, linkedIssues, storeIssues, workspaceId]);

  const loadHistory = useCallback(
    async (nextOffset: number) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setBusy(true);
      setError("");
      try {
        const result = await client.request(
          "sap.taskClose.list",
          { workspaceId, offset: nextOffset, limit: pageSize },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setReceipts(result.receipts);
        setTotal(result.total);
        setOffset(nextOffset);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(errorText(cause, "Не удалось прочитать итоги SAP-задач."));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [client, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepares the task close preview from verified SAP write outcomes
  useEffect(() => {
    if (!open || mode !== "close") return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void prepare();
    return () => controllerRef.current?.abort();
  }, [mode, open, prepare]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the historical SAP task receipts from the RPC service
  useEffect(() => {
    if (!open || mode !== "history") return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void loadHistory(0);
    return () => controllerRef.current?.abort();
  }, [loadHistory, mode, open]);

  const confirm = async () => {
    if (!preview) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    setJiraPosted(null);
    try {
      const result = await client.request(
        "sap.taskClose.confirm",
        {
          workspaceId,
          token: preview.token,
          ...(jiraKey.trim() ? { jiraKey: jiraKey.trim() } : {}),
          allowDrafts,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setDocument({ receipt: result.receipt, markdown: result.markdown });
      setPreview(null);
      setNotice("Итог SAP-задачи сохранён.");
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorText(cause, "Не удалось сохранить итог SAP-задачи."));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const openReceipt = async (receipt: SapTaskCloseReceipt) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    setJiraPosted(null);
    try {
      const result = await client.request(
        "sap.taskClose.get",
        { workspaceId, id: receipt.id },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setDocument(result);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorText(cause, "Не удалось открыть итог SAP-задачи."));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const targetJiraKey = resolveFallbackJiraKey({
    suggestedJiraKey: document?.receipt.jiraKey || jiraKey,
    linkedIssues,
    previewIssues: (
      preview as
        | (SapTaskClosePreview & {
            readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined;
          })
        | null
    )?.issues,
    storeIssues,
  });

  const postToJira = async () => {
    if (!document?.markdown || !targetJiraKey || postingJira) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setPostingJira(true);
    setError("");
    setNotice("");
    try {
      await postTaskCloseToJira(
        client,
        {
          workspaceId,
          jiraKey: targetJiraKey,
          markdown: document.markdown,
          confirmed: true,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setJiraPosted(targetJiraKey);
      setNotice(`Итог отправлен в Jira (${targetJiraKey}).`);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorText(cause, "Не удалось отправить итог в Jira."));
    } finally {
      if (!controller.signal.aborted) setPostingJira(false);
    }
  };

  const copy = async () => {
    if (!document?.markdown) return;
    const copied = await copyToClipboard(document.markdown);
    setNotice(copied ? "Markdown скопирован." : "Не удалось скопировать Markdown.");
  };

  const download = () => {
    if (!document?.markdown) return;
    const key = document.receipt.jiraKey ?? document.receipt.id.slice(0, 12);
    const saved = downloadMarkdownFile(`sap-${key}.md`, document.markdown);
    setNotice(saved ? "Файл сохранён." : "Не удалось сохранить файл.");
  };

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const outcomes: readonly SapTaskCloseOutcome[] =
    document?.receipt.outcomes ?? preview?.outcomes ?? [];

  return (
    <SapModal
      badge={profile ? <SapTargetBadge profile={profile} /> : undefined}
      footer={
        <>
          <SapButton onClick={onClose} size="sm" variant="ghost">
            Закрыть
          </SapButton>
          {mode === "close" && !document ? (
            <SapButton
              disabled={busy || !preview || !preview.token || preview.blockers.length > 0}
              onClick={() => void confirm()}
              size="sm"
            >
              Сохранить итог
            </SapButton>
          ) : null}
        </>
      }
      maxWidth="lg"
      onOpenChange={(next) => {
        if (!next) {
          setJiraPosted(null);
          onClose();
        }
      }}
      open={open}
      subtitle={
        mode === "history"
          ? "Сохранённые итоги SAP-задач"
          : "Проверенные результаты записи в SAP и CTS"
      }
      title={mode === "history" ? "Итоги SAP-задач" : "Закрыть SAP-задачу"}
    >
      <div className="flex flex-col gap-2">
        {error ? (
          <SapAlert title="Проверьте результат" tone="danger">
            {error}
          </SapAlert>
        ) : null}
        {notice ? <SapAlert tone="success">{notice}</SapAlert> : null}
        {busy ? <SapSkeleton className="h-8" label="Выполняем проверку" /> : null}

        {document ? (
          <>
            <SapAlert title="Итог сохранён" tone="success">
              {mode === "close"
                ? "SAP-worktree можно удалить через меню проекта. Итог останется в истории."
                : `Сохранено · ${relativeTimeRu(Date.parse(document.receipt.createdAt))}`}
            </SapAlert>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs">
              <dt className="text-muted-foreground">Записей</dt>
              <dd>{outcomes.length}</dd>
              {document.receipt.jiraKey ? (
                <>
                  <dt className="text-muted-foreground">Jira</dt>
                  <dd className="font-mono">{document.receipt.jiraKey}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">Создан</dt>
              <dd>{relativeTimeRu(Date.parse(document.receipt.createdAt))}</dd>
            </dl>
            <div className="flex flex-wrap items-center gap-1">
              <SapButton onClick={() => void copy()} size="xs" variant="outline">
                <CopyIcon aria-hidden />
                Копировать Markdown
              </SapButton>
              <SapButton onClick={download} size="xs" variant="outline">
                <DownloadIcon aria-hidden />
                Сохранить .md
              </SapButton>
              {document.markdown && targetJiraKey ? (
                <SapButton
                  disabled={postingJira || busy || jiraPosted === targetJiraKey}
                  loading={postingJira}
                  onClick={() => void postToJira()}
                  size="xs"
                  variant="default"
                >
                  <SendIcon aria-hidden />
                  {jiraPosted === targetJiraKey
                    ? "Отправлено в Jira"
                    : `Отправить итог в Jira (${targetJiraKey})`}
                </SapButton>
              ) : null}
              {mode === "history" ? (
                <SapButton
                  onClick={() => {
                    setJiraPosted(null);
                    setDocument(null);
                  }}
                  size="xs"
                  variant="ghost"
                >
                  К истории
                </SapButton>
              ) : null}
            </div>
            <pre className="max-h-[50dvh] overflow-auto scrollbar-gutter-both rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs">
              {document.markdown ?? "Markdown недоступен."}
            </pre>
          </>
        ) : mode === "close" ? (
          <>
            {preview ? (
              <>
                <ul className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card/40">
                  {outcomes.map((outcome) => (
                    <li
                      className="flex min-w-0 flex-col px-2.5 py-1.5"
                      key={`${outcome.objectType}:${outcome.objectName}`}
                    >
                      <span className="truncate font-mono text-xs">
                        {outcome.objectType} {outcome.objectName}
                      </span>
                      <span className="text-2xs text-muted-foreground">
                        {outcomeLabels[outcome.state] ?? outcome.state}
                        {outcome.message ? ` · ${outcome.message}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                {preview.blockers.map((blocker) => (
                  <SapAlert key={blocker} tone="warning">
                    {blocker}
                  </SapAlert>
                ))}
                {preview.dirtyPaths.length ? (
                  <SapAlert
                    title={`Незафиксированные изменения (${preview.dirtyPaths.length})`}
                    tone="warning"
                  >
                    <ul className="flex flex-col gap-0.5">
                      {preview.dirtyPaths.slice(0, 15).map((path) => (
                        <li className="truncate font-mono text-2xs" key={path}>
                          {path}
                        </li>
                      ))}
                    </ul>
                  </SapAlert>
                ) : null}
                <SapCheckbox
                  checked={allowDrafts}
                  description="Записи с черновиком SAP попадут в итог задачи"
                  disabled={busy}
                  label="Проверенные черновики: согласованный итог задачи"
                  onCheckedChange={setAllowDrafts}
                />
                <SapField label="Ключ Jira (необязательно)">
                  <SapInput
                    disabled={busy}
                    maxLength={40}
                    onChange={(event) => setJiraKey(event.currentTarget.value)}
                    value={jiraKey}
                  />
                </SapField>
                <div className="flex justify-end">
                  <SapButton
                    disabled={busy}
                    onClick={() => void prepare()}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden />
                    Проверить снова
                  </SapButton>
                </div>
              </>
            ) : (
              <SapSkeleton className="h-16" label="Проверяем итог SAP-задачи" />
            )}
          </>
        ) : (
          <>
            {receipts.length ? (
              <ul className="flex flex-col gap-0.5">
                {receipts.map((receipt) => (
                  <li key={receipt.id}>
                    <button
                      className="flex min-h-7 w-full min-w-0 cursor-pointer flex-col rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
                      onClick={() => void openReceipt(receipt)}
                      type="button"
                    >
                      <span className="truncate font-mono font-medium text-xs">
                        {receipt.jiraKey ?? receipt.workspaceId}
                      </span>
                      <span className="text-2xs text-muted-foreground tabular-nums">
                        {receipt.outcomes.length} записей ·{" "}
                        {relativeTimeRu(Date.parse(receipt.createdAt))}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : busy ? (
              <SapSkeleton className="h-10" label="Загружаем итоги SAP-задач" />
            ) : (
              <SapEmptyState compact icon={FileTextIcon} title="Сохранённых итогов пока нет" />
            )}
            <SapPagination
              onPageChange={(page) => void loadHistory(page * pageSize)}
              page={Math.floor(offset / pageSize)}
              pageCount={pageCount}
              total={total}
            />
          </>
        )}
      </div>
    </SapModal>
  );
}
