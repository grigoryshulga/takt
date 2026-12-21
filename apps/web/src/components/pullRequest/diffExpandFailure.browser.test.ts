import { CodeView, DEFAULT_THEMES, parsePatchFiles, preloadHighlighter } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";

import { createDiffExpandFailureTracker, DIFF_EXPAND_FAILED_CSS } from "./diffExpandFailure";

const OLD_LINES = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
const NEW_LINES = OLD_LINES.with(0, "changed 1").with(39, "changed 40");
const PATCH = `diff --git a/src/zcl_demo.clas.abap b/src/zcl_demo.clas.abap
--- a/src/zcl_demo.clas.abap
+++ b/src/zcl_demo.clas.abap
@@ -1,4 +1,4 @@
-line 1
+changed 1
 line 2
 line 3
 line 4
@@ -37,4 +37,4 @@
 line 37
 line 38
 line 39
-line 40
+changed 40
`;

const CHUNKED_PATCH = `diff --git a/src/zcl_big.clas.abap b/src/zcl_big.clas.abap
--- a/src/zcl_big.clas.abap
+++ b/src/zcl_big.clas.abap
@@ -1,2 +1,2 @@
-line 1
+changed 1
 line 2
@@ -140,2 +140,2 @@
 line 140
-line 141
+changed 141
`;

function parsePartialDiff(patch = PATCH, prefix = "sap-expand-test") {
  return parsePatchFiles(patch, { cacheKeyPrefix: prefix })[0]!.files[0]!;
}

it("expands all unmodified lines in order when source contents are available", async () => {
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
  const root = document.createElement("div");
  root.style.cssText = "width: 800px; height: 600px; overflow: auto;";
  document.body.append(root);
  const tracker = createDiffExpandFailureTracker();
  const onFailure = vi.fn();
  const view = new CodeView<undefined>({
    diffStyle: "unified",
    unsafeCSS: DIFF_EXPAND_FAILED_CSS,
    loadDiffFiles: tracker.wrapLoader(
      "pr-1:all",
      async () => ({
        oldFile: { name: "src/zcl_demo.clas.abap", contents: `${OLD_LINES.join("\n")}\n` },
        newFile: { name: "src/zcl_demo.clas.abap", contents: `${NEW_LINES.join("\n")}\n` },
      }),
      { fallbackMessage: "Could not load this file.", onFailure },
    ),
    onPostRender: (fileContainer, instance, phase) => {
      tracker.apply(
        fileContainer,
        "fileDiff" in instance ? instance.fileDiff : null,
        "pr-1:all",
        phase,
      );
    },
  });
  using _view = {
    [Symbol.dispose]: () => {
      view.cleanUp();
      root.remove();
    },
  };
  view.setup(root);
  const shadowRoot = () => root.querySelector("diffs-container")?.shadowRoot;
  const lineTexts = () =>
    Array.from(shadowRoot()?.querySelectorAll("[data-line]") ?? [], (line) =>
      (line.textContent ?? "").trim(),
    );

  view.setItems([{ id: "demo", type: "diff", fileDiff: parsePartialDiff(), version: 1 }]);
  await vi.waitFor(() => expect(shadowRoot()?.querySelector("[data-expand-button]")).toBeTruthy());

  shadowRoot()!.querySelector<HTMLElement>("[data-expand-button]")!.click();

  await vi.waitFor(() => {
    const texts = lineTexts();
    expect(texts).toContain("line 5");
    expect(texts).toContain("line 20");
    expect(texts).toContain("line 36");
    expect(texts.indexOf("line 5")).toBeLessThan(texts.indexOf("line 20"));
    expect(texts.indexOf("line 20")).toBeLessThan(texts.indexOf("line 36"));
  });
  expect(onFailure).not.toHaveBeenCalled();
  expect(root.querySelector("diffs-container")?.hasAttribute("data-expand-failed")).toBe(false);
});

