package dataengine

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	CodeDeepTableUnsupported        = "SAP_DATA_DEEP_TABLE_UNSUPPORTED"
	CodeFieldTooWide                = "SAP_DATA_FIELD_TOO_WIDE"
	CodeUnindexedScanDenied         = "SAP_DATA_UNINDEXED_SCAN_DENIED"
	CodePRDRowLimitExceeded         = "SAP_DATA_PRD_ROW_LIMIT_EXCEEDED"
	CodeBenchmarkPRDForbidden       = "SAP_BENCHMARK_PRD_FORBIDDEN"
	CodeInvalidSQL                  = "SAP_DATA_INVALID_SQL"
	CodeDatasetNotFound             = "SAP_DATA_DATASET_NOT_FOUND"
	CodeInvalidArguments            = "SAP_DATA_INVALID_ARGUMENTS"
	CodeRFCBudgetExceeded           = "SAP_DATA_RFC_BUDGET_EXCEEDED"
	CodeWhereTooLong                = "SAP_DATA_WHERE_TOO_LONG"
	CodeQueryTimeout                = "SAP_DATA_QUERY_TIMEOUT"
	CodeMaterializeRowLimitExceeded = "MATERIALIZE_ROW_LIMIT_EXCEEDED"
	CodeCartesianExplosion          = "CARTESIAN_EXPLOSION"
	CodeLandscapeEnvUnknown         = "LANDSCAPE_ENV_UNKNOWN"
)

type deAbort struct{ err error }

func runChecked[T any](fn func() (T, error)) (res T, err error) {
	defer func() {
		if r := recover(); r != nil {
			if a, ok := r.(deAbort); ok {
				err = a.err
				return
			}
			panic(r)
		}
	}()
	return fn()
}
func abortIf(err error) {
	if err != nil {
		panic(deAbort{err})
	}
}
func must[T any](v T, err error) T { abortIf(err); return v }
func failIf(cond bool, code, format string, args ...any) {
	if cond {
		panic(deAbort{newError(code, format, args...)})
	}
}

