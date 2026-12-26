# RFC-0001: Pure-Go `@sap-ade/core` Engine & Bidirectional Host Protocol (`sap-ade-sidecar host`)

- **Status:** Accepted — v2.0.0 Architecture & Host Protocol (Implemented)
- **Go Toolchain Constraint:** `go 1.25.0` (`CGO_ENABLED=0`), 3 supported cross-compiled release targets (`linux-x64`, `darwin-arm64`, `win32-x64`; zero binaries committed in `bin/`, built and published in the `v*` tag release pipeline).

---

## 1. Architectural Goal (v2.0.0)

Consolidate the entire SAP ADE domain core into a single pure-Go binary (`sap-ade-sidecar`, zero CGO) serving four modes from one codebase:

1. **`sap-ade-sidecar host --state-dir <dir>`** — Long-lived bidirectional JSON-RPC 2.0 over stdio (NDJSON) daemon for IDE hosts.
2. **`sap-ade-sidecar mcp [--worktree <path>] [--state-dir <dir>] [--profile <role>]`** — Standalone agent MCP server (40 tools including `sap_code_execute`, 4 role profiles, embedded `skillsbundle`, MCP Tasks, context spilling, env-policy, `audit.jsonl`) with zero Node.js dependency.
3. **`sap-ade-sidecar fake-sap [--listen 127.0.0.1:0]`** — In-memory fake SAP REST server backed by `internal/fakesaptest`. Prints one JSON readiness line (`{"url":"http://127.0.0.1:<port>","status":"ready"}`) to `stdout` and shuts down cleanly on `SIGINT`/`SIGTERM` for E2E and staging QA.
4. **Utility CLI & Legacy Mode (`version`, `help`, or no args)** — Prints version/help metadata or runs the legacy env-configured SAP MCP server (`SAP_*` environment variables).

### v2.0.0 Key Architectural Properties

- **0 HTML `uiassets` (100% Native React MCP Apps):** Embedded HTML/JS webview bundles (`internal/uiassets`) are completely removed. MCP tools return typed `structuredContent` + JSON output schemas rendered natively by host React MCP Apps, with single-use approval tokens managed in `internal/agentmcp/mcp_apps.go`.
- **40 Agent MCP Tools:** Complete tool catalog exported in `src/mcp-tools-contract.json` (38 agent-facing tools + 2 app-only confirmation tools), including `#136 sap_code_execute` (sandboxed code execution via `internal/codeexec`), PR-first workflow tools, dataset query/composition tools (`internal/dataengine`), ATC/unit/transport inspection tools, and 5 embedded `takt-*` skills (`skill://takt/<slug>`).
- **102 PR-Only Host RPCs:** Legacy `OperationsJournal` and single-operation / ad-hoc diff, publish, and source mutation RPCs are removed. All SAP write workflows flow through SAP PRs (`internal/sappr` + `internal/jobs`).
- **Go AST Codegen (`cmd/gen-ts-rpc`) & Contract Export (`cmd/export-mcp-contract`):** TypeScript RPC types (`src/rpc-types.generated.d.ts`), RPC manifest (`src/rpc-manifest.generated.json`), and MCP tool contracts (`src/mcp-tools-contract.json`) are generated directly from Go sources and verified in CI via `npm run contracts:parity`.
- **Test Backend Isolation (`internal/fakesaptest` + CLI `fake-sap`):** The in-memory fake SAP backend lives in `internal/fakesaptest`. Production `internal/*` packages never import `fakesaptest` in non-test `.go` files; only `*_test.go` files and the `cmd/sap-ade-sidecar` `fake-sap` CLI entrypoint import it.

### Host Responsibilities

Thin IDE host adapters consume `rpcManifest` and `mcpTools` dynamically from `initialize` and own only host-native seams:

- HTTP/WS/MCP auth + routing seam and native React MCP App rendering,
- `host.secrets` (OS keychain / secret store / secret resolver),
- `host.workspace` (project list, worktree lifecycle, Git manager),
- Optional issue-tracker linking hooks and host skill materialization.

---

## 2. Go Package Layout (`sidecar/`)

Go module is `sap-ade-sidecar` (`sidecar/go.mod`, `go 1.25.0`, `CGO_ENABLED=0`).

