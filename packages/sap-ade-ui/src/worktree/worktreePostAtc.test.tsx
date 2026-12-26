import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { Plan, Workspace } from "../core/models";
import type { SapPostAtcResult, SapTransportsInspectResult } from "../core/sapRpcTypes";
import { TransportDetailPane } from "./TransportDetailPane";
import { TransportInspectorCard } from "./TransportInspectorCard";
import { WorktreeTransportsTab } from "./WorktreeTransportsTab";
import { collectPendingBatchTransportNumbers } from "./worktreeHelpers";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const noop = () => {};

const nav = {
  openDiff: noop,
  openInspector: noop,
  openTable: noop,
  openHistory: noop,
  openObjectDefinition: noop,
  openTransport: noop,
  openAtc: noop,
  openWorktreeTab: noop,
  openOperations: noop,
  openRepository: noop,
  openLocalFile: noop,
  openSettings: noop,
  insertChatReference: noop,
  requestMaximize: noop,
  refreshShellMetrics: async () => {},
};

const workspace: Workspace = {
  workspaceId: "ws-post-atc",
  profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
  transports: ["DEVK900123"],
};

function makeTransportData() {
  return {
    collisions: [],
    hierarchyIncomplete: false,
    objectChanges: {},
    packageFailures: [],
    packageTransport: {},
    packages: [],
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
        text: "Запрос",
        objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
        offset: 0,
        total: 1,
        pageSize: 30,
      },
    ],
    transportsError: "",
  };
}

const client = {
  environmentId: "test",
  getHealth: () => Promise.reject(new Error("unused")),
  subscribeEvents: () => () => {},
  request: async () => ({}),
} as never;

function makePostAtc(overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult {
  return {
    status: "action_required",
    threshold: "p1",
    action: "block",
    summary: { p1: 2, p2: 1, p3: 0, total: 3 },
    violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
    violatingCount: 3,
    variant: "DEFAULT",
    scope: { kind: "transport", trkorr: "DEVK900123" },
    env: "DEV",
    findings: [],
    ...overrides,
  };
}

const INSPECT: SapTransportsInspectResult = {
  viewer: "DEVUSER",
  env: "DEV",
  writable: true,
  trkorr: "DEVK900123",
  description: "Запрос",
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
  tasks: [],
  objects: [],
  objectCount: 0,
  objectsTruncated: false,
  route: [],
  postAtc: makePostAtc(),
};

describe("post-publish ATC transport visibility", () => {
  it("collects transports of pending and partial batches only", () => {
    const plans: readonly Plan[] = [
      { id: "other", name: "other", state: "pending", preview: {}, createdTransport: "DEVK900005" },
      {
        id: "p1",
        kind: "batch",
        name: "sap_propose_publish_batch",
        state: "pending",
        preview: {},
        createdTransport: "DEVK900001",
        steps: [],
      },
      {
        id: "p2",
        kind: "batch",
        createdTransport: "DEVK900002",
        name: "sap_publish",
        state: "partial_stopped",
        preview: {},
        summary: { transports: ["DEVK900004"] },
      },
      {
        id: "p3",
        kind: "batch",
        name: "sap_publish",
        state: "confirmed",
        preview: {},
        createdTransport: "DEVK900003",
      },
    ];
    expect([...collectPendingBatchTransportNumbers(plans)]).toEqual(["DEVK900001", "DEVK900002"]);
  });

  it("keeps ATC actions for existing transports and hides card actions when onRunAtc is omitted", () => {
    const visibleHtml = renderToStaticMarkup(
      <WorktreeTransportsTab
        client={client}
        data={makeTransportData()}
        filter="DEVK900123"
        nav={nav}
        workspace={workspace}
        workspaceId="ws-post-atc"
      />,
    );
    expect(visibleHtml).toContain("DEVK900123");
    expect(visibleHtml).toContain('data-slot="sap-cts-check-atc"');

    const hiddenCard = renderToStaticMarkup(
      <TransportInspectorCard
        bound
        expanded
        inspectData={{ ...INSPECT, postAtc: undefined }}
        onOpenObject={noop}
        onToggleExpand={noop}
        trkorr="DEVK900123"
      />,
    );
    expect(hiddenCard).not.toContain('data-slot="sap-cts-check-atc"');
    expect(hiddenCard).not.toContain("Проверить ATC");
  });

  it("keeps TransportInspectorCard ATC optional and shows the post-ATC blocked badge", () => {
    const withoutAtc = renderToStaticMarkup(
      <TransportInspectorCard
        bound
        expanded
        inspectData={INSPECT}
        onOpenObject={noop}
        onToggleExpand={noop}
        trkorr="DEVK900123"
      />,
    );
    expect(withoutAtc).not.toContain("Проверить ATC");
    expect(withoutAtc).toContain("Требует исправления ATC · 2 P1");
    expect(withoutAtc).toContain('data-slot="sap-cts-post-atc-badge"');

    const withAtc = renderToStaticMarkup(
      <TransportInspectorCard
        bound
        expanded
        inspectData={{ ...INSPECT, postAtc: undefined }}
        onOpenObject={noop}
        onRunAtc={noop}
        onToggleExpand={noop}
        trkorr="DEVK900123"
      />,
    );
    expect(withAtc).toContain("Проверить ATC");
    expect(withAtc).not.toContain("Требует исправления ATC");
  });

  it("shows transport detail post-ATC badge", () => {
    const withBadge = renderToStaticMarkup(
      <TransportDetailPane
        client={client}
        initialInspect={INSPECT}
        nav={nav}
        trkorr="DEVK900123"
        workspace={workspace}
        workspaceId="ws-post-atc"
      />,
    );
    expect(withBadge).toContain("Требует исправления ATC · 2 P1");
    expect(withBadge).toContain("Запустить ATC");
  });
});
