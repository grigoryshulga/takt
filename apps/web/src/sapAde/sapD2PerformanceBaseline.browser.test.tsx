import { SapHostProvider, createTestSapHost } from "@sap-ade/ui/host";
import { SapPrWorkspace } from "@sap-ade/ui/pr";
import type { SapPrDiffResult, SapPrReviewThread, SapPullRequest } from "@sap-ade/ui/rpc-types";
import { SapRightPanel } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider } from "@sap-ade/ui/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { applyThemePalette } from "../themePalette";

function listInfiniteRunningAnimations(): Array<{
  readonly animationName: string;
  readonly target: string;
}> {
  const active: Array<{ readonly animationName: string; readonly target: string }> = [];
  for (const animation of document.getAnimations()) {
    if (animation.playState !== "running") continue;
    const timing = animation.effect?.getComputedTiming();
    if (timing?.iterations !== Number.POSITIVE_INFINITY) continue;
    const targetEl =
      animation.effect && "target" in animation.effect
        ? (animation.effect as KeyframeEffect).target
        : null;
    const targetDesc =
      targetEl instanceof Element
        ? `${targetEl.tagName.toLowerCase()}[data-slot="${targetEl.getAttribute("data-slot") ?? ""}"]`
        : "unknown";
    const animationName =
      "animationName" in animation && typeof animation.animationName === "string"
        ? animation.animationName
        : "waapi";
    active.push({ animationName, target: targetDesc });
  }
  return active;
}

function findThickLeftBorders(root: Element): string[] {
  const violations: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const width = Number.parseFloat(style.borderLeftWidth || "0");
    if (Number.isFinite(width) && width > 1.05 && style.borderLeftStyle !== "none") {
      violations.push(`${el.getAttribute("data-slot") || el.tagName.toLowerCase()}(${width}px)`);
    }
  }
  return violations;
}

function buildLargeAbapPatch(filesCount = 3, hunksPerFile = 4, linesPerHunk = 20): string {
  const chunks: string[] = [];
  for (let fileIdx = 0; fileIdx < filesCount; fileIdx += 1) {
    const filePath = `src/zcl_d2_perf_service_${fileIdx + 1}.clas.abap`;
    chunks.push(`diff --git a/${filePath} b/${filePath}`);
    chunks.push(`index 100000${fileIdx}..200000${fileIdx} 100644`);
    chunks.push(`--- a/${filePath}`);
    chunks.push(`+++ b/${filePath}`);
    for (let hunkIdx = 0; hunkIdx < hunksPerFile; hunkIdx += 1) {
      const startLine = hunkIdx * 40 + 1;
      chunks.push(`@@ -${startLine},${linesPerHunk} +${startLine},${linesPerHunk + 4} @@`);
      chunks.push(`   METHOD process_batch_${hunkIdx + 1}.`);
      for (let lineIdx = 0; lineIdx < linesPerHunk - 2; lineIdx += 1) {
        if (lineIdx % 5 === 1) {
          chunks.push(`-    lv_amount = iv_amount + ${lineIdx}.`);
          chunks.push(`+    lv_amount = iv_amount + ${lineIdx + 10}.`);
          chunks.push(`+    ev_checked = abap_true.`);
        } else {
          chunks.push(`     lv_step_${lineIdx} = ${lineIdx}.`);
        }
      }
      chunks.push("   ENDMETHOD.");
    }
  }
  return `${chunks.join("\n")}\n`;
}

function buildReviewThreads(count = 10): SapPrReviewThread[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `rt-perf-${idx + 1}`,
    path: `src/zcl_d2_perf_service_${(idx % 3) + 1}.clas.abap`,
    side: "RIGHT" as const,
    line: (idx % 4) * 40 + 4,
    status: idx % 3 === 0 ? ("resolved" as const) : ("open" as const),
    createdAt: "2026-12-24T10:00:00.000Z",
    updatedAt: "2026-12-24T10:05:00.000Z",
    comments: [
      {
        id: `rtc-${idx + 1}-a`,
        kind: "review-comment" as const,
        author: { kind: "user" as const, name: "Архитектор" },
        body: `Проверить граничный случай #${idx + 1} в расчёте суммы.`,
        createdAt: "2026-12-24T10:00:00.000Z",
        replyToCommentId: null,
      },
      {
        id: `rtc-${idx + 1}-b`,
        kind: "review-comment" as const,
        author: { kind: "agent" as const, name: "Takt" },
        body: `Уточнил валидацию для случая #${idx + 1}.`,
        createdAt: "2026-12-24T10:05:00.000Z",
        replyToCommentId: `rtc-${idx + 1}-a`,
      },
    ],
  }));
}

