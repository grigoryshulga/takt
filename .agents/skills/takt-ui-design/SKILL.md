---
name: takt-ui-design
description: Apply Takt (SAP ADE) UI/UX design standards, D2 ownership split, five density principles, T3 Code tokens and geometry, and Figma Design Gate rules. Use when designing, critiquing, or reviewing Takt screens, panels, cards, toolbars, or MCP Apps.
---

# Takt UI/UX & Design Gate

Keep every Takt screen indistinguishable in polish from native T3 Code while letting ABAP code and SAP data own the viewport.

## 1. Non-Negotiable UI Invariants (Strategy D2)

- **Ownership split:** Upstream T3 Code owns the shell, chat, terminal, Git, navigation, and universal controls (`Button`, `Input`, `Select`, `Checkbox`, `Badge`, `Tooltip`, `Dialog`). **Takt Classic** is a **theme** (_Sichtbeton Light_ / _Basalt Dark_), never a competing UI kit.
- **Uniform `1px` perimeter borders:** Never use thick left accent borders (`border-left-width > 1px`) or colored vertical strips on cards, batches, banners, alerts, or docs.
- **Flat native surface (no box-in-box):** Follow `PullRequestListRow`, `ThreadDetailsPrRow`, and `PullRequestDetailLayout`: single flat surface (`--background`), `1px` dividers (`border-border/60`), `hover:bg-accent/60`, compact inline statuses, and a single outer `1px` border on chat cards.
- **SAP PR Workbench:** Reuse T3 Code's unified PR list, `sap://` references, thread binding, and right-panel tabs; design `SapPrWorkspace` freely for SAP domain workflows on top of universal primitives.
- **Clean `DEV / TEST / PRD` labels:** Display only canonical `DEV`, `TEST`, `PRD` labels on badges, headers, switchers, cards, and docs. Keep numeric SAP client IDs strictly inside connection settings and never render retired legacy test-tier aliases.
- **Color-only STMS badges:** Convey STMS stage status across `DEV -> TEST -> PRD` purely by semantic tone (green `RC=0`, yellow `RC=4`, red `RC>=8`, gray not imported); put exact return codes and timestamps in the tooltip/popover.
- **Compact publication cards:** Omit ABAP object lists on active publication cards and history rows (object details belong in Diff); omit step counts on active cards; place publication/update timestamps top-right.
- **Unbroken Diff:** Render only PR comments inline inside diff lines. Render ATC findings (`P1`/`P2`/`P3`) as compact gutter markers + subtle line highlight with details and actions in a popover or side panel.
- **Predictable async states:** Show immediate feedback on every action (`pending` spinner + active verb, proportional skeletons, `2px` phased progress bar). Auto-dismiss transient action banners in 4–5 s (with `×` and reset on next action); keep error banners until dismissed or retried.
- **Typography & anonymization:** Avoid middot (`·`/`•`) separators in UI copy and tags; reserve `font/mono` for code, HTTP headers, and SAP technical IDs (`tabular-nums` for counters); reserve `Host Grotesk Medium 500` (`h-[15px]`) exclusively for the `Takt` wordmark; keep zero corporate domains, logins, or SIDs.
- **Zero Human Proxying:** Every UI action (approve/reject batch, inline diff comment, CTS switch, ATC/ST22 run) dispatches directly to the agent as an action event — never ask users to copy-paste UI state into chat.

## 2. Five Density & Clarity Principles

1. **Single-Row Chrome:** No stacked metadata or filter bars; inline metadata into headers (`truncate`) and controls into existing tab/toolbar rows (collapse to a single-row combobox at `360–420px`).
2. **Zero Redundant Chrome:** Remove duplicate buttons, tabs, and counters; place descriptions directly next to the objects or parameters they explain.
3. **Collapsible Workspace:** One-click collapse/close on sidebars; resizable and hideable table columns.
4. **IDE Density Without Noise:** Uniform row heights, compact glyphs over repetitive text pills, parameter descriptions visible in signatures.
5. **Reality-First:** Always ground designs in live T3 Code (`vp run dev` + `Replay (dev)`) rather than mocking shell chrome from memory.

## 3. T3 Code Tokens & Geometry

- **Type scale:** `text-sm` (`14px` body), `text-xs` (`12px` toolbars/headers), `text-2xs` (`11px` metadata), `text-3xs` (`10px` micro-badges/`kbd`).
- **Radii:** `8px` (`--control-radius`), `6px` (`rounded-md`), `4px` (`rounded-sm`), `12px` (`rounded-xl` top-level cards and settings groups only).
- **Desktop heights:** topbar `52px` (`40px` WCO), subheader `40px`/`28px`, buttons `32/28/24/20px`, badges `18/16px`.
- **Colors:** Semantic tokens only (`--background`, `--card`, `--popover`, `--muted`, `--border/60`, `--success/8 dark:/16`, `--warning-surface`, `--error-surface`), zero hardcoded Tailwind palettes; focus ring `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`.

## 4. Figma Design Gate (`gxmIAlzNUV6bWHN5ylRx3q`)

- **Gate depth:** Use a concise text UX spec (no Figma) for tooltips, visibility toggles, or `1px` tweaks; require a full Figma Design Gate for new screens, cards, toolbars, MCP Apps, or layout changes (see [`takt-figma-screen`](../takt-figma-screen/SKILL.md) and [`takt-figma-handoff`](../takt-figma-handoff/SKILL.md)).
- **Canonical pages:** `00 Foundations`, `01 Components`, `02 Screens (Master)`, `03 WIP / <Task>`, `99 Archive`.
- **Hygiene:** Component-first (zero detached instances in `02 Screens`), token-only (zero hardcoded hex/fonts), full Auto Layout with semantic layer names, placed inside `T3Code Shell Mock`.
- **Required states:** Both **Light** and **Dark**, narrow (`360–420px`), split (`~50%`), and **full-width (`1280–1440px`)** with purposeful wide layout (never a stretched narrow column), plus overflow, loading, empty, and error states.
