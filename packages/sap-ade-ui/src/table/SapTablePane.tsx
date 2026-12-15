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
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapEnvSwitcher,
  evaluateSapEnvAvailability,
  useLandscapeEnvironments,
} from "../core/ui/SapEnvSwitcher";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import {
  SapReadProfileSwitcher,
  useAvailableReadProfiles,
} from "../core/ui/SapReadProfileSwitcher";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { downloadTextFile } from "../core/ui/fileActions";
import { ColumnsPopover } from "./ColumnsPopover";
import { TableDataGrid, type TableSort } from "./TableDataGrid";
import { TableRowDrawer } from "./TableRowDrawer";
import { TableStructureGrid } from "./TableStructureGrid";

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
  return { snapshot: next, columns: requestedColumns };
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
  document,
  hideTitle = false,
}: TableSessionProps) {
  const defaultSe16Limit = useSapStore((state) => state.uiPreferences.se16RowLimit);
  const [snapshot, setSnapshot] = useState<TableViewDocument>(document);
  const [mode, setMode] = useState<TableMode>(initialMode(document));
  const [columns, setColumns] = useState<readonly string[]>(initialColumns(document));
  const [where, setWhere] = useState(() => initialWhere(document));
  const [limit, setLimit] = useState(() => initialLimit(document, defaultSe16Limit));
  const [targetEnv, setTargetEnv] = useState<SapEnvironment>("DEV");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<TableSort | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const boundProfile = workspace?.profile ?? null;
  const landscapeEnvs = useLandscapeEnvironments(client, boundProfile);
  const [readProfileId, setReadProfileId] = useState<string | null>(() => {
    const docProfileId = document.profileId?.trim();
    if (docProfileId && docProfileId !== boundProfile?.id) return docProfileId;
    return null;
  });
  const availableProfiles = useAvailableReadProfiles(client, workspaceId);
  const controller = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP table query when the table session unmounts
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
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
  }) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const requestedColumns = overrides?.columns ?? columns;
    const requestedLimit = overrides?.maxRows ?? limit;
    const requestedWhere = (overrides?.where ?? where).trim();
    const effectiveProfileId =
      overrides && "profileId" in overrides ? (overrides.profileId ?? null) : readProfileId;
    const requestedEnv = overrides?.targetEnv ?? targetEnv;
    const requestedFields = queryFields(requestedColumns, keyFieldNames(snapshot));
    setPending(true);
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
      setError(errorText(cause, requestedEnv));
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setPending(false);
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

  function keysOnly() {
    const keys = keyFieldNames(snapshot).slice(0, 8);
    if (keys.length === 0) {
      setNotice("У таблицы нет ключевых полей.");
      return;
    }
    setColumns(keys);
    void runQuery({ columns: keys, maxRows: 50 });
  }

  function exportCsv() {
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
  }

  function exportJson() {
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
  }

  const tableModeItems = structureOnly
    ? [{ id: "struct", label: "Структура" }]
    : [
        { id: "data", label: "Данные" },
        { id: "struct", label: "Структура" },
      ];

  return (
    <div
      className="@container/table-toolbar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-table-pane"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "justify-between gap-2 overflow-x-auto [scrollbar-width:none]",
        )}
        data-slot="sap-table-header"
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <SapObjectIcon type={structureOnly ? "STRU" : "TABL"} />
          <span className="min-w-0 truncate font-semibold font-mono text-foreground text-xs">
            {hideTitle
              ? snapshot.description?.trim() ||
                (snapshot.title && snapshot.title !== snapshot.tableName
                  ? snapshot.title
                  : snapshot.tableName)
              : snapshot.title || snapshot.tableName}
          </span>
          {snapshot.kind && snapshot.kind !== "table" && snapshot.kind !== "structure" ? (
            <SapBadge
              className="hidden @min-[640px]/table-toolbar:inline-flex"
              size="sm"
              variant="outline"
            >
              {describeKind(snapshot.kind ?? snapshot.mode)}
            </SapBadge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SapEnvSwitcher
            ariaLabel="Контур чтения таблицы SE16"
            capability="se16Read"
            disabled={pending}
            environments={landscapeEnvs}
            onChange={(nextEnv) => {
              setTargetEnv(nextEnv);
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
        </div>
      </div>

      {targetEnv !== "DEV" ? (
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
          <span>
            {targetEnv === "PRD"
              ? `PROD · Ограниченный доступ · ${rowCountRu(sortedRows.length)}`
              : `TEST · Только чтение · ${rowCountRu(sortedRows.length)}`}
          </span>
          {targetEnv === "TEST" &&
          !evaluateSapEnvAvailability({
            env: "PRD",
            environments: landscapeEnvs,
            capability: "se16Read",
          }).available ? (
            <span className="text-muted-foreground">· SE16 в PROD отключён</span>
          ) : null}
        </div>
      ) : null}

      <div
        className="flex h-auto shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 border-b border-border/50 bg-background px-3 py-1.5 @min-[600px]/table-toolbar:h-9 @min-[600px]/table-toolbar:flex-nowrap @min-[600px]/table-toolbar:py-0"
        data-slot="sap-table-query-toolbar"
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

        {effectiveMode === "data" ? (
          <>
            <div className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-background px-2 shadow-xs/5 focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring dark:bg-input/32 @min-[600px]/table-toolbar:w-auto @min-[600px]/table-toolbar:min-w-28 @min-[600px]/table-toolbar:flex-1">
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
                  void runQuery();
                }}
                placeholder="например MANDT = '100'"
                size="compact"
                value={where}
              />
            </div>
            <SapSearchInput
              aria-label="Фильтр строк"
              className="h-7 rounded-md text-xs"
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Фильтр строк…"
              size="compact"
              value={filter}
              wrapperClassName="min-w-0 flex-1 @min-[600px]/table-toolbar:hidden @min-[820px]/table-toolbar:inline-flex @min-[820px]/table-toolbar:w-32 @min-[820px]/table-toolbar:flex-none @min-[1040px]/table-toolbar:w-40 shrink-0"
            />
            <SapSelect
              ariaLabel="Лимит строк"
              className="w-24 shrink-0"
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
              className="shrink-0"
              disabled={pending}
              onClick={() => void runQuery()}
              size="compact"
              variant="default"
            >
              Выполнить
            </SapButton>
          </>
        ) : (
          <SapSearchInput
            aria-label="Фильтр полей"
            className="h-7 rounded-md text-xs"
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder="Фильтр полей…"
            size="compact"
            value={filter}
            wrapperClassName="min-w-0 flex-1"
          />
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {effectiveMode === "struct" ? null : (
            <>
              <SapButton
                className="hidden @min-[920px]/table-toolbar:inline-flex"
                onClick={keysOnly}
                size="xs"
                variant="ghost"
              >
                Только ключи
              </SapButton>
              <ColumnsPopover
                columns={columns}
                fields={fields}
                onOpenChange={setColumnsOpen}
                onToggle={toggleColumn}
                open={columnsOpen}
              />
            </>
          )}
          <SapButton onClick={exportCsv} size="xs" variant="ghost">
            CSV
          </SapButton>
          <SapButton onClick={exportJson} size="xs" variant="ghost">
            JSON
          </SapButton>
          {effectiveMode === "struct" ? null : (
            <SapIconButton
              icon={RefreshCwIcon}
              label="Обновить выборку"
              onClick={() => void runQuery()}
              size="icon-xs"
            />
          )}
        </div>
      </div>

      {tooLargeHint(snapshot) || notice || error || pending ? (
        <div className="flex shrink-0 flex-col gap-2 px-3.5 pt-2.5">
          {tooLargeHint(snapshot) ? (
            <SapAlert title="Выборка ограничена" tone="warning">
              Ответ SAP слишком велик. Ограничьте список столбцов или лимит строк.
            </SapAlert>
          ) : null}

          {notice ? (
            <SapAlert title="Внимание" tone="warning">
              {notice}
            </SapAlert>
          ) : null}

          {error ? (
            <SapAlert
              action={
                <SapButton onClick={() => void runQuery()} size="xs" variant="outline">
                  Повторить
                </SapButton>
              }
              title="Не удалось загрузить таблицу"
              tone="danger"
            >
              {error}
            </SapAlert>
          ) : null}

          {pending ? <SapSkeleton className="h-3 w-44" label="Загружаем выборку SAP" /> : null}
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {effectiveMode === "struct" ? (
          <TableStructureGrid filter={filter} snapshot={snapshot} />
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
            onClose={() => setSelected(null)}
            onFilterWhere={applyRowWhereFilter}
            row={selected}
            snapshot={snapshot}
          />
        ) : null}
      </div>
    </div>
  );
}
