// oxlint-disable effecttsgo/node-builtin-import -- E2E smoke script edits local worktree ABAP files directly on disk.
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
  installPrPerfTracker,
  prRowNamePattern,
  readPrPerfSnapshot,
  readPrRowSnapshot,
  triggerHumanMergeInDetailPanel,
  uninstallPrPerfTracker,
  verifyGoSidecarHealth,
  waitForAppShellReady,
  waitForBarrier,
  type SapJobsListOutput,
  type SapPrCommitOutput,
  type SapPrListOutput,
  type SapPublicationsHistoryOutput,
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

// Upstream MessagesTimeline/@legendapp/list can emit ResizeObserver loop during thread layout.
function assertNoSapDiagnosticErrors(
  collectedErrors: ReadonlyArray<string>,
  ignoredResizePhases: ReadonlyArray<string>,
) {
  const sapViewResizeObserverErrors = collectedErrors.filter(
    (entry) =>
      !ignoredResizePhases.some((phase) => entry.startsWith(`[${phase}]`)) &&
      /ResizeObserver loop/i.test(entry),
  );
  const nonResizeErrors = collectedErrors.filter(
    (entry) => !/^\[[^\]]+\]\s+pageerror: ResizeObserver loop/i.test(entry),
  );
  expect(sapViewResizeObserverErrors).toEqual([]);
  expect(nonResizeErrors).toEqual([]);
}

