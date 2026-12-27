---
name: takt-workflow
description: "Unified SAP ADE worktree workflow for T3Code and Orca: session bootstrap (bound, binding, profiles, openPrs, stack graph, prWritingStyle), sap_bind_system thread profile switching, DEV/TEST/PRD landscape routing with targetEnv, sap-ade MCP priority, sap_context_pack batch context packing into .sap-ade/refs/, reading and investigation routing, pre-publish sap_format + sap_check (+ optional abaplint) verification, post-publish automatic and manual ATC only on code already published in SAP (sap_atc), read-only sandbox verification (commit: false only) and Phase 1A DEV code execution (sap_code_execute), native ADR-0003 SAP Pull Requests (sap_pr_commit with typed steps[]/sourceFile and paths[]+steps[] combination, sap_pr_update for draft/metadata/dependsOn/close, sap_pr_status, follow-up commits in the same SAP PR after action_required post-ATC, stacked PRs via dependsOn, prWritingStyle, strict ban on autonomous agent merge), ABAP 7.02 compatibility, interactive sap://pr/<number> and sap:// deep links, local file citations, and sanitized Takt/sidecar/MCP bug reporting via sap_report_bug."
---

# SAP ADE Workflow

You are working inside a Git worktree bound to an SAP system through the unified `sap-ade` MCP server (used across both **T3Code** and **Orca**).

## 1. Session Bootstrap

1. First call `sap_task_context`. Check `bound`, `binding`, `profiles`, `transports`, `openPrs`, the stack dependency graph, and `prWritingStyle`. Strictly follow `prWritingStyle` when writing `prTitle`, `prBody`, and every `commitTitle` / `commitBody`.
2. If the user unambiguously asked to bind or switch the thread profile and the target profile is verified (`verified: true`):
   - If that profile is already selected and valid in `sap_task_context`, do **not** call `sap_bind_system` — report that it is already selected.
   - Otherwise call `sap_bind_system({ profileId })` once without asking for a second confirmation.
   - If the choice is ambiguous (multiple matching labels/DEV profiles or unclear profile vs environment), show safe labels, available environments, and IDs if needed, and ask the user before calling `sap_bind_system`.
   - If `profiles` is empty, suggest configuring SAP in Settings.
   - On a binding blocker (open PR, pending plan, unreleased transport, disputed or unavailable owner), explain the reason, suggest opening a new thread and selecting the desired profile there, and inspect `sap_pr_status` if helpful. Never bypass the blocker.
   - Unbinding is manual-only in the UI switcher; never attempt to pass an empty string or automatically restore a manually unbound profile.
   - In `TEST` and `PRD`, only read. Before editing, verify the active environment, PR, and transport.
3. For changes to transportable objects, check whether a modifiable Workbench transport is already linked and whether the current user has an open modifiable task in it:
   - Link an existing request with `sap_bind_transport` (inspect existing requests with `sap_transports(action: "search"|"inspect")`).
   - **Objects already locked in an open Workbench request (`OWN_TASK_REQUIRED`):** When target objects are already held in an open Workbench request where your own modifiable task is missing or already released, **do not** create a new Workbench request. If the connected `sap-mcp` gateway does not support `sap_create_transport_task` or returns `OPERATION_UNSUPPORTED`, **do not** retry or work around it with batched `sap_create_transport_task` calls — stop and ask the developer to manually create a development task of type `S` in `SE09/SE10` inside that same Workbench request.
   - **Free objects (not locked or held by another open Workbench request):** If **no** modifiable Workbench request exists yet, create a new Workbench request via `createTransport: true` / `transport: "$NEW_TRANSPORT"` (or `sap_create_transport` as Step 1) inside `sap_pr_commit` (automatic `TRKORR` propagation).
4. **Unified `DEV / SAND / TEST / PRD` landscape & `targetEnv`:** Within a single thread, use `sap-ade` across the bound landscape profile by passing the optional `targetEnv: "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD"` parameter on supported read and diagnostic tools. Always label environments cleanly as `DEV`, `DEV-D`, `SAND`, `TEST`, or `PRD` (never attach client numbers to environment labels). External read-only SAP MCP servers remain optional **only** for systems outside the active landscape profile (for example a separate `EWM` system) — never as a write baseline or mutation channel.

### Cross-Environment Landscape Rules (`DEV / SAND / TEST / PRD`)

