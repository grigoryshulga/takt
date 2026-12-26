# `sap-ade-sidecar`

Pure-Go (`CGO_ENABLED=0`) domain core binary of `@sap-ade/core`. It implements the full SAP ADE engine: bidirectional host daemon (`sap-ade-sidecar host`), 25-tool Agent MCP server (`sap-ade-sidecar mcp`), headless CLI subcommands, SAP IDE REST API (`/api/ide/...`) client pool, and Windows named-pipe framing.

Prebuilt binaries are not committed to Git. Locally the default build produces one binary for the current host target (`bin/<platform>-<arch>/sap-ade-sidecar[.exe]`, gitignored), while release tags build the 3 supported targets (`linux-x64`, `darwin-arm64`, `win32-x64`) plus `manifest.json` and `SHA256SUMS.txt` and publish all 5 files for `@sap-ade/core` to GitLab Generic Package Registry.

## Commands

```sh
go vet -mod=readonly ./...
go test -mod=readonly -buildvcs=false -count=1 ./...
node ../scripts/build-sidecar.mjs --all
```

## MCP Capabilities (`2025-11-25`)

- **Background MCP Tasks (`tasks/*`)**: `tools/call` accepts an optional `task` parameter (`{"ttl": <ms>}`) on tools advertising `execution.taskSupport: "optional"` (`sap_run_unit_tests`, `sap_where_used`, `sap_source_search`), with `tasks/get`, `tasks/result`, `tasks/cancel`, `tasks/list`, and live `notifications/tasks/status` / `notifications/progress` updates.
- **Skills over MCP (`resources/*`)**: serves the 5 embedded Takt MCP workflow skills (`takt-workflow`, `takt-abap-coding`, `takt-atc-fix`, `takt-data-explorer`, `takt-investigation`) at `skill://takt/<slug>` and `skill://takt/<slug>/<path>` immediately after `initialize` with no SAP connection required. `internal/agentmcp/skillsbundle/` is the canonical source of truth. Deprecated `skill://sap-ade/<old-slug>[/<path>]` URIs remain readable via `resources/read` as aliases (requested URI echoed, `_meta: {"canonicalUri", "deprecatedAlias": true}`) and are not listed in `resources/list`. Override locally via `SAP_ADE_SKILLS_DIR` pointing at a directory with the same layout (`skills-manifest.json` + `skills/`).
- **Updating the embedded skills bundle** (from the repository root, zero-dependency Node.js):

```sh
npm run skills:sync   # validate skills/ and atomically regenerate skills-manifest.json
npm run skills:check  # validate skills/ and verify skills-manifest.json is byte-identical
```

REST API contract reference: [docs/rest-contracts.md](docs/rest-contracts.md).
Host protocol specification: [../docs/rfc/0001-go-core-host-protocol.md](../docs/rfc/0001-go-core-host-protocol.md).
