import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  applyThemePalette,
  getAppliedThemeSyntax,
  getThemeColorVariable,
} from "../../themePalette";
import { ThemeLibrary } from "./ThemeSettings";

vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("./settingsSearch", () => ({
  useSearchableSetting: () => () => ({}),
}));

describe("ThemeLibrary built-in themes", () => {
  it("lists Takt Classic and applies its light and dark palettes and syntax", async () => {
    const setTheme = vi.fn(() => true);
    const setAppearanceMode = vi.fn(() => true);
    const setThemeHalf = vi.fn(() => true);

    await using _screen = await render(
      <ThemeLibrary
        theme="system"
        setTheme={setTheme}
        appearanceMode="system"
        setAppearanceMode={setAppearanceMode}
        customThemes={[]}
        initialAppearance="light"
        refreshTheme={() => {}}
        isImportOpen={false}
        onImportOpenChange={() => {}}
        themeHalves={null}
        setThemeHalf={setThemeHalf}
      />,
    );

    const taktCard = page.getByRole("button", { name: "Use Takt Classic theme", exact: true });
    await expect.element(taktCard).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Use Takt Classic light mode", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Use Takt Classic dark mode", exact: true }))
      .toBeVisible();
    await taktCard.click();
    expect(setTheme).toHaveBeenCalledWith("takt-classic");

    try {
      applyThemePalette("takt-classic", "light");
      expect(document.documentElement.dataset.themeId).toBe("takt-classic");
      expect(document.documentElement.style.getPropertyValue(getThemeColorVariable("canvas"))).toBe(
        "#ecebe7",
      );
      expect(document.documentElement.style.getPropertyValue(getThemeColorVariable("accent"))).toBe(
        "#ad7600",
      );
      expect(
        document.documentElement.style.getPropertyValue(
          getThemeColorVariable("terminalBackground"),
        ),
      ).toBe("#161614");
      expect(getAppliedThemeSyntax("light")?.keyword?.color).toBe("#214a66");

      applyThemePalette("takt-classic", "dark");
      expect(document.documentElement.dataset.themeId).toBe("takt-classic");
      expect(document.documentElement.style.getPropertyValue(getThemeColorVariable("canvas"))).toBe(
        "#101313",
      );
      expect(document.documentElement.style.getPropertyValue(getThemeColorVariable("accent"))).toBe(
        "#238f83",
      );
      expect(
        document.documentElement.style.getPropertyValue(
          getThemeColorVariable("terminalBackground"),
        ),
      ).toBe("#0b0e0e");
      expect(getAppliedThemeSyntax("dark")?.keyword?.color).toBe("#55bdb1");
    } finally {
      applyThemePalette("system", "light");
    }
  });
});
