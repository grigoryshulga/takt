import { expect } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  createBrowserSapRpc,
  createProjectThread,
  createSapMcpClient,
  seedSapProfileAndAttachThread,
  type SapMcpClient,
} from "./sap-ade-e2e-helpers.ts";
import { MOCK_CLASS_SOURCE, startSapMockServer } from "./sap-ade-mock-server.ts";
import {
  assertFlatUiAndNoQas,
  drainBrowserDiagnostics,
  installBrowserErrorTrap,
  resetPrWritingStyle,
  verifyGoSidecarHealth,
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP PR writing style E2E: Settings UI persistence, MCP context, and flat UI hygiene",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({
      label: "DEV PR Style E2E",
      systemId: "dev-100",
      client: "100",
      transportPrefix: "DEVK900",
    });
    const sapRpc = createBrowserSapRpc(browser);

    let profileId: string | undefined;
    let workspaceId: string | undefined;
    let threadId: string | undefined;
    let mcpClient: SapMcpClient | undefined;
    const collectedErrors: string[] = [];
    const drainDiagnostics = async (requireInstalled = true) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) {
        expect(diag.installed).toBe(true);
      }
      collectedErrors.push(...diag.errors);
    };
    const navigateAndTrap = async (target: Parameters<typeof t3.open>[0]) => {
      await drainDiagnostics(false).catch(() => {});
      await t3.open(target);
      await installBrowserErrorTrap(browser);
    };

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-pr-writing-style-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
      });

      const thread = await createProjectThread(
        projectPath,
        "SAP PR Writing Style E2E",
        app.baseUrl ?? "",
      );
      threadId = thread.threadId;
      await navigateAndTrap(thread);
      await verifyGoSidecarHealth(browser);

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      profileId = attached.profileId;
      workspaceId = attached.workspaceId;

      mcpClient = await createSapMcpClient({
        sapRpc,
        worktreePath: thread.worktreePath,
        threadId: thread.threadId,
      });

      const customStyleText =
        "Пиши заголовок SAP PR в повелительном наклонении на русском и указывай статус проверок.";
      let styleSaved = false;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await navigateAndTrap("/settings/sap/automation");
        const styleSection = browser.locator('[data-slot="sap-pr-writing-style-editor"]');
        await expect(styleSection).toBeVisible({ timeout: 30_000 });

        await screen.getByRole("button", "Свои для SAP PR", { exact: true }).tap();
        const styleTextarea = browser.locator(
          'textarea[aria-label="Свои инструкции для текстов SAP PR"]',
        );
        await expect(styleTextarea).toBeVisible();
        await styleTextarea.fill(customStyleText);

        const saveStyleBtn = styleSection.getByRole("button", "Сохранить", { exact: true });
        await expect(saveStyleBtn).toBeVisible();
        await saveStyleBtn.tap();
        try {
          await expect(styleSection).toContainText("Сохранено", { timeout: 6_000 });
          styleSaved = true;
          break;
        } catch {
          // Retry on parallel-worker sap.settings.revision conflict.
        }
      }
      expect(styleSaved).toBe(true);

      // Verify persisted in sap.settings and returned by sap_task_context
      const settingsAfter = await sapRpc<{
        readonly prWritingStyle?: { readonly mode?: string; readonly customInstructions?: string };
        readonly effectivePrWritingStyle?: {
          readonly source?: string;
          readonly instructions?: string;
        };
      }>("sap.settings", {}, { surface: "settings", contributionId: "sap" });
      expect(settingsAfter.prWritingStyle?.mode).toBe("custom");
      expect(settingsAfter.prWritingStyle?.customInstructions).toBe(customStyleText);
      expect(settingsAfter.effectivePrWritingStyle?.source).toBe("custom");
      expect(settingsAfter.effectivePrWritingStyle?.instructions).toBe(customStyleText);

      const taskContext = await mcpClient.callTool<{
        readonly prWritingStyle?: {
          readonly mode?: string;
          readonly customInstructions?: string;
          readonly effective?: { readonly source?: string; readonly instructions?: string };
        };
      }>("sap_task_context", {});
      const effectiveInstructions =
        taskContext.prWritingStyle?.effective?.instructions ??
        taskContext.prWritingStyle?.customInstructions;
      expect(taskContext.prWritingStyle?.mode).toBe("custom");
      expect(effectiveInstructions).toBe(customStyleText);

      await assertFlatUiAndNoQas(browser, "main");
      await app.screenshot("sap-pr-writing-style");

      expect(sapMock.unhandledRequests).toEqual([]);
      await drainDiagnostics();
      expect(collectedErrors).toEqual([]);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        mcpClient?.close();
        await resetPrWritingStyle(sapRpc).catch(() => {});
        if (profileId) {
          await cleanupSapProfile(sapRpc, {
            id: profileId,
            threadId,
            workspaceId,
          }).catch((cleanupError) => {
            if (!testFailed) throw cleanupError;
          });
        }
      } finally {
        await sapMock.close();
      }
    }
  },
);
