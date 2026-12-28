import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { IssueTrackerKind } from "@t3tools/contracts/issue";

import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  appendSapTransportProjectBindings,
  deduplicateSapTransportObjects,
  isSapTransportRequestKey,
  isValidSapTransportKey,
  parseSapTransportIssueUrl,
  parseSapTransportKey,
  registerActiveSapTransportTrackerBridge,
  sapTransportIssueUrl,
  type SapTransportDetail,
  type SapTransportListItem,
  type SapTransportTrackerBridge,
  type SapTransportTrackerScope,
} from "./bridge.ts";
import {
  isSapCopyTransport,
  make,
  queryExplicitlyAllowsCopyTransports,
  renderSapTransportMarkdown,
} from "./SapTransportIssueTracker.ts";

const SCOPES: ReadonlyArray<SapTransportTrackerScope> = [
  {
    scope: "dev-100",
    profileId: "dev",
    system: "DEV",
    client: "100",
    label: "DEV (100)",
    user: "DEVUSER",
    env: "DEV",
    writable: true,
  },
  {
    scope: "tst-200",
    profileId: "tst",
    system: "TST",
    client: "200",
    label: "QAS / 200",
    user: "TSTUSER",
    env: "TEST",
    writable: false,
  },
];

const mkItem = (over: Partial<SapTransportListItem> = {}): SapTransportListItem => ({
  key: "DEVK900123",
  title: "Pricing fix",
  status: "D",
  requestType: "K",
  requestTypeLabel: "Workbench",
  owner: "DEVUSER",
  targetSystem: "QAS",
  updatedAt: "2026-07-02T10:00:00Z",
  createdAt: "2026-07-01T10:00:00Z",
  taskCount: 1,
  objectCount: 2,
  isOwn: true,
  ...over,
});

const mkDetail = (over: Partial<SapTransportDetail> = {}): SapTransportDetail => ({
  viewer: "DEVUSER",
  writable: true,
  key: "DEVK900123",
  title: "Pricing fix",
  status: "D",
  requestType: "K",
  requestTypeLabel: "Workbench",
  owner: "DEVUSER",
  targetSystem: "QAS",
  updatedAt: "2026-07-02T10:00:00Z",
  createdAt: "2026-07-01T10:00:00Z",
  tasks: [
    {
      number: "DEVK900124",
      owner: "DEVUSER",
      status: "D",
      description: "Main task",
      objectCount: 1,
    },
  ],
  objects: [
    {
      pgmid: "R3TR",
      object: "CLAS",
      objName: "ZCL_DEMO",
      taskTrkorr: "DEVK900124",
      navigable: true,
    },
    { pgmid: "R3TR", object: "-", objName: "ZCL_DEMO", description: "Demo class" },
  ],
  route: [
    {
      env: "DEV",
      state: "ok",
      rc: 0,
      importedAt: "2026-07-02T10:00:00Z",
      system: "DEV",
      available: true,
      capabilityBlocked: false,
    },
    {
      env: "TEST",
      state: "warning",
      rc: 4,
      importedAt: "2026-07-02T11:00:00Z",
      system: "TST",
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
      capabilityBlocked: true,
    },
  ],
  importHistory: null,
  ...over,
});

function installBridge(over: Partial<SapTransportTrackerBridge> = {}) {
  const bridge: SapTransportTrackerBridge = {
    getScopes: async () => ({ configured: true, scopes: SCOPES }),
    getProjectScopes: async () => ["dev-100"],
    listTransports: async () => ({
      viewer: "DEVUSER",
      items: [
        mkItem({ key: "DEVK900123", title: "Pricing fix", stmsSummary: "STMS: QAS RC=4" }),
        mkItem({
          key: "DEVK900125",
          title: "COPY: hotfix",
          requestType: "T",
          requestTypeLabel: "Transport of Copies",
        }),
      ],
      nextCursor: null,
    }),
    getTransport: async ({ key }) => (key === "DEVK900123" ? mkDetail() : null),
    createTransport: async ({ title }) => ({
      key: "DEVK900999",
      title,
      status: "D",
      owner: "DEVUSER",
    }),
    ...over,
  };
  registerActiveSapTransportTrackerBridge(bridge);
  return bridge;
}

afterEach(() => registerActiveSapTransportTrackerBridge(null));

