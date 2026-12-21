import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import {
  SapTransportThreadDialog,
  buildTransportWorktreeName,
  executeSapTransportThreadCreation,
  filterModifiableTransports,
} from "./SapTransportThreadDialog";

function createMockClient(
  handler: (method: string, params: unknown, options?: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test-env",
    getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

describe("SapTransportThreadDialog helpers and pipeline", () => {
  it("filters modifiable transports by number or description", () => {
    const items = [
      { number: "S4DK900142", text: "Pricing exit enhancement" },
      { number: "S4DK900143", text: "FI posting fix" },
    ];
    expect(filterModifiableTransports(items, "")).toHaveLength(2);
    expect(filterModifiableTransports(items, "900142").map((i) => i.number)).toEqual([
      "S4DK900142",
    ]);
    expect(filterModifiableTransports(items, "posting").map((i) => i.number)).toEqual([
      "S4DK900143",
    ]);
  });

  it("derives clean worktree names for existing transports and new Jira requests", () => {
    expect(
      buildTransportWorktreeName({
        mode: "list",
        trkorr: "s4dk900142",
      }),
    ).toBe("S4DK900142");

    expect(
      buildTransportWorktreeName({
        mode: "create",
        draftText: "ERP-42: Pricing fix",
        linkedIssue: { displayKey: "ERP-42" },
      }),
    ).toBe("erp-42");

    expect(
      buildTransportWorktreeName({
        mode: "create",
        draftText: "Custom ABAP fix!",
      }),
    ).toBe("custom-abap-fix");
  });

  it("executes sap.create -> sap.bindTransport -> sap.exportTransportStep loop and returns result", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const progressSteps: string[] = [];

    const client = createMockClient(async (method, params) => {
      calls.push({ method, params });
      if (method === "sap.create") {
        return {
          workspaceId: "ws-tr-1",
          worktreePath: "/repo/.worktrees/s4dk900142",
          branch: "sap/s4dk900142",
        };
      }
      if (method === "sap.bindTransport") {
        return {
          number: "S4DK900142",
          text: "Pricing exit enhancement",
          exportPlan: { id: "plan-1", total: 2, unsupported: 0 },
        };
      }
      if (method === "sap.exportTransportStep") {
        return {
          step: { type: "CLAS", name: "ZCL_PRICING", status: "saved", warnings: [] },
          done: 1,
          total: 2,
        };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    });

    const { result, warnings } = await executeSapTransportThreadCreation({
      client,
      mode: "list",
      profileId: "prof-dev",
      projectId: "proj-1",
      baseBranch: "main",
      selectedTrkorr: "S4DK900142",
      selectedText: "Pricing exit enhancement",
      exportBaseline: true,
      linkedIssue: { tracker: "jira", displayKey: "ERP-55", title: "Pricing" },
      onProgress: (step) => progressSteps.push(step),
    });

    expect(warnings).toEqual([]);
    expect(calls.map((c) => c.method)).toEqual([
      "sap.create",
      "sap.bindTransport",
      "sap.exportTransportStep",
      "sap.exportTransportStep",
    ]);
    expect(calls[0]?.params).toEqual({
      projectId: "proj-1",
      baseBranch: "main",
      profileId: "prof-dev",
      name: "S4DK900142",
    });
    expect(calls[1]?.params).toEqual({
      workspaceId: "ws-tr-1",
      number: "S4DK900142",
    });
    expect(calls[2]?.params).toEqual({
      workspaceId: "ws-tr-1",
      planId: "plan-1",
      index: 0,
    });
    expect(calls[3]?.params).toEqual({
      workspaceId: "ws-tr-1",
      planId: "plan-1",
      index: 1,
    });
    expect(progressSteps).toEqual([
      "Создаём Git-worktree…",
      "Привязываем CTS-запрос…",
      "Выгружаем ABAP-бейзлайн (1 / 2)…",
      "Выгружаем ABAP-бейзлайн (2 / 2)…",
    ]);
    expect(result).toEqual({
      workspaceId: "ws-tr-1",
      worktreePath: "/repo/.worktrees/s4dk900142",
      branch: "sap/s4dk900142",
      trkorr: "S4DK900142",
      description: "Pricing exit enhancement",
      projectId: "proj-1",
      linkedJiraKey: "ERP-55",
    });
  });

  it("executes create mode with sap.create -> sap.createTransport and skips baseline export", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const client = createMockClient(async (method, params) => {
      calls.push({ method, params });
      if (method === "sap.create") {
        return {
          workspaceId: "ws-new-1",
          worktreePath: "/repo/.worktrees/erp-77",
          branch: "sap/erp-77",
        };
      }
      if (method === "sap.createTransport") {
        return { number: "S4DK900999" };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    });

    const { result } = await executeSapTransportThreadCreation({
      client,
      mode: "create",
      profileId: "prof-dev",
      projectId: "proj-1",
      draftText: "ERP-77: New pricing report",
      packageName: "zsd_pricing",
      exportBaseline: true,
      linkedIssue: { tracker: "jira", displayKey: "ERP-77", title: "New pricing report" },
    });

    expect(calls.map((c) => c.method)).toEqual(["sap.create", "sap.createTransport"]);
    expect(calls[1]?.params).toEqual({
      workspaceId: "ws-new-1",
      text: "ERP-77: New pricing report",
      packageName: "ZSD_PRICING",
    });
    expect(result).toEqual({
      workspaceId: "ws-new-1",
      worktreePath: "/repo/.worktrees/erp-77",
      branch: "sap/erp-77",
      trkorr: "S4DK900999",
      description: "ERP-77: New pricing report",
      projectId: "proj-1",
      linkedJiraKey: "ERP-77",
    });
  });

  it("normalizes structured CTS lock warnings from sap.exportTransportStep", async () => {
    const client = createMockClient(async (method) => {
      if (method === "sap.create") {
        return {
          workspaceId: "ws-tr-warn",
          worktreePath: "/repo/.worktrees/s4dk900143",
          branch: "sap/s4dk900143",
        };
      }
      if (method === "sap.bindTransport") {
        return {
          number: "S4DK900143",
          text: "Locked object export",
          exportPlan: { id: "plan-warn", total: 1, unsupported: 0 },
        };
      }
      if (method === "sap.exportTransportStep") {
        return {
          step: {
            type: "CLAS",
            name: "ZCL_LOCKED",
            status: "blocked",
            warnings: [
              "  Текстовое предупреждение  ",
              {
                code: "CTS_LOCKED",
                message: "Объект заблокирован",
                lock: { trkorr: "S4DK900777", owner: "DEV01" },
              },
              {},
            ],
          },
          done: 1,
          total: 1,
        };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    });

    const { warnings } = await executeSapTransportThreadCreation({
      client,
      mode: "list",
      profileId: "prof-dev",
      projectId: "proj-1",
      baseBranch: "main",
      selectedTrkorr: "S4DK900143",
      selectedText: "Locked object export",
      exportBaseline: true,
    });

    expect(warnings).toEqual([
      "Текстовое предупреждение",
      "Объект заблокирован (S4DK900777, DEV01)",
    ]);
  });

  it("renders initial loading state cleanly in SSR", () => {
    const html = renderToStaticMarkup(
      <SapTransportThreadDialog
        client={createMockClient(vi.fn(async () => ({ profiles: [], projects: [] })))}
        connection={{ environmentId: "env-1", httpBaseUrl: "" }}
        onCancel={() => {}}
        onCreated={() => {}}
      />,
    );
    expect(html).toContain("Загружаем профили SAP");
  });
});
