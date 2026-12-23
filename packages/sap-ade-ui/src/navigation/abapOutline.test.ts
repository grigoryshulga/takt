import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import { buildMockAbapOutline } from "../../../../scripts/sap-ade/sap-mock-server.mjs";
import type { AbapOutlineNode } from "../abaplint/abaplintTypes";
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

const RICH_CLASS_SOURCE = `CLASS zcl_order_processor DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES zif_processor.
    TYPES: BEGIN OF ty_order_line,
             posnr TYPE i,
             amount TYPE p DECIMALS 2,
           END OF ty_order_line.
    CONSTANTS gc_max_items TYPE i VALUE 100.
    EVENTS order_processed EXPORTING VALUE(iv_id) TYPE string.
    METHODS constructor.
    METHODS get_order_summary.
  PROTECTED SECTION.
    METHODS validate_header.
  PRIVATE SECTION.
    DATA mv_currency TYPE c LENGTH 5.
    METHODS calculate_total.
ENDCLASS.

CLASS zcl_order_processor IMPLEMENTATION.
  METHOD constructor.
    mv_currency = 'RUB'.
  ENDMETHOD.
  METHOD zif_processor~execute.
    me->validate_header( ).
    me->calculate_total( ).
  ENDMETHOD.
  METHOD get_order_summary.
    WRITE mv_currency.
  ENDMETHOD.
  METHOD validate_header.
    DATA lv_ok TYPE abap_bool.
    lv_ok = abap_true.
  ENDMETHOD.
  METHOD calculate_total.
    DATA lv_sum TYPE i.
    lv_sum = 10.
  ENDMETHOD.
ENDCLASS.`;

const REPORT_SOURCE = `REPORT zrep_order_batch.

INCLUDE zrep_order_top.

TYPES ty_code TYPE c LENGTH 4.

INITIALIZATION.
  DATA lv_ready TYPE abap_bool.

START-OF-SELECTION.
  PERFORM run_batch.

FORM run_batch.
  WRITE 'OK'.
ENDFORM.

MODULE status_0100 OUTPUT.
  SET PF-STATUS space.
ENDMODULE.`;

const FUNC_SOURCE = `FUNCTION z_demo_order_calc.
  DATA lv_total TYPE p DECIMALS 2.
  lv_total = 42.
ENDFUNCTION.`;

