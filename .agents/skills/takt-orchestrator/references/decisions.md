# Takt (SAP ADE) Architectural Decisions & Invariants (ADR Registry)

Evergreen record of accepted architectural decisions, why they were made, and what they require or forbid.

## 1. Frontend & Upstream Boundary (`ADR-D2-01`..`ADR-D2-06`)

- **ADR-D2-01 — Single Frontend:** Keep upstream `apps/web`, React root, TanStack Router, Effect Atom Registry, host Zustand stores, connection runtime, and Electron preload. **Forbids:** creating a separate web app, a second WebSocket client, or separate auth.
- **ADR-D2-02 — Takt Classic Is a Theme Only:** Takt Classic (_Sichtbeton Light_ / _Basalt Dark_) defines palettes, semantic SAP colors, terminal/syntax colors, and branding. Control geometry, hover/focus/pressed states, and accessibility belong to upstream. **Requires:** every SAP surface stays legible in all T3 Code themes, not only Takt Classic.
- **ADR-D2-03 — Upstream Owns Universal Controls:** Do not maintain a parallel universal UI kit (`SapButton`, `SapBadge`, `SapTooltip`, `SapSelect`, `SapInput`, `SapTabs`, `SapModal`, `SapConfirmDialog`, `SapCheckbox`). Keep only domain-specific SAP components (`SapObjectTree`, `AbapDiffViewer`, `AtcFindingsTable`, `TransportRequestPicker`, `SapSystemBadge`, `SapProfileSwitcher`, `SapLiveStatus`).
- **ADR-D2-04 — Thin Host Adapter (`SapHostControls`):** Pass upstream primitives, navigation, environment access, and agent bridge from `apps/web/src/sapAde/host/` into `packages/sap-ade-ui/src/host/` through a minimal typed React context (`T3SapHostProvider`). **Forbids:** reverse imports `packages/sap-ade-ui -> apps/web` or mirroring full upstream prop surfaces.
- **ADR-D2-05 — Dedicated SAP PR Renderer (`SapPrWorkspace`):** Reuse T3 Code's unified PR list, `sap://` references, thread binding, and right-panel tabs; switch to `SapPrWorkspace` at the single boundary `PullRequestDetailPanel`.
- **ADR-D2-06 — Single Source of Truth per Entity:** No parallel stores or caches. Connection -> T3 `client-runtime`; threads -> T3 projection; right-panel tabs -> `rightPanelStore`; SAP PR domain state -> SAP store / sidecar; themes -> upstream theme system.

## 2. `takt-core` Publication Reliability Invariants (`I-01`..`I-05`)

- **I-01 — Proven CTS/E071 Membership:** Marking a transportable object `merged` requires both a verified operation postcondition and positive CTS/E071 membership proof (strict `$TMP` exception only).
- **I-02 — No Replay on `unknown`:** Any uncertain mutation outcome (`unknown`) forbids both automatic and manual replay until verified by reconciliation evidence.
- **I-03 — Approval Digest Parity:** The effective target approved by the user (`MergeApprovalGrant` digest) must match what executes in SAP. Auto-sync may resolve ETag-only drift only (never alter target text under an existing grant), and a synced-blob read error must never fall back to an old head.
- **I-04 — Single Execution Owner:** Each publication has exactly one authoritative owner (`ExecutionGuard` / `ExecutionEpoch`); stale callbacks and concurrent jobs cannot mutate PR state.
- **I-05 — Recovery Evidence Preservation:** No PR mutation (`Commit`, `Update`, `SyncBaseline`, `AutoSyncBaseline`, transport/draft/thread changes) may wipe unresolved mutation state (`RecoveryBlock` / `PendingPublication`).

### 11 MR Auto-Rejection Criteria

Reject any MR that introduces any of the following:

1. `time.Sleep` goroutine waits.
2. `if err != nil { continue }` swallowing mutation errors.
3. `_ = savePR(...)` or ignored save errors in critical transitions.
4. `InE071: true` global fake bypasses.
5. `strings.Contains(err.Error(), ...)` in new recovery code.
6. Fallback to stale blob on read error.
7. Clearing `LastReconcile` without proof.
8. Auto-selecting the first matching TR.
9. Reporting `success` on an unexecuted check.
10. Mutating `grantID` to current.
11. Any `UPSTREAM_LINE_BUDGET` growth `> 0`.

## 3. Repository, Packaging & Security Decisions

- **Single Issue Tracker:** All Takt issues live in the `takt` repository with `area::*` labels; legacy standalone skills and Orca plugin repos are retired (built-in skills live in `takt-core/sidecar/internal/agentmcp/skillsbundle`).
- **No Committed Binaries:** Sidecar binaries under `bin/*` are never committed to Git; 3 Go sidecar targets (`linux-x64`, `win32-x64`, `darwin-arm64`) are built in CI and materialized on demand via `scripts/sap-ade/ensure-sidecar.mjs`.
- **Personal SAP Accountability:** Every user authenticates to SAP under personal credentials — never a shared service account.
- **Read-Only Staging Gate:** Live Layer B QA runs only in an isolated staging home against a read-only `DEV` profile — never mutating SAP and never touching the working T3 Code database.
- **Strict Public Anonymization:** Zero corporate domains, user logins, SAP SIDs, numeric client IDs, legacy test-tier aliases, or internal ticket keys in public docs, screenshots, issues, or user-facing release notes.

## 4. Takt v2.0.0 Architectural Decisions (Level B, `ADR-V2-01`..`ADR-V2-06`)

- **ADR-V2-01 — 100% SAP PR-Only Mutations:** Every change in SAP—even a single-step edit—goes exclusively through a SAP PR. **Forbids:** `OperationsJournal`, direct UI mutations, and parallel non-PR write paths.
- **ADR-V2-02 — 100% Native React MCP Apps:** T3 Code is the sole host with `0` HTML iframes. All MCP Apps render natively in React over a single typed `SapAppResult` contract, including native React HITL confirmation for `sap_code_execute` (`#136`).
- **ADR-V2-03 — Go→TS Contract Codegen SSOT:** Generate TypeScript RPC and wire contracts from Go via `cmd/gen-ts-rpc` as the single source of truth. **Forbids:** hand-maintained DTO copies and ad-hoc custom wire parsers.
- **ADR-V2-04 — Go-Only ABAP Parsing & ATC/Skills Architecture:** Parse ABAP exclusively in Go (`gotreesitter`) and enforce architecture/quality checks through SAP ATC and skills. **Forbids:** browser `@abaplint/core` bundles and a built-in `domain/architecture` engine.
- **ADR-V2-05 — Thin Node Host + Thin SAP Transport Issue Tracker:** Keep `t3-adapter` thin (`~3K` LOC), owning only auth/keychain, Go sidecar supervision, and PR / Transport Tracker bridges while preserving thin `issue-tracker-sap-transport`. Go owns the SAP domain, settings, sync, and profile pool.
- **ADR-V2-06 — Single Canonical Go `fakesaptest`:** Maintain one canonical Go `fakesaptest` simulator as the single source of SAP behavior across Go tests, E2E, and QA. **Forbids:** parallel JS/TS mock SAP servers.
