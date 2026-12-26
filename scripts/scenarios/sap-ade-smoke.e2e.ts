// oxlint-disable effecttsgo/node-builtin-import -- E2E smoke script runs outside the Effect platform layer.
// oxlint-disable effecttsgo/global-fetch -- Browser-side fetch inside browser.evaluate runs in Chromium with session cookies.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, type JsonValue } from "e2e";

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
import { test, WEB } from "./t3.ts";

interface CapturedPageErrors {
  readonly errors: ReadonlyArray<string>;
}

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

      await cleanupSapProfile(sapRpc, { label: sapMock.label });

      const addProfileBtn = screen.getByRole("button", /^Добавить(?: профиль)?$/).first();
      await expect(addProfileBtn).toBeVisible({ timeout: 90_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(addProfileBtn).toBeEnabled({ timeout: 30_000 });
      await addProfileBtn.tap();
      await browser.locator('input[aria-label="URL системы"]').fill(sapMock.baseUrl);
      await screen.getByRole("button", "Выбрать из каталога", { exact: true }).tap();

      const systemSelect = browser.locator('select[aria-label="Система и мандант"]');
      await expect(systemSelect).toContainText(sapMock.label);
      await expect(systemSelect).toHaveValue(`${sapMock.systemId}:${sapMock.client}`);
      await browser.locator('input[aria-label="Название профиля"]').fill(sapMock.label);
      await expect(browser.locator('input[aria-label="Название профиля"]')).toHaveValue(
        sapMock.label,
      );
      await browser.locator('input[aria-label="Пользователь"]').fill("DEVUSER");
      await browser.locator('input[aria-label="Пароль"]').fill("secret");

      const saveBtn = screen.getByRole("button", "Создать профиль", { exact: true });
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
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId,
          threadId: thread.threadId,
        },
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

test(
  "SAP ADE smoke: in-place where-used, ST22 dumps, history ResizeObserver, SE16, and reload restore",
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
      const overflowMenu = browser.locator('[data-slot="object-overflow-menu"]');
      await expect(overflowMenu).toBeVisible();
      await overflowMenu.getByRole("menuitem", "Где используется", { exact: true }).tap();
      const whereUsedSurface = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(whereUsedSurface).toBeVisible();
      await expect(
        whereUsedSurface.getByText("Ищем использования ZCL_ORDER_SERVICE в SAP…"),
      ).toBeVisible();

      await switchToSapTab();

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

      await switchToSapTab();
      await openObjectAction("ZTAB_ORDERS", "Данные таблицы");
      const tableDataSurface = sapViewSurface("table:ZTAB_ORDERS");
      await expect(tableDataSurface).toBeVisible();
      await expect(tableDataSurface.getByText("ORD-0001").first()).toBeVisible();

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

      await drainPageErrors("before-reload");
      await t3.open(thread);
      await installErrorCollector();

      const restoredWhereUsed = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(restoredWhereUsed).toBeVisible({ timeout: 45_000 });
      await expect(restoredWhereUsed.getByText("ZREP_ORDER_LIST").first()).toBeVisible({
        timeout: 30_000,
      });

      await browser.locator('button[aria-label="Close SE16: ZTAB_ORDERS"]').tap();
      await expect(sapViewSurface("table:ZTAB_ORDERS")).toHaveCount(0);
      await app.screenshot("sap-views-hydration");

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
