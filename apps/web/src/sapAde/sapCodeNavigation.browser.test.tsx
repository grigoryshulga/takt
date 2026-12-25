import { createAbaplintClient, type AbaplintVirtualFile } from "@sap-ade/ui/abaplint";
import type { SapApiClient } from "@sap-ade/ui/api-client";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import {
  PIERRE_CODE_NAV_UNSAFE_CSS,
  SapCodeNavigationTooltip,
  SapNavigationHistoryControls,
  useNavigationHistoryShortcuts,
  usePierreCodeNavigation,
} from "@sap-ade/ui/navigation";
import { selectCanNavigateBack, selectCanNavigateForward, useSapStore } from "@sap-ade/ui/store";
import { useEffect, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw } from "../../test/render";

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

const DIFF_LINE = "    lv_net = zcl_discount_rule=>apply( is_hdr = ls_hdr ).";

const HARNESS_FILES: readonly AbaplintVirtualFile[] = [
  {
    filename: "zcl_order_processor.clas.abap",
    content: [
      "CLASS zcl_order_processor DEFINITION PUBLIC CREATE PUBLIC.",
      "  PUBLIC SECTION.",
      "    METHODS execute.",
      "ENDCLASS.",
      "CLASS zcl_order_processor IMPLEMENTATION.",
      "  METHOD execute.",
      DIFF_LINE,
      "  ENDMETHOD.",
      "ENDCLASS.",
    ].join("\n"),
    objectType: "CLAS",
    objectName: "ZCL_ORDER_PROCESSOR",
  },
];

const HARNESS_FILE_LINES = HARNESS_FILES[0]!.content.split("\n");

