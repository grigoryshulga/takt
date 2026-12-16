---
name: takt-figma-handoff
description: Prepare an approved Figma frame (gxmIAlzNUV6bWHN5ylRx3q) for frontend implementation. Use when finalizing Auto Layout, variable bindings, semantic layer names, Light/Dark PNG exports, node-ids, and handing off to figma-design-to-code and takt-ui-feature.
---

# Takt Figma Handoff

Prepare approved Takt Figma frames (`gxmIAlzNUV6bWHN5ylRx3q`) so engineers and agents can translate them cleanly via `figma-design-to-code` and [`takt-ui-feature`](../takt-ui-feature/SKILL.md).

## Prerequisites

- Load `figma-use` before any `use_figma` call (and `figma-generate-design` when mutating visible layout), keeping `00 · T3Code Base` immutable.
- Ensure the downstream implementer loads `figma-design-to-code` before `get_design_context` alongside [`takt-ui-feature`](../takt-ui-feature/SKILL.md).

## Steps

1. **Verify full Auto Layout responsiveness:** Inspect the approved frame hierarchy and convert any floating absolute-positioned layers inside responsive regions into proper Auto Layout containers (`HUG` / `FILL` / `FIXED` sizing), keeping `00 · T3Code Base` untouched.
   _Done when:_ resizing the frame across `360–420px` and desktop widths reflows cleanly with zero floating absolute layers in responsive containers.
2. **Audit variable bindings:** Confirm all colors, fills, `1px` strokes, typography (`font/ui`, `font/mono`, `font/brand`), spacing, and corner radii are bound to Figma variables/styles rather than raw hex, `Inter`, or numeric literals.
   _Done when:_ zero unbound raw colors, raw Tailwind values, or hardcoded font families remain on the approved frames.
3. **Clean semantic layer names:** Rename generic layers (`Frame 123`, `Rectangle 4`, `Group 7`) to semantic UI roles matching `packages/sap-ade-ui` concepts (e.g., `Header`, `EnvBadge`, `StmsRoute`, `ActionBar`, `SkeletonState`).
   _Done when:_ the frame layer tree has clear, human- and code-readable semantic names throughout.
4. **Export Light + Dark PNGs and exact `node-id`s:** Capture both **Sichtbeton Light** and **Basalt Dark** PNG screenshots (`get_screenshot`) and record the exact `fileKey` (`gxmIAlzNUV6bWHN5ylRx3q`) and `node-id` for every approved frame and state variant.
   _Done when:_ Light PNG, Dark PNG, and exact `node-id` references exist for every approved frame.
5. **Compile the state checklist & handoff brief:** Verify coverage across Light, Dark, narrow (`360–420px`), text overflow, loading, empty, and error states, and package the brief (frame `node-id`s, Light/Dark PNGs, target `packages/sap-ade-ui` modules, and state checklist) for `figma-design-to-code` + `takt-ui-feature`.
   _Done when:_ every state checklist item is accounted for (present or explicitly N/A) and the handoff package is ready for `figma-design-to-code` + `takt-ui-feature`.