describe("SapTransportIssueTracker", () => {
  it("parses/builds URLs, CTS keys, copy-transport conventions, and deduplicates E071 objects", () => {
    const url = sapTransportIssueUrl("DEV-100", "devk900123");
    expect(url).toBe(`https://${SAP_TRANSPORT_TRACKER_HOST}/transport/dev-100/DEVK900123`);
    expect(parseSapTransportIssueUrl(new URL(url))).toEqual({
      host: SAP_TRANSPORT_TRACKER_HOST,
      workspace: SAP_TRANSPORT_TRACKER_HOST,
      scope: "dev-100",
      key: "DEVK900123",
    });
    expect(parseSapTransportKey("sap://transport/devk900123")).toBe("DEVK900123");
    expect(parseSapTransportKey("invalid")).toBeNull();
    expect(isSapTransportRequestKey("DEVK900123")).toBe(true);
    expect(isValidSapTransportKey("$TMP")).toBe(false);

    expect(isSapCopyTransport({ requestType: "T", title: "Any" })).toBe(true);
    expect(isSapCopyTransport({ requestType: "K", title: "LT-12 COPY test" })).toBe(true);
    expect(isSapCopyTransport({ requestType: "K", title: "Normal fix" })).toBe(false);
    expect(queryExplicitlyAllowsCopyTransports("copy", "DEVK900125")).toBe(true);
    expect(queryExplicitlyAllowsCopyTransports("DEVK900125", "DEVK900125")).toBe(true);

    const deduped = deduplicateSapTransportObjects(mkDetail().objects);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toMatchObject({
      object: "CLAS",
      objName: "ZCL_DEMO",
      description: "Demo class",
      navigable: true,
    });
  });

  it.effect(
    "probes credentials, lists/filters copy transports, renders markdown, and enforces DEV-only create",
    () =>
      Effect.gen(function* () {
        installBridge();
        const api = yield* make;

        const probe = yield* api.probeCredential({} as never);
        expect(probe.scopes).toEqual([
          { key: "dev-100", name: "DEV" },
          { key: "tst-200", name: "TEST" },
        ]);
        expect(yield* api.getViewer({ cwd: "/w", host: SAP_TRANSPORT_TRACKER_HOST })).toBe(
          "DEVUSER",
        );

        const listed = yield* api.listIssues({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          state: "open",
          involvement: "all",
          sort: "updated",
          limit: 20,
        });
        expect(listed.items.map((i) => i.key)).toEqual(["DEVK900123"]);
        expect(listed.items[0]?.labels.map((l) => l.name)).toContain("STMS: TEST");

        const withCopy = yield* api.listIssues({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          state: "open",
          involvement: "all",
          query: "copy",
          sort: "updated",
          limit: 20,
        });
        expect(withCopy.items.map((i) => i.key)).toEqual(["DEVK900125"]);

        const issue = yield* api.getIssue({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          key: "sap://transport/DEVK900123",
        });
        expect(issue.body).toContain("## Подзадачи");
        expect(issue.body).toContain("## Объекты (E071)");
        expect(issue.body).toContain("[Открыть](sap://object/CLAS/ZCL_DEMO)");
        expect(issue.body).toContain("STMS недоступен по настройкам профиля");

        const badKey = yield* api
          .getIssue({ cwd: "/w", host: SAP_TRANSPORT_TRACKER_HOST, scope: "dev-100", key: "BAD" })
          .pipe(Effect.flip);
        expect(badKey.reason).toBe("not-found");

        const created = yield* api.create!({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          title: "New TR",
          body: "",
          labels: [],
          assignees: [],
        });
        expect(created.key).toBe("DEVK900999");

        const deniedTest = yield* api.create!({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "tst-200",
          title: "Blocked",
          body: "",
          labels: [],
          assignees: [],
        }).pipe(Effect.flip);
        expect(deniedTest.reason).toBe("failed");

        installBridge({ isReadOnlyMode: () => true });
        const deniedRo = yield* api.create!({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          title: "Blocked",
          body: "",
          labels: [],
          assignees: [],
        }).pipe(Effect.flip);
        expect(deniedRo.reason).toBe("failed");
      }),
  );

  it.effect(
    "appends SAP transport project bindings without duplicating explicit bindings and degrades when unconfigured",
    () =>
      Effect.gen(function* () {
        installBridge();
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
            scope: "dev-100",
            accountId: null,
          },
        ];
        expect(
          yield* appendSapTransportProjectBindings({ id: "p1", workspaceRoot: "/w" }, existing),
        ).toEqual(existing);

        registerActiveSapTransportTrackerBridge(null);
        const api = yield* make;
        const err = yield* api
          .getViewer({ cwd: "/w", host: SAP_TRANSPORT_TRACKER_HOST })
          .pipe(Effect.flip);
        expect(err.reason).toBe("unauthenticated");
        expect(
          renderSapTransportMarkdown(
            "dev-100",
            mkDetail({ route: undefined, importHistory: null }),
          ),
        ).toContain("_Данные STMS недоступны._");
      }),
  );

  it.effect(
    "handles partial or missing string fields without throwing undefined.trim() errors",
    () =>
      Effect.gen(function* () {
        const partialItem = {
          key: "DEVK900777",
        } as unknown as SapTransportListItem;
        const partialDetail = {
          key: "DEVK900777",
          tasks: [{}],
          objects: [{}, { objName: "ZCL_PARTIAL" }],
          importHistory: null,
        } as unknown as SapTransportDetail;

        installBridge({
          listTransports: async () => ({
            viewer: "",
            items: [partialItem],
            nextCursor: null,
          }),
          getTransport: async () => partialDetail,
        });
        const api = yield* make;

        const listed = yield* api.listIssues({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          state: "all",
          involvement: "all",
          sort: "updated",
          limit: 20,
        });
        expect(listed.items[0]).toMatchObject({
          key: "DEVK900777",
          title: "DEVK900777",
        });

        const issue = yield* api.getIssue({
          cwd: "/w",
          host: SAP_TRANSPORT_TRACKER_HOST,
          scope: "dev-100",
          key: "DEVK900777",
        });
        expect(issue.title).toBe("DEVK900777");
        expect(issue.body).toContain("## Подзадачи");
        expect(issue.body).toContain("## Объекты (E071)");
        expect(issue.body).not.toContain("undefined");

        expect(deduplicateSapTransportObjects(partialDetail.objects)).toHaveLength(2);
      }),
  );
});
