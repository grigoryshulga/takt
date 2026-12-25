import { BugReportingSettingsSection } from "@sap-ade/ui/settings";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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

const VIEWPORT_CASES = [
  { theme: "light", width: 360, height: 844 },
  { theme: "dark", width: 360, height: 844 },
  { theme: "light", width: 380, height: 844 },
  { theme: "dark", width: 380, height: 844 },
  { theme: "light", width: 420, height: 844 },
  { theme: "dark", width: 420, height: 844 },
  { theme: "light", width: 960, height: 844 },
] as const;

describe("BugReportingSettingsSection narrow layout (Chromium)", () => {
  it.each(VIEWPORT_CASES)(
    "renders all mode tabs without horizontal clipping at $width px ($theme)",
    async ({ theme, width, height }) => {
      await page.viewport(width, height);
      document.documentElement.dataset.themeId = "takt-classic";
      document.documentElement.classList.toggle("dark", theme === "dark");

      try {
        await using screen = await render(
          <div className="flex bg-background" style={{ width, height }}>
            <aside className="w-14 shrink-0 border-e" aria-hidden="true" />
            <div className="scrollbar-gutter-both min-w-0 flex-1 overflow-y-auto">
              <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 pt-6 pb-12 sm:px-6">
                <BugReportingSettingsSection
                  config={{
                    mode: "consent",
                    gitlabHost: "gitlab.example.com",
                    gitlabProject: "team/takt",
                  }}
                  onCheckGlab={async () => ({
                    ok: true,
                    status: "ok",
                    username: "dev-user",
                    gitlabHost: "gitlab.example.com",
                  })}
                  onSave={() => {}}
                />
              </div>
            </div>
          </div>,
          { router: false },
        );

        const tabs = screen.container.querySelector<HTMLElement>(
          '[data-slot="bug-reporting-mode-tabs"]',
        )!;
        expect(tabs).not.toBeNull();
        const tabsRect = tabs.getBoundingClientRect();
        const buttons = [...tabs.querySelectorAll<HTMLButtonElement>("button")];
        expect(buttons).toHaveLength(3);

        // No horizontal scroll inside the segmented control track itself.
        expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth + 1);

        for (const button of buttons) {
          const rect = button.getBoundingClientRect();
          expect(rect.left).toBeGreaterThanOrEqual(tabsRect.left - 0.5);
          expect(rect.right).toBeLessThanOrEqual(tabsRect.right + 0.5);
          const label = button.querySelector("span");
          expect(label).not.toBeNull();
          const labelRect = label!.getBoundingClientRect();
          expect(labelRect.right).toBeLessThanOrEqual(rect.right + 0.5);
        }

        // No thick left borders anywhere inside the section.
        const section = screen.container.querySelector<HTMLElement>("#bug-reporting")!;
        for (const el of section.querySelectorAll<HTMLElement>("*")) {
          expect(Number.parseFloat(getComputedStyle(el).borderLeftWidth)).toBeLessThanOrEqual(1);
        }
      } finally {
        document.documentElement.classList.remove("dark");
        delete document.documentElement.dataset.themeId;
      }
    },
  );
});
