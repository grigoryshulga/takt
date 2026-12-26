import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapTransportsInspectResult } from "../core/sapRpcTypes";
import { TransportInspectorCard, buildInspectorTaskViews } from "./TransportInspectorCard";
import {
  TransportStmsRouteBadges,
  buildCanonicalStmsRoute,
  normalizeStmsDisplayEnv,
} from "./TransportStmsBadge";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const noop = () => {};

const SAMPLE_INSPECT: SapTransportsInspectResult = {
  viewer: "DEVUSER",
  env: "DEV",
  writable: true,
  trkorr: "E01K900142",
  description: "LT-4821 · Order pricing tiers & discount engine",
  owner: "DEVUSER",
  status: "Modifiable",
  statusCode: "D",
  type: "workbench",
  requestType: "K",
  requestTypeLabel: "Workbench",
  targetSystem: "TEST",
  createdAt: "2026-10-10T08:00:00Z",
  changedAt: "2026-10-12T10:30:00Z",
  isOwn: true,
  tasks: [
    {
      trkorr: "E01K900143",
      owner: "DEVUSER",
      status: "Modifiable",
      statusCode: "D",
      description: "Main implementation",
      isOwn: true,
      objectCount: 3,
      objects: [
        {
          pgmid: "R3TR",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_SERVICE",
          lockFlag: true,
          sapUri: "/sap/bc/adt/oo/classes/zcl_order_service",
          taskTrkorr: "E01K900143",
          description: "Order pricing service",
          navigable: true,
        },
        {
          pgmid: "R3TR",
          objectType: "INTF",
          objectName: "ZIF_PRICING_ENGINE",
          lockFlag: false,
          sapUri: "/sap/bc/adt/oo/interfaces/zif_pricing_engine",
          taskTrkorr: "E01K900143",
          description: "Pricing interface",
          navigable: true,
        },
        {
          pgmid: "R3TR",
          objectType: "TABL",
          objectName: "ZORDER_PRICING",
          lockFlag: false,
          sapUri: "/sap/bc/adt/ddic/tables/zorder_pricing",
          taskTrkorr: "E01K900143",
          description: "Pricing tiers table",
          navigable: true,
        },
      ],
    },
    {
      trkorr: "E01K900144",
      owner: "TEAMDEV",
      status: "Released",
      statusCode: "R",
      description: "Structure changes",
      isOwn: false,
      objectCount: 1,
      objects: [
        {
          pgmid: "R3TR",
          objectType: "STRU",
          objectName: "ZTASK_DOCUMENT_ITEM_S",
          lockFlag: false,
          sapUri: "/sap/bc/adt/ddic/structures/ztask_document_item_s",
          taskTrkorr: "E01K900144",
          description: "Document item structure",
          navigable: true,
        },
      ],
    },
  ],
  objects: [
    {
      pgmid: "R3TR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      lockFlag: true,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service",
      taskTrkorr: "E01K900143",
      description: "Order pricing service",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "INTF",
      objectName: "ZIF_PRICING_ENGINE",
      lockFlag: false,
      sapUri: "/sap/bc/adt/oo/interfaces/zif_pricing_engine",
      taskTrkorr: "E01K900143",
      description: "Pricing interface",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "TABL",
      objectName: "ZORDER_PRICING",
      lockFlag: false,
      sapUri: "/sap/bc/adt/ddic/tables/zorder_pricing",
      taskTrkorr: "E01K900143",
      description: "Pricing tiers table",
      navigable: true,
    },
    {
      pgmid: "R3TR",
      objectType: "STRU",
      objectName: "ZTASK_DOCUMENT_ITEM_S",
      lockFlag: false,
      sapUri: "/sap/bc/adt/ddic/structures/ztask_document_item_s",
      taskTrkorr: "E01K900144",
      description: "Document item structure",
      navigable: true,
    },
  ],
  objectCount: 4,
  objectsTruncated: false,
  route: [
    {
      env: "DEV",
      state: "ok",
      rc: 0,
      importedAt: "2026-10-11T09:00:00Z",
      system: "E01",
      available: true,
      capabilityBlocked: false,
    },
    {
      env: "TEST",
      state: "warning",
      rc: 4,
      importedAt: "2026-10-12T10:15:00Z",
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
      capabilityBlocked: true,
      note: "STMS в PROD отключён в профиле",
    },
  ],
};

