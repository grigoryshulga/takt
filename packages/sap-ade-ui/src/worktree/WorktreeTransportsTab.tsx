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
import { objectTypeCode } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapTransportDetails } from "../core/sapRpcTypes";
import { ObjectFooterCard, type FooterObject } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import { TransportAddView } from "./TransportAddView";
import { TransportExportProgress } from "./TransportExportProgress";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import { objectKeyOf, transportStatusLabel } from "./worktreeHelpers";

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

interface SelectedObject {
  readonly number: string;
  readonly object: FooterObject;
}

type ConfirmAction =
  | { readonly kind: "unbind"; readonly number: string }
  | { readonly kind: "reset" }
  | null;

const objectPageSize = 30;
const sourceTypes = new Set([
  "CLAS",
  "INTF",
  "PROG",
  "INCL",
  "FUNC",
  "TABL",
  "VIEW",
  "STRU",
  "DDLS",
]);

export function WorktreeTransportsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeTransportsTabProps) {
  const action = useWorktreeAction(workspaceId);
  const launchers = createObjectLaunchers({ client, nav, workspaceId });
  const [expanded, setExpanded] = useState("");
  const [addMode, setAddMode] = useState<"list" | "manual" | "create" | null>(null);
  const [overrides, setOverrides] = useState<Record<string, SapTransportDetails>>({});
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const [objectPages, setObjectPages] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<SelectedObject | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  const detailsFor = (number: string): SapTransportDetails | undefined =>
    overrides[number] ?? data.transports?.find((transport) => transport.number === number);

  const reload = () => {
    void nav.refreshShellMetrics().then(() => {
      void data.refreshTransports();
    });
  };

  const refreshOne = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request("sap.transport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      setOverrides((current) => ({ ...current, [number]: result.transport }));
      return `Состав ${number} обновлён.`;
    });

  const exportTransport = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const plan = await client.request(
        "sap.prepareTransportExport",
        { workspaceId, number },
        { signal },
      );
      if (!isCurrent()) return;
      if (plan.total === 0) {
        setExportState(null);
        return `В запросе ${number} нет объектов для выгрузки.`;
      }
      setExportState({ number, total: plan.total, done: 0 });
      let report: ExportReport | undefined;
      const totals = { blocked: 0, failed: 0, present: 0, saved: 0, warnings: 0 };
      const notes: string[] = [];
      for (let index = 0; index < plan.total; index += 1) {
        if (!isCurrent()) return;
        setExportState({
          number,
          total: plan.total,
          done: index,
          ...(report ? { report } : {}),
        });
        const step = await client.request(
          "sap.exportTransportStep",
          { workspaceId, planId: plan.id, index },
          { signal },
        );
        if (!isCurrent()) return;
        if (step.report) {
          report = step.report;
        } else {
          if (step.step.status === "saved") totals.saved += 1;
          else if (step.step.status === "present") totals.present += 1;
          else if (step.step.status === "blocked") totals.blocked += 1;
          else if (step.step.status === "failed") totals.failed += 1;
          totals.warnings += step.step.warnings.length;
          const note = [step.step.message, ...step.step.warnings].filter(Boolean).join(" ");
          if (note && notes.length < 8) notes.push(`${step.step.name} · ${note}`);
          report = {
            number,
            total: step.total || plan.total,
            processed: step.done,
            saved: totals.saved,
            present: totals.present,
            blocked: totals.blocked,
            failed: totals.failed,
            unsupported: plan.unsupported,
            warnings: totals.warnings,
            notes,
          };
        }
        setExportState({
          number,
          total: step.total || plan.total,
          done: step.done,
          ...(report ? { report } : {}),
        });
      }
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshTransports();
      if (!isCurrent()) return;
      return `Выгрузка ${number} завершена.`;
    });

  const unbind = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      setConfirmAction(null);
      await client.request("sap.unbindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      reload();
      return `Запрос ${number} отвязан. Файлы остались в worktree.`;
    });

  const bindFromRecovery = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      await client.request("sap.bindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      reload();
      setAddMode(null);
      return `Запрос ${number} привязан.`;
    });

  const resetCreation = () =>
    action.run(async ({ isCurrent, signal }) => {
      setConfirmAction(null);
      await client.request("sap.resetTransportCreation", { workspaceId }, { signal });
      if (!isCurrent()) return;
      reload();
      return "Незавершённое создание запроса сброшено.";
    });

  const objectAction = (
    handler: (
      object: FooterObject,
      signal: AbortSignal | undefined,
      isCurrent: () => boolean,
    ) => Promise<string>,
  ) => {
    if (!selected) return;
    const object = selected.object;
    void action.run(({ isCurrent, signal }) => handler(object, signal, isCurrent));
  };

  const checkout = () => {
    if (!selected) return;
    const object = selected.object;
    const number = selected.number;
    void action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.checkoutClass",
        { workspaceId, type: object.type, name: object.name, transport: number },
        { signal },
      );
      if (!isCurrent()) return;
      if (result.status === "blocked") {
        return result.diffOpenError
          ? `${result.message} Не удалось открыть diff. ${result.diffOpenError}`
          : result.message;
      }
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshTransports();
      if (!isCurrent()) return;
      return result.created
        ? "Объект выгружен. Git-база зафиксирована."
        : "Объект совпадает с SAP. Git-база зафиксирована.";
    });
  };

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
        onRefresh={() => {
          void nav.refreshShellMetrics();
        }}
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
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
        {action.error ? (
          <SapAlert title="Операция не выполнена" tone="danger">
            {action.error}
          </SapAlert>
        ) : null}
        {action.uncertain ? (
          <SapAlert title="Требуется сверка" tone="danger">
            {action.uncertain}
          </SapAlert>
        ) : null}
        {action.notice ? <SapAlert tone="success">{action.notice}</SapAlert> : null}
        {data.transportsError ? (
          <SapAlert title="Не удалось прочитать запросы SAP" tone="warning">
            {data.transportsError}
          </SapAlert>
        ) : null}

        {attempt ? (
          <SapAlert title="Создание приостановлено до проверки SAP" tone="warning">
            <div className="flex flex-col gap-1.5">
              <span>
                {attempt.number
                  ? `Проверьте запрос ${attempt.number} в SAP.`
                  : `Найдите в SAP запрос с описанием «${attempt.text}». Если он появился, привяжите его по номеру.`}
              </span>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <SapButton
                  className="mr-auto"
                  disabled={action.busy}
                  onClick={() => setConfirmAction({ kind: "reset" })}
                  size="xs"
                  variant="ghost"
                >
                  Запрос не найден…
                </SapButton>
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

        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-2xs text-muted-foreground tabular-nums">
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

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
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
              title={
                workspace.transports.length ? "Запросы не найдены" : "Нет привязанных запросов"
              }
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              {numbers.map((number) => {
                const details = detailsFor(number);
                const open = expanded === number;
                const released = details?.status === "R";
                const objects = details?.objects ?? [];
                const offset = objectPages[number] ?? 0;
                const page = objects.slice(offset, offset + objectPageSize);
                return (
                  <div
                    className="min-w-0 rounded-xl border border-border/60 bg-card/40 dark:bg-card"
                    key={number}
                  >
                    <div className="flex min-w-0 items-center gap-1 p-0.5 pr-1">
                      <button
                        aria-expanded={open}
                        className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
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
                          className={`shrink-0 font-mono font-medium text-xs ${released ? "text-muted-foreground" : "text-foreground"}`}
                        >
                          {number}
                        </span>
                        {details?.text ? (
                          <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                            {details.text}
                          </span>
                        ) : (
                          <span className="min-w-0 flex-1" />
                        )}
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
                      <div className="flex flex-col gap-2 border-border/50 border-t px-2.5 py-2">
                        {details ? (
                          <>
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-2xs">
                              <dt className="text-muted-foreground">Статус</dt>
                              <dd>{transportStatusLabel(details.status)}</dd>
                              <dt className="text-muted-foreground">Задачи</dt>
                              <dd className="tabular-nums">{details.tasks?.length ?? 0}</dd>
                              <dt className="text-muted-foreground">Объекты</dt>
                              <dd className="tabular-nums">{objects.length}</dd>
                            </dl>
                            {details.tasks?.length ? (
                              <ul className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-muted/20 p-1.5">
                                {details.tasks.map((task) => (
                                  <li className="truncate text-2xs" key={task.task}>
                                    <span className="font-mono text-foreground">{task.task}</span>
                                    {task.text ? (
                                      <span className="text-muted-foreground"> · {task.text}</span>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                            {objects.length ? (
                              <div className="flex flex-col gap-0.5">
                                {page.map((object) => {
                                  const code = objectTypeCode(object.type);
                                  const key = objectKeyOf(object.type, object.name);
                                  const active =
                                    selected?.number === number &&
                                    objectKeyOf(selected.object.type, selected.object.name) === key;
                                  return (
                                    <button
                                      aria-current={active ? "true" : undefined}
                                      className={`flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors ${
                                        active
                                          ? "bg-accent text-accent-foreground"
                                          : "hover:bg-accent/60"
                                      }`}
                                      disabled={action.busy}
                                      key={key}
                                      onClick={() =>
                                        setSelected({
                                          number,
                                          object: {
                                            comparable: sourceTypes.has(
                                              objectTypeCode(object.type),
                                            ),
                                            name: object.name,
                                            type: object.type,
                                          },
                                        })
                                      }
                                      type="button"
                                    >
                                      <SapObjectIcon type={object.type} />
                                      <span className="min-w-0 flex-1 truncate font-mono text-xs">
                                        {object.name}
                                      </span>
                                      <span className="font-mono text-2xs text-muted-foreground">
                                        {code}
                                      </span>
                                      {object.task ? (
                                        <span className="font-mono text-2xs text-muted-foreground">
                                          {object.task}
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                })}
                                <SapPagination
                                  onPageChange={(nextPage) =>
                                    setObjectPages((current) => ({
                                      ...current,
                                      [number]: nextPage * objectPageSize,
                                    }))
                                  }
                                  page={Math.floor(offset / objectPageSize)}
                                  pageCount={Math.max(
                                    1,
                                    Math.ceil(objects.length / objectPageSize),
                                  )}
                                  total={objects.length}
                                />
                              </div>
                            ) : (
                              <p className="text-2xs text-muted-foreground">
                                В запросе нет объектов.
                              </p>
                            )}
                            {details.incomplete ? (
                              <SapAlert tone="warning">
                                SAP вернул неполный состав запроса.
                              </SapAlert>
                            ) : null}
                          </>
                        ) : (
                          <p className="text-2xs text-muted-foreground">
                            Состав запроса не прочитан.
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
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
                            onClick={() => setConfirmAction({ kind: "unbind", number })}
                            size="xs"
                            variant="destructive-outline"
                          >
                            <UnlinkIcon aria-hidden />
                            Отвязать запрос…
                          </SapButton>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {selected ? (
        <ObjectFooterCard
          baseline={workspace.baselines?.[objectKeyOf(selected.object.type, selected.object.name)]}
          busy={action.busy}
          object={selected.object}
          onCheckout={checkout}
          onCompare={() =>
            objectAction((object, signal, isCurrent) =>
              launchers.compare(object, selected.number, signal, isCurrent),
            )
          }
          onDefinition={() =>
            nav.openObjectDefinition({ name: selected.object.name, type: selected.object.type })
          }
          onHistory={() =>
            nav.openHistory({ name: selected.object.name, type: selected.object.type })
          }
          onInspector={(kind) =>
            objectAction((object, signal, isCurrent) =>
              launchers.inspector(object, kind, signal, isCurrent),
            )
          }
          onLocalChanges={() =>
            nav.openWorktreeTab("local", objectKeyOf(selected.object.type, selected.object.name))
          }
          onOpenLocalDiff={() =>
            objectAction((object, signal, isCurrent) =>
              launchers.localDiff(object, signal, isCurrent),
            )
          }
          onOpenSource={() =>
            objectAction((object, signal, isCurrent) => launchers.source(object, signal, isCurrent))
          }
          onSelectTransport={() => {}}
          onTable={(mode) =>
            objectAction((object, signal, isCurrent) =>
              launchers.table(object, mode, signal, isCurrent),
            )
          }
          selectedTransport={selected.number}
          transports={[selected.number]}
        />
      ) : null}

      <SapConfirmDialog
        busy={action.busy}
        confirmLabel={confirmAction?.kind === "reset" ? "Подтвердить отсутствие" : "Отвязать"}
        description={
          confirmAction?.kind === "reset"
            ? "Незавершённое создание запроса будет сброшено. Убедитесь, что запрос действительно отсутствует в SAP."
            : `Запрос ${confirmAction?.kind === "unbind" ? confirmAction.number : ""} останется в SAP. Файлы останутся в worktree.`
        }
        onConfirm={() => {
          if (confirmAction?.kind === "unbind") void unbind(confirmAction.number);
          else if (confirmAction?.kind === "reset") void resetCreation();
        }}
        onOpenChange={(next) => {
          if (!next) setConfirmAction(null);
        }}
        open={confirmAction !== null}
        title={confirmAction?.kind === "reset" ? "Запрос не найден?" : "Отвязать запрос?"}
        tone="danger"
      />
    </div>
  );
}
