import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckResult,
  SapTransportDetails,
  SapTransportImportHistoryResult,
  SapTransportsInspectResult,
} from "../core/sapRpcTypes";
import { createSapStore } from "../core/sapStore";
import {
  describeTransportView,
  parseSapViewKey,
  restoreSapViewFromDescriptor,
} from "../core/sapViews";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import {
  TransportDetailPane,
  bindTransportToWorktreeAction,
  buildObjectSapUri,
  fetchTransportDetailData,
  formatObjectsCountRu,
  openTransportDetailObject,
  runTransportAtcAction,
  toggleTaskExpanded,
} from "./TransportDetailPane";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const THICK_LEFT_BORDER_RE = /border-l-[234]|border-left-width/;

const SAMPLE_WORKSPACE: Workspace = {
  workspaceId: "ws-cts-1",
  profile: { id: "dev-main", system: "DEV", client: "100", label: "DEV" },
  transports: ["DEVK904800"],
};

const SAMPLE_INSPECT: SapTransportsInspectResult = {
  viewer: "DEVUSER",
  env: "DEV",
  writable: true,
  trkorr: "DEVK904812",
  description: "Расчёт скидок и валидация заказов",
  owner: "DEVUSER",
  status: "Modifiable",
  statusCode: "D",
  type: "workbench",
  requestType: "K",
  requestTypeLabel: "Workbench",
  targetSystem: "TEST",
  createdAt: "2026-12-10T08:00:00Z",
  changedAt: "2026-12-12T10:30:00Z",
  isOwn: true,
  tasks: [
    {
      trkorr: "DEVK904813",
      owner: "DEVUSER",
      status: "Modifiable",
      statusCode: "D",
      description: "Разработка",
      isOwn: true,
      objectCount: 3,
      objects: [
        {
          pgmid: "R3TR",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          lockFlag: true,
          sapUri: "sap://object/CLAS/ZCL_ORDER_PROCESSOR",
          taskTrkorr: "DEVK904813",
          description: "Обработчик заказов",
          navigable: true,
        },
        {
          pgmid: "R3TR",
          objectType: "TABL",
          objectName: "ZTAKT_ORD_HDR",
          lockFlag: false,
          sapUri: "sap://table/ZTAKT_ORD_HDR",
          taskTrkorr: "DEVK904813",
          description: "Заголовки заказов",
          navigable: true,
        },
        {
          pgmid: "R3TR",
          objectType: "DEVC",
          objectName: "ZTAKT_ORDERS",
          lockFlag: false,
          sapUri: "sap://object/DEVC/ZTAKT_ORDERS",
          taskTrkorr: "DEVK904813",
          description: "Пакет заказов",
          navigable: true,
        },
      ],
    },
    {
      trkorr: "DEVK904814",
      owner: "TEAMDEV",
      status: "Released",
      statusCode: "R",
      description: "Тесты",
      isOwn: false,
      objectCount: 2,
      objects: [
        {
          pgmid: "R3TR",
          objectType: "STRU",
          objectName: "ZTAKT_ORD_ITEM_S",
          lockFlag: false,
          sapUri: "",
          taskTrkorr: "DEVK904814",
          description: "Структура позиции",
          navigable: true,
        },
        {
          pgmid: "R3TR",
          objectType: "PROG",
          objectName: "ZTAKT_ORD_CHECK",
          lockFlag: false,
          sapUri: "",
          taskTrkorr: "DEVK904814",
          description: "Отчёт проверки",
          navigable: true,
        },
      ],
    },
  ],
  objects: [
    {
      pgmid: "R3TR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      lockFlag: true,
      sapUri: "sap://object/CLAS/ZCL_ORDER_PROCESSOR",
      taskTrkorr: "DEVK904813",
      description: "Обработчик заказов",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "TABL",
      objectName: "ZTAKT_ORD_HDR",
      lockFlag: false,
      sapUri: "sap://table/ZTAKT_ORD_HDR",
      taskTrkorr: "DEVK904813",
      description: "Заголовки заказов",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "DEVC",
      objectName: "ZTAKT_ORDERS",
      lockFlag: false,
      sapUri: "sap://object/DEVC/ZTAKT_ORDERS",
      taskTrkorr: "DEVK904813",
      description: "Пакет заказов",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "STRU",
      objectName: "ZTAKT_ORD_ITEM_S",
      lockFlag: false,
      sapUri: "",
      taskTrkorr: "DEVK904814",
      description: "Структура позиции",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "PROG",
      objectName: "ZTAKT_ORD_CHECK",
      lockFlag: false,
      sapUri: "",
      taskTrkorr: "DEVK904814",
      description: "Отчёт проверки",
      navigable: true,
    },
  ],
  objectCount: 5,
  objectsTruncated: false,
  route: [
    {
      env: "DEV",
      state: "ok",
      rc: 0,
      importedAt: "2026-12-11T09:00:00Z",
      system: "D01",
      available: true,
      capabilityBlocked: false,
    },
    {
      env: "TEST",
      state: "warning",
      rc: 4,
      importedAt: "2026-12-12T10:15:00Z",
      system: "T01",
      available: true,
      capabilityBlocked: false,
    },
    {
      env: "PRD",
      state: "pending",
      rc: null,
      importedAt: null,
      system: "P01",
      available: false,
      capabilityBlocked: false,
    },
  ],
};

