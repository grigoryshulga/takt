import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useSapStore } from "@sap-ade/ui/store";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "../rightPanelStore";
import {
  refreshSapBindingsSummary,
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
} from "./sapBindingsStore";
import {
  DEFAULT_DATAGEN_WEB_BASE_URL,
  dispatchSapLink,
  formatDatagenWebUrl,
  formatSapDocumentTableUri,
  invalidateVerifiedProfilesCache,
  isDatagenPrdStandId,
  isSapMarkdownHref,
  mapWhereUsedRpcHits,
  parseDatagenUri,
  parseSapUri,
  standIdToSapTargetEnv,
  type SapLinkDispatchContext,
} from "./sapLinks";

const UUID_MISSING_PROFILE = "550e8400-e29b-41d4-a716-446655440000";

function makeClient(profiles: readonly Record<string, unknown>[] = []) {
  const calls: string[] = [];
  const client = {
    request: async (method: string) => {
      calls.push(method);
      if (method === "sap.settings") return { profiles };
      if (method === "sap.classOverview") return { name: "ZCL_DEMO", methods: [] };
      if (method === "sap.whereUsed") return { hits: [{ objectType: "PROG", objectName: "ZREP" }] };
      return {};
    },
  };
  return { calls, client: client as never };
}

describe("sapLinks", () => {
  beforeEach(() => {
    invalidateVerifiedProfilesCache();
    resetSapBindingsStoreForTests();
    useRightPanelStore.setState({ byThreadKey: {} });
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
  });

  it("parses active sap:// links and rejects retired legacy diff links", () => {
    expect(isSapMarkdownHref("sap://table/MARA?maxRows=50")).toBe(true);
    expect(parseSapUri("sap://table/MARA?mode=struct")).toMatchObject({
      kind: "table",
      table: "MARA",
      mode: "struct",
    });
    expect(parseSapUri("sap://object/CLAS/ZCL_DEMO?view=overview")).toMatchObject({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_DEMO",
      view: "overview",
    });
    expect(parseSapUri("sap://pr/42")).toMatchObject({ kind: "pr", prNumber: 42 });
    expect(parseSapUri("sap://reviewDiff/abc")).toBeNull();
    expect(parseSapUri("sap://operations/diff/op-1")).toBeNull();
    expect(parseSapUri("sap://publish/diff/pub-1")).toBeNull();
  });

  it("switches right panel locally without calling retired sap.view.open* RPCs", async () => {
    const { calls, client } = makeClient();
    const ctx: SapLinkDispatchContext = {
      environmentId: EnvironmentId.make("env-1"),
      threadRef: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") },
      cwd: "/tmp/wt",
      readConnection: () => ({ environmentId: "env-1", httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-1",
      readWorkspaceId: async () => "ws-1",
      notify: vi.fn(),
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://table/MARA")!, ctx);
    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_DEMO")!, ctx);
    await dispatchSapLink(parseSapUri("sap://where-used/CLAS/ZCL_DEMO")!, ctx);

    expect(calls.some((m) => m.startsWith("sap.view.open"))).toBe(false);
    expect(calls).toContain("sap.classOverview");
    expect(calls).toContain("sap.whereUsed");
    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-1");
  });

  it("maps where-used RPC hits cleanly", () => {
    const hits = mapWhereUsedRpcHits([
      { objectType: "PROG", objectName: "ZREP", line: 12, snippet: "WRITE 'OK'." },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.objectName).toBe("ZREP");
  });

  it("opens CTS tab directly without opening an empty main SAP tab when SAP tab was never mounted (scenario 1)", async () => {
    const envId = EnvironmentId.make("env-tr-1");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-1") };
    const { client } = makeClient([
      { id: "prof-dev", label: "DEV", system: "DEV", client: "100", baseUrl: "https://sap.local" },
    ]);
    const notify = vi.fn();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      workspaceId: "ws-pr",
      profileId: "prof-dev",
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      notify,
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    expect(panel?.isOpen).toBe(true);
    expect(panel?.surfaces.some((s) => s.kind === "sap")).toBe(false);
    expect(panel?.surfaces).toEqual([
      expect.objectContaining({
        id: "sap-view:transport:DEVK900142@prof-dev",
        kind: "sap-view",
        title: "CTS DEVK900142",
      }),
    ]);
    expect(panel?.activeSurfaceId).toBe("sap-view:transport:DEVK900142@prof-dev");
    expect(
      useSapStore.getState().byWorkspaceId["ws-pr"]?.openViews["transport:DEVK900142@prof-dev"],
    ).toBeDefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("prefers explicit context.workspaceId over another active SAP workspace (scenario 2)", async () => {
    const envId = EnvironmentId.make("env-tr-2");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-2") };
    const { client } = makeClient();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      workspaceId: "ws-pr",
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-other",
      readWorkspaceId: async () => "ws-other",
      notify: vi.fn(),
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-pr");
    expect(
      useSapStore.getState().byWorkspaceId["ws-pr"]?.openViews["transport:DEVK900142"],
    ).toBeDefined();
    expect(useSapStore.getState().byWorkspaceId["ws-other"]).toBeUndefined();
  });

  it("propagates context.profileId when PR profile differs from active profile (scenario 5)", async () => {
    const envId = EnvironmentId.make("env-tr-5");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-5") };
    const { client } = makeClient([
      {
        id: "prof-active",
        label: "DEV",
        system: "DEV",
        client: "100",
        baseUrl: "https://sap.local",
      },
      { id: "prof-pr", label: "TEST", system: "TEST", client: "200", baseUrl: "https://sap.local" },
    ]);
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      workspaceId: "ws-pr",
      profileId: "prof-pr",
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-pr",
      readWorkspaceId: async () => "ws-pr",
      notify: vi.fn(),
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    const view =
      useSapStore.getState().byWorkspaceId["ws-pr"]?.openViews["transport:DEVK900142@prof-pr"];
    expect(view).toMatchObject({ kind: "transport", trkorr: "DEVK900142", profileId: "prof-pr" });
  });

  it("focuses existing CTS tab without duplicating on repeated click (scenario 6)", async () => {
    const envId = EnvironmentId.make("env-tr-6");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-6") };
    const { client } = makeClient();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      workspaceId: "ws-pr",
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      notify: vi.fn(),
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);
    useRightPanelStore.getState().open(threadRef, "files");
    expect(
      useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.activeSurfaceId,
    ).not.toBe("sap-view:transport:DEVK900142");

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const transportTabs =
      panel?.surfaces.filter((s) => s.id === "sap-view:transport:DEVK900142") ?? [];
    expect(transportTabs).toHaveLength(1);
    expect(panel?.activeSurfaceId).toBe("sap-view:transport:DEVK900142");
  });

  it("notifies without raw UUID and does not switch active workspace on profile resolution failure (scenario 7)", async () => {
    const envId = EnvironmentId.make("env-tr-7");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-7") };
    useSapStore.getState().setActiveWorkspace("ws-existing");
    const { client } = makeClient([
      { id: "prof-dev", label: "DEV", system: "DEV", client: "100", baseUrl: "https://sap.local" },
    ]);
    const notify = vi.fn();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      workspaceId: "ws-pr",
      profileId: UUID_MISSING_PROFILE,
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-existing",
      readWorkspaceId: async () => "ws-existing",
      notify,
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: expect.any(String),
      }),
    );
    const body = String(notify.mock.calls[0]?.[0]?.body ?? "");
    expect(body).not.toContain(UUID_MISSING_PROFILE);
    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-existing");
    expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toBeUndefined();
  });

  it("notifies explicitly without touching any foreign workspace when workspaceId is missing (scenario 8)", async () => {
    const envId = EnvironmentId.make("env-tr-8");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-tr-8") };
    const { client } = makeClient();
    const notify = vi.fn();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      notify,
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://transport/DEVK900142")!, ctx);

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "error",
        body: expect.any(String),
      }),
    );
    expect(useSapStore.getState().activeWorkspaceId).toBeNull();
    expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toBeUndefined();
  });

  it("resolves workspaceId from thread SAP binding when clicking sap://object from Issue card without SAP tab opened (#318)", async () => {
    const envId = EnvironmentId.make("env-issue-1");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-bound-issue") };
    const connection = { environmentId: envId, httpBaseUrl: "http://127.0.0.1:0" };
    setSapBindingsStoreDepsForTests({
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              [threadRef.threadId]: {
                threadId: threadRef.threadId,
                workspaceId: "ws-bound",
                profileId: "prof-dev",
                systemId: "DEV",
                client: "100",
                environmentTone: "dev",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    await refreshSapBindingsSummary(envId, connection);

    const { calls, client } = makeClient([
      { id: "prof-dev", label: "DEV", system: "DEV", client: "100", baseUrl: "https://sap.local" },
    ]);
    const notify = vi.fn();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      readConnection: () => connection,
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      notify,
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_DEMO")!, ctx);

    expect(notify).not.toHaveBeenCalled();
    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-bound");
    expect(calls).toContain("sap.classOverview");
  });

  it("falls back to verified SAP profile for read-only sap://object link when cwd and activeWorkspaceId are absent (#318)", async () => {
    const envId = EnvironmentId.make("env-issue-2");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("t-unbound-issue") };
    const { calls, client } = makeClient([
      { id: "prof-dev", label: "DEV", system: "DEV", client: "100", baseUrl: "https://sap.local" },
    ]);
    const notify = vi.fn();
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef,
      cwd: undefined,
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => null,
      readWorkspaceId: async () => null,
      notify,
      createClient: () => client,
    };

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_DEMO?profile=DEV")!, ctx);

    expect(notify).not.toHaveBeenCalled();
    expect(useSapStore.getState().activeWorkspaceId).toBe("sap-readonly:prof-dev");
    expect(calls).toContain("sap.settings");
    expect(calls).toContain("sap.classOverview");
  });

  it("parses datagen:// links, formats external URLs, and rejects malformed URIs", () => {
    const runUuid = "019412f0-9900-7000-8000-000000000777";
    expect(isSapMarkdownHref(`datagen://run/${runUuid}?stand=rd0-800`)).toBe(true);
    expect(isSapMarkdownHref("datagen://scenario/paid-pickup@2?stand=rt0-800&team=logistics")).toBe(
      true,
    );
    expect(isSapMarkdownHref("datagen://stand/rd0-800")).toBe(true);
    expect(isSapMarkdownHref("datagen://run/not-a-uuid")).toBe(false);
    expect(isSapMarkdownHref("datagen://scenario/../escape")).toBe(false);
    expect(isSapMarkdownHref("datagen://unknown/123")).toBe(false);

    const parsedRun = parseDatagenUri(`datagen://run/${runUuid}?stand=rd0-800`);
    expect(parsedRun).toEqual({ kind: "datagen-run", runId: runUuid, standId: "rd0-800" });
    expect(formatDatagenWebUrl(parsedRun!)).toBe(
      `${DEFAULT_DATAGEN_WEB_BASE_URL}/runs/${runUuid}?stand=rd0-800`,
    );

    const parsedScenario = parseDatagenUri(
      "datagen://scenario/paid-pickup@2?stand=rt0-800&team=team-logistics",
    );
    expect(parsedScenario).toEqual({
      kind: "datagen-scenario",
      slug: "paid-pickup",
      version: 2,
      standId: "rt0-800",
      team: "team-logistics",
    });
    expect(formatDatagenWebUrl(parsedScenario!)).toBe(
      `${DEFAULT_DATAGEN_WEB_BASE_URL}/scenarios/paid-pickup?stand=rt0-800&team=team-logistics&version=2&launch=1`,
    );

    const parsedStand = parseDatagenUri("datagen://stand/rt0-800");
    expect(parsedStand).toEqual({ kind: "datagen-stand", standId: "rt0-800" });
    expect(formatDatagenWebUrl(parsedStand!)).toBe(
      `${DEFAULT_DATAGEN_WEB_BASE_URL}/stands/rt0-800`,
    );

    expect(isDatagenPrdStandId("rp0-800")).toBe(true);
    expect(isDatagenPrdStandId("p01-800")).toBe(true);
    expect(isDatagenPrdStandId("ewm-lab-01")).toBe(false);
    expect(formatDatagenWebUrl({ kind: "datagen-run", runId: runUuid, standId: "rp0-800" })).toBe(
      `${DEFAULT_DATAGEN_WEB_BASE_URL}/runs/${runUuid}`,
    );
  });

  it("propagates targetEnv on sap://table/ and builds ALPHA10 document links fail-closed", async () => {
    expect(standIdToSapTargetEnv("rd0-800")).toBe("DEV_DATA");
    expect(standIdToSapTargetEnv("rt0-800")).toBe("TEST");
    expect(standIdToSapTargetEnv("rs0-800")).toBe("SAND");
    expect(standIdToSapTargetEnv("rp0-800")).toBeUndefined();
    expect(standIdToSapTargetEnv("erp-prd-800")).toBeUndefined();

    const vbakUri = formatSapDocumentTableUri("SALE_ORDER", "20030068", "rd0-800");
    expect(vbakUri).toBe("sap://table/VBAK?where=VBELN+%3D+%270020030068%27&targetEnv=DEV_DATA");
    const likpTestUri = formatSapDocumentTableUri("OUTBOUND_DELIVERY", "80014520", "rt0-800");
    expect(likpTestUri).toBe("sap://table/LIKP?where=VBELN+%3D+%270080014520%27&targetEnv=TEST");
    const huUri = formatSapDocumentTableUri("HANDLING_UNIT", "1000045120", "rd0-800");
    expect(huUri).toBe(
      "sap://table/VEKP?where=EXIDV+%3D+%2700000000001000045120%27&targetEnv=DEV_DATA",
    );

    const parsed = parseSapUri(likpTestUri!);
    expect(parsed).toMatchObject({
      kind: "table",
      table: "LIKP",
      where: "VBELN = '0080014520'",
      targetEnv: "TEST",
    });

    const { client } = makeClient();
    const envId = EnvironmentId.make("env-table-1");
    const ctx: SapLinkDispatchContext = {
      environmentId: envId,
      threadRef: { environmentId: envId, threadId: ThreadId.make("t-table-1") },
      cwd: "/tmp/wt",
      readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-1",
      readWorkspaceId: async () => "ws-1",
      notify: vi.fn(),
      createClient: () => client,
    };
    await dispatchSapLink(parsed!, ctx);
    const openTable = Object.values(
      useSapStore.getState().byWorkspaceId["ws-1"]?.openViews ?? {},
    ).find((v) => v.kind === "table");
    expect(openTable).toMatchObject({
      kind: "table",
      document: {
        tableName: "LIKP",
        where: "VBELN = '0080014520'",
        targetEnv: "TEST",
      },
    });
  });
});
