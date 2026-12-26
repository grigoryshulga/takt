import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type { AbapOutlineNode } from "./abapOutlineTypes";
import {
  filterOutlineEntries,
  flattenOutlineEntries,
  getOutlineKindBadge,
  groupOutlineEntries,
  hasMergedDefAndImpl,
  isOutlineShortcutEvent,
  resolveOutlineBreadcrumbs,
} from "./abapOutline";
import { clearAbapOutlineCache, fetchAbapOutline, isOutlineObjectType } from "./useAbapOutline";

const node = (
  name: string,
  kind: AbapOutlineNode["kind"],
  line: number,
  extra: Partial<AbapOutlineNode> = {},
): AbapOutlineNode => ({ name, kind, line, col: 3, children: [], ...extra });

const CLASS_OUTLINE: readonly AbapOutlineNode[] = [
  node("ZCL_ORDER_PROCESSOR", "class", 1, {
    definitionLine: 1,
    implementationLine: 19,
    endLine: 38,
    children: [
      node("TY_ORDER_LINE", "type", 4, { visibility: "PUBLIC", definitionLine: 4, endLine: 4 }),
      node("GC_MAX_ITEMS", "constant", 8, { visibility: "PUBLIC", definitionLine: 8, endLine: 8 }),
      node("ORDER_PROCESSED", "event", 9, { visibility: "PUBLIC", definitionLine: 9, endLine: 9 }),
      node("MV_CURRENCY", "attribute", 15, {
        visibility: "PRIVATE",
        definitionLine: 15,
        endLine: 15,
      }),
      node("CONSTRUCTOR", "method", 20, {
        visibility: "PUBLIC",
        definitionLine: 10,
        implementationLine: 20,
        implementationEndLine: 22,
        endLine: 22,
      }),
      node("ZIF_PROCESSOR~EXECUTE", "method", 23, {
        visibility: "PUBLIC",
        definitionLine: 23,
        implementationLine: 23,
        implementationEndLine: 26,
        endLine: 26,
      }),
      node("VALIDATE_HEADER", "method", 30, {
        visibility: "PROTECTED",
        definitionLine: 13,
        implementationLine: 30,
        implementationEndLine: 34,
        endLine: 34,
      }),
    ],
  }),
];

describe("abapOutline", () => {
  it("groups merged DEF+IMPL class outline with badges, sections, and endLine ranges", () => {
    const entries = flattenOutlineEntries(CLASS_OUTLINE);
    const groups = groupOutlineEntries(entries);
    expect(groups.map((g) => g.id)).toEqual([
      "public",
      "protected",
      "private",
      "types_constants",
      "events",
    ]);
    expect(hasMergedDefAndImpl(CLASS_OUTLINE)).toBe(true);
    expect(getOutlineKindBadge({ kind: "method", name: "ZIF_PROCESSOR~EXECUTE" })).toBe("I");
    expect(getOutlineKindBadge({ kind: "method", name: "CONSTRUCTOR" })).toBe("M");
    expect(getOutlineKindBadge({ kind: "attribute", name: "MV_CURRENCY" })).toBe("A");
    expect(getOutlineKindBadge({ kind: "type", name: "TY_ORDER_LINE" })).toBe("T");
    expect(getOutlineKindBadge({ kind: "constant", name: "GC_MAX_ITEMS" })).toBe("C");
    expect(getOutlineKindBadge({ kind: "form", name: "CALC" })).toBe("F");
    expect(getOutlineKindBadge({ kind: "event", name: "ORDER_PROCESSED" })).toBe("E");
  });

  it("extracts report FORM/FUNC/types and caches outline fetches by identity + contentHash", async () => {
    const prog = [
      node("CALC_TOTALS", "form", 12, { endLine: 20 }),
      node("Z_FM_CALC", "function", 1, { endLine: 10 }),
    ];
    expect(groupOutlineEntries(flattenOutlineEntries(prog)).map((g) => g.id)).toEqual([
      "forms",
      "functions",
    ]);

    expect(isOutlineObjectType("CLAS")).toBe(true);
    expect(isOutlineObjectType("INTF")).toBe(true);
    expect(isOutlineObjectType("PROG")).toBe(true);
    expect(isOutlineObjectType("FUNC")).toBe(true);
    expect(isOutlineObjectType(undefined, "zcl_demo.clas.abap")).toBe(true);
    expect(isOutlineObjectType("TABL")).toBe(false);

    clearAbapOutlineCache();
    const request = vi.fn(async () => ({ engine: "tree-sitter" as const, nodes: CLASS_OUTLINE }));
    const client = {
      environmentId: "env-1",
      request,
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
    } as unknown as SapApiClient;
    const req = {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      source: "CLASS zcl DEFINITION.",
    };
    await fetchAbapOutline(client, req);
    await fetchAbapOutline(client, req);
    expect(request).toHaveBeenCalledTimes(1);
    await fetchAbapOutline(client, { ...req, source: "CLASS zcl DEFINITION. ENDCLASS." });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("filters symbols, resolves active breadcrumbs from currentLine, and validates Cmd/Ctrl+Shift+O", () => {
    expect(filterOutlineEntries(CLASS_OUTLINE, "execute").map((e) => e.name)).toContain(
      "ZIF_PROCESSOR~EXECUTE",
    );
    expect(filterOutlineEntries(CLASS_OUTLINE, "vhdr").map((e) => e.name)).toContain(
      "VALIDATE_HEADER",
    );
    expect(filterOutlineEntries(CLASS_OUTLINE, "protected").map((e) => e.name)).toContain(
      "VALIDATE_HEADER",
    );

    const crumbs = resolveOutlineBreadcrumbs(CLASS_OUTLINE, 24, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });
    expect(crumbs.map((c) => c.label)).toEqual([
      "ZCL_ORDER_PROCESSOR",
      "Public",
      "ZIF_PROCESSOR~EXECUTE",
    ]);

    const baseEvt = {
      key: "O",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      target: null,
    };
    expect(isOutlineShortcutEvent(baseEvt)).toBe(true);
    expect(isOutlineShortcutEvent({ ...baseEvt, metaKey: false, ctrlKey: true })).toBe(true);
    expect(isOutlineShortcutEvent({ ...baseEvt, shiftKey: false })).toBe(false);
    expect(
      isOutlineShortcutEvent({
        ...baseEvt,
        target: { tagName: "INPUT" } as unknown as EventTarget,
      }),
    ).toBe(false);
  });
});
