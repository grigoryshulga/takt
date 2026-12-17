import { DiagnosticsSettingsRow, SapSettingsSection } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

const MARKDOWN = [
  "```text",
  "Takt: 0.1.16",
  "Адаптер: 0.8.0",
  "Хост: desktop",
  "OS: linux 6.8.0-45-generic x64",
  "Node: v22.11.0",
  "Sidecar: 1.3.3",
  "Секреты: safeStorage (защищены)",
  "Профили: 2, контуры DEV 2, TEST 1, PRD 1",
  "Последние ошибки (1):",
  "- 2026-12-17T09:10:00Z publish [ERR_TIMEOUT] Превышено время ожидания ответа SAP",
  "Сформировано: 2026-12-17T09:48:00Z",
  "```",
].join("\n");

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function assertUniformBorders(root: HTMLElement): void {
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    const style = getComputedStyle(element);
    expect(Number.parseFloat(style.borderLeftWidth)).toBeLessThanOrEqual(1);
  }
}

function assertNoHorizontalOverflow(root: HTMLElement): void {
  const rootRect = root.getBoundingClientRect();
  for (const button of root.querySelectorAll<HTMLElement>("button")) {
    const rect = button.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(rootRect.left - 0.5);
    expect(rect.right).toBeLessThanOrEqual(rootRect.right + 0.5);
  }
  expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);
}

const LAYOUT_CASES = [
  { theme: "dark", width: 400 },
  { theme: "light", width: 960 },
  { theme: "dark", width: 960 },
] as const;

describe("DiagnosticsSettingsRow (Chromium)", () => {
  it("walks Idle, Expanded, Pending, Copied and Error in narrow light layout", async () => {
    await page.viewport(1280, 900);
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");

    let collectDeferred = createDeferred<{ markdown: string }>();
    const collect = vi.fn(() => collectDeferred.promise);
    const clipboard: string[] = [];
    let refuseClipboard = false;
    const writeClipboard = async (text: string) => {
      if (refuseClipboard) throw new Error("NotAllowedError");
      clipboard.push(text);
    };

    try {
      await using screen = await render(
        <div className="bg-background p-4" style={{ width: 400 }}>
          <SapSettingsSection title="Диагностика">
            <DiagnosticsSettingsRow collect={collect} writeClipboard={writeClipboard} />
          </SapSettingsSection>
        </div>,
        // Standalone settings row renders no router links.
        { router: false },
      );
      const row = screen.container.querySelector<HTMLElement>('[data-slot="sap-diagnostics-row"]')!;
      const toggle = () =>
        [...row.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
          /состав/u.test(button.textContent ?? ""),
        )!;
      const copyButton = () =>
        row.querySelector<HTMLButtonElement>('[data-slot="sap-diagnostics-copy"]')!;

      // Idle: collapsed by default.
      expect(row.dataset.state).toBe("idle");
      expect(toggle().textContent).toContain("Показать состав");
      expect(row.querySelector('[data-slot="sap-diagnostics-preview"]')).toBeNull();
      assertUniformBorders(row);
      assertNoHorizontalOverflow(row);

      // Expanded: preview shows the exact collected markdown.
      await userEvent.click(toggle());
      await vi.waitFor(() => expect(row.dataset.state).toBe("pending"));
      collectDeferred.resolve({ markdown: MARKDOWN });
      await vi.waitFor(() => {
        expect(row.querySelector('[data-slot="sap-diagnostics-preview"]')?.textContent).toBe(
          MARKDOWN,
        );
      });
      expect(toggle().textContent).toContain("Скрыть состав");
      assertUniformBorders(row);
      assertNoHorizontalOverflow(row);

      // Pending: the copy button is busy and locked.
      collectDeferred = createDeferred();
      await userEvent.click(copyButton());
      await vi.waitFor(() => expect(row.dataset.state).toBe("pending"));
      expect(copyButton().textContent).toContain("Собираем…");
      expect(copyButton().disabled).toBe(true);
      expect(collect).toHaveBeenCalledTimes(2);
      assertNoHorizontalOverflow(row);

      // Copied: clipboard text equals the preview.
      collectDeferred.resolve({ markdown: MARKDOWN });
      await vi.waitFor(() => expect(row.dataset.state).toBe("copied"));
      expect(copyButton().textContent).toContain("Скопировано");
      expect(clipboard).toEqual([MARKDOWN]);
      expect(row.querySelector('[data-slot="sap-diagnostics-preview"]')?.textContent).toBe(
        clipboard[0],
      );
      assertNoHorizontalOverflow(row);

      // Error: clipboard refusal, then Повторить recovers.
      refuseClipboard = true;
      collectDeferred = createDeferred();
      collectDeferred.resolve({ markdown: MARKDOWN });
      await userEvent.click(copyButton());
      await vi.waitFor(() => expect(row.dataset.state).toBe("error"));
      const alert = row.querySelector<HTMLElement>('[role="alert"]')!;
      expect(alert.textContent).toContain("Не удалось скопировать диагностику");
      assertUniformBorders(row);
      assertNoHorizontalOverflow(row);
      refuseClipboard = false;
      await userEvent.click(
        [...alert.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent === "Повторить",
        )!,
      );
      await vi.waitFor(() => expect(row.dataset.state).toBe("copied"));

      // Error dismissed with ×.
      refuseClipboard = true;
      await userEvent.click(copyButton());
      await vi.waitFor(() => expect(row.dataset.state).toBe("error"));
      await userEvent.click(
        row.querySelector<HTMLButtonElement>('[data-slot="sap-alert-dismiss"]')!,
      );
      await vi.waitFor(() => expect(row.dataset.state).toBe("idle"));
      expect(row.querySelector('[role="alert"]')).toBeNull();
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    }
  });

  it.each([...LAYOUT_CASES])(
    "keeps uniform borders and zero overflow in $theme theme at width $width",
    async ({ theme, width }) => {
      await page.viewport(1280, 900);
      document.documentElement.dataset.themeId = "takt-classic";
      document.documentElement.classList.toggle("dark", theme === "dark");

      try {
        await using screen = await render(
          <div className="bg-background p-4" style={{ width }}>
            <SapSettingsSection title="Диагностика">
              <DiagnosticsSettingsRow
                collect={async () => ({ markdown: MARKDOWN })}
                writeClipboard={async () => {}}
              />
            </SapSettingsSection>
          </div>,
          // Standalone settings row renders no router links.
          { router: false },
        );
        const row = screen.container.querySelector<HTMLElement>(
          '[data-slot="sap-diagnostics-row"]',
        )!;
        const toggle = [...row.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
          /состав/u.test(button.textContent ?? ""),
        )!;
        assertUniformBorders(row);
        assertNoHorizontalOverflow(row);

        await userEvent.click(toggle);
        await vi.waitFor(() => {
          expect(row.querySelector('[data-slot="sap-diagnostics-preview"]')?.textContent).toBe(
            MARKDOWN,
          );
        });
        assertUniformBorders(row);
        assertNoHorizontalOverflow(row);
      } finally {
        document.documentElement.classList.remove("dark");
        delete document.documentElement.dataset.themeId;
      }
    },
  );
});
