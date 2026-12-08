import { ChevronDownIcon, ChevronRightIcon, FileCodeIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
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
import type {
  SapLocalFileChange,
  SapLocalListResult,
  SapLocalMergeResult,
} from "../core/sapRpcTypes";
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
  parseObjectKey,
  selectedChangesOf,
} from "./worktreeHelpers";

const defaultPageSize = 50;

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

function matches(change: SapLocalFileChange, query: string): boolean {
  if (!query) return true;
  const parsed = parseObjectKey(change.object);
  return `${change.path} ${parsed?.type ?? ""} ${parsed?.name ?? ""}`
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
  const action = useWorktreeAction(workspaceId, nav.notify);
  const [list, setList] = useState<SapLocalListResult | null>(null);
  const [catalogue, setCatalogue] = useState<Record<string, SapLocalFileChange>>({});
  const [uploadedOpen, setUploadedOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [uploadedOffset, setUploadedOffset] = useState(0);
  const [otherOffset, setOtherOffset] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState("");
  const [merge, setMerge] = useState<MergeState | null>(null);
  const [formatPath, setFormatPath] = useState("");
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [publishFiles, setPublishFiles] = useState<readonly SapLocalFileChange[] | null>(null);
  const setActionError = action.setError;
  const listAbort = useRef<AbortController | null>(null);

  const remember = useCallback((changes: readonly SapLocalFileChange[]) => {
    setCatalogue((current) => mergeChangeCatalogue(current, changes));
  }, []);

  const loadList = useCallback(
    async (opts?: {
      readonly offset?: number | undefined;
      readonly showUploaded?: boolean | undefined;
      readonly showOther?: boolean | undefined;
      readonly nextUploadedOffset?: number | undefined;
      readonly nextOtherOffset?: number | undefined;
    }) => {
      listAbort.current?.abort();
      const controller = new AbortController();
      listAbort.current = controller;
      const showCommitted = opts?.showUploaded ?? uploadedOpen;
      const showOtherFiles = opts?.showOther ?? otherOpen;
      const nextCommittedOffset = opts?.nextUploadedOffset ?? uploadedOffset;
      const nextOtherFilesOffset = opts?.nextOtherOffset ?? otherOffset;
      try {
        const result = await client.request(
          "sap.local.list",
          {
            workspaceId,
            offset: opts?.offset ?? 0,
            committedOffset: showCommitted ? nextCommittedOffset : null,
            otherOffset: showOtherFiles ? nextOtherFilesOffset : null,
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setList(result);
        const allFiles = [
          ...(Array.isArray(result.files) ? result.files : []),
          ...(Array.isArray(result.committed?.files) ? result.committed.files : []),
          ...(Array.isArray(result.other?.files) ? result.other.files : []),
        ];
        remember(allFiles);
      } catch (error) {
        if (controller.signal.aborted) return;
        setActionError(errorText(error, "Не удалось прочитать локальные файлы."));
      }
    },
    [
      client,
      otherOffset,
      otherOpen,
      remember,
      setActionError,
      uploadedOffset,
      uploadedOpen,
      workspaceId,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the worktree local change list from the RPC service
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void loadList({ offset: 0 });
    return () => listAbort.current?.abort();
  }, [loadList]);

  const refreshAll = () => {
    void loadList({ offset: list?.offset ?? 0 });
    void data.refreshCollisions();
    void data.refreshObjectChanges();
  };

  const selectAll = () =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.list",
        {
          workspaceId,
          offset: list?.offset ?? 0,
          selection: "all",
          committedOffset: uploadedOpen ? uploadedOffset : null,
          otherOffset: otherOpen ? otherOffset : null,
        },
        { signal },
      );
      if (!isCurrent()) return;
      const selectable = Array.isArray(result.selectable)
        ? result.selectable
        : (Array.isArray(result.files) ? result.files : []).filter((file) => file.canPrepare);
      remember(selectable);
      setSelected(new Set(selectable.map((change) => change.path)));
      return selectable.length
        ? `Выбрано файлов: ${selectable.length}`
        : "Нет файлов, доступных к загрузке.";
    });

  const selectedChanges = selectedChangesOf(catalogue, selected);

  const mergeFile = (change: SapLocalFileChange) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.merge",
        { workspaceId, path: change.path },
        { signal },
      );
      if (!isCurrent()) return;
      setMerge({ path: change.path, result });
      await loadList({ offset: list?.offset ?? 0 });
      return mergeSummary(result).text;
    });

  const openLocalDiff = (change: SapLocalFileChange) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.diff",
        { workspaceId, path: change.path, side: change.side },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = await loadDiffSnapshotPayload(
        client,
        workspaceId,
        { path: result.path },
        { signal },
      ).catch(() => null);
      if (!isCurrent()) return;
      if (payload) nav.openDiff(payload);
      return "Локальный diff открыт.";
    });

  const transports = data.transports ?? [];
  const query = filter.trim().toLocaleLowerCase();
  const pageSize = list?.pageSize || defaultPageSize;
  const newFiles = (Array.isArray(list?.files) ? list.files : []).filter((change) =>
    matches(change, query),
  );
  const uploadedFiles = (Array.isArray(list?.committed?.files) ? list.committed.files : []).filter(
    (change) => matches(change, query),
  );
  const otherFiles = (Array.isArray(list?.other?.files) ? list.other.files : []).filter((change) =>
    matches(change, query),
  );
  const uploadedTotal = list?.committed?.total ?? 0;
  const otherTotal = list?.other?.total ?? 0;
  const visibleUploadable = newFiles.filter((change) => change.canPrepare);
  const allSelected =
    visibleUploadable.length > 0 && visibleUploadable.every((change) => selected.has(change.path));
  const hasChanges =
    (list?.hasUncommitted ?? false) || (list?.total ?? 0) + uploadedTotal + otherTotal > 0;

  const toggleSelected = (change: SapLocalFileChange, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(change.path);
      else next.delete(change.path);
      return next;
    });
  };

  const changeRow = (change: SapLocalFileChange, uploadable: boolean) => {
    const open = expanded === change.path;
    const parsed = parseObjectKey(change.object);
    const deleted = change.status === "deleted";
    return (
      <div className="border-border/50 border-b py-1 last:border-b-0" key={change.path}>
        <div className="group flex min-w-0 items-center gap-1">
          {uploadable && change.canPrepare ? (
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
            className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
            onClick={() => setExpanded(open ? "" : change.path)}
            onDoubleClick={() => {
              if (!deleted) nav.openLocalFile(change.path);
            }}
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
            {parsed ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                {parsed.type} {parsed.name}
              </span>
            ) : null}
            {change.status ? (
              <SapBadge size="sm" variant="outline">
                {change.status}
              </SapBadge>
            ) : null}
          </button>
          {!deleted ? (
            <SapIconButton
              className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              disabled={action.busy}
              icon={FileCodeIcon}
              label={`Открыть ${localFileName(change.path)}`}
              onClick={() => nav.openLocalFile(change.path)}
              size="icon-sm"
            />
          ) : null}
        </div>
        {open ? (
          <div className="ml-5 flex flex-col gap-1.5 py-1">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-2xs">
              <dt className="text-muted-foreground">Путь</dt>
              <dd className="truncate font-mono">{change.path}</dd>
              <dt className="text-muted-foreground">SAP</dt>
              <dd className="font-mono">
                {parsed ? `${parsed.type} ${parsed.name}` : "Файл не связан с объектом SAP"}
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
                Diff
              </SapButton>
              <SapButton
                disabled={action.busy}
                onClick={() => setFormatPath(change.path)}
                size="xs"
                variant="outline"
              >
                Формат
              </SapButton>
              <SapButton
                disabled={action.busy || change.status === "deleted"}
                onClick={() => void mergeFile(change)}
                size="xs"
                variant="outline"
              >
                Слить с SAP
              </SapButton>
              {uploadable && change.canPrepare && transports.length ? (
                <SapButton
                  disabled={action.busy}
                  onClick={() => setPublishFiles([change])}
                  size="xs"
                >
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
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-3.5 py-3">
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
        {!workspace.profile.system ? (
          <SapAlert tone="warning">Проверьте профиль SAP этого worktree.</SapAlert>
        ) : null}

        {formatPath ? (
          <LocalFormatBar
            client={client}
            key={formatPath}
            onApplied={() => {
              void loadList({ offset: list?.offset ?? 0 });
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
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {localFileName(merge.path)} · {mergeSummary(merge.result).text}
              </span>
              <SapButton onClick={() => setMerge(null)} size="xs" variant="ghost">
                Скрыть
              </SapButton>
            </div>
            {merge.result.conflicts > 0 ? (
              <p className="mt-1 text-2xs text-warning-foreground tabular-nums">
                Конфликтов: {merge.result.conflicts}
              </p>
            ) : null}
          </SapCard>
        ) : null}

        {rollbackOpen ? (
          <LocalRollbackView
            client={client}
            onApplied={() => {
              void loadList({ offset: 0 });
              void data.refreshObjectChanges();
              void data.refreshCollisions();
            }}
            onClose={() => setRollbackOpen(false)}
            workspaceId={workspaceId}
          />
        ) : null}

        {publishFiles ? (
          <WorktreePublishWizard
            client={client}
            files={publishFiles}
            nav={nav}
            onClose={() => setPublishFiles(null)}
            onPublished={() => {
              void nav.refreshShellMetrics();
              void loadList({ offset: list?.offset ?? 0 });
              void data.refreshObjectChanges();
            }}
            profile={workspace.profile}
            transports={transports}
            workspaceId={workspaceId}
          />
        ) : null}

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {action.busy ? <SapSkeleton className="h-6 w-24" label="Выполняем действие" /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <SapButton
              disabled={action.busy || !hasChanges}
              onClick={() => setRollbackOpen(true)}
              size="xs"
              variant="destructive-outline"
            >
              Откатить…
            </SapButton>
            <SapButton
              disabled={action.busy || selectedChanges.length === 0 || transports.length === 0}
              onClick={() => setPublishFiles(selectedChanges)}
              size="xs"
            >
              {selectedChanges.length ? `К загрузке (${selectedChanges.length})` : "К загрузке"}
            </SapButton>
            <SapIconButton
              disabled={action.busy}
              icon={RefreshCwIcon}
              label="Обновить локальные файлы"
              onClick={refreshAll}
              size="icon-sm"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          {list === null ? (
            <SapSkeleton className="h-12" label="Читаем файлы worktree" />
          ) : !list.total && uploadedTotal === 0 && otherTotal === 0 ? (
            <SapEmptyState compact title="Изменений нет" />
          ) : (
            <div className="flex flex-col gap-2">
              {list.total > 0 ? (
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
                    <span className="min-w-0 flex-1 font-medium text-xs">Новые</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {list.total}
                    </span>
                  </div>
                  <div className="mt-1">
                    {newFiles.length ? (
                      newFiles.map((change) => changeRow(change, true))
                    ) : (
                      <p className="px-1 py-1.5 text-2xs text-muted-foreground">
                        Ничего не найдено
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {uploadedTotal > 0 ? (
                <div className="rounded-xl border border-border/60 bg-card/40 px-2.5 py-1.5 dark:bg-card">
                  <button
                    aria-expanded={uploadedOpen}
                    className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent/60"
                    onClick={() => {
                      const next = !uploadedOpen;
                      setUploadedOpen(next);
                      if (next)
                        void loadList({
                          offset: list.offset,
                          showUploaded: true,
                          nextUploadedOffset: 0,
                        });
                    }}
                    type="button"
                  >
                    {uploadedOpen ? (
                      <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 font-medium text-xs">Загруженные в SAP</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {uploadedTotal}
                    </span>
                  </button>
                  {uploadedOpen ? (
                    uploadedFiles.length ? (
                      <>
                        {uploadedFiles.map((change) => changeRow(change, false))}
                        <SapPagination
                          onPageChange={(page) => {
                            const nextOffset = page * (list.committed?.pageSize || pageSize);
                            setUploadedOffset(nextOffset);
                            void loadList({
                              offset: list.offset,
                              showUploaded: true,
                              nextUploadedOffset: nextOffset,
                            });
                          }}
                          page={Math.floor(
                            (list.committed?.offset ?? 0) / (list.committed?.pageSize || pageSize),
                          )}
                          pageCount={Math.max(
                            1,
                            Math.ceil(uploadedTotal / (list.committed?.pageSize || pageSize)),
                          )}
                          total={uploadedTotal}
                        />
                      </>
                    ) : (
                      <p className="px-1 py-1.5 text-2xs text-muted-foreground">
                        Ничего не найдено
                      </p>
                    )
                  ) : null}
                </div>
              ) : null}

              {otherTotal > 0 ? (
                <div className="rounded-xl border border-border/60 bg-card/40 px-2.5 py-1.5 dark:bg-card">
                  <button
                    aria-expanded={otherOpen}
                    className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-accent/60"
                    onClick={() => {
                      const next = !otherOpen;
                      setOtherOpen(next);
                      if (next)
                        void loadList({ offset: list.offset, showOther: true, nextOtherOffset: 0 });
                    }}
                    type="button"
                  >
                    {otherOpen ? (
                      <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 font-medium text-xs">Остальные файлы</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {otherTotal}
                    </span>
                  </button>
                  {otherOpen ? (
                    otherFiles.length ? (
                      <>
                        {otherFiles.map((change) => changeRow(change, false))}
                        <SapPagination
                          onPageChange={(page) => {
                            const nextOffset = page * (list.other?.pageSize || pageSize);
                            setOtherOffset(nextOffset);
                            void loadList({
                              offset: list.offset,
                              showOther: true,
                              nextOtherOffset: nextOffset,
                            });
                          }}
                          page={Math.floor(
                            (list.other?.offset ?? 0) / (list.other?.pageSize || pageSize),
                          )}
                          pageCount={Math.max(
                            1,
                            Math.ceil(otherTotal / (list.other?.pageSize || pageSize)),
                          )}
                          total={otherTotal}
                        />
                      </>
                    ) : (
                      <p className="px-1 py-1.5 text-2xs text-muted-foreground">
                        Ничего не найдено
                      </p>
                    )
                  ) : null}
                </div>
              ) : null}

              <SapPagination
                onPageChange={(page) => void loadList({ offset: page * pageSize })}
                page={Math.floor((list.offset ?? 0) / pageSize)}
                pageCount={Math.max(1, Math.ceil(list.total / pageSize))}
                total={list.total}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
