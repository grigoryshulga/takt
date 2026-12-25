import { RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapTablePaneProps } from "../core/laneContracts";
import {
  csvText,
  definitionFields,
  describeKind,
  filterTableRows,
  formatSapLandscapeError,
  initialColumns,
  initialLimit,
  initialMode,
  keyFieldNames,
  queryFields,
  returnedFields,
  rowLimits,
  sortRows,
  structureFields,
  tooLargeHint,
  typedField,
  type SapEnvironment,
  type TableViewDocument,
} from "../core/models";
import type { SapTableQueryResult } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapEnvSwitcher,
  evaluateSapEnvAvailability,
  resolveDefaultDataEnv,
  useLandscapeEnvironments,
} from "../core/ui/SapEnvSwitcher";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import {
  SapReadProfileSwitcher,
  useAvailableReadProfiles,
} from "../core/ui/SapReadProfileSwitcher";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTableGridSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { downloadTextFile } from "../core/ui/fileActions";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import { ColumnsPopover, ColumnVisibilityPopover } from "./ColumnsPopover";
import { TableDataGrid, type TableSort } from "./TableDataGrid";
import { TableRowDrawer } from "./TableRowDrawer";
import {
  DEFAULT_STRUCTURE_COLUMNS,
  STRUCTURE_COLUMN_ITEMS,
  TableStructureGrid,
  type StructureColumnId,
} from "./TableStructureGrid";

type TableMode = "data" | "struct";

export function initialWhere(document: TableViewDocument): string {
  const direct = (document as { readonly where?: unknown }).where;
  if (typeof direct === "string") return direct;
  const nested = (document.data as { readonly where?: unknown } | undefined)?.where;
  if (typeof nested === "string") return nested;
  return "";
}

export function documentKey(document: TableViewDocument): string {
  return `${document.viewId ?? document.tableName}|${document.kind ?? ""}|${document.mode ?? ""}|${initialWhere(document)}|${document.profileId ?? ""}`;
}

export function mergeQueryResult(
  snapshot: TableViewDocument,
  result: SapTableQueryResult | TableViewDocument,
  requestedColumns: readonly string[],
): { readonly snapshot: TableViewDocument; readonly columns: readonly string[] } {
  const tooLarge = result.tooLarge === true;
  const resultTableName =
    "tableName" in result && typeof result.tableName === "string" ? result.tableName : "";
  const next: TableViewDocument = {
    ...snapshot,
    ...result,
    tableName: resultTableName || snapshot.tableName,
    ...(tooLarge ? { data: undefined } : {}),
  };
  const columns = requestedColumns.length > 0 ? requestedColumns : initialColumns(next);
  return { snapshot: next, columns };
}

function limitOptions() {
  return rowLimits.map((value) => ({ value: String(value), label: `${value} строк` }));
}

function rowCountRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  const word =
    mod100 >= 11 && mod100 <= 14
      ? "строк"
      : mod10 === 1
        ? "строка"
        : mod10 >= 2 && mod10 <= 4
          ? "строки"
          : "строк";
  return `${count} ${word}`;
}

function errorText(cause: unknown, env?: SapEnvironment | undefined): string {
  return formatSapLandscapeError(cause, env, "Не удалось загрузить таблицу SAP.");
}

function sortToggle(current: TableSort | null, column: string): TableSort {
  if (current && current.column === column) {
    return { column, direction: -current.direction };
  }
  return { column, direction: 1 };
}

export function SapTablePane(props: SapTablePaneProps) {
  const { document } = props;
  if (!document) {
    return <SapEmptyState compact title="Таблица SAP" />;
  }
  return (
    <TableSession
      key={`${props.workspaceId}:${documentKey(document)}`}
      {...props}
      document={document}
    />
  );
}

interface TableSessionProps extends SapTablePaneProps {
  readonly document: TableViewDocument;
}