function stubNav(overrides: Partial<SapLaneNavigation> = {}): SapLaneNavigation {
  return {
    openDiff: vi.fn(),
    openInspector: vi.fn(),
    openTable: vi.fn(),
    openHistory: vi.fn(),
    openAtc: vi.fn(),
    openTransport: vi.fn(),
    closeSapView: vi.fn(),
    openObjectDefinition: vi.fn(),
    openWorktreeTab: vi.fn(),
    openOperations: vi.fn(),
    openRepository: vi.fn(),
    openLocalFile: vi.fn(),
    openSettings: vi.fn(),
    insertChatReference: vi.fn(),
    dispatchAgentAction: vi.fn(async () => ({ status: "sent" as const, text: "ok" })),
    notify: vi.fn(),
    requestMaximize: vi.fn(),
    refreshShellMetrics: vi.fn(async () => {}),
    ...overrides,
  };
}

function stubClient(
  handler?: (method: string, params: unknown, options?: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test-env",
    getHealth: vi.fn(async () => {
      throw new Error("unused");
    }),
    request: vi.fn((method: string, params: unknown, options?: unknown) =>
      handler
        ? handler(method, params, options)
        : Promise.reject(new Error(`Unexpected: ${method}`)),
    ) as unknown as SapApiClient["request"],
    subscribeEvents: vi.fn(() => () => {}),
  };
}

