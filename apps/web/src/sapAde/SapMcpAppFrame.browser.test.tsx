/* oxlint-disable t3code/no-mock-soup-in-tests -- Browser test isolates MCP tool commands and sap:// dispatch without a live SAP server */
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { resetDatagenScenarioTitleCache } from "./datagenScenarioTitles";
import { sapMcpAppCollapseStore } from "./sapMcpAppCollapseStore";
import { clearHydratedSapToolResultCache } from "./useHydratedSapToolResult";

const mocks = vi.hoisted(() => ({
  toolCalls: [] as Array<{ readonly name: string; readonly arguments: unknown }>,
  dispatchedLinks: [] as Array<unknown>,
  turnItemDetailById: {} as Record<
    string,
    {
      readonly isPending?: boolean;
      readonly item?: {
        readonly type: "dynamic_tool";
        readonly status?: string;
        readonly input?: unknown;
        readonly output?: { readonly result?: unknown };
      };
    }
  >,
  callToolResponder: null as ((name: string, args: unknown) => Promise<unknown> | unknown) | null,
  postSapRpcJsonResponder: null as
    | ((method: string, body: unknown) => Promise<unknown> | unknown)
    | null,
}));

const resetMocks = () => {
  sapMcpAppCollapseStore.clear();
  clearHydratedSapToolResultCache();
  resetDatagenScenarioTitleCache();
  mocks.toolCalls = [];
  mocks.dispatchedLinks = [];
  mocks.turnItemDetailById = {};
  mocks.callToolResponder = null;
  mocks.postSapRpcJsonResponder = null;
};

vi.mock(import("~/sapAde/sapRuntime"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    readSapAdeConnection: () =>
      mocks.postSapRpcJsonResponder
        ? { environmentId: "env-1" as EnvironmentId, httpBaseUrl: "http://localhost" }
        : null,
    readSapActiveWorkspaceId: () => "ws-1",
    postSapRpcJson: async (_conn: unknown, method: string, body: unknown) =>
      mocks.postSapRpcJsonResponder
        ? await mocks.postSapRpcJsonResponder(method, body)
        : { ok: false },
  };
});

vi.mock(import("~/sapAde/sapLinks"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    dispatchSapLink: async (parsed: unknown) => {
      mocks.dispatchedLinks.push(parsed);
    },
  };
});

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => async (payload: { readonly input?: Record<string, unknown> }) => {
    const name = String(payload?.input?.name ?? "");
    const args = payload?.input?.arguments;
    mocks.toolCalls.push({ name, arguments: args });
    const value = mocks.callToolResponder
      ? await mocks.callToolResponder(name, args)
      : { content: [], structuredContent: { ok: true } };
    return { _tag: "Success" as const, value };
  }) as never,
}));

