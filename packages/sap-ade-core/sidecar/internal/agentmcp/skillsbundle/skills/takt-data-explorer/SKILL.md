---
name: takt-data-explorer
description: "Focused SAP data exploration, SE16 table extraction, multi-table JOIN reconciliation, lookup enrichment (T001W, MAKT, DD07T), GROUP BY and window aggregations, and WHERE benchmarking across DEV/TEST/PRD through sap-ade MCP (sap_table_definition, sap_table_data, sap_dataset_fetch, sap_dataset_transform, sap_query_benchmark) with pre-flight index coverage and engine error recovery."
---

# SAP Data Explorer

Use this skill for pure SAP data tasks across `DEV`, `TEST`, and `PRD` through the bound `sap-ade` MCP server: `SE16`-style table extracts, multi-table reconciliations (`JOIN`), master/text/domain lookup enrichment (`T001W`, `MAKT`, `DD07T`, `ZTAB_*`), aggregations (`GROUP BY`, `HAVING`, window functions), and `WHERE` clause benchmarking.

For ABAP source code, where-used, enhancements, transports, or `ST22` dump diagnosis, use `takt-investigation` (`skill://takt/takt-investigation`). For edits and publication in `DEV`, use `takt-workflow` (`skill://takt/takt-workflow`).

## 1. Session & Environment Setup

1. Confirm `sap_task_context` (`bound == true`) before running data queries. Follow `takt-workflow` if the thread needs binding or switching via `sap_bind_system`.
2. Always pass `targetEnv: "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD"` consistently across metadata, fetch, and benchmark calls. Use clean `DEV`, `DEV-D`, `SAND`, `TEST`, and `PRD` labels only — **never** attach client numbers.
3. **Mandatory `?env=` in table deep links:** Every `sap://table/...` link in replies MUST include `env=TEST|DEV|SAND|PRD` without client numbers, for example:
   - `[MARA](sap://table/MARA?env=TEST&mode=data)`
   - `[ZTAB_ITEMS](sap://table/ZTAB_ITEMS?env=DEV&mode=struct)`

## 2. Tool Selection Decision Tree

| Need                                                                                                                                                       | Preferred Tool(s)                                              | When & Why                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Point lookup / small check** (`<= 50` rows, single table, narrow projection)                                                                             | `sap_table_definition` -> `sap_table_data`                     | Low-overhead single RFC read. Always wait for `sap_table_definition` before calling `sap_table_data` (never in parallel).                                                                                   |
| **Primary path:** `> 50` rows, multi-table `JOIN` reconciliation, lookup enrichment (`T001W`, `MAKT`, `DD07T`), filtering, sorting, or standard `GROUP BY` | `sap_dataset_fetch` + `sap_dataset_transform(mode: "compose")` | Materializes bounded SAP extracts in local SQLite (`query_only`) as compact `datasetId` passports (`<= 6–8 KiB`) and composes them declaratively into one final materialized `datasetId` with full lineage. |
| **Advanced local SQL:** `CTE` (`WITH`), `UNION` / `UNION ALL`, window functions (`OVER (...)`), or complex `HAVING` / subqueries                           | `sap_dataset_fetch` + `sap_dataset_transform(mode: "query")`   | Runs read-only SQLite SQL over fetched `datasetId` handles; pass `materialize: true` to persist a new `datasetId` with lineage for native UI inspection.                                                    |
| **Benchmarking 2–5 `WHERE` clauses, projections, or index paths** on `TEST` / `DEV`                                                                        | `sap_query_benchmark`                                          | Produces reproducible wall-clock `p50`/`p95`, row counts, RFC call counts, and index coverage. Forbidden on `PRD`.                                                                                          |

## 3. Clean Output & Column Labels

