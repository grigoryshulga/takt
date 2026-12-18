# SAP ADE — T3Code-Native Design System Specification (`v0.5.0`)

This document is the authoritative visual, structural, and interaction specification for `@sap-ade/ui` inside T3 Code. Every surface in `packages/sap-ade-ui/src/` and host slot in `apps/web/src/sapAde*.tsx` must look, feel, and behave as if built by the T3 Code core team alongside `DiffPanel`, `PullRequestDetailPanel`, `FileExplorerPane`, and `Settings`.

---

## 1. Executive Audit: Why SAP ADE Previously Felt Foreign

1. **Multi-decker "triple chrome" headers in the Right Panel:** T3 Code's `RightPanelTabs` already renders the 52px top tab bar (`[SAP]`). Below it, `SapRightPanel` rendered a two-row header (`SAP` + `SapTargetBadge` + Refresh + Settings + 6 tabs), and then every child surface (`WorktreeHeader`, `SapOperationsPane`, `SapRepositoryPane`, `SapDiffPane`, `SapInspectorPane`, `SapTablePane`) rendered _another_ title bar repeating the surface name, repeating `SapTargetBadge`, repeating Settings, and stacking another tab bar + search box (up to 5 chrome bars before content).
2. **`Settings → SAP` bypassed T3 Code's Settings layout:** T3 Code's `_chat.settings.tsx` already wraps `/_chat/settings/sap` inside `AppRouteModal` with the `Settings > SAP` breadcrumb header. `SapSettingsPage` ignored T3 Code's `max-w-4xl` readable lane (`px-5 pt-6 pb-12 sm:px-6 gap-8`) and `SettingsSection` / `SettingsGroup` / `SettingsRow` anatomy, rendering full-bleed `p-3` edge-to-edge cards with a duplicate `<h1>Настройки SAP</h1>` header and nested `border-border/64` sub-boxes.
3. **Control & token drift from `apps/web/src/components/ui/*`:**
   - Used non-standard `border-border/64` instead of T3 Code's `border-border/60` (chrome/groups), `border-border/50` (row dividers), and `border-input` (`bg-popover` / `bg-background` light, `dark:bg-input/32` dark).
   - `SapTabs` lacked T3 Code's segmented pill track (`rounded-lg bg-input/40 p-0.5` with `bg-background shadow-xs/10 dark:bg-input/72` active pill) and tinted _every_ numeric count badge in amber warning (`bg-warning/16 text-warning-foreground`), making normal object/transport counts look like warnings.
   - `SapButton`, `SapInput`, `SapSelect`, and `SapCheckbox` lacked T3 Code's tactile top bevels, `compact` (`h-7 text-xs`) panel sizing, custom checkbox indicator, and dark-mode native `<option>` contrast.
   - `SapSkeleton` used continuous `animate-pulse` instead of T3 Code's stepped `animate-skeleton` (which avoids 120Hz GPU compositor churn).
4. **Missing v0.5.0 UX refinements:** Worktree still split `Объекты` and `Правки` into 4 cramped tabs instead of consolidating into a clean 3-tab workflow (`Объекты`, `Запросы`, `Подтверждения`), MR approval cards used verbose key-value tables instead of compact header/footer metadata (timestamp top-right, `+added/-deleted` bottom-left, clickable CTS chip bottom-right, live pipeline progress, 1-click pending reject), and `SapDiffApprovalBar` sat above the diff as a heavy card instead of docking cleanly at the bottom with progress and reduced-motion-safe swoosh/wiggle feedback.

---

## 2. Semantic CSS Token Mapping (Light, True-Black Dark & Custom Themes)

**Zero hardcoded hex/RGB colors and zero `--orca-*` tokens.** T3 Code supports Light mode (`zinc-25` canvas), True-Black Dark mode (`#000` canvas, lifted `neutral-950` surfaces, `white/8%` hairline borders), and runtime themes (`t3-chat`, `grove`, `ocean`, `ember`, `iris`) via `html[data-theme-id]` and contrast boost variables (`--contrast-*`).

**CSS rule:** Never write `.dark` selectors in CSS; use Tailwind `dark:` utilities in JSX or `@variant dark` / `@variant light` in `sap-ade.css`. Never use inline `style={{ ... }}` for static values expressible in Tailwind; dynamic runtime values (e.g. progress bar `width: ${pct}%`) are allowed.

