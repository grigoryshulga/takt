---
name: sap-worktree
description: SAP ADE worktree workflow: bootstrapping bound SAP context, reading ABAP/DDIC efficiently, checkout/format/check/propose lifecycle, write-tool selection, ABAP 7.02 compatibility, interactive sap:// deep links, and ADR-0003 human-confirmed SAP writes.
---

<!-- sap-ade-managed-skill: v6 -->

# SAP Worktree Workflow

You are working inside a Git worktree bound to an SAP system through the `sap-ade` MCP server.

## 1. Session Bootstrap

1. Call `sap_task_context` first to check `status`, `profile`, `system`, `client`, and `linkedTransports`.
2. If `status` is not `bound` (`unbound` or `profile_unavailable`), stop and ask the developer to link or verify an SAP profile for this worktree before calling other SAP tools.
3. For changes to transportable objects, ensure a modifiable Workbench transport is available:
   - Link an existing request with `sap_bind_transport`.
   - If a **new** Workbench transport is needed **and** you are publishing SAP objects in it, follow the **batch-first policy**: pass `createTransport: { text, packageName? }` (or an explicit `sap_create_transport` step 1 with `$NEW_TRANSPORT`) inside one `sap_propose_publish_batch` call instead of requesting the transport separately.
   - Use standalone `sap_request_transport` only when creating an empty transport request with no SAP objects to publish yet (inspect later with `sap_transport_status`).
4. **Coexistence with other SAP MCP servers:** If read-only SAP MCP servers (for example DEV/TEST/EWM servers) are also connected, always use `sap-ade` for the bound worktree's system and for all checkouts, formatting, syntax checks, and write proposals. Use external SAP MCP servers only for cross-system reads or comparisons.

## 2. Reading & Exploring Efficiently

- **Discovery:** Use `sap_search` (4-character repository type codes such as `CLAS`, `INTF`, `PROG`, `FUGR`, `TABL`), `sap_source_search` (scoped to up to 10 packages), `sap_where_used`, and `sap_definition`.
- **Module context pack:** When you need to read several related classes, function modules, reports, or DDIC tables, call `sap_context_pack` once to export a read-only reference snapshot into `.sap-ade/refs/` and read/grep locally instead of making 10–15 individual `sap_read_source` calls.
- **Classes & interfaces:** Start with `sap_outline` (lightweight) or `sap_class_overview` (includes parameter descriptions) before calling `sap_read_source`.
- **Large sources:** For classes, pass `method` or `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) to `sap_read_source`. When `nextLine` is returned, paginate with `startLine`.
- **DDIC tables:** Always call `sap_table_definition` before `sap_table_data`. Pass explicit `fields`, a selective `where` clause, and a bounded `maxRows` (max 500).
- **Catalog operations:** Call `sap_operations_catalog` before `sap_operation_read` or `sap_operation_propose` to confirm exact operation names, input schemas, and approval rules.
- **Diagnostics & system (ST22, dynamic passthrough):** When exposed by the bound SAP system, use `sap_list_dumps`, `sap_read_dump`, and `sap_system_info` to inspect runtime dumps and system metadata.
- **Enhancements & BAdIs (dynamic passthrough):** Use `sap_search_enhancements`, `sap_read_enhancement_spot`, `sap_read_enhancement_implementation`, and `sap_get_object_enhancements` to trace BAdIs and implicit/explicit enhancements.
- **Change audit, long texts & authorizations (dynamic passthrough):** Use `sap_read_change_documents`, `sap_read_long_text`, `sap_search_long_texts`, `sap_read_role`, `sap_search_roles`, and `sap_list_user_roles` for CDHDR/CDPOS audit trails, SAPscript/SO10 texts, and PFCG/SU01 role analysis.
- **Landscape & version history (dynamic passthrough):** Use `sap_transport_import_history`, `sap_get_object_versions`, and `sap_get_object_diff` to inspect transport imports and ABAP object version diffs.
- **Dynamic sandbox (DEV/sandbox only, dynamic passthrough):** Inspect signatures with `sap_get_rfc_interface` / `sap_get_method_interface` before running `sap_execute_function_module` or `sap_call_abap` (keep `commit: false` by default; unavailable in `read-only` and `cts-ops` profiles). For deeper investigation patterns, read the MCP resource `skill://sap-ade/abap-investigation`.

