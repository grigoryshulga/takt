# `@sap-ade/ui`

SAP ADE workbench UI components, stores, and styles consumed by `apps/web/src/sapAde/`.

## Boundaries & Invariants

- Flat UI design gate: never introduce thick left-accent borders (`border-l-2`, `border-l-3`, `border-l-4`, `border-l-[2px..4px]`); rely on subtle hairline borders, spacing, and typography.
- Keep `src/` free of corporate domains and 3-letter environment aliases.
- Browser tests for SAP ADE live in `apps/web/src/sapAde/*.browser.test.tsx`; unit tests live in `packages/sap-ade-ui/`.

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --ui` (runs `@sap-ade/ui` unit tests and Chromium browser tests in `apps/web/src/sapAde`) plus `node scripts/sap-ade/verify.mjs --changed`.
- Relevant Takt skills: `takt-ui-feature` and `takt-figma-*` for UI work, `takt-bugfix` for regressions, `takt-mr-ready` before opening an MR.
