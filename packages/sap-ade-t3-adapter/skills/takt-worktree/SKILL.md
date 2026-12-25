---
name: takt-worktree
description: Takt worktree workflow: bootstrapping bound SAP context, reading ABAP/DDIC efficiently, checkout/format/check/SAP PR commit lifecycle, PR stacking, writing style adherence, ABAP 7.02 compatibility, interactive sap:// deep links, and ADR-0003 human-confirmed SAP merges.
---

<!-- sap-ade-managed-skill: v11 -->

# Takt Worktree Workflow

You are working inside a Git worktree bound to an SAP system through the `sap-ade` MCP server.

## 1. Session Bootstrap

1. Call `sap_task_context` first to check `status`, `profile`, `system`, `linkedTransports`, and `prWritingStyle`.
2. If `status` is not `bound` (`unbound` or `profile_unavailable`), stop and ask the developer to link or verify an SAP profile for this worktree before calling other SAP tools.
3. Check open SAP Pull Requests with `sap_pr_status` before starting edits so you know whether to add a commit to an existing PR, create a stacked PR, or open an independent PR.
4. For changes to transportable objects, ensure a modifiable Workbench transport is available:
   - Link an existing request with `sap_bind_transport`.
   - To request a new Workbench transport with your changes, pass `createTransport: true` and optionally `transportDescription` to `sap_pr_commit`. The transport is created when the developer merges the PR.
   - For a stacked child PR (`dependsOn: <parentNumber>`), pass `$INHERIT_PARENT_TRANSPORT` in `transport` so the child inherits the parent's resolved transport automatically.
5. **Coexistence with other SAP MCP servers:** If read-only SAP MCP servers (for example `DEV`/`TEST`/`PRD` servers) are also connected, always use `sap-ade` for the bound worktree's system and for all checkouts, formatting, syntax checks, and SAP PR commits. Use external SAP MCP servers only for cross-system reads or comparisons.

## 2. Reading & Exploring Efficiently

- **Discovery:** Use `sap_search` (4-character repository type codes such as `CLAS`, `INTF`, `PROG`, `FUGR`, `TABL`), `sap_source_search` (scoped to up to 10 packages), `sap_where_used`, and `sap_definition`.
- **Module context pack:** When you need to read several related classes, function modules, reports, or DDIC tables, call `sap_context_pack` once to export a read-only reference snapshot into `.sap-ade/refs/` and read/grep locally instead of making 10–15 individual `sap_read_source` calls.
- **Classes & interfaces:** Start with `sap_outline` (lightweight) or `sap_class_overview` (includes parameter descriptions) before calling `sap_read_source`.
- **Large sources:** For classes, pass `method` or `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) to `sap_read_source`. When `nextLine` is returned, paginate with `startLine`.
- **DDIC tables:** Always call `sap_table_definition` before `sap_table_data`. Pass explicit `fields`, a selective `where` clause, and a bounded `maxRows` (max 500).
- **Catalog operations:** Call `sap_operations_catalog` before `sap_operation_read` or passing catalog `steps` to `sap_pr_commit` to confirm exact operation names and input schemas.
- **Diagnostics & system (ST22, dynamic passthrough):** When exposed by the bound SAP system, use `sap_list_dumps`, `sap_read_dump`, and `sap_system_info` to inspect runtime dumps and system metadata.
- **Enhancements & BAdIs (dynamic passthrough):** Use `sap_search_enhancements`, `sap_read_enhancement_spot`, `sap_read_enhancement_implementation`, and `sap_get_object_enhancements` to trace BAdIs and implicit/explicit enhancements.
- **Change audit, long texts & authorizations (dynamic passthrough):** Use `sap_read_change_documents`, `sap_read_long_text`, `sap_search_long_texts`, `sap_read_role`, `sap_search_roles`, and `sap_list_user_roles` for CDHDR/CDPOS audit trails, SAPscript/SO10 texts, and PFCG/SU01 role analysis.
- **Landscape & version history (dynamic passthrough):** Use `sap_transport_import_history`, `sap_get_object_versions`, and `sap_get_object_diff` to inspect transport imports and ABAP object version diffs.
- **Dynamic sandbox (`DEV` only, dynamic passthrough):** Inspect signatures with `sap_get_rfc_interface` / `sap_get_method_interface` before running `sap_execute_function_module` or `sap_call_abap` (keep `commit: false` by default; unavailable in `read-only` and `cts-ops` profiles). For deeper investigation patterns, read the MCP resource `skill://takt/takt-investigation`.

