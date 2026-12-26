# `@sap-ade/core`

Unified monorepo package owning the Go SAP ADE sidecar (`sidecar/`), embedded ABAP/Takt skills bundle (`skills/` + `sidecar/internal/agentmcp/skillsbundle/`), Go→TS contract generators (`scripts/`), contract parity tests (`test/`), and TypeScript host/protocol contracts (`src/`).

## Layout

- `sidecar/` — Go 1.25 sidecar (`cmd/sap-ade-sidecar`, `cmd/gen-ts-rpc`, `cmd/export-mcp-contract`, `internal/*`, canonical `fakesaptest`).
- `src/` & `src/contracts/` — Host-agnostic TS entrypoints (`index.ts`, `ports.ts`, `mcpToolsContract.ts`, `rpcManifest.ts`) and generated Go→TS contracts (`rpc-types.generated.d.ts`, `rpc-manifest.generated.json`, `mcp-tools-contract.json`).
- `scripts/` — Sidecar builder (`build-sidecar.mjs`), skills bundler (`build-skills-bundle.mjs`), and parity verifiers (`check-wire-dto-parity.mjs`, `check-mcp-contract-parity.mjs`, `check-skills-tool-parity.mjs`).
- `test/` — Pure-Node contract, wire DTO parity, MCP contract parity, and skills-bundle tests.
- `bin/` — Ignored local/CI build output (`bin/<target>/sap-ade-sidecar[.exe]` + `.build-meta.json`); only `.gitkeep` and `.gitignore` are tracked.

## Key Commands

Run from repo root via `pnpm --filter @sap-ade/core run <script>`:

- `contracts:generate` — Regenerate `mcp-tools-contract.json`, `rpc-types.generated.d.ts`, and `rpc-manifest.generated.json` from Go SSOT and format them.
- `contracts:parity` — Verify Go↔TS wire DTO and MCP tool contract parity.
- `skills:sync` / `skills:check` / `skills:parity` — Rebuild or verify the deterministic `skillsbundle` and check tool-name parity against Go MCP registry.
- `test:contracts` — Fast (~2s) full contract gate (`skills:check`, `skills:parity`, `contracts:parity`, `node --test test/*.test.mjs`).
- `lint:sidecar` / `test:sidecar` — Run `go vet -mod=readonly ./...` and `go test -mod=readonly -buildvcs=false -count=1 ./...` in `sidecar/`.
- `node scripts/sap-ade/ensure-sidecar.mjs [--target <linux-x64|win32-x64|darwin-arm64>] [--version <semver>]` — Build the Go sidecar locally from `sidecar/` with `sourceHash` caching in `bin/<target>/.build-meta.json` (or reuse an existing matching CI artifact in ~50ms without Go).

## Boundaries & Invariants

- Never hand-edit generated files in `src/contracts/` or commit binaries under `bin/*`; only `.gitkeep` and `.gitignore` are tracked (`verify.mjs` fails on any other `bin/*` change).
- Keep `src/`, `sidecar/`, and `skills/` free of corporate hostnames/domains, user logins, numeric client IDs, and environment-specific 3-letter aliases.
- Preserve host-agnostic contracts: no T3 Code runtime or UI imports inside `@sap-ade/core`.

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --changed` (or `--full` before MR) plus `pnpm --filter @sap-ade/core run test:contracts` and `pnpm --filter @sap-ade/core run test:sidecar` when touching `sidecar/`.
- Relevant Takt skills: `takt-bugfix` for Go/contract/protocol fixes, `takt-mr-ready` before opening an MR.
