import { RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapTablePaneProps } from "../core/laneContracts";
import {
  cellText,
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
  type TableField,
  type TableViewDocument,
} from "../core/models";
import type { SapTableQueryResult } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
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
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import {
  ColumnsPopover,
  ColumnVisibilityPopover,
  pluralizeRu,
  SapKeyGlyph,
} from "./ColumnsPopover";
import {
  DEFAULT_STRUCTURE_COLUMNS,
  SapDataGrid,
  STRUCT_WIDTHS,
  STRUCTURE_COLUMN_ITEMS,
  TableRowDrawer,
  type SapDataGridColumn,
  type StructureColumnId,
  type TableSort,
} from "./TableGrids";

type TableMode = "data" | "struct";
const LIMIT_OPTS = rowLimits.map((v) => ({ value: String(v), label: `${v} строк` }));
const HDR_CLS = cn(
  SAP_SURFACE_SUBHEADER_CLASS,
  "h-auto min-h-10 flex-col items-stretch gap-0 p-0 in-data-[preview-panel-mode=inline]:mb-0 in-data-[preview-panel-mode=inline]:h-auto in-data-[preview-panel-mode=inline]:min-h-10 in-data-[preview-panel-mode=inline]:border-b-border/60",
);
const WHERE_BOX =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-background px-2 shadow-xs/5 focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring dark:bg-input/32 @min-[520px]/table-toolbar:w-auto @min-[520px]/table-toolbar:min-w-28 @min-[520px]/table-toolbar:flex-1";
const STRUCT_TONES: Readonly<Record<Exclude<StructureColumnId, "keyflag">, string>> = {
  fieldname: "font-medium font-mono text-foreground",
  rollname: "font-mono text-[var(--sap-obj-tabl)]",
  domname: "font-mono text-[var(--sap-obj-intf)]",
  datatype: "font-mono text-muted-foreground",
  leng: "font-mono text-muted-foreground",
  description: "text-muted-foreground",
};

const VALID_TABLE_TARGET_ENVS = new Set<SapEnvironment>(["DEV", "DEV_DATA", "SAND", "TEST", "PRD"]);

export function initialTargetEnv(doc: TableViewDocument): SapEnvironment | null {
  const raw = doc.targetEnv?.trim().toUpperCase();
  if (!raw) return null;
  if (raw === "DEV-D") return "DEV_DATA";
  if (raw === "QAS" || raw === "QA" || raw === "TST") return "TEST";
  if (raw === "SANDBOX" || raw === "SBX") return "SAND";
  if (raw === "PROD") return "PRD";
  return VALID_TABLE_TARGET_ENVS.has(raw as SapEnvironment) ? (raw as SapEnvironment) : null;
}

export function initialWhere(doc: TableViewDocument): string {
  const d = (doc as { readonly where?: unknown }).where;
  if (typeof d === "string") return d;
  const n = (doc.data as { readonly where?: unknown } | undefined)?.where;
  return typeof n === "string" ? n : "";
}
export const documentKey = (d: TableViewDocument) =>
  `${d.viewId ?? d.tableName}|${d.kind ?? ""}|${d.mode ?? ""}|${initialWhere(d)}|${initialTargetEnv(d) ?? ""}|${d.profileId ?? ""}`;

export function mergeQueryResult(
  snap: TableViewDocument,
  res: SapTableQueryResult | TableViewDocument,
  reqCols: readonly string[],
) {
  const name = "tableName" in res && typeof res.tableName === "string" ? res.tableName : "";
  const next: TableViewDocument = {
    ...snap,
    ...res,
    tableName: name || snap.tableName,
    ...(res.tooLarge === true ? { data: undefined } : {}),
  };
  return { snapshot: next, columns: reqCols.length ? reqCols : initialColumns(next) };
}

export const SapTablePane = (props: SapTablePaneProps) =>
  props.document ? (
    <TableSession
      key={`${props.workspaceId}:${documentKey(props.document)}`}
      {...props}
      document={props.document}
    />
  ) : (
    <SapEmptyState compact title="Таблица SAP" />
  );