| Role                         | T3 Code Token / Utility                                                     | Light Appearance                         | Dark Appearance (`#000` canvas)          | Usage in SAP ADE                                                   |
| :--------------------------- | :-------------------------------------------------------------------------- | :--------------------------------------- | :--------------------------------------- | :----------------------------------------------------------------- |
| **Panel / Page Canvas**      | `bg-background text-foreground`                                             | `zinc-25` / `zinc-900`                   | `#000` / `neutral-100`                   | Root of `SapRightPanel`, panes, `SapSettingsPage`                  |
| **Grouped Card / Section**   | `bg-card/40` or `bg-card` + `border-border/60`                              | White (`40%–100%`) + `zinc-200/60`       | Lifted `neutral-950` + `white/8%`        | Settings groups, MR approval cards, inspector summary cards        |
| **Docked Footer / Bar**      | `bg-card/80 surface-glass border-t border-border/60`                        | Translucent white + blur                 | Translucent lifted dark + blur           | `SapDiffApprovalBar`, `ObjectFooterCard`, `ObjectActionsFooter`    |
| **Subtle Fill / Track**      | `bg-muted/40`, `bg-input/40`                                                | `zinc-50` / `zinc-300/40`                | `white/3%` / `white/11%`                 | Segmented tab tracks (`bg-input/40`), subtle banners               |
| **Code / Snippet Surface**   | `bg-code` (`var(--code-background)`)                                        | `90% card + 10% bg`                      | Lifted dark code surface                 | ABAP/JSON `<pre>` blocks, diff fallbacks, where-used snippets      |
| **Row Hover / Selected**     | `hover:bg-accent/60`, `bg-accent text-accent-foreground`                    | `zinc-100`                               | `white/4%`                               | Tree rows, transport rows, diff file rows, table rows              |
| **Control Surface**          | `border-input bg-background dark:bg-input/32`                               | White + `zinc-300` border                | `white/11%` @ 32% fill                   | `SapInput`, `SapSelect`, `SapTextarea`, `outline` buttons          |
| **Primary Text**             | `text-foreground`                                                           | `zinc-900`                               | `neutral-100`                            | Titles, object names, primary labels                               |
| **Secondary / Meta Text**    | `text-muted-foreground`                                                     | `zinc-500`                               | `neutral-400`                            | Subtitles, descriptions, timestamps, counts, hints                 |
| **Placeholder / Muted Icon** | `placeholder:text-placeholder`, `text-icon-muted` / `text-muted-foreground` | `zinc-500`                               | `neutral-400`                            | Search/form placeholders, leading row/input icons                  |
| **Chrome Hairline**          | `border-border/60`                                                          | `zinc-200/60`                            | `white/8%` @ 60%                         | Subheaders, sidebars, section borders, sticky footers              |
| **Internal Row Divider**     | `border-border/50` or `divide-border/50`                                    | `zinc-200/50`                            | `white/8%` @ 50%                         | Rows inside `SettingsGroup`, tables, lists                         |
| **Primary Action**           | `bg-primary text-primary-foreground border-primary`                         | Theme primary (`oklch(0.488 0.217 264)`) | Theme primary (`oklch(0.571 0.21 264)`)  | Primary CTAs (`Подтвердить`, `Сохранить`, `Привязать`)             |
| **Success (DEV / +lines)**   | `bg-success/8 dark:bg-success/16 text-success-foreground border-success/32` | `emerald-700` on `emerald/8%`            | `emerald-400` on `emerald/16%`           | `DEV` badge, `+added` diff stats, verified badges, receipts        |
| **Warning (TEST / Stale)**   | `bg-warning-surface text-warning-foreground border-warning/32`              | `amber-700` on `amber/8%`                | `amber-400` on `amber/16%`               | `TEST` badge, collision radar, `file-0600` warning, pending counts |
| **Danger (PRD / -lines)**    | `bg-error-surface text-error-foreground border-error/32` / `bg-destructive` | `red-700` on `red/8%`                    | `red-400` on `red/16%`                   | `PRD` badge & alerts, `-deleted` stats, destructive CTAs, errors   |
| **Info**                     | `bg-info/8 dark:bg-info/16 text-info-foreground border-info/32`             | `blue-700` on `blue/8%`                  | `blue-400` on `blue/16%`                 | Read-only diff notice, informational callouts                      |
| **Overlays & Modals**        | `dropdown-glass`, `dialog-glass`, `dialog-backdrop`                         | Frosted light glass                      | Frosted dark glass + top inner highlight | `SapTooltip`, `ColumnsPopover`, `SapModal`, `SapConfirmDialog`     |

---

## 3. Typography, Density, Geometry & Motion

### 3.1 Typography Scale

- **UI Sans (`font-sans`):** Inherited from root (`Inter Variable` / system UI).
- **Code & Technical Identifiers (`font-mono`):** Mandatory on SAP object names (`ZCL_*`, `Z_*`), transport numbers (`DEVK900123`), client/system routes (`ERP/100`), SHA digests, line numbers, and ABAP/JSON snippets. Always add `tabular-nums` to counters, diff stats (`+12 -4`), pagination (`1 / 3`), timestamps (`2 мин`), and table numbers.
- **Size Hierarchy:**
  - **Settings Section Heading:** `text-base font-semibold text-foreground` (16px).
  - **Settings Row Title / Modal Title:** `text-sm font-medium text-foreground` (14px) / `text-base font-semibold` (modal).
  - **Right Panel Primary Content (rows, tabs, buttons, card titles, compact inputs):** `text-xs` (12px), `font-medium` for interactive labels/titles.
  - **Dense Metadata, Key-Value Pairs, Hints, Code Previews, Table Headers:** `text-2xs` (11px, `--text-2xs`).
  - **Micro Counters / Compact Badges:** `text-3xs` (10px, `--text-3xs`, `leading-none`).

### 3.2 Geometry, Spacing & Chrome Heights

- **Right Panel Subheader (`sap-subheader` / `data-surface-subheader`):**
  - Single row directly under T3 Code's `RightPanelTabs`:
    `flex h-10 min-h-10 shrink-0 items-center gap-1.5 border-b border-border/60 bg-background px-2.5`
  - **Rule:** Never stack two title headers. `SapRightPanel` owns the top SAP subheader (surface switcher + active `SapTargetBadge` + Refresh + Settings). Child panes must **never** repeat `"SAP Worktree"`, `"Операции SAP"`, `"Репозиторий SAP"`, duplicate `SapTargetBadge`, or duplicate Settings buttons!
- **Secondary Toolbar / Filter Strip (inside child panes when needed):**
  - Compact single row: `flex shrink-0 items-center gap-1.5 border-b border-border/60 bg-background px-2.5 py-1.5`.
