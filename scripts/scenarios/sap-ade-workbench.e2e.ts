// oxlint-disable effecttsgo/node-builtin-import -- This Node.js boundary script runs outside the Effect platform layer.
// oxlint-disable effecttsgo/global-fetch -- Browser-side fetch inside browser.evaluate runs in Chromium with session cookies.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, type JsonValue } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  createBrowserSapRpc,
  createSapUiHelpers,
  createWorktreeThread,
  LOCAL_MODIFIED_CLASS_SOURCE,
} from "./sap-ade-e2e-helpers.ts";
import { startSapMockServer } from "./sap-ade-mock-server.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP ADE workbench: Settings UI, thread profile binding, objects, and transports",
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

      // 1. Verify the server runs with the real compiled Go sidecar and create an SAP profile in UI.
      await t3.open("/settings/sap/landscape");

      const health = (await browser.evaluate(async () => {
        const response = await fetch("/api/sap-ade/health", { credentials: "include" });
        return (await response.json()) as JsonValue;
      })) as {
        readonly ok: boolean;
        readonly enabled: boolean;
        readonly goSidecar: { readonly available: boolean; readonly executable: string };
      };
      expect(health.ok).toBe(true);
      expect(health.enabled).toBe(true);
      expect(health.goSidecar.available).toBe(true);
      expect(health.goSidecar.executable).toContain("sap-ade-sidecar");

      // Clean up only our own profile if left behind by a prior retry attempt.
      await cleanupSapProfile(sapRpc, { label: sapMock.label });

      const addProfileBtn = screen.getByRole("button", /^Добавить(?: профиль)?$/).first();
      await expect(addProfileBtn).toBeVisible({ timeout: 90_000 });
      await addProfileBtn.tap();
      await browser.locator('input[aria-label="URL шлюза SAP"]').fill(sapMock.baseUrl);
      await screen.getByRole("button", /^(?:Загрузить|Обновить) каталог$/).tap();

      const systemSelect = browser.locator('select[aria-label="Система и клиент"]');
      await expect(systemSelect).toContainText(sapMock.label);
      await expect(systemSelect).toHaveValue(`${sapMock.systemId}:${sapMock.client}`);
      await browser.locator('input[aria-label="Название профиля"]').fill(sapMock.label);
      await expect(browser.locator('input[aria-label="Название профиля"]')).toHaveValue(
        sapMock.label,
      );
      await browser.locator('input[aria-label="Логин"]').fill("DEVUSER");
      await browser.locator('input[aria-label="Пароль"]').fill("secret");

      // Parallel workers may bump sap.settings.revision while the form is open; retry after UI rebase.
      const saveBtn = screen.getByRole("button", "Проверить и сохранить", { exact: true });
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await saveBtn.tap();
        try {
          await expect(saveBtn).toHaveCount(0, { timeout: 10_000 });
          break;
        } catch {
          if ((await saveBtn.count()) === 0) break;
        }
      }

      await expect(screen.getByText(sapMock.label, { exact: true }).first()).toBeVisible();
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("takt/"))).toBe(true);

      // 2. Create a worktree thread and bind the SAP profile strictly at thread scope.
      const thread = await createWorktreeThread(projectPath, "Orders SAP Workbench");
      savedThreadId = thread.threadId;
      savedWorkspaceId = thread.worktreePath;
      await t3.open(thread);

      const threadProfileTrigger = browser.locator('[data-slot="sap-profile-trigger"]');
      await expect(threadProfileTrigger).toBeVisible({ timeout: 30_000 });
      await threadProfileTrigger.tap();
      const threadProfileMenu = browser.locator('[data-slot="sap-profile-menu"]');
      await expect(threadProfileMenu).toBeVisible();
      await browser
        .locator('[data-slot="sap-profile-menu"] [data-slot="sap-profile-option"]')
        .filter({ hasText: sapMock.label })
        .tap();
      await expect(threadProfileTrigger).toContainText(sapMock.label, { timeout: 30_000 });

      const context = await sapRpc<{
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
        context.workspace?.id ??
        context.workspace?.workspaceId ??
        context.workspaceId ??
        thread.worktreePath;
      savedWorkspaceId = workspaceId;

      await expect(browser.locator('[data-testid="sap-sidebar-badge"]')).toHaveCount(0);
      await openSapPanel();

      // Thread must show the 2-tab SAP header without manual worktree attach UI.
      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      await expect(sapTabs).toBeVisible({ timeout: 30_000 });
      await expect(sapTabs.getByRole("tab", /Объекты/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Транспорты/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Сводка|Ожидающие|Подтверждённые/)).toHaveCount(0);
      await expect(browser.locator('[aria-label="Разделы SAP Worktree"]')).toHaveCount(0);
      await expect(screen.getByText("Привязать к SAP")).toHaveCount(0);

      // Bind primary transport RD0K900101 via RPC using the already-resolved workspaceId.

      await sapRpc(
        "sap.bindTransport",
        { workspaceId, number: sapMock.primaryTransport },
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId,
          threadId: thread.threadId,
        },
      );
      savedTransportBound = true;

      // Modify src/zcl_order_service.clas.abap in the thread worktree so Objects surfaces it as a changed object.
      NodeFS.writeFileSync(
        NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap"),
        `${LOCAL_MODIFIED_CLASS_SOURCE}\n" E2E local change in worktree\n`,
        "utf8",
      );

      // Reload thread (SAP panel stays persisted open): Objects and Transports tabs must load
      // cleanly without stuck skeletons and reflect changed class ZCL_ORDER_SERVICE + bound transport.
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
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("takt/"))).toBe(true);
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
          ).catch((unbindError) => {
            const message =
              unbindError instanceof Error ? unbindError.message : String(unbindError ?? "");
            if (!testFailed && !/not_found|not found|не привязан/i.test(message)) {
              throw unbindError;
            }
          });
        }
        await cleanupSapProfile(sapRpc, {
          label: sapMock.label,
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
