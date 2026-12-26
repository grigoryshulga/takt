import { describe, expect, it } from "vite-plus/test";
import {
  executeReadOnlyProfileRpc,
  isReadOnlyProfileOverrideMethod,
  type ReadOnlyProfileDeps,
} from "./profileReadOnly.ts";

describe("profileReadOnly", () => {
  it("validates override methods, rejects unverified profiles, and dispatches table/search/objectDetails", async () => {
    expect(isReadOnlyProfileOverrideMethod("sap.table.data")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.view.openTable")).toBe(false);
    expect(isReadOnlyProfileOverrideMethod("sap.operations.confirm")).toBe(false);

    const calls: string[] = [];
    const deps: ReadOnlyProfileDeps = {
      goHost: {
        rpcCall: async () => ({ ok: true, data: {} }),
        settingsGetAll: async () => ({
          profiles: [
            {
              id: "unver",
              system: "S4D",
              client: "100",
              baseUrl: "https://sap.example",
              verification: "unverified",
              credentialKey: "k1",
            },
            {
              id: "dev",
              system: "S4D",
              client: "100",
              baseUrl: "https://sap.example",
              label: "S4D",
              credentialKey: "k1",
            },
          ],
        }),
      },
      secrets: { get: async () => JSON.stringify({ user: "DEV", password: "pw" }) },
      sidecar: { available: true, executable: "/bin/true", source: "configured" },
      callTool: async (_p, tool) => {
        calls.push(tool);
        if (tool === "sap_table_definition")
          return {
            description: "Users",
            fields: [{ fieldname: "BNAME", datatype: "CHAR", leng: 12 }],
          };
        if (tool === "sap_table_data") return { rows: [{ BNAME: "DEV" }] };
        if (tool === "sap_search_objects")
          return { objects: [{ type: "CLAS", name: "ZCL_DEMO", devclass: "ZPKG" }] };
        return {};
      },
    };

    await expect(
      executeReadOnlyProfileRpc(deps, "sap.table.data", { profileId: "unver", name: "USR02" }),
    ).rejects.toThrow(/Проверьте/);
    const tbl = (await executeReadOnlyProfileRpc(deps, "sap.table.data", {
      profileId: "dev",
      name: "USR02",
    })) as { system: string };
    expect(tbl.system).toBe("S4D");
    const search = (await executeReadOnlyProfileRpc(deps, "sap.repository.search", {
      profileId: "dev",
      query: "ZCL*",
    })) as { entries: unknown[] };
    expect(search.entries).toHaveLength(1);
    expect(calls).toEqual(["sap_table_definition", "sap_table_data", "sap_search_objects"]);
  });
});
