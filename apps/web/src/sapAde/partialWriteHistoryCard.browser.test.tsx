import { SapRightPanel, useSapStore, type SapConnectionConfig } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildPartialWriteHistory(workspaceId: string) {
  return {
    workspaceId,
    worktreeName: "wt-issue86",
    branch: "fix/issue86",
    system: "DEV",
    client: "100",
    summary: {
      publishedCount: 1,
      partialWriteCount: 1,
      cancelledCount: 1,
      errorCount: 0,
      rejectedCount: 0,
      objectCount: 0,
      objects: [],
      transports: [],
      markdown: "",
    },
    entries: [
      {
        id: "pw-1",
        kind: "batch",
        status: "partial_write_possible",
        timestamp: "2026-12-17T09:48:00.000Z",
        title: "Обновить расчёт скидки в заказах",
        description: "",
        operation: "sap_publish_batch",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_DISCOUNT",
        method: null,
        blocks: [],
        transport: "DEVK900184",
        task: "DEVK900185",
        localPath: "src/zcl_order_discount.clas.abap",
        diffPlanId: "pw-1",
        diffAvailable: false,
        diffStats: null,
        errorMessage: "Отменено на этапе записи. Нужна сверка с SAP и CTS.",
        mutationMayHaveOccurred: true,
        canReconcile: true,
        remainingStepCount: 2,
        uncertainStepIndex: 1,
        steps: [
          {
            index: 0,
            operation: "sap_create_transport",
            title: "Создание запроса",
            objectType: null,
            objectName: null,
            method: null,
            blocks: [],
            status: "published",
            transport: "DEVK900184",
            task: null,
            localPath: null,
            diffStats: null,
            errorMessage: null,
          },
          {
            index: 1,
            operation: "sap_write_source",
            title: "Запись изменений в DEV",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_DISCOUNT",
            method: null,
            blocks: [],
            status: "unknown",
            transport: "DEVK900184",
            task: "DEVK900185",
            localPath: "src/zcl_order_discount.clas.abap",
            diffStats: null,
            errorMessage: null,
          },
          {
            index: 2,
            operation: "sap_activate",
            title: "Активация и проверка",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_DISCOUNT",
            method: null,
            blocks: [],
            status: "unattempted",
            transport: "DEVK900184",
            task: "DEVK900185",
            localPath: null,
            diffStats: null,
            errorMessage: null,
          },
        ],
      },
      {
        id: "cancel-1",
        kind: "operation",
        status: "cancelled",
        timestamp: "2026-12-17T09:00:00.000Z",
        title: "Проверка прав доступа к таблице скидок",
        description: "",
        operation: "sap_write_source",
        objectType: "CLAS",
        objectName: "ZCL_DISCOUNT_AUTH",
        method: null,
        blocks: [],
        transport: null,
        task: null,
        localPath: null,
        diffPlanId: null,
        diffAvailable: false,
        diffStats: null,
        errorMessage: "Отменено до начала записи в SAP. Изменений в системе нет.",
        mutationMayHaveOccurred: false,
        canReconcile: false,
        steps: [],
      },
    ],
  };
}

const MATCHED_REVIEW = {
  token: "tok-matched",
  reads: null,
  complete: true,
  canResumeAfterReconcile: true,
  resumeFromStepIndex: 1,
  resumeStepCount: 2,
  remainingStepCount: 2,
  verdict: "matched",
  reconciledTransport: "DEVK900184",
  steps: [
    {
      index: 0,
      operation: "sap_create_transport",
      title: "Создание запроса",
      objectType: "",
      objectName: "",
      stepState: "confirmed",
      status: "confirmed",
      transport: "DEVK900184",
      willResume: false,
    },
    {
      index: 1,
      operation: "sap_write_source",
      title: "Запись изменений в DEV",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_DISCOUNT",
      stepState: "unknown",
      status: "not_applied",
      willResume: true,
    },
    {
      index: 2,
      operation: "sap_activate",
      title: "Активация и проверка",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_DISCOUNT",
      stepState: "unattempted",
      status: "unattempted",
      willResume: true,
    },
  ],
};