```text
sidecar/
├── cmd/
│   ├── sap-ade-sidecar/
│   │   ├── main.go                  # Subcommand dispatcher: host | mcp | fake-sap | version | help | legacy-mcp
│   │   ├── host_cmd.go              # `sap-ade-sidecar host` entrypoint
│   │   ├── mcp_cmd.go               # Standalone 40-tool agent MCP server
│   │   ├── fake_sap_cmd.go          # `sap-ade-sidecar fake-sap` HTTP server for E2E/Staging QA
│   │   └── cli_cmd.go               # `version` and `help` utility subcommands
│   ├── gen-ts-rpc/                  # Go AST codegen -> src/rpc-types.generated.d.ts + src/rpc-manifest.generated.json
│   └── export-mcp-contract/         # MCP contract exporter -> src/mcp-tools-contract.json
└── internal/
    ├── abapoutline/                 # ABAP outline & structural symbol extraction
    ├── agentmcp/                    # 40 agent MCP tools (incl. #136 sap_code_execute), 4 role profiles, skillsbundle, spill, MCP tasks, ApprovalTokenManager
    ├── bugreport/                   # Sanitized bug-report bundling and confirmation workflow
    ├── canonical/                   # Byte-identical canonical JSON, SHA-256 hash/digest, storage keys, line normalization
    ├── codeexec/                    # Sandboxed execution runtime backing `sap_code_execute` (#136)
    ├── dataengine/                  # In-memory dataset query, aggregation, pagination, export, and composition
    ├── domain/
    │   ├── abap/                    # ABAP 7.02 deterministic formatter, class-methods parser, customer/namespace naming rules
    │   ├── diagnostics/             # Known SAP error codes, diagnostic phases, localized error messages, credential redactor
    │   ├── failure/                 # Structured retryability & core failure taxonomy
    │   ├── policy/                  # Monotonic DEV/TEST/PRD env policy config, merge, evaluation, `.sap-ade-policy.json`
    │   └── publishorder/            # Pure topological DDIC/ABAP dependency planner & proposal label sanitizer
    ├── engine/                      # Composition root wiring Ports + Store + Pool + Git + SAP PR + Views + AgentMCP + 102 PR-only RPC handlers
    ├── fakesaptest/                 # Test-only in-memory SAP REST backend & fault-injection KV (imported only by *_test.go and `fake-sap` CLI)
    ├── gitworktree/                 # `os.OpenRoot` safe-file, git runner, checkout, diff, local-changes, collision-radar
    ├── golden/                      # Cross-layer golden fixture verification helpers
    ├── httputil/                    # Shared HTTP client/transport helpers
    ├── jobs/                        # Persistent background job runner & KV job store
    ├── operations/                  # Shared SAP operation helpers & specs (no legacy OperationsJournal)
    ├── protocol/                    # Bidirectional NDJSON JSON-RPC 2.0 transport, multiplexer, `$/cancelRequest`, wire DTOs, 102-RPC manifest
    ├── sap/                         # SAP REST/CTS/DDIC/lifecycle client & `ClientPool` (multi-profile keep-alive pool)
    ├── sappr/                       # SAP PR domain model, commit/review/merge runner, reconciler, outbox & store
    ├── store/                       # Pure-Go SQLite KV (`sap_ade_kv` WAL), transactional KV, `settings.json`, `audit.jsonl`
    ├── telemetry/                   # Structured diagnostic metrics & sanitization
    └── views/                       # transport-reader, repository, bindings-summary, object-details, comparison views
```

---

## 3. Storage & Canonicalization Invariants

1. **SQLite Schema (`<stateDir>/state.sqlite`):**
   ```sql
   PRAGMA journal_mode = WAL;
   PRAGMA synchronous = NORMAL;
   PRAGMA busy_timeout = 5000;
   PRAGMA foreign_keys = ON;

   CREATE TABLE IF NOT EXISTS sap_ade_kv (
     key TEXT PRIMARY KEY NOT NULL,
     value_json TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   ```
   Directory mode `0700`, DB/WAL/SHM file mode `0600`.
