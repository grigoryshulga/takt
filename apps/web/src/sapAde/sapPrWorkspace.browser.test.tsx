import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  SapCodeThemeProvider,
  SapHostProvider,
  SapPrReviewPopover,
  SapPrWorkspace,
  createTestSapHost,
  useSapStore,
  type SapAgentActionEvent,
  type SapAtcCheckResult,
  type SapPrDiffResult,
  type SapPullRequest,
} from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { applyThemePalette } from "../themePalette";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import {
  SAP_PR_WORKSPACE_STORAGE_KEY,
  isSapPrWorkspaceEnabled,
  setSapPrWorkspaceEnabled,
} from "./prRendererBoundary";
import { SapPrWorkspaceHost } from "./sapPrWorkspaceHost";

const samplePatch = [
  "diff --git a/src/zcl_order_pricing.clas.abap b/src/zcl_order_pricing.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_order_pricing.clas.abap",
  "+++ b/src/zcl_order_pricing.clas.abap",
  "@@ -1,4 +1,5 @@",
  " CLASS zcl_order_pricing IMPLEMENTATION.",
  "   METHOD calc_price.",
  "-    rv_price = iv_amount.",
  "+    rv_price = iv_amount * 90 / 100.",
  "+    ev_applied = abap_true.",
  "   ENDMETHOD.",
  "diff --git a/src/zcl_order_pricing.clas.testclasses.abap b/src/zcl_order_pricing.clas.testclasses.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_order_pricing.clas.testclasses.abap",
  "+++ b/src/zcl_order_pricing.clas.testclasses.abap",
  "@@ -1,4 +1,4 @@",
  " CLASS ltc_order_pricing IMPLEMENTATION.",
  "   METHOD test_discount.",
  "-    cl_abap_unit_assert=>assert_equals( exp = 90 act = 100 ).",
  "+    cl_abap_unit_assert=>assert_equals( exp = 90 act = lv_act ).",
  "   ENDMETHOD.",
  "",
].join("\n");

const sampleAtc: SapAtcCheckResult = {
  summary: { p1: 1, p2: 0, p3: 0, total: 1 },
  variant: "DEFAULT",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_ORDER_PRICING" },
  env: "DEV",
  findings: [
    {
      priority: "P1",
      checkTitle: "Avoid hardcoded discount rate",
      message: "Вынесите коэффициент скидки в константу или таблицу настроек",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PRICING",
      line: 3,
      column: 1,
      sapUri: "",
      suppressible: false,
    },
  ],
};

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-238",
    number: 238,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-238",
    profileId: "erp-dev",
    ownerThreadId: "thr-238",
    baseEnv: "DEV",
    title: "Полный цикл ревью, согласования и публикации SAP PR",
    body: "Проверка всех 4 зон, адаптивности и действий через единый слой данных.",
    state: "open",
    resolvedTransport: "DEVK900238",
    author: { kind: "user", name: "Разработчик", login: "dev" },
    additions: 18,
    deletions: 5,
    changedFiles: 2,
    headCommitOid: "bbbbbbb2222222",
    commits: [
      {
        oid: "aaaaaaa1111111",
        seq: 1,
        title: "Базовый каркас",
        additions: 12,
        deletions: 3,
        changedFiles: 1,
      },
      {
        oid: "bbbbbbb2222222",
        seq: 2,
        title: "Расчёт скидки",
        additions: 6,
        deletions: 2,
        changedFiles: 1,
      },
    ],
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "architecture", kind: "architecture", status: "success" },
    ],
    comments: [
      {
        id: "c-1",
        kind: "issue-comment",
        author: { kind: "user", name: "Ревьюер" },
        body: "Отличный прогресс по каркасу.",
        createdAt: "2026-12-23T11:00:00.000Z",
        replyToCommentId: null,
      },
    ],
    reviewThreads: [],
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T11:15:00.000Z",
    ...overrides,
  };
}

