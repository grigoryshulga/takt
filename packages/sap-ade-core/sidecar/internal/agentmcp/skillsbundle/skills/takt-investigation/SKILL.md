---
name: takt-investigation
description: "Read-only ABAP and SAP investigation across DEV/TEST/PRD through sap-ade MCP (including targetEnv routing, sap_context_pack, and compact typed passthrough tools): batch context packing into .sap-ade/refs/, repository source, static impact/where-used, enhancements and BAdIs, change documents, long texts, PFCG roles, STMS/VRSD transport and version history, DDIC inspection (routing table data analytics to takt-data-explorer), ST22 dump/lock/access diagnosis, and gated DEV/sandbox ABAP/RFC execution."
---

# ABAP Investigation

Use this skill for read-only exploration, DDIC/data queries, enhancement/BAdI inspection, change-document/role/long-text audits, transport/version history analysis, runtime/access diagnosis, and gated DEV/sandbox ABAP/RFC inspection in SAP.

## Ground Rules

1. **Confirm system context first:** Call `sap_task_context` to confirm `bound == true`, `binding`, `profiles`, and `transports` before reading SAP artifacts. Follow `takt-workflow` if the thread needs binding or switching via `sap_bind_system`.
2. **Read-only boundary:** Never mutate SAP repository objects, unlock entries, switch to a writable client as a workaround, or rerun failing business code during investigation. Hand off `DEV` checkouts, edits, write proposals, ATC remediation (`takt-atc-fix`), and ABAP Unit execution to `takt-workflow`. Dynamic sandbox execution (`sap_sandbox_call(kind: "fm"|"abap")`) is permitted only on eligible DEV/sandbox systems in read-only mode (`commit: false` only; `commit: true` is rejected with `SANDBOX_COMMIT_UNSUPPORTED`). On `TEST`/`PRD` and in the `read-only` profile, active execution is strictly prohibited.
3. **Unified `DEV / SAND / TEST / PRD` landscape (`targetEnv`) & stateless passthrough:** Always use the bound **`sap-ade` MCP** server for the worktree's landscape. Pass the optional `targetEnv: "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD"` parameter on supported read/diagnostic tools to investigate across environments inside a single thread, using clean `DEV`, `DEV-D`, `SAND`, `TEST`, and `PRD` labels (never client-number labels):
   - **`PRD` (read-only, capability-gated):** Read `ST22` short dumps (`sap_dumps(action: "list"|"read")`) and `STMS` import status (`sap_transports(action: "import_history")`) with `targetEnv: "PRD"`. If a capability is disabled on `PRD` (or `TEST`) and the server returns `LANDSCAPE_CAPABILITY_DENIED`, respect the denial immediately, explain the disabled capability to the developer, and **never** attempt to bypass or work around it.
   - **`TEST` (strictly read-only):** Primary target for comparing code, transports, or object versions (`sap_read_source`, `sap_object_history(mode: "versions"|"diff")`, `sap_transports(action: "import_history")`) with `targetEnv: "TEST"`, and for data verification via `takt-data-explorer` (`skill://takt/takt-data-explorer`). No edits, activations, or active ABAP/RFC execution (`sap_sandbox_call`).
   - **`SAND` (sandbox with `codeexec`):** Isolated sandbox contour for `sap_code_execute`, `sap_sandbox_call`, `sap_run_unit_tests`, and read/diagnostic queries with `targetEnv: "SAND"`. Not part of the STMS transport route.
   - **`DEV` (primary write & verification tier):** Default write/verification target (`sap_checkout`, edits, `sap_format`, `sap_check`, `sap_atc`, `sap_pr_commit`, `sap_run_unit_tests`).
     Beyond its core tools, `sap-ade` dynamically exposes compact typed passthrough tools to `POST {SAP_BASE_URL}/mcp/{systemId}` (`sap_system_info`, `sap_read_change_documents`, `sap_dumps`, `sap_enhancements`, `sap_roles`, `sap_long_texts`, `sap_object_history`, `sap_interface`, `sap_sandbox_call`). External read-only SAP MCP servers remain optional **only** for systems outside the active landscape profile (for example a separate `EWM` system) or capabilities not exposed in the active `sap-ade` catalog. Never bypass MCP with raw HTTP/RFC.
4. **Context spill & passthrough boundary:** Large responses from dumps, roles, diffs, or audit queries are automatically saved via context spill under `.sap-ade/context/`; read the spilled file selectively instead of re-fetching. Tools requiring stateful elicitation (`read_text_elements`, `write_text_elements`, and `transition_*`) remain outside stateless passthrough on stateful `/mcp-stream` and are not proxied here.

## 1. Repository Source, Context Packing, Enhancements & Static Impact Analysis

