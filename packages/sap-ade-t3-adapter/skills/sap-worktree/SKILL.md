---
name: sap-worktree
description: SAP ADE worktree workflow: bootstrapping bound SAP context, reading ABAP/DDIC efficiently, checkout/format/check/propose lifecycle, write-tool selection, ABAP 7.02 compatibility, interactive sap:// deep links, and ADR-0003 human-confirmed SAP writes.
---

<!-- sap-ade-managed-skill: v2 -->

# SAP Worktree Workflow

You are working inside a Git worktree bound to an SAP system through the `sap-ade` MCP server.

## 1. Session Bootstrap

1. Call `sap_task_context` first to check `status`, `profile`, `system`, `client`, and `linkedTransports`.
2. If `status` is not `bound` (`unbound` or `profile_unavailable`), stop and ask the developer to link or verify an SAP profile for this worktree before calling other SAP tools.
3. For changes to transportable objects, ensure a modifiable Workbench transport is linked:
   - Link an existing request with `sap_bind_transport`.
   - Or propose creating a new request with `sap_request_transport` (requires developer confirmation; inspect later with `sap_transport_status`).
4. **Coexistence with other SAP MCP servers:** If read-only SAP MCP servers (for example DEV/TEST/EWM servers) are also connected, always use `sap-ade` for the bound worktree's system and for all checkouts, formatting, syntax checks, and write proposals. Use external SAP MCP servers only for cross-system reads or comparisons.

## 2. Reading & Exploring Efficiently

- **Discovery:** Use `sap_search` (4-character repository type codes such as `CLAS`, `INTF`, `PROG`, `FUGR`, `TABL`), `sap_source_search` (scoped to up to 10 packages), `sap_where_used`, and `sap_definition`.
- **Classes & interfaces:** Start with `sap_outline` (lightweight) or `sap_class_overview` (includes parameter descriptions) before calling `sap_read_source`.
- **Large sources:** For classes, pass `method` or `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) to `sap_read_source`. When `nextLine` is returned, paginate with `startLine`.
- **DDIC tables:** Always call `sap_table_definition` before `sap_table_data`. Pass explicit `fields`, a selective `where` clause, and a bounded `maxRows` (max 500).
- **Catalog operations:** Call `sap_operations_catalog` before `sap_operation_read` or `sap_operation_propose` to confirm exact operation names, input schemas, and approval rules.

## 3. Standard Edit & Verification Loop

1. **Check out:** Run `sap_checkout` to pull an existing SAP object into this worktree and record its Git baseline. Pass `transport` only when you want to verify the object already belongs to that linked transport.
2. **Edit locally:** Modify the checked-out local ABAP source file(s) in the worktree.
3. **Format:** Run `sap_format` on the edited paths (`write: false` by default; pass `write: true` to format atomically in place).
4. **Syntax-check in SAP buffer:** Run `sap_check` (`CLASS` checks the full class and its local parts; `INTERFACE`, `REPORT`, `INCLUDE`, and `FUNCTION` check their file). Fix syntax errors before proposing. For multi-file dependent edits that only compile together, propose them in one batch.
5. **Propose for confirmation:** Pick the matching proposal tool from Section 4 and provide a concise `title` (<=80 chars) and `description` explaining what changes and why.
6. **Hand off and wait:** Share the Diff SAP link `[Review in Diff SAP](sap://diff/<id>)` (or `[Open Approvals](sap://worktree/approvals)`) and **stop**. Never poll `sap_review_status`, `sap_operation_status`, or `sap_transport_status` in a loop while waiting for the developer.
7. **Test after activation:** Once the developer confirms the write in SAP, check status once if needed and run `sap_run_unit_tests` (`CLASS`, `REPORT`, `PROGRAM`, `FUGR`, or `FUNCTION_GROUP`).

## 4. Choosing the Right Write Proposal Tool (ADR-0003)

Never attempt to bypass human review for SAP mutations. Every write goes through developer confirmation in SAP Worktree -> Approvals:

| Scenario                                                                                                                                   | Proposal Tool               | Status Tool            | Key Rules                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit **one method body** in a checked-out customer class                                                                                   | `sap_request_approval`      | `sap_review_status`    | Single-method body edits only; fails on DEFINITION, local parts, or multi-method edits.                                                             |
| Edit **full class / DEFINITION / local parts / multiple methods / interface / report / include / FM** or **multiple checked-out files**    | `sap_propose_local_changes` | `sap_operation_status` | Up to 10 paths; multiple paths become one dependency-ordered batch plan.                                                                            |
| Execute **one catalog write** (DDIC, package, function group/module, class/interface component, texts, visibility, activate, revert, etc.) | `sap_operation_propose`     | `sap_operation_status` | Check schema in `sap_operations_catalog` first; pass inline `arguments` or a relative `argsFile` JSON path in the worktree.                         |
| Publish **mixed DDIC + local source** or **multiple dependent catalog steps** in one approval                                              | `sap_propose_publish_batch` | `sap_operation_status` | Up to 25 steps. Each step provides exactly one of `{ name, args }`, `{ name, argsFile }`, or `{ localSource: { path, transport?, description? } }`. |
| Create a new **Workbench transport request**                                                                                               | `sap_request_transport`     | `sap_transport_status` | Use `sap_bind_transport` instead when linking an existing transport.                                                                                |

- **Transport selection:** If exactly one transport is linked to the worktree, it is selected automatically. If multiple transports are linked, pass `transport` explicitly (not required for `$TMP` local objects).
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
