import type { SapEnvironment } from "../core/models";

type EnvStr = SapEnvironment | (string & {});
type Strs = readonly string[];
type Scalar = string | number | boolean;

export interface SapDatasetColumnSchema {
  readonly name: string;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
  readonly sapType: string;
  readonly sqliteType: "INTEGER" | "REAL" | "TEXT" | (string & {});
  readonly length: number;
  readonly key: boolean;
}

interface IdxBase {
  readonly name: string;
  readonly dbIndex: string;
  readonly primary: boolean;
  readonly unique: boolean;
  readonly fields: Strs;
}

export interface SapDatasetIndexCoverage {
  readonly status: "primary_key" | "secondary_index" | "partial_index" | "full_table_scan";
  readonly matchedIndex?:
    | (IdxBase & { readonly matchedFields: Strs; readonly missingLeadingFields: Strs })
    | undefined;
  readonly allIndexes: readonly (IdxBase & { readonly createdInDb: boolean })[];
  readonly sizeCategory: number;
  readonly largeTable: boolean;
  readonly warnings: Strs;
  readonly antiPatterns: Strs;
  readonly recommendations: Strs;
}

interface SourceRef {
  readonly table: string;
  readonly env?: EnvStr | undefined;
  readonly datasetId?: string | undefined;
  readonly alias?: string | undefined;
}

export interface SapDatasetQueryPlan {
  readonly kind: "fetch" | "compose" | "query" | (string & {});
  readonly nodes: readonly (SourceRef & {
    readonly rowCount: number;
    readonly where?: string | undefined;
    readonly inFilterSummary?: string | undefined;
    readonly indexCoverage?: SapDatasetIndexCoverage | null | undefined;
    readonly subPlan?: SapDatasetQueryPlan | null | undefined;
  })[];
  readonly joins?:
    | readonly {
        readonly type: "inner" | "left" | "cross" | "right" | "full" | (string & {});
        readonly leftAlias: string;
        readonly rightAlias: string;
        readonly keys?:
          | readonly { readonly leftColumn: string; readonly rightColumn: string }[]
          | undefined;
      }[]
    | undefined;
  readonly where?: Strs | undefined;
  readonly groupBy?: Strs | undefined;
  readonly aggregations?: Strs | undefined;
  readonly having?: Strs | undefined;
  readonly orderBy?: Strs | undefined;
  readonly generatedSql?: string | undefined;
}

export interface SapDatasetMetadata {
  readonly datasetId: string;
  readonly workspaceId?: string | undefined;
  readonly tableName: string;
  readonly title?: string | undefined;
  readonly env: EnvStr;
  readonly schema: readonly SapDatasetColumnSchema[];
  readonly primaryKey?: Strs | undefined;
  readonly rowCount: number;
  readonly rfcCalls?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly indexCoverage?: SapDatasetIndexCoverage | null | undefined;
  readonly sources?: readonly SourceRef[] | undefined;
  readonly queryPlan?: SapDatasetQueryPlan | null | undefined;
  readonly derivedFrom?: Strs | undefined;
  readonly derivedKind?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly lastAccessedAt?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly truncated?: boolean | undefined;
}

export type SapDatasetFilterOp =
  | "eq"
  | "neq"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "not_in"
  | "between"
  | "is_null"
  | "not_null"
  | "is_empty"
  | "is_not_empty";

export interface SapDatasetFilter {
  readonly field: string;
  readonly op: SapDatasetFilterOp;
  readonly value?: Scalar | undefined;
  readonly values?: readonly Scalar[] | undefined;
  readonly valueTo?: Scalar | undefined;
}

interface ScopeReq {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
}
interface QueryReq extends ScopeReq {
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly search?: string | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
}
interface TimedRes {
  readonly datasetId: string;
  readonly elapsedMs: number;
}

export interface SapDatasetPageRequest extends QueryReq {
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}
export interface SapDatasetPageResult extends TimedRes {
  readonly table: string;
  readonly title?: string | undefined;
  readonly env: EnvStr;
  readonly sources?: readonly SourceRef[] | undefined;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly totalFiltered: number;
}

export type SapDatasetAggregateOp = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
export interface SapDatasetAggregateMetric {
  readonly field?: string | undefined;
  readonly op: SapDatasetAggregateOp;
  readonly alias?: string | undefined;
}
export interface SapDatasetAggregateRequest extends QueryReq {
  readonly groupBy?: Strs | undefined;
  readonly metrics: readonly SapDatasetAggregateMetric[];
  readonly limit?: number | undefined;
}
export interface SapDatasetAggregateResult extends TimedRes {
  readonly groupBy: Strs;
  readonly columns: Strs;
  readonly groups: readonly Readonly<Record<string, unknown>>[];
  readonly totalGroups: number;
  readonly truncated: boolean;
}

export interface SapDatasetDistinctRequest extends ScopeReq {
  readonly field: string;
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly globalSearch?: string | undefined;
  readonly search?: string | undefined;
  readonly limit?: number | undefined;
}
export interface SapDatasetDistinctResult extends TimedRes {
  readonly field: string;
  readonly values: readonly { readonly value: unknown; readonly count: number }[];
  readonly totalDistinct: number;
  readonly truncated: boolean;
}

export type SapDatasetExportFormat = "csv" | "tsv" | "json" | "xlsx";
export interface SapDatasetExportRequest extends QueryReq {
  readonly format: SapDatasetExportFormat;
  readonly maxBytes?: number | undefined;
  readonly columns?: Strs | undefined;
  readonly useLabels?: boolean | undefined;
}
export interface SapDatasetExportResult extends TimedRes {
  readonly format: SapDatasetExportFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly contentBase64: string;
  readonly byteSize: number;
  readonly rowCount: number;
  readonly totalFiltered: number;
  readonly truncated: boolean;
}

export type SapDataExplorerSurface = "card" | "panel" | "fullscreen";
export type SapDataExplorerTab = "data" | "groupby" | "plan";
export interface SapDataExplorerSort {
  readonly column: string;
  readonly dir: "asc" | "desc";
}
export interface SapDataExplorerColumnPrefs {
  readonly orderedCols: Strs;
  readonly hiddenCols: Strs;
}

declare module "../core/sapRpcTypes" {
  interface SapRpcMethodMap {
    "sap.dataset.meta": { readonly input: ScopeReq; readonly output: SapDatasetMetadata };
    "sap.dataset.page": {
      readonly input: SapDatasetPageRequest;
      readonly output: SapDatasetPageResult;
    };
    "sap.dataset.aggregate": {
      readonly input: SapDatasetAggregateRequest;
      readonly output: SapDatasetAggregateResult;
    };
    "sap.dataset.distinct": {
      readonly input: SapDatasetDistinctRequest;
      readonly output: SapDatasetDistinctResult;
    };
    "sap.dataset.export": {
      readonly input: SapDatasetExportRequest;
      readonly output: SapDatasetExportResult;
    };
  }
}
