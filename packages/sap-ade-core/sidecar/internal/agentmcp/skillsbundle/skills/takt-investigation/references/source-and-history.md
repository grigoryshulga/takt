# Source, Dependencies, Transports, and Version History

## Batch Context Pack (`.sap-ade/refs/`)

1. When starting analysis of a module or multi-object slice, call `sap_context_pack` (available in `full`, `read-only`, and `abap-author` profiles) instead of chaining 10–15 individual `sap_read_source` / `sap_table_definition` calls.
2. Pass an explicit `objects: [{ type, name }, ...]` list and/or a `root: { type, name }` with `depth: 0 | 1` (up to `maxObjects: 20`). The tool fetches sources, class overviews, and DDIC definitions in parallel into `.sap-ade/refs/` and returns a compact index of signatures, local paths, and warnings.
3. Search and read the packed snapshots locally with `rg` / `read_file`. Treat `.sap-ade/refs/` as strictly read-only references (ignored by `git status` and the `Objects` tree); always run `sap_checkout` before modifying or publishing any object.

## Classes and Interfaces

1. Follow the outline-first pattern: start with `sap_outline` (supports `CLASS`/`CLAS`, `INTERFACE`/`INTF`, `REPORT`/`PROG`, `INCLUDE`/`INCL`, `FUNCTION`/`FUNC`, and local worktree `path` with zero SAP round-trip) to inspect compact `nodes` and `sections` with 1-based `line`..`endLine` ranges, or `sap_class_overview` when parameter descriptions and interface signatures are needed.
2. Read only the relevant symbol or method slice via `sap_read_source` with `symbol` (or `method` / `methods[]`) and `includeContext: true` (optional `contextNeighbors: 0..3`, default `1`) to receive the compact class header, `DEFINITION` signature, relevant declarations, neighboring sections, and exact 1-based `slices[]` ranges instead of loading the entire class. Use `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) for class-pool parts, and paginate with `startLine` when `nextLine` is returned.
3. Do not equate the main global class source with all class-pool parts. Inspect local definitions/implementations, macros, and unit test classes separately (via `sap_read_source` `part` or `sap_operation_read` -> `sap_read_class_part`) when behavior, helper types, or tests live there.
4. For interfaces, inspect the contract with `sap_outline` / `sap_class_overview` / `sap_read_source`; use `sap_where_used` to locate implementing classes rather than guessing implementations.
5. Default to ACTIVE source unless an inactive draft is explicitly under investigation; label inactive observations explicitly.

## Programs, Includes, Function Groups, and Packages

- For reports, includes, and function modules, start with `sap_outline` (with `type`/`name`, or local worktree `path` to avoid a SAP round-trip) to locate `START-OF-SELECTION`, events, `FORM`s, and `FUNCTION` ranges, then fetch only the target slice via `sap_read_source` with `symbol` and `includeContext: true` (optional `contextNeighbors: 0..3`, default `1`) instead of reading the entire file.
- Use `sap_operation_read` for structured metadata:
  - `sap_read_function_group` for function group includes and member modules.
  - `sap_read_package` and `sap_repository_children` for package hierarchy and contained objects.
  - `sap_read_message_class` for read-only `T100` message texts in an explicit language without raw table queries.
  - `sap_read_ddic` for structured DDIC definitions (domains, data elements, structures, table types, tables, views, lock objects, search helps, `MSAG` master-language snapshots with ETag for writes/deletes, and `BADI_IMPL` `ENHO` snapshots via `badiImplementation` with `ENHO` + `ENH_BADI_IMPL_DATA`).

## Static Impact Analysis

- Combine `sap_where_used`, `sap_source_search` (up to 10 packages per call), `sap_definition`, and `sap_enhancements(action: "search"|"spot"|"implementation"|"object")` to trace `INTERFACES`, typed references, `CREATE OBJECT`, static method calls, `CALL FUNCTION`, includes, database tables, message classes, and BAdI/enhancement hooks.
- Static cross-references can miss dynamic calls (`CALL METHOD (lv_method)`, `CALL FUNCTION lv_fm`, dynamic `ASSIGN`, BAdI/enhancement dispatch, and generated code). State this coverage limit explicitly.
- Read relevant caller lines before claiming a concrete dependency or impact.
- Source read from `TEST` or `PRD` via `targetEnv` (or from an external read-only MCP server outside the active profile) provides read-only comparison context only; write baselines, checkouts, and locks always come from `DEV`. If a `TEST` or `PRD` call returns `LANDSCAPE_CAPABILITY_DENIED`, stop and report the disabled capability without attempting workarounds.

## Transports and Version History

Inspect transport and history evidence through `sap_transports`, `sap_object_history`, and `sap_operation_read`:

- **Transports & STMS:** `sap_transports(action: "search"|"inspect"|"import_history")` (optionally with `targetEnv: "PRD"` or `"TEST"`), plus `sap_list_transports`, `sap_get_transport`, and `sap_workbench_tasks` via `sap_operation_read`.
  - Inspect child tasks as well as parent request rows when completeness matters: a parent request with direct rows does not guarantee all task-level entries were expanded.
  - Filter by user/status/date where supported so older released requests do not crowd out modifiable workbench requests.
  - Group inventory by object type and read the relevant object source before explaining business meaning.
- **Version history & diffs (`VRSD`):** `sap_object_history(mode: "versions"|"diff")` (optionally with `targetEnv: "TEST"` for cross-environment code comparison; large diffs spill to `.sap-ade/context/`), or `sap_list_object_history` followed by `sap_read_history_source` via `sap_operation_read`.
  - Check which versions/timestamps are selected and note sparse historical payloads explicitly.
  - Historical version types can differ from repository types:

| Object                | Historical type                    |
| --------------------- | ---------------------------------- |
| Programs and includes | `REPS`                             |
| Function modules      | `FUNC`                             |
| Interfaces            | `INTF`                             |
| Class sections        | `CPUB`, `CPRI`, `CPRO`, and `CLSD` |

- Historical snapshots and transport inventories are read-only evidence, never write ETags or proof of CTS admission.
