---
name: takt-abap-coding
description: "Classic ABAP 7.02 conventions, naming, Open SQL, error handling, and SAP architecture boundaries for writing and reviewing ABAP code: pre-publish verification with sap_format and sap_check only, and post-publish ATC verification via sap_atc on code already activated in SAP."
---

# ABAP coding

Conventions for writing and reviewing classic ABAP 7.02 code in SAP ADE worktrees.
Worktree checkout, transport binding, and SAP Pull Request lifecycle are handled
by `takt-workflow` (`skill://takt/takt-workflow` via the `sap-ade` MCP server),
not this coding skill. For local Git worktree creation, checkout isolation, or
branch cleanup outside SAP PR operations, use the local `takt-worktree` skill.

## Classic ABAP 7.02 target

Unless the target SAP system is confirmed to run a newer release, write classic
ABAP 7.02 syntax only:

- Do not introduce 7.40+ constructs such as inline declarations (`DATA(...)`,
  `FIELD-SYMBOL(...)`), constructor expressions (`VALUE #(...)`, `NEW`,
  `REDUCE`, `CONV`, `CORRESPONDING #( ... )`), string templates (`|...|`),
  `line_exists`, or `xsdbool`. Use classic `MOVE-CORRESPONDING` where
  applicable.
- Do not use `WITH EMPTY KEY` in internal table declarations (7.40+ syntax);
  choose an explicit classic key (`WITH UNIQUE KEY` / `WITH NON-UNIQUE KEY`) or
  `WITH DEFAULT KEY` only when a DDIC or API contract requires it.
- Use classic Open SQL clause order (`INTO` before `FROM`, e.g.
  `INTO ... FROM ... WHERE ...`) and do not add host-variable escapes (`@`),
  `FIELDS`, or newer SQL expressions. Classic selected-field aliases
  (`column AS alias`) are supported in 7.02.

See [references/modern-abap.md](references/modern-abap.md).

## Architecture boundaries

When working in an SAP ADE worktree whose active SAP profile configures a
profile-level `sap-architecture.json` (under `~/.sap-ade/` / profile
`architecturePath`, not in the ABAP repository root), respect its architectural
boundaries while writing or refactoring ABAP:

- reuse declared shared Z-facades and target-package public facades instead of
  reaching into internal classes,
- stay within declared package dependencies and object naming prefixes, and
- never emit forbidden direct `INSERT`/`UPDATE`/`MODIFY`/`DELETE` statements
  against protected standard or domain tables (prefer the configured facade or
  BAPI).

These constraints are verified deterministically by `sap_check` (`warn` by
default; `error` blocks publication).

## Verify

1. `sap_format` — run with `write: false` to preview formatting or `write: true`
   to apply it (pass `changedOnly: true` on legacy objects). Target 120–150
   characters per line and use spaces instead of tabs. Always review the
   formatting diff for unintended changes to literals, comments, dynamic syntax,
   SQL, and pseudo-comments.
2. `sap_check` — runs an SAP syntax check in the buffer and validates
   `sap-architecture.json` (`warn` by default; `error` blocks publication).
3. `sap_atc` (`action: "check"`) — post-publish only: runs read-only ATC/SCI checks against code already published/activated in SAP (object, package, transport, or published PR). Do not run ATC before publication; pre-publish verification is limited to `sap_format` + `sap_check` (plus optional local linting when configured).
4. **Incremental local formatter and `abaplint` (changed files only):** When a local formatter or `abaplint` is configured, run it **only** on changed `.abap` files rather than the whole repository, and skip cleanly when none are modified:

   ```bash
   git diff --name-only --diff-filter=ACMR -- '*.abap'
   ```

   Pass the resulting file list only when non-empty (for example, guarding with `if [ -n "$files" ]` or skipping the step when output is empty).

## References

Read the file whose branch matches the work. Each is self-contained.

| When the work touches…                                                                     | Read                                                                       |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| object/identifier prefixes, domain vocabulary, naming intent                               | [references/naming.md](references/naming.md)                               |
| assignments, numeric/string types, booleans, constants                                     | [references/language-and-types.md](references/language-and-types.md)       |
| internal tables, Open SQL, database performance                                            | [references/tables-and-database.md](references/tables-and-database.md)     |
| conditions, CASE, nesting, polymorphism                                                    | [references/control-flow.md](references/control-flow.md)                   |
| classes, methods, parameters, calls, design principles                                     | [references/classes-and-methods.md](references/classes-and-methods.md)     |
| messages, exception classes                                                                | [references/errors-and-messages.md](references/errors-and-messages.md)     |
| obsolete statements, scope, variable placement, dynamic constructs, select-options, macros | [references/modern-abap.md](references/modern-abap.md)                     |
| boy-scout refactoring, reports, function modules/RFC, pragmas, environment conventions     | [references/practices-and-process.md](references/practices-and-process.md) |

## Report

State what changed, the pre-publish `sap_format` and `sap_check` results,
post-publish `sap_atc` results when code is already in SAP, and anything
deliberately left untouched or requiring manual review.
