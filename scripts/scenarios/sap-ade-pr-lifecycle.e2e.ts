// oxlint-disable effecttsgo/node-builtin-import -- E2E scenario edits local worktree ABAP files directly on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect } from "e2e";

import {
  assertGoSidecarEngine,
  cleanupSapProfile,
  createBrowserSapRpc,
  createBrowserSapRpcRaw,
  createSapMcpClient,
  createSapUiHelpers,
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
  ABAP_OBJECT_LEAK_PATTERN,
  assertFlatUiAndNoQas,
  bindTransportAndCheckoutOrderObjects,
  drainBrowserDiagnostics,
  installBrowserErrorTrap,
  prRowNamePattern,
  readPrRowSnapshot,
  triggerHumanMergeInDetailPanel,
  verifyGoSidecarHealth,
  waitForBarrier,
  type SapJobsListOutput,
  type SapPrCommitOutput,
  type SapPrListOutput,
  type SapPublicationsHistoryOutput,
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

test(
  "SAP PR lifecycle E2E: ADR-0003, commits diff, background merge, history, and CTS pane",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({
      label: "DEV PR Lifecycle E2E",
      systemId: "dev-100",
      client: "100",
      transportPrefix: "DEVK900",
    });
    const sapRpc = createBrowserSapRpc(browser);
    const sapRpcRaw = createBrowserSapRpcRaw(browser);
    const { openSapPanel } = createSapUiHelpers(browser, screen);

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
    const collectedOpenedUrls: string[] = [];
    const drainDiagnostics = async (requireInstalled = true) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) {
        expect(diag.installed).toBe(true);
      }
      collectedErrors.push(...diag.errors);
      collectedOpenedUrls.push(...diag.openedUrls);
    };
    const navigateAndTrap = async (target: Parameters<typeof t3.open>[0]) => {
      await drainDiagnostics(false).catch(() => {});
      await t3.open(target);
      await installBrowserErrorTrap(browser);
    };

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-pr-lifecycle-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
        "src/zrep_order_list.prog.abap": `${MOCK_REPORT_SOURCE.join("\n")}\n`,
      });

      const thread = await createWorktreeThread(projectPath, "SAP PR Lifecycle E2E");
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

      // 1. ADR-0003 Security Gate & live RPC/MCP surface
      mcpClient = await createSapMcpClient({
        sapRpc,
        worktreePath: thread.worktreePath,
        threadId: thread.threadId,
      });

      const mcpTools = await mcpClient.listTools();
      const toolNames = new Set(mcpTools.map((tool) => tool.name));
      expect(toolNames.has("sap_pr_merge")).toBe(false);
      expect(toolNames.has("sap_pr_commit")).toBe(true);
      expect(toolNames.has("sap_pr_status")).toBe(true);
      expect(toolNames.has("sap_pr_update")).toBe(false);
      expect(toolNames.has("sap_pr_reply")).toBe(false);
      expect(toolNames.has("sap_pr_close")).toBe(false);

      const agentMergeAttempt = await sapRpcRaw(
        "sap.pr.merge",
        { prNumber: 1, workspaceId },
        { surface: "agent", contributionId: "sap", workspaceId, threadId: thread.threadId },
      );
      expect(agentMergeAttempt.ok).toBe(false);
      expect(agentMergeAttempt.code).toBe("ADR_0003_HUMAN_APPROVAL_REQUIRED");

      const initialPrList = await sapRpc<SapPrListOutput>(
        "sap.pr.list",
        { workspaceId },
        panelCaller,
      );
      expect(Array.isArray(initialPrList.pullRequests)).toBe(true);

      const initialJobs = await sapRpc<SapJobsListOutput>(
        "sap.jobs.list",
        { workspaceId },
        panelCaller,
      );
      expect(Array.isArray(initialJobs.jobs)).toBe(true);

      // 2. Full SAP PR lifecycle + per-commit diff + background merge
      const classFilePath = NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap");

      // Commit 1 on PR #1
      const pr1Commit1Source =
        MOCK_CLASS_SOURCE.map((line) =>
          line.includes("ORD-0004") ? "    rv_order_id = 'ORD-0101'." : line,
        ).join("\n") + "\n";
      NodeFS.writeFileSync(classFilePath, pr1Commit1Source, "utf8");

      const pr1Commit1 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        prTitle: "Обновить генерацию номера заказа",
        prBody: "Обновляет нумерацию заказов в сервисе.",
        commitTitle: "Итерация 1: обновить номер заказа",
        paths: ["src/zcl_order_service.clas.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(pr1Commit1.prNumber).toBeGreaterThan(0);
      expect(pr1Commit1.commit.oid.length).toBeGreaterThanOrEqual(7);
      createdPrIds.push(pr1Commit1.prId);

      // Commit 2 on PR #1
      const pr1Commit2Source =
        MOCK_CLASS_SOURCE.map((line) =>
          line.includes("ORD-0004")
            ? "    \" Вторая итерация PR #1\n    rv_order_id = 'ORD-0102'."
            : line,
        ).join("\n") + "\n";
      NodeFS.writeFileSync(classFilePath, pr1Commit2Source, "utf8");

      const pr1Commit2 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        prNumber: pr1Commit1.prNumber,
        commitTitle: "Итерация 2: уточнить формат номера заказа",
        paths: ["src/zcl_order_service.clas.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(pr1Commit2.prNumber).toBe(pr1Commit1.prNumber);
      expect(pr1Commit2.commit.oid).not.toBe(pr1Commit1.commit.oid);

      // Open /pull-requests and inspect PullRequestRow
      await navigateAndTrap("/pull-requests");
      const pr1Row = screen
        .getByRole("button", prRowNamePattern("Обновить генерацию номера заказа", prRepository))
        .first();
      await expect(pr1Row).toBeVisible({ timeout: 45_000 });

      let pr1RowSnap = { found: false, text: "", badgeText: "", pillState: "", pillText: "" };
      await expect
        .poll(
          async () => {
            pr1RowSnap = await readPrRowSnapshot(
              browser,
              "Обновить генерацию номера заказа",
              prRepository,
            );
            return `${pr1RowSnap.found}:${pr1RowSnap.badgeText}:${pr1RowSnap.pillState}`;
          },
          { timeout: 15_000 },
        )
        .toBe("true:DEV:open");
      expect(pr1RowSnap.text).not.toMatch(/\bQAS\b/i);
      expect(pr1RowSnap.text).not.toMatch(/\b100\b/);
      expect(pr1RowSnap.text).not.toMatch(ABAP_OBJECT_LEAK_PATTERN);

      // Open PullRequestDetailPanel for PR #1
      await pr1Row.tap();
      const prTabsNav = browser.locator('nav[aria-label="Pull request tabs"]');
      await expect(prTabsNav).toBeVisible({ timeout: 30_000 });
      const commitsTab = prTabsNav.getByRole("button", /^Commits\b/);
      await expect(commitsTab).toBeVisible({ timeout: 30_000 });
      await commitsTab.tap();

      const commitsList = browser.locator('[data-slot="sap-pr-commits-tab"]');
      await expect(commitsList).toBeVisible();
      const commitRows = browser.locator(
        '[data-slot="sap-pr-commits-tab"] [data-slot="sap-pr-commit-row"]',
      );
      await expect(commitRows).toHaveCount(2);
      await expect(commitsList).toContainText(pr1Commit1.commit.oid.slice(0, 7));
      await expect(commitsList).toContainText(pr1Commit2.commit.oid.slice(0, 7));
      await expect(commitsList).toContainText("Итерация 1: обновить номер заказа");
      await expect(commitsList).toContainText("Итерация 2: уточнить формат номера заказа");

      // Click "Diff коммита" on commit 1 -> switches to Code tab scoped to that commit
      await browser
        .locator(
          `[data-slot="sap-pr-commits-tab"] [data-commit-oid="${pr1Commit1.commit.oid}"] [data-slot="sap-pr-commit-diff-button"]`,
        )
        .tap();
      const codeTab = prTabsNav.getByRole("button", /^Code\b/);
      await expect(codeTab).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
      await expect(
        screen.getByRole("button", /Diff scope: Итерация 1: обновить номер заказа/),
      ).toBeVisible({ timeout: 20_000 });
      await expect(screen.getByText(/zcl_order_service\.clas\.abap/).first()).toBeVisible({
        timeout: 20_000,
      });
      const expandAllBtn = screen.getByRole("button", "Expand all files");
      if ((await expandAllBtn.count()) > 0) {
        await expandAllBtn.first().tap();
      }
      let commit1DiffText = "";
      await expect
        .poll(
          async () => {
            commit1DiffText = (await browser.evaluate(() => {
              const hosts = Array.from(document.querySelectorAll("diffs-container"));
              return hosts
                .map((host) => host.shadowRoot?.textContent ?? host.textContent ?? "")
                .join("\n");
            })) as string;
            return commit1DiffText;
          },
          { timeout: 20_000 },
        )
        .toContain("ORD-0101");
      expect(commit1DiffText).toContain("ORD-0004");
      expect(commit1DiffText).toContain("ORD-0101");
      expect(commit1DiffText).not.toContain("ORD-0102");
      expect(commit1DiffText).not.toContain("Вторая итерация PR #1");

      // Synthetic https://sap-pr.local/... link and "#1" host button stay inside Takt (no external window.open)
      const originBeforeLink = (await browser.evaluate(() => globalThis.location.origin)) as string;
      const openOnHostBtn = screen
        .getByRole("button", `Open pull request #${pr1Commit1.prNumber} on host`)
        .first();
      await expect(openOnHostBtn).toBeVisible({ timeout: 15_000 });
      await openOnHostBtn.tap();
      await drainDiagnostics();
      expect(collectedOpenedUrls.filter((url) => /^https?:\/\/sap-pr\.local\//i.test(url))).toEqual(
        [],
      );
      expect((await browser.evaluate(() => globalThis.location.origin)) as string).toBe(
        originBeforeLink,
      );
      await expect(prTabsNav).toBeVisible();

      // Launch background Merge with deterministic barrier to verify active banner + switch resilience
      const mergeBarrier = sapMock.pauseNextWrite({ objectName: "ZCL_ORDER_SERVICE" });
      const mergingBanner = browser.locator(
        '[data-slot="sap-pr-merge-status-banner"][data-pr-state="merging"]',
      );
      try {
        await triggerHumanMergeInDetailPanel(browser);
        await waitForBarrier(mergeBarrier.entered, 25_000, async () => {
          const prSnapshot = await sapRpc(
            "sap.pr.get",
            { prId: pr1Commit1.prId },
            panelCaller,
          ).catch((err) => String(err));
          return JSON.stringify({
            prSnapshot,
            recentRequests: sapMock.requests.slice(-10),
            unhandledRequests: sapMock.unhandledRequests,
          });
        });

        await expect(mergingBanner).toBeVisible({ timeout: 20_000 });
        await expect(mergingBanner).toContainText(/(?:Публикация в SAP|Запись в SAP)/);
        await expect(mergingBanner).toContainText(
          "Можно безопасно переключать треды и закрывать вкладку",
        );
        await assertFlatUiAndNoQas(browser, "main");

        // Switch to another route and come back — background merge must keep running uninterrupted
        await navigateAndTrap("/settings/sap");
        await expect(screen.getByText("Инструкции для текстов SAP PR").first()).toBeVisible({
          timeout: 30_000,
        });

        await navigateAndTrap("/pull-requests");
        const pr1RowDuringMerge = screen
          .getByRole("button", prRowNamePattern("Обновить генерацию номера заказа", prRepository))
          .first();
        await expect(pr1RowDuringMerge).toBeVisible({ timeout: 30_000 });
        let mergingRowSnap = { found: false, text: "", badgeText: "", pillState: "", pillText: "" };
        await expect
          .poll(
            async () => {
              mergingRowSnap = await readPrRowSnapshot(
                browser,
                "Обновить генерацию номера заказа",
                prRepository,
              );
              return mergingRowSnap.pillState;
            },
            { timeout: 20_000 },
          )
          .toBe("merging");
        expect(mergingRowSnap.pillText).toMatch(/(?:Публикация|Запись)/);
        await pr1RowDuringMerge.tap();
        await expect(mergingBanner).toBeVisible({ timeout: 20_000 });
      } finally {
        mergeBarrier.release();
      }

      const mergedBanner = browser.locator(
        `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${pr1Commit1.prNumber}"][data-pr-state="merged"]`,
      );
      await expect(mergedBanner).toBeVisible({ timeout: 45_000 });
      await expect(mergedBanner).toContainText("Опубликовано в DEV");
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0102");

      const prListAfterMerge = await sapRpc<SapPrListOutput>(
        "sap.pr.list",
        { workspaceId },
        panelCaller,
      );
      expect(
        prListAfterMerge.pullRequests.some(
          (item) => item.id === pr1Commit1.prId && item.state === "merged",
        ),
      ).toBe(true);
      const jobsAfterMerge = await sapRpc<SapJobsListOutput>(
        "sap.jobs.list",
        { workspaceId },
        panelCaller,
      );
      expect(jobsAfterMerge.jobs.some((job) => job.kind === "pr_merge")).toBe(true);

      const transportLink = browser.locator(
        `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${pr1Commit1.prNumber}"][data-pr-state="merged"] [data-slot="sap-pr-transport-link"]`,
      );
      await expect(transportLink).toBeVisible();
      await expect(transportLink).toHaveText(sapMock.primaryTransport);
      await app.screenshot("sap-pr-merged-banner");

      // Clicking transport link on /pull-requests stays inside Takt (no external browser navigation)
      await transportLink.tap();
      await drainDiagnostics();
      expect(
        collectedOpenedUrls.filter((url) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(url)),
      ).toEqual([]);
      expect((await browser.evaluate(() => globalThis.location.origin)) as string).toBe(
        originBeforeLink,
      );

      // Verify sap.publications.history contains merged PR #1 and history UI has 0 ABAP object names
      const history = await sapRpc<SapPublicationsHistoryOutput>(
        "sap.publications.history",
        { workspaceId },
        panelCaller,
      );
      const pr1HistoryEntry = history.entries.find((entry) => entry.id === pr1Commit1.prId);
      expect(pr1HistoryEntry).toBeDefined();
      expect(pr1HistoryEntry?.kind).toBe("sap_pr");
      expect(pr1HistoryEntry?.transport).toBe(sapMock.primaryTransport);
      expect(pr1HistoryEntry?.title ?? "").not.toMatch(ABAP_OBJECT_LEAK_PATTERN);
      expect(pr1HistoryEntry?.objectType ?? null).toBeNull();
      expect(pr1HistoryEntry?.objectName ?? null).toBeNull();

      await navigateAndTrap(thread);
      await openSapPanel();
      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      await sapTabs.getByRole("tab", /Подтверждённые/).tap();
      const historyContainer = browser.locator('[data-slot="sap-publications-history"]');
      await expect(historyContainer).toBeVisible({ timeout: 30_000 });
      await expect(historyContainer).toContainText("Обновить генерацию номера заказа");
      const historyCardText = (await browser.evaluate(() => {
        const container = document.querySelector('[data-slot="sap-publications-history"]');
        if (!container) return "";
        const entries = Array.from(
          container.querySelectorAll('[data-slot="sap-publication-entry"]'),
        );
        const match = entries.find((el) =>
          (el.textContent ?? "").includes("Обновить генерацию номера заказа"),
        );
        return match ? ((match as HTMLElement).innerText ?? match.textContent ?? "") : "";
      })) as string;
      expect(historyCardText).toContain("Обновить генерацию номера заказа");
      expect(historyCardText).not.toMatch(ABAP_OBJECT_LEAK_PATTERN);
      await assertFlatUiAndNoQas(browser, '[data-slot="sap-publications-history"]');

      // Opening the transport from the bound thread's Summary tab mounts CTS TransportDetailPane inside Takt
      await sapTabs.getByRole("tab", /Сводка/).tap();
      const transportChip = browser.locator(
        `[data-slot="sap-summary-transport-chip"][aria-label="Открыть CTS-запрос ${sapMock.primaryTransport}"]`,
      );
      await expect(transportChip).toBeVisible({ timeout: 20_000 });
      await transportChip.tap();
      const ctsPane = browser.locator(
        `[data-slot="sap-transport-detail-pane"][data-cts-trkorr="${sapMock.primaryTransport}"]`,
      );
      await expect(ctsPane).toBeVisible({ timeout: 30_000 });
      await expect(browser.locator('[data-slot="sap-cts-detail-trkorr"]').first()).toHaveText(
        sapMock.primaryTransport,
      );
      await drainDiagnostics();
      expect(
        collectedOpenedUrls.filter((url) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(url)),
      ).toEqual([]);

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
            if (!testFailed) throw cleanupError;
          });
        }
      } finally {
        await sapMock.close();
      }
    }
  },
);
