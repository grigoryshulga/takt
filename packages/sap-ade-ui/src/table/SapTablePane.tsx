import {
  BracesIcon,
  DatabaseIcon,
  DownloadIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  TableIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapTablePaneProps } from "../core/laneContracts";
import {
  csvText,
  definitionFields,
  describeKind,
  filterTableRows,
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
  type TableViewDocument,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { downloadTextFile } from "../core/ui/fileActions";
import { ColumnsPopover } from "./ColumnsPopover";
import { TableDataGrid, type TableSort } from "./TableDataGrid";
import { TableRowDrawer } from "./TableRowDrawer";
import { TableStructureGrid } from "./TableStructureGrid";

type TableMode = "data" | "struct";

function documentKey(document: TableViewDocument): string {
  return `${document.viewId ?? document.tableName}|${document.kind ?? ""}|${document.mode ?? ""}`;
}

export function mergeQueryResult(
  snapshot: TableViewDocument,
  result: TableViewDocument,
  requestedColumns: readonly string[],
): { readonly snapshot: TableViewDocument; readonly columns: readonly string[] } {
  const tooLarge = result.tooLarge === true;
  const next: TableViewDocument = {
    ...snapshot,
    ...result,
    tableName: result.tableName || snapshot.tableName,
    ...(tooLarge ? { data: undefined } : {}),
  };
  return { snapshot: next, columns: requestedColumns };
}

function limitOptions() {
  return rowLimits.map((value) => ({ value: String(value), label: `${value} строк` }));
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось загрузить таблицу SAP.";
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
    return (
      <SapEmptyState
        description="Откройте данные SE16 или структуру таблицы из репозитория SAP."
        icon={TableIcon}
        title="Таблица SAP"
      />
    );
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

function TableSession({ workspaceId, client, document }: TableSessionProps) {
  const [snapshot, setSnapshot] = useState<TableViewDocument>(document);
  const [mode, setMode] = useState<TableMode>(initialMode(document));
  const [columns, setColumns] = useState<readonly string[]>(initialColumns(document));
  const [where, setWhere] = useState("");
  const [limit, setLimit] = useState(initialLimit(document));
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<TableSort | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [notice, setNotice] = useState("");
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
  const rows = filterTableRows(snapshot.data?.rows ?? [], columns, filter);
  const sortedRows = sort ? sortRows(rows, sort.column, sort.direction) : rows;

  async function runQuery(overrides?: {
    readonly columns?: readonly string[];
    readonly maxRows?: number;
  }) {
    if (pending) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const requestedColumns = overrides?.columns ?? columns;
    const requestedLimit = overrides?.maxRows ?? limit;
    const requestedFields = queryFields(requestedColumns, keyFieldNames(snapshot));
    setPending(true);
    setError(null);
    setNotice("");
    try {
      const result = await client.request(
        "sap.view.queryTable",
        {
          workspaceId,
          table: snapshot.tableName,
          where: where.trim(),
          ...(requestedFields.length > 0 ? { fields: requestedFields } : {}),
          maxRows: requestedLimit,
        },
        {
          signal: current.signal,
          timeoutMs: 120_000,
          caller: { surface: "editor", contributionId: "sap-table", workspaceId },
        },
      );
      if (current.signal.aborted) return;
      const merged = mergeQueryResult(snapshot, result, requestedColumns);
      setSnapshot(merged.snapshot);
      setColumns(merged.columns);
      setLimit(requestedLimit);
      setSelected(null);
      if (tooLargeHint(merged.snapshot)) {
        setNotice("Ответ SAP слишком велик. Ограничьте поля или строки выборки.");
      }
    } catch (cause) {
      if (current.signal.aborted) return;
      setError(errorText(cause));
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setPending(false);
      }
    }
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <DatabaseIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono font-semibold text-xs">
          {snapshot.title || snapshot.tableName}
        </span>
        <SapBadge variant="outline">{describeKind(snapshot.kind ?? snapshot.mode)}</SapBadge>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">
          {snapshot.description ?? ""}
        </span>
        {effectiveMode === "struct" ? null : (
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить выборку"
            onClick={() => void runQuery()}
            size="icon-sm"
          />
        )}
      </div>

      <div className="flex min-w-0 items-center gap-1">
        {structureOnly ? null : (
          <SapButton
            onClick={() => {
              setMode("data");
              setSelected(null);
            }}
            size="xs"
            variant={effectiveMode === "data" ? "secondary" : "ghost"}
          >
            Данные
          </SapButton>
        )}
        <SapButton
          onClick={() => {
            setMode("struct");
            setSelected(null);
          }}
          size="xs"
          variant={effectiveMode === "struct" ? "secondary" : "ghost"}
        >
          Структура
        </SapButton>
        <span className="min-w-0 flex-1" />
        {effectiveMode === "struct" ? null : (
          <SapButton onClick={keysOnly} size="xs" variant="ghost">
            <KeyRoundIcon aria-hidden />
            Только ключи
          </SapButton>
        )}
        <SapButton onClick={exportCsv} size="xs" variant="ghost">
          <DownloadIcon aria-hidden />
          CSV
        </SapButton>
        <SapButton onClick={exportJson} size="xs" variant="ghost">
          <BracesIcon aria-hidden />
          JSON
        </SapButton>
      </div>

      {effectiveMode === "data" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SapInput
            aria-label="WHERE условие"
            className="min-w-0 flex-1 font-mono"
            onChange={(event) => setWhere(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void runQuery();
            }}
            placeholder="WHERE, например MANDT = '100'"
            value={where}
          />
          <SapSelect
            ariaLabel="Лимит строк"
            className="w-28"
            onValueChange={(value) => {
              const next = Number(value);
              setLimit(next);
              void runQuery({ maxRows: next });
            }}
            options={limitOptions()}
            value={String(limit)}
          />
          <SapButton disabled={pending} onClick={() => void runQuery()} size="sm" variant="default">
            Выполнить
          </SapButton>
        </div>
      ) : null}

      <div className="flex min-w-0 items-center gap-1.5">
        <SapSearchInput
          aria-label={effectiveMode === "struct" ? "Фильтр полей" : "Фильтр строк"}
          onChange={(event) => setFilter(event.currentTarget.value)}
          placeholder={effectiveMode === "struct" ? "Фильтр полей" : "Фильтр строк"}
          value={filter}
        />
        {effectiveMode === "data" ? (
          <ColumnsPopover
            columns={columns}
            fields={fields}
            onOpenChange={setColumnsOpen}
            onToggle={toggleColumn}
            open={columnsOpen}
          />
        ) : null}
      </div>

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

      <div className="flex min-h-0 min-w-0 flex-1">
        {effectiveMode === "struct" ? (
          <TableStructureGrid filter={filter} snapshot={snapshot} />
        ) : (
          <TableDataGrid
            columns={columns}
            filter={filter}
            onSelect={(row) => setSelected(selected === row ? null : row)}
            onSort={(column) => setSort((current) => sortToggle(current, column))}
            selected={selected}
            snapshot={snapshot}
            sort={sort}
          />
        )}
        {selected && effectiveMode === "data" ? (
          <TableRowDrawer onClose={() => setSelected(null)} row={selected} snapshot={snapshot} />
        ) : null}
      </div>
    </div>
  );
}