- **Batch context bootstrap (`sap_context_pack`, available in `full`, `read-only`, and `abap-author` profiles):** At the start of module analysis, instead of issuing 10–15 individual `sap_read_source` / `sap_table_definition` calls, invoke a single `sap_context_pack` with `objects: [{ type, name }, ...]` and/or a root object `root: { type, name }` with `depth: 0 | 1` (budget `maxObjects` up to 20 objects). It fetches sources, class overviews, and DDIC definitions in parallel into the worktree's read-only cache `.sap-ade/refs/` and returns a compact index (signatures, local paths, and warnings). When the active SAP profile configures a profile-level `sap-architecture.json` (`~/.sap-ade/` / profile `architecturePath`), `sap_context_pack` automatically includes the active architecture summary in `structuredContent` and writes reference files under `.sap-ade/refs/architecture/` (when absent, behavior is unchanged). Follow up with fast local `rg` / `read_file` against `.sap-ade/refs/`. Files under `.sap-ade/refs/` are strictly read-only references (excluded from `git status` and the `Objects` tree) — always call `sap_checkout` before editing or publishing an object.
- **Locate objects:** Use `sap_search` (4-character type codes such as `CLAS`, `INTF`, `PROG`, `FUGR`, `TABL`), `sap_source_search` (scoped to up to 10 packages), and `sap_definition`.
- **Inspect structure before source (outline-first):** Call `sap_outline` first — it supports `CLASS`/`CLAS`, `INTERFACE`/`INTF`, `REPORT`/`PROG`, `INCLUDE`/`INCL`, `FUNCTION`/`FUNC`, and local worktree files via `path` (parsed instantaneously via tree-sitter with zero SAP round-trip) and returns compact 1-based line ranges in `nodes` and `sections`. Use `sap_class_overview` when parameter descriptions are needed.
- **Read targeted slices instead of whole objects:** After `sap_outline`, prefer `sap_read_source` with `symbol` (method, `FORM`, event such as `START-OF-SELECTION`, `FUNCTION`, local class/interface, or section such as `PUBLIC_SECTION`, `PROTECTED_SECTION`, `PRIVATE_SECTION`, `TYPES`, `ATTRIBUTES`) or `method`/`methods[]` together with `includeContext: true` (and optional `contextNeighbors: 0..3`, default `1`) so you receive the compact header, `DEFINITION` signature, relevant declarations, neighboring sections, and exact 1-based `slices[]` ranges instead of reading the entire class or report. Use `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) for class-pool parts, and paginate with `startLine` whenever `nextLine` is returned.
- **Enhancements & BAdIs (`SE18`/`SE19`/`ENHO`):** Use `sap_enhancements(action: "search"|"spot"|"implementation"|"object")` to discover implicit/explicit enhancement spots, BAdI definitions, and active implementations attached to an object. For write-contract snapshots of new-BAdI `ENHO` (`TOOL=BADI_IMPL`, capability `badiImplementation` on `sap-mcp v1.37.4+`), use `sap_operation_read` (`sap_read_ddic` with `type: "ENHO"`), which returns `tables.ENHO`, `tables.ENH_BADI_IMPL_DATA`, `hash`, and quoted `etag` (writes require a transportable package and `X-SAP-Transport`, forbid `$TMP`/`HOOK_IMPL`/filter-bearing BAdIs/spot changes, and surface code `50` inactive saves as `state: "INACTIVE"` with `inactiveVersionWarning: true`).
- **Verify cross-references:** `sap_where_used` returns static candidates, not a complete call graph or runtime trace. Read relevant caller source and check `sap_enhancements(action: "object")` before asserting complete impact.

Read [source and history procedures](references/source-and-history.md) for class-pool parts, function groups, packages, enhancements, transports, and version comparisons.

## 2. Landscape, Transports & Version History (`STMS`, `VRSD`)

- **Direct tools:**
  - `sap_transports(action: "search"|"inspect"|"import_history")`: search CTS transports, inspect tasks/objects, or read STMS import history across the landscape for a transport request or target system.
  - `sap_object_history(mode: "versions"|"diff")`: list VRSD object version headers and transport links, or compare two versions directly (large diffs spill to `.sap-ade/context/`).
- **Catalog read operations (`sap_operation_read`):**
  - Transport headers, tasks, and object inventories (`sap_list_transports`, `sap_get_transport`, `sap_workbench_tasks`).
  - Object status, locks, and CTS state (`sap_object_status`).
  - Historical version lists and past source snapshots (`sap_list_object_history`, `sap_read_history_source`).

A transport entry, import record, or historical inventory is a pointer to inspect actual source, not proof of behavior or write admission. See [source and history procedures](references/source-and-history.md).

## 3. DDIC Metadata & Table Data Queries

- **DDIC metadata & catalog readers:** Use `sap_table_definition` (always before any table read) and prefer `sap_operation_read` (`sap_read_ddic`, `sap_read_package`, `sap_read_message_class`) over raw table scans when available.
- **Table data extraction, multi-table `JOIN`s, aggregations & `WHERE` benchmarks:** Route all `SE16` extracts, lookup enrichments (`T001W`, `MAKT`, `DD07T`), `sap_table_data` / `sap_dataset_fetch` / `sap_dataset_transform` workflows, `sap_query_benchmark` runs, `DEV / TEST / PRD` scan guardrails, and engine error recovery to **`takt-data-explorer`** (`skill://takt/takt-data-explorer`).