type Error struct {
	Code, Message string
	Cause         error
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("%s [%s]", e.Message, e.Code)
}
func (e *Error) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.Code
}
func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}
func newError(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

type (
	TableReader interface {
		ReadTableDefinition(ctx context.Context, table string) (*TableDefinition, error)
		ReadTableData(ctx context.Context, req TableDataRequest) (*TableDataResult, error)
	}
	FieldDef struct {
		Position    int    `json:"position"`
		FieldName   string `json:"fieldname"`
		DataType    string `json:"datatype"`
		Length      int    `json:"leng"`
		Decimals    int    `json:"decimals"`
		Description string `json:"description,omitempty"`
		DomainName  string `json:"domname,omitempty"`
		DataElement string `json:"rollname,omitempty"`
		KeyFlag     bool   `json:"keyflag"`
	}
	TableDefinition struct {
		Name   string     `json:"name"`
		Fields []FieldDef `json:"fields"`
	}
	TableDataRequest struct {
		Table, Where string
		Fields       []string
		MaxRows      int
	}
	TableDataResult struct {
		Name   string              `json:"name"`
		Fields []string            `json:"fields"`
		Rows   []map[string]string `json:"rows"`
	}
	IndexInfo struct {
		Name        string   `json:"name"`
		DBIndex     string   `json:"dbIndex"`
		Primary     bool     `json:"primary"`
		Unique      bool     `json:"unique"`
		CreatedInDB bool     `json:"createdInDb"`
		Fields      []string `json:"fields"`
	}
	IndexMatch struct {
		Name                 string   `json:"name"`
		DBIndex              string   `json:"dbIndex"`
		Primary              bool     `json:"primary"`
		Unique               bool     `json:"unique"`
		Fields               []string `json:"fields"`
		MatchedFields        []string `json:"matchedFields"`
		MissingLeadingFields []string `json:"missingLeadingFields"`
	}
	IndexCoverageStatus string
	IndexCoverage       struct {
		Status          IndexCoverageStatus `json:"status"`
		MatchedIndex    *IndexMatch         `json:"matchedIndex,omitempty"`
		AllIndexes      []IndexInfo         `json:"allIndexes"`
		SizeCategory    int                 `json:"sizeCategory"`
		LargeTable      bool                `json:"largeTable"`
		Warnings        []string            `json:"warnings"`
		AntiPatterns    []string            `json:"antiPatterns"`
		Recommendations []string            `json:"recommendations"`
	}
	TableMetadata struct {
		Table         string           `json:"table"`
		Definition    *TableDefinition `json:"definition"`
		Indexes       []IndexInfo      `json:"indexes"`
		SizeCategory  int              `json:"sizeCategory"`
		TabkatUnknown bool             `json:"tabkatUnknown,omitempty"`
		Tabart        string           `json:"tabart,omitempty"`
		CachedAt      time.Time        `json:"cachedAt"`
	}
	ColumnSchema struct {
		Name        string `json:"name"`
		Label       string `json:"label,omitempty"`
		Description string `json:"description,omitempty"`
		SAPType     string `json:"sapType"`
		SQLiteType  string `json:"sqliteType"`
		Length      int    `json:"length"`
		Key         bool   `json:"key"`
	}
	DatasetSource struct {
		Table     string `json:"table"`
		Env       string `json:"env,omitempty"`
		DatasetID string `json:"datasetId,omitempty"`
		Alias     string `json:"alias,omitempty"`
	}
	DatasetQueryPlanNode struct {
		Alias           string            `json:"alias,omitempty"`
		Table           string            `json:"table"`
		Env             string            `json:"env,omitempty"`
		DatasetID       string            `json:"datasetId,omitempty"`
		RowCount        int               `json:"rowCount"`
		Where           string            `json:"where,omitempty"`
		InFilterSummary string            `json:"inFilterSummary,omitempty"`
		IndexCoverage   *IndexCoverage    `json:"indexCoverage,omitempty"`
		SubPlan         *DatasetQueryPlan `json:"subPlan,omitempty"`
	}
	DatasetQueryPlanJoinKey struct {
		LeftColumn  string `json:"leftColumn"`
		RightColumn string `json:"rightColumn"`
	}
	DatasetQueryPlanJoin struct {
		Type       string                    `json:"type"`
		LeftAlias  string                    `json:"leftAlias"`
		RightAlias string                    `json:"rightAlias"`
		Keys       []DatasetQueryPlanJoinKey `json:"keys,omitempty"`
	}
	DatasetQueryPlan struct {
		Kind         string                 `json:"kind"`
		Nodes        []DatasetQueryPlanNode `json:"nodes"`
		Joins        []DatasetQueryPlanJoin `json:"joins,omitempty"`
		Where        []string               `json:"where,omitempty"`
		GroupBy      []string               `json:"groupBy,omitempty"`
		Aggregations []string               `json:"aggregations,omitempty"`
		Having       []string               `json:"having,omitempty"`
		OrderBy      []string               `json:"orderBy,omitempty"`
		GeneratedSQL string                 `json:"generatedSql,omitempty"`
	}
	DatasetMetadata struct {
		DatasetID      string            `json:"datasetId"`
		WorkspaceID    string            `json:"workspaceId"`
		TableName      string            `json:"tableName"`
		Title          string            `json:"title,omitempty"`
		Env            string            `json:"env"`
		Schema         []ColumnSchema    `json:"schema"`
		PrimaryKey     []string          `json:"primaryKey"`
		RowCount       int               `json:"rowCount"`
		RFCCalls       int               `json:"rfcCalls"`
		ElapsedMs      int64             `json:"elapsedMs"`
		IndexCoverage  *IndexCoverage    `json:"indexCoverage,omitempty"`
		Sources        []DatasetSource   `json:"sources,omitempty"`
		QueryPlan      *DatasetQueryPlan `json:"queryPlan,omitempty"`
		DerivedFrom    []string          `json:"derivedFrom,omitempty"`
		DerivedKind    string            `json:"derivedKind,omitempty"`
		CreatedAt      time.Time         `json:"createdAt"`
		LastAccessedAt time.Time         `json:"lastAccessedAt"`
		SizeBytes      int64             `json:"sizeBytes"`
	}
	InFilter struct {
		Field  string   `json:"field"`
		Values []string `json:"values"`
	}
	FetchRequest struct {
		Table, Where         string
		Fields               []string
		InFilter             *InFilter
		MaxRows              int
		RefreshIndexMetadata bool
		ColumnLabels         map[string]string
	}
	FetchResult struct {
		DatasetID      string           `json:"datasetId"`
		Table          string           `json:"table"`
		Env            string           `json:"env"`
		Columns        []ColumnSchema   `json:"columns"`
		RowCount       int              `json:"rowCount"`
		Truncated      bool             `json:"truncated"`
		RFCCalls       int              `json:"rfcCalls"`
		ElapsedMs      int64            `json:"elapsedMs"`
		VerticalChunks int              `json:"verticalChunks"`
		InChunks       int              `json:"inChunks"`
		IndexCoverage  *IndexCoverage   `json:"indexCoverage"`
		SampleRows     []map[string]any `json:"sampleRows"`
		Warnings       []string         `json:"warnings"`
	}
	QueryDatasetRef struct {
		Alias     string `json:"alias"`
		DatasetID string `json:"datasetId"`
	}
	QueryRequest struct {
		DatasetID, SQL, Title string
		Datasets              []QueryDatasetRef
		Limit, MaxRows        int
		Materialize           bool
		ColumnLabels          map[string]string
	}
	QueryResult struct {
		DatasetIDs   []string         `json:"datasetIds"`
		Columns      []string         `json:"columns"`
		Rows         []map[string]any `json:"rows"`
		RowCount     int              `json:"rowCount"`
		Truncated    bool             `json:"truncated"`
		ElapsedMs    int64            `json:"elapsedMs"`
		DatasetID    string           `json:"datasetId,omitempty"`
		Table        string           `json:"table,omitempty"`
		Title        string           `json:"title,omitempty"`
		Env          string           `json:"env,omitempty"`
		Schema       []ColumnSchema   `json:"schema,omitempty"`
		Sources      []DatasetSource  `json:"sources,omitempty"`
		SampleRows   []map[string]any `json:"sampleRows,omitempty"`
		Materialized bool             `json:"materialized,omitempty"`
		Warnings     []string         `json:"warnings,omitempty"`
	}
	BenchmarkVariantInput struct {
		Name   string   `json:"name"`
		Where  string   `json:"where"`
		Fields []string `json:"fields,omitempty"`
	}
	BenchmarkRequest struct {
		Table                string
		Variants             []BenchmarkVariantInput
		MaxRows, Runs        int
		RefreshIndexMetadata bool
	}
	BenchmarkVariantResult struct {
		Name          string         `json:"name"`
		Where         string         `json:"where"`
		Fields        []string       `json:"fields"`
		P50Ms         float64        `json:"p50Ms"`
		P95Ms         float64        `json:"p95Ms"`
		MinMs         float64        `json:"minMs"`
		MaxMs         float64        `json:"maxMs"`
		AvgMs         float64        `json:"avgMs"`
		RowCount      int            `json:"rowCount"`
		RFCCalls      int            `json:"rfcCalls"`
		Speedup       float64        `json:"speedup"`
		IndexCoverage *IndexCoverage `json:"indexCoverage"`
	}
	BenchmarkResult struct {
		BenchmarkID string                   `json:"benchmarkId"`
		Table       string                   `json:"table"`
		Env         string                   `json:"env"`
		Runs        int                      `json:"runs"`
		MaxRows     int                      `json:"maxRows"`
		Winner      string                   `json:"winner"`
		Variants    []BenchmarkVariantResult `json:"variants"`
		Indexes     []IndexInfo              `json:"indexes"`
	}
	UIFilter struct {
		Field   string `json:"field"`
		Op      string `json:"op"`
		Value   any    `json:"value,omitempty"`
		Values  []any  `json:"values,omitempty"`
		ValueTo any    `json:"valueTo,omitempty"`
	}
	DatasetDistinctRequest struct {
		DatasetID, Field, GlobalSearch, Search string
		Filters                                []UIFilter
		Limit                                  int
	}
	DatasetDistinctValue struct {
		Value any `json:"value"`
		Count int `json:"count"`
	}
	DatasetDistinctResult struct {
		DatasetID     string                 `json:"datasetId"`
		Field         string                 `json:"field"`
		Values        []DatasetDistinctValue `json:"values"`
		TotalDistinct int                    `json:"totalDistinct"`
		Truncated     bool                   `json:"truncated"`
		ElapsedMs     int64                  `json:"elapsedMs"`
	}
	DatasetPageRequest struct {
		DatasetID, SortBy, SortDir, Search string
		Offset, Limit                      int
		Filters                            []UIFilter
	}
	DatasetPageResult struct {
		DatasetID     string           `json:"datasetId"`
		Table         string           `json:"table"`
		Title         string           `json:"title,omitempty"`
		Env           string           `json:"env"`
		Sources       []DatasetSource  `json:"sources,omitempty"`
		Columns       []ColumnSchema   `json:"columns"`
		Rows          []map[string]any `json:"rows"`
		Offset        int              `json:"offset"`
		Limit         int              `json:"limit"`
		TotalRows     int              `json:"totalRows"`
		TotalFiltered int              `json:"totalFiltered"`
		ElapsedMs     int64            `json:"elapsedMs"`
	}
	AggregateMetric struct {
		Field string `json:"field,omitempty"`
		Op    string `json:"op"`
		Alias string `json:"alias,omitempty"`
	}
	DatasetAggregateRequest struct {
		DatasetID, Search, SortBy, SortDir string
		GroupBy                            []string
		Metrics                            []AggregateMetric
		Filters                            []UIFilter
		Limit                              int
	}
	DatasetAggregateResult struct {
		DatasetID   string           `json:"datasetId"`
		GroupBy     []string         `json:"groupBy"`
		Columns     []string         `json:"columns"`
		Groups      []map[string]any `json:"groups"`
		TotalGroups int              `json:"totalGroups"`
		Truncated   bool             `json:"truncated"`
		ElapsedMs   int64            `json:"elapsedMs"`
	}
	DatasetExportRequest struct {
		DatasetID, Format, Search, SortBy, SortDir string
		Filters                                    []UIFilter
		MaxBytes                                   int
		Columns                                    []string
		UseLabels                                  bool
	}
	DatasetExportResult struct {
		DatasetID     string `json:"datasetId"`
		Format        string `json:"format"`
		Filename      string `json:"filename"`
		MimeType      string `json:"mimeType"`
		ContentBase64 string `json:"contentBase64"`
		ByteSize      int    `json:"byteSize"`
		RowCount      int    `json:"rowCount"`
		TotalFiltered int    `json:"totalFiltered"`
		Truncated     bool   `json:"truncated"`
		ElapsedMs     int64  `json:"elapsedMs"`
	}
)

const (
	CoveragePrimaryKey     IndexCoverageStatus = "primary_key"
	CoverageSecondaryIndex IndexCoverageStatus = "secondary_index"
	CoveragePartialIndex   IndexCoverageStatus = "partial_index"
	CoverageFullTableScan  IndexCoverageStatus = "full_table_scan"
)

func posOr[T ~int | ~int64](v, def T) T {
	if v <= 0 {
		return def
	}
	return v
}
func defaultNow(fn func() time.Time) func() time.Time {
	if fn == nil {
		return time.Now
	}
	return fn
}
func upperTrim(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }

func ParseTableDefinitionMap(m map[string]any) (*TableDefinition, error) {
	if m == nil {
		return nil, fmt.Errorf("empty table definition response")
	}
	rawFields, ok := m["fields"].([]any)
	if !ok {
		return nil, fmt.Errorf("table definition missing fields array")
	}
	fields := make([]FieldDef, 0, len(rawFields))
	for i, item := range rawFields {
		fm, _ := item.(map[string]any)
		fn := upperTrim(asString(fm["fieldname"]))
		if fm == nil || fn == "" {
			continue
		}
		kf, isBool := fm["keyflag"].(bool)
		if !isBool {
			rawKF := strings.TrimSpace(asString(fm["keyflag"]))
			kf = strings.EqualFold(rawKF, "X") || strings.EqualFold(rawKF, "true")
		}
		fields = append(fields, FieldDef{parseSAPInt(fm["position"], i+1), fn, upperTrim(asString(fm["datatype"])), parseSAPInt(fm["leng"], 0), parseSAPInt(fm["decimals"], 0), strings.TrimSpace(asString(fm["description"])), upperTrim(asString(fm["domname"])), upperTrim(asString(fm["rollname"])), kf})
	}
	return &TableDefinition{upperTrim(asString(m["name"])), fields}, nil
}

func ParseTableDataMap(m map[string]any) (*TableDataResult, error) {
	if m == nil {
		return nil, fmt.Errorf("empty table data response")
	}
	var fields []string
	switch rf := m["fields"].(type) {
	case []any:
		for _, f := range rf {
			if s := upperTrim(asString(f)); s != "" {
				fields = append(fields, s)
			}
		}
	case []string:
		fields = make([]string, len(rf))
		for i, s := range rf {
			fields[i] = upperTrim(s)
		}
	}
	rows := []map[string]string{}
	switch rr := m["rows"].(type) {
	case []any:
		rows = make([]map[string]string, 0, len(rr))
		for _, item := range rr {
			if rm, ok := item.(map[string]any); ok && rm != nil {
				row := make(map[string]string, len(rm))
				for k, v := range rm {
					row[upperTrim(k)] = asString(v)
				}
				rows = append(rows, row)
			}
		}
	case []map[string]string:
		rows = make([]map[string]string, 0, len(rr))
		for _, rm := range rr {
			row := make(map[string]string, len(rm))
			for k, v := range rm {
				row[upperTrim(k)] = v
			}
			rows = append(rows, row)
		}
	}
	return &TableDataResult{upperTrim(asString(m["name"])), fields, rows}, nil
}

func asString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		return strconv.FormatBool(x)
	default:
		return fmt.Sprint(v)
	}
}
func parseSAPInt(v any, fallback int) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	case string:
		if n, err := strconv.Atoi(strings.TrimSpace(x)); err == nil {
			return n
		}
	}
	return fallback
}
func NormalizeEnv(raw string) string {
	if v, ok := map[string]string{"DEV": "DEV", "DEV_DATA": "DEV_DATA", "SAND": "SAND", "SANDBOX": "SAND", "SBX": "SAND", "TEST": "TEST", "QAS": "TEST", "PRD": "PRD", "PROD": "PRD"}[upperTrim(raw)]; ok {
		return v
	}
	return "UNKNOWN"
}