test(
  "SAP PR smoke: ADR-0003, real UI Approve (#120), commits diff, background merge, history, and CTS pane",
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
    let diagnosticPhase = "bootstrap";
    const drainDiagnostics = async (requireInstalled = true, phase = diagnosticPhase) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) {
        expect(diag.installed).toBe(true);
      }
      for (const entry of diag.errors) {
        collectedErrors.push(`[${phase}] ${entry}`);
      }
      collectedOpenedUrls.push(...diag.openedUrls);
    };
    const navigateAndTrap = async (target: Parameters<typeof t3.open>[0], nextPhase: string) => {
      await drainDiagnostics(false).catch(() => {});
      diagnosticPhase = nextPhase;
      await t3.open(target);
      await waitForAppShellReady(browser);
      await installBrowserErrorTrap(browser);
    };

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-pr-lifecycle-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
        "src/zrep_order_list.prog.abap": `${MOCK_REPORT_SOURCE.join("\n")}\n`,
      });

      const thread = await createWorktreeThread(projectPath, "SAP PR Lifecycle E2E");
      await navigateAndTrap(thread, "thread-initial");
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

      const mcpTools = await mcpClient.listTools();
      const toolNames = new Set(mcpTools.map((tool) => tool.name));
      expect(toolNames.has("sap_pr_merge")).toBe(false);
      expect(toolNames.has("sap_pr_commit")).toBe(true);
      expect(toolNames.has("sap_pr_status")).toBe(true);
      expect(toolNames.has("sap_pr_update")).toBe(true);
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
      expect(Array.isArray(initialPrList.prs)).toBe(true);

      const initialJobs = await sapRpc<SapJobsListOutput>(
        "sap.jobs.list",
        { workspaceId },
        panelCaller,
      );
      expect(Array.isArray(initialJobs.jobs)).toBe(true);

      const classFilePath = NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap");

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

      await navigateAndTrap("/pull-requests", "pr-workspace");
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

      await installPrPerfTracker(browser);
      let prOpenMs = 0;
      let diffOpenMs = 0;
      let prOpenPerf = {
        httpRequests: 0,
        sapApiHttpRequests: 0,
        otherHttpRequests: 0,
        wsSentFrames: 0,
        wsReceivedFrames: 0,
      };
      let prOpenSapMockRequests = 0;
      let diffOpenSapMockRequests = 0;
      let diffOpenPerf = {
        httpRequests: 0,
        sapApiHttpRequests: 0,
        otherHttpRequests: 0,
        wsSentFrames: 0,
        wsReceivedFrames: 0,
      };
      const prTabsNav = browser.locator('nav[aria-label="Навигация SAP PR"]');
      try {
        const sapMockBeforePrOpen = sapMock.requests.length;
        const prOpenStartMs = performance.now();
        await pr1Row.tap();
        await expect(prTabsNav).toBeVisible({ timeout: 30_000 });
        prOpenMs = Math.round(performance.now() - prOpenStartMs);
        prOpenSapMockRequests = sapMock.requests.length - sapMockBeforePrOpen;
        prOpenPerf = await readPrPerfSnapshot(browser);

        // Real UI Approve flow inside SapPrWorkspace must submit and confirm approval.
        const reviewTrigger = browser.locator('[data-slot="sap-pr-review-trigger"]').first();
        await expect(reviewTrigger).toBeVisible({ timeout: 20_000 });
        await reviewTrigger.tap();
        const reviewForm = browser.locator('[data-slot="sap-pr-review-form"]');
        await expect(reviewForm).toBeVisible({ timeout: 10_000 });
        await browser
          .locator('[data-slot="sap-pr-review-form"] [data-slot="sap-pr-review-verdict-group"]')
          .getByRole("button", "Одобрить")
          .tap();
        await browser.locator('[data-slot="sap-pr-review-submit"]').tap();
        await expect(reviewForm).toHaveCount(0, { timeout: 20_000 });
        await expect(screen.getByText("Ревью одобрено").first()).toBeVisible({ timeout: 20_000 });

        const commitsTab = browser.locator(
          'nav[aria-label="Навигация SAP PR"] [data-slot="sap-pr-tab-commits"]',
        );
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

        const beforeDiffPerf = await readPrPerfSnapshot(browser);
        const sapMockBeforeDiff = sapMock.requests.length;
        const diffStartMs = performance.now();
        await browser
          .locator(
            `[data-slot="sap-pr-commits-tab"] [data-commit-oid="${pr1Commit1.commit.oid}"] [data-slot="sap-pr-commit-diff-button"]`,
          )
          .tap();
        const codeTab = browser.locator(
          'nav[aria-label="Навигация SAP PR"] [data-slot="sap-pr-tab-code"]',
        );
        await expect(codeTab).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
        await expect(browser.locator('[data-slot="sap-pr-commit-select"]')).toContainText(
          "Итерация 1: обновить номер заказа",
          { timeout: 20_000 },
        );
        const diffHeader = browser
          .locator('[data-slot="sap-pr-diff-file"][data-file-path*="zcl_order_service.clas.abap"]')
          .first();
        await expect(diffHeader).toBeVisible({ timeout: 20_000 });
        await expect(diffHeader).toContainText("CLAS");
        await expect(diffHeader).toContainText("ZCL_ORDER_SERVICE");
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
        diffOpenMs = Math.round(performance.now() - diffStartMs);
        diffOpenSapMockRequests = sapMock.requests.length - sapMockBeforeDiff;
        const afterDiffPerf = await readPrPerfSnapshot(browser);
        diffOpenPerf = {
          httpRequests: afterDiffPerf.httpRequests - beforeDiffPerf.httpRequests,
          sapApiHttpRequests: afterDiffPerf.sapApiHttpRequests - beforeDiffPerf.sapApiHttpRequests,
          otherHttpRequests: afterDiffPerf.otherHttpRequests - beforeDiffPerf.otherHttpRequests,
          wsSentFrames: afterDiffPerf.wsSentFrames - beforeDiffPerf.wsSentFrames,
          wsReceivedFrames: afterDiffPerf.wsReceivedFrames - beforeDiffPerf.wsReceivedFrames,
        };
        expect(commit1DiffText).toContain("ORD-0004");
        expect(commit1DiffText).toContain("ORD-0101");
        expect(commit1DiffText).not.toContain("ORD-0102");
        expect(commit1DiffText).not.toContain("Вторая итерация PR #1");
      } finally {
        await uninstallPrPerfTracker(browser).catch(() => {});
      }

      const perfBaseline = {
        prOpenMs,
        diffOpenMs,
        prOpenSapMockRequests,
        prOpenHttpRequests: prOpenPerf.httpRequests,
        prOpenSapApiHttpRequests: prOpenPerf.sapApiHttpRequests,
        prOpenOtherHttpRequests: prOpenPerf.otherHttpRequests,
        prOpenWsSentFrames: prOpenPerf.wsSentFrames,
        prOpenWsReceivedFrames: prOpenPerf.wsReceivedFrames,
        diffOpenSapMockRequests,
        diffOpenHttpRequests: diffOpenPerf.httpRequests,
        diffOpenSapApiHttpRequests: diffOpenPerf.sapApiHttpRequests,
        diffOpenOtherHttpRequests: diffOpenPerf.otherHttpRequests,
        diffOpenWsSentFrames: diffOpenPerf.wsSentFrames,
        diffOpenWsReceivedFrames: diffOpenPerf.wsReceivedFrames,
      };
      expect(Number.isFinite(perfBaseline.prOpenMs) && perfBaseline.prOpenMs > 0).toBe(true);
      expect(Number.isFinite(perfBaseline.diffOpenMs) && perfBaseline.diffOpenMs > 0).toBe(true);
      for (const value of Object.values(perfBaseline)) {
        expect(Number.isFinite(value) && value >= 0).toBe(true);
      }
      // oxlint-disable-next-line effecttsgo/global-console -- Emits structured D2 perf baseline JSON line to E2E stdout.
      console.log(`[D2-PERF-BASELINE] ${JSON.stringify(perfBaseline)}`);

      const originBeforeLink = (await browser.evaluate(() => globalThis.location.origin)) as string;
      const headerTransportLink = browser
        .locator('[data-slot="sap-pr-header-transport-link"]')
        .first();
      await expect(headerTransportLink).toBeVisible({ timeout: 15_000 });
      await headerTransportLink.tap();
      await drainDiagnostics();
      expect(
        collectedOpenedUrls.filter((url) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(url)),
      ).toEqual([]);
      expect((await browser.evaluate(() => globalThis.location.origin)) as string).toBe(
        originBeforeLink,
      );
      await expect(prTabsNav).toBeVisible();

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
        await assertFlatUiAndNoQas(browser, "main");

        await navigateAndTrap("/settings/sap/automation", "sap-automation-settings");
        await expect(screen.getByText("Инструкции для текстов SAP PR").first()).toBeVisible({
          timeout: 30_000,
        });

        await navigateAndTrap("/pull-requests", "pr-workspace-resume");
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
        prListAfterMerge.prs.some((item) => item.id === pr1Commit1.prId && item.state === "merged"),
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

      await transportLink.tap();
      await drainDiagnostics();
      expect(
        collectedOpenedUrls.filter((url) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(url)),
      ).toEqual([]);
      expect((await browser.evaluate(() => globalThis.location.origin)) as string).toBe(
        originBeforeLink,
      );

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

      await navigateAndTrap(thread, "thread-after-merge");
      await openSapPanel();
      await drainDiagnostics(true, "thread-after-merge");
      diagnosticPhase = "cts-pane";
      const sapTabs = browser.locator('[aria-label="Разделы SAP"]');
      await sapTabs.getByRole("tab", /Транспорты/).tap();
      const transportDetailButton = browser.locator(
        `[data-slot="sap-cts-open-detail"][aria-label="Открыть CTS-запрос ${sapMock.primaryTransport}"]`,
      );
      await expect(transportDetailButton).toBeVisible({ timeout: 30_000 });
      await transportDetailButton.tap();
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

      expect(sapMock.unhandledRequests).toEqual([]);
      await drainDiagnostics();
      assertNoSapDiagnosticErrors(collectedErrors, ["thread-initial", "thread-after-merge"]);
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

