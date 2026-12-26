import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapTransportsInspectResult } from "../core/sapRpcTypes";
import { TestSapHostProvider } from "../host/testHost.test-util";
import {
  TransportDetailPane,
  bindTransportToWorktreeAction,
  buildObjectSapUri,
  fetchTransportDetailData,
  formatObjectsCountRu,
  toggleTaskExpanded,
} from "./TransportDetailPane";

const sampleInspect: SapTransportsInspectResult = {
  viewer: "DEVUSER",
  env: "DEV",
  writable: true,
  trkorr: "DEVK900123",
  description: "Pricing update",
  owner: "DEVUSER",
  status: "Modifiable",
  statusCode: "D",
  type: "workbench",
  requestType: "K",
  requestTypeLabel: "Workbench",
  targetSystem: "DEV",
  createdAt: "2026-12-16T08:00:00.000Z",
  changedAt: "2026-12-16T08:00:00.000Z",
  isOwn: true,
  tasks: [
    {
      trkorr: "DEVK900124",
      owner: "DEVUSER",
      status: "Modifiable",
      statusCode: "D",
      description: "Task",
      objectCount: 1,
      isOwn: true,
      objects: [],
    },
  ],
  objects: [
    {
      pgmid: "R3TR",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
      lockFlag: true,
      sapUri: "sap://object/CLAS/ZCL_PRICING",
      taskTrkorr: "DEVK900124",
      description: "Pricing service",
      navigable: true,
    },
  ],
  objectCount: 1,
  objectsTruncated: false,
  route: [
    {
      env: "DEV",
      state: "ok",
      rc: 0,
      importedAt: null,
      system: "DEV",
      available: true,
      capabilityBlocked: false,
    },
  ],
};

describe("TransportDetailPane (STMS Transport Inspector)", () => {
  it("formats Russian object counts, URIs, and task expansion state", () => {
    expect(formatObjectsCountRu(1)).toBe("1 объект");
    expect(formatObjectsCountRu(3)).toBe("3 объекта");
    expect(formatObjectsCountRu(12)).toBe("12 объектов");
    expect(buildObjectSapUri({ objectType: "CLAS", objectName: "ZCL_A" })).toBe(
      "sap://object/CLAS/ZCL_A",
    );
    expect(buildObjectSapUri({ objectType: "TABL", objectName: "MARA" })).toBe("sap://table/MARA");
    expect(toggleTaskExpanded({}, "DEVK900124")).toEqual({ DEVK900124: true });
  });

  it("fetches transport inspect + STMS history and binds transport via sap.bindTransport", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(sampleInspect)
      .mockResolvedValueOnce({ available: true, systems: [] });
    const client = {
      environmentId: "test",
      getHealth: vi.fn(),
      request,
      subscribeEvents: () => () => {},
    } as unknown as SapApiClient;
    const res = await fetchTransportDetailData({
      client,
      workspaceId: "ws-1",
      trkorr: "devk900123",
    });
    expect(res.inspect?.trkorr).toBe("DEVK900123");

    const nav = {
      refreshShellMetrics: vi.fn().mockResolvedValue(undefined),
    } as unknown as SapLaneNavigation;
    request.mockResolvedValueOnce({});
    await bindTransportToWorktreeAction({ client, workspaceId: "ws-1", trkorr: "devk900123", nav });
    expect(request).toHaveBeenLastCalledWith("sap.bindTransport", {
      workspaceId: "ws-1",
      number: "DEVK900123",
    });
    expect(nav.refreshShellMetrics).toHaveBeenCalled();
  });

  it("renders TransportDetailPane with STMS route and expanded task objects", () => {
    const client = {
      environmentId: "test",
      getHealth: vi.fn(),
      request: vi.fn(),
      subscribeEvents: () => () => {},
    } as unknown as SapApiClient;
    const nav = {
      openTable: vi.fn(),
      openObjectDefinition: vi.fn(),
      refreshShellMetrics: vi.fn(),
    } as unknown as SapLaneNavigation;
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <TransportDetailPane
          client={client}
          initialExpandedTasks={{ DEVK900124: true }}
          initialInspect={sampleInspect}
          nav={nav}
          trkorr="DEVK900123"
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(html).toContain('data-slot="sap-transport-detail-pane"');
    expect(html).toContain("DEVK900123");
    expect(html).toContain("ZCL_PRICING");
    expect(html).toContain('data-slot="sap-stms-route-badges"');
  });
});
