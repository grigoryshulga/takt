// oxlint-disable effecttsgo/node-builtin-import -- E2E scenario edits local worktree ABAP files directly on disk.
// oxlint-disable effecttsgo/global-fetch -- Browser-side assertions run inside Chromium.
// oxlint-disable effecttsgo/global-timers -- Bounds deterministic mock-server barrier waits so failures report diagnostics instead of hanging.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";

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
  type SapRpcFn,
} from "./sap-ade-e2e-helpers.ts";
import {
  MOCK_CLASS_SOURCE,
  MOCK_REPORT_SOURCE,
  startSapMockServer,
} from "./sap-ade-mock-server.ts";
import { test, WEB } from "./t3.ts";

interface SapPrCommitOutput {
  readonly prId: string;
  readonly prNumber: number;
  readonly commit: {
    readonly oid: string;
    readonly title: string;
  };
}

interface SapPrListOutput {
  readonly pullRequests: ReadonlyArray<{
    readonly id: string;
    readonly number: number;
    readonly state: string;
    readonly title: string;
    readonly repository: string;
  }>;
}

interface SapJobsListOutput {
  readonly jobs: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly state: string;
  }>;
}

interface SapPublicationsHistoryOutput {
  readonly entries: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly title: string;
    readonly objectType?: string | null;
    readonly objectName?: string | null;
    readonly transport?: string | null;
  }>;
}

const ABAP_OBJECT_LEAK_PATTERN =
  /\b(?:CLAS|PROG|TABL|STRU)\s+Z[A-Z0-9_]+|\bZCL_ORDER_SERVICE\b|\bZREP_ORDER_LIST\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function prRowNamePattern(title: string, repository: string): RegExp {
  return new RegExp(`(?=.*${escapeRegExp(title)})(?=.*${escapeRegExp(repository)})`, "s");
}

async function installBrowserErrorTrap(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
      __sapPrE2eInstalled?: boolean;
      open: (...args: unknown[]) => unknown;
    };
    if (win.__sapPrE2eInstalled) return null;
    win.__sapPrE2eInstalled = true;
    win.__sapPrE2eErrors = [];
    win.__sapPrE2eOpenedUrls = [];

    globalThis.addEventListener("error", (event) => {
      win.__sapPrE2eErrors?.push(`pageerror: ${event.message || String(event.error ?? "unknown")}`);
    });
    globalThis.addEventListener("unhandledrejection", (event) => {
      win.__sapPrE2eErrors?.push(`unhandledrejection: ${String(event.reason ?? "unknown")}`);
    });
    const originalConsoleError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      win.__sapPrE2eErrors?.push(
        `console.error: ${args
          .map((arg) => {
            if (typeof arg === "string") return arg;
            if (arg instanceof Error) return arg.message;
            try {
              return JSON.stringify(arg);
            } catch {
              return String(arg);
            }
          })
          .join(" ")}`,
      );
      originalConsoleError(...args);
    };
    const originalOpen = win.open.bind(globalThis);
    win.open = (...args: unknown[]) => {
      const url = typeof args[0] === "string" ? args[0] : String(args[0] ?? "");
      win.__sapPrE2eOpenedUrls?.push(url);
      if (/^https?:\/\/sap-pr\.local\//i.test(url)) {
        return null;
      }
      return originalOpen(...args);
    };
    return null;
  });
}

async function drainBrowserDiagnostics(browser: Browser): Promise<{
  readonly installed: boolean;
  readonly errors: ReadonlyArray<string>;
  readonly openedUrls: ReadonlyArray<string>;
}> {
  return (await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrE2eInstalled?: boolean;
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
    };
    const errors = [...(win.__sapPrE2eErrors ?? [])];
    const openedUrls = [...(win.__sapPrE2eOpenedUrls ?? [])];
    if (win.__sapPrE2eErrors) win.__sapPrE2eErrors.length = 0;
    if (win.__sapPrE2eOpenedUrls) win.__sapPrE2eOpenedUrls.length = 0;
    return {
      installed: Boolean(win.__sapPrE2eInstalled),
      errors,
      openedUrls,
    } as unknown as JsonValue;
  })) as {
    readonly installed: boolean;
    readonly errors: ReadonlyArray<string>;
    readonly openedUrls: ReadonlyArray<string>;
  };
}