## 3. Standard Edit, SAP PR & Verification Loop

1. **Check out:** Run `sap_checkout` to pull an existing SAP object into this worktree and record its Git baseline. Pass `transport` only when you want to verify the object already belongs to that linked transport.
2. **Edit locally:** Modify the checked-out local ABAP source file(s) in the worktree, following the local [`.agents/skills/takt-abap-coding/SKILL.md`](../takt-abap-coding/SKILL.md) (`takt-abap-coding` skill) conventions for classic ABAP 7.02.
3. **Format:** Run `sap_format` on the edited paths (`write: false` by default; pass `write: true` to format atomically in place).
4. **Syntax-check in SAP buffer:** Run `sap_check` (`CLASS` checks the full class and its local parts; `INTERFACE`, `REPORT`, `INCLUDE`, and `FUNCTION` check their file). Fix syntax errors before committing. For multi-file dependent edits that only compile together, commit them together in one `sap_pr_commit`.
5. **Follow `prWritingStyle`:** Read `prWritingStyle` / `effectivePrWritingStyle` from `sap_task_context` or `sap_pr_status` and follow those instructions when writing `prTitle`, `prBody`, `commitTitle`, and `commitBody`.
6. **Commit to SAP PR:** Call `sap_pr_commit` following the PR selection matrix in Section 4.
   - **If preflight/diff validation fails:** Fix the reported steps (re-read ETags, resolve syntax/block/diff issues) and retry `sap_pr_commit`; never hand off a broken commit to the developer.
   - **Never commit while merging or reconciling:** If `sap_pr_status` shows the PR in `merging` or `reconciling`, stop and wait for the background job to finish.
7. **Respond to inline review threads:** When addressing review feedback, push a new fix commit with `sap_pr_commit` (never close and recreate the PR) and reply on each addressed thread using `pull_request_respond` with `reviewThreadId` (and `resolved: true` only when the fix fully addresses the comment).
8. **Hand off and wait (ADR-0003):** Open SAP PRs created by `sap_pr_commit` open directly from `[PR#<N>](sap://pr/<N>)` or `sap://pr/<profileId>/<N>`. Share the SAP PR link `[SAP PR #<N>](sap://pr/<N>)` (and pass `sap://pr/<N>`, `sap://pr/<profileId>/<N>`, or `https://sap-pr.local/...` to `link_pull_request`) and **stop**. Never poll `sap_pr_status` in a loop while waiting for the developer to merge.
9. **Test after merge/activation:** Once the developer merges the SAP PR into SAP, check status once if needed and run `sap_run_unit_tests` (`CLASS`, `REPORT`, `PROGRAM`, `FUGR`, or `FUNCTION_GROUP`).
10. **Sandbox self-verification loop (`DEV` only):** After activation, you may run a bounded verification loop: `merge -> sap_call_abap / sap_execute_function_module with commit: false -> verify return payload or inspect ST22 (sap_list_dumps / sap_read_dump) -> fix locally -> sap_pr_commit`. Never pass `commit: true` unless strictly required and explicitly approved by the developer (and every SAP code/DDIC merge still requires human confirmation).

## 4. SAP PR Selection Matrix & Tools (ADR-0003, Batch-First Policy)

**Strict ADR-0003 invariant:** Agents NEVER merge SAP PRs into SAP. `sap_pr_merge` does not exist in MCP; merging, reconciling, resuming partial merges, and accepting SAP state are strictly human-only actions performed by the developer in the UI.

### PR Selection Matrix

1. **Default (1 task / 1 cohesive batch = 1 SAP PR):** Keep all related changes for one task (including `DEVC + DDIC + INTF + CLAS + CCAU + PROG` and deletions, up to 100 catalog steps and 200 checked-out `paths`) in a **single** SAP PR. Append follow-up or review-fix commits to that open SAP PR (omit `createNew` or pass `prNumber`). **Forbidden:** never split one cohesive task into a PR stack just by layer, and never withdraw/close an open PR and open a new one just to apply review fixes.
2. **Independent SAP PR (`createNew: true`):** Open a separate PR only for a logically independent task with zero overlapping SAP objects.
3. **Stacked SAP PR (`createNew: true, dependsOn: <parentNumber>`):** Use **only** when a change exceeds the 100-step limit or when the developer explicitly asks for stacked PRs. Pass `$INHERIT_PARENT_TRANSPORT` in `transport` so the child reuses the parent's transport.

### Native SAP PR Tools