const DIVERGED_REVIEW = {
  token: "tok-diverged",
  reads: null,
  complete: true,
  canResumeAfterReconcile: true,
  resumeFromStepIndex: 1,
  resumeStepCount: 2,
  remainingStepCount: 2,
  verdict: "diverged",
  reconciledTransport: "DEVK900184",
  steps: [
    {
      index: 0,
      operation: "sap_create_transport",
      title: "Создание запроса",
      objectType: "",
      objectName: "",
      stepState: "confirmed",
      status: "confirmed",
      transport: "DEVK900184",
      willResume: false,
    },
    {
      index: 1,
      operation: "sap_write_source",
      title: "Запись изменений в DEV",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_DISCOUNT",
      stepState: "unknown",
      status: "diverged",
      willResume: true,
    },
    {
      index: 2,
      operation: "sap_activate",
      title: "Активация и проверка",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_DISCOUNT",
      stepState: "unattempted",
      status: "unattempted",
      willResume: true,
    },
  ],
  diffs: [
    {
      stepIndex: 1,
      operation: "sap_write_source",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_DISCOUNT",
      localPath: "src/zcl_order_discount.clas.abap",
      sapSource: "METHOD calc.\n  rv_discount = 5.\nENDMETHOD.\n",
      localSource: "METHOD calc.\n  rv_discount = 10.\nENDMETHOD.\n",
      unifiedDiff: [
        "--- a/src/zcl_order_discount.clas.abap",
        "+++ b/src/zcl_order_discount.clas.abap",
        "@@ -1,3 +1,3 @@",
        " METHOD calc.",
        "-  rv_discount = 5.",
        "+  rv_discount = 10.",
        " ENDMETHOD.",
      ].join("\n"),
      added: 1,
      deleted: 1,
    },
  ],
};

interface RpcCallRecord {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function createPartialWriteTestEnv(
  workspaceId: string,
  handlers: {
    readonly onInspect: (params: Record<string, unknown>) => Promise<Response> | Response;
    readonly onPrepareRemaining?: (params: Record<string, unknown>) => Promise<Response> | Response;
  },
) {
  const rpcCalls: RpcCallRecord[] = [];
  const sockets = new Set<ScopedTestWebSocket>();

  class ScopedTestWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly readyState = ScopedTestWebSocket.OPEN;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {
      sockets.delete(this);
    }
    constructor() {
      sockets.add(this);
    }
  }

  useSapStore.getState().setAutoNotifyChat(false);
  useSapStore.getState().disposeWorkspace(workspaceId);

  const wsStub = stubGlobal("WebSocket", ScopedTestWebSocket as unknown as typeof WebSocket);
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = decodeURIComponent((url.split("/rpc/")[1] ?? "").split("?")[0] ?? "");
    let params: Record<string, unknown> = {};
    if (typeof init?.body === "string" && init.body.trim()) {
      try {
        const parsed = JSON.parse(init.body) as { params?: Record<string, unknown> };
        params = parsed.params ?? {};
      } catch {
        params = {};
      }
    }
    rpcCalls.push({ method, params });

