import { ArrowUpDownIcon, FilterIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  abapRowValue,
  cellText,
  filterTableRows,
  keyFieldNames,
  returnedFields,
  sortRows,
  structureFields,
  type TableField,
  type TableSnapshot,
} from "../core/models";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { copyToClipboard } from "../core/ui/fileActions";
import {
  ColumnResizeHandle,
  SapKeyGlyph,
  useResizableColumns,
  type ColumnVisibilityItem,
} from "./ColumnsPopover";

export interface TableSort {
  readonly column: string;
  readonly direction: number;
}
export type StructureColumnId =
  | "fieldname"
  | "keyflag"
  | "rollname"
  | "domname"
  | "datatype"
  | "leng"
  | "description";
export const STRUCTURE_COLUMN_ITEMS: readonly ColumnVisibilityItem[] = [
  { id: "fieldname", label: "Поле", locked: true },
  { id: "keyflag", label: "Ключ" },
  { id: "rollname", label: "Элемент данных" },
  { id: "domname", label: "Домен" },
  { id: "datatype", label: "Тип" },
  { id: "leng", label: "Длина" },
  { id: "description", label: "Описание" },
];
export const DEFAULT_STRUCTURE_COLUMNS: readonly StructureColumnId[] = [
  "fieldname",
  "keyflag",
  "domname",
  "datatype",
  "leng",
  "description",
];
const STRUCT_W: Readonly<Record<StructureColumnId, number>> = {
  fieldname: 148,
  keyflag: 52,
  rollname: 152,
  domname: 144,
  datatype: 68,
  leng: 68,
  description: 220,
};
const TONES: Readonly<Record<Exclude<StructureColumnId, "keyflag">, string>> = {
  fieldname: "font-medium font-mono text-foreground",
  rollname: "font-mono text-[var(--sap-obj-tabl)]",
  domname: "font-mono text-[var(--sap-obj-intf)]",
  datatype: "font-mono text-muted-foreground",
  leng: "text-right font-mono text-muted-foreground tabular-nums",
  description: "text-muted-foreground",
};
const THEAD =
  "sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left font-medium text-3xs text-muted-foreground backdrop-blur-xs";
const TD = "h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle";

export const formatAbapWhereCondition = (field: string, raw: unknown) =>
  `${field.trim().toUpperCase()} = '${(raw == null ? "" : String(raw)).replace(/'/g, "''")}'`;