it.each([
  { diffStyle: "unified" as const, overflow: "scroll" as const },
  { diffStyle: "split" as const, overflow: "scroll" as const },
  { diffStyle: "split" as const, overflow: "wrap" as const },
])(
  "renders one readable failure note in gutter only and hides arrows ($diffStyle / $overflow)",
  async ({ diffStyle, overflow }) => {
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
    const root = document.createElement("div");
    root.style.cssText = "width: 800px; height: 600px; overflow: auto;";
    document.body.append(root);
    const tracker = createDiffExpandFailureTracker();
    const onFailure = vi.fn();
    const loadSpy = vi.fn(async () => {
      throw new Error("Исходный файл изменился с момента загрузки diff.");
    });
    const fileDiff = parsePartialDiff(CHUNKED_PATCH, `sap-expand-${diffStyle}-${overflow}`);
    const wrappedLoader = tracker.wrapLoader("pr-1:all", loadSpy, {
      fallbackMessage: "Could not load this file.",
      onFailure,
    });
    const view = new CodeView<undefined>({
      diffStyle,
      overflow,
      unsafeCSS: DIFF_EXPAND_FAILED_CSS,
      loadDiffFiles: wrappedLoader,
      onPostRender: (fileContainer, instance, phase) => {
        tracker.apply(
          fileContainer,
          "fileDiff" in instance ? instance.fileDiff : null,
          "pr-1:all",
          phase,
        );
      },
    });
    using _view = {
      [Symbol.dispose]: () => {
        view.cleanUp();
        root.remove();
      },
    };
    view.setup(root);
    const host = () => root.querySelector("diffs-container");
    const shadowRoot = () => host()?.shadowRoot;

    view.setItems([{ id: "demo", type: "diff", fileDiff, version: 1 }]);
    await vi.waitFor(() =>
      expect(shadowRoot()?.querySelector("[data-expand-button]")).toBeTruthy(),
    );

    shadowRoot()!.querySelector<HTMLElement>("[data-expand-button]")!.click();

    await vi.waitFor(() => {
      expect(onFailure).toHaveBeenCalledWith("Исходный файл изменился с момента загрузки diff.");
      expect(host()?.hasAttribute("data-expand-failed")).toBe(true);
      const notes = Array.from(
        shadowRoot()?.querySelectorAll<HTMLElement>("[data-expand-failure-note]") ?? [],
      );
      expect(notes.length).toBeGreaterThan(0);
      for (const note of notes) {
        expect(note.closest("[data-additions]")).toBeNull();
        expect(note.closest("[data-content]")).toBeNull();
        expect(note.textContent).toBe("Исходный файл изменился с момента загрузки diff.");
        expect(note.getAttribute("title")).toBe("Исходный файл изменился с момента загрузки diff.");
        expect(getComputedStyle(note).pointerEvents).toBe("auto");
        expect(note.parentElement?.hasAttribute("data-separator-content")).toBe(true);
        expect(note.parentElement!.getBoundingClientRect().width).toBeGreaterThan(150);
      }
      for (const dupWrapper of shadowRoot()?.querySelectorAll<HTMLElement>(
        "[data-content] [data-separator-wrapper]",
      ) ?? []) {
        if (dupWrapper.closest("[data-additions]") === null) {
          expect(getComputedStyle(dupWrapper).display).toBe("none");
        }
      }
      for (const addContent of shadowRoot()?.querySelectorAll<HTMLElement>(
        "[data-additions] [data-separator-content]",
      ) ?? []) {
        const wrapper = addContent.closest<HTMLElement>("[data-separator-wrapper]");
        const hidden =
          getComputedStyle(addContent).display === "none" ||
          (wrapper !== null && getComputedStyle(wrapper).display === "none");
        expect(hidden).toBe(true);
      }
      const buttons = shadowRoot()?.querySelectorAll<HTMLElement>("[data-expand-button]") ?? [];
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        expect(getComputedStyle(button).display).toBe("none");
      }
    });

    await expect(wrappedLoader(fileDiff)).rejects.toThrow(
      "Исходный файл изменился с момента загрузки diff.",
    );
    expect(loadSpy).toHaveBeenCalledTimes(1);

    tracker.clear();
    expect(host()?.hasAttribute("data-expand-failed")).toBe(false);
    expect(shadowRoot()?.querySelector("[data-expand-failure-note]")).toBeNull();
    const buttonAfterClear = shadowRoot()?.querySelector<HTMLElement>("[data-expand-button]");
    expect(getComputedStyle(buttonAfterClear!).display).not.toBe("none");
  },
);

it("detaches on unmount and ignores stale rejections after clear()", async () => {
  const tracker = createDiffExpandFailureTracker();
  const onFailure = vi.fn();
  const fileDiff = parsePartialDiff(PATCH, "sap-expand-race");
  const container = document.createElement("div");
  const shadow = container.attachShadow({ mode: "open" });
  shadow.innerHTML =
    '<div data-separator="line-info" data-expand-index="0"><div data-separator-wrapper><div data-separator-content><span data-unmodified-lines>30 unmodified lines</span></div></div></div>';
  document.body.append(container);
  using _cleanup = { [Symbol.dispose]: () => container.remove() };

  tracker.apply(container, fileDiff, "pr-1:all", "render");

  let rejectInFlight!: (error: Error) => void;
  const wrapped = tracker.wrapLoader(
    "pr-1:all",
    () =>
      new Promise((_resolve, reject) => {
        rejectInFlight = reject;
      }),
    { fallbackMessage: "Could not load this file.", onFailure },
  );

  const pending = wrapped(fileDiff);
  tracker.clear();
  rejectInFlight(new Error("stale error"));
  await expect(pending).rejects.toThrow("stale error");

  expect(onFailure).not.toHaveBeenCalled();
  expect(tracker.getFailure("pr-1:all", fileDiff)).toBeNull();
  expect(container.hasAttribute("data-expand-failed")).toBe(false);

  tracker.apply(container, fileDiff, "pr-1:all", "unmount");
  expect(container.hasAttribute("data-expand-failed")).toBe(false);
});
