# Takt (SAP ADE) Product Roadmap & Prioritization

**Vision:** A unified workbench for ABAP developers and AI agents where code reading, editing, ATC/ABAP Unit checks, and SAP publication are fast, predictable, and clutter-free.

## Core User Workflows

1. **Fast code & data navigation:** Open classes, programs, DDIC tables, or where-used directly from chat with zero chrome noise.
2. **Safe iterative editing:** Bind a thread to a SAP landscape (`DEV`/`TEST`/`PRD`), review clean diffs, run ATC/ABAP Unit, and publish to CTS without human proxying.
3. **Parallel & team velocity:** Work across parallel threads and methods without lock conflicts, see check results inline, and keep CI fast.

## Horizon

- **v1.4.x (Shipped):** Native SAP PRs (`sap_pr_commit` / `sap_pr_status`), thread-bound SAP profiles, post-publish ATC, decluttered single-row UI & MCP Apps, hot-path speedups, deterministic SAP mocks.
- **v1.5.0 (Shipped):**
  - Tree-sitter ABAP outline and method-level context slices for agents.
  - Method-level publication and locking so parallel threads edit different methods of one class.
  - Inline ATC gutter markers in Diff and per-method ABAP Unit markers.
  - Default `SapPrWorkspace`, Takt Classic theme cleanup, fail-closed Layer B staging QA runner (`scripts/sap-ade/run-staging-qa.mjs`).
- **v1.6.0 (Active — controlled execution, core reliability & seam target `<= 540`):**
  - Controlled ABAP execution tool in `DEV`.
  - Optional 4th read-only `DEV_DATA` slot inside SAP profile.
  - Transactional SQLite publication layer, optimistic worker locking, typed errors, Wire DTO parity in CI, and server-side D2 isolation (`<= 540` upstream lines).
- **v2.0+ Vision (Collaborative SAP ADE):**
  - **v2.0:** Lightweight `Takt Hub` (corporate SSO, teams, shared project configs without sharing personal SAP credentials, cross-user SAP PR review with `Approve`/`Request changes` + inline comments, thread Share/Handoff).
  - **v2.1:** Multiplayer live threads with explicit turn driver / handoff control.
  - **v2.2:** ABAP `CODEOWNERS` by `DEVCLASS`, team review policies, unified review inbox.

## Standing Engineering Priority: CI Speed & Flow

- **Kill MR rebase + CI churn:** merge locally verified ready MRs straight into `main` (skip duplicate branch/MR pipelines with `-o ci.skip` when merging immediately) and fix forward on `main` if post-merge CI catches an issue.
- **Continuous CI optimization (`takt-ci-audit`):** track P50/P90 pipeline times, slowest jobs, cache hit rates, and runner flakes weekly across GitLab CI (`takt`, `takt-core`) and GitHub Actions (`sap-ade-release.yml`), prioritizing concrete changes that cut wall-clock CI minutes.

## Triage Prioritization Rules

1. **Now:** Only P0/P1 bugs, regressions, or blockers of the active release.
2. **Next:** Directly strengthens one of the 3 core workflows, obeys all vetoes (Zero Human Proxying, minimalism, thin seam budget), and has measurable impact.
3. **Reject / Defer:** Features duplicating existing flows or adding heavy UI chrome onto upstream files.
