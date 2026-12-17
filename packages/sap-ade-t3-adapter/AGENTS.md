# `@sap-ade/t3-adapter`

T3 Code host adapter for SAP ADE: Effect HTTP routes, MCP seam, host services, and bundled skills.

## Boundaries & Invariants

- Any change to bundled skills must pass `node packages/sap-ade-t3-adapter/scripts/sync-skills.mjs --check` (run `pnpm --filter @sap-ade/t3-adapter run skills:sync` after edits).
- Keep upstream seam edits minimal and within `scripts/sap-ade/check-seam-budget.mjs`; never leak corporate domains or environment aliases into `src/`.
- Follow Effect 4 service conventions (`Effect.fn`, typed errors, thin transport handlers).

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --changed` (covers adapter unit tests, seam tests, typecheck, lint, and knip).
- Relevant Takt skills: `takt-bugfix` for adapter/seam defects, `takt-mr-ready` before opening an MR.
