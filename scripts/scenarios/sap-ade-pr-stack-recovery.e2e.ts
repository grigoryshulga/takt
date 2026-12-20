// oxlint-disable effecttsgo/node-builtin-import -- E2E scenario edits local worktree ABAP files directly on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  createBrowserSapRpc,
  createSapMcpClient,
  createWorktreeThread,
  seedSapProfileAndAttachThread,
  type SapMcpClient,
} from "./sap-ade-e2e-helpers.ts";
import {
  MOCK_CLASS_SOURCE,
  MOCK_REPORT_SOURCE,
  startSapMockServer,
} from "./sap-ade-mock-server.ts";
import {
  assertFlatUiAndNoQas,
  bindTransportAndCheckoutOrderObjects,
  drainBrowserDiagnostics,
  installBrowserErrorTrap,
  prRowNamePattern,
  triggerHumanMergeInDetailPanel,
  verifyGoSidecarHealth,
  type SapPrCommitOutput,
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP PR stack recovery E2E: needs_attention fault injection, resume merge, and unblocked child PR",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({
      label: "DEV PR Stack E2E",
      systemId: "dev-100",
      client: "100",
      transportPrefix: "DEVK900",
    });
    const sapRpc = createBrowserSapRpc(browser);

    let profileId: string | undefined;
    let workspaceId: string | undefined;
    let panelCaller:
      | {
          readonly surface: "panel";
          readonly contributionId: "sap";
          readonly workspaceId: string;
          readonly threadId: string;
        }
      | undefined;
    const createdPrIds: Array<string> = [];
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
      const projectPath = await t3.project("sap-pr-stack-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
        "src/zrep_order_list.prog.abap": `${MOCK_REPORT_SOURCE.join("\n")}\n`,
      });

      const thread = await createWorktreeThread(projectPath, "SAP PR Stack E2E");
      await navigateAndTrap(thread);
      await verifyGoSidecarHealth(browser);

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      profileId = attached.profileId;
      const prRepository = `sap-pr/${profileId}`;
      workspaceId = attached.workspaceId;
      panelCaller = {
        surface: "panel",
        contributionId: "sap",
        workspaceId,
        threadId: thread.threadId,
      };

      await bindTransportAndCheckoutOrderObjects(sapRpc, sapMock, workspaceId, panelCaller);

      mcpClient = await createSapMcpClient({
        sapRpc,
        worktreePath: thread.worktreePath,
        threadId: thread.threadId,
      });

      const classFilePath = NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap");
      const reportFilePath = NodePath.join(thread.worktreePath, "src/zrep_order_list.prog.abap");

      const parentClassSource =
        MOCK_CLASS_SOURCE.map((line) =>
          line.includes("ORD-0004") ? "    rv_order_id = 'ORD-0201'." : line,
        ).join("\n") + "\n";
      const parentReportSource =
        MOCK_REPORT_SOURCE.map((line) =>
          line.includes("1250.00")
            ? "  gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '2500.00' )."
            : line,
        ).join("\n") + "\n";
      NodeFS.writeFileSync(classFilePath, parentClassSource, "utf8");
      NodeFS.writeFileSync(reportFilePath, parentReportSource, "utf8");

      const parentPr = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        createNew: true,
        prTitle: "Родительский PR стека: сервис и отчёт",
        prBody: "Обновляет класс сервиса и отчёт по заказам.",
        commitTitle: "Обновить сервис и отчёт",
        paths: ["src/zcl_order_service.clas.abap", "src/zrep_order_list.prog.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(parentPr.prNumber).toBeGreaterThan(0);
      createdPrIds.push(parentPr.prId);

      const childReportSource = parentReportSource.replace(
        "Created order:",
        "Created stacked order:",
      );
      NodeFS.writeFileSync(reportFilePath, childReportSource, "utf8");

      const childPr = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        createNew: true,
        dependsOn: parentPr.prId,
        prTitle: "Дочерний PR стека: вывод отчёта",
        prBody: "Уточняет вывод отчёта после родительского PR.",
        commitTitle: "Уточнить вывод отчёта",
        paths: ["src/zrep_order_list.prog.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(childPr.prNumber).toBeGreaterThan(parentPr.prNumber);
      createdPrIds.push(childPr.prId);

      // Inspect child PR -> stack layer 2/2 and blocked banner
      await navigateAndTrap("/pull-requests");
      const prRegion = screen.getByRole("region", "Pull requests");
      await expect(prRegion).toBeVisible({ timeout: 30_000 });
      const refreshPrsBtn = prRegion.getByRole("button", "Refresh pull requests");
      if ((await refreshPrsBtn.count()) > 0) {
        await refreshPrsBtn.first().tap();
      }
      const childRow = prRegion
        .getByRole("button", prRowNamePattern("Дочерний PR стека: вывод отчёта", prRepository))
        .first();
      await expect(childRow).toBeVisible({ timeout: 45_000 });
      await expect(childRow).toContainText("2/2");
      await childRow.tap();

      const blockedBanner = browser.locator('[data-banner-kind="stack-blocked"]');
      await expect(blockedBanner).toBeVisible({ timeout: 30_000 });
      await expect(blockedBanner).toContainText(
        `Ожидает публикации родительского PR #${parentPr.prNumber}`,
      );

      // Inject one-shot activation failure on step 2 of parent PR (step 1 succeeds -> needs_attention)
      sapMock.failNextActivationOnce({
        skipCount: 1,
        message: "Ошибка активации 2-го шага (E2E fault injection)",
      });

      const parentRow = prRegion
        .getByRole(
          "button",
          prRowNamePattern("Родительский PR стека: сервис и отчёт", prRepository),
        )
        .first();
      await expect(parentRow).toBeVisible({ timeout: 30_000 });
      await parentRow.tap();
      await triggerHumanMergeInDetailPanel(browser);

      await expect
        .poll(
          async () => {
            const snap = await sapRpc<{
              readonly pr?: {
                readonly state?: string;
                readonly mergeJob?: { readonly state?: string; readonly errorMessage?: string };
                readonly reconcileReport?: { readonly outcome?: string; readonly summary?: string };
              };
            }>("sap.pr.get", { prId: parentPr.prId }, panelCaller);
            if (snap.pr?.state === "needs_attention") return "needs_attention";
            if (snap.pr?.mergeJob?.state === "failed" && snap.pr.state === "open") {
              throw new Error(
                `Parent PR reverted to open instead of needs_attention: ${JSON.stringify({
                  mergeJob: snap.pr.mergeJob,
                  reconcileReport: snap.pr.reconcileReport,
                  recentRequests: sapMock.requests.slice(-8),
                })}`,
              );
            }
            return snap.pr?.state ?? "unknown";
          },
          { timeout: 30_000 },
        )
        .toBe("needs_attention");

      const needsAttentionBanner = browser.locator(
        '[data-slot="sap-pr-merge-status-banner"][data-pr-state="needs_attention"]',
      );
      await expect(needsAttentionBanner).toBeVisible({ timeout: 20_000 });
      const resumeBtn = needsAttentionBanner.getByRole("button", /^Долить оставшиеся/);
      const acceptBtn = needsAttentionBanner.getByRole("button", "Принять состояние SAP", {
        exact: true,
      });
      await expect(resumeBtn).toBeVisible();
      await expect(acceptBtn).toBeVisible();
      await assertFlatUiAndNoQas(browser, "main");
      await app.screenshot("sap-pr-needs-attention");

      // Resume merge -> second pass succeeds -> parent PR becomes merged
      await resumeBtn.tap();
      await expect(
        browser.locator(
          `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${parentPr.prNumber}"][data-pr-state="merged"]`,
        ),
      ).toBeVisible({ timeout: 45_000 });
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0201");
      expect(sapMock.getObjectLines("ZREP_ORDER_LIST")?.join("\n") ?? "").toContain("2500.00");

      // Child PR is now unblocked (wait for detail hydration before checking 0 blocked banners)
      await childRow.tap();
      await expect(
        screen.getByRole("button", `Open pull request #${childPr.prNumber} on host`).first(),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        browser
          .locator(
            'button[aria-label="Merge"], button[aria-label="Squash and merge"], button[aria-label="Rebase and merge"]',
          )
          .first(),
      ).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          async () => {
            const snap = await sapRpc<{
              readonly pr?: {
                readonly state?: string;
                readonly stack?: { readonly membership?: { readonly blockedByParent?: boolean } };
              };
            }>("sap.pr.get", { prId: childPr.prId }, panelCaller);
            return `${snap.pr?.state ?? ""}:${String(snap.pr?.stack?.membership?.blockedByParent)}`;
          },
          { timeout: 20_000 },
        )
        .toBe("open:false");
      await expect(browser.locator('[data-banner-kind="stack-blocked"]')).toHaveCount(0);

      // Final hygiene checks
      expect(sapMock.unhandledRequests).toEqual([]);
      await drainDiagnostics();
      expect(collectedErrors).toEqual([]);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        mcpClient?.close();
        if (panelCaller && workspaceId) {
          for (const prId of [...createdPrIds].reverse()) {
            await sapRpc("sap.pr.close", { prId, workspaceId }, panelCaller).catch(() => {});
          }
        }
        if (profileId) {
          await cleanupSapProfile(sapRpc, {
            id: profileId,
            threadId: panelCaller?.threadId,
            workspaceId,
          }).catch((cleanupError) => {
            const message =
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError ?? "");
            // Sidecar v1.4.1 checks PR-linked transports even after merge/close and reads top-level
            // `status` instead of `header.status`, returning BINDING_STATE_UNKNOWN on teardown.
            if (!/BINDING_STATE_UNKNOWN|BINDING_TRANSPORT_OPEN/.test(message) && !testFailed) {
              throw cleanupError;
            }
          });
        }
      } finally {
        await sapMock.close();
      }
    }
  },
);