function TableSession({
  workspaceId,
  workspace,
  client,
  nav,
  document,
  hideTitle = false,
}: SapTablePaneProps & { readonly document: TableViewDocument }) {
  const defaultLimit = useSapStore((s) => s.uiPreferences.se16RowLimit);
  const [prevDoc, setPrevDoc] = useState(document);
  const [snapshot, setSnapshot] = useState(document);
  const [mode, setMode] = useState<TableMode>(initialMode(document));
  const [columns, setColumns] = useState<readonly string[]>(initialColumns(document));
  if (prevDoc !== document) {
    setPrevDoc(document);
    const next =
      snapshot === prevDoc
        ? document
        : {
            ...snapshot,
            ...(snapshot.definition === undefined && document.definition !== undefined
              ? { definition: document.definition }
              : {}),
            ...(snapshot.data === undefined && document.data !== undefined
              ? { data: document.data }
              : {}),
          };
    if (next !== snapshot) setSnapshot(next);
    if (!columns.length) {
      const def = initialColumns(next);
      if (def.length) setColumns(def);
    }
  }

  const [where, setWhere] = useState(() => initialWhere(document));
  const [limit, setLimit] = useState(() => initialLimit(document, defaultLimit));
  const [selEnv, setSelEnv] = useState<SapEnvironment | null>(() => initialTargetEnv(document));
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<TableSort | null>(null);
  const [selected, setSelected] = useState<Readonly<Record<string, unknown>> | null>(null);
  const [selField, setSelField] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [structCols, setStructCols] =
    useState<readonly StructureColumnId[]>(DEFAULT_STRUCTURE_COLUMNS);

  const bound = workspace?.profile ?? null;
  const envs = useLandscapeEnvironments(client, bound);
  const targetEnv: SapEnvironment =
    selEnv === null
      ? resolveDefaultDataEnv(envs, "se16Read")
      : selEnv === "DEV_DATA" &&
          !evaluateSapEnvAvailability({
            env: "DEV_DATA",
            environments: envs,
            capability: "se16Read",
          }).available
        ? "DEV"
        : selEnv;
  const scopeKey = `${workspaceId}\0${document.tableName}\0${targetEnv}`;
  const errB = useScopedBanner(scopeKey);
  const noteB = useScopedBanner(scopeKey);
  const delayedSkel = useDelayedLoading(pending);
  const [readProfId, setReadProfId] = useState<string | null>(() =>
    document.profileId?.trim() && document.profileId.trim() !== bound?.id
      ? document.profileId.trim()
      : null,
  );
  const profiles = useAvailableReadProfiles(client, workspaceId);
  const ctrlRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP table query when the table session unmounts
  useEffect(
    () => () => {
      ctrlRef.current?.abort();
      ctrlRef.current = null;
    },
    [],
  );

  const structOnly = snapshot.kind === "structure";
  const fields = definitionFields(snapshot).length
    ? definitionFields(snapshot)
    : returnedFields(snapshot);
  const effMode: TableMode = structOnly ? "struct" : mode;
  const keys = useMemo(() => new Set(keyFieldNames(snapshot)), [snapshot]);
  const sortedRows = useMemo(() => {
    const f = filterTableRows(snapshot.data?.rows ?? [], columns, filter);
    return sort ? sortRows(f, sort.column, sort.direction) : f;
  }, [snapshot.data?.rows, columns, filter, sort]);
  const structRows = useMemo(
    () => (effMode === "struct" ? structureFields(snapshot, filter) : []),
    [effMode, snapshot, filter],
  );

  async function runQuery(ov?: {
    columns?: readonly string[];
    maxRows?: number;
    where?: string;
    profileId?: string | null;
    targetEnv?: SapEnvironment;
  }) {
    ctrlRef.current?.abort();
    const cur = (ctrlRef.current = new AbortController());
    const reqCols = ov?.columns ?? columns,
      reqLimit = ov?.maxRows ?? limit;
    const effProf = ov && "profileId" in ov ? (ov.profileId ?? null) : readProfId;
    const reqEnv = ov?.targetEnv ?? targetEnv;
    const reqFields = queryFields(reqCols, keyFieldNames(snapshot));
    setPending(true);
    errB.set("");
    noteB.set("");
    try {
      const base = {
        where: (ov?.where ?? where).trim(),
        ...(reqFields.length ? { fields: reqFields } : {}),
        maxRows: reqLimit,
      };
      const opts = {
        signal: cur.signal,
        timeoutMs: 120_000,
        caller: { surface: "editor" as const, contributionId: "sap-table" as const, workspaceId },
      };
      const res = await client.request(
        "sap.table.data",
        {
          workspaceId,
          name: snapshot.tableName,
          ...base,
          ...(effProf ? { profileId: effProf } : {}),
          ...(reqEnv !== "DEV" ? { targetEnv: reqEnv } : {}),
        },
        opts,
      );
      if (cur.signal.aborted) return;
      const m = mergeQueryResult(snapshot, res, reqCols);
      setSnapshot(m.snapshot);
      setColumns(m.columns);
      setLimit(reqLimit);
      setSelected(null);
    } catch (e) {
      if (!cur.signal.aborted)
        errB.set(
          formatSapLandscapeError(e, reqEnv, "Не удалось загрузить таблицу SAP."),
          `${workspaceId}\0${document.tableName}\0${reqEnv}`,
        );
    } finally {
      if (ctrlRef.current === cur) {
        ctrlRef.current = null;
        setPending(false);
      }
    }
  }

  const exportAs = (fmt: "csv" | "json") => {
    const s = effMode === "struct",
      sf = s ? structRows : [];
    downloadTextFile(
      fmt === "csv"
        ? {
            filename: `${snapshot.tableName}${s ? "-structure" : ""}.csv`,
            mime: "text/csv;charset=utf-8",
            text: s
              ? csvText(
                  ["Поле", "Тип", "Домен", "Описание"],
                  sf.map((f) => ({
                    Поле: f.fieldname,
                    Тип: typedField(f),
                    Домен: f.domname || "",
                    Описание: f.description || "",
                  })),
                )
              : csvText(columns, sortedRows),
          }
        : {
            filename: `${snapshot.tableName}.json`,
            mime: "application/json;charset=utf-8",
            text: `${JSON.stringify(s ? sf.map((f) => ({ fieldname: f.fieldname, type: typedField(f), domain: f.domname ?? "", description: f.description ?? "" })) : sortedRows, null, 2)}\n`,
          },
    );
  };

  const dataGridCols = useMemo<readonly SapDataGridColumn<Readonly<Record<string, unknown>>>[]>(
    () =>
      columns.map((c) => ({
        id: c,
        label: c,
        width: 128,
        minWidth: 64,
        mono: true,
        isKey: keys.has(c),
        sortable: true,
        cellClassName: keys.has(c) ? "font-medium" : undefined,
        renderCell: (row) => {
          const t = cellText(row[c]);
          return t || <span className="text-muted-foreground">-</span>;
        },
      })),
    [columns, keys],
  );

  const structGridCols = useMemo<readonly SapDataGridColumn<TableField>[]>(
    () =>
      STRUCTURE_COLUMN_ITEMS.filter(
        (i) => i.locked || structCols.includes(i.id as StructureColumnId),
      ).map((c) => {
        const id = c.id as StructureColumnId;
        return {
          id,
          label: c.label,
          width: STRUCT_WIDTHS[id],
          minWidth: id === "keyflag" ? 44 : 56,
          align: id === "keyflag" ? "center" : id === "leng" ? "right" : "left",
          cellClassName: id === "keyflag" ? undefined : STRUCT_TONES[id],
          dataCellAttrs:
            id === "keyflag"
              ? (f) => ({ "data-key-field": f.keyflag === "X" ? "true" : undefined })
              : undefined,
          renderCell: (f) =>
            id === "keyflag" ? (
              f.keyflag === "X" ? (
                <SapKeyGlyph className="mx-auto" />
              ) : null
            ) : id === "fieldname" ? (
              f.fieldname
            ) : id === "leng" ? (
              f.leng != null && String(f.leng) !== "" ? (
                String(f.leng)
              ) : (
                "-"
              )
            ) : (
              f[id] || "-"
            ),
        };
      }),
    [structCols],
  );

  const hasRows = (snapshot.data?.rows?.length ?? 0) > 0;
  const showHistory = Boolean(nav.navigateHistoryBack && nav.navigateHistoryForward);
  const title = hideTitle
    ? snapshot.description?.trim() ||
      (snapshot.title && snapshot.title !== snapshot.tableName
        ? snapshot.title
        : snapshot.tableName)
    : snapshot.title || snapshot.tableName;

  return (
    <div
      className="@container/table-toolbar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-table-pane"
    >
      <div className={HDR_CLS} data-slot="sap-table-header" data-surface-subheader>
        <div className="flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-1">
          <div
            className={cn(
              "flex max-w-full min-w-0 shrink grow items-center gap-1.5 overflow-hidden",
              showHistory ? "basis-40" : "basis-24",
            )}
          >
            {showHistory && (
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
            )}
            <SapObjectIcon type={structOnly ? "STRU" : "TABL"} />
            <span className="max-w-52 min-w-0 truncate font-semibold font-mono text-foreground text-xs">
              {title}
            </span>
            {snapshot.kind && snapshot.kind !== "table" && snapshot.kind !== "structure" && (
              <SapBadge
                className="hidden @min-[720px]/table-toolbar:inline-flex"
                size="sm"
                variant="outline"
              >
                {describeKind(snapshot.kind ?? snapshot.mode)}
              </SapBadge>
            )}
          </div>
          <div className="ml-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1">
            <SapEnvSwitcher
              ariaLabel="Контур чтения таблицы SE16"
              capability="se16Read"
              disabled={pending}
              environments={envs}
              includeDevData
              onChange={(e) => {
                setSelEnv(e);
                setReadProfId(null);
                void runQuery({ targetEnv: e, profileId: null });
              }}
              value={targetEnv}
            />
            <SapReadProfileSwitcher
              boundProfile={bound}
              disabled={pending}
              onChange={(id) => {
                setReadProfId(id);
                void runQuery({ profileId: id });
              }}
              profiles={profiles}
              readProfileId={readProfId}
            />
            <SapButton onClick={() => exportAs("csv")} size="xs" variant="ghost">
              CSV
            </SapButton>
            <SapButton onClick={() => exportAs("json")} size="xs" variant="ghost">
              JSON
            </SapButton>
            {effMode !== "struct" && (
              <SapIconButton
                disabled={pending}
                icon={RefreshCwIcon}
                label="Обновить выборку"
                onClick={() => void runQuery()}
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
            items={
              structOnly
                ? [{ id: "struct", label: "Структура" }]
                : [
                    { id: "data", label: "Данные" },
                    { id: "struct", label: "Структура" },
                  ]
            }
            onValueChange={(id) => {
              setMode(id as TableMode);
              setSelected(null);
            }}
            size="sm"
            value={effMode}
          />
          <div className="ml-auto flex max-w-full min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
            <SapSearchInput
              aria-label={effMode === "data" ? "Фильтр строк" : "Фильтр полей"}
              className="h-6 rounded-md text-xs"
              onChange={(e) => setFilter(e.currentTarget.value)}
              placeholder={effMode === "data" ? "Поиск по строкам…" : "Поиск по полям…"}
              size="compact"
              value={filter}
              wrapperClassName="min-w-28 flex-1 @min-[760px]/table-toolbar:max-w-52"
            />
            {effMode === "data" ? (
              <ColumnsPopover
                columns={columns}
                fields={fields}
                onOpenChange={setColsOpen}
                onToggle={(name, chk) => {
                  const next = chk
                    ? columns.includes(name)
                      ? columns
                      : [...columns, name]
                    : columns.length <= 1
                      ? columns
                      : columns.filter((c) => c !== name);
                  if (next === columns) return;
                  setColumns(next);
                  if (
                    chk &&
                    !returnedFields(snapshot).some(
                      (f) => f.fieldname.toUpperCase() === name.toUpperCase(),
                    )
                  )
                    void runQuery({ columns: next });
                }}
                open={colsOpen}
              />
            ) : (
              <ColumnVisibilityPopover
                items={STRUCTURE_COLUMN_ITEMS}
                onOpenChange={setColsOpen}
                onToggle={(id, chk) => {
                  const cid = id as StructureColumnId;
                  if (cid !== "fieldname")
                    setStructCols((p) =>
                      chk ? (p.includes(cid) ? p : [...p, cid]) : p.filter((c) => c !== cid),
                    );
                }}
                open={colsOpen}
                triggerAriaLabel={`Колонки (${structCols.length})`}
                visibleIds={structCols}
              />
            )}
          </div>
        </div>

        {effMode === "data" && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-border/50 border-t px-2.5 py-1">
            <div className={WHERE_BOX}>
              <span
                aria-hidden
                className="sap-cap-trim shrink-0 font-medium font-mono text-3xs leading-none text-brand-accent select-none"
              >
                WHERE
              </span>
              <SapInput
                aria-label="WHERE условие"
                className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-2xs shadow-none focus-visible:ring-0 sm:h-full dark:bg-transparent"
                onChange={(e) => setWhere(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runQuery();
                  }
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
              onValueChange={(v) => {
                setLimit(Number(v));
                void runQuery({ maxRows: Number(v) });
              }}
              options={LIMIT_OPTS}
              size="compact"
              value={String(limit)}
            />
            <SapButton
              className="hidden @min-[760px]/table-toolbar:inline-flex"
              disabled={pending}
              onClick={() => {
                const k = keyFieldNames(snapshot).slice(0, 8);
                if (!k.length) return noteB.set("У таблицы нет ключевых полей.");
                setColumns(k);
                void runQuery({ columns: k, maxRows: 50 });
              }}
              size="xs"
              variant="ghost"
            >
              Только ключи
            </SapButton>
            <SapButton
              className="shrink-0"
              disabled={pending}
              onClick={() => void runQuery()}
              pending={pending}
              pendingLabel="Выполняем…"
              size="compact"
              variant="default"
            >
              Выполнить
            </SapButton>
          </div>
        )}
      </div>

      {(targetEnv === "TEST" || targetEnv === "PRD") && (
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
          <span className="font-medium">{targetEnv}</span>
          <span>{targetEnv === "PRD" ? "Ограниченный доступ" : "Только чтение"}</span>
          <span className="text-muted-foreground">
            {sortedRows.length} {pluralizeRu(sortedRows.length, "строка", "строки", "строк")}
          </span>
          {targetEnv === "TEST" &&
            !evaluateSapEnvAvailability({ env: "PRD", environments: envs, capability: "se16Read" })
              .available && <span className="text-muted-foreground">SE16 в PRD отключён</span>}
        </div>
      )}

      {(tooLargeHint(snapshot) ||
        noteB.value ||
        errB.value ||
        (pending && !hasRows) ||
        (delayedSkel && hasRows)) && (
        <div className="flex shrink-0 flex-col gap-2 px-3 pt-2">
          {tooLargeHint(snapshot) && (
            <SapAlert size="compact" title="Выборка ограничена" tone="warning">
              Ответ SAP слишком велик. Ограничьте список столбцов или лимит строк.
            </SapAlert>
          )}
          {noteB.value && (
            <SapAlert
              autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
              dismissKey={noteB.seq}
              onDismiss={noteB.clear}
              size="compact"
              title="Внимание"
              tone="warning"
            >
              {noteB.value}
            </SapAlert>
          )}
          {errB.value && (
            <SapAlert
              action={
                <SapButton
                  disabled={pending}
                  onClick={() => void runQuery()}
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              onDismiss={errB.clear}
              size="compact"
              title="Не удалось загрузить таблицу"
              tone="danger"
            >
              {errB.value}
            </SapAlert>
          )}
          {((pending && !hasRows) || (delayedSkel && hasRows)) && (
            <SapTableGridSkeleton count={hasRows ? 3 : 5} label="Загружаем выборку SAP" />
          )}
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {effMode === "struct" ? (
          <SapDataGrid
            columns={structGridCols}
            defaultWidth={120}
            emptyMessage={
              !structRows.length
                ? snapshot.definition
                  ? "Полей нет."
                  : "Структура ещё не загружена."
                : null
            }
            isRowSelected={(f) => selField === f.fieldname}
            onRowClick={(f) => setSelField((c) => (c === f.fieldname ? null : f.fieldname))}
            rowKey={(f) => f.fieldname}
            rows={structRows}
          />
        ) : (
          <SapDataGrid
            columns={dataGridCols}
            emptyMessage={
              !sortedRows.length
                ? snapshot.data
                  ? "Строк нет."
                  : "Нет данных. Загрузите выборку."
                : null
            }
            isRowSelected={(r) => selected === r}
            onRowClick={(r) => setSelected(selected === r ? null : r)}
            onSort={(c) =>
              setSort((cur) =>
                cur?.column === c
                  ? { column: c, direction: -cur.direction }
                  : { column: c, direction: 1 },
              )
            }
            rowClassName="font-mono"
            rowKey={(r) => columns.map((c) => String(r[c] ?? "")).join("|")}
            rows={sortedRows}
            showIdleSortIcon
            sort={sort ? { column: sort.column, dir: sort.direction > 0 ? "asc" : "desc" } : null}
          />
        )}
        {selected && effMode === "data" && (
          <TableRowDrawer
            key={sortedRows.indexOf(selected)}
            onClose={() => setSelected(null)}
            onFilterWhere={(clause) => {
              const t = where.trim();
              const next = !t
                ? clause
                : t.toUpperCase().includes(clause.toUpperCase())
                  ? t
                  : `${t} AND ${clause}`;
              setWhere(next);
              void runQuery({ where: next });
            }}
            pending={pending}
            row={selected}
            snapshot={snapshot}
          />
        )}
      </div>
    </div>
  );
}
