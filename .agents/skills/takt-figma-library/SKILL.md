---
name: takt-figma-library
description: Update Takt variables, tokens, styles, or reusable components in Figma (gxmIAlzNUV6bWHN5ylRx3q). Use when syncing Takt Classic Light/Dark variable modes, typography tokens (font/ui, font/mono, font/brand), or component sets.
---

# Takt Figma Library

Maintain Takt variables, typography foundations, semantic tokens, and reusable components in Figma (`gxmIAlzNUV6bWHN5ylRx3q`) in sync with `packages/sap-ade-ui` and `packages/shared/src/themePalettes.ts`.

## Prerequisites & Hard Guardrails

- **Load companion Figma skills first:** Load `figma-use` before any `use_figma` call and `figma-generate-library` before mutating variables, styles, or reusable components; include both in `skillNames` on mutating `use_figma` calls when supported by the Figma MCP server.
- **Keep `00 · T3Code Base` immutable:** Never edit pages, components, or base styles inside `00 · T3Code Base`. Extend or override in Takt collections/components only.
- **Use semantic T3Code & typography tokens:** Bind `font/ui`, `font/mono`, and `font/brand` typography tokens and T3Code semantic color/surface tokens (`--sap-env-*`, `--sap-obj-*`, `--background`, `--border`). Hardcoded `Inter` fonts and raw Tailwind palette tokens are disallowed.
- **Enforce Light/Dark variable modes:** Define and bind every color and surface through variable modes (`Sichtbeton Light` / `Basalt Dark`) rather than hardcoded hex fills or strokes.

## Steps

1. **Audit code-to-Figma token parity:** Compare target tokens/components against `packages/shared/src/themePalettes.ts` and `packages/sap-ade-ui/src/styles/sap-ade.css`, and inspect existing collections in `gxmIAlzNUV6bWHN5ylRx3q`.
   _Done when:_ exact missing or drifted tokens, typography bindings (`font/ui`, `font/mono`, `font/brand`), and component variants are scoped before any write.
2. **Update variables and modes safely:** Create or update variables with proper scopes, Light/Dark mode values, and semantic aliases without altering `00 · T3Code Base`.
   _Done when:_ every updated variable has both Light and Dark mode values and semantic bindings (zero raw hex overrides or raw Tailwind colors).
3. **Update component sets and verify bindings:** Build or reconcile Takt component variants using uniform `1px` borders, Auto Layout, and bound variables for fills, strokes, typography, spacing, and radii.
   _Done when:_ affected components and instances render cleanly in both Light and Dark modes and return verified IDs/counts from `use_figma`.
4. **Capture specimen preview:** Export PNG previews (`get_screenshot`) of the updated library specimen frame in Light and Dark modes.
   _Done when:_ both Light and Dark specimen previews show legible contrast, clean variant alignment, and intact `00 · T3Code Base`.
