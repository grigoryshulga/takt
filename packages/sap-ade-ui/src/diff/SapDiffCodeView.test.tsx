import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapDiffCodeView, createDiffRenderTracker } from "./SapDiffCodeView";

const noop = () => {};

describe("diff render tracker", () => {
  it("requires every unique required path before reporting completion", () => {
    const tracker = createDiffRenderTracker(["a.abap", "b.abap"]);
    expect(tracker.complete).toBe(false);
    expect(tracker.add("a.abap")).toBe(false);
    expect(tracker.add("a.abap")).toBe(false);
    expect(tracker.renderedPaths.has("a.abap")).toBe(true);
    expect(tracker.complete).toBe(false);
    expect(tracker.add("b.abap")).toBe(true);
    expect(tracker.complete).toBe(true);
    expect(tracker.add("b.abap")).toBe(false);
  });

  it("treats a zero-file metadata snapshot as ready", () => {
    const tracker = createDiffRenderTracker([]);
    expect(tracker.complete).toBe(true);
    expect(tracker.add("a.abap")).toBe(false);
  });
});

describe("zero-file diff view", () => {
  it("renders review details and the read-only fallback without files", () => {
    const html = renderToStaticMarkup(
      <SapDiffCodeView
        expandContext={false}
        files={[]}
        hiddenPaths={new Set()}
        layout="unified"
        lineNumbers
        onRendered={noop}
        requiredPaths={[]}
        reviewDetails="Transport DEVK900001 создан"
        wrap={false}
      />,
    );
    expect(html).toContain("Transport DEVK900001 создан");
  });
});
