import { formatMethodUnitBadgeLabel, type MethodUnitBadgeSummary } from "./abapMethodAnchors";
import type { LineAtcMarker, MappedDiffAtcFinding } from "./diffAtcMarkers";

/**
 * Shadow-DOM rules injected into `@pierre/diffs` via `unsafeCSS`.
 * Uniform `1px` perimeter borders only (zero `border-l-[234]` or thick left accent strips).
 */
export const DIFF_DIAGNOSTICS_UNSAFE_CSS = `
[data-line][data-sap-atc-severity="p1"] {
  background-color: color-mix(in srgb, var(--error, #dc2626) 11%, transparent) !important;
}
[data-line][data-sap-atc-severity="p2"] {
  background-color: color-mix(in srgb, var(--warning, #d97706) 11%, transparent) !important;
}
[data-line][data-sap-atc-severity="p3"] {
  background-color: color-mix(in srgb, var(--info, #2563eb) 9%, transparent) !important;
}
[data-column-number][data-sap-atc-severity="p1"] {
  background-color: color-mix(in srgb, var(--error, #dc2626) 14%, transparent) !important;
}
[data-column-number][data-sap-atc-severity="p2"] {
  background-color: color-mix(in srgb, var(--warning, #d97706) 14%, transparent) !important;
}
[data-column-number][data-sap-atc-severity="p3"] {
  background-color: color-mix(in srgb, var(--info, #2563eb) 11%, transparent) !important;
}
[data-line][data-sap-atc-active="true"] {
  outline: 1px solid var(--ring, currentColor);
  outline-offset: -1px;
}
[data-line][data-sap-unit-jump-target="true"] {
  background-color: color-mix(in srgb, var(--primary, #2563eb) 14%, transparent) !important;
  outline: 1px solid var(--ring, currentColor);
  outline-offset: -1px;
}
[data-column-number]:has([data-sap-atc-marker]) {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
  box-sizing: border-box;
}
:host([data-sap-has-atc="true"]) {
  --diffs-min-number-column-width: 5.5ch;
}
[data-diffs][data-sap-has-atc="true"] {
  --diffs-min-number-column-width: 5.5ch;
}
[data-code][data-sap-has-atc="true"] [data-column-number] {
  min-width: 5.5ch;
}
[data-sap-atc-marker] {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  min-width: 20px;
  padding: 0 3px;
  border-radius: 3px;
  border: 1px solid transparent;
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  vertical-align: middle;
}
[data-sap-atc-marker][data-priority="P1"] {
  background-color: var(--error-surface, color-mix(in srgb, var(--error, #dc2626) 16%, transparent));
  color: var(--error-foreground, var(--error, #dc2626));
}
[data-sap-atc-marker][data-priority="P2"] {
  background-color: var(--warning-surface, color-mix(in srgb, var(--warning, #d97706) 16%, transparent));
  color: var(--warning-foreground, var(--warning, #b45309));
}
[data-sap-atc-marker][data-priority="P3"] {
  background-color: color-mix(in srgb, var(--info, #2563eb) 14%, transparent);
  color: var(--info-foreground, var(--info, #1d4ed8));
}
[data-sap-atc-marker][data-active="true"] {
  border-color: currentColor;
}
[data-sap-atc-marker]:focus-visible {
  outline: 2px solid var(--ring, currentColor);
  outline-offset: 1px;
}
[data-sap-unit-method-badge] {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 16px;
  margin-left: 10px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid transparent;
  font-family: var(--font-sans, sans-serif);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  cursor: pointer;
  vertical-align: middle;
  white-space: nowrap;
}
[data-sap-unit-method-badge][data-status="passed"] {
  background-color: color-mix(in srgb, var(--success, #16a34a) 14%, transparent);
  border-color: color-mix(in srgb, var(--success, #16a34a) 32%, transparent);
  color: var(--success-foreground, var(--success, #15803d));
}
[data-sap-unit-method-badge][data-status="failed"] {
  background-color: var(--error-surface, color-mix(in srgb, var(--error, #dc2626) 16%, transparent));
  border-color: color-mix(in srgb, var(--error, #dc2626) 36%, transparent);
  color: var(--error-foreground, var(--error, #dc2626));
}
[data-sap-unit-method-badge]:focus-visible {
  outline: 2px solid var(--ring, currentColor);
  outline-offset: 1px;
}
`;

function sectionHostSetHasAtc(section: Element, root: ParentNode): void {
  section.querySelector("diffs-container")?.setAttribute("data-sap-has-atc", "true");
  root.querySelector("[data-diffs]")?.setAttribute("data-sap-has-atc", "true");
  root.querySelector("[data-code]")?.setAttribute("data-sap-has-atc", "true");
}

function sectionCodeRoot(section: Element): ParentNode {
  const host = section.querySelector("diffs-container");
  return host?.shadowRoot ?? section;
}

function preferNewSideElements(elements: NodeListOf<Element>): Map<number, Element[]> {
  const candidates = new Map<number, { newSide: Element[]; fallback: Element[] }>();
  for (const el of elements) {
    const rawLine = el.getAttribute("data-line") ?? el.getAttribute("data-column-number");
    const line = rawLine ? Number(rawLine) : Number.NaN;
    if (!Number.isFinite(line) || line <= 0) continue;
    const lineType = el.getAttribute("data-line-type") ?? "";
    let bucket = candidates.get(line);
    if (!bucket) {
      bucket = { newSide: [], fallback: [] };
      candidates.set(line, bucket);
    }
    if (lineType === "change-deletion") {
      bucket.fallback.push(el);
    } else {
      bucket.newSide.push(el);
    }
  }
  const result = new Map<number, Element[]>();
  for (const [line, bucket] of candidates) {
    const chosen = bucket.newSide.length > 0 ? bucket.newSide : bucket.fallback;
    if (chosen.length > 0) result.set(line, chosen);
  }
  return result;
}

