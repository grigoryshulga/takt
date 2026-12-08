import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapDiffApprovalBar } from "./SapDiffApprovalBar";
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

describe("SapDiffApprovalBar stale vs error rendering", () => {
  const approval = {
    canApprove: true,
    environmentTone: "dev" as const,
    id: "plan-1",
    kind: "operation" as const,
    systemLabel: "ERP/100",
    transport: "RD0K9A4WZV",
  };

  it("renders stale state with warning badge and refresh action without red error bar", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{
          canApprove: false,
          canReject: false,
          reason: "Снимок сравнения устарел.",
        }}
        message="Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP."
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale
        status="stale"
        uncertain={false}
      />,
    );
    expect(html).toContain("Устарело");
    expect(html).toContain("Обновить снимок");
    expect(html).not.toContain('data-progress-tone="danger"');
  });

  it("renders red danger bar for non-stale errors without stale badge or refresh button", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="Откройте нужное SAP-worktree и повторите действие."
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale={false}
        status="error"
        uncertain={false}
      />,
    );
    expect(html).toContain('data-progress-tone="danger"');
    expect(html).not.toContain("Устарело");
    expect(html).not.toContain("Обновить снимок");
  });
});
