import { useSapStore } from "@sap-ade/ui/store";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchSapLink,
  isSapMarkdownHref,
  mapWhereUsedRpcHits,
  parseSapUri,
  type SapLinkDispatchContext,
} from "./sapLinks";

describe("sapLinks", () => {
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
    const calls: string[] = [];
    const ctx: SapLinkDispatchContext = {
      environmentId: EnvironmentId.make("env-1"),
      threadRef: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") },
      cwd: "/tmp/wt",
      readConnection: () => ({ environmentId: "env-1", httpBaseUrl: "" }),
      readActiveWorkspaceId: () => "ws-1",
      readWorkspaceId: async () => "ws-1",
      notify: vi.fn(),
      createClient: () =>
        ({
          request: async (method: string) => {
            calls.push(method);
            if (method === "sap.classOverview") return { name: "ZCL_DEMO", methods: [] };
            if (method === "sap.whereUsed")
              return { hits: [{ objectType: "PROG", objectName: "ZREP" }] };
            return {};
          },
        }) as never,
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
});
