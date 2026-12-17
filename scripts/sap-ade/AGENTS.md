# `scripts/sap-ade`

Zero-dependency Node.js automation for Takt worktree bootstrap, local verification, seam budgets, and releases.

## Boundaries & Invariants

- `sap-ade:gates` runs `node --test scripts/sap-ade/*.test.mjs` on `node:22-alpine` without `node_modules`: use only `node:*` built-in modules (`0` external dependencies).
- Follow Oxlint `effecttsgo/node-builtin-import` with namespace imports (`import * as NodeFS from "node:fs";`), avoid unused disable directives, and guard CLI entrypoints so test imports never execute `main()`.
- Use `NodeProcess.default.on(...)` for process signal/exit handlers to stay compatible with both Node 22 and Node 26.

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --changed` (runs `node --test scripts/sap-ade/*.test.mjs`, gates, `vp fmt --check`, and `effect-tsgo vp lint`).
- Relevant Takt skills: `takt-bugfix` for tooling fixes, `takt-mr-ready` before opening an MR.