| Environment | Access Mode                       | Allowed Workflow in This Thread                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`PRD`**   | Read-only, capability-gated       | Read `ST22` short dumps (`sap_dumps`) and `STMS` import status (`sap_transports(action: "import_history")`) with `targetEnv: "PRD"`. If a capability is disabled on `PRD` (or `TEST`) and the server returns `LANDSCAPE_CAPABILITY_DENIED`, respect the denial immediately, explain the disabled capability to the developer, and **never** attempt to bypass or work around it.                                                                                              |
| **`TEST`**  | Strictly read-only                | Inspect/reproduce data (follow [takt-data-explorer](../takt-data-explorer/SKILL.md) / `skill://takt/takt-data-explorer` for `SE16` extracts, multi-table `JOIN`s, aggregations, and `WHERE` benchmarks) and compare code, transports, or object versions (`sap_read_source`, `sap_object_history`, `sap_transports(action: "import_history")`) with `targetEnv: "TEST"`. No edits, no activations, and no active ABAP/RFC execution (`sap_sandbox_call`, `sap_code_execute`). |
| **`SAND`**  | Sandbox (`codeexec` & read/write) | Isolated sandbox contour for ABAP code execution (`sap_code_execute`), read-only sandbox calls (`sap_sandbox_call`), `ABAP Unit` (`sap_run_unit_tests`), and data/source exploration (`targetEnv: "SAND"`). Not part of the `DEV -> TEST -> PRD` STMS transport route.                                                                                                                                                                                                        |
| **`DEV`**   | Primary write & verification tier | All checkouts (`sap_checkout`), local edits, `sap_format`, `sap_check`, CTS transports, native SAP PR commits (`sap_pr_commit`), post-publish ATC checks on already published code (`sap_atc` — follow [takt-atc-fix](../takt-atc-fix/SKILL.md)), and `ABAP Unit` (`sap_run_unit_tests`) happen **strictly in `DEV`**. Pre-publish ATC is not available: before publication use only `sap_format` + `sap_check` (+ optional local abaplint).                                  |

## 2. Reading & Exploring Efficiently

For deep read-only investigation (code impact analysis, transport/version history, DDIC and bounded table queries, and non-mutating dump/lock/authorization diagnosis), follow [takt-investigation](../takt-investigation/SKILL.md).

Quick pointers on `sap-ade` read tools:

