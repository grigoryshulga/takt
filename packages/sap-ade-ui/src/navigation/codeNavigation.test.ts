import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import {
  executeCodeNavigationAction,
  extractAbapTokenAtColumn,
  resolveHybridCodeNavigation,
} from "./codeNavigation";

function mockNav() {
  const noop = vi.fn();
  const openLocalFile = vi.fn<SapLaneNavigation["openLocalFile"]>();
  const openInspector = vi.fn<SapLaneNavigation["openInspector"]>();
  const openObjectDefinition = vi.fn<SapLaneNavigation["openObjectDefinition"]>();
  const recordNavigationEntry = vi.fn<NonNullable<SapLaneNavigation["recordNavigationEntry"]>>();
  const notify = vi.fn<NonNullable<SapLaneNavigation["notify"]>>();
  return Object.assign(
    {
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
    } satisfies SapLaneNavigation,
    { openLocalFile, openInspector, openObjectDefinition, recordNavigationEntry, notify },
  );
}

describe("codeNavigation", () => {
  it("extracts ABAP tokens across static/instance/interface/DDIC/FM/PERFORM/INCLUDE and ignores comments/keywords", () => {
    expect(extractAbapTokenAtColumn("  lv = zcl_rule=>apply( ).", 15)).toMatchObject({
      symbol: "zcl_rule=>apply",
      kindHint: "static_call",
    });
    expect(extractAbapTokenAtColumn("  lo_val->check_items( ).", 15)).toMatchObject({
      symbol: "lo_val->check_items",
      rawToken: "check_items",
      kindHint: "instance_call",
    });
    expect(extractAbapTokenAtColumn("  lo_val->check_items( ).", 5)).toMatchObject({
      symbol: "lo_val",
      kindHint: "identifier",
    });
    expect(extractAbapTokenAtColumn("  me->validate( ).", 4)).toMatchObject({
      symbol: "me->validate",
      rawToken: "validate",
    });
    expect(extractAbapTokenAtColumn("  METHOD zif_p~exec.", 14)).toMatchObject({
      symbol: "zif_p~exec",
      kindHint: "interface_call",
    });
    expect(extractAbapTokenAtColumn("  DATA lv TYPE mara-matnr.", 20)).toMatchObject({
      symbol: "mara-matnr",
      kindHint: "ddic_field",
      preferDdic: true,
    });
    expect(extractAbapTokenAtColumn("  CALL FUNCTION 'ZFM_TAX'.", 20)).toMatchObject({
      symbol: "ZFM_TAX",
      kindHint: "function",
    });
    expect(extractAbapTokenAtColumn("  PERFORM calc_tot.", 13)).toMatchObject({
      symbol: "calc_tot",
      kindHint: "form",
    });
    expect(extractAbapTokenAtColumn("  INCLUDE z_top.", 12)).toMatchObject({
      symbol: "Z_TOP",
      kindHint: "include",
    });
    expect(extractAbapTokenAtColumn("* comment zcl=>m", 12)).toBeNull();
    expect(extractAbapTokenAtColumn('DATA x. " zcl=>m', 12)).toBeNull();
    expect(extractAbapTokenAtColumn("lv = 'ZCL_STR'.", 9)).toBeNull();
    expect(extractAbapTokenAtColumn("  RETURN.", 4)).toBeNull();
  });

  it("resolves DDIC, classMethod in diff, and calm notFound via sap.navigation.resolve", async () => {
    const request = vi.fn(async (_m: string, p: { symbol?: string }) =>
      p.symbol === "mara-matnr"
        ? {
            found: true,
            source: "ddic",
            env: "DEV",
            system: "DEV",
            client: "100",
            targetType: "TABL",
            targetName: "MARA",
            field: "MATNR",
          }
        : p.symbol === "zcl_rule=>apply"
          ? {
              found: true,
              source: "definition",
              env: "DEV",
              system: "DEV",
              client: "100",
              targetType: "CLASS",
              targetName: "ZCL_RULE",
              method: "APPLY",
              line: 42,
            }
          : {
              found: false,
              source: "none",
              env: "DEV",
              system: "DEV",
              client: "100",
              reason: "Not found",
            },
    );
    const apiClient = {
      environmentId: "test",
      request,
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
    } as unknown as SapApiClient;
    const nav = mockNav();

    const ddicLine = "DATA lv TYPE mara-matnr.";
    const ddicAction = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 1,
      lineText: ddicLine,
      token: extractAbapTokenAtColumn(ddicLine, 18)!,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(
      await executeCodeNavigationAction(ddicAction, { workspaceId: "ws-1", apiClient, nav }),
    ).toBe(true);
    expect(nav.openObjectDefinition).toHaveBeenCalledWith({ type: "TABL", name: "MARA" });

    const diffLine = "lv = zcl_rule=>apply( ).";
    const diffAction = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 2,
      lineText: diffLine,
      token: extractAbapTokenAtColumn(diffLine, 10)!,
      apiClient,
      workspaceId: "ws-1",
      inDiff: true,
    });
    expect(diffAction.kind).toBe("classMethod");
    await executeCodeNavigationAction(diffAction, {
      workspaceId: "ws-1",
      apiClient,
      nav,
      inDiff: true,
      originEntry: { kind: "diff", label: "A" },
    });
    expect(nav.openInspector).toHaveBeenCalledWith(
      expect.objectContaining({
        objectName: "ZCL_RULE",
        initialMethod: "APPLY",
        highlightLine: 42,
      }),
    );

    const missLine = "DATA x TYPE z_missing.";
    const missAction = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 3,
      lineText: missLine,
      token: extractAbapTokenAtColumn(missLine, 15)!,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(
      await executeCodeNavigationAction(missAction, { workspaceId: "ws-1", apiClient, nav }),
    ).toBe(false);
    expect(nav.notify).toHaveBeenCalledWith(expect.objectContaining({ tone: "info" }));
  });
});
