import { SapRightPanel, useSapStore, type SapConnectionConfig } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";

function buildHistoryResult(
  workspaceId: string,
  entries: readonly {
    readonly id: string;
    readonly title: string;
    readonly errorMessage: string;
  }[],
) {
  return {
    workspaceId,
    worktreeName: "wt-issue78",
    branch: "fix/issue78",
    system: "DEV",
    client: "100",
    summary: {
      publishedCount: 0,
      errorCount: entries.length,
      rejectedCount: 0,
      objectCount: 0,
      objects: [],
      transports: [],
      markdown: "",
    },
    entries: entries.map((entry) => ({
      id: entry.id,
      kind: "operation",
      status: "error",
      timestamp: "2026-12-10T09:00:00.000Z",
      title: entry.title,
      description: "",
      operation: "sap_activate",
      objectType: "CLAS",
      objectName: "ZCL_DEMO",
      method: null,
      blocks: [],
      transport: "DEVK900101",
      task: null,
      localPath: null,
      diffPlanId: null,
      diffAvailable: false,
      diffStats: null,
      errorMessage: entry.errorMessage,
      steps: [],
    })),
  };
}

function createSapPanelTestEnv(
  workspaceId: string,
  getHistory: () => ReturnType<typeof buildHistoryResult>,
): {
  readonly dispose: () => void;
  readonly getHistoryFetchCount: () => number;
  readonly emitWsEvent: (topic: string, payload: Record<string, unknown>) => void;
} {
  let historyFetches = 0;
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
    private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

    constructor() {
      sockets.add(this);
    }

    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      this.listeners.get(type)?.delete(listener);
    }

    dispatchMessage(data: string) {
      const event = new MessageEvent("message", { data });
      this.onmessage?.(event);
      for (const listener of this.listeners.get("message") ?? []) {
        if (typeof listener === "function") listener(event);
        else listener.handleEvent(event);
      }
    }

    send() {}

    close() {
      sockets.delete(this);
    }
  }

  useSapStore.getState().setAutoNotifyChat(false);
  useSapStore.getState().disposeWorkspace(workspaceId);

  const wsStub = stubGlobal("WebSocket", ScopedTestWebSocket as unknown as typeof WebSocket);
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = decodeURIComponent((url.split("/rpc/")[1] ?? "").split("?")[0] ?? "");
    if (method === "sap.context") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "p-dev", label: "DEV", system: "DEV", client: "100" },
              transports: ["DEVK900101"],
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
      historyFetches += 1;
      return new Response(JSON.stringify({ ok: true, data: getHistory() }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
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
    getHistoryFetchCount: () => historyFetches,
    emitWsEvent: (topic: string, payload: Record<string, unknown>) => {
      const frame = JSON.stringify({ type: "event", topic, payload });
      for (const socket of sockets) {
        socket.dispatchMessage(frame);
      }
    },
    dispose: () => {
      sockets.clear();
      fetchStub[Symbol.dispose]();
      wsStub[Symbol.dispose]();
    },
  };
}

function measureLineMetrics(p: HTMLParagraphElement) {
  const lineHeight = Number.parseFloat(getComputedStyle(p).lineHeight);
  return {
    lineHeight,
    clientHeight: p.clientHeight,
    scrollHeight: p.scrollHeight,
  };
}

function getErrorBoxByEntryTitle(container: HTMLElement, title: string): HTMLElement {
  const entry = Array.from(
    container.querySelectorAll<HTMLElement>('[data-slot="sap-publication-entry"]'),
  ).find((el) => el.textContent?.includes(title));
  if (!entry) {
    throw new Error(`Publication entry not found for title: ${title}`);
  }
  const errorBox = entry.querySelector<HTMLElement>('[data-slot="sap-publication-error"]');
  if (!errorBox) {
    throw new Error(`Error box not found for title: ${title}`);
  }
  return errorBox;
}

