import type { SapEnvironment } from "../core/models";

type EnvStr = SapEnvironment | (string & {});
type Strs = readonly string[];
type Scalar = string | number | boolean;
type Opt<T> = T | undefined;

export interface SapDatasetColumnSchema {
  readonly name: string;
  readonly label?: Opt<string>;
  readonly description?: Opt<string>;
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
  readonly matchedIndex?: Opt<
    IdxBase & { readonly matchedFields: Strs; readonly missingLeadingFields: Strs }
  >;
  readonly allIndexes: readonly (IdxBase & { readonly createdInDb: boolean })[];
  readonly sizeCategory: number;
  readonly largeTable: boolean;
  readonly warnings: Strs;
  readonly antiPatterns: Strs;
  readonly recommendations: Strs;
}
interface SourceRef {
  readonly table: string;
  readonly env?: Opt<EnvStr>;
  readonly datasetId?: Opt<string>;
  readonly alias?: Opt<string>;
}
export interface SapDatasetQueryPlan {
  readonly kind: "fetch" | "compose" | "query" | (string & {});
  readonly nodes: readonly (SourceRef & {
    readonly rowCount: number;
    readonly where?: Opt<string>;
    readonly inFilterSummary?: Opt<string>;
    readonly indexCoverage?: Opt<SapDatasetIndexCoverage | null>;
    readonly subPlan?: Opt<SapDatasetQueryPlan | null>;
  })[];
  readonly joins?: Opt<
    readonly {
      readonly type: "inner" | "left" | "cross" | "right" | "full" | (string & {});
      readonly leftAlias: string;
      readonly rightAlias: string;
      readonly keys?: Opt<readonly { readonly leftColumn: string; readonly rightColumn: string }[]>;
    }[]
  >;
  readonly where?: Opt<Strs>;
  readonly groupBy?: Opt<Strs>;
  readonly aggregations?: Opt<Strs>;
  readonly having?: Opt<Strs>;
  readonly orderBy?: Opt<Strs>;
  readonly generatedSql?: Opt<string>;
}
export interface SapDatasetMetadata {
  readonly datasetId: string;
  readonly workspaceId?: Opt<string>;
  readonly tableName: string;
  readonly title?: Opt<string>;
  readonly env: EnvStr;
  readonly schema: readonly SapDatasetColumnSchema[];
  readonly primaryKey?: Opt<Strs>;
  readonly rowCount: number;
  readonly rfcCalls?: Opt<number>;
  readonly elapsedMs?: Opt<number>;
  readonly indexCoverage?: Opt<SapDatasetIndexCoverage | null>;
  readonly sources?: Opt<readonly SourceRef[]>;
  readonly queryPlan?: Opt<SapDatasetQueryPlan | null>;
  readonly derivedFrom?: Opt<Strs>;
  readonly derivedKind?: Opt<string>;
  readonly createdAt?: Opt<string>;
  readonly lastAccessedAt?: Opt<string>;
  readonly sizeBytes?: Opt<number>;
  readonly truncated?: Opt<boolean>;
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
  readonly value?: Opt<Scalar>;
  readonly values?: Opt<readonly Scalar[]>;
  readonly valueTo?: Opt<Scalar>;
}
interface ScopeReq {
  readonly workspaceId?: Opt<string>;
  readonly workspaceRoot?: Opt<string>;
  readonly datasetId: string;
}
interface QueryReq extends ScopeReq {
  readonly filters?: Opt<readonly SapDatasetFilter[]>;
  readonly search?: Opt<string>;
  readonly sortBy?: Opt<string>;
  readonly sortDir?: Opt<"asc" | "desc">;
}
interface TimedRes {
  readonly datasetId: string;
  readonly elapsedMs: number;
}
export interface SapDatasetPageRequest extends QueryReq {
  readonly offset?: Opt<number>;
  readonly limit?: Opt<number>;
}
export interface SapDatasetPageResult extends TimedRes {
  readonly table: string;
  readonly title?: Opt<string>;
  readonly env: EnvStr;
  readonly sources?: Opt<readonly SourceRef[]>;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly totalFiltered: number;
}
export type SapDatasetAggregateOp = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
export interface SapDatasetAggregateMetric {
  readonly field?: Opt<string>;
  readonly op: SapDatasetAggregateOp;
  readonly alias?: Opt<string>;
}
export interface SapDatasetAggregateRequest extends QueryReq {
  readonly groupBy?: Opt<Strs>;
  readonly metrics: readonly SapDatasetAggregateMetric[];
  readonly limit?: Opt<number>;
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
  readonly filters?: Opt<readonly SapDatasetFilter[]>;
  readonly globalSearch?: Opt<string>;
  readonly search?: Opt<string>;
  readonly limit?: Opt<number>;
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
  readonly maxBytes?: Opt<number>;
  readonly columns?: Opt<Strs>;
  readonly useLabels?: Opt<boolean>;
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