function TableSession({
  workspaceId,
  workspace,
  client,
  nav,
  document,
  hideTitle = false,
}: TableSessionProps) {
  const defaultSe16Limit = useSapStore((state) => state.uiPreferences.se16RowLimit);
  const [prevDocument, setPrevDocument] = useState(document);
  const [snapshot, setSnapshot] = useState<TableViewDocument>(document);
  const [mode, setMode] = useState<TableMode>(initialMode(document));
  const [columns, setColumns] = useState<readonly string[]>(initialColumns(document));
  if (prevDocument !== document) {
    setPrevDocument(document);
    let nextSnapshot = snapshot;
    if (snapshot === prevDocument) {
      nextSnapshot = document;
    } else if (
      (snapshot.definition === undefined && document.definition !== undefined) ||
      (snapshot.data === undefined && document.data !== undefined)
    ) {
      nextSnapshot = {
        ...snapshot,
        ...(snapshot.definition === undefined && document.definition !== undefined
          ? { definition: document.definition }
          : {}),
        ...(snapshot.data === undefined && document.data !== undefined
          ? { data: document.data }
          : {}),
      };
    }
    if (nextSnapshot !== snapshot) {
      setSnapshot(nextSnapshot);
    }
    if (columns.length === 0) {
      const defaults = initialColumns(nextSnapshot);
      if (defaults.length > 0) {
        setColumns(defaults);
      }
    }
  }
  const [where, setWhere] = useState(() => initialWhere(document));
  const [limit, setLimit] = useState(() => initialLimit(document, defaultSe16Limit));
  const [selectedEnv, setSelectedEnv] = useState<SapEnvironment | null>(null);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<TableSort | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [pending, setPending] = useState(false);
  const [pendingSource, setPendingSource] = useState<"query" | "keys" | "refresh" | "retry" | null>(
    null,
  );
  const boundProfile = workspace?.profile ?? null;
  const landscapeEnvs = useLandscapeEnvironments(client, boundProfile);
  const defaultEnv = resolveDefaultDataEnv(landscapeEnvs, "se16Read");
  const targetEnv: SapEnvironment = (() => {
    if (selectedEnv === null) return defaultEnv;
    if (
      selectedEnv === "DEV_DATA" &&
      !evaluateSapEnvAvailability({
        env: "DEV_DATA",
        environments: landscapeEnvs,
        capability: "se16Read",
      }).available
    ) {
      return "DEV";
    }
    return selectedEnv;
  })();
  const tableScopeKey = `${workspaceId}\0${document.tableName}\0${targetEnv}`;
  const errorBanner = useScopedBanner(tableScopeKey);
  const error = errorBanner.value || null;
  const setError = (next: string | null, scopeKeyOverride?: string | undefined) =>
    errorBanner.set(next ?? "", scopeKeyOverride);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [structureColumns, setStructureColumns] =
    useState<readonly StructureColumnId[]>(DEFAULT_STRUCTURE_COLUMNS);
  const noticeBanner = useScopedBanner(tableScopeKey);
  const notice = noticeBanner.value;
  const setNotice = noticeBanner.set;
  const showDelayedSkeleton = useDelayedLoading(pending);
  const [readProfileId, setReadProfileId] = useState<string | null>(() => {
    const docProfileId = document.profileId?.trim();
    if (docProfileId && docProfileId !== boundProfile?.id) return docProfileId;
    return null;
  });
  const availableProfiles = useAvailableReadProfiles(client, workspaceId);
  const controller = useRef<AbortController | null>(null);
  const pendingSourceRef = useRef<"query" | "keys" | "refresh" | "retry" | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP table query when the table session unmounts
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
      pendingSourceRef.current = null;
    },
    [],
  );

  const structureOnly = snapshot.kind === "structure";
  const definition = definitionFields(snapshot);
  const fields = definition.length > 0 ? definition : returnedFields(snapshot);
  const effectiveMode: TableMode = structureOnly ? "struct" : mode;
  const rawRows = snapshot.data?.rows;
  const filteredRows = useMemo(
    () => filterTableRows(rawRows ?? [], columns, filter),
    [rawRows, columns, filter],
  );
  const sortedRows = useMemo(
    () => (sort ? sortRows(filteredRows, sort.column, sort.direction) : filteredRows),
    [filteredRows, sort],
  );

  async function runQuery(overrides?: {
    readonly columns?: readonly string[];
    readonly maxRows?: number;
    readonly where?: string;
    readonly profileId?: string | null;
    readonly targetEnv?: SapEnvironment;
    readonly source?: "query" | "keys" | "refresh" | "retry";
  }) {
    if (
      controller.current &&
      overrides?.source !== undefined &&
      overrides.source !== "query" &&
      pendingSourceRef.current === overrides.source
    ) {
      return;
    }
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const nextSource = overrides?.source ?? "query";
    pendingSourceRef.current = nextSource;
    const requestedColumns = overrides?.columns ?? columns;
    const requestedLimit = overrides?.maxRows ?? limit;
    const requestedWhere = (overrides?.where ?? where).trim();
    const effectiveProfileId =
      overrides && "profileId" in overrides ? (overrides.profileId ?? null) : readProfileId;
    const requestedEnv = overrides?.targetEnv ?? targetEnv;
    const requestedFields = queryFields(requestedColumns, keyFieldNames(snapshot));
    setPending(true);
    setPendingSource(nextSource);
    setError(null);
    setNotice("");
    try {
      const requestOptions = {
        signal: current.signal,
        timeoutMs: 120_000,
        caller: { surface: "editor" as const, contributionId: "sap-table" as const, workspaceId },
      };
      const result =
        snapshot.viewId && !effectiveProfileId && requestedEnv === "DEV"
          ? await client.request(
              "sap.view.queryTable",
              {
                viewId: snapshot.viewId,
                where: requestedWhere,
                ...(requestedFields.length > 0 ? { fields: requestedFields } : {}),
                maxRows: requestedLimit,
              },
              requestOptions,
            )
          : await client.request(
              "sap.table.data",
              {
                workspaceId,
                name: snapshot.tableName,
                where: requestedWhere,
                ...(requestedFields.length > 0 ? { fields: requestedFields } : {}),
                maxRows: requestedLimit,
                ...(effectiveProfileId ? { profileId: effectiveProfileId } : {}),
                ...(requestedEnv !== "DEV" ? { targetEnv: requestedEnv } : {}),
              },
              requestOptions,
            );
      if (current.signal.aborted) return;
      const merged = mergeQueryResult(snapshot, result, requestedColumns);
      setSnapshot(merged.snapshot);
      setColumns(merged.columns);
      setLimit(requestedLimit);
      setSelected(null);
    } catch (cause) {
      if (current.signal.aborted) return;
      setError(
        errorText(cause, requestedEnv),
        `${workspaceId}\0${document.tableName}\0${requestedEnv}`,
      );
    } finally {
      if (controller.current === current) {
        controller.current = null;
        pendingSourceRef.current = null;
        setPending(false);
        setPendingSource(null);
      }
    }
  }

  function applyRowWhereFilter(clause: string) {
    const trimmed = where.trim();
    const nextWhere = !trimmed
      ? clause
      : trimmed.toUpperCase().includes(clause.toUpperCase())
        ? trimmed
        : `${trimmed} AND ${clause}`;
    setWhere(nextWhere);
    void runQuery({ where: nextWhere });
  }

  function toggleColumn(name: string, checked: boolean) {
    const normalized = name.toUpperCase();
    let next: readonly string[];
    if (checked) {
      next = columns.includes(name) ? columns : [...columns, name];
    } else {
      if (columns.length <= 1) return;
      next = columns.filter((column) => column !== name);
    }
    setColumns(next);
    const fetched = new Set(returnedFields(snapshot).map((field) => field.fieldname.toUpperCase()));
    if (checked && !fetched.has(normalized)) void runQuery({ columns: next });
  }

  function toggleStructureColumn(id: string, checked: boolean) {
    const colId = id as StructureColumnId;
    if (colId === "fieldname") return;
    setStructureColumns((prev) =>
      checked
        ? prev.includes(colId)
          ? prev
          : [...prev, colId]
        : prev.filter((item) => item !== colId),
    );
  }

  function keysOnly() {
    if (controller.current) return;
    const keys = keyFieldNames(snapshot).slice(0, 8);
    if (keys.length === 0) {
      setNotice("У таблицы нет ключевых полей.");
      return;
    }
    setColumns(keys);
    void runQuery({ columns: keys, maxRows: 50, source: "keys" });
  }

  const exportCsvAction = useAsyncAction(async () => {
    if (effectiveMode === "struct") {
      const names = ["Поле", "Тип", "Домен", "Описание"];
      const structureRows = structureFields(snapshot, filter).map((field) => ({
        Поле: field.fieldname,
        Тип: typedField(field),
        Домен: field.domname || "",
        Описание: field.description || "",
      }));
      downloadTextFile({
        filename: `${snapshot.tableName}-structure.csv`,
        mime: "text/csv;charset=utf-8",
        text: csvText(names, structureRows),
      });
      return;
    }
    downloadTextFile({
      filename: `${snapshot.tableName}.csv`,
      mime: "text/csv;charset=utf-8",
      text: csvText(columns, sortedRows),
    });
  });

  const exportJsonAction = useAsyncAction(async () => {
    const value =
      effectiveMode === "struct"
        ? structureFields(snapshot, filter).map((field) => ({
            fieldname: field.fieldname,
            type: typedField(field),
            domain: field.domname ?? "",
            description: field.description ?? "",
          }))
        : sortedRows;
    downloadTextFile({
      filename: `${snapshot.tableName}.json`,
      mime: "application/json;charset=utf-8",
      text: `${JSON.stringify(value, null, 2)}\n`,
    });
  });

  const tableModeItems = structureOnly
    ? [{ id: "struct", label: "Структура" }]
    : [
        { id: "data", label: "Данные" },
        { id: "struct", label: "Структура" },
      ];

  const hasRows = (snapshot.data?.rows?.length ?? 0) > 0;
  const showInitialSkeleton = pending && !hasRows;
  const showRefetchSkeleton = showDelayedSkeleton && hasRows;
  const showHistoryControls = Boolean(nav.navigateHistoryBack && nav.navigateHistoryForward);

  return (
    <div
      className="@container/table-toolbar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-table-pane"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "h-auto min-h-10 flex-col items-stretch gap-0 p-0 in-data-[preview-panel-mode=inline]:mb-0 in-data-[preview-panel-mode=inline]:h-auto in-data-[preview-panel-mode=inline]:min-h-10 in-data-[preview-panel-mode=inline]:border-b-border/60",
        )}
        data-slot="sap-table-header"
        data-surface-subheader
      >
        <div className="flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-1">
          <div
            className={cn(
              "flex max-w-full min-w-0 shrink grow items-center gap-1.5 overflow-hidden",
              showHistoryControls ? "basis-40" : "basis-24",
            )}
          >
            {showHistoryControls ? (
              <>
                <SapNavigationHistoryControls
                  backLabel={nav.backHistoryLabel}
                  canBack={Boolean(nav.canNavigateBack)}
                  canForward={Boolean(nav.canNavigateForward)}
                  forwardLabel={nav.forwardHistoryLabel}
                  onBack={() => nav.navigateHistoryBack?.()}
                  onForward={() => nav.navigateHistoryForward?.()}
                />
                <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
              </>
            ) : null}
            <SapObjectIcon type={structureOnly ? "STRU" : "TABL"} />
            <span className="max-w-52 min-w-0 truncate font-semibold font-mono text-foreground text-xs">
              {hideTitle
                ? snapshot.description?.trim() ||
                  (snapshot.title && snapshot.title !== snapshot.tableName
                    ? snapshot.title
                    : snapshot.tableName)
                : snapshot.title || snapshot.tableName}
            </span>
            {snapshot.kind && snapshot.kind !== "table" && snapshot.kind !== "structure" ? (
              <SapBadge
                className="hidden @min-[720px]/table-toolbar:inline-flex"
                size="sm"
                variant="outline"
              >
                {describeKind(snapshot.kind ?? snapshot.mode)}
              </SapBadge>
            ) : null}
          </div>

          <div className="ml-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1">
            <SapEnvSwitcher
              ariaLabel="Контур чтения таблицы SE16"
              capability="se16Read"
              disabled={pending}
              environments={landscapeEnvs}
              includeDevData
              onChange={(nextEnv) => {
                setSelectedEnv(nextEnv);
                setReadProfileId(null);
                void runQuery({ targetEnv: nextEnv, profileId: null });
              }}
              value={targetEnv}
            />
            <SapReadProfileSwitcher
              boundProfile={boundProfile}
              disabled={pending}
              onChange={(nextProfileId) => {
                setReadProfileId(nextProfileId);
                void runQuery({ profileId: nextProfileId });
              }}
              profiles={availableProfiles}
              readProfileId={readProfileId}
            />
            <SapButton
              actionStatus={exportCsvAction.status}
              onClick={() => void exportCsvAction.run()}
              pending={exportCsvAction.pending}
              pendingLabel="CSV…"
              size="xs"
              successLabel="CSV"
              variant="ghost"
            >
              CSV
            </SapButton>
            <SapButton
              actionStatus={exportJsonAction.status}
              onClick={() => void exportJsonAction.run()}
              pending={exportJsonAction.pending}
              pendingLabel="JSON…"
              size="xs"
              successLabel="JSON"
              variant="ghost"
            >
              JSON
            </SapButton>
            {effectiveMode === "struct" ? null : (
              <SapIconButton
                disabled={pending}
                icon={RefreshCwIcon}
                label="Обновить выборку"
                onClick={() => void runQuery({ source: "refresh" })}
                pending={pending && pendingSource === "refresh"}
                size="icon-xs"
              />
            )}
          </div>
        </div>

        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-border/60 border-t px-2.5 py-1"
          data-slot="sap-table-tabs-row"
        >
          <SapTabs
            ariaLabel="Режим таблицы SAP"
            className="shrink-0"
            items={tableModeItems}
            onValueChange={(id) => {
              setMode(id as TableMode);
              setSelected(null);
            }}
            size="sm"
            value={effectiveMode}
          />

          <div className="ml-auto flex max-w-full min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
            {effectiveMode === "data" ? (
              <>
                <SapSearchInput
                  aria-label="Фильтр строк"
                  className="h-6 rounded-md text-xs"
                  onChange={(event) => setFilter(event.currentTarget.value)}
                  placeholder="Поиск по строкам…"
                  size="compact"
                  value={filter}
                  wrapperClassName="min-w-28 flex-1 @min-[760px]/table-toolbar:max-w-52"
                />
                <ColumnsPopover
                  columns={columns}
                  fields={fields}
                  onOpenChange={setColumnsOpen}
                  onToggle={toggleColumn}
                  open={columnsOpen}
                />
              </>
            ) : (
              <>
                <SapSearchInput
                  aria-label="Фильтр полей"
                  className="h-6 rounded-md text-xs"
                  onChange={(event) => setFilter(event.currentTarget.value)}
                  placeholder="Поиск по полям…"
                  size="compact"
                  value={filter}
                  wrapperClassName="min-w-28 flex-1 @min-[760px]/table-toolbar:max-w-56"
                />
                <ColumnVisibilityPopover
                  items={STRUCTURE_COLUMN_ITEMS}
                  onOpenChange={setColumnsOpen}
                  onToggle={toggleStructureColumn}
                  open={columnsOpen}
                  title="Колонки таблицы"
                  triggerAriaLabel={`Колонки (${structureColumns.length})`}
                  triggerLabel="Колонки"
                  visibleIds={structureColumns}
                />
              </>
            )}
          </div>
        </div>

        {effectiveMode === "data" ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-border/50 border-t px-2.5 py-1">
            <div className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-background px-2 shadow-xs/5 focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring dark:bg-input/32 @min-[520px]/table-toolbar:w-auto @min-[520px]/table-toolbar:min-w-28 @min-[520px]/table-toolbar:flex-1">
              <span
                aria-hidden
                className="sap-cap-trim shrink-0 font-medium font-mono text-3xs leading-none text-brand-accent select-none"
              >
                WHERE
              </span>
              <SapInput
                aria-label="WHERE условие"
                className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-2xs shadow-none focus-visible:ring-0 sm:h-full dark:bg-transparent"
                onChange={(event) => setWhere(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  void runQuery({ source: "query" });
                }}
                placeholder="например LGNUM = '010'"
                size="compact"
                value={where}
              />
            </div>
            <SapSelect
              ariaLabel="Лимит строк"
              className="w-24 shrink-0"
              disabled={pending}
              onValueChange={(value) => {
                const next = Number(value);
                setLimit(next);
                void runQuery({ maxRows: next });
              }}
              options={limitOptions()}
              size="compact"
              value={String(limit)}
            />
            <SapButton
              className="hidden @min-[760px]/table-toolbar:inline-flex"
              disabled={pending}
              onClick={keysOnly}
              pending={pending && pendingSource === "keys"}
              pendingLabel="Ключи…"
              size="xs"
              variant="ghost"
            >
              Только ключи
            </SapButton>
            <SapButton
              className="shrink-0"
              disabled={pending}
              onClick={() => void runQuery({ source: "query" })}
              pending={pending && pendingSource === "query"}
              pendingLabel="Выполняем…"
              size="compact"
              variant="default"
            >
              Выполнить
            </SapButton>
          </div>
        ) : null}
      </div>

      {targetEnv === "TEST" || targetEnv === "PRD" ? (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-border/50 border-b px-3 py-1 text-2xs",
            targetEnv === "PRD"
              ? "bg-[var(--sap-env-prd-surface)]/55 text-[var(--sap-env-prd-fg)]"
              : "bg-[var(--sap-env-test-surface)]/55 text-[var(--sap-env-test-fg)]",
          )}
          data-sap-env-status={targetEnv}
          data-slot="sap-table-env-status"
        >
          <span className="font-medium">{targetEnv === "PRD" ? "PRD" : "TEST"}</span>
          <span>{targetEnv === "PRD" ? "Ограниченный доступ" : "Только чтение"}</span>
          <span className="text-muted-foreground">{rowCountRu(sortedRows.length)}</span>
          {targetEnv === "TEST" &&
          !evaluateSapEnvAvailability({
            env: "PRD",
            environments: landscapeEnvs,
            capability: "se16Read",
          }).available ? (
            <span className="text-muted-foreground">SE16 в PRD отключён</span>
          ) : null}
        </div>
      ) : null}

      {tooLargeHint(snapshot) || notice || error || showInitialSkeleton || showRefetchSkeleton ? (
        <div className="flex shrink-0 flex-col gap-2 px-3 pt-2">
          {tooLargeHint(snapshot) ? (
            <SapAlert size="compact" title="Выборка ограничена" tone="warning">
              Ответ SAP слишком велик. Ограничьте список столбцов или лимит строк.
            </SapAlert>
          ) : null}

          {notice ? (
            <SapAlert
              autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
              dismissKey={noticeBanner.seq}
              onDismiss={noticeBanner.clear}
              size="compact"
              title="Внимание"
              tone="warning"
            >
              {notice}
            </SapAlert>
          ) : null}

          {error ? (
            <SapAlert
              action={
                <SapButton
                  disabled={pending}
                  onClick={() => void runQuery({ source: "retry" })}
                  pending={pending && pendingSource === "retry"}
                  pendingLabel="Повторяем…"
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              onDismiss={errorBanner.clear}
              size="compact"
              title="Не удалось загрузить таблицу"
              tone="danger"
            >
              {error}
            </SapAlert>
          ) : null}

          {showInitialSkeleton || showRefetchSkeleton ? (
            <SapTableGridSkeleton
              count={showInitialSkeleton ? 5 : 3}
              label="Загружаем выборку SAP"
            />
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {effectiveMode === "struct" ? (
          <TableStructureGrid
            filter={filter}
            snapshot={snapshot}
            visibleColumns={structureColumns}
          />
        ) : (
          <TableDataGrid
            columns={columns}
            filter={filter}
            onSelect={(row) => setSelected(selected === row ? null : row)}
            onSort={(column) => setSort((current) => sortToggle(current, column))}
            rows={sortedRows}
            selected={selected}
            snapshot={snapshot}
            sort={sort}
          />
        )}
        {selected && effectiveMode === "data" ? (
          <TableRowDrawer
            key={sortedRows.indexOf(selected)}
            onClose={() => setSelected(null)}
            onFilterWhere={applyRowWhereFilter}
            pending={pending}
            row={selected}
            snapshot={snapshot}
          />
        ) : null}
      </div>
    </div>
  );
}
