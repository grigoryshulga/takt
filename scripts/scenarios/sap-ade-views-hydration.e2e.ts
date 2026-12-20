import { expect, type JsonValue } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  commitFileInRepo,
  createBrowserSapRpc,
  createProjectThread,
  createSapUiHelpers,
  LOCAL_MODIFIED_CLASS_SOURCE,
  seedSapProfileAndAttachThread,
} from "./sap-ade-e2e-helpers.ts";
import { MOCK_CLASS_SOURCE, startSapMockServer } from "./sap-ade-mock-server.ts";
import { test, WEB } from "./t3.ts";

interface CapturedPageErrors {
  readonly errors: ReadonlyArray<string>;
}

test(
  "SAP ADE views hydration: in-place where-used, ST22 dumps, history ResizeObserver, SE16, and reload restore",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({
      label: "ERP DEV 100 Views",
      whereUsedDelayMs: 900,
    });
    const sapRpc = createBrowserSapRpc(browser);
    const {
      openSapPanel,
      switchToSapTab,
      openObjectAction,
      sapViewSurface,
      assertNoRawSapJsonTab,
    } = createSapUiHelpers(browser, screen);
    let savedProfileId: string | undefined;
    let savedProfileLabel: string | undefined;
    let savedThreadId: string | undefined;
    let savedWorkspaceId: string | undefined;
    const collectedErrors: string[] = [];

    const installErrorCollector = async () => {
      await browser.evaluate(() => {
        const win = window as unknown as {
          __sapAdeE2eErrors?: string[];
          __sapAdeE2eInstalled?: boolean;
        };
        if (win.__sapAdeE2eInstalled) return null;
        win.__sapAdeE2eInstalled = true;
        win.__sapAdeE2eErrors = [];
        const push = (prefix: string, raw: unknown) => {
          const text =
            raw instanceof Error
              ? `${raw.name}: ${raw.message}`
              : typeof raw === "string"
                ? raw
                : (() => {
                    try {
                      return JSON.stringify(raw);
                    } catch {
                      return String(raw);
                    }
                  })();
          win.__sapAdeE2eErrors?.push(`${prefix}: ${text}`);
        };
        window.addEventListener("error", (event) => {
          push("window.error", event.error ?? event.message);
        });
        window.addEventListener("unhandledrejection", (event) => {
          push("unhandledrejection", event.reason);
        });
        const origConsoleError = console.error.bind(console);
        console.error = (...args: unknown[]) => {
          const joined = args
            .map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg)))
            .join(" ");
          push("console.error", joined);
          origConsoleError(...args);
        };
        return null;
      });
    };

    const drainPageErrors = async (phase: string) => {
      const raw = (await browser.evaluate(() => {
        const win = window as unknown as { __sapAdeE2eErrors?: string[] };
        const items = [...(win.__sapAdeE2eErrors ?? [])];
        win.__sapAdeE2eErrors = [];
        return { errors: items } as JsonValue;
      })) as unknown as CapturedPageErrors;
      for (const entry of raw?.errors ?? []) {
        collectedErrors.push(`[${phase}] ${entry}`);
      }
    };

    let testFailed = false;
    try {
      // Initialize project with 2 git commits on zcl_order_service.clas.abap so ObjectHistoryPane renders versions & diff.
      const projectPath = await t3.project("sap-orders-views", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
      });
      await commitFileInRepo(
        projectPath,
        "src/zcl_order_service.clas.abap",
        LOCAL_MODIFIED_CLASS_SOURCE,
        "Update ZCL_ORDER_SERVICE order number",
      );

      const thread = await createProjectThread(projectPath, "Orders SAP Views", app.baseUrl ?? "");
      savedThreadId = thread.threadId;
      await t3.open(thread);
      await installErrorCollector();

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      savedProfileId = attached.profileId;
      savedProfileLabel = attached.profileLabel;
      savedWorkspaceId = attached.workspaceId;

      // 1. Open SAP panel -> Repository -> search Z*.
      await openSapPanel();
      await browser.locator('[data-slot="sap-header-repository-button"]').tap();
      await browser.locator('input[aria-label="Имя или маска"]').fill("Z*");
      await screen.getByRole("button", "Найти", { exact: true }).tap();
      await expect(screen.getByText("ZCL_ORDER_SERVICE", { exact: true }).first()).toBeVisible();

      // 2. Open "Обзор класса" for ZCL_ORDER_SERVICE and wait for methods/interfaces.
      await openObjectAction("ZCL_ORDER_SERVICE", "Обзор класса");
      await expect(browser.locator('[data-slot="sap-modal"]')).toHaveCount(0);
      const classSurface = sapViewSurface("class:CLAS:ZCL_ORDER_SERVICE");
      await expect(classSurface).toBeVisible();
      await expect(classSurface.getByText("CREATE_ORDER").first()).toBeVisible();
      await expect(classSurface.getByText("ZIF_ORDER_API").first()).toBeVisible();

      // 3. Click "Где используется" inside the class header overflow menu (in-place hydration).
      await browser
        .locator(
          '[data-slot="sap-view-surface"][data-sap-view-key="class:CLAS:ZCL_ORDER_SERVICE"] [data-slot="object-overflow-menu-trigger"]',
        )
        .tap();
      const overflowMenu = browser.locator('[data-slot="object-overflow-menu"]');
      await expect(overflowMenu).toBeVisible();
      await overflowMenu.getByRole("menuitem", "Где используется", { exact: true }).tap();
      const whereUsedSurface = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(whereUsedSurface).toBeVisible();

      // 4. While mock holds whereUsedDelayMs (900ms), verify header + loading status are immediately visible,
      //    then switch tabs BEFORE the request completes.
      await expect(
        whereUsedSurface.getByText("Ищем использования ZCL_ORDER_SERVICE в SAP…"),
      ).toBeVisible();

      await switchToSapTab();

      // Open ST22 Dumps list via SAP panel header button while where-used is still in flight,
      // then open dump detail directly — background where-used hydration must never steal focus.
      await browser.locator('[data-slot="sap-header-dumps-button"]').tap();
      const dumpsListPane = browser.locator('[data-slot="sap-dumps-list-pane"]');
      await expect(dumpsListPane).toBeVisible();
      const dumpRow = browser
        .locator('[data-slot="sap-dumps-list-pane"] [data-slot="sap-dump-row"]')
        .first();
      await expect(dumpRow).toBeVisible();
      await expect(dumpRow).toContainText("OBJECTS_OBJREF_NOT_ASSIGNED");
      await dumpRow.tap();

      const dumpDetailPane = browser.locator('[data-slot="sap-dump-pane"]');
      await expect(dumpDetailPane).toBeVisible();
      await expect(
        dumpDetailPane.getByText("Dereferencing of the NULL reference", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        dumpDetailPane.getByText("ZCL_ORDER_SERVICE", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        dumpDetailPane.getByText("CREATE_ORDER", { exact: false }).first(),
      ).toBeVisible();

      // Open Object History for ZCL_ORDER_SERVICE (exercises ObjectHistoryPane + its ResizeObserver).
      await drainPageErrors("before-history");
      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "История версий");
      const historySurface = sapViewSurface("history:CLAS:ZCL_ORDER_SERVICE");
      await expect(historySurface).toBeVisible();
      await expect(historySurface.getByText("Активный SAP").first()).toBeVisible();
      await expect(
        browser.locator(
          '[data-slot="sap-view-surface"][data-sap-view-key="history:CLAS:ZCL_ORDER_SERVICE"] [data-slot="sap-skeleton"]',
        ),
      ).toHaveCount(0);
      await drainPageErrors("history-pane");

      // Open SE16 Table Data for ZTAB_ORDERS.
      await switchToSapTab();
      await openObjectAction("ZTAB_ORDERS", "Данные таблицы");
      const tableDataSurface = sapViewSurface("table:ZTAB_ORDERS");
      await expect(tableDataSurface).toBeVisible();
      await expect(tableDataSurface.getByText("ORD-0001").first()).toBeVisible();

      // 5. Switch back to "Где используется: ZCL_ORDER_SERVICE" and verify completed hydration + deduplication.
      await screen
        .getByRole("button", "Где используется: ZCL_ORDER_SERVICE", { exact: true })
        .first()
        .tap();
      await expect(whereUsedSurface).toBeVisible();
      await expect(whereUsedSurface.getByText("ZREP_ORDER_LIST").first()).toBeVisible();
      await expect(
        whereUsedSurface
          .getByText("DATA go_service TYPE REF TO zcl_order_service.", { exact: false })
          .first(),
      ).toBeVisible();
      await expect(
        browser.locator(
          '[data-slot="sap-view-surface"][data-sap-view-key="whereUsed:CLAS:ZCL_ORDER_SERVICE"] [data-slot="sap-skeleton"]',
        ),
      ).toHaveCount(0);
      await expect(
        browser.locator(
          '[data-slot="sap-view-surface"][data-sap-view-key="whereUsed:CLAS:ZCL_ORDER_SERVICE"] [data-slot="sap-alert"]',
        ),
      ).toHaveCount(0);

      const whereUsedRequests = sapMock.requests.filter((entry) =>
        entry.pathname.startsWith("/api/ide/where-used/"),
      );
      expect(whereUsedRequests.length).toBe(1);

      // 6. Reload thread with open sap-view tabs and confirm active sap-view restores cleanly from scratch.
      await drainPageErrors("before-reload");
      await t3.open(thread);
      await installErrorCollector();

      const restoredWhereUsed = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(restoredWhereUsed).toBeVisible({ timeout: 45_000 });
      await expect(restoredWhereUsed.getByText("ZREP_ORDER_LIST").first()).toBeVisible({
        timeout: 30_000,
      });

      // Close one of the open sap-view tabs via its close button.
      await browser.locator('button[aria-label="Close SE16: ZTAB_ORDERS"]').tap();
      await expect(sapViewSurface("table:ZTAB_ORDERS")).toHaveCount(0);
      await app.screenshot("sap-views-hydration");

      // Upstream RightPanelTabs's synchronous observeResize may emit a single ResizeObserver
      // notification during [before-history] on tab-strip overflow; ObjectHistoryPane must never emit one.
      await drainPageErrors("after-reload");
      const sapViewResizeObserverErrors = collectedErrors.filter(
        (entry) => !entry.startsWith("[before-history]") && /ResizeObserver loop/i.test(entry),
      );
      const nonResizeErrors = collectedErrors.filter(
        (entry) => !/window\.error: ResizeObserver loop/i.test(entry),
      );
      expect(sapViewResizeObserverErrors).toEqual([]);
      expect(nonResizeErrors).toEqual([]);
      await assertNoRawSapJsonTab();
      expect(sapMock.unhandledRequests).toEqual([]);
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("takt/"))).toBe(true);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        await cleanupSapProfile(sapRpc, {
          id: savedProfileId,
          label: savedProfileLabel ?? sapMock.label,
          threadId: savedThreadId,
          workspaceId: savedWorkspaceId,
        }).catch((cleanupError) => {
          if (!testFailed) throw cleanupError;
        });
      } finally {
        await sapMock.close();
      }
    }
  },
);