describe("Issue #78: PublicationsHistorySection error overflow toggle in Chromium", () => {
  it("hides Подробнее for 1-line, wide 2-line (>140 chars), explicit 2-line, and trailing-newline errors while toggling 3+ explicit and blank-line errors", async () => {
    const workspaceId = "ws-issue78-lines";
    const connection: SapConnectionConfig = {
      environmentId: "env-issue78-lines",
      httpBaseUrl: "http://sap-issue78.test",
    };

    const oneLineText = "Syntax error in ZCL_DEMO line 12";
    const twoLinesLongWrappedText =
      "Ошибка активации объекта ZCL_DEMO при проверке сигнатуры метода CALC_TOTAL: не найден тип ZTT_ORDER_ITEMS в активном словаре DEV и требуется проверка пакета ZPKG";
    expect(twoLinesLongWrappedText.length).toBeGreaterThan(140);
    const twoLinesExplicitText = "Первая строка ошибки активации\nВторая строка ошибки активации";
    const twoLinesTrailingNewlineText =
      "Первая строка ошибки с завершающим переносом\nВторая строка ошибки с завершающим переносом\n\n";
    const threeLinesExplicitText =
      "Строка 1: ошибка компиляции ZCL_DEMO\nСтрока 2: не найден тип ZTT_ORDER_ITEMS\nСтрока 3: проверьте зависимости в DEV";
    const blankLineThreeRowsText =
      "Первая строка с пустой строкой ниже\n\nТретья строка после отступа";

    const history = buildHistoryResult(workspaceId, [
      { id: "e-1line", title: "Кейс 1 строка", errorMessage: oneLineText },
      { id: "e-2wrap", title: "Кейс 2 строки автоперенос", errorMessage: twoLinesLongWrappedText },
      { id: "e-2nl", title: "Кейс 2 строки с переносом", errorMessage: twoLinesExplicitText },
      {
        id: "e-2nl-trailing",
        title: "Кейс 2 строки с хвостовым переносом",
        errorMessage: twoLinesTrailingNewlineText,
      },
      { id: "e-3nl", title: "Кейс 3 строки с переносами", errorMessage: threeLinesExplicitText },
      { id: "e-blank", title: "Кейс пустая строка внутри", errorMessage: blankLineThreeRowsText },
    ]);

    const env = createSapPanelTestEnv(workspaceId, () => history);
    try {
      await using screen = await render(
        <TooltipProvider>
          <div className="flex h-[900px] w-[900px] flex-col bg-background text-foreground">
            <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
          </div>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");

      await vi.waitFor(() => {
        expect(
          screen.container.querySelectorAll('[data-slot="sap-publication-error"]').length,
        ).toBe(6);
      });

      // 1) 1 line -> no toggle button, real height <= 1 line
      const oneLineBox = getErrorBoxByEntryTitle(screen.container, "Кейс 1 строка");
      const oneLineP = oneLineBox.querySelector("p")!;
      await vi.waitFor(() => {
        const m = measureLineMetrics(oneLineP);
        expect(m.clientHeight).toBeLessThanOrEqual(m.lineHeight * 1.4);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });
      expect(oneLineBox.querySelector("button")).toBeNull();

      // 2) >140 chars fitting into 2 lines on 900px panel -> really 2 lines, no toggle button
      const twoWrapBox = getErrorBoxByEntryTitle(screen.container, "Кейс 2 строки автоперенос");
      const twoWrapP = twoWrapBox.querySelector("p")!;
      await vi.waitFor(() => {
        const m = measureLineMetrics(twoWrapP);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 1.5);
        expect(m.clientHeight).toBeLessThanOrEqual(m.lineHeight * 2.5);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });
      expect(twoWrapBox.querySelector("button")).toBeNull();

      // 3a) 2 explicit lines with \n -> preserves newline (2 lines), no toggle button
      const twoNlBox = getErrorBoxByEntryTitle(screen.container, "Кейс 2 строки с переносом");
      const twoNlP = twoNlBox.querySelector("p")!;
      await vi.waitFor(() => {
        const m = measureLineMetrics(twoNlP);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 1.5);
        expect(m.clientHeight).toBeLessThanOrEqual(m.lineHeight * 2.5);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });
      expect(twoNlBox.querySelector("button")).toBeNull();

      // 3b) 2 lines + trailing "\n\n" -> trimmed to 2 lines, no toggle button
      const trailingNlBox = getErrorBoxByEntryTitle(
        screen.container,
        "Кейс 2 строки с хвостовым переносом",
      );
      const trailingNlP = trailingNlBox.querySelector("p")!;
      await vi.waitFor(() => {
        const m = measureLineMetrics(trailingNlP);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 1.5);
        expect(m.clientHeight).toBeLessThanOrEqual(m.lineHeight * 2.5);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });
      expect(trailingNlBox.querySelector("button")).toBeNull();

      // 4a) 3 explicit lines with \n even on wide 900px panel -> clamped to 2 lines, toggle expands & collapses, no DOM duplicate
      const threeNlBox = getErrorBoxByEntryTitle(screen.container, "Кейс 3 строки с переносами");
      const threeNlP = threeNlBox.querySelector("p")!;
      const threeNlBtn = await vi.waitFor(() => {
        const btn = threeNlBox.querySelector("button");
        expect(btn).not.toBeNull();
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        expect(btn?.getAttribute("aria-expanded")).toBe("false");
        const m = measureLineMetrics(threeNlP);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        return btn!;
      });

      await userEvent.click(threeNlBtn);
      await vi.waitFor(() => {
        expect(threeNlBtn.textContent?.trim()).toBe("Свернуть");
        expect(threeNlBtn.getAttribute("aria-expanded")).toBe("true");
        expect(threeNlP.classList.contains("line-clamp-2")).toBe(false);
        const m = measureLineMetrics(threeNlP);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 2.5);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });
      expect(threeNlBox.querySelectorAll("p").length).toBe(1);
      expect(screen.getByText(threeLinesExplicitText)).toBeTruthy();

      await userEvent.click(threeNlBtn);
      await vi.waitFor(() => {
        expect(threeNlBtn.textContent?.trim()).toBe("Подробнее");
        expect(threeNlBtn.getAttribute("aria-expanded")).toBe("false");
        expect(threeNlP.classList.contains("line-clamp-2")).toBe(true);
        const m = measureLineMetrics(threeNlP);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
      });

      // 4b) Internal "\n\n" -> 3 visual rows -> overflows line-clamp-2 and reveals toggle
      const blankBox = getErrorBoxByEntryTitle(screen.container, "Кейс пустая строка внутри");
      const blankP = blankBox.querySelector("p")!;
      const blankBtn = await vi.waitFor(() => {
        const btn = blankBox.querySelector("button");
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        expect(btn?.getAttribute("aria-expanded")).toBe("false");
        const m = measureLineMetrics(blankP);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        return btn!;
      });
      await userEvent.click(blankBtn);
      await vi.waitFor(() => {
        expect(blankBtn.textContent?.trim()).toBe("Свернуть");
        expect(blankP.classList.contains("line-clamp-2")).toBe(false);
        const m = measureLineMetrics(blankP);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 2.5);
      });
    } finally {
      env.dispose();
    }
  });

  it("handles 3+ auto-wrapped lines on narrow panel, dynamic resize without ResizeObserver loop errors, errorMessage updates, and hidden container reveal", async () => {
    const workspaceId = "ws-issue78-resize";
    const connection: SapConnectionConfig = {
      environmentId: "env-issue78-resize",
      httpBaseUrl: "http://sap-issue78-resize.test",
    };

    const resizableText =
      "Ошибка активации объекта ZCL_DEMO при проверке сигнатуры метода CALC_TOTAL: не найден тип ZTT_ORDER_ITEMS в активном словаре DEV и требуется проверка пакета ZPKG";
    const shortText = "Краткая ошибка активации";

    let currentHistory = buildHistoryResult(workspaceId, [
      { id: "e-resize", title: "Кейс ресайз", errorMessage: resizableText },
    ]);

    const windowErrors: string[] = [];
    const onWindowError = (event: ErrorEvent) => {
      windowErrors.push(event.message || String(event.error ?? ""));
    };
    window.addEventListener("error", onWindowError);

    const env = createSapPanelTestEnv(workspaceId, () => currentHistory);
    try {
      await using screen = await render(
        <TooltipProvider>
          <div
            className="flex h-[760px] flex-col bg-background text-foreground"
            data-testid="panel-wrapper"
            style={{ width: "260px" }}
          >
            <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
          </div>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");

      const wrapper = screen.container.querySelector<HTMLElement>('[data-testid="panel-wrapper"]')!;

      // Narrow 260px -> 3+ auto-wrapped lines -> Подробнее appears and toggles
      const narrowBtn = await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const p = box.querySelector("p")!;
        const m = measureLineMetrics(p);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        const btn = box.querySelector("button");
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        return btn!;
      });

      await userEvent.click(narrowBtn);
      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const p = box.querySelector("p")!;
        const m = measureLineMetrics(p);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 2.5);
        expect(box.querySelector("button")?.textContent?.trim()).toBe("Свернуть");
        expect(box.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
        expect(box.querySelectorAll("p").length).toBe(1);
      });

      // Widen to 900px while expanded -> ResizeObserver resets expanded and hides button
      wrapper.style.width = "900px";
      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const p = box.querySelector("p")!;
        expect(box.querySelector("button")).toBeNull();
        expect(p.classList.contains("line-clamp-2")).toBe(true);
        const m = measureLineMetrics(p);
        expect(m.clientHeight).toBeGreaterThan(m.lineHeight * 1.5);
        expect(m.clientHeight).toBeLessThanOrEqual(m.lineHeight * 2.5);
        expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 1);
      });

      // Narrow back to 260px -> button returns as "Подробнее" (NOT "Свернуть")
      wrapper.style.width = "260px";
      const reNarrowBtn = await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const btn = box.querySelector("button");
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        expect(btn?.getAttribute("aria-expanded")).toBe("false");
        return btn!;
      });

      // Expand again, then update errorMessage to short text -> button disappears & expanded resets
      await userEvent.click(reNarrowBtn);
      await vi.waitFor(() => {
        expect(
          getErrorBoxByEntryTitle(screen.container, "Кейс ресайз")
            .querySelector("button")
            ?.textContent?.trim(),
        ).toBe("Свернуть");
      });

      currentHistory = buildHistoryResult(workspaceId, [
        { id: "e-resize", title: "Кейс ресайз", errorMessage: shortText },
      ]);
      const prevFetches = env.getHistoryFetchCount();
      env.emitWsEvent("sap.operations.changed", { workspaceId });
      await vi.waitFor(() => {
        expect(env.getHistoryFetchCount()).toBeGreaterThan(prevFetches);
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        expect(box.textContent).toContain(shortText);
        expect(box.querySelector("button")).toBeNull();
      });

      // Update back to long text -> starts collapsed with "Подробнее"
      currentHistory = buildHistoryResult(workspaceId, [
        { id: "e-resize", title: "Кейс ресайз", errorMessage: resizableText },
      ]);
      const fetchesBeforeRestore = env.getHistoryFetchCount();
      env.emitWsEvent("sap.operations.changed", { workspaceId });
      await vi.waitFor(() => {
        expect(env.getHistoryFetchCount()).toBeGreaterThan(fetchesBeforeRestore);
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const btn = box.querySelector("button");
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        expect(btn?.getAttribute("aria-expanded")).toBe("false");
      });

      // Hide container (display: none) while overflowing -> keeps Подробнее without losing state, then reveals cleanly
      wrapper.style.display = "none";
      await vi.waitFor(() => {
        expect(getComputedStyle(wrapper).display).toBe("none");
        expect(
          getErrorBoxByEntryTitle(screen.container, "Кейс ресайз")
            .querySelector("button")
            ?.textContent?.trim(),
        ).toBe("Подробнее");
      });

      wrapper.style.display = "flex";
      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const p = box.querySelector("p")!;
        const m = measureLineMetrics(p);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        expect(box.querySelector("button")?.textContent?.trim()).toBe("Подробнее");
      });

      // Hide again, update errorMessage while hidden, then reveal at the same 260px width
      wrapper.style.display = "none";
      const updatedWhileHidden = `${resizableText} — дополнительное пояснение для перемера после показа`;
      currentHistory = buildHistoryResult(workspaceId, [
        { id: "e-resize", title: "Кейс ресайз", errorMessage: updatedWhileHidden },
      ]);
      const fetchesWhileHidden = env.getHistoryFetchCount();
      env.emitWsEvent("sap.operations.changed", { workspaceId });
      await vi.waitFor(() => {
        expect(env.getHistoryFetchCount()).toBeGreaterThan(fetchesWhileHidden);
        expect(getErrorBoxByEntryTitle(screen.container, "Кейс ресайз").textContent).toContain(
          "после показа",
        );
      });

      wrapper.style.display = "flex";
      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс ресайз");
        const p = box.querySelector("p")!;
        const m = measureLineMetrics(p);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        expect(box.querySelector("button")?.textContent?.trim()).toBe("Подробнее");
      });

      expect(windowErrors.filter((msg) => msg.includes("ResizeObserver"))).toEqual([]);
    } finally {
      window.removeEventListener("error", onWindowError);
      env.dispose();
    }
  });

  it("mounts cleanly inside an initially hidden (display: none) container and measures overflow once revealed", async () => {
    const workspaceId = "ws-issue78-hidden-mount";
    const connection: SapConnectionConfig = {
      environmentId: "env-issue78-hidden-mount",
      httpBaseUrl: "http://sap-issue78-hidden.test",
    };

    const threeLinesText =
      "Строка 1: ошибка при скрытом монтаже\nСтрока 2: таблица ZTAB_CFG не активирована\nСтрока 3: проверьте зависимости";
    const history = buildHistoryResult(workspaceId, [
      { id: "e-hidden", title: "Кейс скрытый монтаж", errorMessage: threeLinesText },
    ]);

    const env = createSapPanelTestEnv(workspaceId, () => history);
    try {
      await using screen = await render(
        <TooltipProvider>
          <div
            className="h-[760px] w-[420px] flex-col bg-background text-foreground"
            data-testid="hidden-mount-wrapper"
            style={{ display: "none" }}
          >
            <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
          </div>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");

      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс скрытый монтаж");
        expect(box.querySelector("button")).toBeNull();
      });

      const wrapper = screen.container.querySelector<HTMLElement>(
        '[data-testid="hidden-mount-wrapper"]',
      )!;
      wrapper.style.display = "block";

      await vi.waitFor(() => {
        const box = getErrorBoxByEntryTitle(screen.container, "Кейс скрытый монтаж");
        const p = box.querySelector("p")!;
        const m = measureLineMetrics(p);
        expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 1);
        const btn = box.querySelector("button");
        expect(btn?.textContent?.trim()).toBe("Подробнее");
        expect(btn?.getAttribute("aria-expanded")).toBe("false");
      });
    } finally {
      env.dispose();
    }
  });
});
