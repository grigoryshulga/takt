import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import { TestSapHostProvider } from "../host/testHost.test-util";
import {
  TransportStmsRouteBadges,
  buildCanonicalStmsRoute,
  formatCanonicalStmsStageTooltip,
  normalizeStmsDisplayEnv,
} from "./TransportStmsBadge";
import {
  buildUnifiedObjectTree,
  filterUnifiedObjectTree,
  inferSapObjectFromPath,
} from "./unifiedObjectsModel";
import {
  collectPendingBatchTransportNumbers,
  objectChangeGlyph,
  transportStatusLabel,
} from "./worktreeHelpers";
import { WorktreeObjectsTab } from "./WorktreeObjectsTab";
import {
  WorktreeTransportsTab,
  evaluateOwnOpenTaskState,
  isTransportNumberQuery,
} from "./WorktreeTransportsTab";

function stubClient(): SapApiClient {
  return {
    environmentId: "test",
    getHealth: vi.fn(),
    request: vi.fn().mockResolvedValue({}),
    subscribeEvents: () => () => {},
  } as unknown as SapApiClient;
}

function stubNav(): SapLaneNavigation {
  return {
    openLocalFile: vi.fn(),
    openDiff: vi.fn(),
    openInspector: vi.fn(),
    openTable: vi.fn(),
    openObjectDefinition: vi.fn(),
    openHistory: vi.fn(),
    openRepository: vi.fn(),
    insertChatReference: vi.fn(),
    refreshShellMetrics: vi.fn().mockResolvedValue(undefined),
  } as unknown as SapLaneNavigation;
}

describe("worktree unified objects, STMS badges, and tabs", () => {
  it("infers ABAP object identity from abapGit file paths", () => {
    expect(inferSapObjectFromPath("src/zcl_order.clas.abap")).toMatchObject({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
    expect(inferSapObjectFromPath("src/z_report.prog.abap")).toMatchObject({
      type: "PROG",
      name: "Z_REPORT",
    });
  });

  it("builds and filters unified package object tree", () => {
    const groups = buildUnifiedObjectTree({
      packages: [
        {
          name: "ZPKG",
          type: "DEVC",
          children: [
            { name: "ZCL_ORDER", type: "CLAS" },
            { name: "ZTAB_ITEMS", type: "TABL" },
          ],
        },
      ],
      objectChanges: { "CLAS:ZCL_ORDER": { state: "uncommitted", kind: "modified" } },
    });
    expect(groups).toHaveLength(1);
    const changedOnly = filterUnifiedObjectTree(groups, { query: "", onlyChanged: true });
    expect(changedOnly[0]?.objects.map((o) => o.name)).toEqual(["ZCL_ORDER"]);
  });

  it("normalizes STMS display environments to canonical DEV/TEST/PRD and renders color-only badges", () => {
    expect(normalizeStmsDisplayEnv("QA1")).toBe("TEST");
    expect(normalizeStmsDisplayEnv("TST")).toBe("TEST");
    expect(normalizeStmsDisplayEnv("PROD")).toBe("PRD");
    expect(normalizeStmsDisplayEnv("DEV")).toBe("DEV");

    const route = buildCanonicalStmsRoute({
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
        {
          env: "TEST",
          state: "warning",
          rc: 4,
          importedAt: null,
          system: "QA1",
          available: true,
          capabilityBlocked: false,
        },
        {
          env: "PRD",
          state: "pending",
          rc: null,
          importedAt: null,
          system: "PRD",
          available: false,
          capabilityBlocked: false,
        },
      ],
    });
    expect(route.map((b) => [b.label, b.tone])).toEqual([
      ["DEV", "ok"],
      ["TEST", "warning"],
      ["PRD", "pending"],
    ]);
    expect(formatCanonicalStmsStageTooltip(route[1]!)).toContain("RC 4");

    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <TransportStmsRouteBadges route={route} />
      </TestSapHostProvider>,
    );
    expect(html).toContain('data-stms-env="TEST"');
    expect(html).toContain('data-stms-tone="warning"');
    expect(html).not.toContain("RC 4");
  });

  it("evaluates helpers for pending transports, change glyphs, and own tasks", () => {
    expect(objectChangeGlyph({ state: "uncommitted", kind: "added" })?.code).toBe("A");
    expect(transportStatusLabel("R")).toBe("Освобождён");
    expect(isTransportNumberQuery("DEVK900123")).toBe(true);
    expect(isTransportNumberQuery("pricing")).toBe(false);
    const pending = collectPendingBatchTransportNumbers([
      {
        id: "p1",
        kind: "batch",
        name: "publish",
        state: "pending",
        createdTransport: "DEVK900123",
      } as never,
    ]);
    expect(pending.has("DEVK900123")).toBe(true);
    expect(
      evaluateOwnOpenTaskState({
        tasks: [{ number: "DEVK900124", owner: "DEVUSER", status: "D", type: "S", text: "" }],
        viewer: "devuser",
      }).hasOwnOpenTask,
    ).toBe(true);
  });

  it("renders WorktreeObjectsTab and WorktreeTransportsTab cleanly", () => {
    const data = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {},
      packageFailures: [],
      packageTransport: {},
      packages: [{ name: "ZPKG", type: "DEVC", children: [{ name: "ZCL_ORDER", type: "CLAS" }] }],
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: [
        {
          number: "DEVK900123",
          status: "D" as const,
          text: "Order fix",
          objects: [],
          offset: 0,
          total: 1,
          pageSize: 30,
        },
      ],
      transportsError: "",
    };
    const workspace = {
      workspaceId: "ws-1",
      profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
      transports: ["DEVK900123"],
    };
    const objHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <WorktreeObjectsTab
          client={stubClient()}
          data={data}
          filter="ZCL_ORDER"
          nav={stubNav()}
          workspace={workspace}
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(objHtml).toContain('data-slot="sap-worktree-objects-tab"');
    expect(objHtml).toContain("ZCL_ORDER");

    const trHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <WorktreeTransportsTab
          client={stubClient()}
          data={data}
          filter=""
          nav={stubNav()}
          workspace={workspace}
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(trHtml).toContain('data-slot="sap-worktree-transports-tab"');
    expect(trHtml).toContain("DEVK900123");
  });
});
