# Takt Docs Real-UI Asset Generator

Reproducible generator for all 56 Takt Docs visual assets (Figma + website) rendered from the real Takt React web UI (`apps/web` + `@sap-ade/ui`) in the **Takt Classic** theme (_Sichtbeton Light_ / _Basalt Dark_), backed by a 100% synthetic local HTTP + WebSocket mock server (zero connections to real SAP, Jira, or GitLab).

## Quick start

```bash
node scripts/sap-ade/docs-assets/capture.mjs --out ~/takt-assets-drop
```

## CLI options

- `--out <dir>` — destination directory (defaults to `~/takt-assets-drop`, supports `~` expansion). Generated media files are written outside the git tree and are never committed.
- `--only <sections>` — optional comma-separated subset of `hero,sap,t3,docs`.
- `--validate-only` — validate an existing output directory (file inventory, exact pixel dimensions, H.264 / 30fps / 4–8s MP4, GIF `<= 3 MB`, and zero corporate leaks).
- `--skip-build` — reuse an existing `apps/web/dist` without rebuilding.

## Output inventory (56 files)

| Section | Logical Viewport (`@2x`) | Pixel Size  | Themes       | Formats                     | Files |
| ------- | ------------------------ | ----------- | ------------ | --------------------------- | ----- |
| `hero/` | `1200×720`               | `2400×1440` | Light + Dark | `PNG`, `WebP`               | 16    |
| `sap/`  | `696×444`                | `1392×888`  | Basalt Dark  | `MP4`, `GIF (≤3 MB)`, `PNG` | 12    |
| `t3/`   | `620×396`                | `1240×792`  | Basalt Dark  | `MP4`, `GIF (≤3 MB)`, `PNG` | 12    |
| `docs/` | `720×450`                | `1440×900`  | Light + Dark | `PNG`, `WebP`               | 16    |

## Synthetic entities

All fixtures strictly use synthetic names and `DEV/100 → TEST → PRD` landscapes:

- `ZCL_ORDER_SERVICE`, `ZTASK_DOCUMENT_ITEM_S`, `ZIF_TASK_DOCUMENT`
- Transport `E01K900142`
- Issue `LT-4821`
- User `DEVUSER`
