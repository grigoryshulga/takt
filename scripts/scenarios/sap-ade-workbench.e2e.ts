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
  "SAP ADE workbench: Settings UI, auto-attach worktree, transports, and approvals",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({ label: "ERP DEV 100 Workbench" });
    const sapRpc = createBrowserSapRpc(browser);
    const { openSapPanel } = createSapUiHelpers(browser, screen);
    let savedThreadId: string | undefined;
    let savedWorkspaceId: string | undefined;

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-orders-workbench", {
        "src/zcl_order_service.clas.abap": LOCAL_MODIFIED_CLASS_SOURCE,
      });

      // 1. Verify the server runs with the real compiled Go sidecar and create an SAP profile in UI.
      await t3.open("/settings/sap");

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

      // 2. Bind profile to the project and confirm autoAttachWorktrees turns on.
      await t3.open("/settings/projects");
      const projectBtn = screen.getByRole("button", /^sap-orders-workbench\b/);
      await expect(projectBtn).toBeVisible({ timeout: 45_000 });
      await projectBtn.tap();
      const sapSection = browser.locator("#project-sap-ade");
      await expect(sapSection).toBeVisible();

      const repoSwitch = browser.locator('#project-sap-ade [aria-label="SAP-репозиторий"]');
      await repoSwitch.tap();

      const profileTrigger = browser.locator(
        '#project-sap-ade [aria-label="Профиль SAP по умолчанию"]',
      );
      await expect(profileTrigger).toBeVisible();
      await profileTrigger.tap();
      await screen.getByRole("option", new RegExp(sapMock.label)).tap();

      const autoAttachSwitch = browser.locator(
        '#project-sap-ade [aria-label="Автоматически привязывать новые worktree"]',
      );
      await expect(autoAttachSwitch).toBeVisible();
      await expect(autoAttachSwitch).toHaveAttribute("aria-checked", "true");

      // 3. Create a worktree thread -> automatic worktree attachment happens via autoAttachWorktrees.
      const thread = await createWorktreeThread(projectPath, "Orders SAP Workbench");
      savedThreadId = thread.threadId;
      savedWorkspaceId = thread.worktreePath;
      await t3.open(thread);

      let workspaceId = "";
      await expect
        .poll(
          async () => {
            const bindingsSummary =
              await sapRpc<
                Readonly<
                  Record<string, { readonly workspaceId: string; readonly worktreePath: string }>
                >
              >("sap.bindings.summary");
            const boundWorkspace =
              bindingsSummary[thread.worktreePath] ??
              Object.values(bindingsSummary).find(
                (entry) => entry.worktreePath === thread.worktreePath,
              );
            workspaceId = boundWorkspace?.workspaceId ?? "";
            return workspaceId.length > 0;
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      await expect(browser.locator('[data-testid="sap-sidebar-badge"]')).toHaveCount(0);
      await openSapPanel();

      // Worktree must be auto-attached without manual attach UI and show the 3-tab SAP header.
      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      await expect(sapTabs).toBeVisible({ timeout: 30_000 });
      await expect(sapTabs.getByRole("tab", /Ожидающие/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Подтверждённые/)).toBeVisible();
      await expect(sapTabs.getByRole("tab", /Сводка/)).toBeVisible();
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

      // Modify src/zcl_order_service.clas.abap in the thread worktree so Сводка surfaces it as a changed object.
      NodeFS.writeFileSync(
        NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap"),
        `${LOCAL_MODIFIED_CLASS_SOURCE}\n" E2E local change in worktree\n`,
        "utf8",
      );

      // Reload thread (SAP panel stays persisted open): Summary and Confirmed tabs must load
      // cleanly without stuck skeletons and reflect bound transport + changed class ZCL_ORDER_SERVICE.
      await t3.open(thread);
      const reloadedTabs = browser.locator('[aria-label="Разделы SAP"]');
      await expect(reloadedTabs).toBeVisible({ timeout: 45_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);

      await reloadedTabs.getByRole("tab", /Сводка/).tap();
      await expect(browser.locator('[data-slot="sap-publications-summary"]')).toBeVisible({
        timeout: 30_000,
      });
      await expect(screen.getByText(sapMock.primaryTransport).first()).toBeVisible();
      await expect(screen.getByText(/ZCL_ORDER_SERVICE/).first()).toBeVisible();
      await browser.locator('[data-slot="sap-object-chain-toggle"]').first().tap();
      await expect(browser.locator('[data-slot="sap-object-state-chain"]').first()).toContainText(
        "Исходная версия",
      );
      await expect(browser.locator('[data-slot="sap-object-state-chain"]').first()).toContainText(
        "Текущие правки",
      );
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);

      await reloadedTabs.getByRole("tab", /Подтверждённые/).tap();
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);
      await expect(screen.getByText("Нет подтверждённых публикаций").first()).toBeVisible();

      // 4. Propose a sap_create_transport plan and verify Ожидающие tab shows badge and plan without SAP_JOURNAL_INVALID.
      await sapRpc(
        "sap.operations.prepare",
        {
          workspaceId,
          name: "sap_create_transport",
          args: { text: "E2E planned transport", packageName: "ZPKG_ORDERS" },
          title: "Создать транспорт для E2E",
          description: "Проверка плана sap_create_transport во вкладке Ожидающие",
        },
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId,
          threadId: thread.threadId,
        },
      );

      const pendingTab = reloadedTabs.getByRole("tab", /Ожидающие/);
      await pendingTab.tap();
      await expect(screen.getByText("Создать транспорт для E2E").first()).toBeVisible();
      await expect(pendingTab).toContainText("1");
      await expect(screen.getByText(/SAP_JOURNAL_INVALID/i)).toHaveCount(0);
      await app.screenshot("sap-workbench-approvals");

      expect(sapMock.unhandledRequests).toEqual([]);
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("takt/"))).toBe(true);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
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
