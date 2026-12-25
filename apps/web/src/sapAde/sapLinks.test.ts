import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import { useSapStore } from "@sap-ade/ui/store";
import type { Nodes } from "hast";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { wordsHast } from "../markdown/wordsHast";
import { migratePersistedRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { resetSapBindingsStoreForTests } from "./sapBindingsStore";
import {
  bindSapWorkspaceThread,
  preloadSapPanelsChunk,
  resetSapPanelsPreloadForTests,
} from "./sapViewRightPanelBridge";
import {
  dispatchSapLink,
  invalidateVerifiedProfilesCache,
  isSapMarkdownHref,
  parseSapUri,
  VERIFIED_PROFILES_CACHE_TTL_MS,
} from "./sapLinks";

const FORBIDDEN_WRITE_RPCS = new Set([
  "sap.diff.approve",
  "sap.diff.reject",
  "sap.agent.submitReview",
  "sap.operations.confirm",
  "sap.publish.submit",
  "sap.source.submit",
]);

describe("parseSapUri & isSapMarkdownHref", () => {
  it("parses all 9 valid sap:// URI shapes including slash-namespaced ABAP objects", () => {
    expect(parseSapUri("sap://object/CLAS/ZCL_ORDER")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });

    expect(parseSapUri("sap://object/CLAS/%2FSCWM%2FCL_WM_PACKING?view=overview")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "/SCWM/CL_WM_PACKING",
      view: "overview",
    });

    expect(parseSapUri("sap://object/CLAS//SCWM/CL_WM_PACKING?view=history")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "/SCWM/CL_WM_PACKING",
      view: "history",
    });

    expect(
      parseSapUri("sap://table/VBAK?where=AUART%20%3D%20'OR'&fields=VBELN,KUNNR&maxRows=50"),
    ).toEqual({
      kind: "table",
      table: "VBAK",
      where: "AUART = 'OR'",
      fields: ["VBELN", "KUNNR"],
      maxRows: 50,
      mode: "data",
    });

    expect(parseSapUri("sap://table//SCWM/AQUA?mode=struct")).toEqual({
      kind: "table",
      table: "/SCWM/AQUA",
      maxRows: 100,
      mode: "struct",
    });

    expect(parseSapUri("sap://diff/rev-1234-uuid")).toEqual({
      kind: "diff",
      id: "rev-1234-uuid",
    });

    expect(parseSapUri("sap://diff/ZCL_ORDER?kind=object&type=CLAS&name=ZCL_ORDER")).toEqual({
      kind: "diff",
      id: "ZCL_ORDER",
      diffKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });

    expect(parseSapUri("sap://transport/S4DK900142")).toEqual({
      kind: "transport",
      trkorr: "S4DK900142",
      tab: "transports",
    });

    expect(parseSapUri("sap://transport/S4DK900142?tab=objects")).toEqual({
      kind: "transport",
      trkorr: "S4DK900142",
      tab: "objects",
    });

    expect(parseSapUri("sap://fm/BAPI_SALESORDER_GETLIST")).toEqual({
      kind: "fm",
      functionName: "BAPI_SALESORDER_GETLIST",
    });

    expect(parseSapUri("sap://fm//SCWM/PACK_READ")).toEqual({
      kind: "fm",
      functionName: "/SCWM/PACK_READ",
    });

    expect(parseSapUri("sap://where-used/CLAS/ZCL_FOO")).toEqual({
      kind: "where-used",
      objectType: "CLAS",
      objectName: "ZCL_FOO",
    });

    expect(parseSapUri("sap://where-used/CLAS/%2FSCWM%2FCL_FOO")).toEqual({
      kind: "where-used",
      objectType: "CLAS",
      objectName: "/SCWM/CL_FOO",
    });

    expect(parseSapUri("sap://where-used/CLAS//SCWM/CL_FOO")).toEqual({
      kind: "where-used",
      objectType: "CLAS",
      objectName: "/SCWM/CL_FOO",
    });

    expect(parseSapUri("sap://where-used/ZCL_FOO")).toEqual({
      kind: "where-used",
      objectName: "ZCL_FOO",
    });

    expect(parseSapUri("sap://where-used//SCWM/CL_FOO")).toEqual({
      kind: "where-used",
      objectName: "/SCWM/CL_FOO",
    });

    expect(parseSapUri("sap://unit/CLAS/ZCL_ORDER")).toEqual({
      kind: "unit",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });

    expect(parseSapUri("sap://worktree/approvals?filter=ZCL")).toEqual({
      kind: "worktree",
      tab: "approvals",
      filter: "ZCL",
    });

    expect(parseSapUri("sap://approvals")).toEqual({
      kind: "worktree",
      tab: "approvals",
    });

    expect(parseSapUri("sap://approvals/")).toEqual({
      kind: "worktree",
      tab: "approvals",
    });

    expect(parseSapUri("sap://table/VBAK?maxRows=9999")).toEqual({
      kind: "table",
      table: "VBAK",
      maxRows: 500,
      mode: "data",
    });

    expect(parseSapUri("sap://search/ZSD_*")).toEqual({
      kind: "search",
      query: "ZSD_*",
    });
  });

  it("normalizes ABAP class-pool include suffixes with '=' padding into canonical CLAS targets", () => {
    const cases: ReadonlyArray<readonly [string, ReturnType<typeof parseSapUri>]> = [
      [
        "sap://object/PROG/ZCL_FOO=======================CP",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/INCL/ZCL_FOO=======================CCAU",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/INCL/ZCL_FOO=======================CCDEF",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/INCL/ZCL_FOO=======================CCIMP",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/INCL/ZCL_FOO=======================CM003?view=source",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO", view: "source" },
      ],
      [
        "sap://object/PROG/ZCL_FOO=======================E",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/PROG/ZCL_FOO=====003",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://object/INCL//NS/ZCL_FOO===================CM001",
        { kind: "object", objectType: "CLAS", objectName: "/NS/ZCL_FOO" },
      ],
      [
        "sap://object/INCL/%2FNS%2FZCL_FOO%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3D%3DCM001",
        { kind: "object", objectType: "CLAS", objectName: "/NS/ZCL_FOO" },
      ],
      [
        "sap://object/PROG/ZCL_FOO====CP",
        { kind: "object", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://where-used/PROG/ZCL_FOO=======================CM003",
        { kind: "where-used", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://where-used/ZCL_FOO=======================CP",
        { kind: "where-used", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://where-used//NS/ZCL_FOO===================CM001",
        { kind: "where-used", objectType: "CLAS", objectName: "/NS/ZCL_FOO" },
      ],
      [
        "sap://unit/INCL/ZCL_FOO=======================CCAU",
        { kind: "unit", objectType: "CLAS", objectName: "ZCL_FOO" },
      ],
      [
        "sap://diff/ZCL_FOO=======================CP?kind=object&type=PROG&name=ZCL_FOO=======================CM003",
        {
          kind: "diff",
          id: "ZCL_FOO",
          diffKind: "object",
          objectType: "CLAS",
          objectName: "ZCL_FOO",
        },
      ],
    ];

    for (const [href, expected] of cases) {
      expect(parseSapUri(href)).toEqual(expected);
      expect(isSapMarkdownHref(href)).toBe(true);
    }
  });

  it("supports ?env=DEV|TEST|PRD|PROD with ?profile= taking precedence", () => {
    expect(parseSapUri("sap://table/ZTAB_SAMPLE?env=TEST")).toEqual({
      kind: "table",
      table: "ZTAB_SAMPLE",
      maxRows: 100,
      mode: "data",
      profile: "TEST",
    });
    expect(parseSapUri("sap://object/CLAS/ZCL_FOO?view=overview&env=PRD")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_FOO",
      view: "overview",
      profile: "PRD",
    });
    expect(parseSapUri("sap://fm/Z_SAMPLE_FM?env=PROD")).toEqual({
      kind: "fm",
      functionName: "Z_SAMPLE_FM",
      profile: "PROD",
    });
    expect(parseSapUri("sap://where-used/CLAS/ZCL_FOO?env=TEST")).toEqual({
      kind: "where-used",
      objectType: "CLAS",
      objectName: "ZCL_FOO",
      profile: "TEST",
    });
    expect(parseSapUri("sap://search/ZTAB_*?env=DEV")).toEqual({
      kind: "search",
      query: "ZTAB_*",
      profile: "DEV",
    });
    expect(parseSapUri("sap://table/ZTAB_SAMPLE?profile=DEV&env=TEST")).toEqual({
      kind: "table",
      table: "ZTAB_SAMPLE",
      maxRows: 100,
      mode: "data",
      profile: "DEV",
    });
    expect(parseSapUri("sap://table/ZTAB_SAMPLE?profile=&env=TEST")).toEqual({
      kind: "table",
      table: "ZTAB_SAMPLE",
      maxRows: 100,
      mode: "data",
      profile: "TEST",
    });
    expect(parseSapUri("sap://table/ZTAB_SAMPLE?env=../etc")).toBeNull();
  });

  it("rejects invalid, empty, unsafe, or non-sap:// URIs", () => {
    const invalid = [
      undefined,
      "",
      "https://example.com",
      "javascript:alert(1)",
      "sap://",
      "sap://unknown/ZCL_ORDER",
      "sap://object/CLAS",
      "sap://object/CLAS/ZCL_ORDER?view=invalid",
      "sap://object/CLAS/../etc/passwd",
      "sap://table/VBAK?mode=write",
      "sap://transport/bad/trkorr",
      "sap://worktree/delete",
      "sap://search/",
      "sap://object/CLAS/ZCL%ZZ",
      "sap://object/CLAS/ZCL\u0000ORDER",
    ];
    for (const href of invalid) {
      expect(isSapMarkdownHref(href)).toBe(false);
    }
  });
});

