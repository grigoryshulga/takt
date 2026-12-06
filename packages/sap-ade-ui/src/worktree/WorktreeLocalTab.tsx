import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileDiffIcon,
  GitBranchIcon,
  RefreshCwIcon,
  Undo2Icon,
  UploadIcon,
  WandSparklesIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapLocalChange, SapLocalListResult, SapLocalMergeResult } from "../core/sapRpcTypes";
import { LocalFormatBar } from "./LocalFormatBar";
import { LocalRollbackView } from "./LocalRollbackView";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import { WorktreePublishWizard } from "./WorktreePublishWizard";
import {
  errorText,
  localFileName,
  mergeChangeCatalogue,
  mergeSummary,
  selectedChangesOf,
} from "./worktreeHelpers";

const pageLimit = 50;

export interface WorktreeLocalTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
}

interface MergeState {
  readonly path: string;
  readonly result: SapLocalMergeResult;
}

interface LocalDiffState {
  readonly path: string;
  readonly diff: string;
}

interface ReconcileToken {
  readonly kind: "method" | "source";
  readonly token: string;
}

function matches(change: SapLocalChange, query: string): boolean {
  if (!query) return true;
  return `${change.path} ${change.objectType ?? ""} ${change.objectName ?? ""}`
    .toLocaleLowerCase()
    .includes(query);
}

