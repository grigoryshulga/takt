import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { IssueTrackerKind } from "@t3tools/contracts";

import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  appendSapTransportProjectBindings,
  isSapTransportRequestKey,
  parseSapTransportIssueUrl,
  parseSapTransportKey,
  registerActiveSapTransportTrackerBridge,
  sapTransportIssueUrl,
  type SapTransportCreateInput,
  type SapTransportDetail,
  type SapTransportListInput,
  type SapTransportTrackerBridge,
  type SapTransportTrackerScope,
} from "./bridge.ts";
import { make } from "./driver.ts";
import {
  isSapCopyTransport,
  isSapCopyTransportTitle,
  queryExplicitlyAllowsCopyTransports,
} from "./SapTransportIssueTracker.ts";

const DEV_SCOPE: SapTransportTrackerScope = {
  scope: "erp-dev-100",
  profileId: "prof-erp-dev-100",
  system: "ERP-DEV-100",
  client: "100",
  label: "ERP DEV (100)",
  user: "GSHULGA",
  env: "DEV",
  writable: true,
};

const TEST_SCOPE: SapTransportTrackerScope = {
  scope: "erp-test-100",
  profileId: "prof-erp-test-100",
  system: "ERP-TEST-100",
  client: "100",
  label: "ERP TEST (100)",
  user: "GSHULGA",
  env: "TEST",
  writable: false,
};

const PRD_SCOPE: SapTransportTrackerScope = {
  scope: "erp-prd-100",
  profileId: "prof-erp-prd-100",
  system: "ERP-PRD-100",
  client: "100",
  label: "ERP PRD (100)",
  user: "GSHULGA",
  env: "PRD",
  writable: false,
};

function makeFakeBridge(
  overrides: Partial<SapTransportTrackerBridge> = {},
): SapTransportTrackerBridge {
  return {
    getScopes: async () => ({
      configured: true,
      scopes: [DEV_SCOPE, TEST_SCOPE, PRD_SCOPE],
    }),
    isReadOnlyMode: () => false,
    listTransports: async () => ({
      viewer: "GSHULGA",
      items: [],
      nextCursor: null,
    }),
    getTransport: async () => null,
    createTransport: async (input) => ({
      key: "RD0K9A9999",
      title: input.title,
      status: "D",
      owner: "GSHULGA",
      task: "RD0K9A999A",
    }),
    ...overrides,
  };
}

const SAMPLE_DETAIL: SapTransportDetail = {
  viewer: "GSHULGA",
  writable: true,
  key: "RD0K9A4WTT",
  title: "LT-4210 Pricing hotfix for orders",
  status: "D",
  requestType: "K",
  requestTypeLabel: "Workbench",
  owner: "GSHULGA",
  targetSystem: "TEST",
  updatedAt: "2026-10-12T10:30:00.000Z",
  createdAt: "2026-10-10T08:00:00.000Z",
  tasks: [
    {
      number: "RD0K9A4WTU",
      owner: "GSHULGA",
      status: "D",
      description: "Development/Correction",
    },
  ],
  objects: [
    {
      pgmid: "R3TR",
      object: "CLAS",
      objName: "ZCL_ORDER_PRICING",
      description: "Order pricing | calculator",
    },
  ],
  importHistory: {
    transport: "RD0K9A4WTT",
    available: true,
    systems: [
      {
        system: "RD0",
        role: "DEV",
        status: "ok",
        maxRc: 0,
        lastImportedAt: "2026-10-11T09:00:00Z",
        steps: [],
      },
      {
        system: "RQ0",
        role: "TEST",
        status: "ok",
        maxRc: 0,
        lastImportedAt: "2026-10-12T10:15:00Z",
        steps: [],
      },
      {
        system: "RP0",
        role: "PRD",
        status: "pending",
        maxRc: null,
        lastImportedAt: null,
        steps: [],
      },
    ],
  },
};

afterEach(() => {
  registerActiveSapTransportTrackerBridge(null);
});

