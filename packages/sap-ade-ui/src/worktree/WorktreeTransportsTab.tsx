import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  PackageIcon,
  PlusIcon,
  RefreshCwIcon,
  UnlinkIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { ExportReport, Workspace } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapTransportDetails } from "../core/sapRpcTypes";
import { TransportAddView } from "./TransportAddView";
import { TransportExportProgress } from "./TransportExportProgress";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import { transportStatusLabel } from "./worktreeHelpers";

export interface WorktreeTransportsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
}

interface ExportState {
  readonly number: string;
  readonly total: number;
  readonly done: number;
  readonly report?: ExportReport | undefined;
}

export function WorktreeTransportsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeTransportsTabProps) {
  const action = useWorktreeAction();
  const [expanded, setExpanded] = useState("");
  const [unbindTarget, setUnbindTarget] = useState("");
  const [addMode, setAddMode] = useState<"list" | "manual" | "create" | null>(null);
  const [confirmMissing, setConfirmMissing] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, SapTransportDetails>>({});
  const [exportState, setExportState] = useState<ExportState | null>(null);

  const detailsFor = (number: string): SapTransportDetails | undefined =>
    overrides[number] ?? data.transports?.find((transport) => transport.number === number);

  const reload = () => {
    void nav.refreshShellMetrics().then(() => {
      void data.refreshTransports();
    });
  };

  const refreshOne = (number: string) =>
    action.run(async () => {
      const result = await client.request("sap.transport", { workspaceId, number });
      setOverrides((current) => ({ ...current, [number]: result.transport }));
      return `Состав ${number} обновлён.`;
    });

  const exportTransport = (number: string) =>
    action.run(async () => {
      const plan = await client.request("sap.prepareTransportExport", {
        workspaceId,
        number,
      });
      if (plan.total === 0) {
        setExportState(null);
        return `В запросе ${number} нет объектов для выгрузки.`;
      }
      setExportState({ number, total: plan.total, done: 0 });
      let report: ExportReport | undefined;
      for (let index = 0; index < plan.total; index += 1) {
        setExportState({
          number,
          total: plan.total,
          done: index,
          ...(report ? { report } : {}),
        });
        const step = await client.request("sap.exportTransportStep", {
          workspaceId,
          planId: plan.id,
          index,
        });
        if (step.report) report = step.report;
        setExportState({
          number,
          total: step.total || plan.total,
          done: step.done,
          ...(report ? { report } : {}),
        });
      }
      await nav.refreshShellMetrics();
      await data.refreshTransports();
      return plan.total
        ? `Выгрузка ${number} завершена.`
        : `В запросе ${number} нет объектов для выгрузки.`;
    });

  const unbind = (number: string) =>
    action.run(async () => {
      setUnbindTarget("");
      await client.request("sap.unbindTransport", { workspaceId, number });
      reload();
      return `Запрос ${number} отвязан. Файлы остались в worktree.`;
    });

  const bindFromRecovery = (number: string) =>
    action.run(async () => {
      const result = await client.request("sap.bindTransport", { workspaceId, number });
      if (result.workspace) reload();
      setAddMode(null);
      return `Запрос ${number} привязан.`;
    });

  const resetCreation = () =>
    action.run(async () => {
      setConfirmMissing(false);
      await client.request("sap.resetTransportCreation", { workspaceId });
      reload();
      return "Незавершённое создание запроса сброшено.";
    });

  if (addMode) {
    return (
      <TransportAddView
        client={client}
        initialMode={addMode}
        onBound={(_workspace, number) => {
          setAddMode(null);
          setExpanded(number);
          action.setNotice(`Запрос ${number} привязан.`);
          void nav.refreshShellMetrics().then(() => {
            void data.refreshTransports();
          });
        }}
        onCancel={() => setAddMode(null)}
        onCreated={(_workspace, number) => {
          setAddMode(null);
          if (number) setExpanded(number);
          action.setNotice(
            number ? `Запрос ${number} создан и привязан.` : "Запрос создан и привязан.",
          );
          void nav.refreshShellMetrics().then(() => {
            void data.refreshTransports();
          });
        }}
        workspace={workspace}
        workspaceId={workspaceId}
      />
    );
  }

  const query = filter.trim().toLocaleLowerCase();
  const numbers = workspace.transports.filter((number) => {
    if (!query) return true;
    const details = detailsFor(number);
    return (
      number.toLocaleLowerCase().includes(query) ||
      (details?.text ?? "").toLocaleLowerCase().includes(query)
    );
  });
  const attempt = workspace.transportCreation;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      {action.error ? (
        <SapAlert title="Операция не выполнена" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {action.notice ? <SapAlert tone="success">{action.notice}</SapAlert> : null}
      {data.transportsError ? (
        <SapAlert title="Не удалось прочитать запросы SAP" tone="warning">
          {data.transportsError}
        </SapAlert>
      ) : null}

      {attempt && !addMode ? (
        <SapAlert title="Создание приостановлено до проверки SAP" tone="warning">
          <div className="flex flex-col gap-1">
            <span>
              {attempt.number
                ? `Проверьте запрос ${attempt.number} в SAP.`
                : `Найдите в SAP запрос с описанием «${attempt.text}». Если он появился, привяжите его по номеру.`}
            </span>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <SapButton
                disabled={action.busy}
                onClick={() => {
                  if (!confirmMissing) {
                    setConfirmMissing(true);
                    return;
                  }
                  void resetCreation();
                }}
                size="xs"
                variant={confirmMissing ? "outline" : "ghost"}
              >
                {confirmMissing ? "Подтвердить отсутствие" : "Запрос не найден…"}
              </SapButton>
              {confirmMissing ? (
                <SapButton onClick={() => setConfirmMissing(false)} size="xs" variant="ghost">
                  Отмена
                </SapButton>
              ) : null}
              {attempt.number ? (
                <SapButton
                  disabled={action.busy}
                  onClick={() => void bindFromRecovery(attempt.number ?? "")}
                  size="xs"
                >
                  Сверить с SAP и CTS
                </SapButton>
              ) : (
                <SapButton disabled={action.busy} onClick={() => setAddMode("manual")} size="xs">
                  Привязать найденный запрос
                </SapButton>
              )}
            </div>
          </div>
        </SapAlert>
      ) : null}

      {exportState ? (
        <TransportExportProgress
          done={exportState.done}
          number={exportState.number}
          report={exportState.report}
          total={exportState.total}
        />
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {numbers.length ? `Запросов: ${numbers.length}` : "Запросы SAP"}
        </span>
        <div className="flex items-center gap-1">
          <SapIconButton
            disabled={action.busy}
            icon={RefreshCwIcon}
            label="Обновить запросы SAP"
            onClick={reload}
            size="icon-sm"
          />
          <SapButton
            disabled={action.busy}
            onClick={() => setAddMode("list")}
            size="xs"
            variant="outline"
          >
            <PlusIcon aria-hidden />
            Добавить запрос
          </SapButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
        {data.transports === null && workspace.transports.length > 0 ? (
          <SapSkeleton className="h-12" label="Читаем запросы SAP" />
        ) : numbers.length === 0 ? (
          <SapEmptyState
            action={
              <SapButton disabled={action.busy} onClick={() => setAddMode("list")} size="sm">
                Добавить запрос
              </SapButton>
            }
            description={
              workspace.transports.length
                ? "Измените фильтр по номеру или описанию."
                : "Привяжите существующий запрос SAP или создайте новый для этого worktree."
            }
            icon={PackageIcon}
            title={workspace.transports.length ? "Запросы не найдены" : "Нет привязанных запросов"}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            {numbers.map((number) => {
              const details = detailsFor(number);
              const open = expanded === number;
              const released = details?.status === "R";
              return (
                <div className="min-w-0 rounded-lg border border-border bg-card" key={number}>
                  <div className="flex min-w-0 items-center gap-1 pr-1">
                    <button
                      aria-expanded={open}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1.5 text-left hover:bg-accent/60"
                      onClick={() => setExpanded(open ? "" : number)}
                      type="button"
                    >
                      {open ? (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                      <PackageIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span
                        className={`shrink-0 font-mono text-xs ${released ? "text-muted-foreground" : ""}`}
                      >
                        {number}
                      </span>
                      {details?.text ? (
                        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                          {details.text}
                        </span>
                      ) : null}
                      <SapBadge size="sm" variant={released ? "warning" : "success"}>
                        {details ? transportStatusLabel(details.status) : "Запрос"}
                      </SapBadge>
                    </button>
                    <SapIconButton
                      disabled={action.busy}
                      icon={RefreshCwIcon}
                      label={`Обновить состав ${number}`}
                      onClick={() => void refreshOne(number)}
                      size="icon-sm"
                    />
                  </div>

                  {open ? (
                    <div className="flex flex-col gap-2 border-border/64 border-t px-2 py-1.5">
                      {details ? (
                        <>
                          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-2xs">
                            <dt className="text-muted-foreground">Статус</dt>
                            <dd>{transportStatusLabel(details.status)}</dd>
                            <dt className="text-muted-foreground">Задачи</dt>
                            <dd>{details.tasks?.length ?? 0}</dd>
                            <dt className="text-muted-foreground">Объекты</dt>
                            <dd>{details.objects?.length ?? 0}</dd>
                          </dl>
                          {details.tasks?.length ? (
                            <ul className="flex flex-col gap-0.5">
                              {details.tasks.map((task) => (
                                <li className="truncate text-2xs" key={task.task}>
                                  <span className="font-mono">{task.task}</span>
                                  {task.text ? ` · ${task.text}` : ""}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {details.objects?.length ? (
                            <ul className="flex flex-col gap-0.5">
                              {details.objects.slice(0, 30).map((object) => (
                                <li
                                  className="truncate text-2xs"
                                  key={`${object.type}:${object.name}`}
                                >
                                  {object.type} {object.name}
                                  {object.task ? ` · ${object.task}` : ""}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-2xs text-muted-foreground">
                              В запросе нет объектов.
                            </p>
                          )}
                          {details.incomplete ? (
                            <SapAlert tone="warning">SAP вернул неполный состав запроса.</SapAlert>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-2xs text-muted-foreground">
                          Состав запроса не прочитан.
                        </p>
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        <SapButton
                          disabled={action.busy}
                          onClick={() => void exportTransport(number)}
                          size="xs"
                          variant="outline"
                        >
                          <DownloadIcon aria-hidden />
                          Выгрузить исходники
                        </SapButton>
                        <SapButton
                          disabled={action.busy}
                          onClick={() => setUnbindTarget(number)}
                          size="xs"
                          variant="destructive-outline"
                        >
                          <UnlinkIcon aria-hidden />
                          Отвязать запрос…
                        </SapButton>
                      </div>
                      {unbindTarget === number ? (
                        <SapAlert title={`Отвязать ${number}?`} tone="warning">
                          <div className="flex flex-col gap-1">
                            <span>Запрос останется в SAP. Файлы останутся в worktree.</span>
                            <div className="flex items-center justify-end gap-1">
                              <SapButton
                                onClick={() => setUnbindTarget("")}
                                size="xs"
                                variant="ghost"
                              >
                                Отмена
                              </SapButton>
                              <SapButton
                                disabled={action.busy}
                                onClick={() => void unbind(number)}
                                size="xs"
                                variant="destructive"
                              >
                                Отвязать
                              </SapButton>
                            </div>
                          </div>
                        </SapAlert>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
