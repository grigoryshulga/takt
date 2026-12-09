import { describe, expect, it, vi } from "vite-plus/test";

import {
  executeReadOnlyProfileRpc,
  isReadOnlyProfileOverrideMethod,
  type ReadOnlyProfileDeps,
} from "./profileReadOnly.ts";

function createDeps(
  overrides: {
    readonly profiles?: readonly Record<string, unknown>[];
    readonly callTool?: ReadOnlyProfileDeps["callTool"];
  } = {},
): ReadOnlyProfileDeps {
  const profiles = overrides.profiles ?? [
    {
      id: "prof-test-800",
      label: "TEST 800",
      system: "TEST",
      client: "800",
      baseUrl: "https://sap-test.local:8443",
      credentialKey: "cred-test-800",
      verification: "verified",
    },
    {
      id: "prof-unverified",
      label: "UNV 900",
      system: "UNV",
      client: "900",
      baseUrl: "https://sap-unv.local:8443",
      credentialKey: "cred-test-800",
      verification: "unverified",
    },
  ];
  return {
    settings: {
      get: vi.fn(async () => undefined),
      getAll: vi.fn(async () => ({ profiles })),
    },
    storage: {
      get: vi.fn(async () => undefined),
    },
    secrets: {
      get: vi.fn(async (key: string) =>
        key === "cred-test-800" ? JSON.stringify({ user: "DEVUSER", password: "secret" }) : null,
      ),
    },
    sidecar: { available: true, executable: "/bin/false", source: "workspace" },
    callTool: overrides.callTool,
  };
}

describe("profileReadOnly", () => {
  it("classifies read-only profile override methods and never allows mutating methods", () => {
    expect(isReadOnlyProfileOverrideMethod("sap.table.data")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.view.openTable")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.repository.search")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.sourceSearch")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.objectDetails")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.classOverview")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.whereUsed")).toBe(true);
    expect(isReadOnlyProfileOverrideMethod("sap.operations.confirm")).toBe(false);
    expect(isReadOnlyProfileOverrideMethod("sap.publish.submit")).toBe(false);
    expect(isReadOnlyProfileOverrideMethod("sap.repository.checkout")).toBe(false);
  });

  it("rejects unknown or unverified profiles", async () => {
    const deps = createDeps({ callTool: vi.fn() });
    await expect(
      executeReadOnlyProfileRpc(deps, "sap.table.data", {
        profileId: "missing-profile",
        name: "MARA",
      }),
    ).rejects.toThrow("не найден");

    await expect(
      executeReadOnlyProfileRpc(deps, "sap.table.data", {
        profileId: "prof-unverified",
        name: "MARA",
      }),
    ).rejects.toThrow("Проверьте выбранный профиль");
  });

  it("executes sap.table.data, sap.view.openTable, sap.repository.search, and sap.sourceSearch against the selected profile", async () => {
    const calls: Array<{ profileId: string; tool: string; args: Record<string, unknown> }> = [];
    const deps = createDeps({
      callTool: async (profile, tool, args) => {
        calls.push({ profileId: profile.id, tool, args });
        if (tool === "sap_table_definition") {
          return {
            name: "MARA",
            description: "General Material Data",
            fields: [{ fieldname: "MATNR", datatype: "CHAR", leng: "18", keyflag: "X" }],
          };
        }
        if (tool === "sap_table_data") {
          return { fields: ["MATNR"], rows: [{ MATNR: "MAT-800" }] };
        }
        if (tool === "sap_search_objects") {
          return {
            objects: [{ type: "CLAS", name: "ZCL_TEST", devclass: "ZPKG", description: "Test" }],
            limitReached: false,
          };
        }
        if (tool === "sap_source_search") {
          return {
            matches: [{ objectType: "CLAS", objectName: "ZCL_TEST", line: 9, text: "SELECT *" }],
            truncated: false,
          };
        }
        return {};
      },
    });

    const tableData = (await executeReadOnlyProfileRpc(deps, "sap.table.data", {
      profileId: "prof-test-800",
      name: "mara",
      where: "MATNR = 'MAT-800'",
      maxRows: 50,
    })) as Record<string, unknown>;
    expect(tableData.system).toBe("TEST");
    expect(tableData.client).toBe("800");
    expect(tableData.profileId).toBe("prof-test-800");

    const openedTable = (await executeReadOnlyProfileRpc(deps, "sap.view.openTable", {
      profileId: "prof-test-800",
      name: "MARA",
      mode: "data",
      where: "MATNR = 'MAT-800'",
      maxRows: 25,
    })) as { document: Record<string, unknown> };
    expect(openedTable.document.tableName).toBe("MARA");
    expect(openedTable.document.profileId).toBe("prof-test-800");
    expect(openedTable.document.system).toBe("TEST");

    const search = (await executeReadOnlyProfileRpc(deps, "sap.repository.search", {
      profileId: "prof-test-800",
      query: "ZCL_*",
      type: "CLAS",
    })) as { entries: Array<{ name: string }> };
    expect(search.entries[0]?.name).toBe("ZCL_TEST");

    const codeSearch = (await executeReadOnlyProfileRpc(deps, "sap.sourceSearch", {
      profileId: "prof-test-800",
      query: "SELECT",
      packages: ["zpkg"],
    })) as { matches: Array<{ lineNumber?: number }> };
    expect(codeSearch.matches[0]?.lineNumber).toBe(10);

    expect(calls.every((call) => call.profileId === "prof-test-800")).toBe(true);
  });
});
