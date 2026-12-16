import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { createSapApiClient } from "../core/sapApiClient";
import {
  bridgeCapabilities,
  bridgeStatusView,
  type BridgeStatus,
  type Plan,
  type RecoveryPlan,
  type Tool,
} from "../core/models";
import {
  clearRenderedProofsForWorkspace,
  getRenderedProof,
  recordRenderedProof,
} from "../diff/renderedProofRegistry";
import { BridgeStatusView } from "./BridgeStatusCard";
import { canDiscardRecovery, canDismissRecovery } from "./OperationsRecoveryTab";
import { OperationsPlansTab, canConfirmPlan, canSelectPlan } from "./OperationsPlansTab";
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

const recoveryPlan: RecoveryPlan = {
  id: "plan-1",
  name: "sap_delete_object",
  orphaned: true,
  preview: null,
  routeProven: true,
  scope: { workspaceId: "workspace-1" },
  state: "unknown",
  summary: null,
};

describe("recovery reconciliation gate", () => {
  it("requires an orphaned, route-proven plan plus a completed read and checkbox", () => {
    expect(canDismissRecovery(null, null, true)).toBe(false);
    expect(canDismissRecovery(recoveryPlan, { reads: null, token: null }, true)).toBe(false);
    expect(canDismissRecovery(recoveryPlan, { reads: null, token: "review-token" }, false)).toBe(
      false,
    );
    expect(canDismissRecovery(recoveryPlan, { reads: null, token: "review-token" }, true)).toBe(
      true,
    );
    expect(
      canDismissRecovery({ ...recoveryPlan, orphaned: false }, { reads: null, token: "t" }, true),
    ).toBe(false);
    expect(
      canDismissRecovery(
        { ...recoveryPlan, routeProven: false },
        { reads: null, token: "t" },
        true,
      ),
    ).toBe(false);
    expect(
      canDismissRecovery({ ...recoveryPlan, state: "pending" }, { reads: null, token: "t" }, true),
    ).toBe(false);
  });

  it("allows discarding only an orphaned, route-proven pending plan", () => {
    expect(canDiscardRecovery(recoveryPlan)).toBe(false);
    expect(canDiscardRecovery({ ...recoveryPlan, state: "pending" })).toBe(true);
    expect(canDiscardRecovery({ ...recoveryPlan, state: "pending", routeProven: false })).toBe(
      false,
    );
  });
});

