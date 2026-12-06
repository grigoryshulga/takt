export declare const rowLimits: readonly number[]

export type TableField = {
  fieldname: string
  datatype?: string
  leng?: string | number
  domname?: string
  description?: string
  keyflag?: string
  [key: string]: unknown
}

export type TableSnapshot = {
  definition?: { fields?: TableField[] }
  data?: { fields?: string[]; rows?: Record<string, unknown>[] } | null
  mode?: string
  kind?: string
  maxRows?: number | string
  tooLarge?: boolean
  [key: string]: unknown
}

export type TableKind = 'table' | 'view' | 'structure' | string

export declare function definitionFields(snapshot: TableSnapshot | null | undefined): TableField[]

export declare function returnedFields(snapshot: TableSnapshot | null | undefined): TableField[]

export declare function keyFieldNames(snapshot: TableSnapshot | null | undefined): string[]

export declare function initialColumns(snapshot: TableSnapshot | null | undefined): string[]

export declare function initialMode(snapshot: TableSnapshot | null | undefined): 'struct' | 'data'

export declare function initialLimit(snapshot: TableSnapshot | null | undefined): number

export declare function filterTableRows(
  rows: readonly Record<string, unknown>[] | null | undefined,
  columns: readonly string[],
  query: string
): Record<string, unknown>[]

export declare function structureFields(snapshot: TableSnapshot | null | undefined, query: string): TableField[]

export declare function tooLargeHint(snapshot: TableSnapshot | null | undefined): boolean

export declare function queryFields(columns: readonly string[], keyFields: readonly string[]): string[]

export declare function describeKind(kind: TableKind): string
