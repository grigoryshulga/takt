import type { SapEnvironment } from "../core/models";

/** Column schema descriptor returned by `sap.dataset.meta` and `sap.dataset.page`. */
export interface SapDatasetColumnSchema {
  readonly name: string;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
  readonly sapType: string;
  readonly sqliteType: "INTEGER" | "REAL" | "TEXT" | (string & {});
  readonly length: number;
  readonly key: boolean;
}

/** Lineage entry describing one upstream SAP table or dataset. */
export interface SapDatasetSource {
  readonly table: string;
  readonly env?: SapEnvironment | (string & {}) | undefined;
  readonly datasetId?: string | undefined;
  readonly alias?: string | undefined;
}

/** One DDIC index entry returned by pre-flight index inspection. */
export interface SapDatasetIndexInfo {
  readonly name: string;
  readonly dbIndex: string;
  readonly primary: boolean;
  readonly unique: boolean;
  readonly createdInDb: boolean;
  readonly fields: readonly string[];
}

/** Best matching active DB index for a WHERE predicate. */
export interface SapDatasetIndexMatch {
  readonly name: string;
  readonly dbIndex: string;
  readonly primary: boolean;
  readonly unique: boolean;
  readonly fields: readonly string[];
  readonly matchedFields: readonly string[];
  readonly missingLeadingFields: readonly string[];
}

/** Pre-flight index coverage classification. */
export type SapDatasetIndexCoverageStatus =
  | "primary_key"
  | "secondary_index"
  | "partial_index"
  | "full_table_scan";

/** Pre-flight index coverage report attached to dataset metadata and QueryPlan nodes. */
export interface SapDatasetIndexCoverage {
  readonly status: SapDatasetIndexCoverageStatus;
  readonly matchedIndex?: SapDatasetIndexMatch | undefined;
  readonly allIndexes: readonly SapDatasetIndexInfo[];
  readonly sizeCategory: number;
  readonly largeTable: boolean;
  readonly warnings: readonly string[];
  readonly antiPatterns: readonly string[];
  readonly recommendations: readonly string[];
}

/** Source table or upstream dataset node in a structured QueryPlan. */
export interface SapDatasetQueryPlanNode {
  readonly alias?: string | undefined;
  readonly table: string;
  readonly env?: SapEnvironment | (string & {}) | undefined;
  readonly datasetId?: string | undefined;
  readonly rowCount: number;
  readonly where?: string | undefined;
  readonly inFilterSummary?: string | undefined;
  readonly indexCoverage?: SapDatasetIndexCoverage | null | undefined;
  readonly subPlan?: SapDatasetQueryPlan | null | undefined;
}

/** Equality join key pair between left and right aliases. */
export interface SapDatasetQueryPlanJoinKey {
  readonly leftColumn: string;
  readonly rightColumn: string;
}

/** Join edge between two source aliases in a structured QueryPlan. */
export interface SapDatasetQueryPlanJoin {
  readonly type: "inner" | "left" | "cross" | "right" | "full" | (string & {});
  readonly leftAlias: string;
  readonly rightAlias: string;
  readonly keys?: readonly SapDatasetQueryPlanJoinKey[] | undefined;
}

/** Structured execution and lineage plan persisted in `DatasetMetadata.queryPlan`. */
export interface SapDatasetQueryPlan {
  readonly kind: "fetch" | "compose" | "query" | (string & {});
  readonly nodes: readonly SapDatasetQueryPlanNode[];
  readonly joins?: readonly SapDatasetQueryPlanJoin[] | undefined;
  readonly where?: readonly string[] | undefined;
  readonly groupBy?: readonly string[] | undefined;
  readonly aggregations?: readonly string[] | undefined;
  readonly having?: readonly string[] | undefined;
  readonly orderBy?: readonly string[] | undefined;
  readonly generatedSql?: string | undefined;
}