describe("operations rendered proof gate", () => {
  it("requires a registered rendered proof and clears uncertainty lockout logic", () => {
    expect(canConfirmPlan(undefined, false)).toBe(false);
    expect(
      canConfirmPlan(
        {
          canApprove: false,
          renderedDigest: "d",
          reviewDigest: "r",
          token: "t",
          workspaceId: "w",
        },
        false,
      ),
    ).toBe(false);
    expect(
      canConfirmPlan(
        {
          canApprove: true,
          renderedDigest: "d",
          reviewDigest: "r",
          token: "t",
          workspaceId: "w",
        },
        false,
      ),
    ).toBe(true);
    expect(
      canConfirmPlan(
        {
          canApprove: true,
          renderedDigest: "d",
          reviewDigest: "r",
          token: "t",
          workspaceId: "w",
        },
        true,
      ),
    ).toBe(false);
    expect(canSelectPlan(true)).toBe(false);
    expect(canSelectPlan(false)).toBe(true);
  });

  it("registers only approvable rendered proofs and clears them per workspace", () => {
    expect(
      recordRenderedProof({
        canApprove: false,
        renderedDigest: "digest-1",
        reviewDigest: "review-1",
        token: "token-1",
        workspaceId: "workspace-1",
      }),
    ).toBe(false);
    expect(getRenderedProof("workspace-1", "token-1")).toBeUndefined();

    expect(
      recordRenderedProof({
        canApprove: true,
        renderedDigest: "digest-2",
        reviewDigest: "review-2",
        token: "token-2",
        workspaceId: "workspace-1",
      }),
    ).toBe(true);
    expect(getRenderedProof("workspace-1", "token-2")?.renderedDigest).toBe("digest-2");
    clearRenderedProofsForWorkspace("workspace-1");
    expect(getRenderedProof("workspace-1", "token-2")).toBeUndefined();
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

  it("handles omitted optional arrays on BridgeStatus without throwing", () => {
    const view = bridgeStatusView({} as BridgeStatus);
    expect(view.total).toBe(bridgeCapabilities.length);
    expect(view.available).toBe(0);
    expect(view.allAvailable).toBe(false);
    expect(view.missing).toHaveLength(bridgeCapabilities.length);
    expect(view.manual.every((entry) => entry.status === "не установлен")).toBe(true);
  });

  it("matches raw-array and flat-plan core RPC contracts for operations and bridge", async () => {
    const plan: Plan = { id: "plan-1", name: "sap_write_source", state: "pending", preview: null };
    const client = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL) => {
          const method = String(input).split("/").at(-1);
          const data =
            method === "sap.operations.catalog"
              ? tools
              : method === "sap.operations.list"
                ? [plan]
                : method === "sap.operations.recovery.list"
                  ? [recoveryPlan]
                  : method === "sap.bridge.prepareInstall"
                    ? { plan, review: { path: "/tmp/bridge.sapdiff", token: "tok-1" } }
                    : plan;
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const catalog = await client.request("sap.operations.catalog", { workspaceId: "ws-1" });
    expect(Array.isArray(catalog)).toBe(true);
    expect(catalog.map((t) => t.name)).toContain("sap_read_source");

    const list = await client.request("sap.operations.list", { workspaceId: "ws-1" });
    expect(Array.isArray(list)).toBe(true);
    expect(list[0]?.id).toBe("plan-1");

    const recovery = await client.request("sap.operations.recovery.list", { workspaceId: "ws-1" });
    expect(Array.isArray(recovery)).toBe(true);
    expect(recovery[0]?.id).toBe("plan-1");

    const previewed = await client.request("sap.operations.preview", {
      workspaceId: "ws-1",
      id: "plan-1",
    });
    expect(previewed.id).toBe("plan-1");

    const bridge = await client.request("sap.bridge.prepareInstall", {
      workspaceId: "ws-1",
      transport: "DEVK900123",
    });
    expect(bridge.plan.id).toBe("plan-1");
    expect(bridge.review?.token).toBe("tok-1");
  });
});

describe("OperationsPlansTab failed_preflight and unknown state fallback (#76)", () => {
  const stubNav = {
    openDiff: () => {},
    openLocalFile: () => {},
    openRepository: () => {},
    openWorktreeTab: () => {},
    refreshShellMetrics: async () => {},
  } as unknown as Parameters<typeof OperationsPlansTab>[0]["nav"];

  const stubClient = createSapApiClient({
    environmentId: "test",
    httpBaseUrl: "https://t3.example",
  });

  const devProfile = {
    id: "dev",
    label: "DEV",
    system: "DEV",
    client: "100",
  } as unknown as Parameters<typeof OperationsPlansTab>[0]["profile"];

  it("renders failed_preflight plan with error badge, structured error details, and without Confirm button", () => {
    const failedPlan: Plan = {
      id: "plan-fp",
      name: "sap_create_transport_task",
      state: "failed_preflight",
      preview: { parentTransport: "DEVK900100" },
      error: {
        code: "OPERATION_UNSUPPORTED",
        message: "Создание задачи в запросе не поддерживается текущим шлюзом.",
        detail: "Целевой запрос DEVK900100 не позволяет автоматическое создание подзадачи.",
        nextAction: "Создайте задачу разработки вручную в SE09.",
        phase: "preflight",
        status: 400,
        mutationMayHaveOccurred: false,
      },
    };

    const html = renderToStaticMarkup(
      <OperationsPlansTab
        client={stubClient}
        initialSelectedId="plan-fp"
        loading={false}
        nav={stubNav}
        onRefresh={() => {}}
        plans={[failedPlan]}
        profile={devProfile}
        refreshing={false}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("Ошибка проверки");
    expect(html).toContain("OPERATION_UNSUPPORTED");
    expect(html).toContain("Создание задачи в запросе не поддерживается текущим шлюзом.");
    expect(html).toContain(
      "Целевой запрос DEVK900100 не позволяет автоматическое создание подзадачи.",
    );
    expect(html).toContain("Создайте задачу разработки вручную в SE09.");
    expect(html).not.toContain(">Подтвердить<");
    expect(html).not.toContain("Повторить с упавшего шага");
    expect(html).toContain("bg-error-surface");
  });

  it("falls back safely on an unknown future plan state without throwing", () => {
    const futurePlan = {
      id: "plan-future",
      name: "sap_write_source",
      state: "future_state" as Plan["state"],
      preview: {},
    } satisfies Plan;

    const html = renderToStaticMarkup(
      <OperationsPlansTab
        client={stubClient}
        initialSelectedId="plan-future"
        loading={false}
        nav={stubNav}
        onRefresh={() => {}}
        plans={[futurePlan]}
        profile={devProfile}
        refreshing={false}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("future_state");
    expect(html).not.toContain(">Подтвердить<");

    const partialErrorPlan: Plan = {
      id: "plan-partial-err",
      name: "sap_write_source",
      state: "partial_stopped",
      preview: {},
      error: {
        code: "ACTIVATION_FAILED",
        message: "Ошибка активации класса.",
      },
    };
    const partialHtml = renderToStaticMarkup(
      <OperationsPlansTab
        client={stubClient}
        initialSelectedId="plan-partial-err"
        loading={false}
        nav={stubNav}
        onRefresh={() => {}}
        plans={[partialErrorPlan]}
        profile={devProfile}
        refreshing={false}
        workspaceId="ws-1"
      />,
    );
    expect(partialHtml).toContain("Ошибка (ACTIVATION_FAILED)");
    expect(partialHtml).not.toContain("Ошибка проверки (ACTIVATION_FAILED)");
  });
});
