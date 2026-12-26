// oxlint-disable effecttsgo/node-builtin-import -- E2E smoke script runs outside the Effect platform layer.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  commitFileInRepo,
  createBrowserSapRpc,
  createProjectThread,
  createSapUiHelpers,
  createWorktreeThread,
  LOCAL_MODIFIED_CLASS_SOURCE,
  seedSapProfileAndAttachThread,
} from "./sap-ade-e2e-helpers.ts";
import { MOCK_CLASS_SOURCE, startSapMockServer } from "./sap-ade-mock-server.ts";
import {
  drainBrowserDiagnostics,
  installBrowserErrorTrap,
  verifyGoSidecarHealth,
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP ADE smoke: Settings UI, thread profile binding, objects, and transports",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();
    const sapMock = await startSapMockServer({ label: "ERP DEV 100 Workbench" });
    const sapRpc = createBrowserSapRpc(browser);
    const { openSapPanel } = createSapUiHelpers(browser, screen);
    let savedThreadId: string | undefined;
    let savedWorkspaceId: string | undefined;
    let savedTransportBound = false;
    let testFailed = false;

    try {
      const projectPath = await t3.project("sap-orders-workbench", {
        "src/zcl_order_service.clas.abap": LOCAL_MODIFIED_CLASS_SOURCE,
      });
      await t3.open("/settings/sap/landscape");
      await verifyGoSidecarHealth(browser);
      await cleanupSapProfile(sapRpc, { label: sapMock.label });

      const addBtn = screen.getByRole("button", /^Добавить(?: профиль)?$/).first();
      await expect(addBtn).toBeVisible({ timeout: 90_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(addBtn).toBeEnabled({ timeout: 30_000 });
      await addBtn.tap();
      await browser.locator('input[aria-label="URL системы"]').fill(sapMock.baseUrl);
      await screen.getByRole("button", "Выбрать из каталога", { exact: true }).tap();

      const sysSel = browser.locator('select[aria-label="Система и мандант"]');
      await expect(sysSel).toContainText(sapMock.label);
      await expect(sysSel).toHaveValue(`${sapMock.systemId}:${sapMock.client}`);
      await browser.locator('input[aria-label="Название профиля"]').fill(sapMock.label);
      await browser.locator('input[aria-label="Пользователь"]').fill("DEVUSER");
      await browser.locator('input[aria-label="Пароль"]').fill("secret");

      const saveBtn = screen.getByRole("button", "Создать профиль", { exact: true });
      for (let i = 0; i < 6; i += 1) {
        await saveBtn.tap();
        try {
          await expect(saveBtn).toHaveCount(0, { timeout: 10_000 });
          break;
        } catch {
          if ((await saveBtn.count()) === 0) break;
        }
      }
      await expect(screen.getByText(sapMock.label, { exact: true }).first()).toBeVisible();
      expect(sapMock.requests.some((e) => e.userAgent.includes("takt/"))).toBe(true);

      const thread = await createWorktreeThread(projectPath, "Orders SAP Workbench");
      savedThreadId = thread.threadId;
      savedWorkspaceId = thread.worktreePath;
      await t3.open(thread);

      const trigger = browser.locator('[data-slot="sap-profile-trigger"]');
      await expect(trigger).toBeVisible({ timeout: 30_000 });
      await trigger.tap();
      await expect(browser.locator('[data-slot="sap-profile-menu"]')).toBeVisible();
      await browser
        .locator('[data-slot="sap-profile-menu"] [data-slot="sap-profile-option"]')
        .filter({ hasText: sapMock.label })
        .tap();
      await expect(trigger).toContainText(sapMock.label, { timeout: 30_000 });

      const ctx = await sapRpc<{
        readonly workspace?: { readonly id?: string; readonly workspaceId?: string };
        readonly workspaceId?: string;
      }>(
        "sap.context",
        { workspaceId: thread.worktreePath },
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId: thread.worktreePath,
          threadId: thread.threadId,
        },
      );
      const workspaceId =
        ctx.workspace?.id ?? ctx.workspace?.workspaceId ?? ctx.workspaceId ?? thread.worktreePath;
      savedWorkspaceId = workspaceId;

      await expect(browser.locator('[data-testid="sap-sidebar-badge"]')).toHaveCount(0);
      await openSapPanel();

      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      await expect(sapTabs).toBeVisible({ timeout: 30_000 });
      await expect(sapTabs.getByRole("tab", /Объекты/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Транспорты/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Сводка|Ожидающие|Подтверждённые/)).toHaveCount(0);
      await expect(browser.locator('[aria-label="Разделы SAP Worktree"]')).toHaveCount(0);
      await expect(screen.getByText("Привязать к SAP")).toHaveCount(0);

      await sapRpc(
        "sap.bindTransport",
        { workspaceId, number: sapMock.primaryTransport },
        { surface: "panel", contributionId: "sap", workspaceId, threadId: thread.threadId },
      );
      savedTransportBound = true;
      NodeFS.writeFileSync(
        NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap"),
        `${LOCAL_MODIFIED_CLASS_SOURCE}\n" E2E local change in worktree\n`,
        "utf8",
      );

      await t3.open(thread);
      const reloadedTabs = browser.locator('[aria-label="Разделы SAP"]');
      await expect(reloadedTabs).toBeVisible({ timeout: 45_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);
      await reloadedTabs.getByRole("tab", /Объекты/).tap();
      await expect(browser.locator('[data-slot="worktree-objects-toolbar"]')).toBeVisible({
        timeout: 30_000,
      });
      await expect(screen.getByText(/ZCL_ORDER_SERVICE/).first()).toBeVisible();
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);

      await reloadedTabs.getByRole("tab", /Транспорты/).tap();
      await expect(
        browser.locator(
          `[data-slot="bound-transport-card"][data-cts-trkorr="${sapMock.primaryTransport}"]`,
        ),
      ).toBeVisible({ timeout: 30_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);
      await expect(screen.getByText(/SAP_JOURNAL_INVALID/i)).toHaveCount(0);
      await app.screenshot("sap-workbench-transports");

      expect(sapMock.unhandledRequests).toEqual([]);
      expect(sapMock.requests.some((e) => e.userAgent.includes("takt/"))).toBe(true);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        if (savedTransportBound && savedWorkspaceId && savedThreadId) {
          await sapRpc(
            "sap.unbindTransport",
            { workspaceId: savedWorkspaceId, number: sapMock.primaryTransport },
            {
              surface: "panel",
              contributionId: "sap",
              workspaceId: savedWorkspaceId,
              threadId: savedThreadId,
            },
          ).catch((e) => {
            if (!testFailed && !/not_found|not found|не привязан/i.test(String(e))) throw e;
          });
        }
        await cleanupSapProfile(sapRpc, {
          label: sapMock.label,
          threadId: savedThreadId,
          workspaceId: savedWorkspaceId,
        }).catch((e) => {
          if (!testFailed) throw e;
        });
      } finally {
        await sapMock.close();
      }
    }
  },
);