- `sap_pr_commit` is the single write entry point for SAP changes. Appends a new commit to the open SAP PR or opens a new / stacked / empty draft PR (`isDraft: true`, `createNew: true`, `dependsOn`). Supports up to 200 checked-out `paths`, up to 100 typed catalog `steps` (`{ tool, args, sourceFile }`), `replaceSteps: true` (replaces the PR's pending catalog step list on an update commit instead of appending), `transport`, `createTransport: true`, `transportDescription`, `$NEW_TRANSPORT`, and `$INHERIT_PARENT_TRANSPORT`.
- `sap_pr_update` updates SAP PR metadata (`title`, `body`, `isDraft`, `dependsOn` / `dependsOnNumber`, `transport`, `transportDescription`) or closes an abandoned PR (`state: "closed"`, `reason`; never for review-fix loops).
- `sap_pr_status` returns the full 9-section snapshot (`pr`, `binding`, `content`, `transport`, `checks`, `comments`, `jobs`, `next`, `errors`). Pass `prNumber` (or `prId` / `state`) when the thread has multiple PRs.
- `pull_request_read` reads the PR diff, checks, and review threads.
- `pull_request_update` edits `title`, `body`, `ready`, or closes the PR with `state: "closed"` (only when abandoning work; never for review-fix loops; reopening a closed SAP PR is unsupported: create a new PR with `sap_pr_commit` and `createNew: true`).
- `pull_request_review` submits a review. Use `pull_request_respond` to reply to or resolve an inline review thread.

- **Transport selection:** If creating a new transport with objects, pass `createTransport` on `sap_pr_commit` (do **not** combine top-level `transport` with `createTransport`). Otherwise, if exactly one transport is linked to the worktree, it is selected automatically; if multiple transports are linked, pass `transport` explicitly (not required for `$TMP` local objects).
- **Partial resume:** If a human-triggered merge stops partway after step 1 already created a `TRKORR`, the developer can resume or reconcile directly in the SAP PR view without recreating the transport.
- **Secrets:** Never place SAP credentials or tokens in ABAP sources, `argsFile` payloads, PR descriptions, or commit messages.

## 5. ABAP 7.02 Compatibility

Unless the target system is confirmed to run a newer ABAP release, write ABAP 7.02-compatible code (avoid 7.40+ syntax such as inline `DATA(...)` declarations, `VALUE #(...)`, `NEW`, `REDUCE`, `CORRESPONDING #(...)`, `CONV`, and `|...|` string templates) and verify with `sap_format` + `sap_check`. For detailed classic ABAP 7.02 writing and review conventions (naming, classes, Open SQL, control flow, and error handling), consult the local [`.agents/skills/takt-abap-coding/SKILL.md`](../takt-abap-coding/SKILL.md) (`takt-abap-coding` skill) and its `references/*.md` files.

## 6. Interactive `sap://` Deep Links

Always link SAP artifacts in your replies using Markdown links `[Label](sap://...)` so the developer can inspect them directly in the SAP ADE panel:

- **SAP Pull Request (primary):** `sap://pr/<N>` or `sap://pr/<profileId>/<N>` (also accepted by `link_pull_request` alongside `https://sap-pr.local/...`)
- **Repository object:** `sap://object/<TYPE>/<NAME>[?view=definition|source|overview|history]`
  - For slash-namespaced objects (e.g. `/SCWM/CL_WM_PACKING`), percent-encode slashes as `%2FSCWM%2FCL_WM_PACKING` or write `sap://object/CLAS//SCWM/CL_WM_PACKING`.
- **DDIC table / structure:** `sap://table/<TABLE>[?where=...&fields=F1,F2&maxRows=100&mode=data|struct]`
- **Approval / Diff SAP (legacy):** `sap://diff/<proposalOrPlanId>[?kind=review|operation|publish|object&type=...&name=...]`
- **CTS transport:** `sap://transport/<TRKORR>[?tab=transports|objects]`
- **Function module:** `sap://fm/<FUNCNAME>`
- **Where-used list:** `sap://where-used/[<TYPE>/]<NAME>`
- **ABAP Unit:** `sap://unit/<TYPE>/<NAME>`
- **Worktree panel tab:** `sap://worktree/<objects|transports|local|approvals>[?filter=...]`
- **Repository search:** `sap://search/<QUERY>`

## 7. Checked-Out Local ABAP File Links

When citing checked-out ABAP files in this worktree, link directly to the relative path with a line anchor, for example:
`[zcl_order.clas.abap](src/zcl_order.clas.abap#L42)`.