- **Radii:**
  - Modals (`SapModal`, `SapConfirmDialog`): `rounded-2xl` (16px).
  - Grouped Sections, Cards, Alerts (`SapCard`, `SapAlert`, `SettingsGroup`): `rounded-xl` (12px).
  - Default Controls & Segmented Tracks (`SapButton`, `SapInput`, `SapSelect`, `SapTabs` track): `rounded-lg` / `rounded-[var(--control-radius)]` (8px).
  - Compact Panel Controls, List/Tree Rows, Segmented Tab Pills, Tooltips: `rounded-md` (6px).
  - Badges & Checkboxes (`SapBadge`, `SapCheckbox`): `rounded-sm` / `rounded-[.25rem]` (4px).

### 3.3 Primitive Specifications (`packages/sap-ade-ui/src/core/ui/`)

All existing TypeScript props and `data-slot="sap-*"` attributes **must remain 100% backwards-compatible** so all surfaces and unit tests compile and pass seamlessly.

- **`SapButton` & `SapIconButton`:**
  - Tactile bevels matching `apps/web/src/components/ui/button.tsx`:
    - `default`: `not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-primary bg-primary text-primary-foreground shadow-primary/24 shadow-xs hover:bg-primary/90 active:scale-[0.97]`
    - `destructive`: `not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-destructive bg-destructive text-white shadow-destructive/24 shadow-xs hover:bg-destructive/90 active:scale-[0.97]`
    - `outline`: `border-input bg-popover not-dark:bg-clip-padding text-foreground shadow-xs/5 hover:bg-accent/50 dark:bg-input/32 dark:hover:bg-input/64 active:scale-[0.97]`
    - `destructive-outline`: `border-input bg-popover not-dark:bg-clip-padding text-destructive-foreground shadow-xs/5 hover:border-destructive/32 hover:bg-destructive/4 dark:bg-input/32 active:scale-[0.97]`
    - `warning`: `border-warning/32 bg-warning-surface text-warning-foreground shadow-xs/5 hover:border-warning/40 hover:bg-warning/16 dark:hover:bg-warning/24`
    - `secondary`: `border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/90`
    - `ghost`: `border-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground`
  - Sizes: `xs` (`h-6 rounded-md px-2 text-xs`), `sm` (`h-7 rounded-md px-2.5 text-xs`), `default` (`h-8 px-3 text-xs sm:text-sm`), `lg` (`h-9 px-3.5 text-sm`), `icon` (`size-7 rounded-md`), `icon-sm` (`size-6 rounded-md [&_svg:not([class*='size-'])]:size-3.5`).
  - **Important test contract:** When `loading` is `false`, render `{children}` directly inside `<button>` without wrapping text in extra elements (preserves `<button[^>]*>Привязать</button>` and `<button[^>]*>Подтвердить</button>` regexes in `worktree.test.tsx`).
- **`SapBadge` & `SapTargetBadge`:**
  - Crisp `rounded-sm` (`sm`: `rounded-[.25rem] h-4 px-1 text-3xs leading-none`, `default`: `h-4.5 px-1.5 text-2xs leading-none`, `control`: `h-6 rounded-[var(--control-radius)] px-2 text-xs`).
  - `SapTargetBadge`: monospace `font-mono tabular-nums`, subtle semantic tint (`DEV` -> `success`, `TEST` -> `warning`, `PRD` -> `error` with pulsing/solid `bg-error` dot when `emphasizePrd`), neutral `outline` otherwise.
- **`SapTabs`:**
  - Segmented pill container matching T3 Code's `ToggleGroup variant="segmented"`:
    `inline-flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-input/40 p-0.5 [scrollbar-width:none]`
  - Tab button:
    - `size="sm"`: `h-6 rounded-md px-2 text-xs`
    - `size="default"`: `h-7 rounded-md px-2.5 text-xs`
    - Active (`selected`): `bg-background text-foreground shadow-xs/10 dark:bg-input/72`
    - Inactive: `text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32`
  - **Badge tone fix:** Add optional `badgeTone?: "neutral" | "warning" | "danger"` on `SapTabItem` (defaulting to `"neutral"`!).
    - `"neutral"`: `bg-foreground/[0.08] text-muted-foreground` (or `text-foreground` when selected) — used for object counts, transport counts, file counts.
    - `"warning"`: `bg-warning/16 text-warning-foreground` — used **only** for actionable pending approvals / pending plans!
    - `"danger"`: `bg-destructive/12 text-destructive-foreground` — used when a route-blocking uncertain item exists.
- **`SapInput`, `SapSearchInput`, `SapTextarea`, `SapSelect`, `SapField`:**
  - Match T3 Code `Input` / `Select`: `rounded-lg border border-input bg-background not-dark:bg-clip-padding text-foreground shadow-xs/5 placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/24 dark:bg-input/32`.
  - Add optional `size?: "default" | "compact"` (`default`: `h-8 sm:h-7.5 text-sm`, `compact`: `h-7 rounded-md px-2.5 text-xs`). Default `SapSearchInput` to compact-friendly geometry (`pl-7`), and ensure `<select>` options set `className="bg-popover text-popover-foreground"` so dark-mode native dropdown menus never render unreadable white-on-white text on Linux/Windows.
- **`SapCheckbox` & `SapSwitch`:**
  - Keep `data-slot="sap-checkbox"` on the `<label>` wrapper; style the checkbox control to match T3 Code's `size-4 rounded-[.25rem] border border-input bg-background dark:bg-input/32 checked:border-primary checked:bg-primary` appearance with clean focus ring, and `SapSwitch` with `h-5 w-9` / `h-4.5 w-8` crisp thumb contrast in both light and dark modes.