function ShadowDiffHarness(props: {
  readonly apiClient: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly inDiff: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [abaplintClient] = useState(() => createAbaplintClient({ useInlineEngine: true }));

  const resolveFileForNode = () => ({
    filename: "zcl_order_processor.clas.abap",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_PROCESSOR",
    lines: HARNESS_FILE_LINES,
  });

  const codeNav = usePierreCodeNavigation({
    enabled: true,
    workspaceId: "ws-nav-browser",
    apiClient: props.apiClient,
    nav: props.nav,
    abaplintClient,
    files: HARNESS_FILES,
    inDiff: props.inDiff,
    originEntry: {
      kind: props.inDiff ? "diff" : "source",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      label: "ZCL_ORDER_PROCESSOR",
    },
    containerRef,
    resolveFileForNode,
  });

  const { attachShadowRoot } = codeNav;

  // Mount a real ShadowRoot mirroring @pierre/diffs `<diffs-container>` DOM structure.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${PIERRE_CODE_NAV_UNSAFE_CSS}</style>
      <div data-code style="font-family: monospace; font-size: 13px; line-height: 20px; padding: 8px;">
        <div data-line="7" data-line-type="change-addition">
          <span data-column-content>${DIFF_LINE}</span>
        </div>
      </div>
    `;
    attachShadowRoot(host);
  }, [attachShadowRoot]);

  useEffect(() => () => abaplintClient.dispose(), [abaplintClient]);

  const canBack = useSapStore((state) => selectCanNavigateBack(state, "ws-nav-browser"));
  const canForward = useSapStore((state) => selectCanNavigateForward(state, "ws-nav-browser"));
  const [activeLabel, setActiveLabel] = useState("DIFF:ZCL_ORDER_PROCESSOR");

  const handleBack = () => {
    const entry = useSapStore.getState().navigateHistoryBack("ws-nav-browser");
    if (entry) setActiveLabel(`${entry.kind.toUpperCase()}:${entry.label}`);
  };

  const handleForward = () => {
    const entry = useSapStore.getState().navigateHistoryForward("ws-nav-browser");
    if (entry) setActiveLabel(`${entry.kind.toUpperCase()}:${entry.label}`);
  };

  useNavigationHistoryShortcuts({
    enabled: true,
    canBack,
    canForward,
    onBack: handleBack,
    onForward: handleForward,
  });

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <SapNavigationHistoryControls
          canBack={canBack}
          canForward={canForward}
          onBack={handleBack}
          onForward={handleForward}
          showShortcutHint
        />
        <span data-testid="active-label">{activeLabel}</span>
        <input aria-label="Search input" data-testid="shortcut-guard-input" type="text" />
      </div>
      <div data-testid="diff-surface" ref={containerRef} tabIndex={0}>
        <section id="sap-diff-file-0">
          <div data-testid="shadow-host" ref={hostRef} />
        </section>
      </div>
      <SapCodeNavigationTooltip
        anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
        preview={codeNav.hoverTarget?.preview ?? null}
      />
    </div>
  );
}

describe("Hybrid Go to Definition & Back/Forward browser behavior", () => {
  it("highlights hovered token on Cmd/Ctrl+Hover, opens inspector via Cmd+Click and F12 while keeping Diff open, and navigates Back/Forward via buttons and Alt+Left/Right", async () => {
    useSapStore.setState({ activeWorkspaceId: "ws-nav-browser", byWorkspaceId: {} });

    const openInspector = vi.fn();
    const request = vi.fn(async (method: string) => {
      if (method === "sap.navigation.resolve") {
        return {
          found: true,
          source: "definition",
          env: "DEV",
          system: "DEV",
          client: "100",
          targetType: "CLASS",
          targetName: "ZCL_DISCOUNT_RULE",
          method: "APPLY",
          line: 14,
        };
      }
      return {
        env: "DEV",
        system: "DEV",
        client: "100",
        items: [],
      };
    });

    const apiClient: SapApiClient = {
      environmentId: "browser-test",
      request: request as unknown as SapApiClient["request"],
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
    };

    const noop = vi.fn();
    const nav: SapLaneNavigation = {
      openDiff: noop,
      openInspector,
      openTable: noop,
      openHistory: noop,
      openObjectDefinition: noop,
      openWorktreeTab: noop,
      openOperations: noop,
      openRepository: noop,
      openLocalFile: noop,
      openSettings: noop,
      insertChatReference: noop,
      requestMaximize: noop,
      refreshShellMetrics: () => Promise.resolve(),
      recordNavigationEntry(entry) {
        useSapStore.getState().pushNavigationHistory("ws-nav-browser", entry);
      },
    };

    await using screen = await render(<ShadowDiffHarness apiClient={apiClient} inDiff nav={nav} />);

    const host = screen.getByTestId("shadow-host").element() as HTMLElement;
    const shadow = host.shadowRoot!;
    const contentSpan = shadow.querySelector("[data-column-content]") as HTMLElement;
    const textNode = contentSpan.firstChild as Text;

    // Compute exact client coordinates of `zcl_discount_rule=>apply` inside the ShadowRoot.
    const tokenStart = DIFF_LINE.indexOf("zcl_discount_rule=>apply");
    const range = document.createRange();
    range.setStart(textNode, tokenStart + 4);
    range.setEnd(textNode, tokenStart + 6);
    const tokenRect = range.getBoundingClientRect();
    const clientX = tokenRect.left + tokenRect.width / 2;
    const clientY = tokenRect.top + tokenRect.height / 2;

    // 1. Ctrl+Hover highlights token and shows tooltip with Diff caption.
    contentSpan.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        composed: true,
        ctrlKey: true,
        clientX,
        clientY,
      }),
    );

    await expect.element(screen.getByRole("tooltip")).toBeVisible();
    const tooltipText = screen.getByRole("tooltip").element().textContent ?? "";
    expect(tooltipText).toContain("CLAS");
    expect(tooltipText).toContain("ZCL_DISCOUNT_RULE=>APPLY");
    expect(tooltipText).toContain("Opens in side pane, keeps diff · ⌘Click / F12");
    expect(document.querySelector('[data-slot="sap-code-nav-token-pill"]')).not.toBeNull();

    // 2. Ctrl+Click triggers Go to Definition -> opens inspector while Diff surface remains mounted.
    contentSpan.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        composed: true,
        cancelable: true,
        ctrlKey: true,
        clientX,
        clientY,
      }),
    );

    await vi.waitFor(
      () => {
        expect(openInspector).toHaveBeenCalledTimes(1);
      },
      { timeout: 10_000 },
    );
    expect(openInspector).toHaveBeenCalledWith(
      expect.objectContaining({
        viewKind: "class",
        objectType: "CLAS",
        objectName: "ZCL_DISCOUNT_RULE",
        initialMethod: "APPLY",
        highlightLine: 14,
      }),
    );
    // Diff surface stays alive and visible!
    await expect.element(screen.getByTestId("diff-surface")).toBeVisible();

    // 3. F12 triggers Go to Definition on the last hovered token.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F12", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(
      () => {
        expect(openInspector).toHaveBeenCalledTimes(2);
      },
      { timeout: 5_000 },
    );

    // 4. Back / Forward buttons and Alt+← / Alt+→ work, and input ignores Alt+←.
    const backBtn = document.querySelector(
      '[data-slot="sap-nav-history-back"]',
    ) as HTMLButtonElement;
    const forwardBtn = document.querySelector(
      '[data-slot="sap-nav-history-forward"]',
    ) as HTMLButtonElement;
    expect(backBtn.disabled).toBe(false);
    expect(forwardBtn.disabled).toBe(true);

    // Focusing input suppresses Alt+ArrowLeft shortcut.
    const inputEl = screen.getByTestId("shortcut-guard-input").element() as HTMLInputElement;
    inputEl.focus();
    inputEl.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(screen.getByTestId("active-label").element().textContent).toBe(
      "DIFF:ZCL_ORDER_PROCESSOR",
    );

    // Clicking Back button steps back to diff entry and enables Forward button.
    inputEl.blur();
    await userEvent.click(backBtn);
    await vi.waitFor(() => {
      expect(forwardBtn.disabled).toBe(false);
    });
    expect(screen.getByTestId("active-label").element().textContent).toBe(
      "DIFF:ZCL_ORDER_PROCESSOR",
    );

    // Alt+ArrowRight steps forward to ZCL_DISCOUNT_RULE=>APPLY.
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() => {
      expect(screen.getByTestId("active-label").element().textContent).toBe(
        "VIEW:ZCL_DISCOUNT_RULE=>APPLY",
      );
    });
  });
});