async function assertFlatUiAndNoQas(browser: Browser, rootSelector: string): Promise<void> {
  const report = (await browser.evaluate((selector: JsonValue) => {
    const root = typeof selector === "string" ? document.querySelector(selector) : document.body;
    if (!root) {
      return {
        rootFound: false,
        thickLeftBorders: [],
        qasCount: 0,
      } as unknown as JsonValue;
    }
    const thickLeftBorders: string[] = [];
    const elements = [root, ...Array.from(root.querySelectorAll("*"))];
    for (const el of elements) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const borderLeftWidth = Number.parseFloat(style.borderLeftWidth || "0");
      if (
        Number.isFinite(borderLeftWidth) &&
        borderLeftWidth > 1.05 &&
        style.borderLeftStyle !== "none"
      ) {
        const slot = el.getAttribute("data-slot") || el.tagName.toLowerCase();
        thickLeftBorders.push(`${slot}(${style.borderLeftWidth})`);
      }
    }
    const visibleText = (root as HTMLElement).innerText ?? root.textContent ?? "";
    const qasMatches = visibleText.match(/\bQAS\b/gi) ?? [];
    return {
      rootFound: true,
      thickLeftBorders,
      qasCount: qasMatches.length,
    } as unknown as JsonValue;
  }, rootSelector)) as {
    readonly rootFound: boolean;
    readonly thickLeftBorders: ReadonlyArray<string>;
    readonly qasCount: number;
  };
  expect(report.rootFound).toBe(true);
  expect(report.thickLeftBorders).toEqual([]);
  expect(report.qasCount).toBe(0);
}

async function resetPrWritingStyle(sapRpc: SapRpcFn): Promise<void> {
  const caller = { surface: "settings", contributionId: "sap" };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const snapshot = await sapRpc<{ readonly revision: number }>("sap.settings", {}, caller);
      await sapRpc(
        "sap.settingsSetPrWritingStyle",
        {
          revision: snapshot.revision,
          mode: "inherit",
          customInstructions: "",
        },
        caller,
      );
      return;
    } catch {
      // Retry on revision conflict or ignore during teardown.
    }
  }
}

async function waitForBarrier(
  entered: Promise<void>,
  timeoutMs: number,
  describeState: () => Promise<string>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      entered,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void describeState()
            .then((details) =>
              reject(
                new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms. ${details}`),
              ),
            )
            .catch(() =>
              reject(new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms.`)),
            );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function triggerHumanMergeInDetailPanel(browser: Browser): Promise<void> {
  const mergeBtn = browser
    .locator(
      'button[aria-label="Merge"], button[aria-label="Squash and merge"], button[aria-label="Rebase and merge"]',
    )
    .first();
  await expect(mergeBtn).toBeVisible({ timeout: 30_000 });
  await mergeBtn.tap();
  const confirmBtn = browser.locator('button[aria-label="Confirm merge?"]').first();
  await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
  await confirmBtn.tap();
}

