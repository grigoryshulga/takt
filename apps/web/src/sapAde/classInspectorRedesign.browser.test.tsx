import type { SapApiClient } from "@sap-ade/ui/api-client";
import { SapInspectorPane } from "@sap-ade/ui/inspector";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type { InspectorViewDocument } from "@sap-ade/ui/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw } from "../../test/render";

import { TooltipProvider } from "../components/ui/tooltip";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(<T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

const SAMPLE_CODE = [
  "METHOD calculate_item.",
  '  " Расчёт контрактной скидки по позиции заказа',
  "  DATA ls_rule TYPE zsd_contract_disc.",
  "  CLEAR rv_discount.",
  "  IF iv_netwr <= 0.",
  "    RETURN.",
  "  ENDIF.",
  "  SELECT SINGLE * FROM zsd_contract_disc",
  "    WHERE contract = @iv_contract",
  "      AND kunnr    = @iv_kunnr",
  "      AND active   = @abap_true",
  "    INTO @ls_rule.",
  "  IF sy-subrc = 0.",
  "    rv_discount = apply_cap( iv_rate = ls_rule-discount ).",
  "  ELSE.",
  "    RAISE EXCEPTION TYPE zcx_pricing_err.",
  "  ENDIF.",
  "ENDMETHOD.",
].join("\n");

const classDocument: InspectorViewDocument = {
  viewKind: "class",
  objectType: "CLAS",
  objectName: "ZCL_DISCOUNT_CALC",
  unit: {
    passed: true,
    testsFound: true,
    failureCount: 0,
    tests: Array.from({ length: 12 }, (_, idx) => ({
      name: `TEST_CASE_${idx + 1}`,
      status: "PASSED",
    })),
  },
  overview: {
    objectType: "CLAS",
    objectName: "ZCL_DISCOUNT_CALC",
    description: "Расчёт контрактных скидок SD",
    packageName: "ZSD_PRICING",
    final: true,
    superClass: "ZCL_BASE_PRICING",
    interfaces: [{ name: "ZIF_DISCOUNT_RULE", description: "Правило расчёта скидки" }],
    subClasses: [{ name: "ZCL_DISCOUNT_PROMO", description: "Промо-скидки" }],
    methods: [
      {
        name: "CALCULATE_ITEM",
        exposure: "PUBLIC",
        isStatic: true,
        description: "Расчёт контрактной скидки по позиции заказа",
        declaration:
          "CLASS-METHODS calculate_item IMPORTING iv_contract TYPE zsd_contract_id iv_kunnr TYPE kunnr iv_netwr TYPE netwr RETURNING VALUE(rv_discount) TYPE zsd_disc_amt RAISING zcx_pricing_err.",
      },
      {
        name: "APPLY_CAP",
        exposure: "PRIVATE",
        description: "Применение ограничения скидки",
        declaration:
          "METHODS apply_cap IMPORTING iv_rate TYPE decfloat16 RETURNING VALUE(rv_val) TYPE decfloat16.",
      },
      {
        name: "LOAD_CONTRACT_RULES",
        exposure: "PROTECTED",
        description: "Загрузка правил из БД",
        declaration: "METHODS load_contract_rules.",
      },
    ],
    attributes: [{ name: "MV_CACHE", exposure: "PRIVATE", type: "string" }],
    parameters: [
      { method: "CALCULATE_ITEM", name: "IV_CONTRACT", description: "Номер рамочного контракта" },
      { method: "CALCULATE_ITEM", name: "IV_KUNNR", description: "Код клиента" },
      { method: "CALCULATE_ITEM", name: "IV_NETWR", description: "Сумма позиции без НДС" },
      { method: "CALCULATE_ITEM", name: "RV_DISCOUNT", description: "Рассчитанная скидка" },
      { method: "CALCULATE_ITEM", name: "ZCX_PRICING_ERR", description: "Ошибка расчёта скидки" },
    ],
  },
};

function stubClient(): SapApiClient {
  const request = ((method: string, params: Record<string, unknown>) => {
    if (method === "sap.locks.status") {
      return Promise.resolve({ supported: true, locked: false, env: "DEV" });
    }
    if (method === "sap.settings") {
      return Promise.resolve({ profiles: [] });
    }
    if (method === "sap.classOverview") {
      return Promise.resolve(classDocument.overview);
    }
    if (
      method === "sap.repository.source" ||
      method === "sap.repository.openSource" ||
      method === "sap.readSource"
    ) {
      return Promise.resolve({
        code: SAMPLE_CODE,
        source: SAMPLE_CODE,
        truncated: false,
        method: params.method,
      });
    }
    return Promise.resolve({});
  }) as SapApiClient["request"];
  return {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("no health")),
    request,
    subscribeEvents: () => () => {},
  };
}

