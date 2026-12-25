# Takt (SAP ADE) Domain Glossary

- **Takt (`takt`)**: Agentic Workbench for SAP built as a thin domain layer and theme on top of upstream T3 Code (`apps/web`, Electron desktop, T3 runtime).
- **`takt-core`**: Go sidecar (`sap-ade-sidecar`) + TypeScript contracts + embedded `skillsbundle`. Owns SAP domain logic, SAP PR engine, reconciliation, CTS/ATC integration, and MCP tools.
- **`skillsbundle`**: Built-in SAP/ABAP skills bundled inside `takt-core/sidecar/internal/agentmcp/skillsbundle` and synced via `skills-manifest.json`.
- **Strategy D2 (Upstream UI + SAP Workbench)**: Architectural boundary where upstream T3 Code owns the shell, chat, terminal, Git, navigation, and universal UI primitives, while Takt owns SAP Workbench domain views (`packages/sap-ade-ui`) and the **Takt Classic** theme (_Sichtbeton Light_ / _Basalt Dark_).
- **Upstream Seam Budget (`UPSTREAM_LINE_BUDGET`)**: Automated guard (`scripts/sap-ade/check-seam-budget.mjs`) capping diff lines against upstream T3 Code and forbidding edits to `RED_ZONE` files. New SAP features must add `0` net upstream lines.
- **SAP PR (`sap://`)**: Native pull-request abstraction for SAP ABAP changes (non-Git objects). Lives in T3 Code's unified PR list alongside Git PRs and renders via `SapPrWorkspace`.
- **Reconciliation (`confirmed_applied` / `confirmed_not_applied` / `conflict` / `unknown`)**: Post-failure verification of SAP publication steps against live SAP state and CTS/E071 membership.
- **`RecoveryBlock` / `PendingPublication`**: Persisted lock preventing new commits, merges, or transport/profile changes while an `unknown` mutation outcome remains unresolved.
- **CTS / E071 / STMS**: SAP Change and Transport System. `E071` records object membership in a transport request; STMS tracks transport import status across `DEV -> TEST -> PRD` (shown by color only in UI: green `RC=0`, yellow `RC=4`, red `RC>=8`, gray not imported).
- **`DEV / TEST / PRD` (vs numeric `client`)**: User-facing landscape labels. Numeric SAP client IDs appear only inside profile connection settings, never on cards, headers, or pills.
- **`DEV_DATA`**: Optional 4th read-only slot inside a SAP profile for reading business data and ST22 dumps on `DEV` without exposing client numbers or requiring an external MCP server.
- **Zero Human Proxying**: UX principle that every UI action (batch approval, diff comments, CTS switch, ATC/ST22 run) dispatches directly to the agent as an action event rather than requiring manual copy-paste into chat.
- **Layer A / Layer B QA**: Layer A = UI-only checks without SAP (`vp run dev` + `Replay (dev)`). Layer B = live staging acceptance (`scripts/sap-ade/run-staging-qa.mjs`) in an isolated staging home against read-only `DEV`.
- **Takt Hub (v2.0+ Vision)**: Planned lightweight team collaboration server (SSO, shared projects, cross-user SAP PR review, thread handoff) keeping personal SAP credentials strictly per-user.