function makeTestHost(options?: {
  readonly request?: (method: string, params: unknown) => Promise<unknown>;
  readonly dispatched?: SapAgentActionEvent[];
  readonly openedLinks?: string[];
  readonly openedThreads?: string[];
  readonly toasts?: Array<{ readonly title: unknown; readonly type: string }>;
}) {
  return createTestSapHost({
    environment: {
      environmentId: "env-238",
      availability: "enabled",
      isConnected: true,
      readConnection: () => ({ environmentId: "env-238", httpBaseUrl: "" }),
      createClient: () => ({
        environmentId: "env-238",
        request: vi.fn((method: string, params: unknown) =>
          options?.request ? options.request(method, params) : Promise.resolve({}),
        ) as never,
        getHealth: vi.fn() as never,
        subscribeEvents: () => () => {},
      }),
      hasOperateScope: () => true,
    },
    navigation: {
      openLink: vi.fn((href: string) => {
        options?.openedLinks?.push(href);
      }),
      openThread: vi.fn((threadId: string) => {
        options?.openedThreads?.push(threadId);
      }),
    },
    agent: {
      sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
      dispatchAction: vi.fn(async (event: SapAgentActionEvent) => {
        options?.dispatched?.push(event);
        return { status: "sent" as const, text: "ok" };
      }),
    },
    toast: {
      add: vi.fn((toast) => {
        options?.toasts?.push({ title: toast.title, type: toast.type });
        return "toast-id";
      }),
      close: vi.fn(),
    },
  });
}

