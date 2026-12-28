/* oxlint-disable t3code/no-mock-soup-in-tests -- Browser test isolates MCP tool commands and sap:// dispatch without a live SAP server */
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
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
}));

const resetMocks = () => {
  sapMcpAppCollapseStore.clear();
  clearHydratedSapToolResultCache();
  mocks.toolCalls = [];
  mocks.dispatchedLinks = [];
  mocks.turnItemDetailById = {};
  mocks.callToolResponder = null;
};

vi.mock(import("~/sapAde/sapRuntime"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    readSapAdeConnection: () => null,
    readSapActiveWorkspaceId: () => "ws-1",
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
});