2. **Canonical JSON & SHA-256 Digests (`internal/canonical`):**
   - Objects: keys sorted lexicographically, serialized as `{"k1":v1,"k2":v2}` with NO whitespace and NO HTML escaping (`SetEscapeHTML(false)`).
   - Arrays: `[v1,v2]` recursively canonicalized.
   - `Hash(s)` = lowercase hex SHA-256 of UTF-8 bytes of `s`.
   - `Digest(v)` = `Hash(CanonicalJSON(v))`.
   - Key formats:
     - Workspace binding: `workspace-<Hash(workspaceId)>`
     - SAP PR records, reviews, outbox, and background jobs: stored atomically in `sap_ade_kv` via transactional KV (`internal/sappr`, `internal/jobs`)
     - Environment policy: loaded from `.sap-ade-policy.json` and host/core settings (`internal/domain/policy`)
     - Audit JSONL stream: `<stateDir>/audit.jsonl` (or KV fallback `sap-audit-log-v1-audit.jsonl` when `hostStorage` lacks `appendLine`).
3. **Settings File (`<stateDir>/settings.json`):**
   Atomic write (`0600`), JSON object containing `{ agentMcp, allowUnprotectedFileSecrets, executable, mcpRoleProfile, mcpSpillThresholdBytes, ... }`.

---

## 4. Bidirectional Host Wire Protocol (`sap-ade-sidecar host`)

### 4.1 Transport & Framing

- **Channel:** `stdin` (Host → Go) and `stdout` (Go → Host). `stderr` is reserved strictly for fatal startup diagnostics (never secrets).
- **Framing:** Newline-delimited UTF-8 JSON (`\n` terminated, max frame size `16 MiB` to accommodate large diffs/source snapshots; reject frames exceeding limit with `-32600`).
- **Protocol:** Standard **JSON-RPC 2.0**, **full-duplex multiplexed**:
  - Both sides may send requests (with unique `id`) and notifications (without `id`) concurrently on the same stdio streams.
  - ID namespaces MUST NOT collide:
    - Host → Go requests use string or positive integer IDs (recommended: `"h-1"`, `"h-2"`, ... or positive integers `1, 2, ...`).
    - Go → Host reverse callback requests use string IDs prefixed with `"g-"` (`"g-1"`, `"g-2"`, ...).
  - **Deadlock Freedom Rule:** Both sides MUST dispatch every incoming request asynchronously (Go: one goroutine per request; Node/TS: non-blocking Promise handler) and serialize outgoing writes through a dedicated writer queue/channel.
- **Cancellation:** Either side cancels an in-flight request by sending notification:
  ```json
  { "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": "h-42" } }
  ```
  The receiver cancels the corresponding `context.Context` / `AbortController`. If the request finishes with cancellation, it replies with JSON-RPC error code `-32800` (`"Request cancelled"`) or RPC envelope error.

### 4.2 Lifecycle (`Host → Go`)

#### `initialize` (request)

Sent once immediately after spawning `sap-ade-sidecar host --state-dir <dir>`.

Params:

```json
{
  "protocolVersion": "1.0",
  "hostName": "IDEHost",
  "stateDir": "/path/to/state/sap-ade",
  "capabilities": {
    "hostStorage": false,
    "hostSettings": false,
    "focusViaCaller": true,
    "openPanel": true,
    "statusBar": true,
    "registerCommands": false
  },
  "config": {
    "mcpServerName": "sap-ade",
    "diffDirectory": ".sap-ade-diffs",
    "historyDirectory": ".sap-ade-history",
    "viewDirectory": ".sap-ade-views",
    "contextDirectory": ".sap-ade/context",
    "contextSpillThresholdBytes": 8192,
    "contextSpillMaxFiles": 50,
    "contextSpillMaxAgeMs": 86400000,
    "mcpRoleProfile": "full",
    "publicationGitSubdir": "sap-ade-publications",
    "auditLogFile": "audit.jsonl",
    "policyFileName": ".sap-ade-policy.json"
  }
}
```

Result:

```json
{
  "protocolVersion": "1.0",
  "coreVersion": "2.0.0",
  "rpcManifest": [
    { "method": "sap.context", "access": "read-only", "stateful": false },
    { "method": "sap.pr.merge", "access": "operate", "stateful": true }
  ],
  "mcpTools": [
    { "name": "sap_task_context", "description": "...", "inputSchema": { ... }, "annotations": { ... } }
  ]
}
```