    if (method === "sap.context") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "p-dev", label: "DEV", system: "DEV", client: "100" },
              transports: ["DEVK900184"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: 0,
            unresolvedPlans: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.publications.history") {
      return new Response(
        JSON.stringify({ ok: true, data: buildPartialWriteHistory(workspaceId) }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (method === "sap.operations.recovery.inspect") {
      return await handlers.onInspect(params);
    }
    if (method === "sap.operations.prepareRemaining") {
      if (handlers.onPrepareRemaining) {
        return await handlers.onPrepareRemaining(params);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            id: "plan-resumed-1",
            kind: "batch",
            name: "sap_publish_batch",
            state: "pending",
            createdTransport: "DEVK900184",
            preview: { title: "Дозаливка оставшихся шагов" },
            steps: [
              {
                index: 0,
                name: "sap_write_source",
                state: "pending",
                target: { type: "CLAS", name: "ZCL_ORDER_DISCOUNT" },
                transport: "DEVK900184",
                syntaxMode: "verified_at_preflight",
              },
              {
                index: 1,
                name: "sap_activate",
                state: "pending",
                target: { type: "CLAS", name: "ZCL_ORDER_DISCOUNT" },
                transport: "DEVK900184",
                syntaxMode: "verified_at_preflight",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.operations.diff") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            path: "/tmp/resumed.sap-review.diff",
            token: "tok-resumed-diff",
            reviewDigest: "sha256:resumed",
            canApprove: true,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.local.list") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            files: [],
            offset: 0,
            pageSize: 50,
            total: 0,
            hasUncommitted: false,
            uncommittedCount: 0,
            enabled: true,
            attempts: {},
            classes: {},
            sourceAttempts: {},
            sources: {},
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.local.objectChanges") {
      return new Response(
        JSON.stringify({ ok: true, data: { objects: {}, uncommittedCount: 0 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.collisions") {
      return new Response(
        JSON.stringify({ ok: true, data: { collisions: [], scannedWorktrees: 1 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.workspacePackages") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            total: 0,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 50,
            groupOffset: 0,
            groupTotal: 0,
            groups: [],
            contents: null,
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true, data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    rpcCalls,
    dispose: () => {
      sockets.clear();
      fetchStub[Symbol.dispose]();
      wsStub[Symbol.dispose]();
    },
  };
}

function assertNoThickLeftBorders(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    const borderLeft = Number.parseFloat(getComputedStyle(el).borderLeftWidth || "0");
    expect(borderLeft).toBeLessThanOrEqual(1.5);
  }
}

function assertButtonsFitContainer(container: HTMLElement) {
  const containerRect = container.getBoundingClientRect();
  for (const btn of container.querySelectorAll<HTMLButtonElement>("button")) {
    const rect = btn.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    expect(rect.right).toBeLessThanOrEqual(containerRect.right + 1.5);
    expect(rect.left).toBeGreaterThanOrEqual(containerRect.left - 1.5);
  }
}

describe("Issue #86: PartialWriteHistoryCard and clean cancel in Chromium", () => {
  it("renders collapsed/expanded states, all 4 reconcile states, read-only diverged Diff, prepareRemaining, and calm cancelled card across 400px/640px and Light/Dark themes", async () => {
    const workspaceId = "ws-issue86-browser";
    const connection: SapConnectionConfig = {
      environmentId: "env-issue86-browser",
      httpBaseUrl: "http://sap-issue86.test",
    };

    const inspectQueue: Array<() => Promise<Response> | Response> = [];
    const firstInspectDeferred = createDeferred<Response>();
    inspectQueue.push(() => firstInspectDeferred.promise);
    inspectQueue.push(
      () =>
        new Response(JSON.stringify({ ok: true, data: DIVERGED_REVIEW }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const windowErrors: string[] = [];
    const onWindowError = (event: ErrorEvent) => {
      windowErrors.push(event.message || String(event.error ?? ""));
    };
    window.addEventListener("error", onWindowError);

    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");

    const env = createPartialWriteTestEnv(workspaceId, {
      onInspect: () => {
        const next = inspectQueue.shift();
        if (!next) {
          return new Response(JSON.stringify({ ok: true, data: MATCHED_REVIEW }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return next();
      },
    });

    try {
      await using screen = await render(
        <TooltipProvider>
          <div
            className="flex h-[820px] flex-col bg-background text-foreground"
            data-testid="panel-wrapper"
            style={{ width: "400px" }}
          >
            <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
          </div>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");

      // Collapsed card + calm cancelled card
      const partialCard = await vi.waitFor(() => {
        const el = screen.container.querySelector<HTMLElement>(
          '[data-status="partial_write_possible"]',
        );
        expect(el).not.toBeNull();
        return el!;
      });
      const cancelledCard = screen.container.querySelector<HTMLElement>(
        '[data-status="cancelled"]',
      )!;
      expect(cancelledCard).not.toBeNull();

      // Collapsed partial-write card: no ABAP names, clean DEV, no DEV/100
      expect(partialCard.textContent).toContain("Возможна частичная запись");
      expect(partialCard.textContent).toContain("DEVK900184");
      expect(partialCard.textContent).not.toContain("ZCL_ORDER_DISCOUNT");
      expect(partialCard.textContent).not.toContain("DEV/100");

      // Calm cancelled card: muted hint, no red error box, no reconcile button
      expect(cancelledCard.textContent).toContain("Отменено");
      expect(cancelledCard.textContent).toContain(
        "Отменено до начала записи в SAP. Изменений в системе нет.",
      );
      expect(cancelledCard.querySelector('[data-slot="sap-publication-error"]')).toBeNull();
      expect(cancelledCard.querySelector('[data-slot="sap-partial-write-reconcile"]')).toBeNull();

      // Error filter includes partial_write_possible (1) and excludes cancelled
      const errorsToggle = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-publications-errors-toggle"]',
      );
      expect(errorsToggle?.textContent?.trim()).toBe("Ошибки (1)");

      // Expand to idle state
      await userEvent.click(
        partialCard.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-toggle"]')!,
      );
      await vi.waitFor(() => {
        expect(partialCard.dataset.expanded).toBe("true");
        expect(partialCard.querySelector('[data-slot="sap-partial-write-warning"]')).not.toBeNull();
      });
      expect(partialCard.textContent).toContain("Создать транспорт DEVK900184");
      expect(partialCard.textContent).toContain("Запись изменений в DEV");
      expect(partialCard.textContent).toContain("Активация и проверка");
      assertNoThickLeftBorders(partialCard);
      assertButtonsFitContainer(partialCard);

      // State 1: loading with 2px progress bar
      await userEvent.click(
        partialCard.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-reconcile"]')!,
      );
      await vi.waitFor(() => {
        expect(partialCard.dataset.reconcileState).toBe("loading");
      });
      const progressBar = partialCard.querySelector<HTMLElement>(
        '[data-slot="sap-partial-write-progress-bar"]',
      )!;
      expect(progressBar).not.toBeNull();
      expect(Math.round(progressBar.getBoundingClientRect().height)).toBe(2);
      const reconcilingBtn = partialCard.querySelector<HTMLButtonElement>(
        '[data-slot="sap-partial-write-reconciling"]',
      )!;
      expect(reconcilingBtn.disabled).toBe(true);
      expect(reconcilingBtn.textContent).toContain("Сверяем…");

      // State 2: matched (400px Light)
      firstInspectDeferred.resolve(
        new Response(JSON.stringify({ ok: true, data: MATCHED_REVIEW }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await vi.waitFor(() => {
        expect(partialCard.dataset.reconcileState).toBe("matched");
      });
      expect(partialCard.textContent).toContain(
        "Сверка завершена: транспорт DEVK900184 создан, запись изменений не применена.",
      );
      expect(
        partialCard.querySelector('[data-slot="sap-partial-write-resume"]')?.textContent,
      ).toContain("Дозалить оставшиеся (2)");
      assertNoThickLeftBorders(partialCard);
      assertButtonsFitContainer(partialCard);

      // State 3: diverged -> switch to Dark theme and 640px, then open read-only Diff
      document.documentElement.classList.add("dark");
      const wrapper = screen.container.querySelector<HTMLElement>('[data-testid="panel-wrapper"]')!;

      await userEvent.click(
        partialCard.querySelector<HTMLButtonElement>(
          '[data-slot="sap-partial-write-reconcile-again"]',
        )!,
      );
      await vi.waitFor(() => {
        expect(partialCard.dataset.reconcileState).toBe("diverged");
      });
      wrapper.style.width = "640px";
      expect(partialCard.textContent).toContain(
        "В DEV обнаружены расхождения (1 файл изменён). Проверьте Diff перед продолжением.",
      );
      assertNoThickLeftBorders(partialCard);
      assertButtonsFitContainer(partialCard);

      // Open read-only Diff and verify no approval buttons are rendered
      await userEvent.click(
        partialCard.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-open-diff"]')!,
      );
      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
      });
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain(
          "Сверка расхождений: Обновить расчёт скидки в заказах",
        );
        expect(screen.container.textContent).toContain("Только просмотр");
      });
      expect(screen.container.textContent).not.toContain("Опубликовать в SAP");

      expect(windowErrors.filter((msg) => msg.includes("ResizeObserver"))).toEqual([]);
      expect(windowErrors).toEqual([]);
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
      window.removeEventListener("error", onWindowError);
      env.dispose();
    }
  });

  it("recovers from reconcile error via Повторить сверку and executes Дозалить оставшиеся with recoveryToken", async () => {
    const workspaceId = "ws-issue86-error-resume";
    const connection: SapConnectionConfig = {
      environmentId: "env-issue86-error-resume",
      httpBaseUrl: "http://sap-issue86-resume.test",
    };

    let inspectAttempt = 0;
    const windowErrors: string[] = [];
    const onWindowError = (event: ErrorEvent) => {
      windowErrors.push(event.message || String(event.error ?? ""));
    };
    window.addEventListener("error", onWindowError);

    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.add("dark");

    const env = createPartialWriteTestEnv(workspaceId, {
      onInspect: () => {
        inspectAttempt += 1;
        if (inspectAttempt === 1) {
          return new Response(
            JSON.stringify({
              ok: false,
              code: "rpc_error",
              error: "Шлюз SAP временно недоступен",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true, data: MATCHED_REVIEW }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    try {
      await using screen = await render(
        <TooltipProvider>
          <div
            className="flex h-[820px] flex-col bg-background text-foreground"
            style={{ width: "400px" }}
          >
            <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
          </div>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");

      const card = await vi.waitFor(() => {
        const el = screen.container.querySelector<HTMLElement>(
          '[data-status="partial_write_possible"]',
        );
        expect(el).not.toBeNull();
        return el!;
      });

      await userEvent.click(
        card.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-toggle"]')!,
      );
      await userEvent.click(
        card.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-reconcile"]')!,
      );

      // State 4: error -> retry -> matched
      await vi.waitFor(() => {
        expect(card.dataset.reconcileState).toBe("error");
      });
      expect(card.textContent).toContain("Шлюз SAP временно недоступен");
      assertNoThickLeftBorders(card);
      assertButtonsFitContainer(card);

      await userEvent.click(
        card.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-retry"]')!,
      );
      await vi.waitFor(() => {
        expect(card.dataset.reconcileState).toBe("matched");
      });
      assertButtonsFitContainer(card);

      // Click Дозалить оставшиеся (2) -> calls sap.operations.prepareRemaining with recoveryToken
      await userEvent.click(
        card.querySelector<HTMLButtonElement>('[data-slot="sap-partial-write-resume"]')!,
      );
      await vi.waitFor(() => {
        expect(
          env.rpcCalls.some(
            (call) =>
              call.method === "sap.operations.prepareRemaining" &&
              call.params.id === "pw-1" &&
              call.params.recoveryToken === "tok-matched",
          ),
        ).toBe(true);
      });
      await vi.waitFor(() => {
        expect(
          env.rpcCalls.some(
            (call) => call.method === "sap.operations.diff" && call.params.id === "plan-resumed-1",
          ),
        ).toBe(true);
      });

      expect(windowErrors.filter((msg) => msg.includes("ResizeObserver"))).toEqual([]);
      expect(windowErrors).toEqual([]);
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
      window.removeEventListener("error", onWindowError);
      env.dispose();
    }
  });
});
