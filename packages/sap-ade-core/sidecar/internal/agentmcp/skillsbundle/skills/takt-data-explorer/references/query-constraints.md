# SAP Data Explorer: Query Constraints, Data Engine & Error Handling

## Tool Selection Decision Tree

Choose the query tool based on row volume, analytical complexity, and target environment:

| Scenario                                                                                                                                                                                             | Tool(s)                                                        | Key Characteristics                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Point lookup / small bounded check** (`<= 50` rows, single table, narrow projection)                                                                                                               | `sap_table_definition` -> `sap_table_data`                     | Single direct RFC read. Always run `sap_table_definition` first and wait for its result; never call them in parallel.                                                     |
| **Primary analytical path:** `> 50` rows, multi-table reconciliations (`JOIN`), lookup enrichment (`T001W`, `MAKT`, `DD07T`, `ZTAB_*`), filtering, sorting, or standard `GROUP BY` on `TEST` / `DEV` | `sap_dataset_fetch` + `sap_dataset_transform(mode: "compose")` | Fetches bounded extracts into local SQLite (`query_only`) as compact `datasetId` passports (`<= 6–8 KiB`) and composes one final materialized `datasetId` with lineage.   |
| **Advanced SQL analytics:** `CTE` (`WITH`), `UNION` / `UNION ALL`, window functions (`OVER (...)`), or complex `HAVING` / subqueries                                                                 | `sap_dataset_fetch` + `sap_dataset_transform(mode: "query")`   | Runs read-only SQLite SQL locally over fetched `datasetId` handles (default 100-row LLM preview cap). Pass `materialize: true` to persist a new `datasetId` with lineage. |
| **Comparing 2–5 `WHERE` clauses, projections, or access strategies** on `TEST` / `DEV` before writing ABAP `SELECT` code                                                                             | `sap_query_benchmark`                                          | Runs controlled trials and reports reproducible wall-clock `p50`/`p95`, row counts, RFC call counts, and index coverage breakdown. Forbidden on `PRD`.                    |

## SAP Data Engine (`sap_dataset_fetch`, `sap_dataset_transform`, `sap_query_benchmark`)

### Compact `datasetId` & Local SQLite (`query_only`)

- **`sap_dataset_fetch`** materializes a bounded SAP table extract into a local SQLite database opened in `query_only` mode and returns only a **compact passport (`<= 6–8 KiB`)**:
  - `datasetId`, resolved SQLite schema, `rowCount`, elapsed time, RFC call count, `indexCoverage` summary, and 5–10 sample rows.
  - Raw rows are **not** dumped into LLM context.
- **`sap_dataset_transform(mode: "compose")`** is the primary declarative path for joining a base dataset with lookup/fact datasets (`sources[]`, `joins[]`, `where[]`, `select[]`, `computedColumns[]`, `groupBy[]`, `aggregations[]`, `having[]`, `orderBy[]`) into **one final materialized `datasetId`** with tracked lineage.
- **`sap_dataset_transform(mode: "query")`** runs arbitrary read-only SQLite queries (`CTE`, `UNION` / `UNION ALL`, window functions such as `ROW_NUMBER() OVER (...)`, `JOIN`, `GROUP BY`, `HAVING`) locally against fetched `datasetId` handles with a **default 100-row LLM output cap**, achieving **zero redundant SAP RFC round-trips** and **95–98% token savings**. Pass `materialize: true` to persist a new `datasetId` with lineage.
- **Automatic sidecar protections in `sap_dataset_fetch`:**
  - **Pre-flight unsupported-type rejection:** Rejects tables or columns with `STRG`/`RSTR` (`STRING`/`RAWSTRING`) and `>512B` fields (such as `LRAW`) before issuing RFC reads.
  - **Automatic vertical split:** Projections wider than 512 bytes are automatically split into narrow key-aligned slices and merged by primary key (PK) in SQLite.
  - **Automatic field ordering:** Places wide text columns last in each RFC slice to prevent `|` delimiter shifts.
  - **Automatic `IN (...)` chunking:** Splits large `IN (...)` lists to respect both the 72-byte UTF-8 `OPTIONS` line limit and the 2048-character total `WHERE` clause limit.
  - **Keyset pagination by PK:** For `> 500` rows, paginates deterministically by primary key rather than `ROWSKIPS`, avoiding skipped or duplicated rows from unordered offsets.

### Query Benchmarking (`sap_query_benchmark`)

- Use `sap_query_benchmark` on `TEST` or `DEV` to compare 2–5 candidate `WHERE` clauses, field projections, or index access paths before implementing ABAP `SELECT` logic.
- Reports reproducible wall-clock `p50`/`p95` latencies, returned row counts, RFC call counts, and per-candidate `indexCoverage` breakdown.
- **Never** run `sap_query_benchmark` against `PRD`.

