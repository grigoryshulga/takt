import type { SapApiClient } from "@sap-ade/ui/api-client";
import { useSapStore } from "@sap-ade/ui/store";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useRightPanelStore } from "../rightPanelStore";
import { dispatchSapLink, parseSapUri } from "./sapLinks";

const envId = EnvironmentId.make("env-where-used-test");
const threadId = ThreadId.make("thread-where-used-test");
const threadRef = { environmentId: envId, threadId };
const connection = { environmentId: envId, httpBaseUrl: "http://127.0.0.1:4100" };

function makeDispatchContext(workspaceId: string, client: SapApiClient) {
  return {
    environmentId: envId,
    threadRef,
    cwd: "/repo/wt-sap",
    readConnection: () => connection,
    readActiveWorkspaceId: () => workspaceId,
    readWorkspaceId: vi.fn(async () => workspaceId),
    notify: vi.fn(),
    createClient: () => client,
  };
}

describe("sap://where-used link dispatch (v2 snippets preservation)", () => {
  beforeEach(() => {
    useSapStore.setState({ byWorkspaceId: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  it("requests contextLines: 3 and preserves snippets[], evidenceStatus, sourceReadError, and sourceLineCount", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params: params ?? {} });
        if (method === "sap.view.openInspector") {
          throw new Error("view unavailable");
        }
        if (method === "sap.whereUsed") {
          return {
            hits: [
              {
                objectType: "CLAS",
                objectName: "ZCL_ORDER_SERVICE",
                include: "ZCL_ORDER_SERVICE=============CM001",
                evidenceStatus: "verified",
                sourceLineCount: 240,
                snippets: [
                  {
                    snippet: "METHOD validate_order_items.\n  lo_val->check_limit( ).\nENDMETHOD.",
                    snippetStartLine: 117,
                    lineNumber: 118,
                  },
                  {
                    snippet:
                      "METHOD release_order.\n  zcl_order_validator=>check_limit( ).\nENDMETHOD.",
                    snippetStartLine: 206,
                    lineNumber: 207,
                  },
                ],
              },
              {
                objectType: "FUGR",
                objectName: "ZFM_CHECK_STOCK",
                evidenceStatus: "source_unavailable",
                sourceReadError: "Исходный код недоступен (объект защищён)",
                snippets: [{ lineNumber: 88 }],
              },
            ],
          };
        }
        return {};
      }) as unknown as SapApiClient["request"],
    };

    const parsed = parseSapUri("sap://where-used/CLAS/ZCL_ORDER_VALIDATOR");
    expect(parsed).not.toBeNull();

    await dispatchSapLink(parsed!, makeDispatchContext("ws-wu", mockClient));

    const whereUsedCall = calls.find((call) => call.method === "sap.whereUsed");
    expect(whereUsedCall).toBeDefined();
    expect(whereUsedCall?.params).toMatchObject({
      workspaceId: "ws-wu",
      name: "ZCL_ORDER_VALIDATOR",
      contextLines: 3,
    });

    const view =
      useSapStore.getState().byWorkspaceId["ws-wu"]?.openViews[
        "whereUsed:CLAS:ZCL_ORDER_VALIDATOR"
      ];
    expect(view?.kind).toBe("inspector");
    if (view?.kind !== "inspector") throw new Error("Expected inspector view");

    expect(view.document.whereUsed?.hits).toEqual([
      {
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        include: "ZCL_ORDER_SERVICE=============CM001",
        evidenceStatus: "verified",
        sourceLineCount: 240,
        snippets: [
          {
            snippet: "METHOD validate_order_items.\n  lo_val->check_limit( ).\nENDMETHOD.",
            snippetStartLine: 117,
            lineNumber: 118,
          },
          {
            snippet: "METHOD release_order.\n  zcl_order_validator=>check_limit( ).\nENDMETHOD.",
            snippetStartLine: 206,
            lineNumber: 207,
          },
        ],
      },
      {
        objectType: "FUGR",
        objectName: "ZFM_CHECK_STOCK",
        evidenceStatus: "source_unavailable",
        sourceReadError: "Исходный код недоступен (объект защищён)",
        snippets: [{ lineNumber: 88 }],
      },
    ]);
  });

  it("wraps legacy flat hit.snippet into snippets[] for backwards compatibility", async () => {
    const mockClient: SapApiClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(async (method: string) => {
        if (method === "sap.view.openInspector") {
          throw new Error("view unavailable");
        }
        if (method === "sap.whereUsed") {
          return {
            hits: [
              {
                objectType: "PROG",
                objectName: "Z_ORDER_REPORT",
                lineNumber: 45,
                snippetStartLine: 42,
                snippet: "IF zcl_order_validator=>check_limit( ) = abap_true.",
              },
            ],
          };
        }
        return {};
      }) as unknown as SapApiClient["request"],
    };

    await dispatchSapLink(
      parseSapUri("sap://where-used/CLAS/ZCL_ORDER_VALIDATOR")!,
      makeDispatchContext("ws-legacy", mockClient),
    );

    const view =
      useSapStore.getState().byWorkspaceId["ws-legacy"]?.openViews[
        "whereUsed:CLAS:ZCL_ORDER_VALIDATOR"
      ];
    expect(view?.kind).toBe("inspector");
    if (view?.kind !== "inspector") throw new Error("Expected inspector view");
    expect(view.document.whereUsed?.hits[0]?.snippets).toEqual([
      {
        snippet: "IF zcl_order_validator=>check_limit( ) = abap_true.",
        snippetStartLine: 42,
        lineNumber: 45,
      },
    ]);
  });
});
