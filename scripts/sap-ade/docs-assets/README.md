# Takt Docs Real-UI Asset Generator

Reproducible generator for all 68 Takt Docs v1.4.0 visual assets (Figma + website) rendered from the real Takt React web UI (`apps/web` + `@sap-ade/ui`) in the **Takt Classic** theme (_Sichtbeton Light_ / _Basalt Dark_), backed by a 100% synthetic local HTTP + WebSocket mock server (zero connections to real SAP, Jira, or GitLab).

## Quick start

```bash
node scripts/sap-ade/docs-assets/capture.mjs --out ~/takt-assets-drop
```

## CLI options

- `--out <dir>` — destination directory (defaults to `~/takt-assets-drop`, supports `~` expansion). Generated media files are written outside the git tree and are never committed.
- `--only <sections>` — optional comma-separated subset of `hero,sap,t3,docs`.
- `--validate-only` — validate an existing output directory (file inventory, exact pixel dimensions, H.264 / 30fps / 4–8s MP4, GIF `<= 3 MB`, and zero corporate leaks).
- `--skip-build` — reuse an existing `apps/web/dist` without rebuilding.

## Output inventory (68 files)

| Section | Logical Viewport (`@2x`) | Pixel Size  | Themes       | Formats                     | Files |
| ------- | ------------------------ | ----------- | ------------ | --------------------------- | ----- |
| `hero/` | `1200×720`               | `2400×1440` | Light + Dark | `PNG`, `WebP`               | 16    |
| `sap/`  | `696×444`                | `1392×888`  | Basalt Dark  | `MP4`, `GIF (≤3 MB)`, `PNG` | 12    |
| `t3/`   | `620×396`                | `1240×792`  | Basalt Dark  | `MP4`, `GIF (≤3 MB)`, `PNG` | 12    |
| `docs/` | `720×450`                | `1440×900`  | Light + Dark | `PNG`, `WebP`               | 28    |

### Covered v1.4.0 screens

- SAP panel: `Объекты` and `Транспорты` tabs (`hero-01-sap-objects`, `hero-02-sap-transports`, `docs-sap-panel`, `sap-02-objects-transports`)
- Unified Class Viewer (`hero-03-class-viewer`)
- Updated SE16 / DDIC table viewer (`docs-se16-table`)
- Native `SAP PR` filter, PR detail & post-publish ATC (`hero-04-pr-post-atc`, `docs-pr-post-atc`, `sap-01-pr-post-atc`)
- Minimal interactive MCP App in chat (`hero-01-sap-objects`, `docs-mcp-app`)
- `Settings / SAP` landscape & profiles (`docs-settings-sap`), `Reporting` (`docs-settings-reporting`), and thread SAP profile switcher (`docs-profile-switcher`)

## Synthetic entities

All fixtures strictly use synthetic names and anonymized `DEV → TEST → PRD` landscapes (no client numbers):

- `ZCL_ORDER_SERVICE`, `ZTASK_DOCUMENT_ITEM_S`, `ZIF_TASK_DOCUMENT`
- Transport `E01K900142`
- Issue `LT-4821`
- User `DEVUSER`
