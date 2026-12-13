import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { createAbaplintClient } from "../abaplint/abaplintClient";
import {
  executeCodeNavigationAction,
  extractAbapTokenAtColumn,
  resolveHybridCodeNavigation,
} from "./codeNavigation";

function createMockNav() {
  const noop = vi.fn();
  const openLocalFile = vi.fn<SapLaneNavigation["openLocalFile"]>();
  const openInspector = vi.fn<SapLaneNavigation["openInspector"]>();
  const openObjectDefinition = vi.fn<SapLaneNavigation["openObjectDefinition"]>();
  const recordNavigationEntry = vi.fn<NonNullable<SapLaneNavigation["recordNavigationEntry"]>>();
  const notify = vi.fn<NonNullable<SapLaneNavigation["notify"]>>();
  const nav: SapLaneNavigation = {
    openDiff: noop,
    openInspector,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
    recordNavigationEntry,
    notify,
  };
  return Object.assign(nav, {
    openLocalFile,
    openInspector,
    openObjectDefinition,
    recordNavigationEntry,
    notify,
  });
}

describe("extractAbapTokenAtColumn", () => {
  it("parses static calls, interface methods, instance calls, DDIC fields, FMs, PERFORM, and INCLUDE", () => {
    const staticLine = "    lv_net = zcl_discount_rule=>apply( is_hdr = ls_hdr ).";
    const staticTok = extractAbapTokenAtColumn(staticLine, 20);
    expect(staticTok?.symbol).toBe("zcl_discount_rule=>apply");
    expect(staticTok?.rawToken).toBe("zcl_discount_rule=>apply");
    expect(staticTok?.kindHint).toBe("static_call");

    const instanceLine = "    lv_valid = lo_validator->check_items( it_items = lt_items ).";
    const memberTok = extractAbapTokenAtColumn(instanceLine, 33);
    expect(memberTok?.symbol).toBe("lo_validator->check_items");
    expect(memberTok?.rawToken).toBe("check_items");
    expect(memberTok?.kindHint).toBe("instance_call");

    const recvTok = extractAbapTokenAtColumn(instanceLine, 18);
    expect(recvTok?.symbol).toBe("lo_validator");
    expect(recvTok?.kindHint).toBe("identifier");

    const meTok = extractAbapTokenAtColumn("    me->validate_header( ).", 12);
    expect(meTok?.symbol).toBe("me->validate_header");
    expect(meTok?.rawToken).toBe("validate_header");

    const intfTok = extractAbapTokenAtColumn("    METHOD zif_processor~execute.", 20);
    expect(intfTok?.symbol).toBe("zif_processor~execute");
    expect(intfTok?.kindHint).toBe("interface_call");

    const ddicTok = extractAbapTokenAtColumn("    DATA lv_matnr TYPE mara-matnr.", 26);
    expect(ddicTok?.symbol).toBe("mara-matnr");
    expect(ddicTok?.kindHint).toBe("ddic_field");
    expect(ddicTok?.preferDdic).toBe(true);

    const fmTok = extractAbapTokenAtColumn(
      "    CALL FUNCTION 'ZFM_CALC_TAX' EXPORTING iv_id = 1.",
      24,
    );
    expect(fmTok?.symbol).toBe("ZFM_CALC_TAX");
    expect(fmTok?.kindHint).toBe("function");

    const formTok = extractAbapTokenAtColumn("    PERFORM calc_totals USING lt_items.", 16);
    expect(formTok?.symbol).toBe("calc_totals");
    expect(formTok?.kindHint).toBe("form");

    const inclTok = extractAbapTokenAtColumn("    INCLUDE z_order_top.", 15);
    expect(inclTok?.symbol).toBe("Z_ORDER_TOP");
    expect(inclTok?.kindHint).toBe("include");
  });

  it("ignores comments, non-FM string literals, and plain ABAP keywords", () => {
    expect(extractAbapTokenAtColumn("* Full-line comment zcl_foo=>bar", 22)).toBeNull();
    expect(extractAbapTokenAtColumn('DATA lv_x TYPE i. " zcl_foo=>bar', 24)).toBeNull();
    expect(extractAbapTokenAtColumn("lv_text = 'ZCL_NOT_A_CALL'.", 15)).toBeNull();
    expect(extractAbapTokenAtColumn("    RETURN.", 6)).toBeNull();
  });
});