test(
  "SAP PR v1.3.0 E2E: ADR-0003, lifecycle, background merge, needs_attention recovery, stack, and writing style",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await assertGoSidecarEngine();

    const sapMock = await startSapMockServer({
      label: "DEV PR E2E",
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
      const projectPath = await t3.project("sap-pr-v130-e2e", {
        "src/zcl_order_service.clas.abap": `${MOCK_CLASS_SOURCE.join("\n")}\n`,
        "src/zrep_order_list.prog.abap": `${MOCK_REPORT_SOURCE.join("\n")}\n`,
      });

      const thread = await createWorktreeThread(projectPath, "SAP PR v1.3.0 E2E");
      await navigateAndTrap(thread);

      // Verify Go sidecar v1.3.0 health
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

      await sapRpc(
        "sap.bindTransport",
        { workspaceId, number: sapMock.primaryTransport },
        panelCaller,
      );

      // Checkout both ABAP objects into the worktree so SAP baselines and ETags are recorded.
      await sapRpc(
        "sap.repository.checkout",
        {
          workspaceId,
          type: "CLAS",
          name: "ZCL_ORDER_SERVICE",
          path: "src/zcl_order_service.clas.abap",
        },
        panelCaller,
      );
      await sapRpc(
        "sap.repository.checkout",
        {
          workspaceId,
          type: "PROG",
          name: "ZREP_ORDER_LIST",
          path: "src/zrep_order_list.prog.abap",
        },
        panelCaller,
      );

      // 1. ADR-0003 Security Gate & live v1.3.0 RPC/MCP surface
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
      const reportFilePath = NodePath.join(thread.worktreePath, "src/zrep_order_list.prog.abap");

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

      const readPrRowSnapshot = async (titleSubstring: string) =>
        (await browser.evaluate(
          (args: JsonValue) => {
            const { title, repo } = args as { readonly title: string; readonly repo: string };
            const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
            const row = buttons.find((el) => {
              const text = el.textContent ?? "";
              return text.includes(title) && text.includes(repo);
            });
            if (!row) {
              return {
                found: false,
                text: "",
                badgeText: "",
                pillState: "",
                pillText: "",
              } as unknown as JsonValue;
            }
            const badge = row.querySelector(
              '[data-slot="sap-pr-row-meta"] [data-slot="sap-target-badge"]',
            );
            const pill = row.querySelector('[data-slot="sap-pr-row-progress-pill"]');
            return {
              found: true,
              text: (row as HTMLElement).innerText ?? row.textContent ?? "",
              badgeText: (badge?.textContent ?? "").trim(),
              pillState: pill?.getAttribute("data-pr-state") ?? "",
              pillText: (pill?.textContent ?? "").trim(),
            } as unknown as JsonValue;
          },
          { title: titleSubstring, repo: prRepository },
        )) as {
          readonly found: boolean;
          readonly text: string;
          readonly badgeText: string;
          readonly pillState: string;
          readonly pillText: string;
        };

      let pr1RowSnap = { found: false, text: "", badgeText: "", pillState: "", pillText: "" };
      await expect
        .poll(
          async () => {
            pr1RowSnap = await readPrRowSnapshot("Обновить генерацию номера заказа");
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
              mergingRowSnap = await readPrRowSnapshot("Обновить генерацию номера заказа");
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

      // 3. Partial failure (needs_attention) + Resume + PR Stack
      const pr2ClassSource =
        MOCK_CLASS_SOURCE.map((line) =>
          line.includes("ORD-0004") ? "    rv_order_id = 'ORD-0201'." : line,
        ).join("\n") + "\n";
      const pr2ReportSource =
        MOCK_REPORT_SOURCE.map((line) =>
          line.includes("1250.00")
            ? "  gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '2500.00' )."
            : line,
        ).join("\n") + "\n";
      NodeFS.writeFileSync(classFilePath, pr2ClassSource, "utf8");
      NodeFS.writeFileSync(reportFilePath, pr2ReportSource, "utf8");

      const pr2 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        createNew: true,
        prTitle: "Родительский PR стека: сервис и отчёт",
        prBody: "Обновляет класс сервиса и отчёт по заказам.",
        commitTitle: "Обновить сервис и отчёт",
        paths: ["src/zcl_order_service.clas.abap", "src/zrep_order_list.prog.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(pr2.prNumber).toBeGreaterThan(pr1Commit1.prNumber);
      createdPrIds.push(pr2.prId);

      const pr3ReportSource = pr2ReportSource.replace("Created order:", "Created stacked order:");
      NodeFS.writeFileSync(reportFilePath, pr3ReportSource, "utf8");

      const pr3 = await mcpClient.callTool<SapPrCommitOutput>("sap_pr_commit", {
        createNew: true,
        dependsOn: pr2.prId,
        prTitle: "Дочерний PR стека: вывод отчёта",
        prBody: "Уточняет вывод отчёта после родительского PR.",
        commitTitle: "Уточнить вывод отчёта",
        paths: ["src/zrep_order_list.prog.abap"],
        transport: sapMock.primaryTransport,
      });
      expect(pr3.prNumber).toBeGreaterThan(pr2.prNumber);
      createdPrIds.push(pr3.prId);

      // Inspect child PR #3 -> stack layer 2/2 and blocked banner
      await navigateAndTrap("/pull-requests");
      const prRegion = screen.getByRole("region", "Pull requests");
      await expect(prRegion).toBeVisible({ timeout: 30_000 });
      const refreshPrsBtn = prRegion.getByRole("button", "Refresh pull requests");
      if ((await refreshPrsBtn.count()) > 0) {
        await refreshPrsBtn.first().tap();
      }
      const pr3Row = prRegion
        .getByRole("button", prRowNamePattern("Дочерний PR стека: вывод отчёта", prRepository))
        .first();
      await expect(pr3Row).toBeVisible({ timeout: 45_000 });
      await expect(pr3Row).toContainText("2/2");
      await pr3Row.tap();

      const blockedBanner = browser.locator('[data-banner-kind="stack-blocked"]');
      await expect(blockedBanner).toBeVisible({ timeout: 30_000 });
      await expect(blockedBanner).toContainText(
        `Ожидает публикации родительского PR #${pr2.prNumber}`,
      );

      // Inject one-shot activation failure on step 2 of parent PR #2 (step 1 succeeds -> needs_attention)
      sapMock.failNextActivationOnce({
        skipCount: 1,
        message: "Ошибка активации 2-го шага (E2E fault injection)",
      });

      const pr2Row = prRegion
        .getByRole(
          "button",
          prRowNamePattern("Родительский PR стека: сервис и отчёт", prRepository),
        )
        .first();
      await expect(pr2Row).toBeVisible({ timeout: 30_000 });
      await pr2Row.tap();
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
            }>("sap.pr.get", { prId: pr2.prId }, panelCaller);
            if (snap.pr?.state === "needs_attention") return "needs_attention";
            if (snap.pr?.mergeJob?.state === "failed" && snap.pr.state === "open") {
              throw new Error(
                `PR #2 reverted to open instead of needs_attention: ${JSON.stringify({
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

      // Resume merge -> second pass succeeds -> PR #2 becomes merged
      await resumeBtn.tap();
      await expect(
        browser.locator(
          `[data-slot="sap-pr-merge-status-banner"][data-pr-number="${pr2.prNumber}"][data-pr-state="merged"]`,
        ),
      ).toBeVisible({ timeout: 45_000 });
      expect(sapMock.getObjectLines("ZCL_ORDER_SERVICE")?.join("\n") ?? "").toContain("ORD-0201");
      expect(sapMock.getObjectLines("ZREP_ORDER_LIST")?.join("\n") ?? "").toContain("2500.00");

      // Child PR #3 is now unblocked (wait for PR #3 detail hydration before checking 0 blocked banners)
      await pr3Row.tap();
      await expect(
        screen.getByRole("button", `Open pull request #${pr3.prNumber} on host`).first(),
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
            }>("sap.pr.get", { prId: pr3.prId }, panelCaller);
            return `${snap.pr?.state ?? ""}:${String(snap.pr?.stack?.membership?.blockedByParent)}`;
          },
          { timeout: 20_000 },
        )
        .toBe("open:false");
      await expect(browser.locator('[data-banner-kind="stack-blocked"]')).toHaveCount(0);

      // 4. sapPrWritingStyle via Settings UI + Flat UI & Hygiene
      const customStyleText =
        "Пиши заголовок SAP PR в повелительном наклонении на русском и указывай статус проверок.";
      let styleSaved = false;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await navigateAndTrap("/settings/sap");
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
        await resetPrWritingStyle(sapRpc).catch(() => {});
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