## Engine Error Codes & Recovery Playbook

| Error Code                           | Root Cause                                                                                                                                                           | Required Recovery Action                                                                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`CARTESIAN_EXPLOSION`**            | Join cardinality exploded due to missing join predicates or non-unique lookup keys (e.g., joining `MAKT` without `SPRAS` or `DD07T` without `DOMNAME`/`DDLANGUAGE`). | Add full key join predicates, filter lookup tables by language/domain before joining, or deduplicate/pre-aggregate the right-hand dataset, then retry `sap_dataset_transform`.                                              |
| **`MATERIALIZE_ROW_LIMIT_EXCEEDED`** | The result set being materialized by `sap_dataset_transform` exceeded the engine's materialization row cap.                                                          | Add selective `WHERE` filters, pre-aggregate via `GROUP BY`, apply `LIMIT` / top-N ranking, or tighten the upstream `sap_dataset_fetch` budget before materializing.                                                        |
| **`SAP_DATA_QUERY_TIMEOUT`**         | SAP RFC extraction or local SQLite execution exceeded its timeout threshold.                                                                                         | Inspect `indexCoverage`, rewrite `WHERE` to use a leading PK or created secondary index (`DD12L.DBINDEX != ''`), split cross-field `OR` into separate indexed fetches + local `UNION`, narrow `fields`, or lower `maxRows`. |
| **`LANDSCAPE_CAPABILITY_DENIED`**    | Target environment policy (`PRD` or `TEST`) disables the requested tool/capability.                                                                                  | Stop immediately, report the disabled capability to the user, and never attempt workarounds.                                                                                                                                |

## Mandatory Pre-Flight Index Coverage Analysis (`IndexAnalyzer`)

Before executing heavy table reads (`sap_dataset_fetch`, `sap_query_benchmark`, or large `sap_table_data` checks), verify index coverage through `IndexAnalyzer` DDIC metadata:

- **`DD03L`:** Primary key and field metadata (via `sap_table_definition`).
- **`DD12L`:** Secondary index headers — **strictly filter `DBINDEX != ''`** to distinguish indexes actually created in the database from DDIC-only definitions that do not exist physically.
- **`DD17S`:** Secondary index fields ordered by `POSITION` to verify leftmost prefix matching.
- **`DD09L`:** `TABKAT` size category to distinguish small lookup/customizing tables from large transactional tables.

### Handling `indexCoverage` Warnings and Common Anti-Patterns

When `indexCoverage` reports a full table scan or weak selectivity, refine the `WHERE` clause before fetching. Watch for these anti-patterns:

- **Leading wildcard `LIKE '%...'`:** Prevents B-tree index range scans; anchor a prefix or filter on a leading key/index column.
- **Inequality `<>` / `NE`:** Usually disables index seek on that column; rewrite with positive equality/`IN` predicates where possible.
- **`OR` across different fields:** Often forces a full table scan; split into separate selective indexed `sap_dataset_fetch` calls and combine locally with `UNION` / `UNION ALL` in `sap_dataset_transform(mode: "query", materialize: true)`.
- **Uncreated `DBINDEX`:** An index present in `DD12L` with empty `DBINDEX` exists only in DDIC metadata, not in the database — treat it as unavailable.
- **`STRG`/`RSTR` tables:** Never read tables containing `STRING` (`STRG`) or `RAWSTRING` (`RSTR`) fields through `RFC_READ_TABLE`; even narrow projections can trigger an `ASSIGN_CASTING_ILLEGAL_CAST` short dump.

## Environment Guardrails (`DEV / TEST / PRD`) & Deep Links

Always pass `targetEnv: "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD"` consistently across metadata and data calls, and use clean environment labels (never attach client numbers):

| Environment        | Access Mode                                                                       | Unindexed Scan Policy                                                                                       | Row Budget                                                              | `sap_query_benchmark`                                                           |
| ------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **`PRD`**          | Read-only, capability-gated (`LANDSCAPE_CAPABILITY_DENIED` respected immediately) | **Hard block** on unindexed scans                                                                           | Strict **`<= 500` rows** (only if table read capability is enabled)     | **Forbidden** — never run against `PRD`                                         |
| **`TEST`**         | Strictly read-only (`targetEnv: "TEST"`)                                          | **Unindexed scan limit `maxRows <= 100`** (blocked when `maxRows > 100`; require selective indexed `WHERE`) | Default **`<= 5,000` rows** (max **`50,000` rows** on explicit request) | **Allowed** (primary target with `sap_dataset_fetch` + `sap_dataset_transform`) |
| **`DEV` / `SAND`** | Read + write/sandbox tier (`targetEnv: "DEV"` / `"SAND"`)                         | **Warning + automatic cap `maxRows <= 500`** on unindexed scans                                             | Default **`<= 5,000` rows** (max **`50,000` rows** on explicit request) | **Allowed**                                                                     |