describe("TransportDetailPane & transport view routing (#60)", () => {
  it("renders metadata, pure DEV/TEST/PRD STMS pills (no RC digits, no clients, no QAS), Modifiable/Released badges, and zero thick left borders", () => {
    const html = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialInspect={SAMPLE_INSPECT}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );

    expect(html).toContain('data-slot="sap-transport-detail-pane"');
    expect(html).toContain("CTS");
    expect(html).toContain("DEVK904812");
    expect(html).toContain("Modifiable");
    expect(html).toContain("Расчёт скидок и валидация заказов");
    expect(html).toContain("DEVUSER");
    expect(html).toContain("Workbench · 5 объектов");
    expect(html).toContain("Обновить STMS");
    expect(html).toContain("Запустить ATC");
    expect(html).toContain("Привязать к треду");

    // Pure STMS route pills: DEV -> TEST -> PRD, no RC digits, no clients, no QAS
    const pills = [
      ...html.matchAll(
        /data-slot="sap-stms-route-pill"[^>]*>.*?<span class="sap-cap-trim">([^<]*)<\/span><\/span>/g,
      ),
    ].map((match) => match[1]?.trim());
    expect(pills).toEqual(["DEV", "TEST", "PRD"]);
    for (const label of pills) {
      expect(label).not.toMatch(/[048]/);
      expect(label).not.toContain("100");
      expect(label).not.toContain("QAS");
    }
    expect(html).not.toContain("QAS");
    expect(html).not.toMatch(THICK_LEFT_BORDER_RE);

    // Released status + already bound state
    const releasedHtml = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialInspect={{ ...SAMPLE_INSPECT, status: "Released", statusCode: "R" }}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={{ ...SAMPLE_WORKSPACE, transports: ["DEVK904812"] }}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );
    expect(releasedHtml).toContain("Released");
    expect(releasedHtml).toContain("Привязан к треду");
    expect(releasedHtml).toMatch(/data-slot="sap-cts-detail-bind"[^>]*disabled/);
  });

  it("renders task tree with default expansion, SM12 lock badge, sap:// chips, and supports expand/collapse toggling", () => {
    const html = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialInspect={SAMPLE_INSPECT}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );

    // First task expanded, second task collapsed
    expect(html).toContain('data-task-trkorr="DEVK904813"');
    expect(html).toContain("3 объекта");
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
    expect(html).toContain("ZTAKT_ORD_HDR");
    expect(html).toContain("ZTAKT_ORDERS");
    expect(html).toContain('data-slot="sap-cts-detail-sm12-badge"');
    expect(html).toContain("SM12");
    expect(html).toContain('data-sap-uri="sap://object/CLAS/ZCL_ORDER_PROCESSOR"');
    expect(html).toContain('data-sap-uri="sap://table/ZTAKT_ORD_HDR"');
    expect(html).toContain('data-sap-uri="sap://object/DEVC/ZTAKT_ORDERS"');
    expect(html).toContain('data-task-trkorr="DEVK904814"');
    expect(html).toContain("Свёрнуто");
    expect(html).not.toContain("ZTAKT_ORD_ITEM_S");

    // Toggle second task open and first task closed
    const toggled = toggleTaskExpanded(
      toggleTaskExpanded({ DEVK904813: true }, "DEVK904813"),
      "DEVK904814",
    );
    expect(toggled).toEqual({ DEVK904813: false, DEVK904814: true });

    const toggledHtml = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialExpandedTasks={toggled}
        initialInspect={SAMPLE_INSPECT}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );
    expect(toggledHtml).toContain("ZTAKT_ORD_ITEM_S");
    expect(toggledHtml).toContain("ZTAKT_ORD_CHECK");
    expect(toggledHtml).toContain('data-sap-uri="sap://object/STRU/ZTAKT_ORD_ITEM_S"');
    expect(toggledHtml).not.toContain("ZCL_ORDER_PROCESSOR");
  });

  it("renders unassigned objects group when request has objects without matching tasks", () => {
    const html = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialInspect={{
          ...SAMPLE_INSPECT,
          tasks: [],
          objects: [SAMPLE_INSPECT.objects[0]!],
          objectCount: 1,
        }}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );
    expect(html).toContain('data-slot="sap-cts-detail-unassigned-group"');
    expect(html).toContain("Объекты запроса");
    expect(html).toContain("1 объект");
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
  });

  it("renders SapCardProgressOverlay over card body while an action is in progress", () => {
    const html = renderToStaticMarkup(
      <TransportDetailPane
        client={stubClient()}
        initialActionOverlay={{
          title: "Запускаем ATC…",
          subtitle: "DEVK904812",
          monoSubtitle: true,
          status: "Выполняем проверку ATC по запросу в SAP…",
        }}
        initialInspect={SAMPLE_INSPECT}
        nav={stubNav()}
        trkorr="DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId={SAMPLE_WORKSPACE.workspaceId}
      />,
    );
    expect(html).toContain('data-slot="sap-card-progress-overlay"');
    expect(html).toContain("Запускаем ATC…");
    expect(html).toContain("Выполняем проверку ATC по запросу в SAP…");
  });

  it("opens CLAS, TABL (SE16), STRU (DDIC), and DEVC objects via launchers and nav", async () => {
    const nav = stubNav();
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = stubClient(async (method, params) => {
      calls.push({ method, params });
      if (method === "sap.openLocal") {
        return { path: "src/zcl_order_processor.clas.abap" };
      }
      if (method === "sap.view.openTable") {
        return {
          viewId: "tbl-1",
          document: { tableName: (params as { name: string }).name },
        };
      }
      throw new Error(`Unexpected: ${method}`);
    });

    await openTransportDetailObject({
      client,
      nav,
      workspaceId: "ws-cts-1",
      obj: { objectType: "CLAS", objectName: "ZCL_ORDER_PROCESSOR" },
    });
    expect(nav.openLocalFile).toHaveBeenCalledWith("src/zcl_order_processor.clas.abap");

    await openTransportDetailObject({
      client,
      nav,
      workspaceId: "ws-cts-1",
      obj: { objectType: "TABL", objectName: "ZTAKT_ORD_HDR" },
    });
    expect(
      calls.some(
        (c) => c.method === "sap.view.openTable" && (c.params as { mode?: string }).mode === "data",
      ),
    ).toBe(true);
    expect(nav.openTable).toHaveBeenCalled();

    await openTransportDetailObject({
      client,
      nav,
      workspaceId: "ws-cts-1",
      obj: { objectType: "STRU", objectName: "ZTAKT_ORD_ITEM_S" },
    });
    expect(
      calls.some(
        (c) =>
          c.method === "sap.view.openTable" && (c.params as { mode?: string }).mode === "struct",
      ),
    ).toBe(true);

    await openTransportDetailObject({
      client,
      nav,
      workspaceId: "ws-cts-1",
      obj: { objectType: "DEVC", objectName: "ZTAKT_ORDERS" },
    });
    expect(nav.openObjectDefinition).toHaveBeenCalledWith({
      type: "DEVC",
      name: "ZTAKT_ORDERS",
    });
  });

  it("executes all 3 quick actions: Refresh STMS (with fallback), Run ATC, and Bind to worktree", async () => {
    // 1. Refresh STMS via sap.transports.inspect with refresh: true
    const inspectClient = stubClient(async (method, params) => {
      expect(method).toBe("sap.transports.inspect");
      expect(params).toEqual({
        workspaceId: "ws-cts-1",
        trkorr: "DEVK904812",
        refresh: true,
      });
      return SAMPLE_INSPECT;
    });
    const refreshed = await fetchTransportDetailData({
      client: inspectClient,
      workspaceId: "ws-cts-1",
      trkorr: "DEVK904812",
      refresh: true,
    });
    expect(refreshed.inspectData?.trkorr).toBe("DEVK904812");

    // 1b. Refresh STMS fallback when sap.transports.inspect returns not_found
    const fallbackClient = stubClient(async (method, params) => {
      if (method === "sap.transports.inspect") {
        throw new SapRpcError({
          code: "not_found",
          message: "unknown sap ade rpc method",
          httpStatus: 404,
          deterministicRejection: true,
        });
      }
      if (method === "sap.transport") {
        expect(params).toEqual({
          workspaceId: "ws-cts-1",
          number: "DEVK904812",
          allowUnbound: true,
          refresh: true,
        });
        return {
          number: "DEVK904812",
          text: "Fallback transport",
          status: "D",
          objects: [],
          offset: 0,
          total: 0,
          pageSize: 30,
        } satisfies SapTransportDetails;
      }
      if (method === "sap.transport.importHistory") {
        expect(params).toEqual({
          workspaceId: "ws-cts-1",
          transport: "DEVK904812",
          refresh: true,
        });
        return {
          transport: "DEVK904812",
          available: true,
          cachedAt: "2026-12-12T10:30:00Z",
          error: null,
          systems: [],
        } satisfies SapTransportImportHistoryResult;
      }
      throw new Error(`Unexpected: ${method}`);
    });
    const fallbackResult = await fetchTransportDetailData({
      client: fallbackClient,
      workspaceId: "ws-cts-1",
      trkorr: "DEVK904812",
      refresh: true,
    });
    expect(fallbackResult.inspectData).toBeNull();
    expect(fallbackResult.fallbackDetails?.number).toBe("DEVK904812");
    expect(fallbackResult.fallbackImportHistory?.available).toBe(true);

    // 2. Run ATC -> calls sap.atc.check and opens AtcChecksPane via nav.openAtc
    const nav = stubNav();
    const atcResult: SapAtcCheckResult = {
      summary: { p1: 1, p2: 0, p3: 0, total: 1 },
      variant: "DEFAULT",
      scope: { kind: "transport", trkorr: "DEVK904812" },
      env: "DEV",
      findings: [],
    };
    const atcClient = stubClient(async (method, params) => {
      expect(method).toBe("sap.atc.check");
      expect(params).toEqual({ workspaceId: "ws-cts-1", trkorr: "DEVK904812" });
      return atcResult;
    });
    await runTransportAtcAction({
      client: atcClient,
      nav,
      workspaceId: "ws-cts-1",
      trkorr: "DEVK904812",
    });
    expect(nav.openAtc).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKind: "transport",
        trkorr: "DEVK904812",
        autoRun: false,
        initialResult: expect.objectContaining({ variant: "DEFAULT" }),
      }),
    );

    // 3. Bind to worktree -> calls sap.bindTransport, refreshShellMetrics, transport_bound event, notify
    const bindClient = stubClient(async (method, params) => {
      expect(method).toBe("sap.bindTransport");
      expect(params).toEqual({ workspaceId: "ws-cts-1", number: "DEVK904812" });
      return { number: "DEVK904812" };
    });
    await bindTransportToWorktreeAction({
      client: bindClient,
      nav,
      workspaceId: "ws-cts-1",
      workspace: SAMPLE_WORKSPACE,
      trkorr: "DEVK904812",
      description: SAMPLE_INSPECT.description,
    });
    expect(nav.refreshShellMetrics).toHaveBeenCalled();
    expect(nav.dispatchAgentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "transport_bound",
        transport: "DEVK904812",
      }),
    );
    expect(nav.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "success",
      }),
    );
  });

  it("describes, parses, restores, stores, and renders transport views via SapViewSurfacePane", async () => {
    const desc = describeTransportView({ trkorr: "devk904812", profileId: "dev-main" });
    expect(desc).toEqual({
      kind: "transport",
      viewKey: "transport:DEVK904812@dev-main",
      title: "CTS DEVK904812",
      trkorr: "DEVK904812",
      profileId: "dev-main",
    });

    expect(parseSapViewKey("transport:DEVK904812")).toEqual({
      kind: "transport",
      viewKey: "transport:DEVK904812",
      title: "CTS DEVK904812",
      trkorr: "DEVK904812",
    });
    expect(parseSapViewKey("transport:DEVK904812@dev-main")).toEqual(desc);

    const restored = await restoreSapViewFromDescriptor(stubClient(), "ws-cts-1", desc!);
    expect(restored).toEqual({
      kind: "transport",
      trkorr: "DEVK904812",
      profileId: "dev-main",
    });

    const store = createSapStore();
    const opened = store.getState().openTransport("ws-cts-1", {
      trkorr: "DEVK904812",
      initialInspect: SAMPLE_INSPECT,
    });
    expect(opened?.kind).toBe("transport");
    expect(opened?.viewKey).toBe("transport:DEVK904812");
    expect(opened?.title).toBe("CTS DEVK904812");

    const surfaceHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        view={opened}
        viewKey="transport:DEVK904812"
        workspace={SAMPLE_WORKSPACE}
        workspaceId="ws-cts-1"
      />,
    );
    expect(surfaceHtml).toContain('data-slot="sap-transport-detail-pane"');
    expect(surfaceHtml).toContain("DEVK904812");
    expect(surfaceHtml).toContain("Расчёт скидок и валидация заказов");

    expect(formatObjectsCountRu(1)).toBe("1 объект");
    expect(formatObjectsCountRu(3)).toBe("3 объекта");
    expect(formatObjectsCountRu(5)).toBe("5 объектов");
    expect(formatObjectsCountRu(11)).toBe("11 объектов");
    expect(formatObjectsCountRu(21)).toBe("21 объект");

    expect(buildObjectSapUri({ objectType: "TABL", objectName: "VBAK", sapUri: "" })).toBe(
      "sap://table/VBAK",
    );
    expect(buildObjectSapUri({ objectType: "FUNC", objectName: "Z_CALC", sapUri: "" })).toBe(
      "sap://fm/Z_CALC",
    );
    expect(buildObjectSapUri({ objectType: "CLAS", objectName: "ZCL_X", sapUri: "" })).toBe(
      "sap://object/CLAS/ZCL_X",
    );
    expect(
      buildObjectSapUri({
        objectType: "PROG",
        objectName: "ZCL_FOO=======================CP",
        sapUri: "",
      }),
    ).toBe("sap://object/CLAS/ZCL_FOO");
    expect(
      buildObjectSapUri({
        objectType: "INCL",
        objectName: "ZCL_FOO=====003",
        sapUri: "",
      }),
    ).toBe("sap://object/CLAS/ZCL_FOO");
  });
});