function stubNav(): SapLaneNavigation {
  const noop = () => {};
  return {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
    canNavigateBack: true,
    canNavigateForward: false,
    navigateHistoryBack: noop,
    navigateHistoryForward: noop,
  };
}

function setTheme(mode: "light" | "dark") {
  document.documentElement.dataset.themeId = "takt-classic";
  document.documentElement.classList.toggle("dark", mode === "dark");
}

function expectNoHorizontalOverflow(element: HTMLElement) {
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
}

describe("Unified Class View (#116)", () => {
  it("renders narrow 380px layout with single-line combobox, full-height code, and zero horizontal overflow in Light and Dark", async () => {
    for (const theme of ["light", "dark"] as const) {
      setTheme(theme);
      await using screen = await render(
        <TooltipProvider>
          <div
            style={{ width: "380px", height: "680px", display: "flex", flexDirection: "column" }}
          >
            <SapInspectorPane
              client={stubClient()}
              document={classDocument}
              nav={stubNav()}
              workspaceId={`ws-narrow-${theme}`}
            />
          </div>
        </TooltipProvider>,
      );

      const pane = screen.container.querySelector<HTMLElement>('[data-slot="sap-inspector-pane"]')!;
      expect(pane).toBeTruthy();
      expectNoHorizontalOverflow(pane);

      const header = pane.querySelector<HTMLElement>('[data-slot="object-header-compact"]')!;
      const titleEl = header.querySelector<HTMLElement>('[data-slot="object-header-title"]')!;
      const envChip = header.querySelector<HTMLElement>('[data-slot="sap-env-chip"]')!;
      const openSourceButton = header.querySelector<HTMLButtonElement>(
        'button[aria-label="Открыть код"]',
      )!;
      expect(titleEl).toBeTruthy();
      expect(envChip).toBeTruthy();
      expect(openSourceButton).toBeTruthy();
      const titleRect = titleEl.getBoundingClientRect();
      const envChipRect = envChip.getBoundingClientRect();
      const buttonRect = openSourceButton.getBoundingClientRect();
      expect(buttonRect.width).toBeLessThanOrEqual(44);
      expect(titleRect.right).toBeLessThanOrEqual(envChipRect.left);

      const combobox = pane.querySelector<HTMLButtonElement>(
        '[data-slot="class-method-combobox"]',
      )!;
      expect(combobox).toBeTruthy();
      expect(getComputedStyle(combobox).display).not.toBe("none");

      const badgeGroup = combobox.querySelector<HTMLElement>('[data-slot="class-member-badges"]')!;
      expect(badgeGroup).toBeTruthy();
      expect(badgeGroup.className).toContain("gap-1");

      const leftSidebar = pane.querySelector<HTMLElement>('[data-slot="class-methods-sidebar"]');
      if (leftSidebar) {
        expect(getComputedStyle(leftSidebar).display).toBe("none");
      }

      expect(pane.textContent).not.toContain("Код метода");
      expect(pane.textContent).not.toContain("Инспектор");
      expect(pane.textContent).not.toContain("Outline");
      expect(pane.querySelector('[data-tab-id="descriptions"]')).toBeNull();
      expect(pane.querySelector('[data-slot="sap-inspector-env-status"]')).toBeNull();
      expect(pane.innerHTML).not.toMatch(/border-l-[234]/);
      expect(pane.textContent).not.toContain(["Q", "A", "S"].join(""));

      // Open method combobox popover
      await userEvent.click(combobox);
      const popover = document.querySelector<HTMLElement>(
        '[data-slot="class-method-combobox-popover"]',
      );
      expect(popover).toBeTruthy();
      expect(popover?.textContent).toContain("APPLY_CAP");
      await userEvent.keyboard("{Escape}");
    }
  });

  it("renders Split 50% (700px) with collapsible left sidebar, signature popover, and overflow menu", async () => {
    setTheme("light");
    await using screen = await render(
      <TooltipProvider>
        <div style={{ width: "700px", height: "720px", display: "flex", flexDirection: "column" }}>
          <SapInspectorPane
            client={stubClient()}
            document={classDocument}
            nav={stubNav()}
            workspaceId="ws-split-700"
          />
        </div>
      </TooltipProvider>,
    );

    const pane = screen.container.querySelector<HTMLElement>('[data-slot="sap-inspector-pane"]')!;
    expectNoHorizontalOverflow(pane);

    const leftSidebar = pane.querySelector<HTMLElement>('[data-slot="class-methods-sidebar"]')!;
    expect(getComputedStyle(leftSidebar).display).not.toBe("none");

    // Collapse left sidebar with « button
    const collapseLeft = pane.querySelector<HTMLButtonElement>(
      '[data-slot="class-collapse-methods"]',
    )!;
    await userEvent.click(collapseLeft);
    expect(pane.querySelector('[data-slot="class-methods-sidebar"]')).toBeNull();

    // Expand left sidebar with » button
    const expandLeft = pane.querySelector<HTMLButtonElement>('[data-slot="class-expand-methods"]')!;
    await userEvent.click(expandLeft);
    expect(pane.querySelector('[data-slot="class-methods-sidebar"]')).toBeTruthy();

    // Open Signature popover and verify second-line descriptions
    const sigTrigger = pane.querySelector<HTMLButtonElement>(
      '[data-slot="method-signature-popover-trigger"]',
    )!;
    await userEvent.click(sigTrigger);
    const sigPopover = document.querySelector<HTMLElement>(
      '[data-slot="method-signature-popover"]',
    );
    expect(sigPopover).toBeTruthy();
    const paramDescs = sigPopover!.querySelectorAll(
      '[data-slot="method-signature-param-description"]',
    );
    expect(paramDescs.length).toBeGreaterThanOrEqual(4);
    expect(sigPopover!.textContent).toContain("Номер рамочного контракта");
    await userEvent.keyboard("{Escape}");

    // Open overflow menu and verify sections & ABAP Unit badge
    const overflowTrigger = pane.querySelector<HTMLButtonElement>(
      '[data-slot="object-overflow-menu-trigger"]',
    )!;
    await userEvent.click(overflowTrigger);
    const menu = document.querySelector<HTMLElement>('[data-slot="object-overflow-menu"]');
    expect(menu).toBeTruthy();
    expect(menu?.textContent).toContain("Части класса");
    expect(menu?.textContent).toContain("LOCALS_DEF");
    expect(menu?.textContent).toContain("ABAP Unit");
    expect(menu?.textContent).toContain("12/12");
    expect(menu?.textContent).toContain("Сравнить с TEST");
    expect(menu?.textContent).toContain("Где используется");
    expect(menu?.textContent).toContain("История версий");
    expect(menu?.textContent).toContain("В чат");
    await userEvent.keyboard("{Escape}");
  });

  it("renders Fullscreen 1440px with 3 columns, inline header meta, second-line param descriptions, and collapsible sidebars in Light and Dark", async () => {
    for (const theme of ["light", "dark"] as const) {
      setTheme(theme);
      await using screen = await render(
        <TooltipProvider>
          <div
            style={{ width: "1440px", height: "860px", display: "flex", flexDirection: "column" }}
          >
            <SapInspectorPane
              client={stubClient()}
              document={classDocument}
              nav={stubNav()}
              workspaceId={`ws-full-${theme}`}
            />
          </div>
        </TooltipProvider>,
      );

      const pane = screen.container.querySelector<HTMLElement>('[data-slot="sap-inspector-pane"]')!;
      expectNoHorizontalOverflow(pane);

      // Hierarchy links live inline inside ObjectTabsRow trailing slot on wide screens without duplicating
      await vi.waitFor(() => {
        expect(pane.querySelector('[data-slot="object-tabs-row-trailing"]')).toBeTruthy();
        expect(pane.querySelector('[data-slot="class-hierarchy-row"]')).toBeNull();
      });

      // Header keeps description, package, and FINAL inline on one single row
      const header = pane.querySelector<HTMLElement>('[data-slot="object-header-compact"]')!;
      expect(header.getBoundingClientRect().height).toBeLessThanOrEqual(42);
      expect(header.textContent).toContain("ZCL_DISCOUNT_CALC");
      expect(header.textContent).toContain("Расчёт контрактных скидок SD");
      expect(header.textContent).toContain("ZSD_PRICING");
      expect(header.textContent).toContain("FINAL");

      // Both sidebars visible
      const leftSidebar = pane.querySelector<HTMLElement>('[data-slot="class-methods-sidebar"]')!;
      const rightSidebar = pane.querySelector<HTMLElement>(
        '[data-slot="class-signature-sidebar"]',
      )!;
      expect(getComputedStyle(leftSidebar).display).not.toBe("none");
      expect(getComputedStyle(rightSidebar).display).not.toBe("none");

      // Second-line parameter descriptions inside inline right sidebar
      const paramDescs = rightSidebar.querySelectorAll(
        '[data-slot="method-signature-param-description"]',
      );
      expect(paramDescs.length).toBeGreaterThanOrEqual(4);
      expect(rightSidebar.textContent).toContain("Номер рамочного контракта");
      expect(rightSidebar.textContent).toContain("Рассчитанная скидка");

      // Collapse & expand right sidebar
      const collapseRight = pane.querySelector<HTMLButtonElement>(
        '[data-slot="class-collapse-signature"]',
      )!;
      await userEvent.click(collapseRight);
      expect(pane.querySelector('[data-slot="class-signature-sidebar"]')).toBeNull();

      const expandRight = pane.querySelector<HTMLButtonElement>(
        '[data-slot="class-expand-signature"]',
      )!;
      await userEvent.click(expandRight);
      expect(pane.querySelector('[data-slot="class-signature-sidebar"]')).toBeTruthy();

      expect(pane.innerHTML).not.toMatch(/border-l-[234]/);
    }
  });

  it("defers ClassOverviewPane ResizeObserver inline-hierarchy updates to requestAnimationFrame and cancels on unmount", async () => {
    const OriginalResizeObserver = globalThis.ResizeObserver;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancelRaf = globalThis.cancelAnimationFrame;

    const observedCallbacks: ResizeObserverCallback[] = [];
    const queuedRafs = new Map<number, FrameRequestCallback>();
    const cancelledRafIds: number[] = [];
    let nextRafId = 1;

    class CapturingResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    globalThis.ResizeObserver = CapturingResizeObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queuedRafs.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      cancelledRafIds.push(id);
      queuedRafs.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      await using screen = await render(
        <TooltipProvider>
          <div
            style={{ width: "1200px", height: "800px", display: "flex", flexDirection: "column" }}
          >
            <SapInspectorPane
              client={stubClient()}
              document={classDocument}
              nav={stubNav()}
              workspaceId="ws-raf-test"
            />
          </div>
        </TooltipProvider>,
      );

      const pane = screen.container.querySelector<HTMLElement>('[data-slot="sap-inspector-pane"]')!;
      await vi.waitFor(() => {
        expect(observedCallbacks.length).toBeGreaterThan(0);
        expect(pane.querySelector('[data-slot="object-tabs-row-trailing"]')).toBeTruthy();
      });

      const cb = observedCallbacks[observedCallbacks.length - 1]!;
      cb([{ contentRect: { width: 640 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);

      expect(queuedRafs.size).toBe(1);
      expect(pane.querySelector('[data-slot="object-tabs-row-trailing"]')).toBeTruthy();

      const pendingCbs = Array.from(queuedRafs.values());
      queuedRafs.clear();
      for (const frame of pendingCbs) {
        frame(16);
      }

      await vi.waitFor(() => {
        expect(pane.querySelector('[data-slot="object-tabs-row-trailing"]')).toBeNull();
      });

      cb(
        [{ contentRect: { width: 1200 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      expect(queuedRafs.size).toBe(1);
      const [unmountRafId] = Array.from(queuedRafs.keys());
      await screen.unmount();
      expect(cancelledRafIds).toContain(unmountRafId);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancelRaf;
    }
  });
});