- `commands?: string[]` is reserved in the wire schema and omitted in v2.0.0 (`InitializeResult.Commands` is empty).
- Hosts consume `rpcManifest` and `mcpTools` (the built-in descriptor subset from `AllToolDescriptors()`) dynamically from `initialize`, and validate TS contracts against `src/rpc-manifest.generated.json` (102 RPCs) and `src/mcp-tools-contract.json` (40 MCP tools: 38 agent + 2 app-only).

#### `shutdown` (request)

Params: `{}`. Drains active requests, closes HTTP pool & SQLite cleanly, responds `{ "ok": true }`, then exits `0` once stdin closes (or after 2s grace).

### 4.3 Host → Go Requests

#### `rpc.call`

Params:

```json
{
  "method": "sap.context",
  "params": { "workspaceId": "..." },
  "caller": {
    "surface": "panel",
    "contributionId": "sap",
    "workspaceId": "...",
    "threadId": "..."
  }
}
```

Result (matches `RpcEnvelope` / `SapAdeRpcResponse` contract):

- Success: `{ "ok": true, "data": <any> }`
- Error: `{ "ok": false, "code": "rpc_error" | "not_found", "error": "<redacted string>", "reviewState"?: "stale" | "unknown" }`

#### `mcp.request`

Forwards an MCP JSON-RPC 2.0 message for a verified worktree scope.
Params:

```json
{
  "identity": {
    "worktreeRoot": "/abs/path/to/worktree",
    "threadId": "optional-thread-id",
    "roleProfile": "read-only | abap-author | cts-ops | full (optional)"
  },
  "message": {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": { "name": "sap_task_context", "arguments": {} }
  }
}
```

- `identity.roleProfile?: "read-only" | "abap-author" | "cts-ops" | "full"` optionally overrides the effective MCP role profile for this request (taking precedence over persisted `mcpRoleProfile` setting and `config.mcpRoleProfile`).

Result:

```json
{
  "response": { "jsonrpc": "2.0", "id": 1, "result": { ... } }
}
```

(`response: null` for JSON-RPC notifications.)

#### `audit.query`

Params: `AuditQuery` object. Result: `AuditQueryResult`.

#### `settings.getAll` / `settings.set` _(optional convenience for host UI sync)_

- `settings.getAll`: Params `{}` → Result `{ "values": Record<string, any> }`
- `settings.set`: Params `{ "key": string, "value": any }` → Result `{ "ok": true }`
  - Mutating settings emits `ui.event` with topic `"sap.settings.changed"` and payload `{ "key": string, "agentMcp": bool, "mcpRoleProfile": string }` so hosts never hold stale cached settings.

#### `command.execute` _(reserved in v2.0.0)_

Reserved extension point for host-dispatched core commands (`Params: { "name": string, "args"?: any }`). In v2.0.0 no core commands are registered, so `command.execute` returns JSON-RPC error code `-32601` (`Unknown command: <name>`).

### 4.4 Host → Go Notifications (no `id`)

- `workspace.changed`: `{ "workspaceId"?: string }`
- `workspace.removed`: `{ "workspaceId"?: string, "workspaceListId"?: string }`
- `settings.changed`: `{ "key": string }` _(when `capabilities.hostSettings === true`)_
- `$/cancelRequest`: `{ "id": string | number }`

### 4.5 Go → Host Reverse Callbacks (requests with `id: "g-..."`)

#### Required Secret Port (`host.secrets.*`)

- `host.secrets.protectionStatus` `{}` → `{ "protected": bool, "backend": "keychain"|"safeStorage"|"1password"|"file-0600"|"none", "detail"?: string }`
- `host.secrets.get` `{ "key": string }` → `{ "value": string | null }`
- `host.secrets.set` `{ "key": string, "value": string }` → `{ "ok": bool, "error"?: string }`
- `host.secrets.delete` `{ "key": string }` → `{ "ok": bool, "error"?: string }`

#### Required Workspace Port (`host.workspace.*`)