describe("Canonical STMS route badges and TransportInspectorCard (#48)", () => {
  it("builds canonical DEV -> TEST -> PRD route with color-only pills and zero RC digits or QAS in labels", () => {
    expect(normalizeStmsDisplayEnv("QAS")).toBe("TEST");
    expect(normalizeStmsDisplayEnv("PRD")).toBe("PRD");
    expect(normalizeStmsDisplayEnv("PROD")).toBe("PRD");
    expect(normalizeStmsDisplayEnv("DEV")).toBe("DEV");

    const badges = buildCanonicalStmsRoute({
      route: [
        ...SAMPLE_INSPECT.route,
        {
          env: "DEV_DATA",
          state: "ok",
          rc: 0,
          importedAt: "2026-12-25T10:00:00Z",
          system: "E01",
          available: true,
          capabilityBlocked: false,
        },
      ],
    });
    expect(badges.map((b) => b.label)).toEqual(["DEV", "TEST", "PRD"]);
    expect(badges.map((b) => b.tone)).toEqual(["ok", "warning", "pending"]);
    expect(badges[0]?.tooltip).toContain("RC 0");
    expect(badges[1]?.tooltip).toContain("RC 4");
    expect(badges[2]?.tooltip).toContain("STMS в PROD отключён в профиле");

    const html = renderToStaticMarkup(<TransportStmsRouteBadges route={SAMPLE_INSPECT.route} />);
    expect(html).toContain(">DEV<");
    expect(html).toContain(">TEST<");
    expect(html).toContain(">PRD<");
    expect(html).not.toContain("DEV-D");
    expect(html).not.toContain("DEV_DATA");
    // Hard invariants: zero QAS, zero numeric RC digits inside pill text
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("RC=");
    expect(html).not.toMatch(/data-slot="sap-stms-route-pill"[^>]*>[^<]*[048]/);
  });

  it("renders expanded TransportInspectorCard with task tree, unified object rows, SE16/DDIC labels, diff stats, and ATC CTA", () => {
    const tasks = buildInspectorTaskViews({ inspectData: SAMPLE_INSPECT, objects: [] });
    expect(tasks).toHaveLength(2);
    expect(tasks[0]?.statusLabel).toBe("Открыта");
    expect(tasks[1]?.statusLabel).toBe("Деблокирована");

    const html = renderToStaticMarkup(
      <TransportInspectorCard
        bound
        diffStatsByObject={{
          "CLAS ZCL_ORDER_SERVICE": { added: 30, deleted: 22 },
          "INTF ZIF_PRICING_ENGINE": { added: 12, deleted: 4 },
        }}
        expanded
        inspectData={SAMPLE_INSPECT}
        onCompareTest={noop}
        onOpenObject={noop}
        onRunAtc={noop}
        onToggleExpand={noop}
        trkorr="E01K900142"
      />,
    );

    expect(html).toContain("E01K900142");
    expect(html).toContain("Открыт");
    expect(html).toContain("Проверить ATC");
    expect(html).toContain("Сравнить с TEST");
    expect(html).toContain("Задачи · 2");
    expect(html).toContain("Клик фильтрует объекты");
    expect(html).toContain("E01K900143");
    expect(html).toContain("E01K900144");
    expect(html).toContain("TEAMDEV");
    expect(html).toContain("Объекты запроса · 4");
    expect(html).toContain("Все задачи");
    expect(html).toContain("ZCL_ORDER_SERVICE");
    expect(html).toContain("+30");
    expect(html).toContain("-22");
    expect(html).toContain("ZORDER_PRICING");
    expect(html).toContain(">SE16<");
    expect(html).toContain("ZTASK_DOCUMENT_ITEM_S");
    expect(html).toContain(">DDIC<");
    expect(html).toContain('data-slot="sap-cts-object-lock"');
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toContain("QAS");
  });

  it("renders collapsed foreign transport card with Чужой · TEAMDEV, canonical STMS route, and compact ATC trigger", () => {
    const html = renderToStaticMarkup(
      <TransportInspectorCard
        bound={false}
        description="LT-4812 · Invoice tax rounding fix"
        expanded={false}
        isOwn={false}
        objectCountHint={3}
        onOpenObject={noop}
        onRunAtc={noop}
        onToggleExpand={noop}
        owner="TEAMDEV"
        route={SAMPLE_INSPECT.route}
        status="D"
        trkorr="E01K900189"
      />,
    );

    expect(html).toContain("E01K900189");
    expect(html).toContain("Чужой · TEAMDEV");
    expect(html).toContain("LT-4812 · Invoice tax rounding fix · 3 об.");
    expect(html).toContain('data-slot="sap-cts-collapsed-atc"');
    expect(html).toContain(">DEV<");
    expect(html).toContain(">TEST<");
    expect(html).toContain(">PRD<");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("deduplicates typeless and duplicate E071 object rows keeping the enriched CLAS row", () => {
    const inspectWithDuplicates: SapTransportsInspectResult = {
      ...SAMPLE_INSPECT,
      trkorr: "D01K900100",
      objectCount: 1,
      tasks: [
        {
          trkorr: "D01K900101",
          owner: "DEVUSER",
          status: "Modifiable",
          statusCode: "D",
          description: "Main task",
          isOwn: true,
          objectCount: 1,
          objects: [],
        },
      ],
      objects: [
        {
          pgmid: "R3TR",
          objectType: "-",
          objectName: "ZCL_DEMO_ORDER",
          lockFlag: false,
          sapUri: "",
          taskTrkorr: "",
          description: "",
          navigable: false,
        },
        {
          pgmid: "R3TR",
          objectType: "CLAS",
          objectName: "ZCL_DEMO_ORDER",
          lockFlag: true,
          sapUri: "sap://object/CLAS/ZCL_DEMO_ORDER",
          taskTrkorr: "D01K900101",
          description: "Demo order class",
          navigable: true,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <TransportInspectorCard
        bound
        expanded
        inspectData={inspectWithDuplicates}
        onOpenObject={noop}
        onRunAtc={noop}
        onToggleExpand={noop}
        trkorr="D01K900100"
      />,
    );

    expect(html).toContain("Объекты запроса · 1");
    expect(html.match(/data-slot="transport-object-row"/gu)).toHaveLength(1);
    expect(html).toContain('data-object-type="CLAS"');
    expect(html).toContain("ZCL_DEMO_ORDER");
    expect(html).not.toContain('data-object-type="-"');
  });
});