- **Table deep links:** Always include `?env=TEST|DEV|SAND|PRD` (never client numbers):
  - `sap://table/MARA?env=TEST&mode=data`
  - `sap://table/T001W?env=TEST&fields=WERKS,NAME1&maxRows=50&mode=data`
  - `sap://table/ZTAB_ORDERS?env=DEV&mode=struct`

## Direct `sap_table_data` Constraints (`<= 50` Rows / Point Lookups)

### Mandatory Two-Step Order

1. Call `sap_table_definition` first and wait for the returned metadata (real field names, ABAP/DDIC types, lengths, and key flags).
2. Construct `sap_table_data` only from those verified fields. Never issue `sap_table_definition` and `sap_table_data` in parallel. Pass `targetEnv: "TEST"` (or `"DEV"` / `"PRD"`) consistently to both calls.

### Row Size Limit and Unsupported Types

- **512-byte row limit:** `RFC_READ_TABLE` enforces a 512-byte output row limit including separators and encoding overhead. Always request a narrow `fields` projection (typically keys plus only the columns needed). For wide projections, prefer `sap_dataset_fetch` (which automates vertical splitting by PK).
- **Manual wide-table splitting (if using `sap_table_data`):** Include **all key fields** in every projection and reconcile rows by key, never by row position. Concurrent updates still mean split reads are not an atomic snapshot.
- **No `STRG`/`RSTR` tables:** Reject `sap_table_data` for any table containing `STRING` (`STRG`) or `RAWSTRING` (`RSTR`) columns, even if those columns are omitted from `fields`.
- **No source-table extraction:** Never query `REPOSRC`, `REPOTEXT`, or `REPOLOAD` to extract ABAP source; use `sap_read_source` or catalog readers instead.

### Filtering, Bounds, and Completeness

- `where` uses ABAP Open SQL `WHERE` syntax (prefer `EQ`, `NE`, `GT`, `LT`, `GE`, `LE`, `LIKE`, single-quoted string literals with escaped apostrophes) with verified field names from `sap_table_definition`.
- **72-byte UTF-8 `OPTIONS` line limit:** `RFC_READ_TABLE` caps each `OPTIONS` line strictly at **72 bytes UTF-8** (critical for Cyrillic and other non-ASCII text: 1 Cyrillic character takes 2 bytes in UTF-8, so a single string literal fits roughly `<= 35` Cyrillic characters including quotes). The sidecar automatically splits combined conditions along safe token boundaries, but **a single indivisible string literal longer than 72 bytes UTF-8 is rejected before calling SAP** — use a prefix `LIKE '...%'` (within 72 bytes UTF-8) or extract via `sap_dataset_fetch` and filter locally in SQLite with `sap_dataset_transform(mode: "query")`.
- Always pass a bounded `maxRows` (maximum 500 for `sap_table_data`; use `<= 50` for point lookups, or switch to `sap_dataset_fetch` for `> 50` rows).
- Inspect truncation flags and returned row counts carefully. Unordered `RFC_READ_TABLE` reads have **no guaranteed `ORDER BY`**; never claim exact totals or exhaustive exports from `sap_table_data` without an independently proven-untruncated key partition. Otherwise label output as **sampled / partial** and report exact `targetEnv`, `where`, `fields`, and `maxRows`.

## Preferred Catalog Readers and Safe Compositions

- Use `sap_operation_read` with `sap_read_ddic`, `sap_read_package`, or `sap_read_message_class` when available instead of raw DDIC/table lookups.
- Common neutral lookup enrichments (fetched with `sap_dataset_fetch` before composing):
  - `T001W` (`WERKS`, `NAME1`) for plant names.
  - `MAKT` (`MATNR`, `SPRAS`, `MAKTX`) for material descriptions — always filter or join on `SPRAS`.
  - `DD07T` (`DOMNAME`, `DDLANGUAGE`, `AS4LOCAL EQ 'A'`, `VALPOS`, `DOMVALUE_L`, `DDTEXT`) for domain fixed-value texts — include `VALPOS` in `fields` (or do not truncate PK) so PK deduplication in `sap_dataset_fetch` does not collapse distinct domain values.
- When falling back to table queries after reading metadata:
  - `TADIR` with `DEVCLASS EQ '<PACKAGE>'` (and optional `OBJECT` filter) lists repository entries under the same truncation/completeness caveats.
  - `T100` with `ARBGB EQ '<MSG_CLASS>'` and explicit `SPRSL` retrieves message texts.
