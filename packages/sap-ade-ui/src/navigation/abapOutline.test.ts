import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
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
import {
  clearAbapOutlineCache,
  fetchAbapOutline,
  isOutlineObjectType,
  useAbapOutline,
  type UseAbapOutlineInput,
  type UseAbapOutlineResult,
} from "./useAbapOutline";

const RICH_CLASS_OUTLINE: readonly AbapOutlineNode[] = [
  {
    name: "ZCL_ORDER_PROCESSOR",
    kind: "class",
    line: 1,
    col: 1,
    definitionLine: 1,
    definitionEndLine: 17,
    implementationLine: 19,
    implementationEndLine: 38,
    endLine: 38,
    isLocal: false,
    children: [
      {
        name: "TY_ORDER_LINE",
        kind: "type",
        visibility: "PUBLIC",
        line: 4,
        col: 5,
        definitionLine: 4,
        endLine: 4,
        children: [],
      },
      {
        name: "GC_MAX_ITEMS",
        kind: "constant",
        visibility: "PUBLIC",
        line: 8,
        col: 5,
        definitionLine: 8,
        endLine: 8,
        children: [],
      },
      {
        name: "ORDER_PROCESSED",
        kind: "event",
        visibility: "PUBLIC",
        line: 9,
        col: 5,
        definitionLine: 9,
        endLine: 9,
        children: [],
      },
      {
        name: "MV_CURRENCY",
        kind: "attribute",
        visibility: "PRIVATE",
        line: 15,
        col: 5,
        definitionLine: 15,
        endLine: 15,
        children: [],
      },
      {
        name: "CONSTRUCTOR",
        kind: "method",
        visibility: "PUBLIC",
        line: 20,
        col: 5,
        definitionLine: 10,
        implementationLine: 20,
        implementationEndLine: 22,
        endLine: 22,
        children: [],
      },
      {
        name: "ZIF_PROCESSOR~EXECUTE",
        kind: "method",
        visibility: "PUBLIC",
        line: 23,
        col: 3,
        definitionLine: 23,
        implementationLine: 23,
        implementationEndLine: 26,
        endLine: 26,
        children: [],
      },
      {
        name: "GET_ORDER_SUMMARY",
        kind: "method",
        visibility: "PUBLIC",
        line: 27,
        col: 5,
        definitionLine: 11,
        implementationLine: 27,
        implementationEndLine: 29,
        endLine: 29,
        children: [],
      },
      {
        name: "VALIDATE_HEADER",
        kind: "method",
        visibility: "PROTECTED",
        line: 30,
        col: 5,
        definitionLine: 13,
        implementationLine: 30,
        implementationEndLine: 33,
        endLine: 33,
        children: [],
      },
      {
        name: "CALCULATE_TOTAL",
        kind: "method",
        visibility: "PRIVATE",
        line: 34,
        col: 5,
        definitionLine: 16,
        implementationLine: 34,
        implementationEndLine: 37,
        endLine: 37,
        children: [],
      },
    ],
  },
];

const REPORT_OUTLINE: readonly AbapOutlineNode[] = [
  {
    name: "ZREP_ORDER_TOP",
    kind: "include",
    line: 3,
    col: 1,
    definitionLine: 3,
    endLine: 3,
    children: [],
  },
  {
    name: "TY_CODE",
    kind: "type",
    line: 5,
    col: 1,
    definitionLine: 5,
    endLine: 5,
    children: [],
  },
  {
    name: "INITIALIZATION",
    kind: "event",
    line: 7,
    col: 1,
    definitionLine: 7,
    implementationLine: 7,
    children: [],
  },
  {
    name: "START-OF-SELECTION",
    kind: "event",
    line: 10,
    col: 1,
    definitionLine: 10,
    implementationLine: 10,
    children: [],
  },
  {
    name: "RUN_BATCH",
    kind: "form",
    line: 13,
    col: 1,
    definitionLine: 13,
    implementationLine: 13,
    implementationEndLine: 15,
    endLine: 15,
    children: [],
  },
  {
    name: "MODULE STATUS_0100",
    kind: "event",
    line: 17,
    col: 1,
    definitionLine: 17,
    implementationLine: 17,
    children: [],
  },
];

const FUNC_OUTLINE: readonly AbapOutlineNode[] = [
  {
    name: "Z_DEMO_ORDER_CALC",
    kind: "function",
    line: 1,
    col: 1,
    definitionLine: 1,
    implementationLine: 1,
    implementationEndLine: 4,
    endLine: 4,
    children: [],
  },
];

