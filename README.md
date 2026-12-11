<p align="center">
  <a href="https://grigoryshulga.github.io/takt-docs/">
    <img src="./assets/prod/logo.svg" width="80" height="80" alt="Takt (#6 Takt Miter) logo" />
  </a>
</p>

<h1 align="center">Takt</h1>

<p align="center"><strong>Agentic Workbench for SAP (ERP &amp; EWM)</strong> — an unofficial specialized fork of <a href="https://github.com/pingdotgg/t3code">T3 Code</a>.</p>

<p align="center">
  <a href="https://grigoryshulga.github.io/takt-docs/"><strong>Documentation</strong></a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/getting-started">Getting Started</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/workflow">SAP Workflow</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/architecture">Architecture</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/changelog">Changelog</a>
</p>

**Takt** combines the multi-agent desktop &amp; web workbench inherited from [T3 Code](https://github.com/pingdotgg/t3code) with a dedicated, deterministic SAP engineering layer: isolated Git worktrees, an embedded Go sidecar (`takt-core`), 25+ `sap-ade` MCP tools, a Human-in-the-loop Diff &amp; batch publication gate, and native SAP inspectors.

> **Unofficial Fork Notice:** Takt is an independent, unofficial fork of [T3 Code](https://t3.codes) (`pingdotgg/t3code`, MIT License). It is not affiliated with, endorsed by, or supported by T3 Tools, Inc. See [`TRADEMARK.md`](./TRADEMARK.md).

## What Takt Adds for SAP &amp; ABAP

- **Human-in-the-loop SAP Publishing (`reviewDigest`):** Coding agents prepare changes locally in Git worktrees and submit structured plans via MCP. Activation in `DEV` is blocked until a developer inspects the full Diff and explicitly approves it.
- **Single-Batch Publishing &amp; Recovery:** Combine `$NEW_TRANSPORT`, DDIC structures/tables, interfaces, classes, and syntax checks in one batch with `deferred_upstream` preflight, CTS reconciliation, and resume from step `K+1`.
- **3-Tab SAP Panel &amp; Snapshot Timeline:** Dedicated **Pending**, **Confirmed**, and **Summary** tabs, content-addressed publication snapshots (`.git/sap-ade-publications/`), inline review comments sent back to the agent, and full-context Diff viewer.
- **Built-in SAP Inspectors:** Repository browser, DDIC &amp; SE16 table data viewer, Where-Used graph, ABAP Unit runner, STMS transport overview, and ST22 dump viewer (all users or current user).
- **Embedded Go Sidecar &amp; ABAP 7.02 Tooling:** Zero-runtime Go sidecar (`sap-ade-sidecar`) with role profiles, subagent MCP passthrough, targeted `sap_format` (`changedOnly` / `lineRanges`), and bundled ABAP engineering skills.
- **Built-in `Takt Classic` Theme:** Custom `Sichtbeton Light` and `Basalt Dark` palettes harmonized across chat, ABAP syntax highlighting, Diff viewer, and integrated terminal.
- **Full T3 Code Base:** Bring your own Claude Code, Codex, OpenCode, Antigravity, or ACP agent subscriptions, worktree isolation, terminal, browser preview, and remote access.

## Takt Ecosystem Repositories

| Repository                                                | Role                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [`takt`](https://github.com/grigoryshulga/takt)           | Main desktop &amp; web workbench (T3 Code fork + SAP adapter &amp; UI)                                                  |
| `takt-core`                                               | Go-only domain sidecar (`sap-ade-sidecar`), MCP server, and TypeScript host/protocol contracts                          |
| `takt-skills`                                             | ABAP 7.02 engineering skills bundle, deterministic formatter, and `abaplint` v702 profiles                              |
| `takt-orca-plugin`                                        | Companion SAP Worktrees plugin for Orca IDE sharing `takt-core`                                                         |
| [`takt-docs`](https://github.com/grigoryshulga/takt-docs) | Public VitePress documentation site ([`grigoryshulga.github.io/takt-docs`](https://grigoryshulga.github.io/takt-docs/)) |

## Documentation

- **User &amp; Architecture Docs:** [`https://grigoryshulga.github.io/takt-docs/`](https://grigoryshulga.github.io/takt-docs/)
- **Upstream T3 Code Docs:** [`./docs/README.md`](./docs/README.md) · [Install &amp; Providers](./docs/user/install.md) · [Source Control](./docs/user/source-control.md) · [ACP Providers](./docs/user/providers-acp.md)
- **Fork Engineering Docs:** [`./docs/sap-ade/workflow.md`](./docs/sap-ade/workflow.md) · [`./docs/sap-ade/deployment.md`](./docs/sap-ade/deployment.md) · [`./docs/sap-ade/release-process.md`](./docs/sap-ade/release-process.md) · [`./scripts/sap-ade/README.md`](./scripts/sap-ade/README.md)

## Development &amp; Verification

```bash
pnpm install
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.15 --json
node scripts/sap-ade/verify-desktop-packaging.mjs --json
node --test scripts/sap-ade/*.test.mjs
vp run --parallel --filter @sap-ade/core --filter @sap-ade/t3-adapter --filter @sap-ade/ui typecheck
```

## License &amp; Trademarks

- The source code in this repository is licensed under the [MIT License](./LICENSE).
- The MIT License applies **only to the source code**. Takt uses its own name, wordmark, `#6 Takt Miter` mark, and icons, and is an unofficial fork of T3 Code (see [`TRADEMARK.md`](./TRADEMARK.md)).