test(
  "SAP ADE smoke: in-place where-used, ST22 dumps, history ResizeObserver, SE16, and reload restore",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();
    const sapMock = await startSapMockServer({ label: "ERP DEV 100 Views", whereUsedDelayMs: 900 });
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
    const drain = async (phase: string) => {
      const diag = await drainBrowserDiagnostics(browser);
      for (const e of diag.errors) collectedErrors.push(`[${phase}] ${e}`);
    };
    let testFailed = false;

    try {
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
      await installBrowserErrorTrap(browser);
      await cleanupSapProfile(sapRpc, { labelPrefix: `${sapMock.label} #` });

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      savedProfileId = attached.profileId;
      savedProfileLabel = attached.profileLabel;
      savedWorkspaceId = attached.workspaceId;

      await openSapPanel();
      await browser.locator('[data-slot="sap-header-repository-button"]').tap();
      await browser.locator('input[aria-label="Имя или маска"]').fill("Z*");
      await screen.getByRole("button", "Найти", { exact: true }).tap();
      await expect(screen.getByText("ZCL_ORDER_SERVICE", { exact: true }).first()).toBeVisible();

      await openObjectAction("ZCL_ORDER_SERVICE", "Обзор класса");
      await expect(browser.locator('[data-slot="sap-modal"]')).toHaveCount(0);
      const classSurface = sapViewSurface("class:CLAS:ZCL_ORDER_SERVICE");
      await expect(classSurface).toBeVisible();
      await expect(classSurface.getByText("CREATE_ORDER").first()).toBeVisible();
      await expect(classSurface.getByText("ZIF_ORDER_API").first()).toBeVisible();

      await browser
        .locator(
          '[data-slot="sap-view-surface"][data-sap-view-key="class:CLAS:ZCL_ORDER_SERVICE"] [data-slot="object-overflow-menu-trigger"]',
        )
        .tap();
      const overflow = browser.locator('[data-slot="object-overflow-menu"]');
      await expect(overflow).toBeVisible();
      await overflow.getByRole("menuitem", "Где используется", { exact: true }).tap();
      const whereUsed = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(whereUsed).toBeVisible();
      await expect(
        whereUsed.getByText("Ищем использования ZCL_ORDER_SERVICE в SAP…"),
      ).toBeVisible();

      await switchToSapTab();
      await browser.locator('[data-slot="sap-header-dumps-button"]').tap();
      await expect(browser.locator('[data-slot="sap-dumps-list-pane"]')).toBeVisible();
      const dumpRow = browser
        .locator('[data-slot="sap-dumps-list-pane"] [data-slot="sap-dump-row"]')
        .first();
      await expect(dumpRow).toContainText("OBJECTS_OBJREF_NOT_ASSIGNED");
      await dumpRow.tap();
      const dumpPane = browser.locator('[data-slot="sap-dump-pane"]');
      await expect(dumpPane).toBeVisible();
      for (const txt of [
        "Dereferencing of the NULL reference",
        "ZCL_ORDER_SERVICE",
        "CREATE_ORDER",
      ]) {
        await expect(dumpPane.getByText(txt, { exact: false }).first()).toBeVisible();
      }

      await drain("before-history");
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
      await drain("history-pane");

      await switchToSapTab();
      await openObjectAction("ZTAB_ORDERS", "Данные таблицы");
      await expect(sapViewSurface("table:ZTAB_ORDERS").getByText("ORD-0001").first()).toBeVisible();

      await screen
        .getByRole("button", "Где используется: ZCL_ORDER_SERVICE", { exact: true })
        .first()
        .tap();
      await expect(whereUsed.getByText("ZREP_ORDER_LIST").first()).toBeVisible();
      await expect(
        whereUsed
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
      expect(
        sapMock.requests.filter((e) => e.pathname.startsWith("/api/ide/where-used/")).length,
      ).toBe(1);

      await drain("before-reload");
      await t3.open(thread);
      await installBrowserErrorTrap(browser);
      await expect(
        sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE").getByText("ZREP_ORDER_LIST").first(),
      ).toBeVisible({ timeout: 45_000 });
      await browser.locator('button[aria-label="Close SE16: ZTAB_ORDERS"]').tap();
      await expect(sapViewSurface("table:ZTAB_ORDERS")).toHaveCount(0);
      await app.screenshot("sap-views-hydration");

      await drain("after-reload");
      expect(
        collectedErrors.filter(
          (e) => !e.startsWith("[before-history]") && /ResizeObserver loop/i.test(e),
        ),
      ).toEqual([]);
      expect(collectedErrors.filter((e) => !/pageerror: ResizeObserver loop/i.test(e))).toEqual([]);
      await assertNoRawSapJsonTab();
      expect(sapMock.unhandledRequests).toEqual([]);
      expect(sapMock.requests.some((e) => e.userAgent.includes("takt/"))).toBe(true);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        await cleanupSapProfile(sapRpc, {
          id: savedProfileId,
          label: savedProfileLabel ?? sapMock.label,
          labelPrefix: `${sapMock.label} #`,
          threadId: savedThreadId,
          workspaceId: savedWorkspaceId,
        }).catch((e) => {
          if (!testFailed) throw e;
        });
      } finally {
        await sapMock.close();
      }
    }
  },
);
