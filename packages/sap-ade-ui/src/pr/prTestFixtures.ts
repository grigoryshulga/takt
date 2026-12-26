import React from "react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { vi } from "vite-plus/test";
import type { SapApiClient, SapConnectionConfig } from "../core/sapApiClient";
import type {
  SapAtcFinding,
  SapBackgroundJob,
  SapPostAtcResult,
  SapPrDiffResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { TestSapHostProvider } from "../host/testHost.test-util";

export const THICK_LEFT_BORDER = /\bborder-l-[234]\b/;
export const RAW_TAILWIND_COLORS = /\b(?:emerald|amber|rose|green|red|yellow|slate|zinc)-\d{2,3}\b/;
export const FORBIDDEN_HEX = /#[0-9a-fA-F]{3,8}\b/;
export const FORBIDDEN_MIDDOT = /[·•]/;
export const noop = () => {};

export const renderWithHost: typeof renderRaw = (node, options) =>
  renderRaw(React.createElement(TestSapHostProvider, null, node), options);

export function renderWithLiveStore(renderFn: () => string): string {
  const spy = vi
    .spyOn(React, "useSyncExternalStore")
    .mockImplementation((_sub, getSnap) => getSnap());
  try {
    return renderFn();
  } finally {
    spy.mockRestore();
  }
}

export const SAMPLE_PATCH = [
  "diff --git a/src/zcl_billing_sync.clas.abap b/src/zcl_billing_sync.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_billing_sync.clas.abap",
  "+++ b/src/zcl_billing_sync.clas.abap",
  "@@ -1,4 +1,5 @@",
  " CLASS zcl_billing_sync IMPLEMENTATION.",
  "   METHOD run.",
  "-    rv_ok = abap_false.",
  "+    rv_ok = abap_true.",
  "+    ev_msg = 'OK'.",
  "   ENDMETHOD.",
  "diff --git a/src/zcl_billing_sync.clas.testclasses.abap b/src/zcl_billing_sync.clas.testclasses.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_billing_sync.clas.testclasses.abap",
  "+++ b/src/zcl_billing_sync.clas.testclasses.abap",
  "@@ -1,4 +1,4 @@",
  " CLASS ltc_billing IMPLEMENTATION.",
  "   METHOD test_run.",
  "-    cl_abap_unit_assert=>fail( ).",
  "+    cl_abap_unit_assert=>assert_true( abap_true ).",
  "   ENDMETHOD.",
  "",
].join("\n");

export const SAMPLE_DIFF: SapPrDiffResult = { prId: "pr-236", prNumber: 236, patch: SAMPLE_PATCH };

export const SAMPLE_POST_ATC_FINDINGS: readonly SapAtcFinding[] = [
  {
    priority: "P1",
    checkTitle: "CI_LOOP_SELECT",
    checkId: "CI_LOOP_SELECT",
    message: "SELECT внутри LOOP",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 118,
    column: 4,
    sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=118,4",
    suppressible: true,
  },
  {
    priority: "P1",
    checkTitle: "CI_SUBRC",
    message: "Нет проверки SY-SUBRC",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 142,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P2",
    checkTitle: "CI_EXCEPTION",
    message: "Не перехвачено исключение",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 84,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P3",
    checkTitle: "CI_ABAPDOC",
    message: "Отсутствует ABAP Doc",
    objectType: "INTF",
    objectName: "ZIF_PRICING_ENGINE",
    line: 19,
    column: 2,
    sapUri: "",
    suppressible: false,
  },
];

export const makePostAtc = (overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult => ({
  status: "warning",
  threshold: "p1",
  action: "warn",
  summary: { p1: 1, p2: 2, p3: 1, total: 4 },
  violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
  violatingCount: 1,
  variant: "Z_TAKT_STRICT",
  scope: { kind: "transport", trkorr: "DEVK900184" },
  env: "DEV",
  findings: SAMPLE_POST_ATC_FINDINGS,
  ...overrides,
});

export const makePr = (overrides: Partial<SapPullRequest> = {}): SapPullRequest => ({
  id: "pr-1",
  number: 42,
  repository: "sap-pr/dev-main",
  workspaceId: "ws-1",
  profileId: "dev-main",
  baseEnv: "DEV",
  title: "Обновление расчёта скидки",
  body: "Описание изменений",
  state: "open",
  resolvedTransport: "DEVK900120",
  ownerThreadId: "thr-owner",
  additions: 12,
  deletions: 4,
  changedFiles: 2,
  createdAt: "2026-12-20T09:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  commits: [
    {
      oid: "abc1234",
      seq: 1,
      title: "First commit",
      author: { kind: "agent", name: "Агент" },
      createdAt: "2026-12-20T09:00:00.000Z",
      additions: 12,
      deletions: 4,
      changedFiles: 2,
    },
  ],
  ...overrides,
});

export const makeJob = (overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob => ({
  id: "job-1",
  kind: "pr_merge",
  workspaceId: "ws-1",
  profileId: "dev-main",
  prId: "pr-1",
  prNumber: 42,
  commitOid: "abc1234",
  state: "running",
  phase: "executing",
  label: "Запись в SAP (2/4)",
  completedSteps: 2,
  totalSteps: 4,
  pct: 50,
  startedAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:01:00.000Z",
  ...overrides,
});

export const makeConn = (environmentId: string): SapConnectionConfig => ({
  environmentId,
  httpBaseUrl: `https://${encodeURIComponent(environmentId)}.example`,
});

export const makeClient = (
  environmentId: string,
  request: SapApiClient["request"],
  extras: Partial<SapApiClient> = {},
): SapApiClient => ({
  environmentId,
  request,
  getHealth: vi.fn(),
  subscribeEvents: vi.fn(() => () => {}),
  ...extras,
});
