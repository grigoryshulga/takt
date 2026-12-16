# `@sap-ade/core`

Go-only SAP ADE sidecar packaging and TypeScript host/protocol contracts (`src/index.ts`, `src/ports.ts`).

## Boundaries & Invariants

- Never hand-edit or commit binaries under `bin/*`; the release pipeline builds and syncs them (guarded by `verify.mjs` unless `--allow-bin-sync` is explicitly passed).
- Keep `src/` free of corporate hostnames/domains and environment-specific 3-letter aliases.
- Preserve host-agnostic contracts: no T3 Code runtime or UI imports inside `@sap-ade/core`.

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --changed` (or `--full` before MR).
- Relevant Takt skills: `takt-bugfix` for contract/protocol fixes, `takt-mr-ready` before opening an MR.