const FUNC_SOURCE = `FUNCTION z_demo_order_calc.
  DATA lv_total TYPE p DECIMALS 2.
  lv_total = 42.
ENDFUNCTION.`;

describe("abapOutline model & sap.navigation.outline client cache", () => {
  it("groups merged DEF+IMPL class outline with interface methods, TYPES, EVENTS, and endLine ranges", () => {
    const outline = RICH_CLASS_OUTLINE;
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
    const reportNodes = REPORT_OUTLINE;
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

    const funcNodes = FUNC_OUTLINE;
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
      const p = params as { readonly objectType?: string; readonly objectName?: string };
      return {
        engine: "tree-sitter" as const,
        ...(p.objectType ? { objectType: p.objectType } : {}),
        ...(p.objectName ? { objectName: p.objectName } : {}),
        parseMs: 0.1,
        nodes: p.objectType === "FUNC" ? FUNC_OUTLINE : RICH_CLASS_OUTLINE,
      };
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

    // Worktree file lookups without source require filename + workspaceId and isolate cache by workspaceId and environmentId.
    await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      filename: "src/zcl_remote.clas.abap",
    });
    await fetchAbapOutline(apiClient, {
      workspaceId: "ws-2",
      filename: "src/zcl_remote.clas.abap",
    });
    await fetchAbapOutline(
      { ...apiClient, environmentId: "env-other" },
      { workspaceId: "ws-1", filename: "src/zcl_remote.clas.abap" },
    );
    expect(request).toHaveBeenCalledTimes(5);

    // Explicit empty source returns empty nodes without calling RPC or touching disk.
    const emptySource = await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      filename: "src/zcl_remote.clas.abap",
      objectType: "CLAS",
      objectName: "ZCL_REMOTE",
      source: "",
    });
    expect(emptySource).toEqual({
      engine: "tree-sitter",
      objectType: "CLAS",
      objectName: "ZCL_REMOTE",
      nodes: [],
    });

    // Missing source and filename (or missing workspaceId) must not send an invalid RPC.
    const noFilename = await fetchAbapOutline(apiClient, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_REMOTE",
    });
    const noWorkspace = await fetchAbapOutline(apiClient, {
      filename: "src/zcl_remote.clas.abap",
    });
    expect(noFilename.nodes).toEqual([]);
    expect(noWorkspace.nodes).toEqual([]);
    expect(request).toHaveBeenCalledTimes(5);

    // Verify useAbapOutline hook gating directly matches the takt-core!190 contract.
    const probeHook = (input: UseAbapOutlineInput): UseAbapOutlineResult => {
      let result!: UseAbapOutlineResult;
      const Probe = () => {
        result = useAbapOutline(input);
        return null;
      };
      renderToStaticMarkup(createElement(Probe));
      return result;
    };
    expect(
      probeHook({
        client: apiClient,
        workspaceId: "ws-1",
        filename: "src/zcl_remote.clas.abap",
        objectType: "CLAS",
        objectName: "ZCL_REMOTE",
        source: "",
      }),
    ).toEqual({ nodes: [], loading: false, error: null });
    expect(
      probeHook({
        client: apiClient,
        workspaceId: "ws-1",
        objectType: "CLAS",
        objectName: "ZCL_REMOTE",
      }),
    ).toEqual({ nodes: [], loading: false, error: null });
    expect(
      probeHook({
        client: apiClient,
        workspaceId: "ws-1",
        filename: "src/zcl_uncached.clas.abap",
      }),
    ).toEqual({ nodes: [], loading: true, error: null });
  });

  it("filters symbols case-insensitively by name, interface method suffix, section, and fuzzy match", () => {
    const outline = RICH_CLASS_OUTLINE;

    const bySuffix = filterOutlineEntries(outline, "execute");
    expect(bySuffix[0]?.name).toBe("ZIF_PROCESSOR~EXECUTE");

    const byFuzzy = filterOutlineEntries(outline, "clcttl");
    expect(byFuzzy.some((entry) => entry.name === "CALCULATE_TOTAL")).toBe(true);

    const bySection = filterOutlineEntries(outline, "protected");
    expect(bySection.some((entry) => entry.name === "VALIDATE_HEADER")).toBe(true);
  });

  it("resolves active breadcrumbs from currentLine using endLine ranges", () => {
    const outline = RICH_CLASS_OUTLINE;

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