const PERF_REPOSITORY = "sap-pr/dev-perf";

function buildPerfPr(): SapPullRequest {
  return {
    id: "pr-d2-perf-249",
    number: 249,
    repository: PERF_REPOSITORY,
    workspaceId: "ws-d2-perf",
    profileId: "erp-dev",
    ownerThreadId: "thr-d2-perf",
    baseEnv: "DEV",
    title: "D2 Perf Baseline: крупный ABAP diff и 10 тредов ревью",
    body: "## Контекст\nПроверка стабильности рендера диффа, inline-комментариев и смены темы.\n\n- 3 ABAP класса\n- 240+ строк диффа\n- 10 inline-тредов",
    state: "open",
    resolvedTransport: "DEVK900249",
    author: { kind: "user", name: "Разработчик", login: "dev" },
    additions: 144,
    deletions: 48,
    changedFiles: 3,
    headCommitOid: "ccccccc3333333",
    commits: [
      {
        oid: "aaaaaaa1111111",
        seq: 1,
        title: "Базовые сервисы расчёта",
        additions: 80,
        deletions: 20,
        changedFiles: 2,
      },
      {
        oid: "ccccccc3333333",
        seq: 2,
        title: "Оптимизация валидации и тесты",
        additions: 64,
        deletions: 28,
        changedFiles: 3,
      },
    ],
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "atc", kind: "atc", status: "success" },
    ],
    comments: Array.from({ length: 6 }, (_, idx) => ({
      id: `issue-c-${idx + 1}`,
      kind: "issue-comment" as const,
      author: { kind: idx % 2 === 0 ? ("user" as const) : ("agent" as const), name: "Участник" },
      body: `Комментарий к PR #${idx + 1}: подтверждаю структуру и транспорт.`,
      createdAt: "2026-12-24T09:00:00.000Z",
      replyToCommentId: null,
    })),
    reviewThreads: buildReviewThreads(10),
    createdAt: "2026-12-24T08:00:00.000Z",
    updatedAt: "2026-12-24T10:10:00.000Z",
  };
}

function buildWorktreeSnapshot() {
  const objects = Array.from({ length: 24 }, (_, idx) => ({
    objectType: idx % 2 === 0 ? "CLAS" : "PROG",
    objectName: `ZCL_ORDER_MOD_${String(idx + 1).padStart(2, "0")}`,
    relativePath: `src/zcl_order_mod_${String(idx + 1).padStart(2, "0")}.clas.abap`,
    packageName: "ZPKG_ORDERS",
    status: idx % 3 === 0 ? "modified" : "clean",
    localChanged: idx % 3 === 0,
    sapChanged: false,
    transport: "DEVK900249",
  }));

  return {
    workspace: {
      id: "ws-d2-perf",
      root: "/tmp/ws-d2-perf",
      system: "erp-dev",
      client: "100",
      environment: "DEV",
      profileId: "erp-dev",
      profileLabel: "ERP DEV 100",
      transport: "DEVK900249",
      connected: true,
      canOperate: true,
      bridge: { available: true, modulesAvailable: 19, modulesTotal: 19 },
    },
    worktree: {
      objects,
      transports: [
        {
          trkorr: "DEVK900249",
          status: "D",
          user: "DEVUSER",
          text: "D2 Perf Baseline Transport",
          targetSystem: "TST",
          objectCount: objects.length,
          bound: true,
        },
      ],
      collisions: [],
      pendingOps: [],
    },
  };
}