test(
  "SAP PR smoke: stack recovery after needs_attention fault injection, resume merge, and unblocked child PR",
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
    let diagnosticPhase = "bootstrap";
    const drainDiagnostics = async (requireInstalled = true, phase = diagnosticPhase) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) {
        expect(diag.installed).toBe(true);
      }
      for (const entry of diag.errors) {
        collectedErrors.push(`[${phase}] ${entry}`);
      }
    };
    const navigateAndTrap = async (target: Parameters<typeof t3.open>[0], nextPhase: string) => {
      await drainDiagnostics(false).catch(() => {});
      diagnosticPhase = nextPhase;
      await t3.open(target);
      await waitForAppShellReady(browser);
      await installBrowserErrorTrap(browser);
    };

    let testFailed = false;
    try {
      const projectPath = await t3.project("sap-pr-stack-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
        "src/zrep_order_list.prog.abap": `${MOCK_REPORT_SOURCE.join("\n")}\n`,
      });

      const thread = await createWorktreeThread(projectPath, "SAP PR Stack E2E");
      await navigateAndTrap(thread, "thread-initial");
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

      await navigateAndTrap("/pull-requests", "pr-workspace-stack");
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
      const reconcileBtn = needsAttentionBanner.getByRole("button", "Сверить с SAP", {
        exact: true,
      });
      const acceptBtn = needsAttentionBanner.getByRole("button", "Принять состояние SAP", {
        exact: true,
      });
      await expect(resumeBtn).toHaveCount(0);
      await expect(reconcileBtn).toBeVisible();
      await expect(acceptBtn).toBeVisible();
      await expect(needsAttentionBanner).toContainText("Неизвестно: 1");
      await assertFlatUiAndNoQas(browser, "main");
      await app.screenshot("sap-pr-needs-attention");

      await reconcileBtn.tap();
      await expect
        .poll(
          async () => {
            const snap = await sapRpc<{
              readonly pr?: {
                readonly state?: string;
                readonly reconcileReport?: {
                  readonly outcome?: string;
                  readonly recordedSteps?: number | ReadonlyArray<unknown> | null;
                  readonly remainingSteps?: number | ReadonlyArray<unknown> | null;
                  readonly unknownSteps?: number | ReadonlyArray<unknown> | null;
                };
              };
            }>("sap.pr.get", { prId: parentPr.prId }, panelCaller);
            const report = snap.pr?.reconcileReport;
            if (!report) return `${snap.pr?.state ?? ""}:no_report`;
            const stepCount = (v: number | ReadonlyArray<unknown> | null | undefined) =>
              Array.isArray(v) ? v.length : typeof v === "number" ? v : -1;
            const unknownCount = report.unknownSteps == null ? 0 : stepCount(report.unknownSteps);
            return `${snap.pr?.state ?? ""}:${stepCount(report.recordedSteps)}:${stepCount(report.remainingSteps)}:${unknownCount}`;
          },
          { timeout: 30_000 },
        )
        .toBe("needs_attention:1:1:0");
      await expect(resumeBtn).toBeVisible({ timeout: 20_000 });
      await expect(resumeBtn).toHaveText("Долить оставшиеся (1)");
      await expect(needsAttentionBanner).not.toContainText("Неизвестно:");
      await expect(acceptBtn).toBeVisible();

      await resumeBtn.tap();
      await expect(
        browser.locator(
          `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${parentPr.prNumber}"][data-pr-state="merged"]`,
        ),
      ).toBeVisible({ timeout: 45_000 });
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0201");
      expect(sapMock.getObjectLines("ZREP_ORDER_LIST")?.join("\n") ?? "").toContain("2500.00");

      await childRow.tap();
      const childPublishBtn = browser.locator('[data-slot="sap-pr-publish-button"]').first();
      await expect(childPublishBtn).toBeVisible({ timeout: 30_000 });
      await expect(childPublishBtn).toBeEnabled({ timeout: 30_000 });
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

      expect(sapMock.unhandledRequests).toEqual([]);
      await drainDiagnostics();
      assertNoSapDiagnosticErrors(collectedErrors, ["thread-initial"]);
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
