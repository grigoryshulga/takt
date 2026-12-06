import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { bridgeCapabilities, bridgeStatusView, type BridgeStatus, type Tool } from "../core/models";
import { BridgeStatusView } from "./BridgeStatusCard";
import { canDismissRecovery } from "./OperationsRecoveryTab";
import { filterOperations } from "./OperationsCatalogTab";

const tools: readonly Tool[] = [
  {
    annotations: { readOnlyHint: true },
    description: "Чтение исходного кода",
    inputSchema: { type: "object" },
    name: "sap_read_source",
  },
  {
    annotations: { readOnlyHint: true },
    description: "Данные таблицы",
    inputSchema: { type: "object" },
    name: "sap_table_data",
  },
  {
    annotations: { readOnlyHint: false },
    description: "Запись исходного кода",
    inputSchema: { type: "object" },
    name: "sap_write_source",
  },
];

describe("operations catalog", () => {
  it("filters read tools by Russian operation name and technical id", () => {
    expect(filterOperations(tools, "read", "исход").map((tool) => tool.name)).toEqual([
      "sap_read_source",
    ]);
    expect(filterOperations(tools, "read", "sap_table_data").map((tool) => tool.name)).toEqual([
      "sap_table_data",
    ]);
    expect(filterOperations(tools, "read", "запись").map((tool) => tool.name)).toEqual([]);
  });

  it("keeps mutations behind their own group", () => {
    expect(filterOperations(tools, "write", "").map((tool) => tool.name)).toEqual([
      "sap_write_source",
    ]);
    expect(filterOperations(tools, "write", "исход").map((tool) => tool.name)).toEqual([
      "sap_write_source",
    ]);
  });
});

describe("recovery reconciliation gate", () => {
  it("requires both a completed SAP read and the explicit checkbox", () => {
    expect(canDismissRecovery(null, true)).toBe(false);
    expect(canDismissRecovery({ reads: null, token: null }, true)).toBe(false);
    expect(canDismissRecovery({ reads: null, token: "review-token" }, false)).toBe(false);
    expect(canDismissRecovery({ reads: null, token: "review-token" }, true)).toBe(true);
  });
});

describe("bridge status", () => {
  it("renders the 19 automatic capabilities and the two manual modules", () => {
    const capabilities = Object.fromEntries(
      bridgeCapabilities.map((capability) => [capability.key, capability.key !== "classWrite"]),
    );
    const status: BridgeStatus = {
      capabilities,
      group: "ZMCP_BRIDGE",
      installed: ["Z_MCP_DELETE_OBJECT", "Z_MCP_CREATE_CLASS_TYPE"],
      missing: [{ name: "Z_MCP_WRITE_CLAS", purpose: "Запись классов" }],
    };
    const view = bridgeStatusView(status);
    expect(view.missing.map((row) => row.key)).toContain("classWrite");
    expect(view.manual.map((row) => row.key)).toEqual([
      "Z_MCP_DELETE_OBJECT",
      "Z_MCP_CREATE_CLASS_TYPE",
    ]);

    const html = renderToStaticMarkup(
      <BridgeStatusView view={view}>
        <span>install-action</span>
      </BridgeStatusView>,
    );
    expect(html).toContain("Запись классов");
    expect(html).toContain("Удаление объектов");
    expect(html).toContain("Создание типа класса");
    expect(html).toContain("install-action");
    expect(html).toContain("Модули");
  });
});