describe("D2 integration performance regression guard (#249)", () => {
  it("keeps idle SAP panels and large PR workspaces free of infinite CSS animations, ResizeObserver loops, and DOM/rAF leaks", async () => {
    let phase = "init";
    const resizeObserverErrors: string[] = [];
    const onWindowError = (event: ErrorEvent) => {
      if (/ResizeObserver loop/i.test(event.message)) {
        resizeObserverErrors.push(`[${phase}] ${event.message}`);
      }
    };
    window.addEventListener("error", onWindowError);

    const largePatch = buildLargeAbapPatch(3, 4, 20);
    const pr = buildPerfPr();
    const diffPayload: SapPrDiffResult = {
      prId: pr.id,
      prNumber: pr.number,
      patch: largePatch,
      files: [
        { path: "src/zcl_d2_perf_service_1.clas.abap", additions: 48, deletions: 16 },
        { path: "src/zcl_d2_perf_service_2.clas.abap", additions: 48, deletions: 16 },
        { path: "src/zcl_d2_perf_service_3.clas.abap", additions: 48, deletions: 16 },
      ],
    };

    const worktreeSnapshot = buildWorktreeSnapshot();
    const requestMock = vi.fn(async (method: string) => {
      if (method === "sap.context") return worktreeSnapshot;
      if (method === "sap.worktree.status") return worktreeSnapshot.worktree;
      if (method === "sap.transports.list") {
        return { transports: worktreeSnapshot.worktree.transports };
      }
      if (method === "sap.pr.list") return { prs: [pr] };
      if (method === "sap.pr.get") return { pr };
      if (method === "sap.pr.diff") return diffPayload;
      if (method === "sap.jobs.list") return { jobs: [] };
      return {};
    });

    const host = createTestSapHost({
      environment: {
        environmentId: "env-d2-perf",
        availability: "enabled",
        isConnected: true,
        readConnection: () => ({ environmentId: "env-d2-perf", httpBaseUrl: "" }),
        createClient: () => ({
          environmentId: "env-d2-perf",
          request: requestMock as never,
          subscribeEvents: vi.fn(() => () => {}) as never,
          getHealth: vi.fn(async () => ({
            ok: true,
            enabled: true,
            version: "1.5.0",
            canOperate: true,
          })) as never,
          prGet: vi.fn(async () => ({ pr })) as never,
          prDiff: vi.fn(async () => diffPayload) as never,
          prList: vi.fn(async () => ({ prs: [pr] })) as never,
          prReview: vi.fn(async () => ({ pr })) as never,
          prComment: vi.fn(async () => ({ pr })) as never,
          prMerge: vi.fn(async () => ({ pr })) as never,
          prReconcile: vi.fn(async () => ({ pr })) as never,
          prClose: vi.fn(async () => ({ pr })) as never,
          prCheckAtc: vi.fn(async () => ({
            summary: { p1: 0, p2: 0, p3: 0, total: 0 },
            findings: [],
          })) as never,
          prRunTests: vi.fn(async () => ({
            passed: true,
            total: 4,
            failed: 0,
            suites: [],
          })) as never,
        }),
      },
    });

    try {
      await page.viewport(1280, 900);
      applyThemePalette("takt-classic", "light");

      phase = "panel-open";
      let panelIdleAnimations: ReturnType<typeof listInfiniteRunningAnimations> = [];
      {
        await using panelScreen = await render(
          <SapHostProvider value={host}>
            <div data-testid="perf-panel-container" style={{ width: "420px", height: "760px" }}>
              <SapRightPanel
                connection={{ environmentId: "env-d2-perf", httpBaseUrl: "" }}
                visible
                workspaceId="ws-d2-perf"
              />
            </div>
          </SapHostProvider>,
        );
        await expect
          .element(panelScreen.getByRole("tablist", { name: "Разделы SAP" }))
          .toBeVisible();

        const transportsTab = panelScreen.getByRole("tab", { name: /Транспорты/ });
        const objectsTab = panelScreen.getByRole("tab", { name: /Объекты/ });
        for (let i = 0; i < 4; i += 1) {
          const target = i % 2 === 0 ? transportsTab : objectsTab;
          await userEvent.click(target);
          await expect.element(target).toHaveAttribute("aria-selected", "true");
        }

        phase = "panel-width-sweep";
        const panelContainerEl = panelScreen.container.querySelector<HTMLElement>(
          '[data-testid="perf-panel-container"]',
        );
        expect(panelContainerEl).not.toBeNull();
        for (const width of [320, 480, 640, 320, 420]) {
          panelContainerEl!.style.width = `${width}px`;
          await vi.waitFor(() => {
            expect(panelContainerEl!.getBoundingClientRect().width).toBe(width);
          });
        }
        panelIdleAnimations = listInfiniteRunningAnimations();
      }

      phase = "pr-render";
      useSapStore.getState().hydratePrs([pr], { environmentId: "env-d2-perf" });
      let prIdleAnimations: ReturnType<typeof listInfiniteRunningAnimations> = [];
      let thickLeftBorders: string[] = [];
      {
        await using prScreen = await render(
          <SapHostProvider value={host}>
            <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
              <div data-testid="perf-pr-container" style={{ width: "960px", height: "820px" }}>
                <SapPrWorkspace
                  autoRunChecks={false}
                  environmentId="env-d2-perf"
                  initialTab="code"
                  prNumber={pr.number}
                  repository={PERF_REPOSITORY}
                  workspaceId="ws-d2-perf"
                />
              </div>
            </SapCodeThemeProvider>
          </SapHostProvider>,
        );

        await vi.waitFor(() => {
          expect(
            prScreen.container.querySelector<HTMLElement>('[data-slot="sap-pr-diff-file"]'),
          ).not.toBeNull();
        });

        const summaryTab = prScreen.container.querySelector<HTMLElement>(
          '[data-slot="sap-pr-tab-summary"]',
        );
        const codeTab = prScreen.container.querySelector<HTMLElement>(
          '[data-slot="sap-pr-tab-code"]',
        );
        const commitsTab = prScreen.container.querySelector<HTMLElement>(
          '[data-slot="sap-pr-tab-commits"]',
        );
        expect(summaryTab).not.toBeNull();
        expect(codeTab).not.toBeNull();
        expect(commitsTab).not.toBeNull();

        await userEvent.click(summaryTab!);
        await expect.element(summaryTab!).toHaveAttribute("aria-selected", "true");

        await userEvent.click(commitsTab!);
        await expect.element(commitsTab!).toHaveAttribute("aria-selected", "true");

        await userEvent.click(codeTab!);
        await expect.element(codeTab!).toHaveAttribute("aria-selected", "true");

        phase = "theme-switch";
        document.documentElement.classList.add("dark");
        applyThemePalette("takt-classic", "dark");
        await vi.waitFor(() => {
          expect(document.documentElement.classList.contains("dark")).toBe(true);
          expect(document.documentElement.dataset.themeId).toBe("takt-classic");
        });

        document.documentElement.classList.remove("dark");
        applyThemePalette("takt-classic", "light");
        await vi.waitFor(() => {
          expect(document.documentElement.classList.contains("dark")).toBe(false);
          expect(document.documentElement.dataset.themeId).toBe("takt-classic");
        });

        const containerEl = prScreen.container.querySelector<HTMLElement>(
          '[data-testid="perf-pr-container"]',
        );
        expect(containerEl).not.toBeNull();

        phase = "pr-width-sweep";
        for (const width of [320, 640, 960, 320, 960]) {
          containerEl!.style.width = `${width}px`;
          await vi.waitFor(() => {
            expect(containerEl!.getBoundingClientRect().width).toBe(width);
          });
        }

        prIdleAnimations = listInfiniteRunningAnimations();
        thickLeftBorders = findThickLeftBorders(containerEl!);
      }

      phase = "leak-cycles";
      const baselineDomNodes = document.body.querySelectorAll("*").length;
      const originalRaf = window.requestAnimationFrame.bind(window);
      const originalCancelRaf = window.cancelAnimationFrame.bind(window);
      const pendingRafIds = new Set<number>();
      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = originalRaf((ts) => {
          pendingRafIds.delete(id);
          cb(ts);
        });
        pendingRafIds.add(id);
        return id;
      }) as typeof requestAnimationFrame;
      window.cancelAnimationFrame = ((id: number) => {
        pendingRafIds.delete(id);
        originalCancelRaf(id);
      }) as typeof cancelAnimationFrame;

      try {
        for (let cycle = 0; cycle < 10; cycle += 1) {
          await using cycleScreen = await render(
            <SapHostProvider value={host}>
              <div style={{ width: cycle % 2 === 0 ? "360px" : "640px", height: "640px" }}>
                <SapRightPanel
                  connection={{ environmentId: "env-d2-perf", httpBaseUrl: "" }}
                  visible
                  workspaceId="ws-d2-perf"
                />
              </div>
            </SapHostProvider>,
          );
          await expect
            .element(cycleScreen.getByRole("tablist", { name: "Разделы SAP" }))
            .toBeVisible();
        }
        await vi.waitFor(() => {
          expect(pendingRafIds.size).toBe(0);
        });
      } finally {
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancelRaf;
      }

      const domNodeDelta = document.body.querySelectorAll("*").length - baselineDomNodes;
      const postUnmountAnimations = listInfiniteRunningAnimations();
      const sapResizeObserverErrors = resizeObserverErrors.filter(
        (entry) => !entry.startsWith("[pr-width-sweep]"),
      );

      expect(sapResizeObserverErrors).toEqual([]);
      expect(thickLeftBorders).toEqual([]);
      expect(panelIdleAnimations).toEqual([]);
      expect(prIdleAnimations).toEqual([]);
      expect(postUnmountAnimations).toEqual([]);
      expect(pendingRafIds.size).toBe(0);
      expect(domNodeDelta).toBe(0);
    } finally {
      window.removeEventListener("error", onWindowError);
      useSapStore.getState().hydratePrs([], { environmentId: "env-d2-perf" });
      useSapStore.setState((prev) => ({ ...prev, byWorkspaceId: {} }));
      document.documentElement.classList.remove("dark");
      document.documentElement.removeAttribute("data-theme-id");
      vi.restoreAllMocks();
    }
  });
});