export function clearDiffDiagnosticsOverlay(section: Element): void {
  const root = sectionCodeRoot(section);
  for (const node of root.querySelectorAll("[data-sap-atc-marker], [data-sap-unit-method-badge]")) {
    node.remove();
  }
  for (const el of root.querySelectorAll(
    "[data-sap-atc-severity], [data-sap-atc-active], [data-sap-unit-jump-target], [data-sap-has-atc]",
  )) {
    el.removeAttribute("data-sap-atc-severity");
    el.removeAttribute("data-sap-atc-active");
    el.removeAttribute("data-sap-unit-jump-target");
    el.removeAttribute("data-sap-has-atc");
  }
  const host = section.querySelector("diffs-container");
  host?.removeAttribute("data-sap-has-atc");
}

export interface ApplyDiffDiagnosticsOverlayInput {
  readonly section: Element;
  readonly atcMarkers?: ReadonlyMap<number, LineAtcMarker> | undefined;
  readonly activeAtcFindingKey?: string | null | undefined;
  readonly methodBadges?: ReadonlyMap<number, MethodUnitBadgeSummary> | undefined;
  readonly highlightLine?: number | null | undefined;
  readonly scrollToHighlight?: boolean | undefined;
  readonly onSelectAtcFinding?: ((finding: MappedDiffAtcFinding) => void) | undefined;
  readonly onSelectUnitMethod?: ((badge: MethodUnitBadgeSummary) => void) | undefined;
}

export function applyDiffDiagnosticsOverlay(input: ApplyDiffDiagnosticsOverlayInput): boolean {
  const root = sectionCodeRoot(input.section);
  clearDiffDiagnosticsOverlay(input.section);

  const hasAtc = Boolean(input.atcMarkers && input.atcMarkers.size > 0);
  const hasBadges = Boolean(input.methodBadges && input.methodBadges.size > 0);
  const hasJump = typeof input.highlightLine === "number" && input.highlightLine > 0;
  if (!hasAtc && !hasBadges && !hasJump) return false;

  const lineRows = preferNewSideElements(root.querySelectorAll("[data-line][data-line-type]"));
  const gutterCells = preferNewSideElements(
    root.querySelectorAll("[data-column-number][data-line-type]"),
  );

  const ownerDoc = input.section.ownerDocument ?? document;

  if (input.atcMarkers && input.atcMarkers.size > 0) {
    sectionHostSetHasAtc(input.section, root);
    for (const [line, marker] of input.atcMarkers) {
      const severity = marker.highestPriority.toLowerCase();
      const firstFinding = marker.findings[0];
      const isActive =
        Boolean(input.activeAtcFindingKey) &&
        marker.findings.some((item) => item.key === input.activeAtcFindingKey);

      for (const row of lineRows.get(line) ?? []) {
        row.setAttribute("data-sap-atc-severity", severity);
        if (isActive) row.setAttribute("data-sap-atc-active", "true");
      }

      const cells = gutterCells.get(line) ?? [];
      for (const cell of cells) {
        cell.setAttribute("data-sap-atc-severity", severity);
        if (!firstFinding) continue;
        const btn = ownerDoc.createElement("button");
        btn.type = "button";
        btn.textContent = marker.highestPriority;
        btn.setAttribute("data-sap-atc-marker", "true");
        btn.setAttribute("data-priority", marker.highestPriority);
        btn.setAttribute("data-line", String(line));
        btn.setAttribute("aria-label", `ATC ${marker.highestPriority}, строка ${line}`);
        if (isActive) btn.setAttribute("data-active", "true");
        btn.addEventListener("pointerdown", (event) => event.stopPropagation());
        btn.addEventListener("mousedown", (event) => event.stopPropagation());
        btn.addEventListener("click", (event) => {
          event.stopPropagation();
          input.onSelectAtcFinding?.(firstFinding);
        });
        cell.insertBefore(btn, cell.firstChild);
      }
    }
  }

  if (input.methodBadges) {
    for (const [line, badge] of input.methodBadges) {
      const row = lineRows.get(line)?.[0];
      if (!row) continue;
      const btn = ownerDoc.createElement("button");
      btn.type = "button";
      btn.textContent = formatMethodUnitBadgeLabel(badge);
      btn.setAttribute("data-sap-unit-method-badge", "true");
      btn.setAttribute("data-method-name", badge.methodName);
      btn.setAttribute("data-status", badge.status);
      btn.setAttribute(
        "aria-label",
        `ABAP Unit ${badge.methodName}: ${badge.passed} из ${badge.total}`,
      );
      btn.addEventListener("pointerdown", (event) => event.stopPropagation());
      btn.addEventListener("mousedown", (event) => event.stopPropagation());
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        input.onSelectUnitMethod?.(badge);
      });
      row.appendChild(btn);
    }
  }

  let didScroll = false;
  if (hasJump && input.highlightLine !== undefined && input.highlightLine !== null) {
    const targetRow = lineRows.get(input.highlightLine)?.[0];
    if (targetRow) {
      targetRow.setAttribute("data-sap-unit-jump-target", "true");
      if (input.scrollToHighlight !== false && typeof targetRow.scrollIntoView === "function") {
        const codeScroller = targetRow.closest("[data-code]");
        const prevScrollLeft = codeScroller instanceof HTMLElement ? codeScroller.scrollLeft : 0;
        targetRow.scrollIntoView({ block: "center", inline: "start" });
        if (codeScroller instanceof HTMLElement) {
          codeScroller.scrollLeft = prevScrollLeft;
        }
        didScroll = true;
      }
    }
  }
  return didScroll;
}
