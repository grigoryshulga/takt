// @effect-diagnostics globalFetch:off -- Browser-side fetch inside browser.evaluate runs in Chromium with session cookies.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, type JsonValue } from "e2e";

type JsonObject = { readonly [key: string]: JsonValue };
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { T3_HOME } from "../e2e.config.ts";
import { MOCK_CLASS_SOURCE, startSapMockServer } from "./sap-ade-mock-server.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const LOCAL_MODIFIED_CLASS_SOURCE =
  [
    ...MOCK_CLASS_SOURCE.slice(0, 15),
    '    " Local E2E change for Diff SAP',
    "    rv_order_id = 'ORD-0005'.",
    ...MOCK_CLASS_SOURCE.slice(16),
  ].join("\n") + "\n";

const decodeLaunched = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);

const createWorktreeThread = (project: string, title: string) =>
  runPromise(
    Effect.gen(function* () {
      const cli = makeState(T3_HOME).cli;
      const started = yield* cli(
        [
          "thread",
          "start",
          project,
          "Prepare SAP order workbench",
          "--title",
          title,
          "--worktree",
          "main",
          "--provider",
          "devReplay",
          "--model",
          "showcase",
          "--wait",
          "--json",
        ],
        [0, 2],
      ).pipe(
        Effect.retry({
          schedule: Schedule.spaced("250 millis"),
          times: 40,
          while: (error) => error.message.includes("is not advertised by provider devReplay"),
        }),
      );
      return yield* decodeLaunched(started.stdout);
    }),
  );

