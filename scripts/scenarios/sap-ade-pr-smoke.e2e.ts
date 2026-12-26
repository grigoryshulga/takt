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
} from "./sap-ade-pr-e2e-helpers.ts";
import { test, WEB } from "./t3.ts";

function assertNoSapDiagnosticErrors(
  collected: ReadonlyArray<string>,
  ignoredPhases: ReadonlyArray<string>,
) {
  expect(
    collected.filter(
      (e) => !ignoredPhases.some((p) => e.startsWith(`[${p}]`)) && /ResizeObserver loop/i.test(e),
    ),
  ).toEqual([]);
  expect(collected.filter((e) => !/^\[[^\]]+\]\s+pageerror: ResizeObserver loop/i.test(e))).toEqual(
    [],
  );
}

const replaceOrderId = (src: ReadonlyArray<string>, replacement: string) =>
  src.map((l) => (l.includes("ORD-0004") ? replacement : l)).join("\n") + "\n";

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
    const createdPrIds: string[] = [];
    let mcpClient: SapMcpClient | undefined;
    const collectedErrors: string[] = [];
    const collectedOpenedUrls: string[] = [];
    let phase = "bootstrap";
    const drain = async (requireInstalled = true, p = phase) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) expect(diag.installed).toBe(true);
      for (const e of diag.errors) collectedErrors.push(`[${p}] ${e}`);
      collectedOpenedUrls.push(...diag.openedUrls);
    };
    const nav = async (target: Parameters<typeof t3.open>[0], nextPhase: string) => {
      await drain(false).catch(() => {});
      phase = nextPhase;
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
      await nav(thread, "thread-initial");
      await verifyGoSidecarHealth(browser);
      await cleanupSapProfile(sapRpc, {
        labelPrefix: `${sapMock.label} #`,
        ignoreStaleBindingErrors: true,
      });

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      profileId = attached.profileId;
      workspaceId = attached.workspaceId;
      const prRepo = `sap-pr/${profileId}`;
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
      const toolNames = new Set((await mcpClient.listTools()).map((t) => t.name));
      for (const [name, expected] of [
        ["sap_pr_merge", false],
        ["sap_pr_commit", true],
        ["sap_pr_status", true],
        ["sap_pr_update", true],
        ["sap_pr_reply", false],
        ["sap_pr_close", false],
      ] as const) {
        expect(toolNames.has(name)).toBe(expected);
      }
      const agentMerge = await sapRpcRaw(
        "sap.pr.merge",
        { prNumber: 1, workspaceId },
        { surface: "agent", contributionId: "sap", workspaceId, threadId: thread.threadId },
      );
      expect(agentMerge.ok).toBe(false);
      expect(agentMerge.code).toBe("ADR_0003_HUMAN_APPROVAL_REQUIRED");
      expect(
        Array.isArray(
          (await sapRpc<SapPrListOutput>("sap.pr.list", { workspaceId }, panelCaller)).prs,
        ),
      ).toBe(true);
      expect(
        Array.isArray(
          (await sapRpc<SapJobsListOutput>("sap.jobs.list", { workspaceId }, panelCaller)).jobs,
        ),
      ).toBe(true);

      const clsPath = NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap");
      NodeFS.writeFileSync(
        clsPath,
        replaceOrderId(MOCK_CLASS_SOURCE, "    rv_order_id = 'ORD-0101'."),
        "utf8",
      );
      const c1 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        prTitle: "Обновить генерацию номера заказа",
        prBody: "Обновляет нумерацию заказов в сервисе.",
        commitTitle: "Итерация 1: обновить номер заказа",
        paths: ["src/zcl_order_service.clas.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(c1.prNumber).toBeGreaterThan(0);
      expect(c1.commit.oid.length).toBeGreaterThanOrEqual(7);
      createdPrIds.push(c1.prId);

      NodeFS.writeFileSync(
        clsPath,
        replaceOrderId(
          MOCK_CLASS_SOURCE,
          "    \" Вторая итерация PR #1\n    rv_order_id = 'ORD-0102'.",
        ),
        "utf8",
      );
      const c2 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        prNumber: c1.prNumber,
        commitTitle: "Итерация 2: уточнить формат номера заказа",
        paths: ["src/zcl_order_service.clas.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(c2.prNumber).toBe(c1.prNumber);
      expect(c2.commit.oid).not.toBe(c1.commit.oid);

      await nav("/pull-requests", "pr-workspace");
      const pr1Row = screen
        .getByRole("button", prRowNamePattern("Обновить генерацию номера заказа", prRepo))
        .first();
      await expect(pr1Row).toBeVisible({ timeout: 45_000 });
      let snap = { found: false, text: "", badgeText: "", pillState: "", pillText: "" };
      await expect
        .poll(
          async () => {
            snap = await readPrRowSnapshot(browser, "Обновить генерацию номера заказа", prRepo);
            return `${snap.found}:${snap.badgeText}:${snap.pillState}`;
          },
          { timeout: 15_000 },
        )
        .toBe("true:DEV:open");
      expect(snap.text).not.toMatch(/\bQAS\b|\b100\b/i);
      expect(snap.text).not.toMatch(ABAP_OBJECT_LEAK_PATTERN);

      await installPrPerfTracker(browser);
      let prOpenMs = 0;
      let diffOpenMs = 0;
      let prOpenPerf = await readPrPerfSnapshot(browser);
      let diffOpenPerf = prOpenPerf;
      let prOpenSapMockRequests = 0;
      let diffOpenSapMockRequests = 0;
      const prTabsNav = browser.locator('nav[aria-label="Навигация SAP PR"]');
      try {
        const mockBeforeOpen = sapMock.requests.length;
        const t0 = performance.now();
        await pr1Row.tap();
        await expect(prTabsNav).toBeVisible({ timeout: 30_000 });
        prOpenMs = Math.round(performance.now() - t0);
        prOpenSapMockRequests = sapMock.requests.length - mockBeforeOpen;
        prOpenPerf = await readPrPerfSnapshot(browser);

        await browser.locator('[data-slot="sap-pr-review-trigger"]').first().tap();
        const reviewForm = browser.locator('[data-slot="sap-pr-review-form"]');
        await expect(reviewForm).toBeVisible({ timeout: 10_000 });
        await browser
          .locator('[data-slot="sap-pr-review-form"] [data-slot="sap-pr-review-verdict-group"]')
          .getByRole("button", "Одобрить")
          .tap();
        await browser.locator('[data-slot="sap-pr-review-submit"]').tap();
        await expect(reviewForm).toHaveCount(0, { timeout: 20_000 });
        await expect(screen.getByText("Ревью одобрено").first()).toBeVisible({ timeout: 20_000 });

        await browser
          .locator('nav[aria-label="Навигация SAP PR"] [data-slot="sap-pr-tab-commits"]')
          .tap();
        const commitsList = browser.locator('[data-slot="sap-pr-commits-tab"]');
        await expect(
          browser.locator('[data-slot="sap-pr-commits-tab"] [data-slot="sap-pr-commit-row"]'),
        ).toHaveCount(2);
        for (const s of [
          c1.commit.oid.slice(0, 7),
          c2.commit.oid.slice(0, 7),
          "Итерация 1: обновить номер заказа",
          "Итерация 2: уточнить формат номера заказа",
        ]) {
          await expect(commitsList).toContainText(s);
        }

        const beforeDiff = await readPrPerfSnapshot(browser);
        const mockBeforeDiff = sapMock.requests.length;
        const tDiff = performance.now();
        await browser
          .locator(
            `[data-slot="sap-pr-commits-tab"] [data-commit-oid="${c1.commit.oid}"] [data-slot="sap-pr-commit-diff-button"]`,
          )
          .tap();
        await expect(
          browser.locator('nav[aria-label="Навигация SAP PR"] [data-slot="sap-pr-tab-code"]'),
        ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
        await expect(browser.locator('[data-slot="sap-pr-commit-select"]')).toContainText(
          "Итерация 1: обновить номер заказа",
          { timeout: 20_000 },
        );
        const diffHdr = browser
          .locator('[data-slot="sap-pr-diff-file"][data-file-path*="zcl_order_service.clas.abap"]')
          .first();
        await expect(diffHdr).toContainText("CLAS");
        await expect(diffHdr).toContainText("ZCL_ORDER_SERVICE");
        let diffText = "";
        await expect
          .poll(
            async () => {
              diffText = (await browser.evaluate(() =>
                Array.from(document.querySelectorAll("diffs-container"))
                  .map((h) => h.shadowRoot?.textContent ?? h.textContent ?? "")
                  .join("\n"),
              )) as string;
              return diffText;
            },
            { timeout: 20_000 },
          )
          .toContain("ORD-0101");
        diffOpenMs = Math.round(performance.now() - tDiff);
        diffOpenSapMockRequests = sapMock.requests.length - mockBeforeDiff;
        const afterDiff = await readPrPerfSnapshot(browser);
        diffOpenPerf = {
          httpRequests: afterDiff.httpRequests - beforeDiff.httpRequests,
          sapApiHttpRequests: afterDiff.sapApiHttpRequests - beforeDiff.sapApiHttpRequests,
          otherHttpRequests: afterDiff.otherHttpRequests - beforeDiff.otherHttpRequests,
          wsSentFrames: afterDiff.wsSentFrames - beforeDiff.wsSentFrames,
          wsReceivedFrames: afterDiff.wsReceivedFrames - beforeDiff.wsReceivedFrames,
        };
        expect(diffText).toContain("ORD-0004");
        expect(diffText).not.toContain("ORD-0102");
        expect(diffText).not.toContain("Вторая итерация PR #1");
      } finally {
        await uninstallPrPerfTracker(browser).catch(() => {});
      }

      const perfBaseline = {
        prOpenMs,
        diffOpenMs,
        prOpenSapMockRequests,
        ...prOpenPerf,
        diffOpenSapMockRequests,
        diffHttp: diffOpenPerf.httpRequests,
      };
      expect(prOpenMs > 0 && diffOpenMs > 0).toBe(true);
      // oxlint-disable-next-line effecttsgo/global-console -- Emits D2 perf baseline JSON to E2E stdout.
      console.log(`[D2-PERF-BASELINE] ${JSON.stringify(perfBaseline)}`);

      const originBefore = (await browser.evaluate(() => globalThis.location.origin)) as string;
      await browser.locator('[data-slot="sap-pr-header-transport-link"]').first().tap();
      await expect(browser.locator('[data-slot="sap-pr-transport-detail"]')).toBeVisible({
        timeout: 15_000,
      });
      await drain();
      expect(
        collectedOpenedUrls.filter((u) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(u)),
      ).toEqual([]);
      expect((await browser.evaluate(() => globalThis.location.origin)) as string).toBe(
        originBefore,
      );
      await browser.locator('[data-slot="sap-pr-transport-back"]').first().tap();
      await expect(browser.locator('[data-slot="sap-pr-transport-detail"]')).toHaveCount(0, {
        timeout: 15_000,
      });

      const barrier = sapMock.pauseNextWrite({ objectName: "ZCL_ORDER_SERVICE" });
      const mergingBanner = browser.locator(
        '[data-slot="sap-pr-merge-status-banner"][data-pr-state="merging"]',
      );
      try {
        await triggerHumanMergeInDetailPanel(browser);
        await waitForBarrier(barrier.entered, 25_000, async () =>
          JSON.stringify({ recent: sapMock.requests.slice(-6) }),
        );
        await expect(mergingBanner).toContainText(/(?:Публикация в SAP|Запись в SAP)/, {
          timeout: 20_000,
        });
        await assertFlatUiAndNoQas(browser, "main");
        await nav("/settings/sap/automation", "sap-automation-settings");
        await expect(screen.getByText("Инструкции для текстов SAP PR").first()).toBeVisible({
          timeout: 30_000,
        });
        await nav("/pull-requests", "pr-workspace-resume");
        const rowDuring = screen
          .getByRole("button", prRowNamePattern("Обновить генерацию номера заказа", prRepo))
          .first();
        await expect
          .poll(
            async () =>
              (await readPrRowSnapshot(browser, "Обновить генерацию номера заказа", prRepo))
                .pillState,
            { timeout: 20_000 },
          )
          .toBe("merging");
        await rowDuring.tap();
        await expect(mergingBanner).toBeVisible({ timeout: 20_000 });
      } finally {
        barrier.release();
      }

      const mergedBanner = browser.locator(
        `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${c1.prNumber}"][data-pr-state="merged"]`,
      );
      await expect(mergedBanner).toContainText("Опубликовано в DEV", { timeout: 45_000 });
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0102");
      expect(
        (await sapRpc<SapPrListOutput>("sap.pr.list", { workspaceId }, panelCaller)).prs.some(
          (p) => p.id === c1.prId && p.state === "merged",
        ),
      ).toBe(true);
      expect(
        (await sapRpc<SapJobsListOutput>("sap.jobs.list", { workspaceId }, panelCaller)).jobs.some(
          (j) => j.kind === "pr_merge",
        ),
      ).toBe(true);

      const trLink = browser.locator(
        `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${c1.prNumber}"][data-pr-state="merged"] [data-slot="sap-pr-transport-link"]`,
      );
      await expect(trLink).toHaveText(sapMock.primaryTransport);
      await app.screenshot("sap-pr-merged-banner");
      await trLink.tap();
      await drain();
      expect(
        collectedOpenedUrls.filter((u) => /^https?:\/\/sap-(?:pr|transport)\.local\//i.test(u)),
      ).toEqual([]);

      const mergedPr = (
        await sapRpc<{
          readonly pr?: {
            readonly state?: string;
            readonly title?: string;
            readonly resolvedTransport?: string | null;
            readonly transport?: string | null;
          };
        }>("sap.pr.get", { workspaceId, prId: c1.prId }, panelCaller)
      ).pr;
      expect(mergedPr?.state).toBe("merged");
      expect(mergedPr?.resolvedTransport ?? mergedPr?.transport).toBe(sapMock.primaryTransport);
      expect(mergedPr?.title ?? "").not.toMatch(ABAP_OBJECT_LEAK_PATTERN);

      await nav(thread, "thread-after-merge");
      await openSapPanel();
      await drain(true, "thread-after-merge");
      phase = "cts-pane";
      await browser
        .locator('[aria-label="Разделы SAP"]')
        .getByRole("tab", /Транспорты/)
        .tap();
      await browser
        .locator(
          `[data-slot="sap-cts-open-detail"][aria-label="Открыть CTS-запрос ${sapMock.primaryTransport}"]`,
        )
        .tap();
      await expect(
        browser.locator(
          `[data-slot="sap-transport-detail-pane"][data-cts-trkorr="${sapMock.primaryTransport}"]`,
        ),
      ).toBeVisible({ timeout: 30_000 });
      await expect(browser.locator('[data-slot="sap-cts-detail-trkorr"]').first()).toHaveText(
        sapMock.primaryTransport,
      );
      expect(sapMock.unhandledRequests).toEqual([]);
      await drain();
      assertNoSapDiagnosticErrors(collectedErrors, ["thread-initial", "thread-after-merge"]);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        mcpClient?.close();
        if (panelCaller && workspaceId) {
          for (const prId of [...createdPrIds].reverse())
            await sapRpc("sap.pr.close", { prId, workspaceId }, panelCaller).catch(() => {});
        }
        await cleanupSapProfile(sapRpc, {
          id: profileId,
          labelPrefix: `${sapMock.label} #`,
          threadId: panelCaller?.threadId,
          workspaceId,
        }).catch((e) => {
          if (!/BINDING_STATE_UNKNOWN|BINDING_TRANSPORT_OPEN/.test(String(e)) && !testFailed)
            throw e;
        });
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
    const createdPrIds: string[] = [];
    let mcpClient: SapMcpClient | undefined;
    const collectedErrors: string[] = [];
    let phase = "bootstrap";
    const drain = async (requireInstalled = true, p = phase) => {
      const diag = await drainBrowserDiagnostics(browser);
      if (requireInstalled) expect(diag.installed).toBe(true);
      for (const e of diag.errors) collectedErrors.push(`[${p}] ${e}`);
    };
    const nav = async (target: Parameters<typeof t3.open>[0], nextPhase: string) => {
      await drain(false).catch(() => {});
      phase = nextPhase;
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
      await nav(thread, "thread-initial");
      await verifyGoSidecarHealth(browser);
      await cleanupSapProfile(sapRpc, {
        labelPrefix: `${sapMock.label} #`,
        ignoreStaleBindingErrors: true,
      });

      const attached = await seedSapProfileAndAttachThread(sapRpc, sapMock, thread);
      profileId = attached.profileId;
      workspaceId = attached.workspaceId;
      const prRepo = `sap-pr/${profileId}`;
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

      const clsPath = NodePath.join(thread.worktreePath, "src/zcl_order_service.clas.abap");
      const repPath = NodePath.join(thread.worktreePath, "src/zrep_order_list.prog.abap");
      const parentReport =
        MOCK_REPORT_SOURCE.map((l) =>
          l.includes("1250.00")
            ? "  gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '2500.00' )."
            : l,
        ).join("\n") + "\n";
      NodeFS.writeFileSync(
        clsPath,
        replaceOrderId(MOCK_CLASS_SOURCE, "    rv_order_id = 'ORD-0201'."),
        "utf8",
      );
      NodeFS.writeFileSync(repPath, parentReport, "utf8");

      const parentPr = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        createNew: true,
        prTitle: "Родительский PR стека: сервис и отчёт",
        prBody: "Обновляет класс сервиса и отчёт по заказам.",
        commitTitle: "Обновить сервис и отчёт",
        paths: ["src/zcl_order_service.clas.abap", "src/zrep_order_list.prog.abap"],
        transport: sapMock.primaryTransport,
      });
      createdPrIds.push(parentPr.prId);

      NodeFS.writeFileSync(
        repPath,
        parentReport.replace("Created order:", "Created stacked order:"),
        "utf8",
      );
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

      await nav("/pull-requests", "pr-workspace-stack");
      const prRegion = screen.getByRole("region", "Pull requests");
      const refreshBtn = prRegion.getByRole("button", "Refresh pull requests");
      if ((await refreshBtn.count()) > 0) await refreshBtn.first().tap();
      const childRow = prRegion
        .getByRole("button", prRowNamePattern("Дочерний PR стека: вывод отчёта", prRepo))
        .first();
      await expect(childRow).toContainText("2/2", { timeout: 45_000 });
      await childRow.tap();
      await expect(browser.locator('[data-banner-kind="stack-blocked"]')).toContainText(
        `Ожидает публикации родительского PR #${parentPr.prNumber}`,
        { timeout: 30_000 },
      );

      sapMock.failNextActivationOnce({
        skipCount: 1,
        message: "Ошибка активации 2-го шага (E2E fault injection)",
      });
      await prRegion
        .getByRole("button", prRowNamePattern("Родительский PR стека: сервис и отчёт", prRepo))
        .first()
        .tap();
      await triggerHumanMergeInDetailPanel(browser);

      await expect
        .poll(
          async () => {
            const snap = await sapRpc<{
              readonly pr?: {
                readonly state?: string;
                readonly mergeJob?: { readonly state?: string };
              };
            }>("sap.pr.get", { prId: parentPr.prId }, panelCaller);
            if (snap.pr?.mergeJob?.state === "failed" && snap.pr.state === "open")
              throw new Error("Parent PR reverted to open");
            return snap.pr?.state ?? "unknown";
          },
          { timeout: 30_000 },
        )
        .toBe("needs_attention");

      const naBanner = browser.locator(
        '[data-slot="sap-pr-merge-status-banner"][data-pr-state="needs_attention"]',
      );
      const resumeBtn = naBanner.getByRole("button", /^Долить оставшиеся/);
      const reconcileBtn = naBanner.getByRole("button", "Сверить с SAP", { exact: true });
      await expect(resumeBtn).toHaveCount(0);
      await expect(naBanner).toContainText("Неизвестно: 1");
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
                  readonly recordedSteps?: number | ReadonlyArray<unknown>;
                  readonly remainingSteps?: number | ReadonlyArray<unknown>;
                  readonly unknownSteps?: number | ReadonlyArray<unknown> | null;
                };
              };
            }>("sap.pr.get", { prId: parentPr.prId }, panelCaller);
            const r = snap.pr?.reconcileReport;
            if (!r) return "no_report";
            const cnt = (v: number | ReadonlyArray<unknown> | null | undefined) =>
              Array.isArray(v) ? v.length : typeof v === "number" ? v : -1;
            return `${snap.pr?.state}:${cnt(r.recordedSteps)}:${cnt(r.remainingSteps)}:${r.unknownSteps == null ? 0 : cnt(r.unknownSteps)}`;
          },
          { timeout: 30_000 },
        )
        .toBe("needs_attention:1:1:0");
      await expect(resumeBtn).toHaveText("Долить оставшиеся (1)", { timeout: 20_000 });
      await expect(naBanner).not.toContainText("Неизвестно:");
      await resumeBtn.tap();

      await expect(
        browser.locator(
          `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${parentPr.prNumber}"][data-pr-state="merged"]`,
        ),
      ).toBeVisible({ timeout: 45_000 });
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0201");
      expect(sapMock.getObjectLines("ZREP_ORDER_LIST")?.join("\n") ?? "").toContain("2500.00");

      await childRow.tap();
      await expect(browser.locator('[data-slot="sap-pr-publish-button"]').first()).toBeEnabled({
        timeout: 30_000,
      });
      await expect
        .poll(
          async () => {
            const s = await sapRpc<{
              readonly pr?: {
                readonly state?: string;
                readonly stack?: { readonly membership?: { readonly blockedByParent?: boolean } };
              };
            }>("sap.pr.get", { prId: childPr.prId }, panelCaller);
            return `${s.pr?.state}:${String(s.pr?.stack?.membership?.blockedByParent)}`;
          },
          { timeout: 20_000 },
        )
        .toBe("open:false");
      await expect(browser.locator('[data-banner-kind="stack-blocked"]')).toHaveCount(0);
      expect(sapMock.unhandledRequests).toEqual([]);
      await drain();
      assertNoSapDiagnosticErrors(collectedErrors, ["thread-initial"]);
    } catch (error) {
      testFailed = true;
      throw error;
    } finally {
      try {
        mcpClient?.close();
        if (panelCaller && workspaceId) {
          for (const prId of [...createdPrIds].reverse())
            await sapRpc("sap.pr.close", { prId, workspaceId }, panelCaller).catch(() => {});
        }
        await cleanupSapProfile(sapRpc, {
          id: profileId,
          labelPrefix: `${sapMock.label} #`,
          threadId: panelCaller?.threadId,
          workspaceId,
        }).catch((e) => {
          if (!/BINDING_STATE_UNKNOWN|BINDING_TRANSPORT_OPEN/.test(String(e)) && !testFailed)
            throw e;
        });
      } finally {
        await sapMock.close();
      }
    }
  },
);