- `host.workspace.listProjects` `{}` → `{ "projects": ProjectRef[], "truncated": bool }`
- `host.workspace.listWorkspaces` `{}` → `{ "workspaces": WorkspaceRef[], "truncated": bool }`
- `host.workspace.readFocusedContext` `{}` → `{ "workspaceId"?: string, "hostId"?: string } | null` _(only called when `capabilities.focusViaCaller !== true` or no `caller.workspaceId` was provided)_.
  - **Host-side `workspaceId` decoding invariant:** The host owns decoding its own `workspaceId` encoding into `hostId`. Go core treats `hostId` as authoritative (`""` or `"local"` = local worktree; any other value = non-local/rejected) and does NOT duplicate host-specific `workspaceId` parsers.
- `host.workspace.createWorktree` `{ "projectId": string, "hostId"?: string, "name": string, "baseBranch"?: string }` → `{ "workspaceId": string, "worktreePath"?: string, "branch"?: string }`
- `host.workspace.openWorkspace` `{ "workspaceId": string }` → `{ "opened": bool }`

#### Optional Storage/Settings Callbacks _(ONLY used if host explicitly sets `capabilities.hostStorage: true` or `capabilities.hostSettings: true`)_

- `host.storage.get` `{ "key": string }` → `{ "value": any, "found": bool }`
- `host.storage.set` `{ "key": string, "value": any }` → `{ "ok": true }`
- `host.storage.delete` `{ "key": string }` → `{ "deleted": bool }`
- `host.storage.keys` `{}` → `{ "keys": string[] }`
- `host.storage.appendLine` `{ "stream": string, "line": string }` → `{ "ok": true }`
- `host.storage.readLines` `{ "stream": string, "maxLines"?: number }` → `{ "lines": string[] }`
- `host.settings.get` `{ "key": string }` → `{ "value": any, "found": bool }`
- `host.settings.getAll` `{}` → `{ "values": Record<string, any> }`
- `host.settings.set` `{ "key": string, "value": any }` → `{ "ok": true }`

### 4.6 Go → Host Push Notifications (no `id`)

- `ui.event`: `{ "topic": SapUiTopic, "payload": Record<string, any> }`
- `ui.notify`: `{ "title": string, "body"?: string, "tone"?: "info"|"warning"|"error"|"success" }`
- `ui.statusBar`: `{ "items": StatusBarItemUpdate[] }`
  - `StatusBarItemUpdate` schema:
    ```json
    {
      "id": "sap-target | sap-approvals | agent-mcp | string",
      "visible": true,
      "text": "optional string",
      "tooltip": "optional string",
      "tone": "neutral | success | warning | danger (optional)",
      "command": "optional command name"
    }
    ```
  - `visible` is a required boolean (always explicitly serialized as `true` or `false`, never omitted) so hosts never interpret an absent field as hidden.
- `ui.openPanel`: `{ "panel": "sap"|"repository"|"operations", "workspaceId"?: string, "threadId"?: string }`
  - `workspaceId` and `threadId` are optional scope hints forwarded to hosts that track per-workspace/per-thread panels; hosts with global panels may ignore them.
- `editor.openLocalFile`: `{ "workspaceId": string, "relativePath": string, "readonly"?: bool }`
- `editor.openSapView`: `{ "workspaceId": string, "viewKind": "diff"|"inspector"|"table"|"history", "snapshotPath": string, "viewId"?: string, "token"?: string, "document"?: any }`
- `host.log`: `{ "level": "debug"|"info"|"warn"|"error", "message": string, "meta"?: Record<string, any> }`

---

## 5. Complete RPC Manifest Classification (102 PR-Only Core RPCs: 56 Read-Only + 46 Operate)

Canonical SSOT: `sidecar/internal/protocol/manifest.go` → generated into `src/rpc-manifest.generated.json` by `cmd/gen-ts-rpc`.

### Read-Only RPCs (`access: "read-only"`, 56 methods)