export function WorktreeLocalTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeLocalTabProps) {
  const action = useWorktreeAction(workspaceId);
  const [primary, setPrimary] = useState<SapLocalListResult | null>(null);
  const [uploaded, setUploaded] = useState<SapLocalListResult | null>(null);
  const [other, setOther] = useState<SapLocalListResult | null>(null);
  const [catalogue, setCatalogue] = useState<Record<string, SapLocalChange>>({});
  const [uploadedOpen, setUploadedOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState("");
  const [merge, setMerge] = useState<MergeState | null>(null);
  const [localDiff, setLocalDiff] = useState<LocalDiffState | null>(null);
  const [formatPath, setFormatPath] = useState("");
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [publishFiles, setPublishFiles] = useState<readonly SapLocalChange[] | null>(null);
  const [reconcileTokens, setReconcileTokens] = useState<Record<string, ReconcileToken>>({});
  const setActionError = action.setError;
  const listAborts = useRef<{
    new: AbortController | null;
    uploaded: AbortController | null;
    other: AbortController | null;
  }>({ new: null, other: null, uploaded: null });

  const remember = useCallback((changes: readonly SapLocalChange[]) => {
    setCatalogue((current) => mergeChangeCatalogue(current, changes));
  }, []);

  const loadPrimary = useCallback(
    async (offset = 0) => {
      listAborts.current.new?.abort();
      const controller = new AbortController();
      listAborts.current.new = controller;
      try {
        const result = await client.request(
          "sap.local.list",
          { workspaceId, group: "new", offset, limit: pageLimit },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setPrimary(result);
        remember(result.changes);
      } catch (error) {
        if (controller.signal.aborted) return;
        setActionError(errorText(error, "Не удалось прочитать локальные файлы."));
      }
    },
    [client, remember, setActionError, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the worktree local change list from the RPC service
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void loadPrimary(0);
    return () => {
      listAborts.current.new?.abort();
      listAborts.current.uploaded?.abort();
      listAborts.current.other?.abort();
    };
  }, [loadPrimary]);

  const loadExtra = async (group: "uploaded" | "other", offset = 0) => {
    listAborts.current[group]?.abort();
    const controller = new AbortController();
    listAborts.current[group] = controller;
    try {
      const result = await client.request(
        "sap.local.list",
        { workspaceId, group, offset, limit: pageLimit },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (group === "uploaded") setUploaded(result);
      else setOther(result);
      remember(result.changes);
    } catch (error) {
      if (controller.signal.aborted) return;
      action.setError(errorText(error, "Не удалось прочитать локальные файлы."));
    }
  };

  const refreshAll = () => {
    void loadPrimary(primary?.offset ?? 0);
    if (uploadedOpen) void loadExtra("uploaded", uploaded?.offset ?? 0);
    if (otherOpen) void loadExtra("other", other?.offset ?? 0);
    void data.refreshCollisions();
    void data.refreshObjectChanges();
  };

  const selectAll = () =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.list",
        { workspaceId, group: "new", offset: 0, limit: 500 },
        { signal },
      );
      if (!isCurrent()) return;
      remember(result.changes);
      setSelected(new Set(result.changes.map((change) => change.path)));
      return result.changes.length
        ? `Выбрано файлов: ${result.changes.length}`
        : "Нет файлов, доступных к загрузке.";
    });

  const selectedChanges = selectedChangesOf(catalogue, selected);

  const mergeFile = (change: SapLocalChange) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.merge",
        { workspaceId, path: change.path },
        { signal },
      );
      if (!isCurrent()) return;
      setMerge({ path: change.path, result });
      await loadPrimary(primary?.offset ?? 0);
      return mergeSummary(result).text;
    });

  const openLocalDiff = (change: SapLocalChange) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.diff",
        { workspaceId, path: change.path },
        { signal },
      );
      if (!isCurrent()) return;
      setLocalDiff({ path: result.path, diff: result.diff });
      return "Локальный diff открыт.";
    });

  const reconcileMissing = (path: string) => {
    const known = reconcileTokens[path];
    if (!known) {
      nav.openWorktreeTab("approvals");
      return;
    }
    void action.run(async ({ isCurrent, signal }) => {
      const result =
        known.kind === "method"
          ? await client.request(
              "sap.publish.reconcile",
              { workspaceId, token: known.token },
              { signal },
            )
          : await client.request(
              "sap.source.reconcile",
              { workspaceId, token: known.token },
              { signal },
            );
      if (!isCurrent()) return;
      await loadPrimary(0);
      return result.message ?? "Незавершённая загрузка сверена с SAP и CTS.";
    });
  };

  const transports = data.transports ?? [];
  const query = filter.trim().toLocaleLowerCase();
  const newFiles = (primary?.changes ?? []).filter((change) => matches(change, query));
  const uploadedFiles = (uploaded?.changes ?? []).filter((change) => matches(change, query));
  const otherFiles = (other?.changes ?? []).filter((change) => matches(change, query));
  const visibleUploadable = newFiles.filter((change) => change.group === "new");
  const allSelected =
    visibleUploadable.length > 0 && visibleUploadable.every((change) => selected.has(change.path));
  const hasChanges =
    (primary?.newCount ?? primary?.total ?? 0) +
      (primary?.uploadedCount ?? uploaded?.total ?? 0) +
      (primary?.otherCount ?? other?.total ?? 0) >
    0;

  const toggleSelected = (change: SapLocalChange, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(change.path);
      else next.delete(change.path);
      return next;
    });
  };

  const changeRow = (change: SapLocalChange, uploadable: boolean) => {
    const open = expanded === change.path;
    return (
      <div className="border-border/50 border-b py-1 last:border-b-0" key={change.path}>
        <div className="flex min-w-0 items-center gap-1">
          {uploadable ? (
            <SapCheckbox
              checked={selected.has(change.path)}
              className="shrink-0"
              label={<span className="sr-only">{`Выбрать ${change.path}`}</span>}
              onCheckedChange={(checked) => toggleSelected(change, checked)}
            />
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <button
            aria-expanded={open}
            className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
            onClick={() => setExpanded(open ? "" : change.path)}
            type="button"
          >
            {open ? (
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate font-mono text-xs">
              {localFileName(change.path)}
            </span>
            {change.objectType && change.objectName ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                {change.objectType} {change.objectName}
              </span>
            ) : null}
            {change.status ? (
              <SapBadge size="sm" variant="outline">
                {change.status}
              </SapBadge>
            ) : null}
          </button>
        </div>
        {open ? (
          <div className="ml-5 flex flex-col gap-1.5 py-1">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-2xs">
              <dt className="text-muted-foreground">Путь</dt>
              <dd className="truncate font-mono">{change.path}</dd>
              <dt className="text-muted-foreground">SAP</dt>
              <dd className="font-mono">
                {change.objectType && change.objectName
                  ? `${change.objectType} ${change.objectName}`
                  : "Файл не связан с объектом SAP"}
              </dd>
              {change.baseTransport ? (
                <>
                  <dt className="text-muted-foreground">Запрос выгрузки</dt>
                  <dd className="font-mono">{change.baseTransport}</dd>
                </>
              ) : null}
              {change.baseSha ? (
                <>
                  <dt className="text-muted-foreground">Git-база</dt>
                  <dd className="font-mono">{change.baseSha.slice(0, 7)}</dd>
                </>
              ) : null}
            </dl>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <SapButton
                disabled={action.busy}
                onClick={() => void openLocalDiff(change)}
                size="xs"
                variant="outline"
              >
                <FileDiffIcon aria-hidden />
                Diff
              </SapButton>
              <SapButton
                disabled={action.busy}
                onClick={() => setFormatPath(change.path)}
                size="xs"
                variant="outline"
              >
                <WandSparklesIcon aria-hidden />
                Формат
              </SapButton>
              <SapButton
                disabled={action.busy || change.status === "deleted"}
                onClick={() => void mergeFile(change)}
                size="xs"
                variant="outline"
              >
                <GitBranchIcon aria-hidden />
                Слить с SAP
              </SapButton>
              {uploadable && transports.length ? (
                <SapButton
                  disabled={action.busy}
                  onClick={() => setPublishFiles([change])}
                  size="xs"
                >
                  <UploadIcon aria-hidden />
                  Загрузить…
                </SapButton>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
        {action.error ? (
          <SapAlert title="Не удалось завершить операцию" tone="danger">
            {action.error}
          </SapAlert>
        ) : null}
        {action.uncertain ? (
          <SapAlert title="Требуется сверка" tone="danger">
            {action.uncertain}
          </SapAlert>
        ) : null}
        {action.notice ? <SapAlert tone="success">{action.notice}</SapAlert> : null}
        {primary?.missing?.length ? (
          <SapAlert title="Файлы отсутствуют на диске" tone="warning">
            <div className="flex flex-col gap-1">
              {primary.missing.map((path) => (
                <div className="flex min-w-0 items-center gap-1" key={path}>
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs">{path}</span>
                  <SapButton
                    disabled={action.busy}
                    onClick={() => reconcileMissing(path)}
                    size="xs"
                    variant="outline"
                  >
                    Сверить
                  </SapButton>
                </div>
              ))}
            </div>
          </SapAlert>
        ) : null}
        {!workspace.profile.system ? (
          <SapAlert tone="warning">Проверьте профиль SAP этого worktree.</SapAlert>
        ) : null}

        {formatPath ? (
          <LocalFormatBar
            client={client}
            key={formatPath}
            onApplied={() => {
              void loadPrimary(primary?.offset ?? 0);
              void data.refreshObjectChanges();
            }}
            onClose={() => setFormatPath("")}
            path={formatPath}
            workspaceId={workspaceId}
          />
        ) : null}

        {merge ? (
          <SapCard padding="sm">
            <div className="flex min-w-0 items-center gap-1.5">
              <GitBranchIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs">
                {localFileName(merge.path)} · {mergeSummary(merge.result).text}
              </span>
              <SapButton onClick={() => setMerge(null)} size="xs" variant="ghost">
                Скрыть
              </SapButton>
            </div>
            {merge.result.merged ? (
              <pre className="mt-2 max-h-40 overflow-auto scrollbar-gutter-both rounded-md bg-code p-2 font-mono text-2xs">
                {merge.result.merged.slice(0, 4000)}
              </pre>
            ) : null}
            <p className="mt-1 text-2xs text-muted-foreground">
              Конфликтов: {merge.result.conflicts} ·{" "}
              {merge.result.unchanged ? "объединение не требуется" : "3-стороннее объединение"}
            </p>
          </SapCard>
        ) : null}

        {localDiff ? (
          <SapCard padding="sm">
            <div className="flex min-w-0 items-center gap-1.5">
              <FileDiffIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs">
                Локальный diff · {localFileName(localDiff.path)}
              </span>
              <SapButton onClick={() => setLocalDiff(null)} size="xs" variant="ghost">
                Скрыть
              </SapButton>
            </div>
            <pre className="mt-2 max-h-56 overflow-auto scrollbar-gutter-both rounded-md bg-code p-2 font-mono text-2xs">
              {localDiff.diff.slice(0, 8000)}
            </pre>
          </SapCard>
        ) : null}

        {rollbackOpen ? (
          <LocalRollbackView
            client={client}
            onApplied={() => {
              void loadPrimary(0);
              void data.refreshObjectChanges();
              void data.refreshCollisions();
            }}
            onClose={() => setRollbackOpen(false)}
            selection={selected.size ? [...selected] : "all"}
            workspaceId={workspaceId}
          />
        ) : null}

        {publishFiles ? (
          <WorktreePublishWizard
            client={client}
            files={publishFiles}
            nav={nav}
            onClose={() => setPublishFiles(null)}
            onPrepared={(info) => {
              const kind = info.kind;
              if (kind !== "method" && kind !== "source") return;
              setReconcileTokens((current) => ({
                ...current,
                [info.path]: { kind, token: info.token },
              }));
            }}
            onPublished={() => {
              void nav.refreshShellMetrics();
              void loadPrimary(primary?.offset ?? 0);
              void data.refreshObjectChanges();
            }}
            profile={workspace.profile}
            transports={transports}
            workspaceId={workspaceId}
          />
        ) : null}

        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-2xs text-muted-foreground tabular-nums">
            Новые: {primary?.newCount ?? newFiles.length} · В SAP:{" "}
            {primary?.uploadedCount ?? uploaded?.total ?? 0} · Прочие:{" "}
            {primary?.otherCount ?? other?.total ?? 0}
          </span>
          <SapIconButton
            disabled={action.busy}
            icon={RefreshCwIcon}
            label="Обновить локальные файлы"
            onClick={refreshAll}
            size="icon-sm"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          {primary === null ? (
            <SapSkeleton className="h-12" label="Читаем файлы worktree" />
          ) : (
            <div className="flex flex-col gap-2">
              <div className="rounded-xl border border-border/60 bg-card/40 px-2.5 py-2 dark:bg-card">
                <div className="flex min-w-0 items-center gap-1.5">
                  <SapCheckbox
                    checked={allSelected}
                    className="shrink-0"
                    label={<span className="sr-only">Выбрать все новые файлы</span>}
                    onCheckedChange={(checked) => {
                      if (checked) void selectAll();
                      else setSelected(new Set());
                    }}
                  />
                  <span className="min-w-0 flex-1 font-semibold text-xs">Новые</span>
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {primary.total} файлов
                  </span>
                </div>
                <div className="mt-1">
                  {newFiles.length ? (
                    newFiles.map((change) => changeRow(change, true))
                  ) : (
                    <p className="px-1 py-2 text-2xs text-muted-foreground">
                      {query ? "Файлы не найдены." : "Нет новых локальных файлов."}
                    </p>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-border/60 bg-card/40 px-2.5 py-1.5 dark:bg-card">
                <button
                  aria-expanded={uploadedOpen}
                  className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent/60"
                  onClick={() => {
                    const next = !uploadedOpen;
                    setUploadedOpen(next);
                    if (next && uploaded === null) void loadExtra("uploaded", 0);
                  }}
                  type="button"
                >
                  {uploadedOpen ? (
                    <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 font-semibold text-xs">Загруженные в SAP</span>
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {primary.uploadedCount ?? uploaded?.total ?? 0}
                  </span>
                </button>
                {uploadedOpen ? (
                  uploaded === null ? (
                    <SapSkeleton className="mt-1 h-8" label="Читаем загруженные файлы" />
                  ) : uploadedFiles.length ? (
                    <>
                      {uploadedFiles.map((change) => changeRow(change, false))}
                      <SapPagination
                        onPageChange={(page) => void loadExtra("uploaded", page * pageLimit)}
                        page={Math.floor((uploaded.offset ?? 0) / pageLimit)}
                        pageCount={Math.max(1, Math.ceil(uploaded.total / pageLimit))}
                        total={uploaded.total}
                      />
                    </>
                  ) : (
                    <p className="px-1 py-2 text-2xs text-muted-foreground">
                      Загруженных файлов нет.
                    </p>
                  )
                ) : null}
              </div>

              <div className="rounded-xl border border-border/60 bg-card/40 px-2.5 py-1.5 dark:bg-card">
                <button
                  aria-expanded={otherOpen}
                  className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent/60"
                  onClick={() => {
                    const next = !otherOpen;
                    setOtherOpen(next);
                    if (next && other === null) void loadExtra("other", 0);
                  }}
                  type="button"
                >
                  {otherOpen ? (
                    <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 font-semibold text-xs">Остальные файлы</span>
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {primary.otherCount ?? other?.total ?? 0}
                  </span>
                </button>
                {otherOpen ? (
                  other === null ? (
                    <SapSkeleton className="mt-1 h-8" label="Читаем остальные файлы" />
                  ) : otherFiles.length ? (
                    <>
                      {otherFiles.map((change) => changeRow(change, false))}
                      <SapPagination
                        onPageChange={(page) => void loadExtra("other", page * pageLimit)}
                        page={Math.floor((other.offset ?? 0) / pageLimit)}
                        pageCount={Math.max(1, Math.ceil(other.total / pageLimit))}
                        total={other.total}
                      />
                    </>
                  ) : (
                    <p className="px-1 py-2 text-2xs text-muted-foreground">
                      Остальных файлов нет.
                    </p>
                  )
                ) : null}
              </div>

              {!primary.total &&
              (primary.uploadedCount ?? 0) === 0 &&
              (primary.otherCount ?? 0) === 0 ? (
                <SapEmptyState
                  compact
                  description="Измените исходники SAP в worktree, чтобы увидеть их здесь."
                  icon={UploadIcon}
                  title="Нет локальных изменений"
                />
              ) : null}

              <SapPagination
                onPageChange={(page) => void loadPrimary(page * pageLimit)}
                page={Math.floor((primary.offset ?? 0) / pageLimit)}
                pageCount={Math.max(1, Math.ceil(primary.total / pageLimit))}
                total={primary.total}
              />
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-border/60 border-t bg-card/80 px-2.5 py-2 surface-glass">
        {action.busy ? (
          <SapSkeleton className="mr-auto h-6 w-24" label="Выполняем действие" />
        ) : null}
        <SapButton
          disabled={action.busy || !hasChanges}
          onClick={() => setRollbackOpen(true)}
          size="xs"
          variant="destructive-outline"
        >
          <Undo2Icon aria-hidden />
          Откатить…
        </SapButton>
        <SapButton
          disabled={action.busy || selectedChanges.length === 0 || transports.length === 0}
          onClick={() => setPublishFiles(selectedChanges)}
          size="xs"
        >
          <UploadIcon aria-hidden />
          {selectedChanges.length ? `К загрузке (${selectedChanges.length})` : "К загрузке"}
        </SapButton>
      </div>
    </div>
  );
}