- **Compact passports & native UI cards:** `sap_dataset_fetch` and `sap_dataset_transform` return compact `datasetId` passports (`<= 6–8 KiB`); the host renders native dataset/benchmark cards directly from tool outputs without HTML iframes.
- **Human-readable column labels:** Pass clear human-readable column labels (in the user's language) via `columnLabels` (in `sap_dataset_fetch` / `sap_dataset_transform`), per-item `label` (on `select` / `computedColumns` / `aggregations` in `sap_dataset_transform(mode: "compose")`), or quoted SQL aliases like `AS "Order Amount"` in `sap_dataset_transform(mode: "query")` — the engine preserves the human alias in `schema[].label` while keeping a safe SQLite column identifier. DDIC descriptions are preserved automatically as fallback headers.

## 4. Environment Guardrails (`DEV / TEST / PRD`) & Index Discipline

| Environment        | Access Mode                                                                       | Unindexed Scan Policy                                                                                           | Row Budget                                                         | `sap_query_benchmark`        |
| ------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------- |
| **`PRD`**          | Read-only, capability-gated (`LANDSCAPE_CAPABILITY_DENIED` respected immediately) | **Hard block** on unindexed scans                                                                               | Strict **`<= 500` rows** (if table read capability is enabled)     | **Forbidden**                |
| **`TEST`**         | Strictly read-only (`targetEnv: "TEST"`)                                          | **Limit `maxRows <= 100`** on unindexed scans (blocked when `maxRows > 100`; require selective indexed `WHERE`) | Default **`<= 5,000` rows** (max **`50,000`** on explicit request) | **Allowed** (primary target) |
| **`DEV` / `SAND`** | Read + write/sandbox tier (`targetEnv: "DEV"` / `"SAND"`)                         | **Warning + automatic cap `maxRows <= 500`** on unindexed scans                                                 | Default **`<= 5,000` rows** (max **`50,000`** on explicit request) | **Allowed**                  |

- **Respect `LANDSCAPE_CAPABILITY_DENIED` immediately:** Never try to bypass or work around a disabled capability on `PRD` or `TEST`.
- **Pre-flight index coverage (`IndexAnalyzer`):** Verify keys and real DB indexes (`DD03L`, `DD12L` with `DBINDEX != ''`, `DD17S` ordered by `POSITION`, `DD09L` `TABKAT`) via `sap_table_definition` or `sap_dataset_fetch` before heavy reads.
- **Split cross-field `OR` into local `UNION`:** Never send `OR` across different fields to SAP RFC reads; fetch each selective indexed branch with `sap_dataset_fetch` and combine them locally with `UNION` / `UNION ALL` in `sap_dataset_transform(mode: "query", materialize: true)`.
- **Avoid unsupported reads:** Never read `STRG`/`RSTR` (`STRING`/`RAWSTRING`) tables via `RFC_READ_TABLE` (risk of `ASSIGN_CASTING_ILLEGAL_CAST`), and never query `REPOSRC`/`REPOTEXT`/`REPOLOAD` for ABAP source.

## 5. Engine Error Recovery

React deterministically when the Data Engine returns a structured error code:

- **`CARTESIAN_EXPLOSION`:** A `JOIN` produced uncontrolled row multiplication (missing join key or many-to-many lookup). Inspect join keys, add missing equality predicates (for example `SPRAS` on `MAKT` or `DOMNAME` + `DDLANGUAGE` + `DOMVALUE_L` on `DD07T`), deduplicate or pre-aggregate lookup datasets, and re-run `sap_dataset_transform`.
- **`MATERIALIZE_ROW_LIMIT_EXCEEDED`:** The composed or materialized SQL result exceeds the materialization row cap. Tighten `WHERE` filters, pre-aggregate with `GROUP BY`, apply `LIMIT` / top-N ranking, or narrow the upstream `sap_dataset_fetch` before retrying with `materialize: true`.
- **`SAP_DATA_QUERY_TIMEOUT`:** An SAP RFC extraction or local SQL query exceeded its time budget. Check `indexCoverage` (`DD12L` `DBINDEX != ''`), switch to a leading-index `WHERE` predicate, split `OR` conditions into indexed fetches + local `UNION`, narrow `fields`, or lower `maxRows`.

Read [query constraints](references/query-constraints.md) for the complete `IndexAnalyzer` rules, sidecar protections, `sap_dataset_transform` details, and `sap_table_data` limits.

## 6. Reporting Completeness

Always state:

- Target environment (`DEV`, `TEST`, or `PRD`), applied `WHERE` filters, projected fields, and row/truncation limits.
- Materialized `datasetId` and `sap://table/<TABLE>?env=<ENV>&mode=data|struct` deep links.
- Explicit **sampled / partial** labeling whenever results hit `maxRows` or are unordered `sap_table_data` pages.
