package agentmcp

const (
	ToolDatasetFetch     = "sap_dataset_fetch"
	ToolDatasetTransform = "sap_dataset_transform"
	ToolQueryBenchmark   = "sap_query_benchmark"
)

func buildDataEngineToolDefinitions(dictName, csvFields jObj) []*toolDefinition {
	fPat, uiCol := `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$`, jStr(80, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	aggCol, fieldsAny := jStr(80, `^(?:\*|(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]{0,63})$`), jAny(jStrArr(30, fPat, 100), csvFields)
	dsID, alias, outAlias := jStr(24, `^ds_[a-f0-9]{16}$`), jStr(64, `^[A-Za-z_][A-Za-z0-9_]{0,63}$`), jStr(64, `^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	dataEnv, colLabels := jStr(10, `^(?i)(DEV|DEV_DATA|SAND|SANDBOX|SBX|TEST|PRD)$`), jObj{"type": "object", "additionalProperties": true}
	scalar := jAny(jStr0(512, ""), jObj{"type": "number"}, jBool())
	return []*toolDefinition{
		makeTool(ToolDatasetFetch, "Fetch SAP table rows into an ephemeral local SQLite dataset with DDIC/index analysis, vertical split, IN-list chunking, and PK pagination.", jObj{
			"table": dictName, "fields": fieldsAny, "maxRows": jInt(1, 50000), "targetEnv": dataEnv, "columnLabels": colLabels,
			"where": jStr0(65536, `^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$`), "profileId": jStr(128, `^[^\s\x00-\x1f\x7f]+$`), "refreshIndexMetadata": jBool(),
			"inFilter": jStrict(jObj{"field": jStr(30, fPat), "values": jArr(jStr0(70, ""), 1, 5000)}, "field", "values"),
		}, "table"),
		makeTool(ToolDatasetTransform, "Transform local SQLite datasets (0 SAP RFC calls): mode=\"query\" runs read-only SQLite SQL; mode=\"compose\" declaratively joins, filters, groups, aggregates, and sorts 1..10 sources[].", jObj{
			"mode": jEnum("query", "compose"), "limit": jInt(1, 50000), "maxRows": jInt(1, 50000), "title": jStr0(160, ""), "columnLabels": colLabels,
			"materialize": jBool(), "sql": jStr(16384, ""), "datasetId": dsID,
			"datasets":        jArr(jStrict(jObj{"alias": alias, "datasetId": dsID}, "alias", "datasetId"), 1, 10),
			"sources":         jArr(jStrict(jObj{"datasetId": dsID, "alias": alias}, "datasetId", "alias"), 1, 10),
			"joins":           jArr(jStrict(jObj{"type": jEnum("inner", "left", "cross"), "left": alias, "right": alias, "on": jArr(jStrict(jObj{"leftColumn": uiCol, "rightColumn": uiCol}, "leftColumn", "rightColumn"), 0, 20)}, "type", "left", "right"), 0, 9),
			"where":           jArr(jStrict(jObj{"source": alias, "column": uiCol, "value": scalar, "values": jArr(scalar, 0, 1000), "valueTo": scalar, "op": jEnum("eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains", "starts_with", "ends_with", "is_null", "not_null", "between")}, "column", "op"), 0, 50),
			"select":          jArr(jStrict(jObj{"source": alias, "column": uiCol, "alias": outAlias, "label": jStr0(120, "")}, "column"), 0, 100),
			"computedColumns": jArr(jStrict(jObj{"alias": outAlias, "expr": jStr(2048, ""), "label": jStr0(120, "")}, "alias", "expr"), 0, 30),
			"groupBy":         jArr(jAny(jStrict(jObj{"source": alias, "column": uiCol}, "column"), jStr(145, `^(?:[A-Za-z_][A-Za-z0-9_]{0,63}\.)?(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]{0,63}$`)), 0, 20),
			"aggregations":    jArr(jStrict(jObj{"op": jEnum("count", "count_distinct", "sum", "avg", "min", "max", "group_concat"), "source": alias, "column": aggCol, "alias": outAlias, "label": jStr0(120, ""), "separator": jStr0(16, "")}, "op"), 0, 30),
			"having":          jArr(jStrict(jObj{"column": uiCol, "op": jEnum("eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "is_null", "not_null"), "value": scalar, "values": jArr(scalar, 0, 500)}, "column", "op"), 0, 20),
			"orderBy":         jArr(jStrict(jObj{"source": alias, "column": uiCol, "dir": jEnum("asc", "desc")}, "column"), 0, 20),
		}, "mode"),
		makeTool(ToolQueryBenchmark, "Benchmark 2..5 SAP WHERE/projection variants on DEV or TEST (forbidden on PRD) with index coverage, latency, and winner selection.", jObj{
			"table": dictName, "maxRows": jInt(1, 500), "runs": jInt(1, 5), "targetEnv": dataEnv, "refreshIndexMetadata": jBool(),
			"variants": jArr(jStrict(jObj{"name": jStr(80, ""), "fields": fieldsAny, "where": jStr0(2048, `^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$`)}, "name", "where"), 2, 5),
		}, "table", "variants"),
	}
}
func buildDataEngineOutputSchemas() map[string]schemaObj {
	indexInfo := sDef("name! dbIndex! primary!:b unique!:b createdInDb!:b fields!:[s]")
	indexCov := sDef("status!:e(primary_key|secondary_index|partial_index|full_table_scan) sizeCategory!:i0 largeTable!:b warnings!:[s] antiPatterns!:[s] recommendations!:[s]", schemaObj{
		"matchedIndex": sDef("name! dbIndex! primary!:b unique!:b fields!:[s] matchedFields!:[s] missingLeadingFields!:[s]"), "allIndexes!": sArray(indexInfo),
	})
	dsSource, colSchema := sDef("table! env:env datasetId alias"), sDef("name! label description sapType! sqliteType!:e(INTEGER|REAL|TEXT) length!:i0 key!:b")
	qOut := sDef("datasetIds!:[s] columns!:[s] rows!:[o] rowCount!:i0 truncated!:b elapsedMs!:i0 datasetId table title env:env sampleRows:[o] materialized:b warnings:[s]", schemaObj{"schema": sArray(colSchema), "sources": sArray(dsSource)})
	cOut := sDef("datasetId table! title! env!:env rowCount!:i0 truncated!:b elapsedMs!:i0 sampleRows!:[o] rows!:[o] materialized!:b generatedSql! warnings!:[s]", schemaObj{"sources!": sArray(dsSource), "columns!": sArray(colSchema)})
	return map[string]schemaObj{
		ToolDatasetFetch:     sWrap("datasetId! table! env!:env rowCount!:i0 truncated!:b rfcCalls!:i0 elapsedMs!:i0 verticalChunks!:i1 inChunks!:i1 sampleRows!:[o] warnings!:[s]", schemaObj{"columns!": sArray(colSchema), "indexCoverage!": indexCov}),
		ToolDatasetTransform: wrapToolOutputSchema(sCombine("anyOf", qOut, cOut)),
		ToolQueryBenchmark: sWrap("benchmarkId! table! env!:e(DEV|DEV_DATA|SAND|TEST) runs!:i1 maxRows!:i1 winner!", schemaObj{
			"variants!": sArr("name! where! fields!:[s] p50Ms!:n p95Ms!:n minMs!:n maxMs!:n avgMs!:n rowCount!:i0 rfcCalls!:i0 speedup!:n", schemaObj{"indexCoverage!": indexCov}), "indexes!": sArray(indexInfo),
		}),
	}
}