- **Batch module bootstrap (`sap_context_pack`, available in `full`, `read-only`, `abap-author`):** At the start of module analysis, call one `sap_context_pack` with `objects: [{ type, name }, ...]` and/or `root: { type, name }` (`depth: 0 | 1`, `maxObjects` up to 20) instead of 10–15 individual `sap_read_source` / `sap_table_definition` calls. It writes sources, class overviews, and DDIC definitions in parallel to the read-only worktree cache `.sap-ade/refs/` and returns a compact index (signatures, local paths, warnings) for fast local `rg` / `read_file`. When the active SAP profile configures a profile-level `sap-architecture.json` (`~/.sap-ade/` / profile `architecturePath`), `sap_context_pack` also injects its active architecture summary into `structuredContent` and writes reference files under `.sap-ade/refs/architecture/` (when absent, behavior is unchanged). Files in `.sap-ade/refs/` are strictly read-only references (excluded from `git status` and the `Objects` tree); always call `sap_checkout` before editing or publishing an object.
- **Discovery & TADIR type aliases:** Use `sap_search` (4-character repository type codes such as `CLAS`, `INTF`, `PROG`, `FUGR`, `TABL`), `sap_source_search` (scoped to up to 10 packages), `sap_where_used`, and `sap_definition`. Read and check tools (`sap_read_source`, `sap_outline`, `sap_class_overview`, `sap_check`, etc.) accept standard 4-character TADIR type codes (`PROG`, `CLAS`, `INTF`, `INCL`, `FUNC`, `FUGR`, `STRU`) interchangeably with full type names (`PROGRAM`/`REPORT`, `CLASS`, `INTERFACE`, `INCLUDE`, `FUNCTION`, `FUNCTION_GROUP`, `STRUCTURE`).
- **Outline-first & targeted slices:** Start with `sap_outline` (supports `CLASS`/`CLAS`, `INTERFACE`/`INTF`, `REPORT`/`PROG`, `INCLUDE`/`INCL`, `FUNCTION`/`FUNC`, and local worktree `path` with zero SAP round-trip) or `sap_class_overview` (when parameter descriptions are needed), then call `sap_read_source` with `symbol` (method, `FORM`, event, `FUNCTION`, local class, or section such as `PUBLIC_SECTION`, `PROTECTED_SECTION`, `PRIVATE_SECTION`, `TYPES`, `ATTRIBUTES`) or `method`/`methods[]` plus `includeContext: true` (optional `contextNeighbors: 0..3`, default `1`) to read only the target slice, compact header/declarations, and neighboring sections with exact 1-based `slices[]` ranges instead of the whole object.
- **Class-pool parts & pagination:** For class-pool parts, pass `part` (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`) to `sap_read_source`. When `nextLine` is returned, paginate with `startLine`.
- **No internal class-pool include suffixes in `sap_read_source`:** Never pass `=====CMxxx` or other internal class-pool include suffixes to `sap_read_source`. Read class code via the class name with `part` / `method`, or from a local `sap_checkout`.
- **Skip redundant `get_table_definition(T100)`:** Do not spend an MCP call fetching the DDIC definition of standard table `T100` (`sap_table_definition`) — its structure is standard (`SPRSL`, `ARBGB`, `MSGNR`, `TEXT`).
- **Table data, analytics & `WHERE` benchmarks:** Route all `SE16` extracts, multi-table `JOIN`s, lookup enrichments, aggregations, and `WHERE` benchmarks to [takt-data-explorer](../takt-data-explorer/SKILL.md) (`skill://takt/takt-data-explorer`).
- **Stateless `sap-mcp` passthrough tools** (details and spill/boundary rules in [takt-investigation](../takt-investigation/SKILL.md) / `skill://takt/takt-investigation`):
  - **Diagnostics & system (`ST22`):** `sap_dumps(action: "list"|"read")`, `sap_system_info`.
  - **Enhancements & BAdIs (`SE18`/`SE19`/`ENHO`):** `sap_enhancements(action: "search"|"spot"|"implementation"|"object")`.
  - **Audit, long texts & roles (`CDHDR`/`CDPOS`, `STXH`, `PFCG`):** `sap_read_change_documents`, `sap_long_texts(action: "search"|"read")`, `sap_roles(action: "search"|"read"|"user_roles")`.
  - **Landscape & version history (`STMS`, `VRSD`):** `sap_transports(action: "search"|"inspect"|"import_history")`, `sap_object_history(mode: "versions"|"diff")`.
  - **Callable signatures & DEV/sandbox execution:** `sap_interface(kind: "method"|"rfc")`, `sap_sandbox_call(kind: "abap"|"fm")`, and HITL Phase 1A DEV code execution (`sap_code_execute`).

## 3. Standard Edit & Verification Loop

### DoR (Definition of Ready) — CTS Locks

Before editing or publishing any transportable object, verify CTS locks:

- Check `lock` entries in `warnings` returned by `sap_checkout` as well as active transport/lock state for all target objects.
- If an object is locked in another developer's transport (`LOCKED_BY_OTHER_TRANSPORT` / foreign `TRKORR` + owner), **do not** spend turns retrying edits or publication. Record the conflict, owner, and transport number (`TRKORR`), and align the next action with the developer.

### Orchestrator Rules (Subagents & Threads)

- **Checkout before delegation:** Run `sap_checkout` **before** launching a subagent or worker so it operates on a fresh local baseline.
- **Auto-settle completed threads:** Automatically transition finished threads to `settled` (`auto-settled`) so they do not hang open.

1. **Check out:** Run `sap_checkout` to pull an existing SAP object into this worktree and record its Git baseline. Pass `transport` only when verifying the object already belongs to that linked transport. Inspect `lock` warnings before proceeding to edits (see DoR above).
2. **Edit locally:** Modify checked-out ABAP files in the worktree following [takt-abap-coding](../takt-abap-coding/SKILL.md).
3. **Format:** Run `sap_format` on the edited paths (`write: false` is the default check mode; local ABAP drafts under `.sap-ade/work/**` are also supported while `.git/**` and all other `.sap-ade/**` paths remain blocked):
   - **New files / drafts:** run `sap_format(paths: [...], write: true)` to format the full file.
   - **Edits to existing / legacy files:** run `sap_format(paths: [...], write: true, changedOnly: true)` (or pass explicit `lineRanges` for a single file) so only modified hunks are formatted while untouched legacy methods remain byte-for-byte intact and SAP diffs stay minimal.
4. **Pre-publish checks only (`sap_format` + `sap_check`, optional `abaplint`):** Do not run ATC before publication. ATC is available only for code already published/activated in SAP (object, package, transport, or published PR). Run `sap_check` (`CLASS`/`CLAS` checks the full class and its local parts; `INTERFACE`/`INTF`, `REPORT`/`PROG`, `INCLUDE`/`INCL`, and `FUNCTION`/`FUNC` check their single file). `sap_check` is a read-only syntax and architecture check that works **without an open Workbench transport request** (including when the previous transport is already released and a new one will be created inside `sap_pr_commit` via `sap_create_transport` / `createTransport`). When the active SAP profile configures a profile-level `sap-architecture.json` (scoped to `DEV`/`TEST`/`PRD` environments, never per-repository), `sap_check` deterministically enforces package boundaries, shared Z-facades, forbidden direct table writes, and declarative rules: `warn` findings (default) are surfaced as advisories, whereas `error` violations (such as forbidden direct `INSERT`/`UPDATE`/`MODIFY`/`DELETE` on protected tables) block publication during `sap_check` / preflight before `sap_pr_commit`. Fix syntax and blocking `error` violations before committing to an SAP PR. For multi-file dependent edits that only compile together, include them together in one `sap_pr_commit`.
5. **Optional dry-run preflight:** Pass `dryRun: true` to `sap_pr_commit` to inspect preflight checks, diffs, locks, CTS admission, and environment policy decisions without creating an SAP PR or appending a commit (existing open SAP PRs remain untouched).
6. **Commit to an SAP Pull Request (`sap_pr_commit`):** Ensure the target SAP PR is **not** in `merging` or `reconciling` state before committing (wait for the background merge to finish if it is). Populate `commitTitle` (required subject line), optional `commitBody` (iteration details), `prTitle`, and `prBody` strictly following `prWritingStyle` (never confuse PR/commit commentary with SAP repository object `args.description`), and pass `paths[]` and/or `steps[]` (including combining `paths[]` + `steps[]` in one commit; see Section 4). Use `sap_pr_update` to adjust `title`, `body`, `isDraft`, `dependsOn` / `dependsOnNumber`, `transport`, or `transportDescription` on an active PR, or to close an open/draft/needs_attention PR with `state: "closed"` (never merging).
   - **Commit-first iterations:** The first preparation opens an SAP PR (`PR#1`). For any follow-up iteration (inline review fixes, syntax/ATC/ABAP Unit fixes, refinements), always append a **new commit** to the existing open SAP PR via `sap_pr_commit` — **never** close and recreate a PR just to revise work. When `>= 2` SAP PRs are open in the worktree, pass `prNumber` explicitly. If a merged SAP PR has `postAtc.status == action_required`, append the follow-up fix commit to that **same** SAP PR (it reopens while keeping the previous `action_required` until the new post-ATC finishes), then publish that same PR/transport again.
   - **If preflight/diff validation fails:** Fix the reported steps (re-read ETags, resolve syntax/block/diff issues) and retry `sap_pr_commit` — never hand off a broken commit or PR to the developer.
   - **Responding to inline review threads:** After committing the fix via `sap_pr_commit`, reply to each inline review thread with `pull_request_respond`, referencing the new fix `commitOid` (and resolving the thread when fixed).
7. **Hand off and wait:** Link the SAP PR using `[PR#<number>](sap://pr/<number>)` (for example `[PR#1](sap://pr/1)`) and **stop** for developer merge/review instead of polling `sap_pr_status`. Native SAP PRs created via `sap_pr_commit` open via `[PR#<number>](sap://pr/<number>)` or `sap://pr/<profileId>/<number>`.
8. **Verify after activation in `DEV`:** Once the developer merges the SAP PR in `DEV`, local checkpoints (worktree baselines) are updated automatically and an automatic **post-publish ATC** runs against the published transport or objects (when policy threshold is not `off`). Inspect PR/job state once via `sap_pr_status` if needed, run `sap_run_unit_tests` (`CLASS`, `REPORT`, `PROGRAM`, `FUGR`, or `FUNCTION_GROUP`), and use the post-ATC result plus manual `sap_atc(action: "variants"|"check")` following [takt-atc-fix](../takt-atc-fix/SKILL.md). `warning` and `error` are non-blocking; `action_required` (policy action `block`) blocks dependent stack PRs and new publications touching the same objects or transport until a follow-up commit in the same SAP PR produces a new `passed`/`warning` result.
9. **Review PR history:** Merged, closed, and failed SAP PRs are tracked in the native Pull Requests view (`[PR#<number>](sap://pr/<number>)`), with no extra finalization step required.

### Unresolvable SAP/MCP Tool Errors (No Stubs or Workarounds)

- **Never replace working or written code with empty stubs, mocks, or stripped bodies** (for example, collapsing code to `INTERFACE ... ENDINTERFACE.` or removing implementations) to bypass an SAP/MCP tool error such as `CREATION_UNSUPPORTED`, `OPERATION_UNSUPPORTED`, or any other publish/check failure.
- When an SAP/MCP tool returns an unresolvable error, **stop immediately**, record the exact error code and message, keep the written implementation intact, and escalate to the developer.

### Sandbox Self-Verification Loop (`sap_sandbox_call`)

On DEV/sandbox systems where `tools/list` advertises `sap_sandbox_call` (strictly disabled on `TEST`/`PRD` and in the `read-only` profile), run a tight verification cycle after publishing:

```text
publish -> run sap_sandbox_call(kind: "abap"|"fm", commit: false) -> verify output or inspect fresh ST22 dump via sap_dumps -> fix in worktree -> re-run
```

- **Always use `commit: false` only:** `commit: false` (default) executes autonomously on DEV/sandbox so you can validate return tables, parameters, or fresh ST22 dumps without persisting test mutations.
- **Sandbox writes (`commit: true`) are unsupported:** Any call with `commit: true` is rejected with `SANDBOX_COMMIT_UNSUPPORTED`.

## 4. Native SAP Pull Requests & Human-Confirmed Writes (ADR-0003)

Never bypass human review for SAP mutations. Every write is prepared in a long-lived **SAP Pull Request** (`sap://pr/<number>` / `sap://pr/<profileId>/<number>`) with immutable commits (`SapPrCommit`). Open SAP PRs created via `sap_pr_commit` open directly via `[PR#<number>](sap://pr/<number>)` or `sap://pr/<profileId>/<number>`, and are published into `DEV` only when the human developer initiates merge from the native Takt UI.

### 1. Default Commit-First Rule & Step Assembly

- **One cohesive batch = 1 SAP PR:** Keep one cohesive change batch (including `DEVC + DDIC + INTF + CLAS + CCAU + PROG + deletes`, up to 100 steps) in **1 SAP PR** via a single dependency-ordered `sap_pr_commit` using typed `{ tool, args, sourceFile? }` steps and/or `paths[]`. Use `replaceSteps: true` on an open/draft PR with no recorded SAP writes when replacing the effective step list instead of accumulating earlier commits, and use `sap_pr_update` for metadata/draft/dependency/transport edits or closing an active PR. Split into a `dependsOn` stack **only** when the batch exceeds 100 steps or the developer explicitly requests stacked PRs.
- **Commit-first lifecycle:** First preparation opens an SAP PR (`PR#1`) via `sap_pr_commit`. All subsequent iterations — inline review fixes, syntax/ATC/ABAP Unit fixes, or feature refinements — append **new commits** (`SapPrCommit`) to the existing open SAP PR via `sap_pr_commit` with meaningful `commitTitle` and `commitBody`. **NEVER** close and recreate a PR just to revise work. A follow-up ATC fix for a merged PR with `action_required` is committed to that same merged SAP PR, reopening it for republication in the same PR/transport.
- **Cohesive dependency-ordered steps:** Whenever a task creates a new Workbench transport alongside object/code changes, modifies multiple SAP objects or files, combines DDIC/catalog steps with local source changes, or updates class-pool parts (`TESTCLASSES`, `LOCALS_DEF`, `LOCALS_IMP`, `MACROS`) alongside class/DDIC/transport steps, assemble one comprehensive dependency-ordered `steps[]` / `paths[]` payload in a single `sap_pr_commit` call (`paths[]` and `steps[]` can be combined in the same commit — checked-out files in `paths[]` automatically generate write steps unless already covered by an explicit step in `steps[]`):
  - **Step 1 (when no modifiable transport is linked yet):** include `sap_create_transport` / `createTransport` so `sap-ade` automatically propagates the resulting `TRKORR` to subsequent steps.
  - **Subsequent steps:** order dependencies cleanly (`package -> DDIC -> message classes / function groups / interfaces -> classes and local/test parts -> ENHO (BADI_IMPL) -> reports/includes -> activation`). Each step in `steps[]` uses the typed shape `{ tool, args, sourceFile? }`:
    - `tool`: SAP mutation operation name (e.g. `sap_write_source`, `sap_write_class_part`, `sap_write_ddic`, `sap_create_transport`, `sap_create_class_component`).
    - `args`: arguments object for `tool`. When writing classes via `sap_write_source`, `classParts` (`locals_def`, `locals_imp`, `macros`, `testclasses`) are persisted cleanly alongside the main class source.
    - `sourceFile` (optional): worktree-relative path (including `.sap-ade/work/...`) to a UTF-8 ABAP file read server-side into `args.source` (for `sap_write_source`) or `args.lines` (for `sap_write_class_part`, `sap_create_class_component`, `sap_create_interface_component`) so large ABAP sources do not need to be inlined in JSON arguments. Omit inline `args.source` / `args.lines` when `sourceFile` is specified (passing both fails closed).
    - Create, update, or delete message classes (`MSAG`) with `sap_read_ddic` / `sap_preview_ddic` / `sap_write_ddic` / `sap_delete_ddic` (`type: "MSAG"`, bridge capability `messageClassWrite`): `T100A` (`STEXT` ≤ 60) + optional `T100` (master language only, `TEXT` ≤ 73, `MSGNR` zero-padded to 3 digits; no `$TMP` creation, no translations/long texts; `409` on deleting referenced messages/classes or messages with long text).
  - **New BAdI enhancement implementations (`ENHO`, `BADI_IMPL` via `sap-mcp v1.37.4+`, capability `badiImplementation`):**
    - Use the unified DDIC tools (`sap_read_ddic`, `sap_preview_ddic`, `sap_write_ddic`, `sap_delete_ddic`) with `type: "ENHO"` and `tables`: header `ENHO` (1 row with `TOOL: "BADI_IMPL"`, `SHORTTEXT`, `SPOT_NAME`) and `ENH_BADI_IMPL_DATA` rows (`IMPL_NAME`, `BADI_NAME`, `IMPL_CLASS`, `ACTIVE`, `IS_DEFAULT`, `IMPL_SHORTTEXT`).
    - Dependency order places `ENHO` strictly **after `CLAS`** (including class components, parts, and texts) so the implementing class is active before binding.
    - Mandatory server constraints: `TOOL=BADI_IMPL` only (`HOOK_IMPL` is rejected with HTTP `400`), filter-bearing BAdIs are rejected (`409` / code `42`), changing `SPOT_NAME` on an existing `ENHO` is forbidden, `IMPL_CLASS` must be active and implement the BAdI interface, `IMPL_NAME` must be a unique customer `Z`/`Y` (or allowed-namespace) identifier, `ACTIVE`/`IS_DEFAULT` accept only `"X"` or `""`, and `X-SAP-Transport` is mandatory on create, replace, and delete (`$TMP` is forbidden). When the backend saves without activation (code `50`), `sap_write_ddic` returns `state: "INACTIVE"`, `activationIssues: true`, `inactiveVersionWarning: true`, `warning`, and the verified `etag` — inspect and activate the inactive version in SAP before relying on active dispatch.

### 2. PR Selection Matrix & Stacked PRs (`createNew` / `dependsOn`)

`sap_pr_commit` selects the target SAP PR deterministically:

| Worktree State & Flags                                                          | `sap_pr_commit` Behavior                                        | When to Use                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0` open SAP PRs in worktree                                                    | Creates a new SAP PR (`PR#1`) with commit #1                    | Starting new SAP work in the worktree                                                                                                                                                                                                          |
| `1` open SAP PR, neither `createNew` nor `dependsOn` set                        | Appends a new commit to the existing open SAP PR                | **Default** for all follow-up iterations, review fixes, ATC fixes, and refinements                                                                                                                                                             |
| `createNew: true`, no `dependsOn`                                               | Creates an independent parallel SAP PR                          | **Only** when changes are logically self-contained and share **no** ABAP objects with any open SAP PR (overlapping independent PRs raise a `worktree_overlap` check advising either committing to the existing PR or stacking via `dependsOn`) |
| `createNew: true, dependsOn: <parentPrNumber>`                                  | Creates a sequential **stacked child PR**                       | **Only** when a batch exceeds 100 steps or the developer explicitly requests stacked PRs (for example, `PR#1` DDIC -> `PR#2` interfaces/classes -> `PR#3` report/FM/tests)                                                                     |
| `>= 2` open SAP PRs without explicit `prNumber` (and without `createNew: true`) | Fails with `SAP_PR_TARGET_AMBIGUOUS` (returns the open PR list) | **Explicit targeting rule:** Whenever `>= 2` SAP PRs are open, always pass `prNumber` explicitly to `sap_pr_commit`                                                                                                                            |

- **Stacked PR lifecycle (`dependsOn`):** When the human developer merges the parent PR, child PRs unblock automatically (their base advances to `DEV`, `$INHERIT_PARENT_TRANSPORT` inherits the parent's `ResolvedTransport`, and background `pr_checks` re-run). If the parent PR is closed without merge, child PRs stay blocked until explicitly updated or closed in the native PR UI.

### 3. Native SAP PR Tool Reference

| Tool                                    | Role                               | Key Parameters & Rules                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sap_pr_commit`                         | Primary write & preparation tool   | `commitTitle` (required subject line), `commitBody` (optional iteration details), `prTitle`, `prBody`, `prNumber?`, `createNew?` (default `false`), `dependsOn?`, `isDraft?`, `replaceSteps?`, `paths[]` and/or `steps[]` (`{ tool, args, sourceFile? }`, combinable in one commit), `transport` / `createTransport`, `dryRun`. Never use while PR is `merging` or `reconciling`. |
| `sap_pr_update`                         | Active PR metadata & close tool    | Update `title`, `body`, `isDraft`, `dependsOn` / `dependsOnNumber`, `transport`, or `transportDescription` on an active PR, or close an open/draft/needs_attention PR with `state: "closed"` (and optional `reason`). Cannot combine `state: "closed"` with metadata fields; never merges.                                                                                        |
| `sap_pr_status`                         | Read-only PR, stack & job status   | Returns `openPrs[]`, stack dependency graph, checks (`pr_checks`), inline review threads, active `BackgroundJob` progress (`merging`, `reconciling`, `needs_attention`, etc.), and effective `prWritingStyle`.                                                                                                                                                                    |
| `sap_bind_transport` / `sap_transports` | CTS transport binding & inspection | Link an existing transport (`sap_bind_transport`) or search/inspect/check import history (`sap_transports`).                                                                                                                                                                                                                                                                      |

### 4. Writing Style & Metadata (`prWritingStyle`, `commitTitle`, `commitBody`, `prTitle`, `prBody`)

- **Follow `prWritingStyle`:** Read `prWritingStyle` from `sap_task_context` (or `sap_pr_status`) during bootstrap and strictly adhere to it when authoring `prTitle`, `prBody`, `commitTitle`, and `commitBody`.
- **Reviewer-focused Markdown:** Use `prBody` and `commitBody` to summarize changes, task motivation/context, completed pre-publish checks (`sap_format`, `sap_check`, optional `abaplint`), post-publish ATC / `ABAP Unit` results when available, and reviewer attention points.
- **SAP object descriptions stay separate:** Step `args.description` (`<=60` chars, plain text) sets only the SAP repository object description — never put PR or commit commentary in `args.description`.

### 5. Strict ADR-0003 & Merge / Reconcile Safety

- **Human-only merge (`DEV`):** Only the human developer initiates publication/merge into `DEV` from the Takt UI. Agents **never** execute SAP PR merge — there is **no** `sap_pr_merge` tool in MCP, and agents must **never** call `pull_request_merge` or any merge operation on an SAP PR.
- **Commit freeze during background execution:** While an SAP PR is in `merging` or `reconciling` state (human-initiated background execution via `BackgroundJobRunner`, Auto-Reconcile, or Auto-Resume), agents must **not** push new commits (`sap_pr_commit`). Wait for the background job to reach `merged`, `open`, or `needs_attention`.
- **Handling `needs_attention` / partial failures:** Inspect read-only state via `sap_pr_status` and `sap_operation_read` (`sap_object_status`, `sap_get_transport`). Preserve already-succeeded steps and any created `TRKORR` (never create a duplicate transport request), and apply only targeted fixes in a follow-up commit when the PR is back in an editable state.

### 6. Transport Selection & Secrets

- **Transport selection:** If exactly one transport is linked to the worktree, it is selected automatically. If multiple transports are linked, pass `transport` explicitly (`$TMP` local objects need no transport; stacked child PRs can use `$INHERIT_PARENT_TRANSPORT` once their parent merges). When no open modifiable task is available for the target objects:
  - **Objects already locked in an open Workbench request (`OWN_TASK_REQUIRED` — missing or released own task):** Never open a new Workbench request. If the connected `sap-mcp` gateway does not support `sap_create_transport_task` or returns `OPERATION_UNSUPPORTED`, **never** retry `sap_create_transport_task` or use batched `sap_create_transport_task` workarounds — stop and ask the developer to manually create a development task of type `S` in `SE09/SE10` within that same Workbench request.
  - **Free objects (not locked or held by an open Workbench request):** Open a new Workbench request via `sap_create_transport` / `createTransport` as **Step 1** inside `sap_pr_commit` (with automatic `TRKORR` propagation).
- **Secrets:** Never place SAP credentials or tokens in ABAP sources, `sourceFile` / `argsFile` payloads, or PR/commit titles or bodies.

## 5. ABAP 7.02 Compatibility

Unless the target system is confirmed to run a newer ABAP release, write classic ABAP 7.02-compatible code (avoid 7.40+ syntax such as inline `DATA(...)` declarations, `VALUE #(...)`, `NEW`, `REDUCE`, `CORRESPONDING #(...)`, `CONV`, `|...|` string templates, and host-variable `@` / `FIELDS` Open SQL) following [takt-abap-coding](../takt-abap-coding/SKILL.md), and verify with `sap_format` + `sap_check`.

## 6. Interactive `sap://` Deep Links

Always link SAP artifacts in replies using Markdown links `[Label](sap://...)` so the developer can inspect them directly in the SAP ADE panel (in both T3Code and Orca):

- **SAP Pull Request (primary):** `sap://pr/<number>` (for example `[PR#1](sap://pr/1)`) or `sap://pr/<profileId>/<number>`. `link_pull_request` accepts both `sap://pr/<number>` and `sap://pr/<profileId>/<number>` directly (alongside `https://sap-pr.local/...`), so do **not** construct an internal `sap-pr.local` URL manually.
- **Repository object:** `sap://object/<TYPE>/<NAME>[?view=definition|source|overview|history]`
  - For slash-namespaced objects (e.g. `/SCWM/CL_WM_PACKING`), percent-encode slashes as `%2FSCWM%2FCL_WM_PACKING` or write `sap://object/CLAS//SCWM/CL_WM_PACKING`.
- **DDIC table / structure:** `sap://table/<TABLE>?env=TEST|DEV|PRD[&where=...&fields=F1,F2&maxRows=100&mode=data|struct]`
- **Diff SAP:** `sap://diff/<proposalOrPlanId>[?kind=review|operation|publish|object&type=...&name=...]`
- **CTS transport:** `sap://transport/<TRKORR>[?tab=transports|objects]`
- **Function module:** `sap://fm/<FUNCNAME>`
- **Where-used list:** `sap://where-used/[<TYPE>/]<NAME>`
- **ABAP Unit:** `sap://unit/<TYPE>/<NAME>`
- **Worktree panel tab:** `sap://worktree/<objects|transports|local>[?filter=...]`
- **Repository search:** `sap://search/<QUERY>`

## 7. Checked-Out Local ABAP File Links

When citing checked-out ABAP files in this worktree, link directly to the relative path with a line anchor, for example:

```markdown
[zcl_order.clas.abap](src/zcl_order.clas.abap#L42)
```

## 8. Reporting Takt & Sidecar Bugs (`sap_report_bug`)

`sap_report_bug` files a sanitized, local `glab`-backed bug report when the workbench itself misbehaves. It is available across **all role profiles, including `read-only`**.

### When to Call vs. When NOT to Call

- **Call `sap_report_bug` for:** systemic failures in **Takt**, the **Go sidecar**, **MCP tools/schemas**, **preflight / reconcile / checkpoint logic**, or **UI / bridge contracts**.
- **Do NOT call `sap_report_bug` for:**
  - developer ABAP syntax or business/application logic bugs,
  - missing SAP authorizations (for example `S_DEVELOP`, `S_TABU_DIS`, etc.),
  - transient VPN or network outages.

### Populating Fields & Sanitization

- Populate a concise one-line `title` (`<=200` chars), concise `summary`, reproducible `stepsToReproduce`, `expected` vs `actual`, `severity` (`low` / `medium` / `high` / `critical`), `component` (`ui` / `sidecar` / `mcp` / `publish` / `ddic` / `other`), and optional short `errorDetails` (error code / sanitized diagnostic message only).
- **Strict sanitization:** **Never** include secrets, tokens, passwords, ABAP source code or diffs, SAP table business data, local file paths, corporate domains/URLs, or SAP client/mandant numbers (use only `DEV` / `TEST` / `PRD`).

### Handling Statuses & Diagnostic Error Codes

| Status / Error Code                                                                                                       | Required Action                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disabled`                                                                                                                | Bug reporting is off in settings; continue the task without nagging.                                                                                                                                                                     |
| `pending_consent`                                                                                                         | A sanitized review card is shown in Takt UI; wait for the developer's decision (delivered directly via Zero Human Proxying) and **do not** submit duplicate reports.                                                                     |
| `rejected`                                                                                                                | Respect the developer's decision; **do not** insist or retry unless explicitly asked.                                                                                                                                                    |
| `submitted` / `deduplicated`                                                                                              | Acknowledge briefly (include the returned issue URL / IID if present) and continue the task without creating duplicates.                                                                                                                 |
| `rate_limited`                                                                                                            | Stop retrying and continue the task.                                                                                                                                                                                                     |
| `not_configured` / `glab_not_installed` / `glab_not_authenticated` / `project_inaccessible` / `network_error` / `timeout` | Explain concisely and point the developer to **Settings -> Bug Reporting** (and `glab auth login --hostname <host>` where relevant; localize UI labels when replying in Russian), without ever asking for tokens or credentials in chat. |
