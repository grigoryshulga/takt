# SAP ADE Go Core (`sidecar/`)

- Keep stdout reserved for JSON-RPC / MCP protocol messages and send diagnostics to stderr.
- For HTTP contract changes and write verification, read [docs/rest-contracts.md](docs/rest-contracts.md).
- Run `go vet -mod=readonly ./... && go test -mod=readonly -buildvcs=false -count=1 ./...` from `sidecar/` with local HTTP fixtures. Never commit `bin/*` in feature/fix/chore MRs — `bin/` tracks only `bin/.gitkeep`, and the 3 supported target binaries (`linux-x64`, `darwin-arm64`, `win32-x64`) plus `manifest.json` and `SHA256SUMS.txt` are built and verified in the `v*` tag release pipeline (`.gitlab-ci.yml`).
- SAP writes flow through confirmed host operations (ADR-0003). Preserve target ETag, locks and CTS checks, and verify source or definitions and CTS before retrying an uncertain mutation.
- Use synthetic credentials in fixtures. Keep real credentials out of source, tool arguments, and logs.