- **`SapCard`:**
  - Replace heavy `border-border p-3.5` with `rounded-xl border border-border/60 bg-card/60 dark:bg-card text-card-foreground shadow-xs/5`. Support `tone?: "default" | "danger" | "warning" | "accent"` (`danger`: `border-error/36`, `warning`: `border-warning/36`, `accent`: `border-primary/40`) and `padding?: "none" | "xs" | "sm" | "md"` (`sm`: `p-3`, `md`: `p-4`).
- **`SapSkeleton`:**
  - Replace `motion-safe:animate-pulse` with `bg-accent animate-skeleton` (uses T3 Code's stepped `@keyframes skeleton` in `apps/web/src/index.css`).

### 3.4 Motion & Reduced-Motion Guardrails (`sap-ade.css`)

- **Zero infinite smooth animations** (no continuous `animate-pulse` or `animate-ping`; spinners `animate-spin` appear _only_ while an async RPC is actively in flight).
- **One-shot feedback utilities in `packages/sap-ade-ui/src/styles/sap-ade.css`:**
  - `.sap-approval-swoosh`: SVG checkmark stroke draw (`stroke-dasharray: 28; animation: sap-swoosh 480ms cubic-bezier(0.22, 1, 0.36, 1) forwards`) for confirmed SAP writes.
  - `.sap-approval-wiggle`: 360ms horizontal shake (`±4px -> ±2px -> 0`) on deterministic rejection/error in `SapDiffApprovalBar`.
  - `.sap-progress-track` / `.sap-progress-fill`: `2px` top edge bar with `transition: width 180ms ease-out` and semantic tone (`primary`, `success`, `warning`, `error`).
  - Under `@media (prefers-reduced-motion: reduce)`: disable animations and width transitions immediately.

---

## 4. Surface-by-Surface Refactor Checklist

### Surface 1: Shell & Host Slots (`src/shell/*`, `apps/web/src/sapAde*.tsx`)

- **`SapRightPanel.tsx`:**
  - Replace the two-row `<header>` with a clean single-row `data-surface-subheader` (`flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-background px-2 py-1`):
    - Compact `SapTabs` (`size="sm"`) for the 6 surfaces (`Worktree`, `Diff SAP`, `Операции`, `Репозиторий`, `Инспектор`, `Таблица`), with `badgeTone: "warning"` on `Worktree` when `pending > 0`.
    - Right side (`ml-auto flex items-center gap-1`): active `<SapTargetBadge emphasizePrd profile={workspace.profile} />` (or subtle `"Не привязано"` muted label), subtle loading spinner when `slice?.loadingContext`, `SapIconButton` (`RefreshCwIcon`, `size="icon-sm"`), and `SapIconButton` (`SettingsIcon`, `size="icon-sm"`).
  - Do **not** render a redundant `"SAP"` text label (the active Right Panel tab above already says `SAP`).
- **`SapBadgeIndicator.tsx` & `apps/web/src/sapAde.tsx` / `sapAdePanels.tsx`:**
  - Position the `size="dot"` indicator cleanly on `SapTabSurfaceIcon` (`-top-0.5 -right-0.5` corner dot with `ring-1 ring-background` or compact inline dot that does not shift icon alignment).
  - In `SapSettingsRoutePage` (`apps/web/src/sapAdePanels.tsx`), pass `activeWorkspaceId` from `sapAde.tsx` so `Settings → SAP` can inspect/detach the active worktree's profile and ZMCP_BRIDGE status!

### Surface 2: Worktree (`src/worktree/*`)

- **`WorktreeHeader.tsx` & `worktree/index.tsx` — 3-Tab Consolidation & Single Toolbar:**
  - Remove the duplicate `"SAP Worktree"` title, duplicate `<SapTargetBadge />`, and duplicate `SettingsIcon` button (already in `SapRightPanel` subheader!).
  - Consolidate the Worktree navigation into **3 primary tabs** matching `v0.5.0`:
    1. `Объекты` (`id: "objects"`, neutral badge when local changed files `> 0`) — displays changed local files (`WorktreeLocalTab` / inline collapsible/filterable local changes section when `changedFiles > 0` or when `activeTab === "local"`) together with the package/object tree (`WorktreeObjectsTab`), with a clean segmented sub-switch or inline section so users can still inspect/publish/rollback/format local ABAP files seamlessly!
       - **Backwards-compatibility:** If `activeTab === "local"` (e.g., triggered via `nav.openWorktreeTab("local")`), highlight `Объекты` (or show the local changes view directly inside `Объекты` with a 1-click return to all package objects) so every existing `openWorktreeTab("local")` call works naturally!
    2. `Запросы` (`id: "transports"`, neutral badge `counts.transports` when `> 0`)
    3. `Публикация` (`id: "approvals"`, `badgeTone: "warning"` when `counts.approvals > 0`) — combines the live pending queue («Ожидают публикации») on top with the automatic «История публикаций» («Сводка по задаче» with «Скопировать итог» Markdown + chronological feed) below.
  - Compact toolbar layout: Row 1 has the 3-tab `SapTabs` on the left + `RefreshCwIcon` `SapIconButton` (`size="icon-sm"`) on the right; Row 2 has a compact `SapSearchInput` (`size="compact"`, `h-7 text-xs`).
- **Unified MR-Style Approval Inbox (`MrApprovalCard.tsx`, `BatchApprovalCard.tsx`, `AgentReviewCard.tsx`, `WorktreeApprovalsTab.tsx`):**
  - **Header row:** Bold `text-xs font-semibold text-foreground` title on the left; top-right cluster with conditional `<SapTargetBadge />` (always shown when PRD or mismatched route; optional/compact otherwise), state `SapBadge` (`Остановлено`, `Требуется сверка`, etc.), and **relative timestamp top-right** (`age`, `text-2xs text-muted-foreground tabular-nums`).
  - **Subtitle & Metadata row:** Concise `text-xs text-muted-foreground` description/operation subtitle; bottom-metadata row with `+added` / `-deleted` (`font-mono text-2xs tabular-nums`) on the left and **clickable CTS transport chip bottom-right** (`PackageIcon` + monospace transport code; clicking calls `nav.openWorktreeTab("transports", transport)` when `transport && transport !== "$TMP"`, else static monospace badge).
  - **Compact Batch Summary & Live Progress (No Step Disclosure, No ABAP Objects on Cards — `v1.2.4`):**
  - **Zero ABAP objects on publication cards:** Neither `BatchApprovalCard` nor collapsed publication cards in `PublicationsHistorySection` render ABAP object names/types (`CLAS ZCL_...`, `PROG ...`, `TABL ...`) or `BatchPipelineChain`. Object-level detail belongs inside `Diff` and the «Изменённые объекты» (`summaryObjects`) section.
  - **PR#N numbering & header layout (`BatchApprovalCard` & `PublicationsHistorySection`):**
    - Top-left: monospace `PR#N` badge (`displayRef`, omitted when absent) + status badge (`Ожидает подтверждения` for primary pending, `Обновлён взамен PR#1` / `Обновлён` for superseding plans, `Заменён на PR#2` / `Отозван агентом` for terminal agent-dismissed history cards — all with thin `1px` borders; **no `border-l-2` / `border-l-3` / `border-l-4`**).
    - Top-right (strictly in the top-right corner of the card header): clean environment badge (`DEV` / `TEST` / `PRD`, **zero client numbers**), monospace transport chip (`DEVK...`), and formatted wall-clock time (`HH:MM` for primary, `обн. HH:MM` for updated, with full timestamp in `title` tooltip).
  - **Card body & footer (`BatchApprovalCard`):** Title, diff-stats + preflight status row (`+N −M` / `• Preflight пройден`), optional muted `line-clamp-2` update note (`updateNote` / `withdrawReason`), never `body` (Markdown PR body renders only inside `SapDiffPane`). Always-visible footer: `Отклонить` (left), `Diff` + `Опубликовать в SAP` (right, disabled until Diff proof exists per ADR-0004). Preserves critical alerts (`destructiveWarning`, `packageCreationBanner`, `archDiagnostics`, `AtcSummaryCard`, `partial_stopped`, `unknown` / `ReconciliationCardSummary`, `progressOverlay`).
  - **Terminal history cards (`PublicationsHistorySection`):** Superseded (`Заменён на PR#2`) and agent-withdrawn (`Отозван агентом`) cards stay visible in the history feed with their reason (`withdrawReason`) and an `Открыть PR#2 →` action button for superseded entries.
  - **1-Click Reject for Non-Destructive Pending Items:** In `WorktreeApprovalsTab`, clicking `"Отклонить"` on a non-destructive `pending` plan or agent proposal dismisses it directly in 1 click (no extra modal friction), while keeping `SapConfirmDialog` for `transport-creation` absence reset and destructive/orphaned discards. (Keep `BatchApprovalCard`'s `onStartReject` prop contract intact so unit tests on `BatchApprovalCard` pass unchanged!)
  - **Action Alignment:** Left-align `"Отклонить"` (`variant="ghost"`), right-align `"Diff"` (`variant="outline"`) + `"Подтвердить"` (`variant="default"`, or `variant="destructive"` on PRD/destructive plans).
- **Trees, Lists & Sticky Dock (`WorktreeObjectsTab.tsx`, `WorktreeTransportsTab.tsx`, `ObjectFooterCard.tsx`, `CollisionRadarBanner.tsx`):**
  - `CollisionRadarBanner`: red ownership-conflict card (`rounded-lg border border-destructive/35`) with a wrap-safe header (`flex-wrap`, no title `truncate`), the `Агент уведомлён` badge, and ghost `SapIconButton` controls «Свернуть/Развернуть» (`ChevronDownIcon`/`ChevronRightIcon`, `aria-controls`) and «Закрыть уведомление»; the bottom footer line («Zero Human Proxying · уведомление доставлено агенту») is removed, and dismissed/collapsed state resets whenever the collision fingerprint changes. The warning block keeps the compact hairline strip (`border-b border-warning/25 bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground`).
  - Tree & transport rows: `h-7 px-2 rounded-md text-xs`, `font-mono` object/transport codes, `border-border/50` indent guide, `bg-accent` selected state.
  - `ObjectFooterCard`: render as a clean docked bottom pane (`shrink-0 border-t border-border/60 bg-card/80 surface-glass p-2.5`) instead of a floating `m-2` card.

### Surface 3: Diff SAP (`src/diff/*`)

- **Diff SAP `v1.2.4` (`SapDiffToolbar`, `SapDiffPane`, `SapDiffBodySection`):**
  - `SapDiffToolbar` renders an optional `shrink-0` monospace `PR#N` badge (`displayRef`) immediately after the Back button without overlapping at `420–640px`.
  - Instant read-only terminal transition on push/store updates: `supersededBy` renders a `1px`-bordered banner (`Заменено на PR#2` + reason + `Открыть PR#2 →`), `withdrawnByAgent` renders (`PR#1 отозван агентом` + reason + `Только чтение` badge), hides `SapDiffApprovalBar`, and disables inline comment submission.
  - Collapsible Markdown PR body (`SapDiffBodySection`, title `Описание изменений`, `1px` border, safe pure-React Markdown without `dangerouslySetInnerHTML`, scrollable up to `max-h-56`) renders directly under the toolbar/terminal banner inside `SapDiffPane` and is hidden when `body` is empty. Expanded by default on active (`pending`) Diff; collapsed by default on terminal read-only / historical Diff as a single compact line (`Описание изменений — <1-line plain-text excerpt>` + `Развернуть`).

- **Single-Row Native Diff Subheader (`SapDiffPane.tsx` + `SapDiffToolbar.tsx`):**
  - Merge `SapDiffPane`'s title row and `SapDiffToolbar` into a T3 Code `DiffPanel`-style header (`border-b border-border/60 bg-background px-2.5 py-1.5`):
    - Left: monospace target/title (`text-xs font-medium`), compact env `SapBadge` (`DEV`/`TEST`/`PRD`), and inline `+added / -deleted` total diff stat (`font-mono text-2xs tabular-nums`).
    - Right controls: Hunk stepper (`1/4` + `<` `>` `icon-sm`), segmented layout toggle (`[Строкой | Сплит]` in `bg-input/40 p-0.5 rounded-lg`), icon toggles (`Wrap`, `Line numbers`, `Expand context`, `Find` search toggle, `Open source`, `Refresh`, `Export .patch`, and `File sidebar` toggle when `files.length > 1`).
    - Collapsible Find bar: render the `#sap-diff-find` search input row right below the toolbar when toggled open, focused via `Cmd/Ctrl+F`, or when `query` is non-empty (keep `#sap-diff-find` mounted or focusable on `Cmd/Ctrl+F`).
- **Diff Stream & Sidebar (`SapDiffCodeView.tsx`, `SapDiffFileSidebar.tsx`):**
  - `SapDiffFileSidebar`: clean `w-56 border-r border-border/60 bg-background` matching T3 Code's `FileExplorerPane` (`compact` filter input, `h-7` rows, `font-mono text-2xs` `+added/-deleted`, collapse-all icon button in header — remove redundant bottom `"Свернуть все"` footer button).
  - `SapDiffCodeView`: clean `border-border/60` file sections on `--code-background` (`p-2 gap-2`), matching T3 Code's diff typography (`--diffs-font-family: var(--font-mono)`, `--diffs-header-font-family: var(--font-sans)`, `--diffs-font-size: 12.5px`, `--diffs-line-height: 20px`).
  - **CRITICAL ADR-0004 INVARIANT:** Do **not** alter `createDiffRenderTracker`, `trackerRef.current.complete` (React 19 StrictMode fix), or `onRendered` / `useDiffProvenance.ts` SHA-256 `computeRenderedDiffDigest` & `sap.diff.rendered` gating!
- **Sticky Bottom `SapDiffApprovalBar.tsx`:**
  - Move `<SapDiffApprovalBar />` to dock cleanly at the **bottom** of `DiffWorkspace` (`shrink-0 relative border-t border-border/60 bg-card/85 surface-glass px-3 py-2.5`), matching Melusine's `#approval` bar and T3 Code's bottom review chrome!
  - Top `2px` `.sap-progress-track` / `.sap-progress-fill` bar while `busy` (`submitting`).
  - When `prd` or `approval?.destructiveWarning`: `border-t-2 border-error/60`, compact danger callout, and `variant="destructive"` primary CTA.
  - 1-click Reject (`variant="ghost"`, left-aligned, no 2-step confirm needed for rejecting a diff preview!) and `Опубликовать в SAP` (`variant="default"` or `"destructive"`, right-aligned).
  - Play `.sap-approval-swoosh` animated SVG checkmark when `outcome?.tone === "success"` and `.sap-approval-wiggle` on the bar when a deterministic error occurs (both reduced-motion-safe).
  - Read-only diff notice (`!parsed.approval`): render as a quiet 1-line strip (`border-b border-border/60 bg-muted/30 px-3 py-1 text-2xs text-muted-foreground`) instead of a bulky `SapAlert` box.

### Surface 4: Operations (`src/operations/*`)

- **`SapOperationsPane.tsx`:**
  - Remove the duplicate `"Операции SAP"` + `<SapTargetBadge />` title bar (already shown in `SapRightPanel` subheader; keep `aria-label="Операции SAP"` on the sub-tab bar).
  - Render one clean subheader row (`border-b border-border/60 bg-background px-2.5 py-1.5`) containing segmented `SapTabs` (`Каталог`, `Планы` with `badgeTone: "warning"` when `pendingPlans > 0`, `Восстановление`, `SAP Bridge`).
- **`OperationsCatalogTab.tsx` & `SchemaArgumentForm.tsx`:**
  - Replace the two loose group buttons with a segmented `SapTabs` (`Чтение и проверка` / `Изменения с подтверждением`).
  - Wrap `SchemaArgumentForm` fields inside a clean grouped container (`rounded-xl border border-border/60 bg-card/40 p-3`), using `compact` inputs/selects and `--code-background` (`bg-code border-border/60`) for JSON/diff blocks.
- **`OperationsPlansTab.tsx`, `OperationsRecoveryTab.tsx`, `BridgeStatusCard.tsx`:**
  - Replace `border-border/64` and `border-border/32` with T3 Code's `border-border/60` (panes) and `border-border/50` (list dividers); use `rounded-md mx-1 my-0.5 px-2 py-1.5` list items with `bg-accent` selection.
  - Preserve `BridgeStatusCard` props and all `operations.test.tsx` exports (`filterOperations`, `canConfirmPlan`, `canSelectPlan`, `canDismissRecovery`, `canDiscardRecovery`, `BridgeStatusView`) 100% intact.

### Surface 5: Repository, Inspector & SE16 Table (`src/repository/*`, `src/inspector/*`, `src/table/*`)

- **`SapRepositoryPane.tsx` & children:**
  - Replace the duplicate header row with a single compact toolbar (`border-b border-border/60 bg-background px-2.5 py-1.5`) holding segmented `SapTabs` (`ariaLabel="Репозиторий SAP"`, items: `Поиск объектов`, `Поиск по коду`).
  - Style search/code result lists with dense `h-7 px-2 rounded-md` rows, `font-mono` object names, and quiet type codes.
  - Dock `ObjectActionsFooter` + `RepositoryReferenceBox` cleanly at the bottom (`border-t border-border/60 bg-card/60 p-2.5`).
- **`SapInspectorPane.tsx` & children (`ClassOverviewPane`, `WhereUsedPane`, `AbapUnitPane`, `FmDiagnosticsPane`):**
  - Clean single subheader (`border-b border-border/60 px-2.5 py-1.5`) with back button, `<SapObjectIcon />`, monospace object title, view badge, segmented `[Структура | Где используется]` tabs (when class view), and compact `ABAP Unit` / `Открыть код` / `Refresh` actions.
  - Style code snippets (`WhereUsedPane`, `ClassOverviewPane`) on `bg-code border-border/60 font-mono text-2xs tabular-nums` with subtle line-highlight tint (`bg-primary/10` or `bg-warning/12`).
  - Style `FmDiagnosticsPane` 3-stat grid and `AbapUnitPane` expected/actual comparison cards with `border-border/60 bg-card/40 rounded-xl`.
- **`SapTablePane.tsx` & children (`TableDataGrid`, `TableStructureGrid`, `ColumnsPopover`, `TableRowDrawer`):**
  - Single compact header + mode/export toolbar (`border-b border-border/60 px-2.5 py-1.5`) with segmented `[Данные | Структура]` switch, compact `WHERE` / filter inputs (`size="compact"`), `Только ключи`, `ColumnsPopover` (`dropdown-glass` surface!), and CSV/JSON export actions.
  - `TableDataGrid` & `TableStructureGrid`: match T3 Code's `components/ui/table.tsx` (`w-full caption-bottom text-xs`, sticky `thead` with `bg-background/95 backdrop-blur-xs border-b border-border/60 h-8 px-2 text-2xs font-medium text-muted-foreground`, body rows `border-b border-border/50 hover:bg-muted/50`, selected row `bg-accent`, `tabular-nums` cells, ASCII `-` empty cells).
  - `TableRowDrawer`: clean docked bottom/side detail drawer (`border-t border-border/60 bg-card/80 p-3`).

### Surface 6: Settings → SAP (`src/settings/*`, `apps/web/src/sapAdePanels.tsx`)

- **Exact T3 Code Settings Page Anatomy (`SapSettingsPage.tsx`):**
  - Outer scroll container:
    `<div className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto bg-background text-foreground" data-settings-page-scroll>`
  - Inner readable lane (matches `WorkspacePageContainer width="readable"`):
    `<div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-5 pt-6 pb-12 sm:px-6">`
  - **Remove the duplicate `<h1>Настройки SAP</h1>` page header** (T3 Code's Settings modal header above `<Outlet />` already renders the `Settings > SAP` breadcrumb and close button!). Place a quiet `Refresh` (`Обновить`) action in the top section's `headerAction`.
- **Section & Row Pattern (matches `SettingsSection` + `SettingsGroup` + `SettingsRow`):**
  - Provide clean internal layout primitives (`SapSettingsSection`, `SapSettingsGroup`, `SapSettingsRow` in `src/settings/`):
    - Section header: `flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4` with `<h2 className="text-base font-semibold text-foreground">` + right `headerAction` + optional `<p className="w-full text-xs text-muted-foreground">`.
    - Grouped card: `rounded-xl border border-border/60 bg-card/40 shadow-xs/5 divide-y divide-border/50`.
    - Two-column row: `@container/sap-settings-row px-3 py-3 sm:px-4` -> `flex flex-col gap-3 @min-[32rem]/sap-settings-row:grid @min-[32rem]/sap-settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/sap-settings-row:items-center @min-[32rem]/sap-settings-row:gap-8` (left: `text-sm font-medium text-foreground` + `text-xs text-muted-foreground`; right: control).
  - **Section 1 — `Защита реквизитов` (`SecretProtectionBanner.tsx`):** Clean `SapAlert` / grouped status row showing OS Keyring / `safeStorage` / `1Password (op://)` (`success`), `file-0600` opt-in checkbox (`warning`), or fail-closed `none` (`danger`).
  - **Section 2 — `Профили SAP` (`ProfileListCard.tsx` / `ProfileEditorForm.tsx`):**
    - Header action: `Перенести из JSON` (`outline`, `xs`, when `legacyCount > 0`) + `+ Добавить профиль` (`outline`, `xs`).
    - Each profile renders as a clean divided row inside `SapSettingsGroup` (no nested card-inside-card boxes!), with route/gateway subtitle, `по умолчанию` & verification badges, and hover/inline row actions (`По умолчанию`, `Дублировать`, `Изменить`, `Удалить`).
    - When editing/creating (`ProfileEditorForm`), render structured grouped rows (`Система SAP`, `Параметры профиля`, `Реквизиты входа`, collapsible `Git-проект профиля`) with a clean footer action bar (`Назад`, `Дублировать`, `Удалить` on left; `Проверить`, `Проверить и сохранить` / `Сохранить` on right). Fix leftover `"По умолчанию Orca"` copy to `"По умолчанию"`!
  - **Section 3 — `Адаптер и мост SAP` (`AdapterSettingsCard.tsx`):**
    - Grouped rows inside `SapSettingsGroup`:
      1. `MCP для агентов` (`SapSwitch` on the right).
      2. `Исполняемый файл sap-ade-sidecar` (status badge + path input).
      3. `Таймаут запросов SAP` (`1–300` s compact numeric input + `Сохранить адаптер` button).
      4. Active worktree binding row (`Отвязать профиль от worktree…` when `activeWorkspaceId` is present) + `BridgeStatusCard` section.

---

## 5. Non-Negotiable Safety, Seam & Test Guardrails

1. **Zero Upstream Edits (`<= 55 LOC` Seam Budget):**
   - Currently `52/55` lines in existing upstream files. **Do NOT edit any existing upstream T3 Code file** (`apps/web/src/index.css`, `apps/web/src/components/**`, `apps/web/src/routes/_chat.settings.tsx`, etc.). Only touch `packages/sap-ade-ui/**` and SAP ADE's own `newFiles` (`apps/web/src/sapAde.tsx`, `apps/web/src/sapAdePanels.tsx`).
2. **Do NOT touch `apps/server/**` or `packages/sap-ade-t3-adapter/**`** (owned by a separate backend stream).
3. **Preserve All ADR-0001..0005 Safety Invariants:**
   - **ADR-0003:** Uncertain write outcomes (`isUncertainFailure`, `unknown`, `submitted`, `partial_stopped`) clear proofs, lock confirmation, and require explicit SAP + CTS inspection + reconciliation checkbox (`Результат сверен в SAP и CTS`) before dismissal.
   - **ADR-0004:** SHA-256 `computeRenderedDiffDigest` & `sap.diff.rendered` gate in `useDiffProvenance.ts`, plus the React 19 StrictMode `trackerRef.current.complete` fix in `SapDiffCodeView.tsx`.
   - **ADR-0005:** Password input masking (`type="password"`, `autoComplete="new-password"`), username `autoComplete="username"`, and fail-closed PRD `file-0600` block (`Для PRD-профилей сохранение пароля в файл 0600 запрещено`).
4. **React Compiler & Lint Cleanliness:**
   - `apps/web/src/sapAde*.tsx` must have 0 React Compiler bailouts, no `useMemo` / `useCallback` (`t3code/no-manual-memo`), and reasoned `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>` on any `useEffect`.
   - Respect `t3code/no-low-value-comments` (no narrating comments) and zero new `package.json` dependencies.
   - Always pass `TMPDIR=/var/tmp/sap-testtmp` when running `pnpm` / `vp` commands.

---

## 6. Disjoint File Ownership Plan (Neon High Squad)

| Worker       | Branch / Worktree Name  | Exclusive File Ownership                                                                                                                                                                                                   | Forbidden Paths                                                                                                                                                 |
| :----------- | :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker A** | `design-shell-settings` | `packages/sap-ade-ui/src/styles/**`<br>`packages/sap-ade-ui/src/core/ui/**`<br>`packages/sap-ade-ui/src/shell/**`<br>`packages/sap-ade-ui/src/settings/**`<br>`apps/web/src/sapAde.tsx`<br>`apps/web/src/sapAdePanels.tsx` | `src/{worktree,repository,table,inspector,diff,operations}/**`, `src/core/*.ts`, all upstream T3 Code files, `apps/server/**`, `packages/sap-ade-t3-adapter/**` |
| **Worker B** | `design-worktree-repo`  | `packages/sap-ade-ui/src/worktree/**`<br>`packages/sap-ade-ui/src/repository/**`<br>`packages/sap-ade-ui/src/table/**`<br>`packages/sap-ade-ui/src/inspector/**`                                                           | `src/{styles,core,shell,settings,diff,operations}/**`, `apps/**`, `packages/sap-ade-t3-adapter/**`                                                              |
| **Worker C** | `design-diff-ops`       | `packages/sap-ade-ui/src/diff/**`<br>`packages/sap-ade-ui/src/operations/**`                                                                                                                                               | `src/{styles,core,shell,settings,worktree,repository,table,inspector}/**`, `apps/**`, `packages/sap-ade-t3-adapter/**`                                          |

### Cross-Worker Interface Contract (Guaranteed Zero Merge/Type Conflicts)

- **Worker A** keeps all existing exported component names, prop names, and `data-slot="sap-*"` attributes in `src/core/ui/*` 100% backwards-compatible, while adding optional non-breaking enhancements (`SapTabItem.badgeTone?: "neutral" | "warning" | "danger"` defaulting to `"neutral"`, `SapInputProps.size?: "default" | "compact"`, `SapSelectProps.size?: "default" | "compact"`, `SapCardTone` adding `"accent"`, and `.sap-approval-swoosh`, `.sap-approval-wiggle`, `.sap-progress-track`, `.sap-progress-fill` in `src/styles/sap-ade.css`).
- **Workers B & C** rely only on existing `src/core/ui/*` TypeScript props (passing Tailwind classes via `className` where compact sizing or custom badge tones are needed prior to merge, and using CSS classes `.sap-approval-swoosh` / `.sap-approval-wiggle` / `.sap-progress-track` / `.sap-progress-fill` in JSX) so each worker's branch passes `pnpm --filter @sap-ade/ui typecheck && pnpm --filter @sap-ade/ui test` independently _before_ merge and integrates cleanly _after_ merge!
- **Worker C** preserves `BridgeStatusCardProps` and `BridgeStatusView` exports in `src/operations/BridgeStatusCard.tsx` (imported by Worker A's `AdapterSettingsCard.tsx`).
