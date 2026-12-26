# Non-Mutating Diagnosis Procedures

All diagnosis procedures are strictly read-only. Never rerun failing business transactions, modify SAP objects, unlock entries, or switch to a writable client as a workaround during diagnosis.

## 1. Runtime Failures and Short Dumps (ST22)

1. Gather discriminating context from the user or conversation: system/client, approximate date/time and timezone, SAP user, program or transaction, and observed error text. Ask only for missing details that narrow the search.
2. Use the direct passthrough tools `sap_system_info` and `sap_dumps(action: "list"|"read")` on the bound `sap-ade` server, passing `targetEnv: "PRD"`, `"TEST"`, or `"DEV"` when targeting a specific environment in the active landscape profile. Large dump payloads are automatically spilled under `.sap-ade/context/`; read only the relevant sections. If the server returns `LANDSCAPE_CAPABILITY_DENIED` on `PRD` (or `TEST`), respect the denial immediately, explain the disabled capability to the developer, and never attempt to bypass it. Use an external read-only SAP MCP server only for systems outside the active landscape profile.
3. Inspect dump header and details: dump ID/runtime error, exception class, failing program/include/line, custom application program/caller, and relevant `SY-*` fields. Remember the failing program may be SAP standard code invoked by custom code higher in the stack.
4. Default filters or truncation flags mean an empty listing does not prove no dump occurred (for example, when filtered to the wrong user or date/timezone).
5. Read the failing source and caller with `sap_read_source`, inspect DDIC/interface assumptions with `sap_table_definition` / `sap_class_overview`, and compare recent changes with `sap_object_history(mode: "versions"|"diff")` and `sap_operation_read` (`sap_list_object_history`, `sap_read_history_source`, `sap_get_transport`).
6. Raw dump `SNAP` payloads can contain sensitive variable values. Inspect only what is needed for root-cause analysis and never store raw dump excerpts inside toolkit exports or committed repo files.
7. Separate confirmed failure mechanism, supporting evidence, and remaining hypotheses. Hand off any code fix or ABAP Unit test execution to `takt-workflow`.

## 2. Locks, CTS Occupancy, and Write/Access Rejections

Preserve the exact failing tool/operation and error message. Use `sap_operation_read` (`sap_connection_info`, `sap_object_status`, `sap_get_transport`) to classify the rejection accurately:

- **Session / credential expiry:** Needs developer reauthentication; retrying mutations will not fix it.
- **Missing SAP authorization:** Specific RFC, ADT, or authorization-object failure.
- **System / client changeability or environment policy:** Closed client, non-modifiable namespace, `envPolicy` write gate, or `LANDSCAPE_CAPABILITY_DENIED` on a restricted `TEST`/`PRD` capability (respect immediately without workarounds).
- **Editor lock:** Another user or session holds a lock on the object (shown in `sap_object_status`). Never force-unlock as part of diagnosis.
- **CTS occupancy:** Object is already locked in another modifiable transport request/task.
- **Version / baseline conflict:** Remote SAP source diverged from the local worktree baseline; requires read-only diff/reconciliation before proposing changes.

## 3. Authorization Evidence

- Use `sap_roles(action: "user_roles"|"search"|"read")` on the bound `sap-ade` server (large role payloads spill to `.sap-ade/context/`) to inspect assigned roles, validity dates, transactions, and authorization object values.
- Always distinguish three separate facts:
  1. A role is assigned to the user.
  2. A role contains a specific authorization object/field value.
  3. Effective runtime authorization succeeded or failed.
- Role names are deployment-specific. Never prescribe a generic or hardcoded role name without target-system evidence.
- An authorization error on one operation is evidence for that rejection, not a full security audit. Never print credentials, tokens, or shared passwords.

## 4. Static Syntax Checks vs Runtime Verification

- `sap_check` (or `sap_operation_read` -> `sap_check_source`) checks static syntax of stored or buffered source; confirm which version (local buffer vs active SAP source) was checked.
- Static syntax checks do not prove runtime behavior. Authorized ABAP Unit execution (`sap_run_unit_tests`) and repairs belong to `takt-workflow`.