## 3. Standard Edit & Verification Loop

1. **Check out:** Run `sap_checkout` to pull an existing SAP object into this worktree and record its Git baseline. Pass `transport` only when you want to verify the object already belongs to that linked transport.
2. **Edit locally:** Modify the checked-out local ABAP source file(s) in the worktree.
3. **Format:** Run `sap_format` on the edited paths (`write: false` by default; pass `write: true` to format atomically in place).
4. **Syntax-check in SAP buffer:** Run `sap_check` (`CLASS` checks the full class and its local parts; `INTERFACE`, `REPORT`, `INCLUDE`, and `FUNCTION` check their file). Fix syntax errors before proposing. For multi-file dependent edits that only compile together, propose them in one batch.
5. **Propose for confirmation:** Pick the matching proposal tool from Section 4 and provide a concise `title` (<=80 chars) and `description` explaining what changes and why.
   - **If preflight/diff validation fails:** When `sap_propose_publish_batch` or `sap_operation_propose` returns a preflight, syntax, or incomplete-diff error, the invalid plan is **not** queued. Fix the reported steps (re-read ETags, resolve syntax/block/diff issues) and retry the call; never hand off a broken plan to the developer.
6. **Hand off and wait:** Share the Diff SAP link `[Review in Diff SAP](sap://diff/<id>)` (or `[Публикация](sap://worktree/approvals)`) and **stop**. Never poll `sap_review_status`, `sap_operation_status`, or `sap_transport_status` in a loop while waiting for the developer.
7. **Test after activation:** Once the developer confirms the write in SAP, check status once if needed and run `sap_run_unit_tests` (`CLASS`, `REPORT`, `PROGRAM`, `FUGR`, or `FUNCTION_GROUP`).
8. **Sandbox self-verification loop (DEV/sandbox only):** After activation, you may run a bounded verification loop: `publish -> sap_call_abap / sap_execute_function_module with commit: false -> verify return payload or inspect ST22 (sap_list_dumps / sap_read_dump) -> fix locally -> propose again`. Never pass `commit: true` unless strictly required and explicitly approved by the developer (and every SAP code/DDIC publish still requires human confirmation in `SAP Worktree -> Публикация`).
9. **Publication history & task summary:** Every confirmed, failed, or rejected publication is recorded automatically in `SAP Worktree -> Публикация` ([Публикация](sap://worktree/approvals)) under **История публикаций**, including the aggregated task summary (affected SAP objects, CTS transports, and one-click «Скопировать итог» Markdown). No separate task-close step is required.

## 4. Choosing the Right Write Proposal Tool (ADR-0003, Batch-First Policy)

Never attempt to bypass human review for SAP mutations. Every write goes through developer confirmation in SAP Worktree -> Публикация.

**Batch-first rule (default):** Whenever a task requires a **new transport request**, touches **multiple objects or files**, combines **DDIC + ABAP code**, updates a class together with **class parts** (`TESTCLASSES`, `LOCALS_DEF`, `LOCALS_IMP`, `MACROS`), components, texts, or visibility, or includes **CTS recording / activation**, submit **one comprehensive batch approval** via `sap_propose_publish_batch` instead of splitting work into separate `sap_request_transport`, `sap_operation_propose`, and `sap_request_approval` calls.

| Scenario                                                                                                                                              | Proposal Tool               | Status Tool            | Key Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Default for multi-step work or new transport:** create transport (+ task) + packages / DDIC / structures / classes / class parts / FMs / activation | `sap_propose_publish_batch` | `sap_operation_status` | Up to 25 steps auto-ordered (`TRKORR -> DEVC -> DDIC -> FUGR/INTF/CLAS/parts -> FM/PROG/INCL -> CTS/ACTIVATE`). Pass `createTransport: { text, packageName? }` (or step 1 `sap_create_transport`) to create a transport and auto-assign its `TRKORR` to all steps that omit `transport` or pass `$NEW_TRANSPORT`. Supports `sap_create_transport`, `sap_create_package`, `sap_write_ddic`, `sap_patch_structure`, `sap_create_function_group`, `sap_write_source`, `sap_write_class_blocks`, `sap_write_class_part`, `sap_create_class_component`, `sap_create_interface_component`, `sap_move_method_visibility`, `sap_write_class_texts`, `sap_create_function_module`, `sap_move_object_package`, `sap_record_object`, `sap_activate`, and `{ localSource: { path, transport?, description? } }`. |
| Edit **one method body** in a checked-out customer class (existing transport already linked)                                                          | `sap_request_approval`      | `sap_review_status`    | Single-method body edits only; fails on DEFINITION, local parts, or multi-method edits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Edit **one or more checked-out local source files** only (existing transport already linked, no DDIC/catalog steps)                                   | `sap_propose_local_changes` | `sap_operation_status` | Up to 10 checked-out paths; multiple paths become one dependency-ordered batch plan.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Execute **one standalone catalog write** (single DDIC/package/component/activate/revert change, existing transport already linked)                    | `sap_operation_propose`     | `sap_operation_status` | Check schema in `sap_operations_catalog` first; pass inline `arguments` or a relative `argsFile` JSON path in the worktree.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Create a **standalone Workbench transport request** with no objects to publish yet                                                                    | `sap_request_transport`     | `sap_transport_status` | Only when no SAP object changes accompany the transport. Otherwise use `sap_propose_publish_batch` with `createTransport`. Use `sap_bind_transport` for an existing transport.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

- **Transport selection:** If creating a new transport with objects, pass `createTransport` on `sap_propose_publish_batch` (do **not** combine top-level `transport` with `createTransport`). Otherwise, if exactly one transport is linked to the worktree, it is selected automatically; if multiple transports are linked, pass `transport` explicitly (not required for `$TMP` local objects).
- **Partial resume:** If a batch stops at a later step (`partial_stopped`) after step 1 already created a `TRKORR`, the developer can resume from the failed step in SAP Worktree -> Публикация without recreating the transport.
- **Secrets:** Never place SAP credentials or tokens in ABAP sources, `argsFile` payloads, or proposal titles/descriptions.

## 5. ABAP 7.02 Compatibility

Unless the target system is confirmed to run a newer ABAP release, write ABAP 7.02-compatible code (avoid 7.40+ syntax such as inline `DATA(...)` declarations, `VALUE #(...)`, `NEW`, `REDUCE`, `CORRESPONDING #(...)`, `CONV`, and `|...|` string templates) and verify with `sap_format` + `sap_check`.

## 6. Interactive `sap://` Deep Links

Always link SAP artifacts in your replies using Markdown links `[Label](sap://...)` so the developer can inspect them directly in the SAP ADE panel:

- **Repository object:** `sap://object/<TYPE>/<NAME>[?view=definition|source|overview|history]`
  - For slash-namespaced objects (e.g. `/SCWM/CL_WM_PACKING`), percent-encode slashes as `%2FSCWM%2FCL_WM_PACKING` or write `sap://object/CLAS//SCWM/CL_WM_PACKING`.
- **DDIC table / structure:** `sap://table/<TABLE>[?where=...&fields=F1,F2&maxRows=100&mode=data|struct]`
- **Approval / Diff SAP:** `sap://diff/<proposalOrPlanId>[?kind=review|operation|publish|object&type=...&name=...]`
- **CTS transport:** `sap://transport/<TRKORR>[?tab=transports|objects]`
- **Function module:** `sap://fm/<FUNCNAME>`
- **Where-used list:** `sap://where-used/[<TYPE>/]<NAME>`
- **ABAP Unit:** `sap://unit/<TYPE>/<NAME>`
- **Worktree panel tab:** `sap://worktree/<objects|transports|local|approvals>[?filter=...]`
- **Repository search:** `sap://search/<QUERY>`

## 7. Checked-Out Local ABAP File Links

When citing checked-out ABAP files in this worktree, link directly to the relative path with a line anchor, for example:
`[zcl_order.clas.abap](src/zcl_order.clas.abap#L42)`.