test(
  "SAP ADE end-to-end workbench flow runs against the real Go sidecar",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const engineMode = await runPromise(
      Effect.map(HostProcess.Environment, (env) => env.SAP_ADE_ENGINE?.trim().toLowerCase() ?? ""),
    );
    expect(engineMode === "" || engineMode === "go").toBe(true);

    const sapMock = await startSapMockServer();

    const sapRpc = async <T = unknown>(
      method: string,
      params: JsonObject = {},
      caller?: JsonObject,
    ): Promise<T> => {
      const payload: JsonObject = caller ? { method, params, caller } : { method, params };
      const raw = await browser.evaluate(async (arg: JsonValue) => {
        const input = arg as {
          readonly method: string;
          readonly params: JsonObject;
          readonly caller?: JsonObject;
        };
        const response = await fetch(`/api/sap-ade/rpc/${encodeURIComponent(input.method)}`, {
          method: "POST",
          credentials: "include",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            params: input.params,
            caller: input.caller ?? { surface: "panel", contributionId: "sap" },
          }),
        });
        const text = await response.text();
        if (!text) {
          return {
            ok: false,
            code: `http_${response.status}`,
            error: `Empty response body (HTTP ${response.status})`,
          };
        }
        return JSON.parse(text) as JsonValue;
      }, payload);
      const result = raw as {
        readonly ok?: boolean;
        readonly data?: unknown;
        readonly error?: string;
        readonly code?: string;
      } | null;
      if (!result?.ok) {
        throw new Error(
          `SAP RPC ${method} failed (${result?.code ?? "error"}): ${result?.error ?? "unknown error"}`,
        );
      }
      return result.data as T;
    };

    const openSapPanel = async () => {
      const toggleBtn = screen.getByRole("button", "Toggle right panel");
      await expect(toggleBtn).toBeVisible({ timeout: 45_000 });
      await toggleBtn.tap();
      await browser
        .locator('[aria-label="Open a surface"]')
        .getByRole("button", /^SAP\b/)
        .tap();
      await expect(browser.locator('[aria-label="Разделы SAP"]')).toBeVisible({ timeout: 45_000 });
    };

    const switchToSapTab = async () => {
      await screen.getByRole("button", "SAP", { exact: true }).first().tap();
      await expect(browser.locator('[aria-label="Разделы SAP"]')).toBeVisible();
    };

    const openObjectAction = async (objectName: string, actionLabel: string) => {
      const trigger = browser.locator(
        `[data-slot="sap-object-action-menu-trigger"][aria-label="Действия для ${objectName}"]`,
      );
      await expect(trigger).toBeVisible();
      await trigger.tap();
      const menu = browser.locator('[data-slot="sap-object-action-menu"]');
      await expect(menu).toBeVisible();
      await menu.getByRole("button", actionLabel, { exact: true }).tap();
    };

    const sapViewSurface = (viewKey: string) =>
      browser.locator(`[data-slot="sap-view-surface"][data-sap-view-key="${viewKey}"]`);

    const assertNoRawSapJsonTab = async () => {
      const rawJsonEntries = screen.getByText(/\.(sap-inspect|sap-table|sap-diff)\.json/i);
      expect(await rawJsonEntries.count()).toBe(0);
    };

    try {
      const projectPath = await t3.project("sap-orders", {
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

      // Clear any profiles persisted by a prior retry attempt on the same server.
      const existingSettings = await sapRpc<{
        readonly revision: number;
        readonly profiles: ReadonlyArray<{ readonly id: string }>;
      }>("sap.settings", {}, { surface: "settings", contributionId: "sap" });
      if (existingSettings.profiles.length > 0) {
        let rev = existingSettings.revision;
        for (const profile of existingSettings.profiles) {
          const updated = await sapRpc<{ readonly revision: number }>(
            "sap.settingsDeleteProfile",
            { id: profile.id, revision: rev, confirmed: true },
            { surface: "settings", contributionId: "sap" },
          );
          rev = updated.revision;
        }
        await t3.open("/settings/sap");
      }

      const addProfileBtn = screen.getByRole("button", "Добавить профиль", { exact: true });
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
      await screen.getByRole("button", "Проверить и сохранить", { exact: true }).tap();

      await expect(screen.getByText(sapMock.label, { exact: true }).first()).toBeVisible();
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("Go-http-client"))).toBe(
        true,
      );

      // 2. Bind profile to the project and confirm autoAttachWorktrees turns on.
      await t3.open("/settings/projects");
      const projectBtn = screen.getByRole("button", /^sap-orders\b/);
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
      await app.screenshot("sap-project-settings");

      // 3. Create a worktree thread -> automatic worktree attachment happens via autoAttachWorktrees.
      const thread = await createWorktreeThread(projectPath, "Orders SAP Workbench");
      await t3.open(thread);
      await expect(browser.locator('[data-testid="sap-sidebar-badge"]').first()).toBeVisible({
        timeout: 60_000,
      });
      await openSapPanel();

      // Worktree must be auto-attached to ERP DEV 100 without manual attach UI.
      const worktreeTabs = browser.locator('[aria-label="Разделы SAP Worktree"]');
      await expect(worktreeTabs).toBeVisible({ timeout: 30_000 });
      await expect(screen.getByText("Привязать к SAP")).toHaveCount(0);

      // Bind primary transport RD0K900101 in Transports tab, then reload to verify immediate load.
      await worktreeTabs.getByRole("tab", /Запросы/).tap();
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);

      await screen.getByRole("button", "Добавить запрос").first().tap();
      await screen.getByRole("tab", "По номеру", { exact: true }).tap();
      await browser.locator('input[placeholder="DEVK900123"]').fill(sapMock.primaryTransport);
      await screen.getByRole("button", "Привязать", { exact: true }).tap();
      await expect(screen.getByText(sapMock.primaryTransport).first()).toBeVisible();

      // Reload thread (SAP panel stays persisted open): Objects & Transports must load immediately
      // without stuck skeletons and without clicking "Обновить".
      await t3.open(thread);
      await expect(browser.locator('[aria-label="Разделы SAP"]')).toBeVisible({ timeout: 45_000 });

      await expect(screen.getByText("ZPKG_ORDERS").first()).toBeVisible({ timeout: 30_000 });
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);
      await app.screenshot("sap-worktree-objects");

      await browser
        .locator('[aria-label="Разделы SAP Worktree"]')
        .getByRole("tab", /Запросы/)
        .tap();
      await expect(screen.getByText(sapMock.primaryTransport).first()).toBeVisible();
      await expect(screen.getByText("Orders service workbench v0.8.0").first()).toBeVisible();
      await expect(browser.locator('[data-slot="sap-skeleton"]')).toHaveCount(0);
      await app.screenshot("sap-worktree-transports");

      // 4. Propose a sap_create_transport plan and verify Approvals tab loads without SAP_JOURNAL_INVALID.
      const bindingsSummary =
        await sapRpc<
          Readonly<Record<string, { readonly workspaceId: string; readonly worktreePath: string }>>
        >("sap.bindings.summary");
      const boundWorkspace = Object.values(bindingsSummary)[0];
      if (!boundWorkspace?.workspaceId) {
        throw new Error("Expected an auto-attached SAP workspace from sap.bindings.summary");
      }

      await sapRpc(
        "sap.operations.prepare",
        {
          workspaceId: boundWorkspace.workspaceId,
          name: "sap_create_transport",
          args: { text: "E2E planned transport", packageName: "ZPKG_ORDERS" },
          title: "Создать транспорт для E2E",
          description: "Проверка плана sap_create_transport во вкладке Публикация",
        },
        {
          surface: "panel",
          contributionId: "sap",
          workspaceId: boundWorkspace.workspaceId,
          threadId: thread.threadId,
        },
      );

      await browser
        .locator('[aria-label="Разделы SAP Worktree"]')
        .getByRole("tab", /Публикация/)
        .tap();
      await expect(screen.getByText("Создать транспорт для E2E").first()).toBeVisible();
      await expect(screen.getByText("Новый запрос Workbench").first()).toBeVisible();
      await expect(screen.getByText(/SAP_JOURNAL_INVALID/i)).toHaveCount(0);
      await app.screenshot("sap-worktree-approvals");

      // 5. Switch to Repository search and verify compact type chevron stays on the same row as chips.
      await browser.locator('[aria-label="Разделы SAP"]').getByRole("tab", "Репозиторий").tap();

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

      // Search Z* objects in Repository.
      await browser.locator('input[aria-label="Имя или маска"]').fill("Z*");
      await screen.getByRole("button", "Найти", { exact: true }).tap();

      await expect(screen.getByText("ZCL_ORDER_SERVICE", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZREP_ORDER_LIST", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZTAB_ORDERS", { exact: true }).first()).toBeVisible();
      await expect(screen.getByText("ZSTR_ORDER_ITEM", { exact: true }).first()).toBeVisible();
      await app.screenshot("sap-repository-search");

      // 6. Double-click an object and "Открыть код" from context menu -> both open .abap files.
      await screen.getByText("ZREP_ORDER_LIST", { exact: true }).first().doubleTap();
      const reportTab = screen.getByText(/zrep_order_list.*\.abap/i).first();
      await expect(reportTab).toBeVisible();
      await expect(
        screen.getByText("REPORT zrep_order_list.", { exact: false }).first(),
      ).toBeVisible();
      await app.screenshot("sap-abap-file");

      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Открыть код");
      const classTab = screen.getByText(/zcl_order_service.*\.abap/i).first();
      await expect(classTab).toBeVisible();
      await expect(
        screen.getByText("CLASS zcl_order_service DEFINITION", { exact: false }).first(),
      ).toBeVisible();

      // 7. Context actions open dedicated closeable right-panel sap-view tabs (SapInspectorPane,
      //    SapTablePane) alongside .abap files without any modal backdrop, plus inline SapDiffCodeView.
      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Обзор класса");
      await expect(browser.locator('[data-slot="sap-modal"]')).toHaveCount(0);
      const classSurface = sapViewSurface("class:CLAS:ZCL_ORDER_SERVICE");
      await expect(classSurface).toBeVisible();
      await expect(classSurface.getByText("CREATE_ORDER").first()).toBeVisible();
      await expect(classSurface.getByText("ZIF_ORDER_API").first()).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-inspector-class");

      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Где используется");
      const whereUsedSurface = sapViewSurface("whereUsed:CLAS:ZCL_ORDER_SERVICE");
      await expect(whereUsedSurface).toBeVisible();
      await expect(whereUsedSurface.getByText("ZREP_ORDER_LIST").first()).toBeVisible();
      await expect(
        whereUsedSurface
          .getByText("DATA go_service TYPE REF TO zcl_order_service.", { exact: false })
          .first(),
      ).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-inspector-where-used");

      await switchToSapTab();
      await openObjectAction("ZTAB_ORDERS", "Данные таблицы");
      const tableDataSurface = sapViewSurface("table:ZTAB_ORDERS");
      await expect(tableDataSurface).toBeVisible();
      await expect(tableDataSurface.getByText("ORD-0001").first()).toBeVisible();
      await expect(tableDataSurface.getByText("CUST-100").first()).toBeVisible();
      await expect(tableDataSurface.getByText("1250.00").first()).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-table-data");

      await switchToSapTab();
      await openObjectAction("ZSTR_ORDER_ITEM", "Структура таблицы");
      const tableStructSurface = sapViewSurface("table:ZSTR_ORDER_ITEM");
      await expect(tableStructSurface).toBeVisible();
      await expect(tableStructSurface.getByText("ITEM_NO").first()).toBeVisible();
      await expect(tableStructSurface.getByText("MATNR").first()).toBeVisible();
      await expect(tableStructSurface.getByText("Код материала").first()).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-table-structure");

      // Multiple sap-view tabs stay open simultaneously and close cleanly via their tab close button.
      await expect(
        screen.getByRole("button", "ZCL_ORDER_SERVICE", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        screen.getByRole("button", "SE16: ZTAB_ORDERS", { exact: true }).first(),
      ).toBeVisible();
      await browser.locator('button[aria-label="Close SE16: ZSTR_ORDER_ITEM"]').tap();
      await expect(tableStructSurface).toHaveCount(0);

      await switchToSapTab();
      await openObjectAction("ZCL_ORDER_SERVICE", "Diff SAP");
      const diffFile = browser.locator("#sap-diff-file-0");
      await expect(diffFile).toBeVisible();
      await assertNoRawSapJsonTab();
      await app.screenshot("sap-diff-view");

      // Final integrity check: mock SAP server served Go sidecar requests with zero unhandled 404s.
      expect(sapMock.unhandledRequests).toEqual([]);
      expect(sapMock.requests.some((entry) => entry.userAgent.includes("Go-http-client"))).toBe(
        true,
      );
    } finally {
      await sapMock.close();
    }
  },
);