describe("SapPrWorkspace full suite (#236, #237, #238)", () => {
  it("enables isSapPrWorkspaceEnabled() by default (#239) and respects explicit opt-out", () => {
    try {
      localStorage.removeItem(SAP_PR_WORKSPACE_STORAGE_KEY);
      expect(isSapPrWorkspaceEnabled()).toBe(true);

      setSapPrWorkspaceEnabled(false);
      expect(localStorage.getItem(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("0");
      expect(isSapPrWorkspaceEnabled()).toBe(false);

      localStorage.setItem(SAP_PR_WORKSPACE_STORAGE_KEY, "false");
      expect(isSapPrWorkspaceEnabled()).toBe(false);

      setSapPrWorkspaceEnabled(true);
      expect(localStorage.getItem(SAP_PR_WORKSPACE_STORAGE_KEY)).toBe("1");
      expect(isSapPrWorkspaceEnabled()).toBe(true);
    } finally {
      localStorage.removeItem(SAP_PR_WORKSPACE_STORAGE_KEY);
    }
  });

  it("renders cleanly across all 4 themes and both narrow (360-420px) and full-width (1280-1440px) viewports with single-row header & code toolbar", async () => {
    const pr = makePr();
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-238" });
    const host = makeTestHost();
    const diff: SapPrDiffResult = { prId: pr.id, prNumber: pr.number, patch: samplePatch };

    const matrix = [
      { themeId: "takt-classic" as const, mode: "light" as const, width: 360, height: 800 },
      { themeId: "takt-classic" as const, mode: "dark" as const, width: 420, height: 840 },
      { themeId: "default" as const, mode: "light" as const, width: 1280, height: 800 },
      { themeId: "default" as const, mode: "dark" as const, width: 1440, height: 900 },
    ] as const;

    for (const entry of matrix) {
      await page.viewport(entry.width, entry.height);
      applyThemePalette(entry.themeId, entry.mode);

      await using screen = await render(
        <SapHostProvider value={host}>
          <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
            <div style={{ width: `${entry.width}px`, height: `${entry.height}px` }}>
              <SapPrWorkspace
                environmentId="env-238"
                initialAtcResult={sampleAtc}
                initialDiff={diff}
                initialTab="summary"
                onBack={() => {}}
                prNumber={pr.number}
                repository={pr.repository!}
                workspaceId={pr.workspaceId}
              />
            </div>
          </SapCodeThemeProvider>
        </SapHostProvider>,
      );

      const ws = screen.container.querySelector('[data-slot="sap-pr-workspace"]') as HTMLElement;
      const zoneA = screen.container.querySelector('[data-slot="sap-pr-zone-a"]') as HTMLElement;
      expect(ws.scrollWidth, `${entry.themeId}/${entry.mode}@${entry.width}`).toBeLessThanOrEqual(
        ws.clientWidth + 2,
      );
      expect(zoneA.getBoundingClientRect().height).toBeLessThanOrEqual(42);
      expect(zoneA.scrollWidth).toBeLessThanOrEqual(zoneA.clientWidth + 2);

      // Verify layout mode on Overview
      const metaCol = screen.container.querySelector(
        '[data-slot="sap-pr-overview-meta-column"]',
      ) as HTMLElement;
      const metaDisplay = getComputedStyle(metaCol).display;
      if (entry.width >= 1024) {
        expect(metaDisplay).toBe("flex");
      } else {
        expect(metaDisplay).toBe("none");
        // Collapsible checks toggle visible on narrow panel
        await expect
          .element(
            screen.container.querySelector<HTMLElement>(
              '[data-slot="sap-pr-narrow-checks-toggle"]',
            )!,
          )
          .toBeVisible();
      }

      // Switch to Code tab and verify single-row toolbar & collapsible 240px object list
      await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-tab-code"]')!);
      await vi.waitFor(() => {
        expect(screen.container.querySelector('[data-slot="sap-pr-code-toolbar"]')).toBeTruthy();
      });
      const codeToolbar = screen.container.querySelector(
        '[data-slot="sap-pr-code-toolbar"]',
      ) as HTMLElement;
      expect(codeToolbar.getBoundingClientRect().height).toBeLessThanOrEqual(38);
      expect(codeToolbar.scrollWidth).toBeLessThanOrEqual(codeToolbar.clientWidth + 2);

      const objPanel = screen.container.querySelector(
        '[data-slot="sap-pr-object-list-panel"]',
      ) as HTMLElement | null;
      if (entry.width >= 1024) {
        expect(objPanel).not.toBeNull();
        expect(getComputedStyle(objPanel!).display).toBe("flex");
        expect(Math.round(objPanel!.getBoundingClientRect().width)).toBe(240);
      } else if (objPanel) {
        expect(getComputedStyle(objPanel).display).toBe("none");
      }

      expect(screen.container.innerHTML).not.toMatch(/border-l-[234]/);
      expect(screen.container.textContent).not.toMatch(/[·•]/);
    }
  });

  it("wires publish pending/double-click lock, Zero Human Proxying review popover, overflow menu actions, 2-click inline close confirm, and transport link", async () => {
    await page.viewport(1280, 820);
    applyThemePalette("takt-classic", "light");
    const pr = makePr();
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-238" });

    let resolveMerge!: (value: unknown) => void;
    const calledMethods: string[] = [];
    const dispatched: SapAgentActionEvent[] = [];
    const openedLinks: string[] = [];
    const openedThreads: string[] = [];
    const toasts: Array<{ readonly title: unknown; readonly type: string }> = [];

    const host = makeTestHost({
      dispatched,
      openedLinks,
      openedThreads,
      toasts,
      request: async (method) => {
        calledMethods.push(method);
        if (method === "sap.pr.merge") {
          return new Promise((resolve) => {
            resolveMerge = resolve;
          });
        }
        if (method === "sap.pr.submitReview") {
          return {
            review: { id: "rev-1", verdict: "request-changes", body: "Добавьте проверку" },
            pr: { ...pr, reviewDecision: "request-changes" },
          };
        }
        if (method === "sap.pr.diff") {
          return { prId: pr.id, prNumber: pr.number, patch: samplePatch };
        }
        if (method === "sap.pr.reconcile") {
          return { pr };
        }
        if (method === "sap.pr.close") {
          return { pr: { ...pr, state: "closed" } };
        }
        return {};
      },
    });

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[780px] w-[1240px]">
            <SapPrWorkspace
              environmentId="env-238"
              initialAtcResult={sampleAtc}
              initialDiff={{ prId: pr.id, prNumber: pr.number, patch: samplePatch }}
              initialTab="summary"
              prNumber={pr.number}
              repository={pr.repository!}
              workspaceId={pr.workspaceId}
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    // Clickable sap://transport/<TRKORR> link
    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );
    expect(openedLinks).toContain("sap://transport/DEVK900238");

    // Publish double-click lock & pending state
    const publishBtn = screen.container.querySelector(
      '[data-slot="sap-pr-publish-button"]',
    ) as HTMLButtonElement;
    await userEvent.click(publishBtn);
    expect(publishBtn.disabled).toBe(true);
    expect(publishBtn.textContent).toContain("Публикация…");
    expect(calledMethods.filter((m) => m === "sap.pr.merge").length).toBe(1);
    resolveMerge({ pr: { ...pr, state: "open" } });
    await vi.waitFor(() => {
      expect(toasts.some((t) => t.title === "Публикация запущена")).toBe(true);
    });

    // Review popover: Zero Human Proxying (NO checkbox), submits via sap.pr.submitReview without client duplicate wake
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-review-trigger"]')!);
    const reviewForm = screen.container.querySelector('[data-slot="sap-pr-review-form"]')!;
    expect(reviewForm.querySelector('input[type="checkbox"]')).toBeNull();
    expect(reviewForm.textContent).toContain("Событие ревью будет передано агенту напрямую.");
    await userEvent.click(screen.getByRole("button", { name: "Требует правок" }));
    await userEvent.fill(
      reviewForm.querySelector('[data-slot="sap-pr-review-body"]')!,
      "Добавьте проверку границ",
    );
    await userEvent.click(reviewForm.querySelector('[data-slot="sap-pr-review-submit"]')!);
    await vi.waitFor(() => {
      expect(calledMethods).toContain("sap.pr.submitReview");
      expect(toasts.some((t) => t.title === "Запрошены изменения")).toBe(true);
    });
    expect(dispatched.some((event) => event.kind === "sap_pr_review_submitted")).toBe(false);

    // Overflow menu actions
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "Открыть в треде" }));
    expect(openedThreads).toContain("thr-238");

    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "Сравнить версии" }));
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-slot="sap-pr-version-compare-card"]'),
      ).toBeTruthy();
    });

    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "Сверить с SAP" }));
    await vi.waitFor(() => {
      expect(calledMethods).toContain("sap.pr.reconcile");
    });

    // 2-click inline close confirm (no modal)
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "Закрыть PR" }));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(screen.container.querySelector('[data-slot="sap-pr-close-confirm"]')).toBeTruthy();
    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-close-confirm-submit"]')!,
    );
    await vi.waitFor(() => {
      expect(calledMethods).toContain("sap.pr.close");
      expect(toasts.some((t) => t.title === "PR #238 закрыт")).toBe(true);
    });
  });

  it("toggles collapsible 240px object list panel and switches commits inside Code tab", async () => {
    await page.viewport(1280, 820);
    applyThemePalette("default", "dark");
    const pr = makePr();
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-238" });
    const host = makeTestHost();

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[780px] w-[1240px]">
            <SapPrWorkspace
              environmentId="env-238"
              initialAtcResult={sampleAtc}
              initialDiff={{ prId: pr.id, prNumber: pr.number, patch: samplePatch }}
              initialTab="code"
              prNumber={pr.number}
              repository={pr.repository!}
              workspaceId={pr.workspaceId}
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    const toggleBtn = screen.container.querySelector(
      '[data-slot="sap-pr-object-list-toggle"]',
    ) as HTMLButtonElement;
    expect(screen.container.querySelector('[data-slot="sap-pr-object-list-panel"]')).toBeTruthy();
    await userEvent.click(toggleBtn);
    expect(screen.container.querySelector('[data-slot="sap-pr-object-list-panel"]')).toBeNull();
    await userEvent.click(toggleBtn);
    expect(screen.container.querySelector('[data-slot="sap-pr-object-list-panel"]')).toBeTruthy();

    // Commit selector present and switches value cleanly
    const commitSelect = screen.container.querySelector(
      '[data-slot="sap-pr-commit-select"]',
    ) as HTMLSelectElement;
    expect(commitSelect).toBeTruthy();
    await userEvent.selectOptions(commitSelect, "aaaaaaa1111111");
    expect(commitSelect.value).toBe("aaaaaaa1111111");
  });

  it("handles sync-conflict 2-click inline confirm and foreign-lock hard-block cleanly", async () => {
    await page.viewport(1280, 820);
    const syncCalls: string[] = [];
    const prStale = makePr({
      id: "pr-stale",
      number: 240,
      reasons: { stale: true },
    });
    useSapStore.getState().hydratePrs([prStale], { environmentId: "env-238" });
    const host = makeTestHost({
      request: async (method) => {
        if (method === "sap.pr.syncBaseline") {
          syncCalls.push(method);
          return { pr: { ...prStale, reasons: { stale: false } } };
        }
        return {};
      },
    });

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[720px] w-[960px]">
            <SapPrWorkspace
              environmentId="env-238"
              initialDiff={{ prId: prStale.id, prNumber: prStale.number, patch: samplePatch }}
              initialTab="summary"
              prNumber={prStale.number}
              repository={prStale.repository!}
              workspaceId={prStale.workspaceId}
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    expect(
      screen.container.querySelector(
        '[data-slot="sap-pr-stale-banner"][data-state="sync-conflict"]',
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Синхронизировать с SAP" }));
    expect(syncCalls.length).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить синхронизацию?" }));
    await vi.waitFor(() => {
      expect(syncCalls.length).toBe(1);
    });
  });

  it("renders real T3SapHostProvider controls cleanly at 360px and 1280px in Takt Classic and T3 default themes", async () => {
    const pr = makePr({
      id: "pr-t3-host",
      number: 241,
      workspaceId: "ws-241",
    });
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-241" });
    const diff: SapPrDiffResult = { prId: pr.id, prNumber: pr.number, patch: samplePatch };

    for (const entry of [
      { themeId: "takt-classic" as const, mode: "light" as const, width: 360, height: 800 },
      { themeId: "takt-classic" as const, mode: "dark" as const, width: 1280, height: 820 },
      { themeId: "default" as const, mode: "light" as const, width: 1280, height: 820 },
      { themeId: "default" as const, mode: "dark" as const, width: 360, height: 800 },
    ] as const) {
      await page.viewport(entry.width, entry.height);
      applyThemePalette(entry.themeId, entry.mode);

      await using screen = await render(
        <T3SapHostProvider
          availability="enabled"
          environment={{
            environmentId: "env-241",
            isConnected: true,
            readConnection: () => ({ environmentId: "env-241", httpBaseUrl: "" }),
            createClient: () => ({
              environmentId: "env-241",
              request: vi.fn(async () => ({})) as never,
              getHealth: vi.fn() as never,
              subscribeEvents: () => () => {},
            }),
            hasOperateScope: () => true,
          }}
          environmentId="env-241"
        >
          <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
            <div style={{ width: `${entry.width}px`, height: `${entry.height}px` }}>
              <SapPrWorkspace
                environmentId="env-241"
                initialAtcResult={sampleAtc}
                initialDiff={diff}
                initialTab="summary"
                onBack={() => {}}
                prNumber={pr.number}
                repository={pr.repository!}
                workspaceId={pr.workspaceId}
              />
            </div>
          </SapCodeThemeProvider>
        </T3SapHostProvider>,
      );

      const ws = screen.container.querySelector('[data-slot="sap-pr-workspace"]') as HTMLElement;
      const zoneA = screen.container.querySelector('[data-slot="sap-pr-zone-a"]') as HTMLElement;
      expect(ws.scrollWidth, `${entry.themeId}/${entry.mode}@${entry.width}`).toBeLessThanOrEqual(
        ws.clientWidth + 2,
      );
      expect(zoneA.getBoundingClientRect().height).toBeLessThanOrEqual(42);
      expect(zoneA.scrollWidth).toBeLessThanOrEqual(zoneA.clientWidth + 2);

      // Verify Code tab toolbar with REAL upstream Select trigger stays single-row without horizontal scroll
      await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-tab-code"]')!);
      await vi.waitFor(() => {
        expect(screen.container.querySelector('[data-slot="sap-pr-code-toolbar"]')).toBeTruthy();
      });
      const codeToolbar = screen.container.querySelector(
        '[data-slot="sap-pr-code-toolbar"]',
      ) as HTMLElement;
      expect(codeToolbar.getBoundingClientRect().height).toBeLessThanOrEqual(38);
      expect(codeToolbar.scrollWidth).toBeLessThanOrEqual(codeToolbar.clientWidth + 2);
      expect(screen.container.querySelector('[data-slot="sap-pr-commit-select"]')).toBeTruthy();

      // Verify ARIA tablist contains only tabs (review button lives outside tablist).
      const tablist = screen.container.querySelector('[role="tablist"]')!;
      expect(tablist.querySelector('[data-slot="sap-pr-review-trigger"]')).toBeNull();
      expect(tablist.querySelectorAll('[role="tab"]').length).toBe(4);

      // Open real Base UI Popover for Review on 1280px dark and verify Zero Human Proxying
      if (entry.width === 1280 && entry.themeId === "takt-classic") {
        await userEvent.click(
          screen.container.querySelector('[data-slot="sap-pr-review-trigger"]')!,
        );
        await vi.waitFor(() => {
          expect(document.querySelector('[data-slot="sap-pr-review-form"]')).toBeTruthy();
        });
        const form = document.querySelector('[data-slot="sap-pr-review-form"]')!;
        expect(form.querySelector('input[type="checkbox"]')).toBeNull();
        expect(form.textContent).toContain("Событие ревью будет передано агенту напрямую.");
      }

      // Open real Base UI DropdownMenu on 1280px light
      if (entry.width === 1280 && entry.themeId === "default") {
        await userEvent.click(
          screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!,
        );
        await vi.waitFor(() => {
          expect(document.querySelector('[data-slot="sap-pr-overflow-menu"]')).toBeTruthy();
        });
        expect(document.body.textContent).toContain("Закрыть PR");
      }
    }
  });

  it("never dispatches client sap_pr_review_submitted on comment or approve (#155), omits thread copy on approve toast, and blocks Cmd+Enter when disabled", async () => {
    const pr = makePr({ id: "pr-single-wake", number: 242, workspaceId: "ws-242" });
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-238" });
    const submitCalls: string[] = [];
    const dispatchAction = vi.fn(async () => {
      throw new Error("should not be called on review submit");
    });
    const toasts: Array<{ readonly title: unknown; readonly description?: unknown }> = [];
    const host = createTestSapHost({
      environment: {
        environmentId: "env-238",
        availability: "enabled",
        isConnected: true,
        readConnection: () => ({ environmentId: "env-238", httpBaseUrl: "" }),
        createClient: () => ({
          environmentId: "env-238",
          request: vi.fn(async (method: string) => {
            if (method === "sap.pr.submitReview") {
              submitCalls.push(method);
              return { review: { id: "rev-242", verdict: "comment", body: "Проверка" }, pr };
            }
            return {};
          }) as never,
          getHealth: vi.fn() as never,
          subscribeEvents: () => () => {},
        }),
        hasOperateScope: () => true,
      },
      agent: {
        sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
        dispatchAction,
      },
      toast: {
        add: vi.fn((toast) => {
          toasts.push({ title: toast.title, description: toast.description });
          return "toast-id";
        }),
        close: vi.fn(),
      },
    });

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[720px] w-[960px]">
            <SapPrWorkspace
              environmentId="env-238"
              initialDiff={{ prId: pr.id, prNumber: pr.number, patch: samplePatch }}
              initialTab="summary"
              prNumber={pr.number}
              repository={pr.repository!}
              workspaceId={pr.workspaceId}
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    // Comment review must NOT trigger client-side dispatchAction (server reactor is sole wake authority).
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-review-trigger"]')!);
    await userEvent.click(screen.getByRole("button", { name: "Комментарий" }));
    await userEvent.fill(
      screen.container.querySelector('[data-slot="sap-pr-review-body"]')!,
      "Замечание через серверный реактор",
    );
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-review-submit"]')!);
    await vi.waitFor(() => {
      expect(submitCalls.length).toBe(1);
      expect(screen.container.querySelector('[data-slot="sap-pr-review-form"]')).toBeNull();
    });
    expect(dispatchAction).not.toHaveBeenCalled();

    // Approve review must NOT trigger client dispatchAction and toast omits thread delivery text.
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-review-trigger"]')!);
    await userEvent.click(screen.getByRole("button", { name: "Одобрить" }));
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-review-submit"]')!);
    await vi.waitFor(() => {
      expect(submitCalls.length).toBe(2);
      expect(toasts.some((t) => t.title === "Ревью одобрено")).toBe(true);
    });
    const approveToast = toasts.find((t) => t.title === "Ревью одобрено");
    expect(approveToast?.description).toBeUndefined();
    expect(dispatchAction).not.toHaveBeenCalled();

    // Disabled Cmd/Ctrl+Enter guard
    const disabledSubmit = vi.fn();
    await using disabledScreen = await render(
      <SapHostProvider value={host}>
        <SapPrReviewPopover disabled hasOwnerThread onSubmitReview={disabledSubmit} open />
      </SapHostProvider>,
    );
    const textarea = disabledScreen.container.querySelector<HTMLTextAreaElement>(
      '[data-slot="sap-pr-review-body"]',
    )!;
    await userEvent.click(textarea);
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(disabledSubmit).not.toHaveBeenCalled();
  });

  it("calls onActed() without forcing merged state on async sap.pr.merge start, and calls onActed('close', 'done') on close", async () => {
    await page.viewport(1280, 820);
    applyThemePalette("takt-classic", "light");
    const envId = EnvironmentId.make("env-host-acted");
    const projectId = ProjectId.make("proj-host-acted");
    const pr = makePr({
      id: "pr-host-acted",
      number: 243,
      workspaceId: "ws-host-acted",
      state: "open",
    });
    useSapStore.getState().hydratePrs([pr], { environmentId: envId });

    const onActedCalls: Array<readonly unknown[]> = [];
    const onActed = vi.fn((...args: unknown[]) => {
      onActedCalls.push(args);
    });
    const ref = {
      projectId,
      host: "sap-pr.local",
      repository: pr.repository!,
      number: pr.number,
    };

    await using screen = await render(
      <T3SapHostProvider
        availability="enabled"
        environment={{
          environmentId: envId,
          isConnected: true,
          readConnection: () => ({ environmentId: envId, httpBaseUrl: "" }),
          createClient: () => ({
            environmentId: envId,
            request: vi.fn(async (method: string) => {
              if (method === "sap.pr.diff") {
                return { prId: pr.id, prNumber: pr.number, patch: samplePatch };
              }
              if (method === "sap.pr.merge") {
                return { pr: { ...pr, state: "merging" } };
              }
              if (method === "sap.pr.close") {
                return { pr: { ...pr, state: "closed" } };
              }
              return {};
            }) as never,
            getHealth: vi.fn() as never,
            subscribeEvents: () => () => {},
          }),
          hasOperateScope: () => true,
        }}
        environmentId={envId}
      >
        <div className="h-[780px] w-[1240px]">
          <SapPrWorkspaceHost
            decision={{ renderer: "sap-workspace", isSap: true, reason: "reference-host" }}
            environmentId={envId}
            getShortcutContext={() => ({}) as never}
            initialTab="summary"
            onActed={onActed}
            onFallbackToUpstream={() => {}}
            reference={ref}
            resolvedReference={ref}
            shortcutsEnabled={false}
          />
        </div>
      </T3SapHostProvider>,
    );

    // Async merge start must refresh via onActed() with zero args (no optimistic state: "merged").
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-publish-button"]')!);
    await vi.waitFor(() => {
      expect(onActedCalls.length).toBeGreaterThanOrEqual(1);
    });
    expect(onActedCalls[0]).toEqual([]);

    // Synchronous close must keep onActed("close", "done").
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "Закрыть PR" }));
    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-close-confirm-submit"]')!,
    );
    await vi.waitFor(() => {
      expect(onActedCalls.some((args) => args[0] === "close" && args[1] === "done")).toBe(true);
    });
  });
});
