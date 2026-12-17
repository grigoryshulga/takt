---
name: takt-figma-screen
description: Design or update a Takt (SAP ADE) screen, toolbar, or MCP App widget in Figma (gxmIAlzNUV6bWHN5ylRx3q). Use when drawing or reviewing Takt Classic UI mockups, state matrices, narrow panels, or PNG previews for Grid visual critique.
---

# Takt Figma Screen

Create or update screens, toolbars, and MCP App widgets in the Takt Figma file (`gxmIAlzNUV6bWHN5ylRx3q`) while preserving T3Code parity and Takt Classic invariants.

## Prerequisites & Hard Guardrails

- **Load companion Figma skills first:** Load `figma-use` before any `use_figma` call and `figma-generate-design` before any mutating screen/view call; include both in `skillNames` on mutating `use_figma` calls when supported by the Figma MCP server.
- **Keep `00 · T3Code Base` immutable:** Read `00 · T3Code Base` as reference only; create and edit Takt work exclusively on dedicated Takt pages and frames, leaving `00 · T3Code Base` pages and components untouched.
- **Follow Takt Classic invariants (`Sichtbeton Light` / `Basalt Dark`):** Enforce every visual rule from [`takt-ui-feature`](../takt-ui-feature/SKILL.md):
  - Flat native T3Code surface (`1px` `border-border/60` dividers, no box-in-box nesting).
  - Uniform `1px` perimeter borders; thick left accent borders (`border-left-width > 1px`) are disallowed.
  - Clean `DEV`, `TEST`, `PRD` labels without client numbers or legacy test-tier synonyms.
  - Color-only STMS badges (`RC=0` green, `RC=4` yellow, `RC>=8` red, gray pending) with no raw RC digits in the badge.
  - Compact publication cards without ABAP object lists and with top-right timestamps.
  - Predictable loading states (`pending` spinner + active verb, proportional skeleton, `2px` progress track).
  - **No middot-slop:** Keep metadata structured in separate slots or compact pills rather than joining long metadata strings with repeated `·` separators.

## Steps

1. **Cross-check code and `00 · T3Code Base`:** Inspect the real component implementation in `packages/sap-ade-ui` (and `00 · T3Code Base` in Figma) before laying out frames so labels, actions, and hierarchy match shipped behavior.
   _Done when:_ component props, states, and T3Code base tokens are verified against `packages/sap-ade-ui` and `00 · T3Code Base` without modifying `00 · T3Code Base`.
2. **Compose with semantic tokens and Auto Layout:** Build the screen/toolbar/widget using bound Figma variables (colors, `font/ui`, `font/mono`, `font/brand`, spacing, radii) and Auto Layout rather than hardcoded hex colors, raw `Inter`, or detached boxes.
   _Done when:_ all visible frames use library instances/variables and pass structural checks without touching `00 · T3Code Base`.
3. **Cover the required state matrix:** Render and verify every state variant needed for the surface:
   - **Sichtbeton Light** and **Basalt Dark** themes.
   - Narrow panel width (`360–420px`) and text overflow / long-label truncation.
   - Loading, empty, and error states.

   _Done when:_ all required matrix states (Light, Dark, `360–420px` narrow, overflow, loading, empty, and error) are present and free of clipping or overlapping layers.

4. **Export PNG previews and frame links:** Capture PNG screenshots via `get_screenshot` for Light and Dark frames and collect exact Figma frame URLs with `node-id` for Grid visual critique.
   _Done when:_ Light and Dark PNG previews are inspected and exact `node-id` links are included in the output.