describe("SapTransportIssueTracker", () => {
  it("parses and builds canonical sap-transport URLs", () => {
    const url = sapTransportIssueUrl("ERP-DEV-100", "rd0k9a4wtt");
    expect(url).toBe("https://sap-transport.local/transport/erp-dev-100/RD0K9A4WTT");

    const parsed = parseSapTransportIssueUrl(new URL(url));
    expect(parsed).toEqual({
      host: SAP_TRANSPORT_TRACKER_HOST,
      workspace: SAP_TRANSPORT_TRACKER_HOST,
      scope: "erp-dev-100",
      key: "RD0K9A4WTT",
    });

    expect(
      parseSapTransportIssueUrl(new URL("https://example.com/transport/erp-dev-100/RD0K9A4WTT")),
    ).toBeNull();
    expect(parseSapTransportIssueUrl(new URL("https://sap-transport.local/issues/123"))).toBeNull();
  });

  it.effect("probes credentials and resolves viewer from SAP ADE bridge", () =>
    Effect.gen(function* () {
      registerActiveSapTransportTrackerBridge(makeFakeBridge());
      const api = yield* make;

      const probe = yield* api.probeCredential({ token: "sap-ade", fields: {} });
      expect(probe).toEqual({
        account: "GSHULGA",
        workspace: SAP_TRANSPORT_TRACKER_HOST,
        scopes: [
          { key: "erp-dev-100", name: "ERP DEV" },
          { key: "erp-test-100", name: "ERP TEST" },
          { key: "erp-prd-100", name: "ERP PROD" },
        ],
      });

      const viewer = yield* api.getViewer({ cwd: "/repo", host: SAP_TRANSPORT_TRACKER_HOST });
      expect(viewer).toBe("GSHULGA");
    }),
  );

  it.effect("lists transports with state, involvement, query, sort, and labels", () =>
    Effect.gen(function* () {
      const receivedInputs: Array<SapTransportListInput> = [];
      registerActiveSapTransportTrackerBridge(
        makeFakeBridge({
          listTransports: async (input) => {
            receivedInputs.push(input);
            return {
              viewer: "GSHULGA",
              items: [
                {
                  key: "rd0k9a4wtt",
                  title: "Pricing fix",
                  status: "D",
                  requestType: "K",
                  requestTypeLabel: "Workbench",
                  owner: "GSHULGA",
                  targetSystem: "TEST",
                  createdAt: "2026-10-01T10:00:00Z",
                  updatedAt: "2026-10-05T12:00:00Z",
                  taskCount: 1,
                  objectCount: 2,
                  stmsSummary: "TEST RC=0",
                },
                {
                  key: "RD0K9A4WAA",
                  title: "Tax customizing",
                  status: "R",
                  requestType: "W",
                  requestTypeLabel: "Customizing",
                  owner: "IVANOV",
                  targetSystem: "PRD",
                  createdAt: "2026-10-06T09:00:00Z",
                  updatedAt: "2026-10-04T09:00:00Z",
                  taskCount: 1,
                  objectCount: 5,
                },
              ],
              nextCursor: "20",
            };
          },
        }),
      );

      const api = yield* make;

      const byUpdated = yield* api.listIssues({
        cwd: "/repo",
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "ERP-DEV-100",
        state: "all",
        involvement: "assigned",
        viewer: "GSHULGA",
        sort: "updated",
        limit: 25,
      });

      expect(receivedInputs[0]).toMatchObject({
        scope: "erp-dev-100",
        state: "all",
        involvement: "assigned",
        viewer: "GSHULGA",
        sort: "updated",
        limit: 25,
      });
      expect(byUpdated.nextCursor).toBe("20");
      expect(byUpdated.items.map((item) => item.key)).toEqual(["RD0K9A4WTT", "RD0K9A4WAA"]);
      expect(byUpdated.items[0]).toMatchObject({
        key: "RD0K9A4WTT",
        displayKey: "RD0K9A4WTT",
        title: "Pricing fix",
        url: "https://sap-transport.local/transport/erp-dev-100/RD0K9A4WTT",
        state: { category: "open", name: "Открыт (D)" },
        labels: [
          { name: "Workbench", color: null },
          { name: "erp-dev-100", color: null },
          { name: "STMS: TEST", color: null },
        ],
      });
      expect(byUpdated.items[1]).toMatchObject({
        key: "RD0K9A4WAA",
        state: { category: "closed", name: "Выпущен (R)", closeReason: "completed" },
        labels: [
          { name: "Customizing", color: null },
          { name: "erp-dev-100", color: null },
        ],
      });

      const byCreated = yield* api.listIssues({
        cwd: "/repo",
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "erp-dev-100",
        state: "open",
        involvement: "all",
        sort: "created",
        limit: 25,
      });
      expect(byCreated.items.map((item) => item.key)).toEqual(["RD0K9A4WAA", "RD0K9A4WTT"]);
    }),
  );

  it("detects copy transports by TRFUNCTION, label, and AS4TEXT title conventions", () => {
    for (const copyTitle of [
      "COPY Настройки принтеров",
      "COPY: Настройки принтеров",
      "LT-1197: COPY Настройки принтеров V2",
      "LT-1212. COPY Комбо-отгрузка для ERP",
      "LT-1496: COPY Отчёт по отгрузкам МК",
      "LT-1496 - COPY Отчёт по отгрузкам МК",
    ]) {
      expect(isSapCopyTransportTitle(copyTitle)).toBe(true);
    }

    for (const regularTitle of [
      "LT-1495: Полноразмерное фото в списке товаров",
      "LT-1197: Настройки принтеров V2",
      "LT-1212. Комбо-отгрузка для ERP",
      "LT-1500: Copyright notice",
      "LT-1501: Сделать copy буфера",
    ]) {
      expect(isSapCopyTransportTitle(regularTitle)).toBe(false);
    }

    expect(
      isSapCopyTransport({
        requestType: "T",
        requestTypeLabel: "Workbench",
        title: "LT-1495: Полноразмерное фото в списке товаров",
      }),
    ).toBe(true);
    expect(
      isSapCopyTransport({
        requestType: "K",
        requestTypeLabel: "Transport of Copies",
        title: "LT-1495: Полноразмерное фото в списке товаров",
      }),
    ).toBe(true);
    expect(
      isSapCopyTransport({
        requestType: "K",
        requestTypeLabel: "Workbench",
        title: "LT-1197: COPY Настройки принтеров V2",
      }),
    ).toBe(true);
    expect(
      isSapCopyTransport({
        requestType: "W",
        requestTypeLabel: "Customizing",
        title: "LT-1212. COPY Комбо-отгрузка для ERP",
      }),
    ).toBe(true);
    expect(
      isSapCopyTransport({
        requestType: "K",
        requestTypeLabel: "Workbench",
        title: "LT-1495: Полноразмерное фото в списке товаров",
      }),
    ).toBe(false);

    expect(queryExplicitlyAllowsCopyTransports(undefined, "RD0K9A4XOY")).toBe(false);
    expect(queryExplicitlyAllowsCopyTransports("   ", "RD0K9A4XOY")).toBe(false);
    expect(queryExplicitlyAllowsCopyTransports("LT-1197", "RD0K9A4XOY")).toBe(false);
    expect(queryExplicitlyAllowsCopyTransports("Copyright", "RD0K9A4XOY")).toBe(false);
    expect(queryExplicitlyAllowsCopyTransports("rd0k9a4xoy", "RD0K9A4XOY")).toBe(true);
    expect(queryExplicitlyAllowsCopyTransports("COPY", "RD0K9A4XOY")).toBe(true);
    expect(queryExplicitlyAllowsCopyTransports("LT-1197 copy", "RD0K9A4XOY")).toBe(true);
  });

  it.effect(
    "filters copy transports from listIssues by default and reveals them on explicit COPY or key query",
    () =>
      Effect.gen(function* () {
        const items = [
          {
            key: "RD0K9A4XOY",
            title: "LT-1496: Отчёт по отгрузкам МК",
            status: "R",
            requestType: "T",
            requestTypeLabel: "Workbench",
            owner: "GSHULGA",
            targetSystem: "TEST",
            createdAt: "2026-10-08T10:00:00Z",
            updatedAt: "2026-10-08T12:00:00Z",
            taskCount: 0,
            objectCount: 3,
          },
          {
            key: "RD0K9A4XO1",
            title: "LT-1197: COPY Настройки принтеров V2",
            status: "R",
            requestType: "K",
            requestTypeLabel: "Workbench",
            owner: "GSHULGA",
            targetSystem: "TEST",
            createdAt: "2026-10-07T10:00:00Z",
            updatedAt: "2026-10-07T12:00:00Z",
            taskCount: 1,
            objectCount: 2,
          },
          {
            key: "RD0K9A4XO2",
            title: "LT-1212. COPY Комбо-отгрузка для ERP",
            status: "D",
            requestType: "W",
            requestTypeLabel: "Customizing",
            owner: "GSHULGA",
            targetSystem: "TEST",
            createdAt: "2026-10-06T10:00:00Z",
            updatedAt: "2026-10-06T12:00:00Z",
            taskCount: 1,
            objectCount: 1,
          },
          {
            key: "RD0K9A4WTT",
            title: "LT-1197: Настройки принтеров V2",
            status: "D",
            requestType: "K",
            requestTypeLabel: "Workbench",
            owner: "GSHULGA",
            targetSystem: "TEST",
            createdAt: "2026-10-05T10:00:00Z",
            updatedAt: "2026-10-05T12:00:00Z",
            taskCount: 1,
            objectCount: 4,
          },
          {
            key: "RD0K9A4WUU",
            title: "LT-1495: Полноразмерное фото в списке товаров",
            status: "D",
            requestType: "K",
            requestTypeLabel: "Workbench",
            owner: "GSHULGA",
            targetSystem: "TEST",
            createdAt: "2026-10-04T10:00:00Z",
            updatedAt: "2026-10-04T12:00:00Z",
            taskCount: 1,
            objectCount: 2,
          },
        ];

        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            listTransports: async () => ({
              viewer: "GSHULGA",
              items,
              nextCursor: null,
            }),
          }),
        );
        const api = yield* make;

        const defaultList = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          state: "all",
          involvement: "all",
          sort: "updated",
          limit: 25,
        });
        expect(defaultList.items.map((item) => item.key)).toEqual(["RD0K9A4WTT", "RD0K9A4WUU"]);

        const byTaskQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          state: "all",
          involvement: "all",
          query: "LT-1197",
          sort: "updated",
          limit: 25,
        });
        expect(byTaskQuery.items.map((item) => item.key)).toEqual(["RD0K9A4WTT"]);

        const byWordQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          state: "all",
          involvement: "all",
          query: "Настройки",
          sort: "updated",
          limit: 25,
        });
        expect(byWordQuery.items.map((item) => item.key)).toEqual(["RD0K9A4WTT"]);

        const byCopyQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          state: "all",
          involvement: "all",
          query: "COPY",
          sort: "updated",
          limit: 25,
        });
        expect(byCopyQuery.items.map((item) => item.key)).toEqual([
          "RD0K9A4XOY",
          "RD0K9A4XO1",
          "RD0K9A4XO2",
        ]);
        expect(byCopyQuery.items[0]?.labels.map((label) => label.name)).toEqual([
          "Transport of Copies",
          "erp-dev-100",
        ]);

        const byExactKeyQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          state: "all",
          involvement: "all",
          query: "rd0k9a4xoy",
          sort: "updated",
          limit: 25,
        });
        expect(byExactKeyQuery.items.map((item) => item.key)).toEqual(["RD0K9A4XOY"]);
        expect(byExactKeyQuery.items[0]?.labels.map((label) => label.name)).toEqual([
          "Transport of Copies",
          "erp-dev-100",
        ]);
      }),
  );

  it.effect(
    "opens a Transport of Copies directly via getIssue with Transport of Copies label and Markdown type",
    () =>
      Effect.gen(function* () {
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            getTransport: async () => ({
              ...SAMPLE_DETAIL,
              key: "RD0K9A4XOY",
              title: "LT-1496: COPY Отчёт по отгрузкам МК",
              requestType: "T",
              requestTypeLabel: "Workbench",
            }),
          }),
        );
        const api = yield* make;

        const detail = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          key: "rd0k9a4xoy",
        });

        expect(detail.key).toBe("RD0K9A4XOY");
        expect(detail.labels.map((label) => label.name)).toEqual([
          "Transport of Copies",
          "erp-dev-100",
          "STMS: TEST",
        ]);
        expect(detail.body).toContain("- **Тип:** Transport of Copies (T)");
      }),
  );

  it.effect(
    "renders full Markdown card with tasks, E071 objects, STMS history and graceful fallback",
    () =>
      Effect.gen(function* () {
        let currentDetail: SapTransportDetail | null = SAMPLE_DETAIL;
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            getTransport: async () => currentDetail,
          }),
        );
        const api = yield* make;

        const detail = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          key: "rd0k9a4wtt",
        });

        expect(detail.key).toBe("RD0K9A4WTT");
        expect(detail.state).toEqual({ category: "open", name: "Открыт (D)" });
        expect(detail.labels.map((label) => label.name)).toEqual([
          "Workbench",
          "erp-dev-100",
          "STMS: TEST",
        ]);
        expect(detail.body).toContain("- **Система:** `erp-dev-100`");
        expect(detail.body).toContain("- **Тип:** Workbench (K)");
        expect(detail.body).toContain("## Подзадачи");
        expect(detail.body).toContain("`RD0K9A4WTU`");
        expect(detail.body).toContain("## Объекты (E071)");
        expect(detail.body).toContain(
          "| `CLAS` | `ZCL_ORDER_PRICING` | `-` | Order pricing \\| calculator | - |",
        );
        expect(detail.body).toContain("## История пролива (STMS)");
        expect(detail.body).toContain("Маршрут: `DEV -> TEST -> PROD`");
        expect(detail.body).toContain("| DEV | `RD0` | OK | RC=0 | 2026-10-11T09:00:00Z |");
        expect(detail.body).toContain("| TEST | `RQ0` | OK | RC=0 | 2026-10-12T10:15:00Z |");
        expect(detail.body).toContain("| PROD | `RP0` | Pending | - | - |");

        currentDetail = {
          ...SAMPLE_DETAIL,
          status: "R",
          tasks: [],
          objects: [],
          importHistory: null,
        };
        const noStms = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          key: "RD0K9A4WTT",
        });
        expect(noStms.state).toEqual({
          category: "closed",
          name: "Выпущен (R)",
          closeReason: "completed",
        });
        expect(noStms.body).toContain("_Подзадачи отсутствуют._");
        expect(noStms.body).toContain("_Объекты ещё не записаны в запрос._");
        expect(noStms.body).toContain("_Данные STMS недоступны._");
      }),
  );

  it.effect("creates transport in DEV and denies create on TEST, PRD, and read-only mode", () =>
    Effect.gen(function* () {
      let readOnly = false;
      const createdInputs: Array<SapTransportCreateInput> = [];
      registerActiveSapTransportTrackerBridge(
        makeFakeBridge({
          isReadOnlyMode: () => readOnly,
          createTransport: async (input) => {
            createdInputs.push(input);
            return {
              key: "RD0K9A9999",
              title: input.title,
              status: "D",
              owner: "GSHULGA",
              task: "RD0K9A999A",
            };
          },
        }),
      );
      const api = yield* make;

      const created = yield* api.create!({
        cwd: "/repo",
        host: SAP_TRANSPORT_TRACKER_HOST,
        scope: "erp-dev-100",
        title: "  New pricing calculation  ",
        body: "",
        labels: [],
        assignees: [],
      });
      expect(created).toEqual({
        key: "RD0K9A9999",
        displayKey: "RD0K9A9999",
        url: "https://sap-transport.local/transport/erp-dev-100/RD0K9A9999",
      });
      expect(createdInputs).toEqual([{ scope: "erp-dev-100", title: "New pricing calculation" }]);

      const testErr = yield* Effect.flip(
        api.create!({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-test-100",
          title: "Should fail on TEST",
          body: "",
          labels: [],
          assignees: [],
        }),
      );
      expect(testErr).toMatchObject({
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        operation: "create",
        reason: "failed",
      });
      expect(testErr.detail).toContain("DEV");
      expect(testErr.detail).toContain("TEST/PRD");

      const prdErr = yield* Effect.flip(
        api.create!({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-prd-100",
          title: "Should fail on PRD",
          body: "",
          labels: [],
          assignees: [],
        }),
      );
      expect(prdErr).toMatchObject({
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        operation: "create",
        reason: "failed",
      });

      readOnly = true;
      const roErr = yield* Effect.flip(
        api.create!({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev-100",
          title: "Should fail in read-only",
          body: "",
          labels: [],
          assignees: [],
        }),
      );
      expect(roErr).toMatchObject({
        tracker: SAP_TRANSPORT_TRACKER_KIND,
        operation: "create",
        reason: "failed",
      });
      expect(createdInputs).toHaveLength(1);
    }),
  );

  it.effect(
    "degrades gracefully with unauthenticated error when SAP ADE is absent or has 0 profiles",
    () =>
      Effect.gen(function* () {
        const api = yield* make;

        const noBridgeErr = yield* Effect.flip(
          api.getViewer({ cwd: "/repo", host: SAP_TRANSPORT_TRACKER_HOST }),
        );
        expect(noBridgeErr).toMatchObject({
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          reason: "unauthenticated",
          detail: "Подключите профиль SAP в настройках SAP ADE.",
        });

        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            getScopes: async () => ({ configured: false, scopes: [] }),
          }),
        );

        const noProfilesListErr = yield* Effect.flip(
          api.listIssues({
            cwd: "/repo",
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "erp-dev-100",
            state: "open",
            involvement: "all",
            sort: "updated",
            limit: 20,
          }),
        );
        expect(noProfilesListErr).toMatchObject({
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          reason: "unauthenticated",
        });

        const noProfilesGetErr = yield* Effect.flip(
          api.getIssue({
            cwd: "/repo",
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "erp-dev-100",
            key: "RD0K9A4WTT",
          }),
        );
        expect(noProfilesGetErr).toMatchObject({
          tracker: SAP_TRANSPORT_TRACKER_KIND,
          reason: "unauthenticated",
        });
      }),
  );

  it.effect(
    "appends SAP transport project scopes beside Jira without duplicating explicit bindings",
    () =>
      Effect.gen(function* () {
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            getProjectScopes: async () => ["erp-dev-100", "ewm-dev-100"],
          }),
        );
        const existing = [
          {
            tracker: IssueTrackerKind.make("jira"),
            host: "atlassian.net",
            scope: "LT",
            accountId: null,
          },
          {
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "erp-dev-100",
            accountId: null,
          },
        ];
        const merged = yield* appendSapTransportProjectBindings(
          { id: "proj-1", workspaceRoot: "/repo" },
          existing,
        );
        expect(merged).toEqual([
          existing[0],
          existing[1],
          {
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            host: SAP_TRANSPORT_TRACKER_HOST,
            scope: "ewm-dev-100",
            accountId: null,
          },
        ]);
      }),
  );

  it.effect(
    "renders foreign transport ownership, task object counts, navigable sap:// links, and canonical STMS route without QAS/RC digits in labels",
    () =>
      Effect.gen(function* () {
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            listTransports: async () => ({
              viewer: "DEVUSER",
              items: [
                {
                  key: "E01K900189",
                  title: "LT-4812 Invoice tax rounding fix",
                  status: "D",
                  requestType: "K",
                  requestTypeLabel: "Workbench",
                  owner: "TEAMDEV",
                  targetSystem: "TEST",
                  createdAt: "2026-10-10T08:00:00Z",
                  updatedAt: "2026-10-12T10:30:00Z",
                  taskCount: 1,
                  objectCount: 3,
                  isOwn: false,
                  hasOwnTask: false,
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
                      importedAt: "2026-10-12T10:00:00Z",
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
                      note: "STMS в PROD отключён",
                    },
                  ],
                },
              ],
              nextCursor: null,
            }),
            getTransport: async () => ({
              viewer: "DEVUSER",
              writable: false,
              key: "E01K900189",
              title: "LT-4812 Invoice tax rounding fix",
              status: "D",
              requestType: "K",
              requestTypeLabel: "Workbench",
              owner: "TEAMDEV",
              targetSystem: "QAS",
              createdAt: "2026-10-10T08:00:00Z",
              updatedAt: "2026-10-12T10:30:00Z",
              isOwn: false,
              objectsTruncated: true,
              tasks: [
                {
                  number: "E01K900190",
                  owner: "TEAMDEV",
                  status: "D",
                  description: "Tax calculation task",
                  isOwn: false,
                  objectCount: 3,
                },
              ],
              objects: [
                {
                  pgmid: "R3TR",
                  object: "CLAS",
                  objName: "ZCL_ORDER_SERVICE",
                  description: "Order pricing service",
                  lockFlag: true,
                  taskTrkorr: "E01K900190",
                  navigable: true,
                  sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
                },
              ],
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
                  importedAt: "2026-10-12T10:00:00Z",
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
                  note: "STMS в PROD отключён",
                },
              ],
              importHistory: null,
            }),
          }),
        );
        const api = yield* make;

        const listed = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          state: "all",
          involvement: "all",
          sort: "updated",
          limit: 20,
        });
        expect(listed.items[0]?.labels.map((l) => l.name)).toEqual([
          "Workbench",
          "erp-dev",
          "Чужой",
          "STMS: TEST (Warning)",
        ]);
        expect(listed.items[0]?.labels.some((l) => /RC=|QAS/.test(l.name))).toBe(false);

        const issue = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          key: "E01K900189",
        });
        expect(issue.labels.map((l) => l.name)).toContain("Чужой");
        expect(issue.labels.map((l) => l.name)).toContain("STMS: TEST (Warning)");
        expect(issue.body).toContain("- **Владелец:** `TEAMDEV` (Чужой запрос)");
        expect(issue.body).toContain("- **Целевая система:** `TEST`");
        expect(issue.body).toContain(
          "`E01K900190` (TEAMDEV, статус `D`, 3 об.): Tax calculation task",
        );
        expect(issue.body).toContain(
          "| `CLAS` | `ZCL_ORDER_SERVICE` | `E01K900190` | Order pricing service | [Открыть](sap://object/CLAS/ZCL_ORDER_SERVICE) |",
        );
        expect(issue.body).toContain("_Список объектов сокращён (показана часть записей)._");
        expect(issue.body).toContain("Маршрут: `DEV -> TEST -> PROD`");
        expect(issue.body).toContain("| PROD | `P01` | Pending (STMS в PROD отключён) | - | - |");
        expect(issue.body).not.toContain("QAS");
      }),
  );

  it.effect(
    "deduplicates typeless E071 rows in markdown and defensively filters listIssues by query and assignee",
    () =>
      Effect.gen(function* () {
        const receivedInputs: Array<SapTransportListInput> = [];
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            listTransports: async (input) => {
              receivedInputs.push(input);
              return {
                viewer: "DEVUSER",
                items: [
                  {
                    key: "D01K900100",
                    title: "Demo order pricing",
                    status: "D",
                    requestType: "K",
                    requestTypeLabel: "Workbench",
                    owner: "DEVUSER",
                    targetSystem: "TEST",
                    createdAt: "2026-10-10T08:00:00Z",
                    updatedAt: "2026-10-12T10:00:00Z",
                    taskCount: 1,
                    objectCount: 2,
                  },
                  {
                    key: "D01K900200",
                    title: "Warehouse picking report",
                    status: "D",
                    requestType: "K",
                    requestTypeLabel: "Workbench",
                    owner: "OTHERUSER",
                    targetSystem: "TEST",
                    createdAt: "2026-10-09T08:00:00Z",
                    updatedAt: "2026-10-11T10:00:00Z",
                    taskCount: 1,
                    objectCount: 1,
                  },
                ],
                nextCursor: null,
              };
            },
            getTransport: async () => ({
              viewer: "DEVUSER",
              writable: true,
              key: "D01K900100",
              title: "Demo order pricing",
              status: "D",
              requestType: "K",
              requestTypeLabel: "Workbench",
              owner: "DEVUSER",
              targetSystem: "TEST",
              createdAt: "2026-10-10T08:00:00Z",
              updatedAt: "2026-10-12T10:00:00Z",
              tasks: [
                {
                  number: "D01K900101",
                  owner: "DEVUSER",
                  status: "D",
                  description: "Main task",
                  objectCount: 2,
                },
              ],
              objects: [
                {
                  pgmid: "R3TR",
                  object: "-",
                  objName: "ZCL_DEMO_ORDER",
                  navigable: false,
                },
                {
                  pgmid: "R3TR",
                  object: "",
                  objName: "ZCL_DEMO_REPO",
                  navigable: false,
                },
                {
                  pgmid: "R3TR",
                  object: "CLAS",
                  objName: "ZCL_DEMO_ORDER",
                  taskTrkorr: "D01K900101",
                  sapUri: "sap://object/CLAS/ZCL_DEMO_ORDER",
                  navigable: true,
                },
                {
                  pgmid: "R3TR",
                  object: "CLAS",
                  objName: "ZCL_DEMO_REPO",
                  taskTrkorr: "D01K900101",
                  sapUri: "sap://object/CLAS/ZCL_DEMO_REPO",
                  navigable: true,
                },
              ],
              importHistory: null,
            }),
          }),
        );
        const api = yield* make;

        const byOwnerQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          state: "open",
          involvement: "all",
          query: "otheruser",
          sort: "updated",
          limit: 20,
        });
        expect(byOwnerQuery.items.map((item) => item.key)).toEqual(["D01K900200"]);

        const byKeyQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          state: "open",
          involvement: "all",
          query: "d01k900100",
          sort: "updated",
          limit: 20,
        });
        expect(byKeyQuery.items.map((item) => item.key)).toEqual(["D01K900100"]);

        const byTitleQuery = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          state: "open",
          involvement: "all",
          query: "picking",
          sort: "updated",
          limit: 20,
        });
        expect(byTitleQuery.items.map((item) => item.key)).toEqual(["D01K900200"]);

        const byAssignee = yield* api.listIssues({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          state: "open",
          involvement: "all",
          assignee: "OTHERUSER",
          sort: "updated",
          limit: 20,
        });
        expect(receivedInputs.at(-1)?.owner).toBe("OTHERUSER");
        expect(byAssignee.items.map((item) => item.key)).toEqual(["D01K900200"]);

        const issue = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "erp-dev",
          key: "D01K900100",
        });
        const orderMatches = issue.body.match(/ZCL_DEMO_ORDER/gu) ?? [];
        const repoMatches = issue.body.match(/ZCL_DEMO_REPO/gu) ?? [];
        // Each object appears once in name column and once in sap:// link
        expect(orderMatches).toHaveLength(2);
        expect(repoMatches).toHaveLength(2);
        expect(issue.body).not.toContain("| `-` | `ZCL_DEMO_ORDER`");
        expect(issue.body).toContain(
          "| `CLAS` | `ZCL_DEMO_ORDER` | `D01K900101` | - | [Открыть](sap://object/CLAS/ZCL_DEMO_ORDER) |",
        );
      }),
  );

  it("strictly parses and validates SAP CTS transport keys and sap://transport URLs", () => {
    expect(parseSapTransportKey("DEVK900123")).toBe("DEVK900123");
    expect(parseSapTransportKey("devk900123")).toBe("DEVK900123");
    expect(parseSapTransportKey("  DEVK900123  ")).toBe("DEVK900123");
    expect(parseSapTransportKey("sap://transport/DEVK900123")).toBe("DEVK900123");
    expect(parseSapTransportKey("sap://transport/devk900123")).toBe("DEVK900123");
    expect(parseSapTransportKey("SAP://TRANSPORT/DEVK900123/")).toBe("DEVK900123");
    expect(isSapTransportRequestKey("DEVK900123")).toBe(true);
    expect(isSapTransportRequestKey("sap://transport/devk900123")).toBe(true);

    for (const rejected of [
      "",
      "   ",
      "DEMO-1496",
      "#74",
      "74",
      "$TMP",
      "$NEW_TRANSPORT",
      "sap://transport/DEMO-1496",
      "sap://transport/DEVK900123/extra",
      "sap://transport/DEVK900123?scope=dev_100",
      "sap://transport/DEVK900123#top",
      "sap://transport/%ZZ",
      "sap://object/CLAS/ZCL_DEMO",
    ]) {
      expect(parseSapTransportKey(rejected)).toBeNull();
      expect(isSapTransportRequestKey(rejected)).toBe(false);
    }
  });

  it.effect(
    "rejects non-CTS keys in getIssue without calling bridge.getTransport and normalizes sap://transport keys",
    () =>
      Effect.gen(function* () {
        const receivedKeys: Array<string> = [];
        registerActiveSapTransportTrackerBridge(
          makeFakeBridge({
            getTransport: async (input) => {
              receivedKeys.push(input.key);
              return {
                ...SAMPLE_DETAIL,
                key: input.key,
              };
            },
          }),
        );
        const api = yield* make;

        for (const invalidKey of [
          "DEMO-1496",
          "#74",
          "74",
          "$TMP",
          "$NEW_TRANSPORT",
          "sap://transport/DEMO-1496",
          "sap://transport/DEVK900123/extra",
        ]) {
          const err = yield* Effect.flip(
            api.getIssue({
              cwd: "/repo",
              host: SAP_TRANSPORT_TRACKER_HOST,
              scope: "dev_100",
              key: invalidKey,
            }),
          );
          expect(err).toMatchObject({
            tracker: SAP_TRANSPORT_TRACKER_KIND,
            operation: "getIssue",
            reason: "not-found",
          });
        }
        expect(receivedKeys).toEqual([]);

        const resolved = yield* api.getIssue({
          cwd: "/repo",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev_100",
          key: "sap://transport/devk900123",
        });
        expect(resolved.key).toBe("DEVK900123");
        expect(receivedKeys).toEqual(["DEVK900123"]);
      }),
  );
});
