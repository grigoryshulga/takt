export declare const emptyCell: '—'

type Cell = unknown
export type TableColumn = string | { name?: string }

export declare function cellText(value: Cell): string

export declare function csvCell(value: Cell): string

export declare function csvText(columns: readonly TableColumn[], rows: readonly Record<string, Cell>[]): string

export declare function abapValue(type: string | null | undefined, value: Cell): string

export declare function abapRowValue(
  fields: readonly { fieldname: string; datatype?: string }[],
  row: Record<string, Cell> | null | undefined
): string

export declare function normalizedQuery(text: string | null | undefined): string

export declare function matchesRow(
  row: Record<string, Cell> | null | undefined,
  columns: readonly TableColumn[],
  query: string
): boolean

export declare function compareValues(left: Cell, right: Cell): number

export declare function sortRows(
  rows: readonly Record<string, Cell>[],
  column: string,
  direction?: number
): Record<string, Cell>[]

export declare function typedField(field: { datatype?: string; leng?: string | number } | null | undefined): string

export declare function escapeHtml(text: Cell): string
