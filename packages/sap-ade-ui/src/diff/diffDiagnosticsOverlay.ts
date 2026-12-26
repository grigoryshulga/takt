import { formatMethodUnitBadgeLabel, type MethodUnitBadgeSummary } from "./abapMethodAnchors";
import type { LineAtcMarker, MappedDiffAtcFinding } from "./diffAtcMarkers";

export const DIFF_DIAGNOSTICS_UNSAFE_CSS = `[data-line][data-sap-atc-severity="p1"]{background-color:color-mix(in srgb,var(--error,#dc2626) 11%,transparent)!important}[data-line][data-sap-atc-severity="p2"]{background-color:color-mix(in srgb,var(--warning,#d97706) 11%,transparent)!important}[data-line][data-sap-atc-severity="p3"]{background-color:color-mix(in srgb,var(--info,#2563eb) 9%,transparent)!important}[data-column-number][data-sap-atc-severity="p1"]{background-color:color-mix(in srgb,var(--error,#dc2626) 14%,transparent)!important}[data-column-number][data-sap-atc-severity="p2"]{background-color:color-mix(in srgb,var(--warning,#d97706) 14%,transparent)!important}[data-column-number][data-sap-atc-severity="p3"]{background-color:color-mix(in srgb,var(--info,#2563eb) 11%,transparent)!important}[data-line][data-sap-atc-active="true"]{outline:1px solid var(--ring,currentColor);outline-offset:-1px}[data-line][data-sap-unit-jump-target="true"]{background-color:color-mix(in srgb,var(--primary,#2563eb) 14%,transparent)!important;outline:1px solid var(--ring,currentColor);outline-offset:-1px}[data-column-number]:has([data-sap-atc-marker]){display:flex;align-items:center;justify-content:flex-end;gap:3px;box-sizing:border-box}:host([data-sap-has-atc="true"]),[data-diffs][data-sap-has-atc="true"]{--diffs-min-number-column-width:5.5ch}[data-code][data-sap-has-atc="true"] [data-column-number]{min-width:5.5ch}[data-sap-atc-marker]{appearance:none;display:inline-flex;align-items:center;justify-content:center;height:15px;min-width:20px;padding:0 3px;border-radius:3px;border:1px solid transparent;font-family:var(--font-mono,monospace);font-size:9.5px;font-weight:600;line-height:1;cursor:pointer;flex-shrink:0}[data-sap-atc-marker][data-priority="P1"]{background-color:var(--error-surface,color-mix(in srgb,var(--error,#dc2626) 16%,transparent));color:var(--error-foreground,var(--error,#dc2626))}[data-sap-atc-marker][data-priority="P2"]{background-color:var(--warning-surface,color-mix(in srgb,var(--warning,#d97706) 16%,transparent));color:var(--warning-foreground,var(--warning,#b45309))}[data-sap-atc-marker][data-priority="P3"]{background-color:color-mix(in srgb,var(--info,#2563eb) 14%,transparent);color:var(--info-foreground,var(--info,#1d4ed8))}[data-sap-atc-marker][data-active="true"]{border-color:currentColor}[data-sap-unit-method-badge]{appearance:none;display:inline-flex;align-items:center;justify-content:center;height:16px;margin-left:10px;padding:0 5px;border-radius:4px;border:1px solid transparent;font-family:var(--font-sans,sans-serif);font-size:10px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1;cursor:pointer;white-space:nowrap}[data-sap-unit-method-badge][data-status="passed"]{background-color:color-mix(in srgb,var(--success,#16a34a) 14%,transparent);border-color:color-mix(in srgb,var(--success,#16a34a) 32%,transparent);color:var(--success-foreground,var(--success,#15803d))}[data-sap-unit-method-badge][data-status="failed"]{background-color:var(--error-surface,color-mix(in srgb,var(--error,#dc2626) 16%,transparent));border-color:color-mix(in srgb,var(--error,#dc2626) 36%,transparent);color:var(--error-foreground,var(--error,#dc2626))}`;

const sectionRoot = (section: Element): ParentNode =>
  section.querySelector("diffs-container")?.shadowRoot ?? section;

function preferNewSide(elements: NodeListOf<Element>): Map<number, Element[]> {
  const map = new Map<number, { newSide: Element[]; fallback: Element[] }>();
  for (const el of elements) {
    const line = Number(el.getAttribute("data-line") ?? el.getAttribute("data-column-number"));
    if (!Number.isFinite(line) || line <= 0) continue;
    const b = map.get(line) ?? { newSide: [], fallback: [] };
    (el.getAttribute("data-line-type") === "change-deletion" ? b.fallback : b.newSide).push(el);
    map.set(line, b);
  }
  return new Map([...map].map(([line, b]) => [line, b.newSide.length ? b.newSide : b.fallback]));
}

