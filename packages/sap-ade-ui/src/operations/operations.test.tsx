import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { createSapApiClient } from "../core/sapApiClient";
import { bridgeCapabilities, bridgeStatusView, type BridgeStatus, type Plan } from "../core/models";
import { BridgeStatusView } from "./BridgeStatusCard";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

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

  it("handles omitted optional arrays on BridgeStatus without throwing", () => {
    const view = bridgeStatusView({} as BridgeStatus);
    expect(view.total).toBe(bridgeCapabilities.length);
    expect(view.available).toBe(0);
    expect(view.allAvailable).toBe(false);
    expect(view.missing).toHaveLength(bridgeCapabilities.length);
    expect(view.manual.every((entry) => entry.status === "не установлен")).toBe(true);
  });

  it("matches bridge.prepareInstall RPC contract", async () => {
    const plan: Plan = { id: "plan-1", name: "sap_write_source", state: "pending", preview: null };
    const client = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async () =>
          new Response(
            JSON.stringify({
              ok: true,
              data: { plan, review: { path: "/tmp/bridge.sapdiff", token: "tok-1" } },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          )) as typeof fetch,
      },
    );

    const bridge = await client.request("sap.bridge.prepareInstall", {
      workspaceId: "ws-1",
      transport: "DEVK900123",
    });
    expect(bridge.plan.id).toBe("plan-1");
    expect(bridge.review?.token).toBe("tok-1");
  });
});
