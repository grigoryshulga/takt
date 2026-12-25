import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { SapDiffToolbar } from "@sap-ade/ui/diff";
import type { DiffSnapshotPayload } from "@sap-ade/ui/models";
import { SapRightPanel } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import type { SapLandscapeEnvironmentsMap } from "@sap-ade/ui/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw, stubGlobal } from "../../test/render";

import { TooltipProvider } from "../components/ui/tooltip";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(<T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

const compareEnvironments: SapLandscapeEnvironmentsMap = {
  DEV: {
    env: "DEV",
    system: "S4D",
    client: "100",
    baseUrl: "https://sap-dev.local",
    enabled: true,
    accessMode: "read-write",
    writable: true,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
  },
  TEST: {
    env: "TEST",
    system: "S4T",
    client: "200",
    baseUrl: "https://sap-test.local",
    enabled: true,
    accessMode: "read-only",
    writable: false,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
  },
  PRD: {
    env: "PRD",
    system: "S4P",
    client: "300",
    baseUrl: "https://sap-prd.local",
    enabled: true,
    accessMode: "restricted",
    writable: false,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: false, readSource: false },
  },
};

function isElementVisible(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function assertHorizontalRowNonOverlapping(
  elements: readonly HTMLElement[],
  bounds: DOMRect,
  label: string,
) {
  const epsilon = 0.5;
  const visible = elements.filter(isElementVisible);
  expect(visible.length, `${label} should have visible elements`).toBeGreaterThan(0);

  for (let i = 0; i < visible.length; i += 1) {
    const current = visible[i]!;
    const rect = current.getBoundingClientRect();
    expect(rect.left, `${label}[${i}] left inside bounds`).toBeGreaterThanOrEqual(
      bounds.left - epsilon,
    );
    expect(rect.right, `${label}[${i}] right inside bounds`).toBeLessThanOrEqual(
      bounds.right + epsilon,
    );
    if (i > 0) {
      const prevRect = visible[i - 1]!.getBoundingClientRect();
      expect(prevRect.right, `${label}[${i - 1}] does not overlap [${i}]`).toBeLessThanOrEqual(
        rect.left + epsilon,
      );
    }
  }
}

const WIDTH_CLASS_BY_PX: Readonly<Record<360 | 420 | 480 | 540 | 560 | 600 | 640, string>> = {
  360: "w-[360px]",
  420: "w-[420px]",
  480: "w-[480px]",
  540: "w-[540px]",
  560: "w-[560px]",
  600: "w-[600px]",
  640: "w-[640px]",
};

describe("SapDiffToolbar narrow-width Chromium geometry", () => {
  it("maintains zero overlap and mutually exclusive nav controls at 360px, 420px, and 640px in a single mount", async () => {
    const onBack = vi.fn();
    const onNavigateBack = vi.fn();
    const onNavigateForward = vi.fn();
    const noop = () => {};

    const cases = [
      { width: 360 as const, mode: "history" as const },
      { width: 420 as const, mode: "empty-history" as const },
      { width: 640 as const, mode: "standalone" as const },
    ];

    const renderToolbar = (
      width: 360 | 420 | 640,
      mode: "history" | "empty-history" | "standalone",
    ) => {
      const hasHistory = mode === "history" || mode === "empty-history";
      return (
        <TooltipProvider>
          <div className={`${WIDTH_CLASS_BY_PX[width]} bg-background text-foreground`}>
            <SapDiffToolbar
              activeHunk={0}
              activeMatch={0}
              backHistoryLabel="Сводка"
              backLabel="Ожидающие"
              busy={false}
              canExpandContext
              canNavigateBack={mode === "history"}
              canNavigateForward={false}
              canOpenSource
              canRefresh
              canToggleSidebar
              compareBase="GIT"
              compareEnvironments={compareEnvironments}
              environmentTone="dev"
              expandContext={false}
              fileCount={3}
              findOpen={false}
              hunkCount={9}
              layout="unified"
              lineNumbers
              matchCount={0}
              onBack={onBack}
              onCompareBaseChange={noop}
              onExpandContextChange={noop}
              onExportPatch={noop}
              onFindOpenChange={noop}
              onLayoutChange={noop}
              onLineNumbersChange={noop}
              onNavigateBack={hasHistory ? onNavigateBack : undefined}
              onNavigateForward={hasHistory ? onNavigateForward : undefined}
              onNextHunk={noop}
              onOpenSource={noop}
              onPreviousHunk={noop}
              onQueryChange={noop}
              onRefresh={noop}
              onSidebarOpenChange={noop}
              onWrapChange={noop}
              query=""
              sidebarOpen={false}
              title="CLAS ZCL_VERY_LONG_ORDER_PRICING_ENGINE_WITH_DISCOUNT_RULES"
              totalAdded={30}
              totalDeleted={22}
              transport="S4DK900142"
              wrap={false}
            />
          </div>
        </TooltipProvider>
      );
    };

    await using screen = await render(renderToolbar(360, "history"));

    for (const { width, mode } of cases) {
      await screen.rerender(renderToolbar(width, mode));
      const subheader = screen.container.querySelector<HTMLElement>("[data-surface-subheader]");
      const identity = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-identity"]',
      );
      const secondary = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-secondary"]',
      );
      const historyControls = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-nav-history-controls"]',
      );
      const historyBackButton = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-nav-history-back"]',
      );
      const backButton = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-diff-toolbar-back"]',
      );
      const overflowTrigger = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-diff-toolbar-overflow-trigger"]',
      );

      expect(subheader).not.toBeNull();
      expect(identity).not.toBeNull();
      expect(secondary).not.toBeNull();
      expect(overflowTrigger).not.toBeNull();

      const toolbarRect = subheader!.getBoundingClientRect();
      const identityRect = identity!.getBoundingClientRect();
      const secondaryRect = secondary!.getBoundingClientRect();
      const overflowRect = overflowTrigger!.getBoundingClientRect();

      expect(toolbarRect.width).toBeCloseTo(width, 1);
      expect(identityRect.right).toBeLessThanOrEqual(secondaryRect.left + 0.5);
      expect(secondaryRect.right).toBeLessThanOrEqual(toolbarRect.right + 0.5);
      expect(isElementVisible(overflowTrigger!)).toBe(true);
      expect(overflowRect.right).toBeLessThanOrEqual(toolbarRect.right + 0.5);

      const identityChildren = Array.from(identity!.children).filter(
        (node): node is HTMLElement => node instanceof HTMLElement,
      );
      assertHorizontalRowNonOverlapping(identityChildren, identityRect, `identity@${width}`);

      const secondaryChildren = Array.from(secondary!.children).filter(
        (node): node is HTMLElement => node instanceof HTMLElement,
      );
      assertHorizontalRowNonOverlapping(secondaryChildren, secondaryRect, `secondary@${width}`);

      const tools = secondary!.querySelector<HTMLElement>('[data-slot="sap-diff-toolbar-tools"]');
      expect(tools).not.toBeNull();
      const toolChildren = Array.from(tools!.children).filter(
        (node): node is HTMLElement => node instanceof HTMLElement,
      );
      assertHorizontalRowNonOverlapping(
        toolChildren,
        tools!.getBoundingClientRect(),
        `tools@${width}`,
      );

      if (mode === "history") {
        expect(historyControls).not.toBeNull();
        expect(historyBackButton).not.toBeNull();
        expect(backButton).toBeNull();
        expect(isElementVisible(historyBackButton!)).toBe(true);
        await userEvent.click(historyBackButton!);
        expect(onNavigateBack).toHaveBeenCalledTimes(1);
        expect(onBack).not.toHaveBeenCalled();
      } else if (mode === "empty-history") {
        expect(historyControls).toBeNull();
        expect(backButton).toBeNull();
      } else {
        expect(historyControls).toBeNull();
        expect(backButton).not.toBeNull();
        expect(backButton!.textContent?.trim()).toBe("");
        expect(backButton!.getAttribute("aria-label")).toBe("Назад: Ожидающие");
        expect(isElementVisible(backButton!)).toBe(true);
        await userEvent.click(backButton!);
        expect(onBack).toHaveBeenCalledTimes(1);
      }
    }

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-diff-toolbar-overflow-trigger"]',
      )!,
    );
    await expect.element(page.getByRole("menu")).toBeVisible();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Дерево файлов (3)" }))
      .toBeVisible();
  });

  it("shows tooltips for standalone back button and truncated transport badge on hover", async () => {
    await using screen = await render(
      <TooltipProvider>
        <div className="w-[480px] bg-background text-foreground">
          <SapDiffToolbar
            activeHunk={0}
            backLabel="Ожидающие"
            busy={false}
            canExpandContext={false}
            canOpenSource={false}
            canRefresh={false}
            canToggleSidebar
            compareBase="GIT"
            compareEnvironments={compareEnvironments}
            environmentTone="dev"
            expandContext={false}
            fileCount={3}
            findOpen={false}
            hunkCount={9}
            layout="unified"
            lineNumbers
            matchCount={0}
            onBack={() => {}}
            onCompareBaseChange={() => {}}
            onExpandContextChange={() => {}}
            onExportPatch={() => {}}
            onFindOpenChange={() => {}}
            onLayoutChange={() => {}}
            onLineNumbersChange={() => {}}
            onNextHunk={() => {}}
            onOpenSource={() => {}}
            onPreviousHunk={() => {}}
            onQueryChange={() => {}}
            onRefresh={() => {}}
            onSidebarOpenChange={() => {}}
            onWrapChange={() => {}}
            query=""
            sidebarOpen={false}
            title="CLAS ZCL_VERY_LONG_ORDER_PRICING_ENGINE"
            totalAdded={30}
            totalDeleted={22}
            transport="S4DK900142"
            wrap={false}
          />
        </div>
      </TooltipProvider>,
    );

    const backButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-diff-toolbar-back"]',
    )!;
    await userEvent.hover(backButton);
    await vi.waitFor(() => {
      const tooltip = document.querySelector<HTMLElement>('[data-slot="sap-tooltip"][data-open]');
      expect(tooltip).not.toBeNull();
      expect(tooltip?.textContent).toBe("Назад: Ожидающие");
    });

    const transportPill = screen.container.querySelector<HTMLElement>(
      '[data-slot="sap-diff-toolbar-transport"]',
    )!;
    expect(isElementVisible(transportPill)).toBe(true);
    await userEvent.hover(transportPill);
    await vi.waitFor(() => {
      const tooltips = Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="sap-tooltip"][data-open]'),
      );
      expect(tooltips.some((tip) => tip.textContent === "S4DK900142")).toBe(true);
    });
  });

  it("navigates Summary -> Diff -> Back (Summary) -> Alt+ArrowRight (Diff) and handles Escape in SapRightPanel", async () => {
    const workspaceId = "ws-issue80-diff-nav";
    useSapStore.getState().disposeWorkspace(workspaceId);

    class SilentWebSocket {
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      close() {}
    }

    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const prefix = "http://sap-issue80.test/api/sap-ade/rpc/";
      const method = url.startsWith(prefix)
        ? decodeURIComponent(url.slice(prefix.length).split("?")[0] ?? "")
        : "";
      let data: unknown = {};
      if (method === "sap.context") {
        data = {
          workspace: {
            workspaceId,
            profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
            transports: ["DEVK900123"],
          },
          attachable: null,
          canOperate: true,
        };
      } else if (method === "sap.bridge.status") {
        data = { modules: [] };
      } else if (method === "sap.pr.list") {
        data = { prs: [] };
      } else if (method === "sap.local.list") {
        data = {
          files: [],
          offset: 0,
          pageSize: 50,
          total: 0,
          hasUncommitted: false,
          uncommittedCount: 0,
          enabled: true,
          attempts: {},
          classes: {},
          sourceAttempts: {},
          sources: {},
        };
      } else if (method === "sap.workspacePackages") {
        data = {
          total: 0,
          incomplete: false,
          hierarchyIncomplete: false,
          pageSize: 50,
          groupOffset: 0,
          groupTotal: 0,
          groups: [],
          contents: null,
          version: 1,
          generation: 1,
          failures: [],
          stale: [],
          summaries: [],
        };
      } else if (method === "sap.local.objectChanges") {
        data = { objects: {}, uncommittedCount: 0 };
      } else if (method === "sap.collisions") {
        data = { collisions: [], scannedWorktrees: 1 };
      } else if (method === "sap.operations.list" || method === "sap.operations.recovery.list") {
        data = [];
      }
      return new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const connection: SapConnectionConfig = {
      httpBaseUrl: "http://sap-issue80.test",
      environmentId: "env-issue80",
    };

    const patch = [
      "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
      "--- a/zcl_order.clas.abap",
      "+++ b/zcl_order.clas.abap",
      "@@ -1,2 +1,2 @@",
      "-DATA lv_x TYPE i VALUE 1.",
      "+DATA lv_x TYPE i VALUE 2.",
      " RETURN.",
      "",
    ].join("\n");
    const header = {
      version: 1 as const,
      title: "CLAS ZCL_ORDER",
      target: { type: "CLAS", name: "ZCL_ORDER" },
      files: [
        {
          path: "zcl_order.clas.abap",
          object: { type: "CLAS", name: "ZCL_ORDER" },
          added: 1,
          deleted: 1,
          status: "modified" as const,
        },
      ],
      warnings: [],
      workspaceId,
    };
    const diffPayload: DiffSnapshotPayload = {
      ...header,
      rawText: `${JSON.stringify(header, null, 2)}\n\n${patch}`,
      contentDigest: "issue80-digest-1",
    };

    await using screen = await render(
      <TooltipProvider>
        <div className="h-[520px] w-[420px] bg-background text-foreground">
          <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
        </div>
      </TooltipProvider>,
    );

    try {
      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });

      // 1. Navigate to Сводка with filter, then open Diff.
      useSapStore
        .getState()
        .navigateWorktreeTab(workspaceId, "objects", "ZCL_ORDER", { onlyChanged: true });
      useSapStore.getState().openDiff(workspaceId, diffPayload);

      await vi.waitFor(() => {
        const toolbar = screen.container.querySelector('[data-slot="sap-diff-toolbar"]');
        expect(toolbar).not.toBeNull();
      });

      // Only [ ← | → ] is rendered; no duplicate sap-diff-toolbar-back.
      expect(screen.container.querySelector('[data-slot="sap-diff-toolbar-back"]')).toBeNull();
      const backBtn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-nav-history-back"]',
      );
      const forwardBtn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-nav-history-forward"]',
      );
      expect(backBtn).not.toBeNull();
      expect(backBtn!.disabled).toBe(false);
      expect(backBtn!.getAttribute("aria-label")).toBe("Назад: Объекты (Alt+←)");
      expect(forwardBtn?.disabled).toBe(true);

      // 2. Click ← → returns to Сводка with filter restored and Forward active.
      await userEvent.click(backBtn!);
      await vi.waitFor(() => {
        const slice = useSapStore.getState().byWorkspaceId[workspaceId];
        expect(slice?.activeSurface).toBe("worktree");
        expect(slice?.worktreeTab).toBe("objects");
        expect(slice?.worktreeObjectFilter).toBe("ZCL_ORDER");
        expect(slice?.worktreeOnlyChanged).toBe(true);
      });

      // 3. Alt+ArrowRight → returns to Diff.
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }),
      );
      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
        expect(screen.container.querySelector('[data-slot="sap-diff-toolbar"]')).not.toBeNull();
      });

      // 4. Open find bar via overflow menu, press Escape → closes find bar, stays in Diff.
      const overflowTrigger = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-diff-toolbar-overflow-trigger"]',
      )!;
      await userEvent.click(overflowTrigger);
      await userEvent.click(page.getByRole("menuitem", { name: /Найти в сравнении/u }));
      const findInput = await vi.waitFor(() => {
        const el = screen.container.querySelector<HTMLInputElement>("#sap-diff-find");
        expect(el).not.toBeNull();
        return el!;
      });
      findInput.focus();
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => {
        expect(screen.container.querySelector("#sap-diff-find")).toBeNull();
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
      });

      // 5. Press Escape on Diff workspace with find closed → moves navigationHistory back to Сводка, enabling Forward.
      const diffFocusRoot = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar"]',
      )?.parentElement;
      expect(diffFocusRoot).not.toBeNull();
      diffFocusRoot!.focus();
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => {
        const slice = useSapStore.getState().byWorkspaceId[workspaceId];
        expect(slice?.activeSurface).toBe("worktree");
        expect(slice?.worktreeTab).toBe("objects");
        expect(slice?.navigationHistory.index).toBe(0);
      });
    } finally {
      useSapStore.getState().disposeWorkspace(workspaceId);
    }
  });

  it.each([
    { theme: "light" as const, width: 360 as const },
    { theme: "dark" as const, width: 360 as const },
    { theme: "light" as const, width: 420 as const },
    { theme: "dark" as const, width: 420 as const },
  ])(
    "renders cleanly in $theme theme at $width px with single history control",
    async ({ theme, width }) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      try {
        const noop = () => {};
        await using screen = await render(
          <TooltipProvider>
            <div className={`${WIDTH_CLASS_BY_PX[width]} bg-background p-2 text-foreground`}>
              <SapDiffToolbar
                activeHunk={0}
                backHistoryLabel="Сводка"
                backLabel="Ожидающие"
                busy={false}
                canExpandContext
                canNavigateBack
                canNavigateForward={false}
                canOpenSource
                canRefresh
                canToggleSidebar
                compareBase="GIT"
                compareEnvironments={compareEnvironments}
                environmentTone="dev"
                expandContext={false}
                fileCount={3}
                findOpen={false}
                hunkCount={4}
                layout="unified"
                lineNumbers
                matchCount={0}
                onBack={noop}
                onCompareBaseChange={noop}
                onExpandContextChange={noop}
                onExportPatch={noop}
                onFindOpenChange={noop}
                onLayoutChange={noop}
                onLineNumbersChange={noop}
                onNavigateBack={noop}
                onNavigateForward={noop}
                onNextHunk={noop}
                onOpenSource={noop}
                onPreviousHunk={noop}
                onQueryChange={noop}
                onRefresh={noop}
                onSidebarOpenChange={noop}
                onWrapChange={noop}
                query=""
                sidebarOpen={false}
                title="CLAS ZCL_ORDER_PROCESSOR"
                totalAdded={12}
                totalDeleted={4}
                transport="DEVK900123"
                wrap={false}
              />
            </div>
          </TooltipProvider>,
        );

        const subheader = screen.container.querySelector<HTMLElement>("[data-surface-subheader]")!;
        const identity = screen.container.querySelector<HTMLElement>(
          '[data-slot="sap-diff-toolbar-identity"]',
        )!;
        const secondary = screen.container.querySelector<HTMLElement>(
          '[data-slot="sap-diff-toolbar-secondary"]',
        )!;
        expect(
          screen.container.querySelector('[data-slot="sap-nav-history-controls"]'),
        ).not.toBeNull();
        expect(screen.container.querySelector('[data-slot="sap-diff-toolbar-back"]')).toBeNull();
        expect(identity.getBoundingClientRect().right).toBeLessThanOrEqual(
          secondary.getBoundingClientRect().left + 0.5,
        );
        expect(secondary.getBoundingClientRect().right).toBeLessThanOrEqual(
          subheader.getBoundingClientRect().right + 0.5,
        );
      } finally {
        document.documentElement.classList.remove("dark");
      }
    },
  );
});