describe("dispatchSapLink (cold-start & ADR-0003 read-only invariant)", () => {
  const envId = EnvironmentId.make("env-sap-test");
  const threadId = ThreadId.make("thread-sap-test");
  const threadRef = scopeThreadRef(envId, threadId);
  const connection: SapConnectionConfig = {
    environmentId: envId,
    httpBaseUrl: "http://localhost:3773",
  };

  beforeEach(() => {
    resetSapBindingsStoreForTests();
    invalidateVerifiedProfilesCache();
    resetSapPanelsPreloadForTests();
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  it("opens Diff SAP read-only from cold start with explicit caller and never calls any mutating RPC", async () => {
    const calls: Array<{ method: string; params: unknown; options: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown, options: unknown) => {
        calls.push({ method, params, options });
        if (method === "sap.agent.reviewDiff") {
          return {
            path: "/tmp/diff-1.json",
            token: "tok-1",
            reviewDigest: "dig-1",
            canApprove: false,
          };
        }
        if (method === "sap.diff.readSnapshot") {
          return {
            rawText: "--- a/ZCL_ORDER\n+++ b/ZCL_ORDER",
            document: { files: [], warnings: [] },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as unknown as SapApiClient["request"],
    };

    const readWorkspaceId = vi.fn(async () => "ws-cold-1");
    const notify = vi.fn();
    const parsed = parseSapUri("sap://diff/rev-uuid-42");
    expect(parsed).not.toBeNull();

    await dispatchSapLink(parsed!, {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => null,
      readWorkspaceId,
      notify,
      createClient: () => mockClient,
    });

    expect(readWorkspaceId).toHaveBeenCalledWith(connection, "/repo/wt-sap", threadId);
    expect(calls.map((c) => c.method)).toEqual(["sap.agent.reviewDiff", "sap.diff.readSnapshot"]);
    expect(calls[0]).toEqual({
      method: "sap.agent.reviewDiff",
      params: { workspaceId: "ws-cold-1", id: "rev-uuid-42", previewId: "rev-uuid-42" },
      options: {
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: "ws-cold-1",
          threadId,
        },
      },
    });
    expect(calls[1]).toEqual({
      method: "sap.diff.readSnapshot",
      params: { workspaceId: "ws-cold-1", token: "tok-1" },
      options: {
        caller: {
          surface: "editor",
          contributionId: "sap-diff",
          workspaceId: "ws-cold-1",
          threadId,
        },
      },
    });
    for (const call of calls) {
      expect(FORBIDDEN_WRITE_RPCS.has(call.method)).toBe(false);
    }

    const panelState = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panelState?.isOpen).toBe(true);
    expect(panelState?.activeSurfaceId).toBe("sap");

    const slice = useSapStore.getState().byWorkspaceId["ws-cold-1"];
    expect(slice?.activeSurface).toBe("diff");
    expect(slice?.activeDiff?.rawText).toContain("ZCL_ORDER");
    expect(notify).not.toHaveBeenCalled();
  });

  it("opens SE16 table via core-aligned sap.view.openTable with repository caller and preserves where", async () => {
    const calls: Array<{ method: string; params: unknown; options: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown, options: unknown) => {
        calls.push({ method, params, options });
        if (method === "sap.view.openTable") {
          return {
            viewId: "view-vbak-1",
            document: {
              version: 1,
              editorId: "sap-table",
              kind: "table",
              table: "VBAK",
              data: { fields: ["VBELN", "KUNNR"], rows: [{ VBELN: "0001", KUNNR: "C100" }] },
            },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as unknown as SapApiClient["request"],
    };

    const parsed = parseSapUri(
      "sap://table/VBAK?where=AUART%20%3D%20'OR'&fields=VBELN,KUNNR&maxRows=50",
    );
    await dispatchSapLink(parsed!, {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-1",
      readWorkspaceId: vi.fn(async () => "ws-1"),
      notify: vi.fn(),
      createClient: () => mockClient,
    });

    expect(calls).toEqual([
      {
        method: "sap.view.openTable",
        params: {
          workspaceId: "ws-1",
          name: "VBAK",
          mode: "data",
          where: "AUART = 'OR'",
          fields: ["VBELN", "KUNNR"],
          maxRows: 50,
        },
        options: {
          caller: {
            surface: "panel",
            contributionId: "repository",
            workspaceId: "ws-1",
            threadId,
          },
        },
      },
    ]);

    const slice = useSapStore.getState().byWorkspaceId["ws-1"];
    expect(slice?.activeSurface).toBe("worktree");
    const openedTable = slice?.openViews["table:VBAK"];
    expect(openedTable?.kind).toBe("table");
    expect(openedTable?.title).toBe("SE16: VBAK");
    if (openedTable?.kind !== "table") throw new Error("Expected table view");
    expect(openedTable.document.tableName).toBe("VBAK");
    expect(openedTable.document.viewId).toBe("view-vbak-1");
    expect(openedTable.document.where).toBe("AUART = 'OR'");

    const panelState = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panelState?.activeSurfaceId).toBe("sap-view:table:VBAK");
    expect(panelState?.surfaces).toEqual([
      { id: "sap-view:table:VBAK", kind: "sap-view", title: "SE16: VBAK" },
    ]);
  });

  it("dispatches core-aligned RPCs and callers for fm, unit, object source, and object diff links", async () => {
    const calls: Array<{ method: string; params: unknown; options: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown, options: unknown) => {
        calls.push({ method, params, options });
        if (method === "sap.view.openInspector") {
          const req = params as { kind: string; name: string; objectType?: string };
          if (req.kind === "fm") {
            return {
              viewId: "view-fm-1",
              document: {
                version: 1,
                editorId: "sap-inspect",
                kind: "fm",
                objectName: req.name,
                objectType: "FUNCTION",
                fm: {
                  functionName: req.name,
                  interface: { importing: [{ name: "IV_ID", type: "STRING" }] },
                },
              },
            };
          }
          if (req.kind === "unit") {
            return {
              viewId: "view-unit-1",
              document: {
                version: 1,
                editorId: "sap-inspect",
                kind: "unit",
                objectName: req.name,
                objectType: req.objectType ?? "CLAS",
                unit: { passed: true, testsFound: true, failureCount: 0, tests: [] },
              },
            };
          }
          if (req.kind === "class") {
            return {
              viewId: "view-class-1",
              document: {
                version: 1,
                editorId: "sap-inspect",
                kind: "class",
                objectName: req.name,
                objectType: req.objectType ?? "CLAS",
                overview: { name: req.name, methods: [] },
              },
            };
          }
          if (req.kind === "whereUsed") {
            return {
              viewId: "view-wu-1",
              document: {
                version: 1,
                editorId: "sap-inspect",
                kind: "whereUsed",
                objectName: req.name,
                objectType: req.objectType ?? "CLAS",
                whereUsed: {
                  hits: [{ objectType: "PROG", objectName: "ZREPORT_1" }],
                },
              },
            };
          }
          return { viewId: "view-insp-1" };
        }
        if (method === "sap.openLocal") {
          return { path: "src/zcl_order.clas.abap" };
        }
        if (method === "sap.local.objectDiff") {
          return { rawText: "--- a\n+++ b", files: [], warnings: [] };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as unknown as SapApiClient["request"],
    };

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-core",
      readWorkspaceId: vi.fn(async () => "ws-core"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    await dispatchSapLink(parseSapUri("sap://fm//SCWM/PACK_READ")!, ctx);
    let slice = useSapStore.getState().byWorkspaceId["ws-core"];
    expect(slice?.activeSurface).toBe("worktree");
    const fmView = slice?.openViews["fm:FUNC:/SCWM/PACK_READ"];
    expect(fmView?.kind).toBe("inspector");
    expect(fmView?.kind === "inspector" ? fmView.document : null).toMatchObject({
      viewId: "view-fm-1",
      viewKind: "fm",
      objectName: "/SCWM/PACK_READ",
      functionName: "/SCWM/PACK_READ",
      diagnostics: {
        functionName: "/SCWM/PACK_READ",
        interface: { importing: [{ name: "IV_ID", type: "STRING" }] },
      },
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:fm:FUNC:/SCWM/PACK_READ",
    );

    await dispatchSapLink(parseSapUri("sap://unit/CLAS/ZCL_ORDER")!, ctx);
    slice = useSapStore.getState().byWorkspaceId["ws-core"];
    expect(slice?.activeSurface).toBe("worktree");
    const unitView = slice?.openViews["unit:CLAS:ZCL_ORDER"];
    expect(unitView?.kind === "inspector" ? unitView.document : null).toMatchObject({
      viewId: "view-unit-1",
      viewKind: "unit",
      objectName: "ZCL_ORDER",
      objectType: "CLAS",
      unit: { passed: true, testsFound: true, failureCount: 0, tests: [] },
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:unit:CLAS:ZCL_ORDER",
    );

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_ORDER")!, ctx);
    slice = useSapStore.getState().byWorkspaceId["ws-core"];
    expect(slice?.activeSurface).toBe("worktree");
    const classView = slice?.openViews["class:CLAS:ZCL_ORDER"];
    expect(classView?.kind === "inspector" ? classView.document : null).toMatchObject({
      viewId: "view-class-1",
      viewKind: "class",
      objectName: "ZCL_ORDER",
      objectType: "CLAS",
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:class:CLAS:ZCL_ORDER",
    );

    await dispatchSapLink(parseSapUri("sap://where-used/CLAS/ZCL_ORDER")!, ctx);
    slice = useSapStore.getState().byWorkspaceId["ws-core"];
    expect(slice?.activeSurface).toBe("worktree");
    const whereUsedView = slice?.openViews["whereUsed:CLAS:ZCL_ORDER"];
    expect(whereUsedView?.kind === "inspector" ? whereUsedView.document : null).toMatchObject({
      viewId: "view-wu-1",
      viewKind: "whereUsed",
      objectName: "ZCL_ORDER",
      whereUsed: { hits: [{ objectType: "PROG", objectName: "ZREPORT_1" }] },
    });
    const panelBeforeDiff = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panelBeforeDiff?.activeSurfaceId).toBe("sap-view:whereUsed:CLAS:ZCL_ORDER");
    expect(panelBeforeDiff?.surfaces.map((s) => s.id)).toEqual([
      "sap-view:fm:FUNC:/SCWM/PACK_READ",
      "sap-view:unit:CLAS:ZCL_ORDER",
      "sap-view:class:CLAS:ZCL_ORDER",
      "sap-view:whereUsed:CLAS:ZCL_ORDER",
    ]);

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_ORDER?view=source")!, ctx);
    await dispatchSapLink(
      parseSapUri("sap://diff/ZCL_ORDER?kind=object&type=CLAS&name=/SCWM/CL_ORDER")!,
      ctx,
    );

    expect(calls).toEqual([
      {
        method: "sap.view.openInspector",
        params: { workspaceId: "ws-core", kind: "fm", name: "/SCWM/PACK_READ" },
        options: {
          caller: {
            surface: "panel",
            contributionId: "repository",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
      {
        method: "sap.view.openInspector",
        params: {
          workspaceId: "ws-core",
          kind: "unit",
          name: "ZCL_ORDER",
          objectType: "CLAS",
        },
        options: {
          caller: {
            surface: "panel",
            contributionId: "repository",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
      {
        method: "sap.view.openInspector",
        params: {
          workspaceId: "ws-core",
          kind: "class",
          name: "ZCL_ORDER",
          objectType: "CLAS",
        },
        options: {
          caller: {
            surface: "panel",
            contributionId: "repository",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
      {
        method: "sap.view.openInspector",
        params: {
          workspaceId: "ws-core",
          kind: "whereUsed",
          name: "ZCL_ORDER",
          objectType: "CLAS",
        },
        options: {
          caller: {
            surface: "panel",
            contributionId: "repository",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
      {
        method: "sap.openLocal",
        params: { workspaceId: "ws-core", object: { type: "CLAS", name: "ZCL_ORDER" } },
        options: {
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
      {
        method: "sap.local.objectDiff",
        params: { workspaceId: "ws-core", object: "CLAS:/SCWM/CL_ORDER" },
        options: {
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: "ws-core",
            threadId,
          },
        },
      },
    ]);
  });

  it("navigates transport, worktree, search, and object history links without mutating RPCs", async () => {
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async () => {
        throw new Error("Should not call RPC for pure navigation links");
      }) as unknown as SapApiClient["request"],
    };

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-nav",
      readWorkspaceId: vi.fn(async () => "ws-nav"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    await dispatchSapLink(parseSapUri("sap://transport/S4DK900142")!, ctx);
    const transportView =
      useSapStore.getState().byWorkspaceId["ws-nav"]?.openViews["transport:S4DK900142"];
    expect(transportView).toMatchObject({
      kind: "transport",
      viewKey: "transport:S4DK900142",
      title: "CTS S4DK900142",
      trkorr: "S4DK900142",
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:transport:S4DK900142",
    );
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeObjectFilter).toBe("");

    await dispatchSapLink(parseSapUri("sap://worktree/approvals")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeTab).toBe("objects");
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.isOpen).toBe(true);
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap",
    );

    const openPullRequests = vi.fn();
    await dispatchSapLink(parseSapUri("sap://worktree/approvals?filter=ZCL_PR")!, {
      ...ctx,
      openPullRequests,
    });
    expect(openPullRequests).toHaveBeenCalledWith("ZCL_PR");

    const openPullRequestsUnbound = vi.fn();
    await dispatchSapLink(parseSapUri("sap://approvals")!, {
      ...ctx,
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      cwd: undefined,
      openPullRequests: openPullRequestsUnbound,
    });
    expect(openPullRequestsUnbound).toHaveBeenCalledWith(undefined);

    await dispatchSapLink(parseSapUri("sap://worktree/local?filter=ZCL_ORDER")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeTab).toBe("objects");
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeOnlyChanged).toBe(true);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeObjectFilter).toBe("ZCL_ORDER");

    await dispatchSapLink(parseSapUri("sap://worktree/objects")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeTab).toBe("objects");
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeOnlyChanged).toBe(false);

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_ORDER?view=history")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.activeSurface).toBe("worktree");
    const historyView =
      useSapStore.getState().byWorkspaceId["ws-nav"]?.openViews["history:CLAS:ZCL_ORDER"];
    expect(historyView?.kind === "history" ? historyView.target : null).toEqual({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:history:CLAS:ZCL_ORDER",
    );

    await dispatchSapLink(parseSapUri("sap://search/ZSD_*")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.activeSurface).toBe("repository");
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.repositoryInitialQuery).toBe("ZSD_*");
  });

  it("preserves sap:// hrefs through wordsHast and sanitizeChatHast", () => {
    const expectedHrefs = [
      "sap://object/CLAS/ZCL_MOB_PICK_UTILS?view=source",
      "sap://object/CLAS/ZCL_MOB_PICK_UTILS?view=overview",
      "sap://object/CLAS/ZCL_MOB_PICK_UTILS?view=definition",
      "sap://object/CLAS/ZCL_MOB_PICK_UTILS?view=history",
      "sap://object/CLAS/%2FSCWM%2FCL_ACC",
      "sap://object/CLAS//SCWM/CL_ACC",
      "sap://table/T000?mode=struct",
      "sap://table/T000?fields=MANDT,MTEXT&maxRows=5&mode=data",
      "sap://table/T000?where=MANDT%20%3D%20'100'&fields=MANDT,MTEXT,LOGSYS&maxRows=10&mode=data",
      "sap://fm/Z_MCP_CHECK_CLAS",
      "sap://where-used/CLAS/ZCL_MOB_PICK_UTILS",
    ];
    const markdown = expectedHrefs.map((href, index) => `- [Link ${index}](${href})`).join("\n");
    const tree = wordsHast(markdown, {
      math: false,
      breaks: false,
      escapeHtml: false,
      insights: false,
      extensions: {},
    });
    const actualHrefs: string[] = [];
    const visit = (node: Nodes) => {
      if (node.type === "element" && node.tagName === "a") {
        actualHrefs.push(String(node.properties.href ?? ""));
      }
      if ("children" in node) {
        for (const child of node.children) visit(child);
      }
    };
    visit(tree);
    expect(actualHrefs).toEqual(expectedHrefs);
    for (const href of actualHrefs) {
      expect(isSapMarkdownHref(href)).toBe(true);
    }
  });

  it("falls back from sap.openLocal to sap.repository.openSource for ?view=source and opens the file", async () => {
    const calls: string[] = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string) => {
        calls.push(method);
        if (method === "sap.openLocal") {
          throw new Error("Локальные файлы объекта не найдены.");
        }
        if (method === "sap.repository.openSource") {
          return { path: ".sap-ade/diffs/zcl_mob_pick_utils.abap" };
        }
        return {};
      }) as unknown as SapApiClient["request"],
    };

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-src",
      readWorkspaceId: vi.fn(async () => "ws-src"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_MOB_PICK_UTILS?view=source")!, ctx);
    expect(calls).toEqual(["sap.openLocal", "sap.repository.openSource"]);
    const panel = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panel?.surfaces.some((s) => s.kind === "file")).toBe(true);
  });

  it("parses and dispatches ?profile=<idOrName> read-only overrides for table and search links", async () => {
    expect(parseSapUri("sap://table/MARA?where=MATNR%20%3D%20'1'&profile=TEST%20800")).toEqual({
      kind: "table",
      table: "MARA",
      where: "MATNR = '1'",
      maxRows: 100,
      mode: "data",
      profile: "TEST 800",
    });
    expect(parseSapUri("sap://search/ZCL_*?profile=TEST")).toEqual({
      kind: "search",
      query: "ZCL_*",
      profile: "TEST",
    });
    expect(parseSapUri("sap://table/MARA?profile=../etc")).toBeNull();

    const calls: Array<{ method: string; params: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.attachmentOptions") {
          return [
            {
              id: "prof-dev",
              label: "DEV 100",
              system: "DEV",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-test",
              label: "TEST 800",
              system: "TEST",
              client: "800",
              verification: "verified",
            },
          ];
        }
        if (method === "sap.view.openTable") {
          return {
            viewId: "",
            document: {
              tableName: "MARA",
              kind: "table",
              profileId: "prof-test",
              system: "TEST",
              client: "800",
            },
          };
        }
        return {};
      }) as unknown as SapApiClient["request"],
    };

    const notify = vi.fn();
    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-prof",
      readWorkspaceId: vi.fn(async () => "ws-prof"),
      notify,
      createClient: () => mockClient,
    };

    await dispatchSapLink(parseSapUri("sap://table/MARA?profile=TEST/800")!, ctx);
    expect(
      calls.some(
        (c) =>
          c.method === "sap.view.openTable" &&
          (c.params as { profileId?: string }).profileId === "prof-test",
      ),
    ).toBe(true);
    const profTableView =
      useSapStore.getState().byWorkspaceId["ws-prof"]?.openViews["table:MARA@prof-test"];
    expect(profTableView?.kind === "table" ? profTableView.document.profileId : null).toBe(
      "prof-test",
    );
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:table:MARA@prof-test",
    );

    await dispatchSapLink(parseSapUri("sap://search/ZSD_*?profile=TEST")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-prof"]?.repositoryState.readProfileId).toBe(
      "prof-test",
    );

    await dispatchSapLink(parseSapUri("sap://table/MARA?profile=NONEXISTENT")!, ctx);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: expect.stringContaining("NONEXISTENT"),
      }),
    );

    const unavailableNotify = vi.fn();
    await dispatchSapLink(parseSapUri("sap://table/MARA")!, {
      ...ctx,
      readConnection: () => null,
      notify: unavailableNotify,
    });
    expect(unavailableNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: "Подключение к серверу SAP ADE недоступно.",
      }),
    );
  });

  it("dispatches ?env=TEST and ?env=PRD/PROD overrides and normalized ABAP include links cleanly", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.attachmentOptions") {
          return [
            {
              id: "prof-dev",
              label: "ERP DEV",
              system: "DEV",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-test",
              label: "ERP TEST",
              system: "TEST",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-prd",
              label: "ERP PROD",
              system: "PROD",
              client: "100",
              verification: "verified",
            },
          ];
        }
        if (method === "sap.view.openTable") {
          const req = params as { name: string; profileId?: string };
          return {
            viewId: "",
            document: {
              tableName: req.name,
              kind: "table",
              ...(req.profileId ? { profileId: req.profileId } : {}),
            },
          };
        }
        if (method === "sap.classOverview") {
          const req = params as { name: string };
          return { name: req.name, methods: [] };
        }
        return {};
      }) as unknown as SapApiClient["request"],
    };

    const notify = vi.fn();
    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-env",
      readWorkspaceId: vi.fn(async () => "ws-env"),
      notify,
      createClient: () => mockClient,
    };

    await dispatchSapLink(parseSapUri("sap://table/ZTAB_SAMPLE?env=TEST")!, ctx);
    expect(calls).toContainEqual({
      method: "sap.view.openTable",
      params: {
        workspaceId: "ws-env",
        name: "ZTAB_SAMPLE",
        mode: "data",
        profileId: "prof-test",
        maxRows: 100,
      },
    });

    await dispatchSapLink(
      parseSapUri("sap://object/PROG/ZCL_FOO=======================CM003?env=PRD")!,
      ctx,
    );
    expect(calls).toContainEqual({
      method: "sap.classOverview",
      params: {
        workspaceId: "ws-env",
        name: "ZCL_FOO",
        profileId: "prof-prd",
      },
    });
    expect(
      useSapStore.getState().byWorkspaceId["ws-env"]?.openViews["class:CLAS:ZCL_FOO@prof-prd"],
    ).toBeDefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("falls back to bound workspace profile when ?env= is ambiguous within the same contour, keeps errors for other contours, and preserves exact ?profile= overrides", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.attachmentOptions") {
          return [
            {
              id: "prof-dev-a",
              label: "ERP DEV A",
              system: "DEV",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-dev-b",
              label: "ERP DEV B",
              system: "DEV",
              client: "200",
              verification: "verified",
            },
            {
              id: "prof-test-a",
              label: "ERP TEST A",
              system: "TEST",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-test-b",
              label: "ERP TEST B",
              system: "TEST",
              client: "200",
              verification: "verified",
            },
          ];
        }
        if (method === "sap.view.openTable") {
          const req = params as { name: string; profileId?: string };
          return {
            viewId: "view-mara-1",
            document: {
              tableName: req.name,
              kind: "table",
              ...(req.profileId ? { profileId: req.profileId } : {}),
            },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as unknown as SapApiClient["request"],
    };

    useSapStore.getState().setActiveWorkspace("ws-ambiguous");
    useSapStore.getState().applyWorkspaceMutation("ws-ambiguous", {
      workspaceId: "ws-ambiguous",
      profile: {
        id: "prof-dev-a",
        label: "ERP DEV A",
        system: "DEV",
        client: "100",
      },
      transports: [],
    });

    const notify = vi.fn();
    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-ambiguous",
      readWorkspaceId: vi.fn(async () => "ws-ambiguous"),
      notify,
      createClient: () => mockClient,
    };

    // 1. Ambiguous ?env=DEV with bound DEV workspace -> opens in bound profile without override.
    await dispatchSapLink(parseSapUri("sap://table/MARA?mode=data&env=DEV")!, ctx);
    expect(notify).not.toHaveBeenCalled();
    expect(calls).toContainEqual({
      method: "sap.view.openTable",
      params: {
        workspaceId: "ws-ambiguous",
        name: "MARA",
        mode: "data",
        maxRows: 100,
      },
    });
    expect(
      useSapStore.getState().byWorkspaceId["ws-ambiguous"]?.openViews["table:MARA"],
    ).toBeDefined();
    expect(useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`]?.activeSurfaceId).toBe(
      "sap-view:table:MARA",
    );

    // 2. Ambiguous ?env=TEST with bound DEV workspace -> still reports profile error and does not open table.
    const openTableCountBeforeTest = calls.filter((c) => c.method === "sap.view.openTable").length;
    await dispatchSapLink(parseSapUri("sap://table/MARA?mode=data&env=TEST")!, ctx);
    expect(calls.filter((c) => c.method === "sap.view.openTable")).toHaveLength(
      openTableCountBeforeTest,
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: "Профиль SAP «TEST» не найден среди проверенных профилей.",
      }),
    );

    // 2b. Missing ?env=PROD (0 matching profiles) with bound DEV workspace -> also reports profile error.
    notify.mockClear();
    await dispatchSapLink(parseSapUri("sap://table/MARA?mode=data&env=PROD")!, ctx);
    expect(calls.filter((c) => c.method === "sap.view.openTable")).toHaveLength(
      openTableCountBeforeTest,
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: "Профиль SAP «PROD» не найден среди проверенных профилей.",
      }),
    );

    // 3. Exact ?profile= override among multiple DEV profiles still selects the target profile.
    notify.mockClear();
    await dispatchSapLink(parseSapUri("sap://table/MARA?mode=data&profile=prof-dev-b")!, ctx);
    expect(notify).not.toHaveBeenCalled();
    expect(calls).toContainEqual({
      method: "sap.view.openTable",
      params: {
        workspaceId: "ws-ambiguous",
        name: "MARA",
        mode: "data",
        profileId: "prof-dev-b",
        maxRows: 100,
      },
    });
    expect(
      useSapStore.getState().byWorkspaceId["ws-ambiguous"]?.openViews["table:MARA@prof-dev-b"],
    ).toBeDefined();
  });

  it("opens diffFallback with object target when sap://diff/... snapshot is stale or unavailable", async () => {
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async () => {
        throw new Error("Снимок сравнения устарел.");
      }) as unknown as SapApiClient["request"],
    };

    const notify = vi.fn();
    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-sap",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-stale-diff",
      readWorkspaceId: vi.fn(async () => "ws-stale-diff"),
      notify,
      createClient: () => mockClient,
    };

    await dispatchSapLink(
      parseSapUri("sap://diff/expired-id?kind=object&type=CLAS&name=ZCL_EXPIRED")!,
      ctx,
    );
    const slice = useSapStore.getState().byWorkspaceId["ws-stale-diff"];
    expect(slice?.activeSurface).toBe("diff");
    expect(slice?.activeDiff).toBeNull();
    expect(slice?.diffFallback).toEqual({
      id: "expired-id",
      message: "Снимок сравнения устарел.",
      target: { type: "CLAS", name: "ZCL_EXPIRED" },
    });
  });

  it("deduplicates repeated sap-view opens, updates payloads, and cleans up useSapStore on tab close", async () => {
    bindSapWorkspaceThread("ws-tabs", threadRef);
    const store = useSapStore.getState();

    store.openInspector("ws-tabs", {
      viewKind: "class",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROC",
      overview: { name: "ZCL_ORDER_PROC", methods: [] },
    });
    store.openTable("ws-tabs", {
      viewKind: "table",
      tableName: "BUT000",
      kind: "table",
      where: "PARTNER = '100'",
      maxRows: 100,
    });
    store.setHistoryTarget("ws-tabs", { type: "CLAS", name: "ZCL_ORDER_PROC" });

    const threadKey = `${envId}:${threadId}`;
    let panel = useRightPanelStore.getState().byThreadKey[threadKey];
    expect(panel?.surfaces).toEqual([
      { id: "sap-view:class:CLAS:ZCL_ORDER_PROC", kind: "sap-view", title: "ZCL_ORDER_PROC" },
      { id: "sap-view:table:BUT000", kind: "sap-view", title: "SE16: BUT000" },
      {
        id: "sap-view:history:CLAS:ZCL_ORDER_PROC",
        kind: "sap-view",
        title: "История: ZCL_ORDER_PROC",
      },
    ]);
    expect(panel?.activeSurfaceId).toBe("sap-view:history:CLAS:ZCL_ORDER_PROC");

    // Re-opening SE16: BUT000 with a new WHERE filter focuses the existing tab and updates store payload
    store.openTable("ws-tabs", {
      viewKind: "table",
      tableName: "BUT000",
      kind: "table",
      where: "BU_GROUP = '0001'",
      maxRows: 50,
    });
    panel = useRightPanelStore.getState().byThreadKey[threadKey];
    expect(panel?.surfaces.filter((s) => s.id === "sap-view:table:BUT000")).toHaveLength(1);
    expect(panel?.surfaces).toHaveLength(3);
    expect(panel?.activeSurfaceId).toBe("sap-view:table:BUT000");
    const but000View = useSapStore.getState().byWorkspaceId["ws-tabs"]?.openViews["table:BUT000"];
    expect(but000View?.kind === "table" ? but000View.document : null).toMatchObject({
      tableName: "BUT000",
      where: "BU_GROUP = '0001'",
      maxRows: 50,
    });

    // Closing one tab via RightPanelStore removes only that view from useSapStore
    useRightPanelStore.getState().closeSurface(threadRef, "sap-view:history:CLAS:ZCL_ORDER_PROC");
    expect(Object.keys(useSapStore.getState().byWorkspaceId["ws-tabs"]?.openViews ?? {})).toEqual([
      "class:CLAS:ZCL_ORDER_PROC",
      "table:BUT000",
    ]);

    // Close Others keeps only the chosen tab in both stores
    useRightPanelStore
      .getState()
      .closeOtherSurfaces(threadRef, "sap-view:class:CLAS:ZCL_ORDER_PROC");
    expect(Object.keys(useSapStore.getState().byWorkspaceId["ws-tabs"]?.openViews ?? {})).toEqual([
      "class:CLAS:ZCL_ORDER_PROC",
    ]);

    // Close All clears remaining sap-view entries from useSapStore
    useRightPanelStore.getState().closeAllSurfaces(threadRef);
    expect(useSapStore.getState().byWorkspaceId["ws-tabs"]?.openViews).toEqual({});
  });

  it("migrates valid persisted sap-view tabs across reload and drops malformed sap-view entries", () => {
    const threadKey = `${envId}:${threadId}`;
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        [threadKey]: {
          isOpen: true,
          activeSurfaceId: "sap-view:class:CLAS:ZCL_ORDER_PROC",
          surfaces: [
            { id: "sap", kind: "sap" },
            { id: "legacy-sap", kind: "sap" },
            {
              id: "sap-view:class:CLAS:ZCL_ORDER_PROC",
              kind: "sap-view",
              title: "ZCL_ORDER_PROC",
            },
            {
              id: "sap-view:table:VBAK@prof-test",
              kind: "sap-view",
              title: "SE16: VBAK",
            },
            {
              id: "wrong-prefix",
              kind: "sap-view",
              title: "Broken",
            },
            {
              id: "sap-view:history:CLAS:ZCL_ORDER_PROC",
              kind: "sap-view",
              title: 123,
            },
          ],
        },
      },
    });

    expect(migrated.byThreadKey[threadKey]?.surfaces).toEqual([
      { id: "sap", kind: "sap" },
      {
        id: "sap-view:class:CLAS:ZCL_ORDER_PROC",
        kind: "sap-view",
        title: "ZCL_ORDER_PROC",
      },
      {
        id: "sap-view:table:VBAK@prof-test",
        kind: "sap-view",
        title: "SE16: VBAK",
      },
    ]);
    expect(migrated.byThreadKey[threadKey]?.activeSurfaceId).toBe(
      "sap-view:class:CLAS:ZCL_ORDER_PROC",
    );
  });

  it("falls back to workspace profile id for sap://pr/<N> when PR is not cached and strips duplicate sap-pr/ prefix", async () => {
    const store = useSapStore.getState();
    store.setActiveWorkspace("ws-pr-link");
    store.applyWorkspaceMutation("ws-pr-link", {
      workspaceId: "ws-pr-link",
      profile: { id: "dev-erp", label: "DEV", system: "S4D", client: "100" },
      transports: [],
    });

    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async () => {
        throw new Error("not found");
      }) as unknown as SapApiClient["request"],
    };

    const openPullRequestSpy = vi.spyOn(useRightPanelStore.getState(), "openPullRequest");
    // Ensure thread shell has a projectId so openPullRequest is called.
    const entities = await import("../state/entities");
    const readThreadShellSpy = vi.spyOn(entities, "readThreadShell").mockReturnValue({
      projectId: ProjectId.make("proj-pr-link"),
    } as never);

    try {
      await dispatchSapLink(parseSapUri("sap://pr/42")!, {
        environmentId: envId,
        threadRef,
        cwd: "/repo/wt-pr-link",
        readConnection: () => connection,
        readActiveWorkspaceId: () => "ws-pr-link",
        readWorkspaceId: vi.fn(async () => "ws-pr-link"),
        notify: vi.fn(),
        createClient: () => mockClient,
      });

      expect(openPullRequestSpy).toHaveBeenCalledWith(
        threadRef,
        expect.objectContaining({
          host: "sap-pr.local",
          repository: "sap-pr/dev-erp",
          number: 42,
          url: "https://sap-pr.local/sap-pr/dev-erp/pull/42",
        }),
      );

      openPullRequestSpy.mockClear();
      await dispatchSapLink(
        { kind: "pr", prNumber: 43, profileId: "sap-pr/dev-erp" },
        {
          environmentId: envId,
          threadRef,
          cwd: "/repo/wt-pr-link",
          readConnection: () => connection,
          readActiveWorkspaceId: () => "ws-pr-link",
          readWorkspaceId: vi.fn(async () => "ws-pr-link"),
          notify: vi.fn(),
          createClient: () => mockClient,
        },
      );

      expect(openPullRequestSpy).toHaveBeenCalledWith(
        threadRef,
        expect.objectContaining({
          repository: "sap-pr/dev-erp",
          number: 43,
          url: "https://sap-pr.local/sap-pr/dev-erp/pull/43",
        }),
      );

      openPullRequestSpy.mockClear();
      await dispatchSapLink(
        { kind: "pr", prNumber: 43, profileId: "sap-pr/dev-erp" },
        {
          environmentId: null,
          threadRef,
          cwd: "/repo/wt-pr-link",
          readConnection: () => connection,
          readActiveWorkspaceId: () => "ws-pr-link",
          readWorkspaceId: vi.fn(async () => "ws-pr-link"),
          notify: vi.fn(),
          createClient: () => mockClient,
        },
      );

      expect(openPullRequestSpy).toHaveBeenCalledWith(
        threadRef,
        expect.objectContaining({
          environmentId: envId,
          repository: "sap-pr/dev-erp",
          number: 43,
        }),
      );
    } finally {
      openPullRequestSpy.mockRestore();
      readThreadShellSpy.mockRestore();
      useSapStore.getState().disposeWorkspace("ws-pr-link");
    }
  });

  it("opens table, where-used, class, fm, and unit panels synchronously (Open-First <16ms) before slow SAP RPCs resolve", async () => {
    const deferredResolvers = new Map<string, (value: unknown) => void>();
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(
        (method: string, params?: Record<string, unknown>) =>
          new Promise((resolve) => {
            const key = `${method}:${String(params?.kind ?? params?.name ?? "")}`;
            deferredResolvers.set(key, resolve);
          }),
      ) as unknown as SapApiClient["request"],
    };

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-open-first",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-open-first",
      readWorkspaceId: vi.fn(async () => "ws-open-first"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    const threadKey = `${envId}:${threadId}`;

    // 1. Table link opens right panel synchronously BEFORE sap.view.openTable resolves.
    const tablePromise = dispatchSapLink(parseSapUri("sap://table/MARA?maxRows=25")!, ctx);
    expect(useRightPanelStore.getState().byThreadKey[threadKey]?.isOpen).toBe(true);
    expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
      "sap-view:table:MARA",
    );
    expect(
      useSapStore.getState().byWorkspaceId["ws-open-first"]?.openViews["table:MARA"],
    ).toBeDefined();

    // Background RPC resolves and hydrates viewId + rows without duplicating the tab.
    deferredResolvers.get("sap.view.openTable:MARA")?.({
      viewId: "view-mara-bg",
      document: {
        tableName: "MARA",
        kind: "table",
        data: { fields: ["MATNR"], rows: [{ MATNR: "0001" }] },
      },
    });
    await tablePromise;
    const maraView = useSapStore.getState().byWorkspaceId["ws-open-first"]?.openViews["table:MARA"];
    expect(maraView?.kind === "table" ? maraView.document.viewId : null).toBe("view-mara-bg");
    expect(
      useRightPanelStore
        .getState()
        .byThreadKey[threadKey]?.surfaces.filter((s) => s.id === "sap-view:table:MARA"),
    ).toHaveLength(1);

    // 2. Where-Used link opens synchronously before sap.view.openInspector resolves.
    const wuPromise = dispatchSapLink(parseSapUri("sap://where-used/CLAS/ZCL_SLOW")!, ctx);
    expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
      "sap-view:whereUsed:CLAS:ZCL_SLOW",
    );
    deferredResolvers.get("sap.view.openInspector:whereUsed")?.({
      viewId: "view-wu-bg",
      document: {
        viewKind: "whereUsed",
        objectType: "CLAS",
        objectName: "ZCL_SLOW",
        whereUsed: { hits: [{ objectType: "PROG", objectName: "ZPROG_1" }] },
      },
    });
    await wuPromise;

    // 3. Class link opens synchronously, and closing the tab before RPC resolves skips stale update.
    const classPromise = dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_CLOSED")!, ctx);
    expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
      "sap-view:class:CLAS:ZCL_CLOSED",
    );
    useRightPanelStore.getState().closeSurface(threadRef, "sap-view:class:CLAS:ZCL_CLOSED");
    expect(
      useSapStore.getState().byWorkspaceId["ws-open-first"]?.openViews["class:CLAS:ZCL_CLOSED"],
    ).toBeUndefined();
    deferredResolvers.get("sap.view.openInspector:class")?.({
      viewId: "view-closed-bg",
      document: {
        viewKind: "class",
        objectType: "CLAS",
        objectName: "ZCL_CLOSED",
        overview: { name: "ZCL_CLOSED", methods: [] },
      },
    });
    await classPromise;
    expect(
      useSapStore.getState().byWorkspaceId["ws-open-first"]?.openViews["class:CLAS:ZCL_CLOSED"],
    ).toBeUndefined();
  });

  it("hydrates side panels directly from complete MCP App card payloads with 0 duplicate SAP RPCs and preserves #283 snippets", async () => {
    const requestSpy = vi.fn(async (method: string) => {
      throw new Error(`Expected 0 SAP RPCs for complete card hydration, got ${method}`);
    });
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: requestSpy as unknown as SapApiClient["request"],
    };

    useSapStore.getState().setActiveWorkspace("ws-hydrate");
    useSapStore.getState().applyWorkspaceMutation("ws-hydrate", {
      workspaceId: "ws-hydrate",
      profile: { id: "prof-dev", label: "ERP DEV", system: "DEV", client: "100" },
      transports: [],
    });

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-hydrate",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-hydrate",
      readWorkspaceId: vi.fn(async () => "ws-hydrate"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    // 1. Complete Where-Used hydration with snippets + bound ?env=DEV -> 0 RPCs
    await dispatchSapLink(parseSapUri("sap://where-used/CLAS/ZCL_ORDER_VALIDATOR?env=DEV")!, ctx, {
      hydration: {
        kind: "where-used",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_VALIDATOR",
        complete: true,
        whereUsed: {
          hits: [
            {
              objectType: "CLAS",
              objectName: "ZCL_ORDER_SERVICE",
              include: "ZCL_ORDER_SERVICE=============CM001",
              evidenceStatus: "verified",
              sourceLineCount: 210,
              snippets: [
                {
                  snippet: "lo_val->check_limit( ).",
                  snippetStartLine: 117,
                  lineNumber: 118,
                },
              ],
            },
          ],
        },
      },
    });

    const wuView =
      useSapStore.getState().byWorkspaceId["ws-hydrate"]?.openViews[
        "whereUsed:CLAS:ZCL_ORDER_VALIDATOR"
      ];
    expect(wuView?.kind).toBe("inspector");
    expect(wuView?.kind === "inspector" ? wuView.document.whereUsed?.hits : null).toEqual([
      {
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        include: "ZCL_ORDER_SERVICE=============CM001",
        evidenceStatus: "verified",
        sourceLineCount: 210,
        snippets: [
          {
            snippet: "lo_val->check_limit( ).",
            snippetStartLine: 117,
            lineNumber: 118,
          },
        ],
      },
    ]);

    // 2. Complete Table hydration -> 0 RPCs
    await dispatchSapLink(parseSapUri("sap://table/T000?mode=data&env=DEV")!, ctx, {
      hydration: {
        kind: "table",
        tableName: "T000",
        complete: true,
        document: {
          tableName: "T000",
          kind: "table",
          mode: "data",
          data: { fields: ["MANDT", "MTEXT"], rows: [{ MANDT: "100", MTEXT: "DEV" }] },
        },
      },
    });
    const tableView = useSapStore.getState().byWorkspaceId["ws-hydrate"]?.openViews["table:T000"];
    expect(tableView?.kind === "table" ? tableView.document.data?.rows : null).toEqual([
      { MANDT: "100", MTEXT: "DEV" },
    ]);

    // 3. Complete ABAP Unit hydration -> 0 RPCs
    await dispatchSapLink(parseSapUri("sap://unit/CLAS/ZCL_ORDER_VALIDATOR")!, ctx, {
      hydration: {
        kind: "unit",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_VALIDATOR",
        complete: true,
        unit: {
          passed: true,
          testsFound: true,
          failureCount: 0,
          tests: [{ name: "test_limit_ok", status: "passed" }],
        },
      },
    });
    const unitView =
      useSapStore.getState().byWorkspaceId["ws-hydrate"]?.openViews[
        "unit:CLAS:ZCL_ORDER_VALIDATOR"
      ];
    expect(unitView?.kind === "inspector" ? unitView.document.unit?.passed : null).toBe(true);

    expect(requestSpy).not.toHaveBeenCalled();
  });

  it("caches loadVerifiedProfiles for 30s TTL, expires after TTL, and supports explicit invalidation", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
      let attachmentOptionsCalls = 0;
      const mockClient: SapApiClient = {
        environmentId: envId,
        getHealth: vi.fn(),
        subscribeEvents: vi.fn(() => () => {}),
        request: vi.fn(async (method: string) => {
          if (method === "sap.attachmentOptions") {
            attachmentOptionsCalls += 1;
            return [
              {
                id: "prof-dev",
                label: "ERP DEV",
                system: "DEV",
                client: "100",
                verification: "verified",
              },
              {
                id: "prof-test",
                label: "ERP TEST",
                system: "TEST",
                client: "200",
                verification: "verified",
              },
            ];
          }
          return {};
        }) as unknown as SapApiClient["request"],
      };

      const ctx = {
        environmentId: envId,
        threadRef,
        cwd: "/repo/wt-cache",
        readConnection: () => connection,
        readActiveWorkspaceId: () => "ws-cache",
        readWorkspaceId: vi.fn(async () => "ws-cache"),
        notify: vi.fn(),
        createClient: () => mockClient,
      };

      // First cross-contour click populates the 30s cache.
      await dispatchSapLink(parseSapUri("sap://search/ZSD_*?env=TEST")!, ctx);
      expect(attachmentOptionsCalls).toBe(1);

      // Second click within 30s hits cache synchronously (0 additional sap.attachmentOptions calls).
      vi.advanceTimersByTime(VERIFIED_PROFILES_CACHE_TTL_MS - 1_000);
      await dispatchSapLink(parseSapUri("sap://search/ZMM_*?env=TEST")!, ctx);
      expect(attachmentOptionsCalls).toBe(1);

      // After 30s TTL expires, next click refreshes profiles.
      vi.advanceTimersByTime(1_000);
      await dispatchSapLink(parseSapUri("sap://search/ZFI_*?env=TEST")!, ctx);
      expect(attachmentOptionsCalls).toBe(2);

      // Explicit invalidation forces an immediate refresh even within TTL.
      invalidateVerifiedProfilesCache({ workspaceId: "ws-cache" });
      await dispatchSapLink(parseSapUri("sap://search/ZCO_*?env=TEST")!, ctx);
      expect(attachmentOptionsCalls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates preloadSapPanelsChunk calls per session", () => {
    const loader = vi.fn(async () => ({}));
    resetSapPanelsPreloadForTests(loader);
    preloadSapPanelsChunk();
    preloadSapPanelsChunk();
    expect(loader).toHaveBeenCalledTimes(1);
    resetSapPanelsPreloadForTests();
  });

  it("parses sap://dataset/<id> URIs and opens sap-view:dataset right-panel tab via Open-First", async () => {
    expect(parseSapUri("sap://dataset/ds_0123456789abcdef")).toEqual({
      kind: "dataset",
      datasetId: "ds_0123456789abcdef",
    });
    expect(
      parseSapUri("sap://dataset/ds_0123456789abcdef?title=MARA%20%E2%86%92%20MARC&env=DEV"),
    ).toEqual({
      kind: "dataset",
      datasetId: "ds_0123456789abcdef",
      title: "MARA → MARC",
      profile: "DEV",
    });
    expect(isSapMarkdownHref("sap://dataset/ds_0123456789abcdef")).toBe(true);
    expect(parseSapUri("sap://dataset/../etc/passwd")).toBeNull();
    expect(parseSapUri("sap://dataset/ab")).toBeNull();

    const envId = EnvironmentId.make("env-dataset-test");
    const threadRef = scopeThreadRef(envId, ThreadId.make("thread-dataset-test"));
    const connection: SapConnectionConfig = {
      environmentId: envId,
      httpBaseUrl: "http://127.0.0.1:43123",
    };
    const requestSpy = vi.fn(async () => ({}));
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(async () => ({ ok: true })) as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
      request: requestSpy as unknown as SapApiClient["request"],
    };

    const ctx = {
      environmentId: envId,
      threadRef,
      cwd: "/repo/wt-dataset",
      readConnection: () => connection,
      readActiveWorkspaceId: () => "ws-dataset",
      readWorkspaceId: vi.fn(async () => "ws-dataset"),
      notify: vi.fn(),
      createClient: () => mockClient,
    };

    const parsed = parseSapUri("sap://dataset/ds_0123456789abcdef?title=MARA%20Preview")!;
    await dispatchSapLink(parsed, ctx);

    // Open-First: opens the right-panel dataset tab with zero blocking SAP RPC calls
    expect(requestSpy).not.toHaveBeenCalled();
    const panelState = useRightPanelStore.getState().byThreadKey[`${envId}:${threadRef.threadId}`];
    expect(panelState?.isOpen).toBe(true);
    expect(panelState?.activeSurfaceId).toBe("sap-view:dataset:ds_0123456789abcdef");
    expect(panelState?.surfaces).toContainEqual({
      id: "sap-view:dataset:ds_0123456789abcdef",
      kind: "sap-view",
      title: "MARA Preview",
    });
  });
});