`sap.atc.check`, `sap.atc.variants`, `sap.audit.list`, `sap.binding.get`, `sap.bindings.summary`, `sap.bridge.status`, `sap.bugReports.checkGlab`, `sap.bugReports.get`, `sap.bugReports.list`, `sap.classOverview`, `sap.collisions`, `sap.compare.envs`, `sap.context`, `sap.context.read`, `sap.dataset.aggregate`, `sap.dataset.distinct`, `sap.dataset.export`, `sap.dataset.meta`, `sap.dataset.page`, `sap.diff.readSnapshot`, `sap.dumps.list`, `sap.dumps.read`, `sap.jobs.list`, `sap.local.list`, `sap.local.objectChanges`, `sap.local.uncommitted`, `sap.locks.status`, `sap.navigation.outline`, `sap.navigation.resolve`, `sap.navigation.typeMetadata`, `sap.objectDetails`, `sap.package.info`, `sap.pr.activity`, `sap.pr.diff`, `sap.pr.diffFileContents`, `sap.pr.get`, `sap.pr.list`, `sap.repository.children`, `sap.repository.search`, `sap.repository.source`, `sap.settings`, `sap.settingsBranches`, `sap.sourceSearch`, `sap.sync.exportSnapshot`, `sap.table.data`, `sap.transport`, `sap.transport.importHistory`, `sap.transportOptions`, `sap.transportPackages`, `sap.transports.inspect`, `sap.transports.search`, `sap.transports.trackerGet`, `sap.transports.trackerList`, `sap.transports.trackerScopes`, `sap.whereUsed`, `sap.workspacePackages`

### Operate RPCs (`access: "operate"`, 46 methods)

- **Stateful SAP PR merge/reconcile RPCs (`stateful: true`, 4 methods):**
  `sap.pr.acceptSapState`, `sap.pr.merge`, `sap.pr.reconcile`, `sap.pr.resumeMerge`
- **Standard operate RPCs (`stateful: false`, 42 methods):**
  `sap.attach`, `sap.bindTransport`, `sap.binding.assignOwner`, `sap.binding.set`, `sap.bridge.prepareInstall`, `sap.bugReports.confirm`, `sap.bugReports.reject`, `sap.checkoutClass`, `sap.createTransport`, `sap.local.format`, `sap.navigation.take`, `sap.package.change`, `sap.pr.close`, `sap.pr.comment`, `sap.pr.postAtcRerun`, `sap.pr.recheck`, `sap.pr.replyThread`, `sap.pr.resolveThread`, `sap.pr.submitReview`, `sap.pr.syncBaseline`, `sap.pr.update`, `sap.refreshPackageTransport`, `sap.repository.checkout`, `sap.repository.openSource`, `sap.settingsCatalog`, `sap.settingsDeleteEnvironment`, `sap.settingsDeleteProfile`, `sap.settingsDetach`, `sap.settingsDuplicateProfile`, `sap.settingsImport`, `sap.settingsSaveEnvironment`, `sap.settingsSaveProfile`, `sap.settingsSetAdapter`, `sap.settingsSetAgentMcp`, `sap.settingsSetBugReporting`, `sap.settingsSetDefault`, `sap.settingsSetPrWritingStyle`, `sap.settingsTest`, `sap.sync.importSnapshot`, `sap.transports.trackerCreate`, `sap.unbindTransport`, `sap.unit.run`

---

## 6. Codegen, Contract Parity & Release Pipeline

1. **Go → TS Contract Codegen:**
   - `npm run contracts:generate` runs `sidecar/cmd/export-mcp-contract` (`src/mcp-tools-contract.json`, 40 MCP tools) and `sidecar/cmd/gen-ts-rpc --write` (`src/rpc-types.generated.d.ts` + `src/rpc-manifest.generated.json`, 102 RPCs).
   - `npm run contracts:parity` enforces byte-identical parity between Go AST/manifests and generated TS/JSON artifacts.
2. **Embedded MCP Skills Bundle:**
   - `sidecar/internal/agentmcp/skillsbundle/skills/` is the canonical SSOT of the 5 built-in `takt-*` skills (`skill://takt/<slug>`), checked by `npm run skills:check` and `npm run skills:parity`.
3. **Verification & E2E Harness:**
   - Pure-Go tests run with `-race` (`go test -mod=readonly -buildvcs=false -race ./...`) using `internal/fakesaptest`.
   - External host E2E and staging QA suites spawn `sap-ade-sidecar fake-sap --listen 127.0.0.1:0`, parse the `{"url":"...","status":"ready"}` stdout line, run against the fake SAP REST server, and terminate via `SIGINT`/`SIGTERM`.
4. **Release Artifacts:**
   - `bin/` tracks only `bin/.gitkeep`; the 3 cross-compiled binaries (`linux-x64`, `darwin-arm64`, `win32-x64`), `manifest.json`, and `SHA256SUMS.txt` are built and published by the `v*` tag release pipeline.
