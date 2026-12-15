import { SapDiffToolbar, type SapLandscapeEnvironmentsMap } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";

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

const WIDTH_CLASS_BY_PX: Readonly<Record<420 | 480 | 540 | 560 | 600 | 640, string>> = {
  420: "w-[420px]",
  480: "w-[480px]",
  540: "w-[540px]",
  560: "w-[560px]",
  600: "w-[600px]",
  640: "w-[640px]",
};

describe("SapDiffToolbar narrow-width Chromium geometry", () => {
  it.each([
    { width: 420 as const, withNavHistory: false },
    { width: 420 as const, withNavHistory: true },
    { width: 480 as const, withNavHistory: false },
    { width: 480 as const, withNavHistory: true },
    { width: 540 as const, withNavHistory: true },
    { width: 560 as const, withNavHistory: false },
    { width: 560 as const, withNavHistory: true },
    { width: 600 as const, withNavHistory: true },
    { width: 640 as const, withNavHistory: false },
    { width: 640 as const, withNavHistory: true },
  ])(
    "maintains zero overlap and accessible controls at $width px (withNavHistory=$withNavHistory)",
    async ({ width, withNavHistory }) => {
      const onBack = vi.fn();
      const noop = () => {};

      await using screen = await render(
        <TooltipProvider>
          <div className={`${WIDTH_CLASS_BY_PX[width]} bg-background text-foreground`}>
            <SapDiffToolbar
              activeHunk={0}
              activeMatch={0}
              backHistoryLabel="ZCL_PREVIOUS_OBJECT"
              backLabel="Ожидающие"
              busy={false}
              canExpandContext
              canNavigateBack={withNavHistory}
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
              onNavigateBack={withNavHistory ? noop : undefined}
              onNavigateForward={withNavHistory ? noop : undefined}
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
        </TooltipProvider>,
      );

      const subheader = screen.container.querySelector<HTMLElement>("[data-surface-subheader]");
      const identity = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-identity"]',
      );
      const secondary = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-secondary"]',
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
      expect(backButton).not.toBeNull();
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

      expect(backButton!.textContent?.trim()).toBe("");
      expect(backButton!.getAttribute("aria-label")).toBe("Ожидающие");
      expect(isElementVisible(backButton!)).toBe(true);

      await userEvent.click(backButton!);
      expect(onBack).toHaveBeenCalledTimes(1);

      await userEvent.click(overflowTrigger!);
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      await expect
        .element(page.getByRole("menuitemcheckbox", { name: "Дерево файлов (3)" }))
        .toBeVisible();
    },
  );

  it("shows tooltips for icon-only back button and truncated transport badge on hover", async () => {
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
      expect(tooltip?.textContent).toBe("Ожидающие");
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
});