vi.mock(import("~/state/queries"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useTurnItemDetail: ((params: { readonly itemId: string }) => {
      const entry = mocks.turnItemDetailById[params.itemId];
      return {
        data: entry?.item ? { item: entry.item } : undefined,
        isPending: entry?.isPending ?? false,
        isError: false,
        error: null,
        refresh: vi.fn(),
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useTimelineVisibleTurnItems: (() => []) as never,
    readThreadShell: (() => undefined) as never,
  };
});

import { SapMcpAppFrame } from "./SapMcpAppFrame";

const ENV_ID = EnvironmentId.make("env-sap-1");
const THREAD_ID = ThreadId.make("thread-sap-1");

async function mountApp(
  itemId: string,
  resourceUri: string,
  tool: string,
  structuredContent: Record<string, unknown>,
  options?: {
    readonly input?: Record<string, unknown>;
    readonly onSendMessage?: (text: string) => Promise<void>;
  },
) {
  mocks.turnItemDetailById[itemId] = {
    item: {
      type: "dynamic_tool",
      status: "completed",
      input: options?.input ?? {},
      output: { result: { content: [], structuredContent } },
    },
  };
  return render(
    <TooltipProvider>
      <SapMcpAppFrame
        app={{ attachmentId: `att-${itemId}`, server: "sap-ade", tool, resourceUri }}
        conversationThreadId={THREAD_ID}
        environmentId={ENV_ID}
        itemId={TurnItemId.make(itemId)}
        onSendMessage={options?.onSendMessage}
        revision="1"
        threadId={THREAD_ID}
      />
    </TooltipProvider>,
  );
}

describe("SapMcpAppFrame native React widgets (0 iframes)", () => {
  it("renders #136 HITL card (ROLLBACK-only + 15m TTL allowance) and executes sap_ui_confirm_code_execute", async () => {
    resetMocks();
    mocks.callToolResponder = () => ({
      content: [],
      structuredContent: { status: "executed", result: { EV_SUBRC: 0 } },
    });

    await using screen = await mountApp(
      "item-code-rollback",
      "ui://sap-ade/code-exec",
      "sap_code_execute",
      {
        executionId: "exec-1",
        confirmationToken: "tok-1234567890abcdef",
        effectiveCodeDigest: "sha256:abcdef1234567890",
        mode: "call",
        purpose: "Проверить чтение заголовка заказа в DEV",
        functionName: "Z_CHECK_ORDER",
        commit: false,
        targetEnv: "DEV",
        status: "pending_confirmation",
      },
    );

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(
      screen.container.querySelector('[data-slot="sap-code-exec-rollback-badge"]'),
    ).not.toBeNull();
    expect(screen.container.textContent).toContain("Z_CHECK_ORDER");
    expect(screen.container.textContent).toContain("sha256:abcdef1234567890");

    const allowanceBox = screen.container.querySelector<HTMLInputElement>(
      '[data-slot="sap-code-exec-allowance-checkbox"]',
    )!;
    await userEvent.click(allowanceBox);
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-code-exec-confirm"]')!,
    );

    expect(mocks.toolCalls).toEqual([
      {
        name: "sap_ui_confirm_code_execute",
        arguments: {
          executionId: "exec-1",
          effectiveCodeDigest: "sha256:abcdef1234567890",
          confirmationToken: "tok-1234567890abcdef",
          grantObjectAllowance: true,
        },
      },
    ]);
    expect(screen.container.querySelector('[data-slot="sap-code-exec-executed"]')).not.toBeNull();
    expect(screen.container.textContent).toContain("EV_SUBRC");
  });

  it("enforces mandatory double confirmation for #136 DB COMMIT and supports dismiss", async () => {
    resetMocks();
    await using screen = await mountApp(
      "item-code-commit",
      "ui://sap-ade/code-exec",
      "sap_code_execute",
      {
        executionId: "exec-2",
        confirmationToken: "tok-fedcba0987654321",
        effectiveCodeDigest: "sha256:9999888877776666",
        mode: "snippet",
        purpose: "Обновить тестовую запись в DEV",
        codeFragment: "UPDATE ztest SET flag = 'X'.",
        commit: true,
        targetEnv: "DEV",
        status: "pending_confirmation",
      },
    );

    expect(
      screen.container.querySelector('[data-slot="sap-code-exec-commit-badge"]'),
    ).not.toBeNull();
    const confirmBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-code-exec-confirm"]',
    )!;
    expect(confirmBtn.disabled).toBe(true);

    const ackBox = screen.container.querySelector<HTMLInputElement>(
      '[data-slot="sap-code-exec-commit-checkbox"]',
    )!;
    await userEvent.click(ackBox);
    expect(confirmBtn.disabled).toBe(false);

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-code-exec-dismiss"]')!,
    );
    expect(mocks.toolCalls).toEqual([
      {
        name: "sap_ui_dismiss_code_execute",
        arguments: {
          executionId: "exec-2",
          confirmationToken: "tok-fedcba0987654321",
        },
      },
    ]);
    expect(screen.container.querySelector('[data-slot="sap-code-exec-dismissed"]')).not.toBeNull();
  });

  it("renders native atc-report with P1/P2/P3 filtering and sap:// link dispatch", async () => {
    resetMocks();
    const sendMsg = vi.fn(async () => {});
    await using screen = await mountApp(
      "item-atc",
      "ui://sap-ade/atc-report",
      "sap_atc_check",
      {
        env: "DEV",
        variant: "DEFAULT",
        summary: { p1: 1, p2: 1, p3: 0, total: 2 },
        findings: [
          {
            id: "f1",
            priority: "P1",
            objectType: "CLAS",
            objectName: "ZCL_DEMO",
            line: 42,
            message: "SQL injection risk",
          },
          {
            id: "f2",
            priority: "P2",
            objectType: "CLAS",
            objectName: "ZCL_DEMO",
            line: 88,
            message: "Unused variable",
          },
        ],
      },
      { onSendMessage: sendMsg },
    );

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.container.textContent).toContain("SQL injection risk");
    expect(screen.container.textContent).toContain("Unused variable");

    const p1Btn = Array.from(screen.container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "P1",
    )!;
    await userEvent.click(p1Btn);
    expect(screen.container.textContent).toContain("SQL injection risk");
    expect(screen.container.textContent).not.toContain("Unused variable");
  });

  it("renders native benchmark comparison table and calls sap_ui_benchmark_rerun", async () => {
    resetMocks();
    mocks.callToolResponder = () => ({
      content: [],
      structuredContent: {
        tableName: "BKPF",
        variants: [
          {
            name: "Indexed",
            p50Ms: 9.5,
            p95Ms: 14.0,
            speedup: 4.2,
            indexCoverage: "BKPF~0",
            isWinner: true,
          },
        ],
      },
    });

    await using screen = await mountApp(
      "item-bench",
      "ui://sap-ade/benchmark",
      "sap_query_benchmark",
      {
        tableName: "BKPF",
        rerunArgs: { benchmarkId: "bm-1" },
        variants: [
          { name: "Baseline", p50Ms: 42.0, p95Ms: 60.0, indexCoverage: "FULL SCAN" },
          {
            name: "Indexed",
            p50Ms: 12.0,
            p95Ms: 18.0,
            speedup: 3.5,
            indexCoverage: "BKPF~0",
            isWinner: true,
          },
        ],
      },
    );

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.container.textContent).toContain("BKPF~0");
    expect(screen.container.textContent).toContain("3.50×");

    const rerunBtn = Array.from(screen.container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Повторить"),
    )!;
    await userEvent.click(rerunBtn);
    expect(mocks.toolCalls).toEqual([
      { name: "sap_ui_benchmark_rerun", arguments: { benchmarkId: "bm-1" } },
    ]);
    expect(screen.container.textContent).toContain("9.5 мс");
  });

  it("renders native where-used and table-preview widgets with zero iframes", async () => {
    resetMocks();
    await using screen = await mountApp("item-wu", "ui://sap-ade/where-used", "sap_where_used", {
      targetName: "ZCL_ORDER",
      total: 1,
      usages: [
        {
          objectType: "PROG",
          objectName: "ZREP_SALES",
          line: 15,
          snippet: "CALL METHOD zcl_order=>run.",
        },
      ],
    });

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.container.textContent).toContain("ZREP_SALES");
  });

  it("renders native Datagen run-card with ALPHA10 sap://table links and callAppTool cleanup/inspect", async () => {
    resetMocks();
    const runId = "019412f0-9900-7000-8000-000000000777";
    mocks.callToolResponder = (name) =>
      name === "datagen_cleanup"
        ? {
            content: [],
            structuredContent: {
              dryRun: false,
              status: "SUCCEEDED",
              summary: { total: 1, planned: 0, cleaned: 1, skipped: 0, failed: 0 },
              actions: [],
            },
          }
        : {
            content: [],
            structuredContent: {
              stateHash: "deadbeef12345678",
              blockers: [],
              availableTransitions: ["dlv.create"],
              documents: [],
            },
          };

    await using screen = await mountApp(
      "item-dg-run",
      "ui://datagen/run-card",
      "datagen_scenario_run",
      {
        id: runId,
        standId: "rt0-800",
        scenarioId: "paid-pickup-1024",
        status: "SUCCEEDED",
        steps: [{ id: "s1", op: "sd.create_order", state: "SUCCEEDED", document: "20030068" }],
        documents: [{ id: "d1", type: "SALE_ORDER", number: "20030068", origin: "SYNTHETIC" }],
      },
    );

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    const text = screen.container.textContent ?? "";
    expect(text).toContain("paid-pickup-1024");
    expect(text).toContain("rt0-800");
    expect(text).not.toMatch(/[()·•]|ZTDTG_/);

    const docBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="datagen-doc-link"]',
    )!;
    await userEvent.click(docBtn);
    expect(mocks.dispatchedLinks).toEqual([
      expect.objectContaining({
        kind: "table",
        table: "VBAK",
        where: "VBELN = '0020030068'",
        targetEnv: "TEST",
      }),
    ]);

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-slot="datagen-run-cleanup-btn"]')!,
    );
    expect(mocks.toolCalls).toContainEqual({
      name: "datagen_cleanup",
      arguments: { runId, standId: "rt0-800", dryRun: false, scope: "synthetic_only" },
    });
    expect(
      screen.container.querySelector('[data-slot="datagen-run-cleanup-notice"]'),
    ).not.toBeNull();

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-slot="datagen-run-inspect-btn"]')!,
    );
    expect(mocks.toolCalls).toContainEqual({
      name: "datagen_inspect",
      arguments: { runId, standId: "rt0-800" },
    });
    expect(
      screen.container.querySelector('[data-slot="datagen-run-inspect-inline"]'),
    ).not.toBeNull();
  });

  it("renders native Datagen cleanup-card with honest Защищён badge and executes cleanup from dryRun", async () => {
    resetMocks();
    const runId = "019412f0-9900-7000-8000-000000000888";
    mocks.callToolResponder = () => ({
      content: [],
      structuredContent: {
        dryRun: false,
        status: "PARTIAL",
        summary: { total: 2, planned: 0, cleaned: 1, skipped: 1, failed: 0 },
        actions: [
          {
            sequence: 1,
            step: "ORDER_REJECT",
            documentType: "SALE_ORDER",
            documentNumber: "20030068",
            origin: "SYNTHETIC",
            status: "SUCCEEDED",
          },
          {
            sequence: 2,
            step: "ACPT_SKIP",
            documentType: "ACCEPTANCE_ACT",
            documentNumber: "INV-42",
            origin: "ADOPTED",
            status: "SKIPPED",
          },
        ],
      },
    });

    await using screen = await mountApp(
      "item-dg-cleanup",
      "ui://datagen/cleanup-card",
      "datagen_cleanup",
      {
        dryRun: true,
        status: "PLANNED",
        summary: { total: 2, planned: 1, cleaned: 0, skipped: 1, failed: 0 },
        actions: [
          {
            sequence: 1,
            step: "ORDER_REJECT",
            documentType: "SALE_ORDER",
            documentNumber: "20030068",
            origin: "SYNTHETIC",
            status: "PLANNED",
          },
          {
            sequence: 2,
            step: "ACPT_SKIP",
            documentType: "ACCEPTANCE_ACT",
            documentNumber: "INV-42",
            origin: "ADOPTED",
            status: "SKIPPED",
          },
        ],
      },
      { input: { runId, standId: "rd0-800", dryRun: true } },
    );

    expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.container.textContent).toContain("Защищён");
    expect(screen.container.textContent).not.toMatch(/[()·•]|ZTDTG_/);

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="datagen-cleanup-execute-btn"]',
      )!,
    );
    expect(mocks.toolCalls).toEqual([
      {
        name: "datagen_cleanup",
        arguments: { runId, standId: "rd0-800", dryRun: false, scope: "synthetic_only" },
      },
    ]);
    expect(screen.container.textContent).toContain("Очищен");
    expect(screen.container.textContent).toContain("Защищён");
  });

  it("renders native Datagen inspect, catalog, and scenarios cards cleanly with zero forbidden copy", async () => {
    resetMocks();
    await using inspectScreen = await mountApp(
      "item-dg-inspect",
      "ui://datagen/inspect-card",
      "datagen_inspect",
      {
        stateHash: "hash1234567890",
        controlPlane: { mode: "EWM" },
        documents: [{ id: "d1", type: "OUTBOUND_DELIVERY", number: "80014520" }],
        markingSummary: { status: "READY", totalCodes: 4, scannedCodes: 4 },
        blockers: [{ code: "EWM_LOCKED", message: "Поставка заблокирована" }],
        availableTransitions: ["dlv.post_goods_issue"],
      },
      { input: { standId: "rd0-800", target: { type: "delivery", number: "80014520" } } },
    );
    expect(inspectScreen.container.querySelectorAll("iframe")).toHaveLength(0);
    expect(inspectScreen.container.textContent).toContain("hash1234567890");
    expect(inspectScreen.container.textContent).toContain("EWM_LOCKED");
    expect(inspectScreen.container.textContent).toContain("dlv.post_goods_issue");
    expect(inspectScreen.container.textContent).not.toMatch(/[()·•]|ZTDTG_/);

    await using catalogScreen = await mountApp(
      "item-dg-catalog",
      "ui://datagen/catalog-card",
      "datagen_catalog",
      {
        environment: {
          systemId: "RD0",
          client: "800",
          isolated: true,
          flags: { WRITE_ENABLED: true, CLEANUP_ENABLED: false, EWM_ENABLED: true },
        },
        operations: [{ id: "sd.create_order", description: "Создать заказ", reversible: true }],
      },
      { input: { standId: "rd0-800" } },
    );
    expect(catalogScreen.container.textContent).toContain("Включено");
    expect(catalogScreen.container.textContent).toContain("Выключено");
    expect(catalogScreen.container.textContent).toContain("sd.create_order");
    expect(catalogScreen.container.textContent).not.toMatch(/[()·•]|ZTDTG_/);

    await using scenariosScreen = await mountApp(
      "item-dg-scenarios",
      "ui://datagen/scenarios-card",
      "datagen_scenario_list",
      {
        scenarios: [{ scenarioId: "paid-pickup", version: 2, title: "Оплаченный самовывоз" }],
      },
      { input: { standId: "rd0-800" } },
    );
    expect(scenariosScreen.container.textContent).toContain("paid-pickup");
    expect(scenariosScreen.container.textContent).not.toMatch(/[()·•]|ZTDTG_/);
  });

  it("hydrates Antigravity resource_link spillover for datagen_catalog and resolves human-readable scenario titles for datagen_scenario_run", async () => {
    resetMocks();
    const spilledUri =
      "file:///home/user/.t3-sap-ade/userdata/providers/antigravity/abc/brain/c1/.system_generated/steps/17/output.txt";
    mocks.postSapRpcJsonResponder = async (method, body) => {
      expect(method).toBe("sap.context.read");
      expect((body as { params?: { filePath?: string } }).params?.filePath).toBe(spilledUri);
      return {
        ok: true,
        data: {
          found: true,
          data: {
            environment: {
              systemId: "RT0",
              client: "800",
              isolated: true,
              flags: { SD_ENABLED: true, WRITE_ENABLED: true },
            },
            operations: [{ id: "sd.create_order", description: "Создать заказ", reversible: true }],
          },
        },
      };
    };

    const catalogItemId = "item-dg-catalog-spilled" as TurnItemId;
    mocks.turnItemDetailById[catalogItemId] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: { standId: "rt0-800", includeOps: true },
        output: {
          result: {
            content: [{ type: "resource_link", name: "mcp_tool_output", uri: spilledUri }],
          },
        },
      },
    };
    await using spilledCatalogScreen = await render(
      <TooltipProvider>
        <SapMcpAppFrame
          app={{
            attachmentId: "att-dg-spilled",
            resourceUri: "ui://datagen/catalog-card",
            server: "datagen",
            tool: "datagen_catalog",
          }}
          conversationThreadId={"thread-1" as ThreadId}
          environmentId={"env-1" as EnvironmentId}
          itemId={catalogItemId}
          onSendMessage={undefined}
          revision="1"
          threadId={"thread-1" as ThreadId}
        />
      </TooltipProvider>,
    );
    await vi.waitFor(() => {
      expect(spilledCatalogScreen.container.textContent).toContain("sd.create_order");
    });
    expect(spilledCatalogScreen.container.textContent).toContain("Каталог стенда");
    expect(spilledCatalogScreen.container.textContent).toContain("1 операция");

    mocks.callToolResponder = async (name) => {
      expect(name).toBe("datagen_scenario_list");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              scenarios: [
                {
                  scenarioId: "imkc-pvz-order-to-delivery",
                  title: "Заказ интернет-магазина с выдачей в пункте самовывоза",
                  version: 1,
                },
              ],
            }),
          },
        ],
      };
    };

    await using runScreen = await mountApp(
      "item-dg-run-title",
      "ui://datagen/run-card",
      "datagen_scenario_run",
      {
        id: "32df2d88-23a0-4627-8baa-d5c4543228b4",
        standId: "rt0-800",
        scenarioId: "imkc-pvz-order-to-delivery",
        status: "FAILED",
        steps: [{ id: "order_imkc", op: "sd.create_order", state: "FAILED" }],
      },
      { input: { standId: "rt0-800", scenarioId: "imkc-pvz-order-to-delivery" } },
    );
    await vi.waitFor(() => {
      expect(runScreen.container.textContent).toContain(
        "Заказ интернет-магазина с выдачей в пункте самовывоза",
      );
    });
    expect(runScreen.container.textContent).toContain("imkc-pvz-order-to-delivery");
  });
});
