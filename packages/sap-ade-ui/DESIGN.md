# SAP ADE — D2 Architecture & UI Specification (Upstream UI + SAP Workbench)

This document is the durable architectural, visual, structural, and interaction contract for `@sap-ade/ui` and SAP host slots in `apps/web/src/sapAde/`.

> **Scope note:** Keep only durable rules and invariants in the repository. Migration backlogs, release schedules, and MR sequences are tracked in GitLab Issues, not here.

---

## 1. Foundational Decisions (`ADR-D2-01`..`ADR-D2-06`)

T3 Code owns the application shell, infrastructure, and universal agentic-development UI. Takt owns the SAP workbench domain and the **Takt Classic** theme. Adding new SAP capabilities must not automatically expand divergence from upstream T3 Code.

| ID            | Decision                                 | Contract & Boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :------------ | :--------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ADR-D2-01** | Single frontend                          | Preserve `apps/web`, the React root, TanStack Router, Effect Atom Registry, native connection runtime, host Zustand stores, Electron preload, and the build pipeline. Do not create `apps/takt-web`, a second WebSocket client, or separate authentication.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **ADR-D2-02** | Takt Classic is a theme only             | Takt Classic (_Sichtbeton Light_ / _Basalt Dark_) defines palettes, semantic SAP colors, terminal/syntax colors, and branding — not a UI-kit or separate design system. Universal control geometry, hover/focus/pressed states, and accessibility belong to upstream. Every SAP surface must stay readable and functional in **every** T3 Code theme, not only Takt Classic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **ADR-D2-03** | Universal controls belong to upstream    | Do not grow a custom UI-kit for universal controls (`SapButton`, `SapBadge`, `SapTooltip`, `SapSelect`, `SapInput`, `SapTabs`, `SapModal`, `SapConfirmDialog`, `SapCheckbox`). Keep adapter APIs backwards-compatible while backing them with upstream primitives via the Host Adapter, then remove redundant wrappers as callers migrate. Retain domain-specific SAP components inside `packages/sap-ade-ui`.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **ADR-D2-04** | Thin typed Host Adapter                  | Pass upstream primitives, navigation, environment access, and the agent bridge from `apps/web/src/sapAde/host/T3SapHostProvider.tsx` into `packages/sap-ade-ui/src/host/` through a minimal typed React context. **Hard bans:** zero reverse dependency `packages/sap-ade-ui -> apps/web`, and zero full mirroring of upstream component props. Build host operations on the existing `SapPrActionDeps` contract (`readConnection`, `createClient`, `invalidateNative`, `sendTurn`, `hasOperateScope`). Provide a lightweight test host so `@sap-ade/ui` unit tests run without T3 Code.                                                                                                                                                                                                                                                                        |
| **ADR-D2-05** | Dedicated SAP PR view (`SapPrWorkspace`) | Preserve the native SAP source control provider, SAP PR references (`sap://`), shared PR list (GitHub + GitLab + SAP), thread links, and right-panel tab storage owned by T3 Code. Takt owns the SAP PR workspace content tailored to SAP workflows (CTS transport, drafts, ABAP Diff, ATC, sandbox writes, reconciliation, version comparison, discussions) on top of upstream primitives — without squeezing SAP logic into narrow patches inside GitHub/GitLab PR screens or duplicating the global header or right-panel tabs. Renderer switching happens at the **single boundary `PullRequestDetailPanel`** (`apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx`), covering all four entry points (`RightPanelSurfaceContent`, `PullRequestsPage`, `IssuesPage`, `WorkflowReferences`), including optional `reference.host` and legacy tabs. |
| **ADR-D2-06** | Single source of truth per entity        | Do not create parallel stores or caches. Each entity has exactly one owner (see table below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### Single Source of Truth (`ADR-D2-06`)

| Entity                                     | Authoritative Owner                                                                                                                                                                       |
| :----------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment connection                     | T3 `client-runtime`                                                                                                                                                                       |
| Thread                                     | T3 projection                                                                                                                                                                             |
| Open tabs & right panel                    | T3 `rightPanelStore` (`apps/web/src/rightPanelStore.ts`)                                                                                                                                  |
| SAP PR domain state & in-flight operations | `useSapStore` (`packages/sap-ade-ui/src/core/sapStore.ts`) and `apps/web/src/sapAde/sapPrActions.ts` (`inFlightDetailHydrations`, `inFlightWorkspaceHydrations`, `inFlightInvalidations`) |
| Theme                                      | Upstream theme system (`html[data-theme-id]` + semantic CSS variables)                                                                                                                    |

> **Target vs. shipped boundary note:** `packages/sap-ade-ui/src/host/`, `apps/web/src/sapAde/host/T3SapHostProvider.tsx`, and `SapPrWorkspace` define the approved D2 target contract paths. Existing shipped anchors referenced in this spec include `apps/web/src/sapAde/sapPrActions.ts` (`SapPrActionDeps`), `apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx`, and the domain modules listed in §2.

**Explicitly out of scope:** a separate `apps/takt-web`, a custom Electron shell, rewriting chat, a plugin marketplace, a custom universal UI-kit, rewriting the SAP debugger or ABAP editor, rewriting the Go sidecar, mass redesigns of unrelated SAP screens, or porting SAP workflows to mobile.

---

## 2. Developer Placement, Host Wiring & Seam Rules

### Where Code Lives

| Responsibility                     | Location                                                                                          | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :--------------------------------- | :------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain SAP UI, state & view models | `packages/sap-ade-ui/src/**`                                                                      | Pure SAP workbench logic and domain components (`SapTargetBadge`, `SapProfileSwitcher`, `SapEnvSwitcher`, `SapReadProfileSwitcher`, `SapLiveStatus`, `SapPhasedProgressBar`, `TransportStmsBadge`, `TransportDetailPane`, `TransportAddView`, `TransportInspectorCard`, `WorktreeObjectsTab`, `SapDiffCodeView`, `AtcChecksPane`, `AtcSummaryCard`, `PostAtcSummaryCard`, `SapPrListPanel`, `SapPrMergeStatusBanner`, `SapPrRowProgressPill`, `SapPrHeaderProgressBadge`, `SapPrCommitsTab`, `SapPrActivityComments`, `SapPrRecoveryCard`, `SapPrVersionCompareCard`, `SapPrChatAnchorCard`). Never import from `apps/web`. |
| Host Adapter contracts (D2 target) | `packages/sap-ade-ui/src/host/`                                                                   | Minimal typed React context interface for upstream UI primitives, navigation, environment access, and agent bridge, plus a standalone test host for unit tests without T3 Code. Expose only what SAP surfaces actually use; do not mirror upstream prop types wholesale.                                                                                                                                                                                                                                                                                                                                                    |
| SAP semantic tokens & domain CSS   | `packages/sap-ade-ui/src/styles/sap-ade.css`                                                      | Semantic `--sap-*` token aliases, `html[data-theme-id="takt-classic"]` palette overrides, and minimal reduced-motion-safe domain utilities (`.sap-progress-*`, `.sap-approval-*`, `.sap-panel-surface`). Never define `.dark` selectors or duplicate universal control styles.                                                                                                                                                                                                                                                                                                                                              |
| Host Adapter provider & SAP wiring | `apps/web/src/sapAde/host/T3SapHostProvider.tsx` (D2 target) & `apps/web/src/sapAde/**`           | Connect upstream primitives (`apps/web/src/components/ui/*`), `SapPrActionDeps` (`apps/web/src/sapAde/sapPrActions.ts`), navigation, and agent bridge into `@sap-ade/ui`. Mount the provider at every SAP entry point, including `SapRightPanelHost`, `SapSettingsRoutePage`, and `SapMcpAppFrame`.                                                                                                                                                                                                                                                                                                                         |
| SAP shell registration             | `apps/web/src/sapAde.tsx`, `apps/web/src/sapAdePanels.tsx`                                        | Takt-owned host entry files bridging T3 Code panels, settings routes, and SAP surfaces.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Upstream T3 Code files             | `apps/web/src/components/**`, `apps/web/src/routes/**`, `apps/server/**`, `packages/contracts/**` | **Keep untouched** unless a minimal, approved seam is strictly required. Centralize PR renderer switching at `apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx` instead of patching `RightPanelSurfaceContent`, `PullRequestsPage`, `IssuesPage`, and `WorkflowReferences` separately.                                                                                                                                                                                                                                                                                                                        |

### Universal Controls vs. Domain Components (`ADR-D2-03`)

- **Universal controls (upstream-owned, adapt rather than re-implement):** `button`, `badge`, `tooltip`, `select`, `input`, `textarea`, `tabs`/`toggle-group`, `dialog`/`alert-dialog`, `checkbox`, `switch`, `skeleton`, `table`, `toast`. Existing `packages/sap-ade-ui/src/core/ui/` wrappers (`SapButton`, `SapBadge`, `SapTooltip`, `SapSelect`, `SapInput`, `SapTabs`, `SapModal`, `SapConfirmDialog`, `SapCheckbox`) are compatibility adapters only — do not copy upstream Tailwind recipes (bevels, shadows, hover/focus styles, native dropdown hacks) into them, and do not add new parallel universal primitives.
- **When changing a universal control:** consume the upstream primitive through the Host Adapter contract (`packages/sap-ade-ui/src/host/`), preserve existing test assertions where callers still rely on wrapper contracts (for example, keeping un-wrapped `{children}` inside `SapButton` when `loading` is `false` until callers migrate), and avoid adding props solely to mirror upstream internals.
- **Domain components (SAP-owned, kept in `packages/sap-ade-ui`):** object trees and browsers, ABAP diff views, ATC summaries and findings tables, CTS transport pickers and STMS route indicators, system/environment target badges, profile/environment switchers, phased operation progress bars, live status indicators, and SAP PR workspace sections.

### Seam Budget Rules

- Run `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json` (read `SAP_ADE_BASE_TAG` from `.gitlab-ci.yml`).
- Authoritative budget ceilings and approved exemptions live in `scripts/sap-ade/seam-budget-config.mjs`.
- Pure SAP ADE work must add `0` upstream lines and trigger `0` `RED_ZONE` violations.
- Never add entries to `exemptions` to make a seam-budget metric pass.
- Moving code across files must genuinely reduce coupling to upstream; keep a small readable seam over fragile tricks or copying private upstream internals.

---

## 3. Tokens, Themes, Typography & Motion (`ADR-D2-02`)

### Multi-Theme Compatibility & CSS Rules

- **Readable in every theme:** Verify SAP surfaces in both **Takt Classic** (_Sichtbeton Light_ and _Basalt Dark_) and the **standard T3 Code theme** (Light and Dark). Never assume `html[data-theme-id="takt-classic"]` is active.
- **Zero hardcoded colors:** Never hardcode hex/RGB colors or legacy `--orca-*` tokens in components, and avoid raw Tailwind color palettes where a semantic token exists.
- **No `.dark` CSS selectors:** Use Tailwind `dark:` utilities in JSX or `@variant dark` / `@variant light` in `sap-ade.css`.
- **No static inline styles:** Reserve `style={{ ... }}` strictly for dynamic runtime values (such as progress bar `width: ${pct}%`).
- **Theme boundary in `sap-ade.css`:** `:root` maps SAP semantic tokens (`--sap-env-*`, `--sap-obj-*`, `--sap-cta-batch*`) directly onto upstream semantic variables (`--success`, `--warning`, `--error`, `--info`, `--primary`). `html[data-theme-id="takt-classic"]` overrides only Takt Classic's semantic palette values — never control geometry, spacing, focus rings, or accessibility behavior.

### Semantic Token Roles

| Role                              | Semantic Token / Utility                                                                            | Usage in SAP ADE                                                                |
| :-------------------------------- | :-------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------ |
| **Panel / Page Canvas**           | `bg-background text-foreground`                                                                     | Root of `SapRightPanel`, child panes, `SapSettingsPage`, `SapPrWorkspace`       |
| **Grouped Card / Section**        | `bg-card/40` or `bg-card` + `border-border/60`                                                      | Settings groups, publication cards, inspector summary cards                     |
| **Docked Footer / Bar**           | `bg-card/80 surface-glass border-t border-border/60`                                                | `SapDiffApprovalBar`, `ObjectFooterCard`                                        |
| **Subtle Fill / Track**           | `bg-muted/40`, `bg-input/40`                                                                        | Subtle banners and neutral container tracks                                     |
| **Code / Snippet Surface**        | `bg-code` (`var(--code-background)`)                                                                | ABAP/JSON `<pre>` blocks, diff surfaces, where-used snippets                    |
| **Row Hover / Selected**          | `hover:bg-accent/60`, `bg-accent text-accent-foreground`                                            | Tree rows, transport rows, diff file rows, table rows                           |
| **Control Surface**               | Inherited from upstream primitives (`--input`, `--popover`, `--background`)                         | Inputs, selects, textareas, outline buttons (do not re-declare bevel recipes)   |
| **Primary / Secondary Text**      | `text-foreground`, `text-muted-foreground`                                                          | Titles/labels vs. subtitles, timestamps, descriptions, hints                    |
| **Chrome Hairline / Row Divider** | `border-border/60`, `border-border/50`, `divide-border/50`                                          | Subheaders, pane borders, internal row dividers                                 |
| **Primary Action**                | `bg-primary text-primary-foreground`                                                                | Primary CTAs via upstream button primitive                                      |
| **DEV / Success / +lines**        | `var(--sap-env-dev*)` / `bg-success/8 dark:bg-success/16 text-success-foreground border-success/32` | `DEV` badge, `+added` diff stats, verified states, receipts                     |
| **TEST / Warning / Pending**      | `var(--sap-env-test*)` / `bg-warning-surface text-warning-foreground border-warning/32`             | `TEST` badge, collision radar, `file-0600` warning, actionable pending badges   |
| **PRD / Danger / -lines**         | `var(--sap-env-prd*)` / `bg-error-surface text-error-foreground border-error/32`                    | `PRD` badge & alerts, `-deleted` stats, destructive CTAs, errors                |
| **Info**                          | `bg-info/8 dark:bg-info/16 text-info-foreground border-info/32`                                     | Read-only notices and informational callouts                                    |
| **Focus Ring**                    | `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`                             | Inherited from upstream primitives; match on custom interactive domain elements |

### Typography, Geometry & Motion

- **Fonts:** `font/ui` (`var(--font-sans)`), `font/mono` (`var(--font-mono)` strictly for code, ABAP/JSON snippets, HTTP headers, SHA digests, line numbers, and technical SAP identifiers such as `ZCL_*` or `DEVK900123`), and `font/brand` (**Host Grotesk Medium 500**, `h-[15px]`, exclusively for the `Takt` wordmark). Always apply `tabular-nums` to counters, diff stats, pagination, timestamps, and numeric table cells.
- **Scale:** `text-sm` (14px, primary UI/settings rows), `text-xs` (12px, toolbars, dense panels, section headers), `text-2xs` (11px, metadata, hints, table headers), `text-3xs` (10px, micro badges and `kbd`).
- **Radii & Heights (desktop):** Inherit control heights and radii from upstream (`--control-radius` 8px, `rounded-md` 6px compact controls/rows, `rounded-sm` 4px badges, `rounded-xl` 12px top-level cards/groups only). Topbar `52px` (`40px` WCO); right subheader `40px` (`h-10`) / inline `28px` (`h-7`); badges `18 / 16px`.
- **Zero continuous GPU-heavy animations:** Never use continuous `animate-pulse` or `animate-ping`; use T3 Code's stepped `animate-skeleton` for skeletons and show `animate-spin` strictly while an async RPC is in flight.
- **One-shot domain motion in `sap-ade.css`:** `.sap-approval-swoosh`, `.sap-approval-wiggle`, and `2px` `.sap-progress-track` / `.sap-progress-fill` (180ms width transition with semantic tone), all disabled under `@media (prefers-reduced-motion: reduce)`.

---

## 4. Non-Negotiable UI/UX & Density Invariants

- **Uniform `1px` perimeter borders:** Never use thick left accent borders (`border-left-width > 1px` or colored vertical strips on the left edge) on cards, batches, steps, banners, alerts, or documentation.
- **Flat native surface (no box-in-box nesting):** Orient against native T3 Code layouts (`PullRequestListRow`, `ThreadDetailsPrRow`, `PullRequestDetailLayout`, `PullRequestDetailPanel`). Use one flat surface, thin `1px` dividers (`border-border/60`), `hover:bg-accent/60`, calm typography, and inline statuses. Chat cards get a single outer `1px` border with no nested boxes.
- **Clean `DEV / TEST / PRD` labels:** Never display mandant/client numbers or legacy test-tier synonyms in badges, headers, switchers, cards, or documentation. Client numbers are stored and shown exclusively inside the profile connection form (`EnvironmentEditorForm`).
- **Color-only STMS badges:** In the `DEV -> TEST -> PRD` chain (`TransportStmsBadge.tsx`), convey status strictly by color: green (`RC=0`), yellow (`RC=4`), red (`RC>=8`), gray (not imported). Keep raw return-code digits out of the badge label; show exact `RC`, timestamps, and notes in the tooltip/popover (`formatCanonicalStmsStageTooltip`).
- **Compact publication & history cards:** Active publication cards (`PrPendingCard`, `MrApprovalCard`, `AgentReviewCard`, `SapPrChatAnchorCard`) and history rows never list ABAP object names/types (details live inside Diff). Do not show step-count sections on active cards (history only). Place the publication or update timestamp in the top-right header (`formatProposalHeaderTimestamp`).
- **Predictable loading states:**
  - Async actions: `useAsyncAction` for double-click locking plus `pending` spinner and active verb.
  - Initial/refetch views: proportional `SapSkeleton` presets gated by `useDelayedLoading`.
  - Long operations / batch merges: `2px` progress track (`SapPhasedProgressBar` / `SapCardProgressOverlay`) with step counts.
- **No lingering status banners:** Short action results auto-dismiss after 4–5 seconds (or use native toast), provide a close button `×`, and clear on the next action or tab switch. Error banners persist until dismissed with `×` or reset on retry.
- **Zero Human Proxying:** Every UI action (approve/reject, inline Diff comments, CTS change, worktree overlap, ATC/ST22) dispatches straight to the agent via `sapAgentBridge` / `chatBridge` without manual copy-paste; the active screen propagates silently as context.
- **Typographic cleanliness & anonymization:** Do not use middot characters (`·` / `•`) as separators in UI copy, tags, or lists. Never put corporate domains, logins, SIDs, or internal names into UI examples, screenshots, docs, or changelogs.

### Five Screen Density Principles

1. **Single-Row Chrome:** Avoid stacking separate horizontal strips for metadata, description, package, or search/filters. Place metadata inline in the primary header (`truncate`), and embed search/filters inside existing chrome strips; collapse selectors to a single-line combobox at `360–420px`.
2. **Zero Redundant Chrome:** Every control, panel, and tab must earn its space in the current context. Never duplicate information already visible on screen or isolate descriptions onto a separate tab.
3. **Collapsible Workspace:** Let users give maximum space to code and data with 1-click sidebar collapse and resizable/hideable table columns.
4. **IDE Density Without Noise:** Keep uniform row heights in tables and lists, prefer compact glyphs over repeated words, and show parameter descriptions directly beside signatures.
5. **Reality-First:** Anchor designs in live T3 Code and real SAP developer workflows with minimal, high-signal UI.

### Responsive Modes

Expandable surfaces (Object Views, `SapPrWorkspace`, Diff, Settings, tables) must work cleanly in both:

- **Narrow / split mode (`360–420px`)** — `min-w-0`, `truncate`, responsive wrapping, zero clipped controls or horizontal overflow.
- **Full-width mode (`1280–1440px`)** — adaptive use of horizontal space, never a narrow column stretched awkwardly across the viewport.

---

## 5. Durable Surface Contracts

### Shell & Subheader (`packages/sap-ade-ui/src/shell/*`)

- Render one single-row subheader (`data-surface-subheader`, `min-h-10`) directly beneath T3 Code's `RightPanelTabs`: surface tabs, active `<SapTargetBadge emphasizePrd />`, subtle loading indicator, refresh, and settings action.
- Do not repeat a redundant `"SAP"` title, duplicate `SapTargetBadge`, or duplicate settings buttons inside child panes.
- Position badge dots cleanly without shifting tab icon alignment.

### Worktree (`packages/sap-ade-ui/src/worktree/*`)

- Primary tabs in `SapRightPanel.tsx`: `Объекты` (`objects`, with `normalizeWorktreeTab` routing) and `Транспорты` (`transports`), plus `openWorktreeTab` navigation hooks for related views.
- Approval and pending PR cards (`PrPendingCard`, `MrApprovalCard`, `AgentReviewCard`): monospace `PR#N` badge (`displayRef`) and state badge top-left; clean `DEV`/`TEST`/`PRD` badge, monospace transport chip (clickable to `transports` tab when not `$TMP`), and formatted timestamp top-right; `+added/-deleted` metadata below; no ABAP object lists and no full Markdown `body` on cards.
- Preserve `SapConfirmDialog` for destructive/orphaned discards and `transport-creation` absence resets.
- `CollisionRadarBanner`: wrap-safe `1px`-bordered card with `Агент уведомлён` badge, collapsible/dismissible controls, and state reset whenever the collision fingerprint changes.
- Dock `ObjectFooterCard` cleanly at the bottom (`border-t border-border/60`).

### Diff SAP (`packages/sap-ade-ui/src/diff/*`)

- Single-row toolbar (`SapDiffToolbar`) with optional `shrink-0` `PR#N` badge after the Back button, target/env badge, diff stats, hunk stepper, layout toggle, and icon actions. Collapsible `#sap-diff-find` search bar toggled or focused via `Cmd/Ctrl+F`.
- Terminal transitions (`supersededBy`, `withdrawnByAgent`) immediately render a `1px`-bordered read-only banner, hide `SapDiffApprovalBar`, and disable inline comment submission.
- `SapDiffBodySection`: collapsible pure-React Markdown (no `dangerouslySetInnerHTML`), hidden when empty, expanded on active pending Diff and collapsed to a 1-line excerpt on terminal/historical Diff.
- `SapDiffCodeView`: `@pierre/diffs` rendering on `--code-background` with `--font-mono` / `--font-sans` tokens.
- Sticky bottom `SapDiffApprovalBar`: `2px` progress track while busy, stronger danger styling and destructive CTA for `PRD` or `destructiveWarning`, 1-click Reject on the left and publish CTA on the right, reduced-motion-safe swoosh/wiggle feedback.

### Operations, Repository, Inspector & SE16 Table (`src/operations/*`, `src/repository/*`, `src/inspector/*`, `src/table/*`)

- Each pane owns a single compact toolbar without repeating the parent panel title or `SapTargetBadge`.
- Use host/upstream segmented tabs, compact inputs/selects, `bg-code` snippet containers, uniform `h-7` list/tree rows, and docked footers/drawers.
- SE16 grids follow upstream table semantics (`tabular-nums`, sticky headers, hairline `border-border/50` row dividers, ASCII `-` for empty cells, glass popover for column toggles).
- Preserve exported props/helpers depended on by tests (such as `BridgeStatusCardProps` and `BridgeStatusView`).

### Settings → SAP (`packages/sap-ade-ui/src/settings/*`)

- Follow T3 Code's Settings layout inside `AppRouteModal` (centered readable lane matching `SapSettingsPage.tsx`: `max-w-[680px]`, `gap-6`, `px-5 pt-6 pb-12 sm:px-6`, no duplicate `<h1>` page header — breadcrumb is rendered by the host).
- Group settings into clean `SettingsSection` / `SettingsGroup` / `SettingsRow`-style blocks (`rounded-xl border border-border/60 bg-card/40 divide-y divide-border/50`) without nested boxes.
- Cover credential protection status, SAP profiles list/editor, and adapter/bridge configuration (including active worktree binding when `activeWorkspaceId` is supplied).

### SAP PR Workspace (`SapPrWorkspace`, D2 Target Contract)

- Single renderer boundary: `PullRequestDetailPanel` routes SAP PR references (handling `reference.host` and legacy tabs) to `SapPrWorkspace`, keeping all four entry points (`RightPanelSurfaceContent`, `PullRequestsPage`, `IssuesPage`, `WorkflowReferences`) unified.
- Share T3 Code's PR list, `sap://` references, thread links, and right-panel tab store (`ADR-D2-05`, `ADR-D2-06`); do not duplicate global PR headers or tab bars.
- Compose overview, activity, ABAP Diff (`@pierre/diffs`), review/approvals, ATC, merge progress, recovery, and version comparison using upstream primitives via the Host Adapter and domain SAP components.

---

## 6. Safety, Lint & Verification Guardrails

1. **ADR-0003 (Uncertain write outcomes):** `isUncertainFailure`, `unknown`, `submitted`, and `partial_stopped` clear proofs, lock confirmation, and require explicit SAP + CTS inspection plus reconciliation checkbox (`Результат сверен в SAP и CTS`) before dismissal.
2. **ADR-0004 (Diff proof integrity):** Never alter `createDiffRenderTracker`, the React 19 StrictMode `trackerRef.current.complete` handling, SHA-256 `computeRenderedDiffDigest`, or `sap.diff.rendered` gating in `useDiffProvenance.ts` and `SapDiffCodeView.tsx`.
3. **ADR-0005 (Credential safety):** Keep password masking (`type="password"`, `autoComplete="new-password"`), username `autoComplete="username"`, and the fail-closed PRD `file-0600` block (`Для PRD-профилей сохранение пароля в файл 0600 запрещено`).
4. **React Compiler & lint rules:** Keep `apps/web/src/sapAde*.tsx` and `apps/web/src/sapAde/**` free of React Compiler bailouts and manual memoization (`t3code/no-manual-memo`). Give every remaining `useEffect` a `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>` reason. Keep comments brief and high-signal (`t3code/no-low-value-comments`). Do not add unapproved `package.json` dependencies.
5. **Verification checklist for UI changes:**
   - Unit tests in `packages/sap-ade-ui/` run cleanly (standalone test host when using Host Adapter, no T3 Code boot required).
   - `node scripts/sap-ade/verify.mjs --changed --ui` (or `--ui` for standalone UI + Chromium browser tests) and `pnpm exec vp fmt --check <paths>` for files outside package targets.
   - `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json` reports `ok: true`, `0` `RED_ZONE` violations, and zero new exemptions.
   - Chromium visual inspection in **Takt Classic (Sichtbeton Light + Basalt Dark)** and **standard T3 Code theme (Light + Dark)**, across narrow (`360–420px`) and full-width (`1280–1440px` when expandable) viewports.
