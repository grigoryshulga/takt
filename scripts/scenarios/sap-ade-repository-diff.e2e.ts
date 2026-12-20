import { expect } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  createBrowserSapRpc,
  createProjectThread,
  createSapUiHelpers,
  LOCAL_MODIFIED_CLASS_SOURCE,
  seedSapProfileAndAttachThread,
} from "./sap-ade-e2e-helpers.ts";
import { startSapMockServer } from "./sap-ade-mock-server.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP ADE repository: filter bar geometry, search, ABAP files, and Diff SAP",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({ label: "ERP DEV 100 Repo" });
    const sapRpc = createBrowserSapRpc(browser);
    const { openSapPanel, switchToSapTab, openObjectAction, assertNoRawSapJsonTab } =
      createSapUiHelpers(browser, screen);
    let savedProfileId: string | undefined;
    let savedProfileLabel: string | undefined;
    let savedThreadId: string | undefined;
    let savedWorkspaceId: string | undefined;

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-orders-repo", {
        "src/zcl_order_service.clas.abap": LOCAL_MODIFIED_CLASS_SOURCE,
      });

      const thread = await createProjectThread(
        projectPath,
        "Orders SAP Repository",
        app.baseUrl ?? "",
      );
      savedThreadId = thread.threadId;
      await t3.open(thread);

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      savedProfileId = attached.profileId;
      savedProfileLabel = attached.profileLabel;
      savedWorkspaceId = attached.workspaceId;

      await openSapPanel();
      await browser.locator('[data-slot="sap-header-repository-button"]').tap();

      // 1. Verify compact type chevron stays on the same row as chips.
      const allChip = screen.getByRole("button", "Все", { exact: true });
      const ddicChip = screen.getByRole("button", "DDIC", { exact: true });
      const typeChevron = browser.locator('[data-slot="sap-repository-type-trigger"]');
      await expect(allChip).toBeVisible();
      await expect(ddicChip).toBeVisible();
      await expect(typeChevron).toBeVisible();

      const allBox = await allChip.boundingBox();
      const ddicBox = await ddicChip.boundingBox();
      const chevronBox = await typeChevron.boundingBox();
      if (!allBox || !ddicBox || !chevronBox) {
        throw new Error("Could not measure Repository filter bar geometry.");
      }
      const ddicCenterY = ddicBox.y + ddicBox.height / 2;
      const chevronCenterY = chevronBox.y + chevronBox.height / 2;
      expect(Math.abs(chevronCenterY - ddicCenterY)).toBeLessThanOrEqual(6);
      expect(chevronBox.width).toBeLessThanOrEqual(32);
      expect(chevronBox.x).toBeGreaterThanOrEqual(ddicBox.x + ddicBox.width - 2);

      // Verify chevron opens the extra types menu and closes cleanly.
      await typeChevron.tap();
      await expect(browser.locator('[data-slot="sap-repository-type-menu"]')).toBeVisible();
      await browser.keyboard.press("Escape");
      await expect(browser.locator('[data-slot="sap-repository-type-menu"]')).toHaveCount(0);

      // 2. Search Z* objects in Repository.
      await browser.locator('input[aria-label="Имя или маска"]').fill("Z*");
      await screen.getByRole("button", "Найти", { exact: true }).tap();

      await expect(screen.getByText("ZCL_ORDER_SERVICE", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZREP_ORDER_LIST", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZTAB_ORDERS", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZSTR_ORDER_ITEM", { exact: true }).first()).toBeVisible();

      // 3. Double-click an object and "Открыть код" from context menu -> both open .abap files.
      await screen.getByText("ZREP_ORDER_LIST", { exact: true }).first().doubleTap();
      await expect(screen.getByText(/zrep_order_list.*\.abap/i).first()).toBeVisible();
      await expect(
        screen.getByText("REPORT zrep_order_list.", { exact: false }).first(),
      ).toBeVisible();

      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Открыть код");
      await expect(screen.getByText(/zcl_order_service.*\.abap/i).first()).toBeVisible();
      await expect(
        screen.getByText("CLASS zcl_order_service DEFINITION", { exact: false }).first(),
      ).toBeVisible();

      // 4. Open Diff SAP and verify inline diff renders without raw .sap-*.json tabs.
      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Diff SAP");
      await expect(browser.locator("#sap-diff-file-0")).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-repository-diff");

      // 5. Return from Repository / Diff by clicking a main tab in the SAP header.
      await browser
        .locator('[aria-label="Разделы SAP"]')
        .getByRole("tab", /Объекты/)
        .tap();
      await expect(browser.locator('[aria-label="Репозиторий SAP"]')).toHaveCount(0);
      await expect(browser.locator('[data-slot="worktree-objects-toolbar"]')).toBeVisible();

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