function makeOverlayBtn(
  doc: Document,
  text: string,
  attrs: Record<string, string>,
  onClick: () => void,
): HTMLButtonElement {
  const btn = Object.assign(doc.createElement("button"), { type: "button", textContent: text });
  for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v);
  for (const ev of ["pointerdown", "mousedown"] as const)
    btn.addEventListener(ev, (e) => e.stopPropagation());
  btn.addEventListener("click", (e) => (e.stopPropagation(), onClick()));
  return btn;
}

export function clearDiffDiagnosticsOverlay(section: Element): void {
  const root = sectionRoot(section);
  for (const n of root.querySelectorAll("[data-sap-atc-marker], [data-sap-unit-method-badge]"))
    n.remove();
  for (const el of root.querySelectorAll(
    "[data-sap-atc-severity], [data-sap-atc-active], [data-sap-unit-jump-target], [data-sap-has-atc]",
  )) {
    for (const a of [
      "data-sap-atc-severity",
      "data-sap-atc-active",
      "data-sap-unit-jump-target",
      "data-sap-has-atc",
    ])
      el.removeAttribute(a);
  }
  section.querySelector("diffs-container")?.removeAttribute("data-sap-has-atc");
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
  const root = sectionRoot(input.section);
  clearDiffDiagnosticsOverlay(input.section);
  const hasJump = typeof input.highlightLine === "number" && input.highlightLine > 0;
  if (!input.atcMarkers?.size && !input.methodBadges?.size && !hasJump) return false;

  const lineRows = preferNewSide(root.querySelectorAll("[data-line][data-line-type]"));
  const gutterCells = preferNewSide(root.querySelectorAll("[data-column-number][data-line-type]"));
  const doc = input.section.ownerDocument ?? document;

  if (input.atcMarkers?.size) {
    for (const el of [
      input.section.querySelector("diffs-container"),
      root.querySelector("[data-diffs]"),
      root.querySelector("[data-code]"),
    ]) {
      el?.setAttribute("data-sap-has-atc", "true");
    }
    for (const [line, marker] of input.atcMarkers) {
      const sev = marker.highestPriority.toLowerCase();
      const first = marker.findings[0];
      const active = Boolean(
        input.activeAtcFindingKey &&
        marker.findings.some((i) => i.key === input.activeAtcFindingKey),
      );
      for (const row of lineRows.get(line) ?? []) {
        row.setAttribute("data-sap-atc-severity", sev);
        if (active) row.setAttribute("data-sap-atc-active", "true");
      }
      for (const cell of gutterCells.get(line) ?? []) {
        cell.setAttribute("data-sap-atc-severity", sev);
        if (!first) continue;
        const attrs: Record<string, string> = {
          "data-sap-atc-marker": "true",
          "data-priority": marker.highestPriority,
          "data-line": String(line),
          "aria-label": `ATC ${marker.highestPriority}, строка ${line}`,
          ...(active ? { "data-active": "true" } : {}),
        };
        cell.insertBefore(
          makeOverlayBtn(doc, marker.highestPriority, attrs, () =>
            input.onSelectAtcFinding?.(first),
          ),
          cell.firstChild,
        );
      }
    }
  }

  for (const [line, badge] of input.methodBadges ?? []) {
    const row = lineRows.get(line)?.[0];
    if (!row) continue;
    row.appendChild(
      makeOverlayBtn(
        doc,
        formatMethodUnitBadgeLabel(badge),
        {
          "data-sap-unit-method-badge": "true",
          "data-method-name": badge.methodName,
          "data-status": badge.status,
          "aria-label": `ABAP Unit ${badge.methodName}: ${badge.passed} из ${badge.total}`,
        },
        () => input.onSelectUnitMethod?.(badge),
      ),
    );
  }

  if (hasJump && input.highlightLine) {
    const target = lineRows.get(input.highlightLine)?.[0];
    if (target) {
      target.setAttribute("data-sap-unit-jump-target", "true");
      if (input.scrollToHighlight !== false && typeof target.scrollIntoView === "function") {
        const scroller = target.closest("[data-code]");
        const left = scroller instanceof HTMLElement ? scroller.scrollLeft : 0;
        target.scrollIntoView({ block: "center", inline: "start" });
        if (scroller instanceof HTMLElement) scroller.scrollLeft = left;
        return true;
      }
    }
  }
  return false;
}
