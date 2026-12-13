import { describe, expect, it } from "vite-plus/test";
import { createAbaplintEngine } from "../abaplint/abaplintEngine";
import {
  filterOutlineEntries,
  flattenOutlineEntries,
  groupOutlineEntries,
  hasMergedDefAndImpl,
  isOutlineShortcutEvent,
  resolveOutlineBreadcrumbs,
} from "./abapOutline";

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

describe("abapOutline model & abaplintEngine outline extraction", () => {
  it("extracts merged DEF+IMPL class outline with interface methods, TYPES, EVENTS, and endLine ranges", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([{ filename: "zcl_order_processor.clas.abap", content: RICH_CLASS_SOURCE }]);

    const outline = engine.getOutline("zcl_order_processor.clas.abap");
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
    expect(typeEntry?.endLine).toBe(7);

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

  it("extracts report FORM, MODULE, top-level TYPES, and program events", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([{ filename: "zrep_order_batch.prog.abap", content: REPORT_SOURCE }]);

    const outline = engine.getOutline("zrep_order_batch.prog.abap");
    const entries = flattenOutlineEntries(outline);
    expect(entries.some((entry) => entry.name === "TY_CODE" && entry.badge === "T")).toBe(true);
    expect(entries.some((entry) => entry.name === "INITIALIZATION" && entry.badge === "E")).toBe(
      true,
    );
    expect(
      entries.some((entry) => entry.name === "START-OF-SELECTION" && entry.badge === "E"),
    ).toBe(true);
    const formEntry = entries.find((entry) => entry.name === "RUN_BATCH");
    expect(formEntry?.badge).toBe("F");
    expect(formEntry?.endLine).toBe(13);
    const modEntry = entries.find((entry) => entry.name === "MODULE STATUS_0100");
    expect(modEntry?.badge).toBe("E");
    expect(modEntry?.endLine).toBe(17);
  });

  it("filters symbols case-insensitively by name, interface method suffix, section, and fuzzy match", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([{ filename: "zcl_order_processor.clas.abap", content: RICH_CLASS_SOURCE }]);
    const outline = engine.getOutline("zcl_order_processor.clas.abap");

    const bySuffix = filterOutlineEntries(outline, "execute");
    expect(bySuffix[0]?.name).toBe("ZIF_PROCESSOR~EXECUTE");

    const byFuzzy = filterOutlineEntries(outline, "clcttl");
    expect(byFuzzy.some((entry) => entry.name === "CALCULATE_TOTAL")).toBe(true);

    const bySection = filterOutlineEntries(outline, "protected");
    expect(bySection.some((entry) => entry.name === "VALIDATE_HEADER")).toBe(true);
  });

  it("resolves active breadcrumbs from currentLine using endLine ranges", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([{ filename: "zcl_order_processor.clas.abap", content: RICH_CLASS_SOURCE }]);
    const outline = engine.getOutline("zcl_order_processor.clas.abap");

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