export function TableGrid({
  mode,
  snapshot,
  columns,
  structureColumns = DEFAULT_STRUCTURE_COLUMNS,
  filter,
  sort,
  rows: pre,
  onSort,
  onSelect,
  selected,
}: {
  readonly mode: "data" | "struct";
  readonly snapshot: TableSnapshot;
  readonly columns: readonly string[];
  readonly structureColumns?: readonly StructureColumnId[] | undefined;
  readonly filter: string;
  readonly sort: TableSort | null;
  readonly rows?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly onSort: (c: string) => void;
  readonly onSelect: (r: Readonly<Record<string, unknown>>) => void;
  readonly selected: Readonly<Record<string, unknown>> | null;
}) {
  const isStruct = mode === "struct";
  const dataRows = useMemo(() => {
    if (isStruct) return [];
    if (pre !== undefined) return pre;
    const f = filterTableRows(snapshot.data?.rows ?? [], columns, filter);
    return sort ? sortRows(f, sort.column, sort.direction) : f;
  }, [isStruct, pre, snapshot.data?.rows, columns, filter, sort]);
  const fields = useMemo(
    () => (isStruct ? structureFields(snapshot, filter) : []),
    [isStruct, snapshot, filter],
  );
  const [selField, setSelField] = useState<string | null>(null);
  const keys = useMemo(() => new Set(keyFieldNames(snapshot)), [snapshot]);
  const { widths, getWidth, startResize } = useResizableColumns(isStruct ? STRUCT_W : {});
  const sCols = isStruct
    ? STRUCTURE_COLUMN_ITEMS.filter(
        (i) => i.locked || structureColumns.includes(i.id as StructureColumnId),
      )
    : [];
  const colIds = isStruct ? sCols.map((c) => c.id) : columns;
  const fb = isStruct ? 120 : 128;
  const minW = colIds.reduce((s, id) => s + getWidth(id, fb), 0);
  const seen = new Map<string, number>();
  const fVal = (f: TableField, id: Exclude<StructureColumnId, "keyflag">) =>
    id === "fieldname"
      ? f.fieldname
      : id === "leng"
        ? f.leng != null && String(f.leng) !== ""
          ? String(f.leng)
          : "-"
        : f[id] || "-";
  const empty = isStruct
    ? !fields.length
      ? snapshot.definition
        ? "Полей нет."
        : "Структура ещё не загружена."
      : null
    : !dataRows.length
      ? snapshot.data
        ? "Строк нет."
        : "Нет данных. Загрузите выборку."
      : null;

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table
        className="w-full table-fixed caption-bottom border-collapse text-2xs"
        style={minW > 0 ? { minWidth: `${minW}px` } : undefined}
      >
        <colgroup>
          {colIds.map((id, i) => {
            const w =
              i === colIds.length - 1 && widths[id] === undefined ? undefined : getWidth(id, fb);
            return <col key={id} style={w ? { width: `${w}px` } : undefined} />;
          })}
        </colgroup>
        <thead className={THEAD}>
          <tr className="h-7">
            {isStruct
              ? sCols.map((c) => (
                  <th
                    className={`relative h-7 whitespace-nowrap px-2.5 align-middle font-medium ${c.id === "keyflag" ? "text-center" : c.id === "leng" ? "text-right" : ""}`}
                    key={c.id}
                  >
                    <span className="block truncate">{c.label}</span>
                    <ColumnResizeHandle
                      columnLabel={c.label}
                      onPointerDown={(e) => startResize(c.id, e, c.id === "keyflag" ? 44 : 56)}
                    />
                  </th>
                ))
              : columns.map((c) => (
                  <th
                    className={`relative h-7 whitespace-nowrap px-2.5 align-middle font-medium font-mono ${keys.has(c) ? "text-foreground" : "text-muted-foreground"}`}
                    key={c}
                  >
                    <button
                      className="inline-flex max-w-full cursor-pointer items-center gap-1 truncate outline-none hover:text-foreground"
                      onClick={() => onSort(c)}
                      type="button"
                    >
                      {keys.has(c) ? <SapKeyGlyph className="size-3" /> : null}
                      <span className="truncate">{c}</span>
                      <ArrowUpDownIcon aria-hidden className="size-2.5 shrink-0 opacity-60" />
                      {sort?.column === c ? (sort.direction > 0 ? " ↑" : " ↓") : ""}
                    </button>
                    <ColumnResizeHandle
                      columnLabel={c}
                      onPointerDown={(e) => startResize(c, e, 64)}
                    />
                  </th>
                ))}
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {isStruct
            ? fields.map((f) => (
                <tr
                  className={`h-8 cursor-pointer border-border/45 border-b ${selField === f.fieldname ? "bg-accent/65 text-foreground" : "hover:bg-muted/45"}`}
                  data-state={selField === f.fieldname ? "selected" : undefined}
                  key={f.fieldname}
                  onClick={() => setSelField((c) => (c === f.fieldname ? null : f.fieldname))}
                >
                  {sCols.map((col) => {
                    const id = col.id as StructureColumnId;
                    return id === "keyflag" ? (
                      <td
                        className="h-8 whitespace-nowrap px-2 py-0 text-center align-middle"
                        data-key-field={f.keyflag === "X" ? "true" : undefined}
                        key={id}
                      >
                        {f.keyflag === "X" ? <SapKeyGlyph className="mx-auto" /> : null}
                      </td>
                    ) : (
                      <td className={`${TD} ${TONES[id]}`} key={id}>
                        {fVal(f, id)}
                      </td>
                    );
                  })}
                </tr>
              ))
            : dataRows.map((row) => {
                const fp = columns.map((c) => String(row[c] ?? "")).join("|");
                const occ = seen.get(fp) ?? 0;
                seen.set(fp, occ + 1);
                return (
                  <tr
                    className={`h-8 cursor-pointer border-border/45 border-b font-mono ${selected === row ? "bg-accent font-medium text-foreground" : "hover:bg-muted/45"}`}
                    data-state={selected === row ? "selected" : undefined}
                    key={`${fp}:${occ}`}
                    onClick={() => onSelect(row)}
                  >
                    {columns.map((c) => {
                      const t = cellText(row[c]);
                      return (
                        <td
                          className={`${TD} tabular-nums ${keys.has(c) ? "font-medium" : ""} ${!t ? "text-muted-foreground" : ""}`}
                          key={c}
                        >
                          {t || "-"}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
        </tbody>
      </table>
      {empty ? <p className="px-3 py-4 text-muted-foreground text-xs">{empty}</p> : null}
    </div>
  );
}

export function TableRowDrawer({
  snapshot,
  row,
  pending = false,
  onClose,
  onFilterWhere,
}: {
  readonly snapshot: TableSnapshot;
  readonly row: Readonly<Record<string, unknown>>;
  readonly pending?: boolean | undefined;
  readonly onClose: () => void;
  readonly onFilterWhere?: ((clause: string) => void) | undefined;
}) {
  const fields = returnedFields(snapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the row drawer from a global Escape key listener while it is mounted
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      className="flex max-h-[45%] min-h-0 min-w-0 shrink-0 flex-col gap-2 border-border/60 border-t bg-card/90 px-3.5 py-2.5 surface-glass"
      data-slot="sap-table-row-drawer"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex h-5 shrink-0 items-center rounded-sm bg-accent px-1.5 font-medium font-mono text-3xs text-accent-foreground leading-none">
          Строка
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-3xs text-muted-foreground tabular-nums">
          {fields.length ? `${fields.length} полей` : ""}
        </span>
        <SapButton
          onClick={() => void copyToClipboard(abapRowValue(fields, row))}
          size="xs"
          variant="ghost"
        >
          ABAP VALUE
        </SapButton>
        <SapButton
          onClick={() =>
            void copyToClipboard(fields.map((f) => String(row[f.fieldname] ?? "")).join("\t"))
          }
          size="xs"
          variant="outline"
        >
          Копировать TSV
        </SapButton>
        <SapIconButton icon={XIcon} label="Закрыть строку" onClick={onClose} size="icon-sm" />
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
          {fields.map((f) => {
            const clause = formatAbapWhereCondition(f.fieldname, row[f.fieldname]);
            return (
              <div className="group contents" key={f.fieldname}>
                <dt className="min-w-0 truncate font-mono text-muted-foreground text-2xs">
                  {f.fieldname}
                </dt>
                <dd className="min-w-0 break-words font-mono text-2xs tabular-nums">
                  {cellText(row[f.fieldname]) || "-"}
                </dd>
                <div className="flex shrink-0 items-center">
                  {onFilterWhere ? (
                    <SapIconButton
                      className="size-5 opacity-60 hover:opacity-100"
                      disabled={pending}
                      icon={FilterIcon}
                      label={`Фильтр WHERE: ${clause}`}
                      onClick={() => onFilterWhere(clause)}
                      size="icon-sm"
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </dl>
      </div>
    </aside>
  );
}
