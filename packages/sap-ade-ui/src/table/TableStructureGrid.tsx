import { useState } from "react";
import { structureFields, type TableField, type TableSnapshot } from "../core/models";
import {
  ColumnResizeHandle,
  SapKeyGlyph,
  useResizableColumns,
  type ColumnVisibilityItem,
} from "./ColumnsPopover";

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

const DEFAULT_STRUCTURE_WIDTHS: Readonly<Record<StructureColumnId, number>> = {
  fieldname: 148,
  keyflag: 52,
  rollname: 152,
  domname: 144,
  datatype: 68,
  leng: 68,
  description: 220,
};

function structureFieldValue(field: TableField, columnId: StructureColumnId): string {
  switch (columnId) {
    case "fieldname":
      return field.fieldname;
    case "keyflag":
      return field.keyflag === "X" ? "X" : "";
    case "rollname":
      return field.rollname || "-";
    case "domname":
      return field.domname || "-";
    case "datatype":
      return field.datatype || "-";
    case "leng":
      return field.leng !== null && field.leng !== undefined && String(field.leng) !== ""
        ? String(field.leng)
        : "-";
    case "description":
      return field.description || "-";
  }
}

export interface TableStructureGridProps {
  readonly snapshot: TableSnapshot;
  readonly filter: string;
  readonly visibleColumns?: readonly StructureColumnId[] | undefined;
}

export function TableStructureGrid({
  snapshot,
  filter,
  visibleColumns = DEFAULT_STRUCTURE_COLUMNS,
}: TableStructureGridProps) {
  const fields = structureFields(snapshot, filter);
  const [selectedField, setSelectedField] = useState<string | null>(null);
  const { widths, getWidth, startResize } = useResizableColumns(DEFAULT_STRUCTURE_WIDTHS);
  const activeSet = new Set(visibleColumns);
  const columns = STRUCTURE_COLUMN_ITEMS.filter(
    (item) => item.locked || activeSet.has(item.id as StructureColumnId),
  );
  const minTableWidth = columns.reduce((sum, column) => sum + getWidth(column.id), 0);

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table
        className="w-full table-fixed caption-bottom border-collapse text-2xs"
        style={minTableWidth > 0 ? { minWidth: `${minTableWidth}px` } : undefined}
      >
        <colgroup>
          {columns.map((column, index) => {
            const isLast = index === columns.length - 1;
            const explicitWidth = widths[column.id];
            const width = isLast && explicitWidth === undefined ? undefined : getWidth(column.id);
            return <col key={column.id} style={width ? { width: `${width}px` } : undefined} />;
          })}
        </colgroup>
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left font-medium text-3xs text-muted-foreground backdrop-blur-xs">
          <tr className="h-7">
            {columns.map((column) => (
              <th
                className={`relative h-7 whitespace-nowrap px-2.5 align-middle font-medium ${
                  column.id === "keyflag" ? "text-center" : column.id === "leng" ? "text-right" : ""
                }`}
                key={column.id}
              >
                <span className="block truncate">{column.label}</span>
                <ColumnResizeHandle
                  columnLabel={column.label}
                  onPointerDown={(event) =>
                    startResize(column.id, event, column.id === "keyflag" ? 44 : 56)
                  }
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {fields.map((field) => {
            const active = selectedField === field.fieldname;
            return (
              <tr
                className={`h-8 cursor-pointer border-border/45 border-b transition-colors ${
                  active ? "bg-accent/65 text-foreground" : "hover:bg-muted/45"
                }`}
                data-state={active ? "selected" : undefined}
                key={field.fieldname}
                onClick={() =>
                  setSelectedField((current) =>
                    current === field.fieldname ? null : field.fieldname,
                  )
                }
              >
                {columns.map((column) => {
                  const id = column.id as StructureColumnId;
                  if (id === "keyflag") {
                    return (
                      <td
                        className="h-8 whitespace-nowrap px-2 py-0 text-center align-middle"
                        data-key-field={field.keyflag === "X" ? "true" : undefined}
                        key={id}
                      >
                        {field.keyflag === "X" ? <SapKeyGlyph className="mx-auto" /> : null}
                      </td>
                    );
                  }
                  const value = structureFieldValue(field, id);
                  const toneClass =
                    id === "fieldname"
                      ? "font-medium font-mono text-foreground"
                      : id === "rollname"
                        ? "font-mono text-[var(--sap-obj-tabl)]"
                        : id === "domname"
                          ? "font-mono text-[var(--sap-obj-intf)]"
                          : id === "datatype"
                            ? "font-mono text-muted-foreground"
                            : id === "leng"
                              ? "text-right font-mono text-muted-foreground tabular-nums"
                              : "text-muted-foreground";
                  return (
                    <td
                      className={`h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle ${toneClass}`}
                      key={id}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {fields.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground text-xs">
          {snapshot.definition ? "Полей нет." : "Структура ещё не загружена."}
        </p>
      ) : null}
    </div>
  );
}