/** Dataset metadata returned by `sap.dataset.meta`. */
export interface SapDatasetMetadata {
  readonly datasetId: string;
  readonly workspaceId?: string | undefined;
  readonly tableName: string;
  readonly title?: string | undefined;
  readonly env: SapEnvironment | (string & {});
  readonly schema: readonly SapDatasetColumnSchema[];
  readonly primaryKey?: readonly string[] | undefined;
  readonly rowCount: number;
  readonly rfcCalls?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly indexCoverage?: SapDatasetIndexCoverage | null | undefined;
  readonly sources?: readonly SapDatasetSource[] | undefined;
  readonly queryPlan?: SapDatasetQueryPlan | null | undefined;
  readonly derivedFrom?: readonly string[] | undefined;
  readonly derivedKind?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly lastAccessedAt?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly truncated?: boolean | undefined;
}

/** Supported column filter operators for direct `sap.dataset.*` RPCs. */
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

export type SapDatasetFilterScalar = string | number | boolean;

/** Structured column filter passed to `sap.dataset.{page,aggregate,distinct,export}`. */
export interface SapDatasetFilter {
  readonly field: string;
  readonly op: SapDatasetFilterOp;
  readonly value?: SapDatasetFilterScalar | undefined;
  readonly values?: readonly SapDatasetFilterScalar[] | undefined;
  readonly valueTo?: SapDatasetFilterScalar | undefined;
}

export interface SapDatasetMetaRequest {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
}

export interface SapDatasetPageRequest {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly search?: string | undefined;
}

export interface SapDatasetPageResult {
  readonly datasetId: string;
  readonly table: string;
  readonly title?: string | undefined;
  readonly env: SapEnvironment | (string & {});
  readonly sources?: readonly SapDatasetSource[] | undefined;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly totalFiltered: number;
  readonly elapsedMs: number;
}

export type SapDatasetAggregateOp = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

export interface SapDatasetAggregateMetric {
  readonly field?: string | undefined;
  readonly op: SapDatasetAggregateOp;
  readonly alias?: string | undefined;
}

export interface SapDatasetAggregateRequest {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
  readonly groupBy?: readonly string[] | undefined;
  readonly metrics: readonly SapDatasetAggregateMetric[];
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly search?: string | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly limit?: number | undefined;
}

export interface SapDatasetAggregateResult {
  readonly datasetId: string;
  readonly groupBy: readonly string[];
  readonly columns: readonly string[];
  readonly groups: readonly Readonly<Record<string, unknown>>[];
  readonly totalGroups: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

export interface SapDatasetDistinctRequest {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
  readonly field: string;
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly globalSearch?: string | undefined;
  readonly search?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SapDatasetDistinctValue {
  readonly value: unknown;
  readonly count: number;
}

export interface SapDatasetDistinctResult {
  readonly datasetId: string;
  readonly field: string;
  readonly values: readonly SapDatasetDistinctValue[];
  readonly totalDistinct: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

export type SapDatasetExportFormat = "csv" | "tsv" | "json" | "xlsx";

export interface SapDatasetExportRequest {
  readonly workspaceId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly datasetId: string;
  readonly format: SapDatasetExportFormat;
  readonly filters?: readonly SapDatasetFilter[] | undefined;
  readonly search?: string | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly maxBytes?: number | undefined;
  readonly columns?: readonly string[] | undefined;
  readonly useLabels?: boolean | undefined;
}

export interface SapDatasetExportResult {
  readonly datasetId: string;
  readonly format: SapDatasetExportFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly contentBase64: string;
  readonly byteSize: number;
  readonly rowCount: number;
  readonly totalFiltered: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

export type SapDataExplorerSurface = "card" | "panel" | "fullscreen";

export type SapDataExplorerTab = "data" | "groupby" | "plan";

export interface SapDataExplorerSort {
  readonly column: string;
  readonly dir: "asc" | "desc";
}

export interface SapDataExplorerColumnPrefs {
  readonly orderedCols: readonly string[];
  readonly hiddenCols: readonly string[];
}

export interface SapDataExplorerMetricDraft {
  readonly id: string;
  readonly op: SapDatasetAggregateOp;
  readonly field?: string | undefined;
  readonly alias?: string | undefined;
}

declare module "../core/sapRpcTypes" {
  interface SapRpcMethodMap {
    "sap.dataset.meta": {
      readonly input: SapDatasetMetaRequest;
      readonly output: SapDatasetMetadata;
    };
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