## 4. Change Audit, Long Texts & Roles (`CDHDR`/`CDPOS`, `STXH`, `PFCG`)

- **Change documents (`CDHDR`/`CDPOS`):** Use `sap_read_change_documents` to audit field-level master/transactional data changes with selective object class, object ID, date, or user filters instead of raw table scans.
- **Long texts (`STXH`/`STXL`):** Use `sap_long_texts(action: "search"|"read")` to locate text headers and read formatted text lines.
- **Roles & user assignments (`PFCG`):** Use `sap_roles(action: "user_roles"|"search"|"read")` to list roles assigned to a user, find roles by name/description, and inspect role menus, transactions, and authorization objects (large role payloads spill to `.sap-ade/context/`).

## 5. Non-Mutating Diagnosis (Dumps, System Info, Locks, Access Rejections)

- **Runtime failures, dumps & system context (`ST22` / system):** Capture system/client, approximate time/timezone, SAP user, program/transaction, and observed error. Use `sap_system_info` to verify release/component/system metadata, `sap_dumps(action: "list")` to filter short dumps, and `sap_dumps(action: "read")` to inspect the full dump payload (large dumps spill to `.sap-ade/context/`). Correlate dump program/include/line and custom application caller with actual source and recent version history (`sap_object_history`).
- **Locks & CTS/write rejections:** Preserve the exact failing operation and error. Check `sap_operation_read` (`sap_connection_info`, `sap_object_status`) to separate expired sessions, missing authorizations, closed clients, environment policy blocks, editor locks, CTS occupancy, and version conflicts.
- **Authorizations:** Use `sap_roles` as evidence. Distinguish role assignment from role contents and effective runtime authorization. Never recommend a hardcoded role name without target-system evidence, and never print credentials or tokens.
- **Workbench / MCP bug reporting (`sap_report_bug`):** `sap_report_bug` is available even in the `read-only` profile when encountering systemic Takt, Go sidecar, or MCP tool/schema failures. Follow `takt-workflow` (`skill://takt/takt-workflow`) for field population, strict sanitization (no secrets, ABAP source/diffs, business data, local paths, corporate domains, or client/mandant numbers), status/diagnostic handling, and the prohibition on reporting ABAP bugs, missing SAP authorizations, or transient VPN/network outages.

Read [diagnosis procedures](references/diagnosis.md) for dump inspection, lock/CTS triage, and authorization boundaries.

## 6. Dynamic ABAP/RFC Sandbox Execution (DEV/Sandbox Only)

Sandbox execution (`sap_sandbox_call`) appears dynamically in `tools/list` **only** on DEV/sandbox systems where upstream `function-execute-enabled=true` and local environment policy permits it. Active execution is **strictly disabled** on `TEST`/`PRD` and in the `read-only` profile:

- **Read-only signature inspection:** Use `sap_interface(kind: "rfc")` (function module parameters/tables/exceptions) and `sap_interface(kind: "method")` (class/interface method signatures) before attempting any call.
- **Read-only `commit` safety policy for `sap_sandbox_call(kind: "fm"|"abap")`:**
  - **`commit: false` (default — autonomous):** Runs directly on DEV/sandbox for non-committing inspection, reproduction, or stepwise verification. Keep calls small and incremental, inspecting outputs between steps.
  - **`commit: true` (unsupported):** Always rejected with `SANDBOX_COMMIT_UNSUPPORTED`. Never pass `commit: true`.

## 7. Evidence & Reporting

- Distinguish observed source, metadata-only summaries, transport/STMS inventories, static where-used candidates, verified callers, enhancement implementations, sampled table rows, sandbox outputs, and confirmed vs hypothesized root causes.
- Cite inspected artifacts with interactive `sap://` deep links (e.g. `[ZCL_ORDER](sap://object/CLAS/ZCL_ORDER?view=overview)`, `[VBAK](sap://table/VBAK?env=TEST&mode=struct)`, `[DEVK900123](sap://transport/DEVK900123)`).
- Stop once the question is answered with evidence or the exact missing capability/blocker is identified.