describe("abapOutline model & sap.navigation.outline client cache", () => {
  it("groups merged DEF+IMPL class outline with interface methods, TYPES, EVENTS, and endLine ranges", () => {
    const outline = buildMockAbapOutline(RICH_CLASS_SOURCE, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    }).nodes as unknown as readonly AbapOutlineNode[];
    expect(outline).toHaveLength(1);
    expect(hasMergedDefAndImpl(outline)).toBe(true);

    const entries = flattenOutlineEntries(outline);
    const groups = groupOutlineEntries(entries);
    expect(groups.map((group) => group.id)).toEqual([
      "public",
      "protected",
      "private",
      "types_constants",
      "events",
    ]);

    const ifaceMethod = entries.find((entry) => entry.name === "ZIF_PROCESSOR~EXECUTE");
    expect(ifaceMethod?.badge).toBe("I");
    expect(ifaceMethod?.isInterfaceMethod).toBe(true);
    expect(ifaceMethod?.sectionId).toBe("public");
    expect(ifaceMethod?.line).toBe(23);
    expect(ifaceMethod?.endLine).toBe(26);

    const typeEntry = entries.find((entry) => entry.name === "TY_ORDER_LINE");
    expect(typeEntry?.badge).toBe("T");
    expect(typeEntry?.sectionId).toBe("types_constants");

    const eventEntry = entries.find((entry) => entry.name === "ORDER_PROCESSED");
    expect(eventEntry?.badge).toBe("E");
    expect(eventEntry?.sectionId).toBe("events");

    const validateEntry = entries.find((entry) => entry.name === "VALIDATE_HEADER");
    expect(validateEntry?.badge).toBe("M");
    expect(validateEntry?.sectionId).toBe("protected");
    expect(validateEntry?.definitionLine).toBe(13);
    expect(validateEntry?.implementationLine).toBe(30);
    expect(validateEntry?.line).toBe(30);
    expect(validateEntry?.endLine).toBe(33);
  });

  it("extracts report FORM, MODULE, INCLUDE, top-level TYPES, events, and FUNC modules uniformly", () => {
    const reportNodes = buildMockAbapOutline(REPORT_SOURCE, {
      objectType: "PROG",
      objectName: "ZREP_ORDER_BATCH",
    }).nodes as unknown as readonly AbapOutlineNode[];
    const entries = flattenOutlineEntries(reportNodes);
    expect(
      entries.some((entry) => entry.name === "ZREP_ORDER_TOP" && entry.kind === "include"),
    ).toBe(true);
    expect(entries.some((entry) => entry.name === "TY_CODE" && entry.badge === "T")).toBe(true);
    expect(entries.some((entry) => entry.name === "INITIALIZATION" && entry.badge === "E")).toBe(
      true,
    );
    expect(
      entries.some((entry) => entry.name === "START-OF-SELECTION" && entry.badge === "E"),
    ).toBe(true);
    const formEntry = entries.find((entry) => entry.name === "RUN_BATCH");
    expect(formEntry?.badge).toBe("F");
    expect(formEntry?.sectionId).toBe("forms");
    expect(formEntry?.endLine).toBe(15);
    const modEntry = entries.find((entry) => entry.name === "MODULE STATUS_0100");
    expect(modEntry?.badge).toBe("E");

    const funcNodes = buildMockAbapOutline(FUNC_SOURCE, {
      objectType: "FUNC",
      objectName: "Z_DEMO_ORDER_CALC",
    }).nodes as unknown as readonly AbapOutlineNode[];
    const funcEntries = flattenOutlineEntries(funcNodes);
    expect(funcEntries[0]?.name).toBe("Z_DEMO_ORDER_CALC");
    expect(funcEntries[0]?.badge).toBe("F");
    expect(funcEntries[0]?.sectionId).toBe("functions");
    expect(getOutlineKindBadge({ kind: "function", name: "Z_DEMO_ORDER_CALC" })).toBe("F");
  });

  it("caches sap.navigation.outline responses by identity and contentHash and recognizes all ABAP object types", async () => {
    clearAbapOutlineCache();
    for (const type of ["CLAS", "INTF", "PROG", "REPT", "INCL", "FUNC", "FUGR"]) {
      expect(isOutlineObjectType(type)).toBe(true);
    }
    expect(isOutlineObjectType("TABL")).toBe(false);
    expect(isOutlineObjectType(undefined, "zdemo_top.incl.abap")).toBe(true);

    const request = vi.fn(async (_method: string, params: unknown) => {
      const p = params as { readonly source?: string; readonly objectType?: string };
      return buildMockAbapOutline(p.source ?? "", { objectType: p.objectType });
    });
    const apiClient: SapApiClient = {
      environmentId: "test",
      request: request as unknown as SapApiClient["request"],
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
    };

    const first = await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      filename: "z_demo_order_calc.fugr.abap",
      objectType: "FUNC",
      objectName: "Z_DEMO_ORDER_CALC",
      source: FUNC_SOURCE,
    });
    const second = await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      filename: "z_demo_order_calc.fugr.abap",
      objectType: "FUNC",
      objectName: "Z_DEMO_ORDER_CALC",
      source: FUNC_SOURCE,
    });
    expect(first.engine).toBe("tree-sitter");
    expect(second).toBe(first);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "sap.navigation.outline",
      expect.objectContaining({ objectType: "FUNC", objectName: "Z_DEMO_ORDER_CALC" }),
      expect.any(Object),
    );

    // Changed content misses cache and refreshes.
    await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      filename: "z_demo_order_calc.fugr.abap",
      objectType: "FUNC",
      objectName: "Z_DEMO_ORDER_CALC",
      source: `${FUNC_SOURCE}\n* changed`,
    });
    expect(request).toHaveBeenCalledTimes(2);

    // Remote lookups without source isolate cache by workspaceId and environmentId.
    await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_REMOTE",
    });
    await fetchAbapOutline(apiClient, {
      workspaceId: "ws-2",
      objectType: "CLAS",
      objectName: "ZCL_REMOTE",
    });
    await fetchAbapOutline(
      { ...apiClient, environmentId: "env-other" },
      { workspaceId: "ws-1", objectType: "CLAS", objectName: "ZCL_REMOTE" },
    );
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("filters symbols case-insensitively by name, interface method suffix, section, and fuzzy match", () => {
    const outline = buildMockAbapOutline(RICH_CLASS_SOURCE)
      .nodes as unknown as readonly AbapOutlineNode[];

    const bySuffix = filterOutlineEntries(outline, "execute");
    expect(bySuffix[0]?.name).toBe("ZIF_PROCESSOR~EXECUTE");

    const byFuzzy = filterOutlineEntries(outline, "clcttl");
    expect(byFuzzy.some((entry) => entry.name === "CALCULATE_TOTAL")).toBe(true);

    const bySection = filterOutlineEntries(outline, "protected");
    expect(bySection.some((entry) => entry.name === "VALIDATE_HEADER")).toBe(true);
  });

  it("resolves active breadcrumbs from currentLine using endLine ranges", () => {
    const outline = buildMockAbapOutline(RICH_CLASS_SOURCE)
      .nodes as unknown as readonly AbapOutlineNode[];

    const inExecute = resolveOutlineBreadcrumbs(outline, 24, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });
    expect(inExecute.map((segment) => segment.label)).toEqual([
      "ZCL_ORDER_PROCESSOR",
      "Public",
      "ZIF_PROCESSOR~EXECUTE",
    ]);

    const inValidate = resolveOutlineBreadcrumbs(outline, 31, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });
    expect(inValidate.map((segment) => segment.label)).toEqual([
      "ZCL_ORDER_PROCESSOR",
      "Protected",
      "VALIDATE_HEADER",
    ]);
  });

  it("recognizes Cmd+Shift+O and Ctrl+Shift+O shortcuts and respects editable targets", () => {
    expect(
      isOutlineShortcutEvent({
        key: "O",
        metaKey: true,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
        target: null,
      }),
    ).toBe(true);
    expect(
      isOutlineShortcutEvent({
        key: "o",
        metaKey: false,
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        target: null,
      }),
    ).toBe(true);
    expect(
      isOutlineShortcutEvent({
        key: "o",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
      }),
    ).toBe(false);
    expect(
      isOutlineShortcutEvent({
        key: "O",
        metaKey: true,
        ctrlKey: false,
        shiftKey: true,
        altKey: true,
        target: null,
      }),
    ).toBe(false);
  });
});
