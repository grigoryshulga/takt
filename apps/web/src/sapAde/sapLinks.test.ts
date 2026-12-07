import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useSapStore, type SapApiClient, type SapConnectionConfig } from "@sap-ade/ui";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "../rightPanelStore";
import { resetSapBindingsStoreForTests } from "./sapBindingsStore";
import { dispatchSapLink, isSapMarkdownHref, parseSapUri } from "./sapLinks";

const FORBIDDEN_WRITE_RPCS = new Set([
  "sap.diff.approve",
  "sap.diff.reject",
  "sap.agent.submitReview",
  "sap.operations.confirm",
  "sap.publish.submit",
  "sap.source.submit",
  "sap.taskClose.confirm",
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

    expect(parseSapUri("sap://search/ZSD_*")).toEqual({
      kind: "search",
      query: "ZSD_*",
    });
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
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  it("opens Diff SAP read-only from cold start and never calls any mutating RPC", async () => {
    const calledMethods: string[] = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string) => {
        calledMethods.push(method);
        if (method === "sap.agent.reviewDiff") {
          return {
            token: "tok-1",
            reviewDigest: "dig-1",
            rawText: "--- a/ZCL_ORDER\n+++ b/ZCL_ORDER",
            files: [],
            warnings: [],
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
    expect(calledMethods).toEqual(["sap.agent.reviewDiff"]);
    for (const method of calledMethods) {
      expect(FORBIDDEN_WRITE_RPCS.has(method)).toBe(false);
    }

    const panelState = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panelState?.isOpen).toBe(true);
    expect(panelState?.activeSurfaceId).toBe("sap");

    const slice = useSapStore.getState().byWorkspaceId["ws-cold-1"];
    expect(slice?.activeSurface).toBe("diff");
    expect(slice?.activeDiff?.rawText).toContain("ZCL_ORDER");
    expect(notify).not.toHaveBeenCalled();
  });

  it("queries SE16 table data and preserves where filter on activeTable", async () => {
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string) => {
        if (method === "sap.view.queryTable") {
          return {
            tableName: "VBAK",
            data: { fields: ["VBELN", "KUNNR"], rows: [{ VBELN: "0001", KUNNR: "C100" }] },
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

    const slice = useSapStore.getState().byWorkspaceId["ws-1"];
    expect(slice?.activeSurface).toBe("table");
    expect(slice?.activeTable?.tableName).toBe("VBAK");
    expect((slice?.activeTable as unknown as { where?: string })?.where).toBe("AUART = 'OR'");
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
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeTab).toBe("transports");
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeObjectFilter).toBe("S4DK900142");

    await dispatchSapLink(parseSapUri("sap://worktree/approvals")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.worktreeTab).toBe("approvals");

    await dispatchSapLink(parseSapUri("sap://search/ZSD_*")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.activeSurface).toBe("repository");
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.repositoryInitialQuery).toBe("ZSD_*");

    await dispatchSapLink(parseSapUri("sap://object/CLAS/ZCL_ORDER?view=history")!, ctx);
    expect(useSapStore.getState().byWorkspaceId["ws-nav"]?.historyTarget).toEqual({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
  });
});
