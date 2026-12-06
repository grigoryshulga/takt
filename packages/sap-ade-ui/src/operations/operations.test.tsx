import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import {
  bridgeCapabilities,
  bridgeStatusView,
  type BridgeStatus,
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
import { canConfirmPlan, canSelectPlan } from "./OperationsPlansTab";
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
});