describe("resolveHybridCodeNavigation & executeCodeNavigationAction", () => {
  it("resolves via Worker -> lazy typeMetadata -> re-resolve without calling sap.navigation.resolve", async () => {
    const remoteValidator = `CLASS zcl_remote_val DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS verify.
ENDCLASS.
CLASS zcl_remote_val IMPLEMENTATION.
  METHOD verify.
  ENDMETHOD.
ENDCLASS.`;
    const caller = `CLASS zcl_caller DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS run.
ENDCLASS.
CLASS zcl_caller IMPLEMENTATION.
  METHOD run.
    DATA lo_v TYPE REF TO zcl_remote_val.
    lo_v->verify( ).
  ENDMETHOD.
ENDCLASS.`;

    const request = vi.fn(async (method: string) => {
      if (method === "sap.navigation.typeMetadata") {
        return {
          env: "DEV",
          system: "DEV",
          client: "100",
          items: [
            {
              objectType: "CLASS",
              objectName: "ZCL_REMOTE_VAL",
              found: true,
              interfaces: [],
              source: remoteValidator,
            },
          ],
        };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    });
    const apiClient: SapApiClient = {
      environmentId: "test",
      request: request as unknown as SapApiClient["request"],
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
    };

    const abaplintClient = createAbaplintClient({ useInlineEngine: true });
    await abaplintClient.syncFiles([{ filename: "zcl_caller.clas.abap", content: caller }]);

    const lineText = "    lo_v->verify( ).";
    const token = extractAbapTokenAtColumn(lineText, 12)!;
    const action = await resolveHybridCodeNavigation({
      filename: "zcl_caller.clas.abap",
      line: 8,
      lineText,
      token,
      abaplintClient,
      apiClient,
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_CALLER",
    });

    expect(action.kind).toBe("classMethod");
    if (action.kind === "classMethod") {
      expect(action.objectType).toBe("CLAS");
      expect(action.objectName).toBe("ZCL_REMOTE_VAL");
      expect(action.method).toBe("VERIFY");
      expect(action.line).toBe(6);
      expect(action.preview.badge).toBe("CLAS");
      expect(action.preview.title).toBe("ZCL_REMOTE_VAL=>VERIFY");
    }
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "sap.navigation.typeMetadata",
      expect.anything(),
      expect.anything(),
    );
    abaplintClient.dispose();
  });

  it("falls back to sap.navigation.resolve for DDIC and server definitions, and handles found:false calmly", async () => {
    const request = vi.fn(async (method: string, params: { readonly symbol?: string }) => {
      expect(method).toBe("sap.navigation.resolve");
      if (params.symbol === "mara-matnr") {
        return {
          found: true,
          source: "ddic",
          env: "DEV",
          system: "DEV",
          client: "100",
          targetType: "TABL",
          targetName: "MARA",
          field: "MATNR",
          description: "General Material Data",
        };
      }
      if (params.symbol === "zcl_discount_rule=>apply") {
        return {
          found: true,
          source: "definition",
          env: "DEV",
          system: "DEV",
          client: "100",
          targetType: "CLASS",
          targetName: "ZCL_DISCOUNT_RULE",
          method: "APPLY",
          line: 42,
        };
      }
      return {
        found: false,
        source: "none",
        env: "DEV",
        system: "DEV",
        client: "100",
        reason: "Symbol not found in repository",
      };
    });

    const apiClient: SapApiClient = {
      environmentId: "test",
      request: request as unknown as SapApiClient["request"],
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
    };
    const nav = createMockNav();

    // 1. DDIC fallback
    const ddicLine = "DATA lv_matnr TYPE mara-matnr.";
    const ddicToken = extractAbapTokenAtColumn(ddicLine, 22)!;
    const ddicAction = await resolveHybridCodeNavigation({
      filename: "zcl_a.clas.abap",
      line: 2,
      lineText: ddicLine,
      token: ddicToken,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(ddicAction.kind).toBe("ddic");
    const ddicOk = await executeCodeNavigationAction(ddicAction, {
      workspaceId: "ws-1",
      apiClient,
      nav,
    });
    expect(ddicOk).toBe(true);
    expect(nav.openObjectDefinition).toHaveBeenCalledWith({ type: "TABL", name: "MARA" });

    // 2. Class+method in Diff preserves diff subtitle and opens inspector side tab
    const diffLine = "lv_net = zcl_discount_rule=>apply( is_hdr = ls_hdr ).";
    const diffToken = extractAbapTokenAtColumn(diffLine, 15)!;
    const diffAction = await resolveHybridCodeNavigation({
      filename: "zcl_order_processor.clas.abap",
      line: 149,
      lineText: diffLine,
      token: diffToken,
      apiClient,
      workspaceId: "ws-1",
      inDiff: true,
    });
    expect(diffAction.kind).toBe("classMethod");
    if (diffAction.kind === "classMethod") {
      expect(diffAction.preview.subtitle).toBe("Opens in side pane, keeps diff · ⌘Click / F12");
    }
    await executeCodeNavigationAction(diffAction, {
      workspaceId: "ws-1",
      apiClient,
      nav,
      inDiff: true,
      originEntry: { kind: "diff", label: "ZCL_ORDER_PROCESSOR" },
    });
    expect(nav.openInspector).toHaveBeenCalledWith(
      expect.objectContaining({
        viewKind: "class",
        objectType: "CLAS",
        objectName: "ZCL_DISCOUNT_RULE",
        initialMethod: "APPLY",
        highlightLine: 42,
      }),
    );
    expect(nav.recordNavigationEntry).toHaveBeenCalledTimes(3);

    // 3. Calm notFound feedback (info tone, never error)
    const missingLine = "DATA lv_x TYPE z_nonexistent_type.";
    const missingToken = extractAbapTokenAtColumn(missingLine, 20)!;
    const missingAction = await resolveHybridCodeNavigation({
      filename: "zcl_a.clas.abap",
      line: 3,
      lineText: missingLine,
      token: missingToken,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(missingAction.kind).toBe("notFound");
    const ok = await executeCodeNavigationAction(missingAction, {
      workspaceId: "ws-1",
      apiClient,
      nav,
    });
    expect(ok).toBe(false);
    expect(nav.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "info",
      }),
    );
  });
});
