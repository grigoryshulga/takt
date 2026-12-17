import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createDiagnosticsCopyController,
  DIAGNOSTICS_COLLECT_ERROR,
  DIAGNOSTICS_COPIED_RESET_MS,
  DIAGNOSTICS_COPY_ERROR,
  INITIAL_DIAGNOSTICS_COPY_STATE,
  type DiagnosticsCopyState,
} from "./diagnosticsCopyController";
import { DiagnosticsSettingsRowView } from "./DiagnosticsSettingsRow";

const MARKDOWN = "```text\nTakt: 0.1.16\nSidecar: 1.3.3\n```";
const noop = () => {};

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const renderState = (patch: Partial<DiagnosticsCopyState>) =>
  renderToStaticMarkup(
    <DiagnosticsSettingsRowView
      onCopy={noop}
      onDismissError={noop}
      onRetry={noop}
      onToggleExpanded={noop}
      state={{ ...INITIAL_DIAGNOSTICS_COPY_STATE, ...patch }}
    />,
  );

const assertDesignInvariants = (html: string) => {
  expect(html).not.toMatch(/border-l-[234]/u);
  expect(html).not.toMatch(
    /\b(?:bg|text|border)-(?:red|green|blue|amber|emerald|rose|slate|gray|zinc|neutral|yellow|orange)-\d/u,
  );
  expect(html).not.toMatch(/[·•]/u);
};

describe("DiagnosticsSettingsRowView", () => {
  it("renders Idle collapsed with toggle and copy buttons", () => {
    const html = renderState({});
    expect(html).toContain('data-state="idle"');
    expect(html).toContain("Диагностика для баг-репорта");
    expect(html).toContain("Показать состав");
    expect(html).toContain("Скопировать диагностику");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-slot="sap-diagnostics-preview"');
    expect(html).not.toContain('role="alert"');
    assertDesignInvariants(html);
  });

  it("renders Pending with a busy copy button and disabled toggle", () => {
    const html = renderState({ status: "pending" });
    expect(html).toContain('data-state="pending"');
    expect(html).toContain("Собираем…");
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/data-action-status="pending"/u);
    assertDesignInvariants(html);
  });

  it("renders Copied with the success status label", () => {
    const html = renderState({ status: "copied", markdown: MARKDOWN });
    expect(html).toContain('data-state="copied"');
    expect(html).toMatch(/data-action-status="success"/u);
    expect(html).toContain("Скопировано");
    assertDesignInvariants(html);
  });

  it("renders Error as an inline danger alert with retry and dismiss", () => {
    const html = renderState({ status: "error", errorMessage: DIAGNOSTICS_COPY_ERROR });
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-tone="danger"');
    expect(html).toContain(DIAGNOSTICS_COPY_ERROR);
    expect(html).toContain("Повторить");
    expect(html).toContain('data-slot="sap-alert-dismiss"');
    assertDesignInvariants(html);
  });

  it("renders Expanded with a monospace preview of the exact markdown", () => {
    const html = renderState({ expanded: true, markdown: MARKDOWN });
    expect(html).toContain("Скрыть состав");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-slot="sap-diagnostics-preview"');
    expect(html).toContain("font-mono");
    expect(html).toContain("Takt: 0.1.16");
    expect(html).toContain("```text");
    assertDesignInvariants(html);
  });
});

describe("createDiagnosticsCopyController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (
    overrides: Partial<Parameters<typeof createDiagnosticsCopyController>[0]> = {},
  ) => {
    const states: DiagnosticsCopyState[] = [];
    const clipboard: string[] = [];
    const collect = vi.fn(async () => ({ markdown: MARKDOWN }));
    const controller = createDiagnosticsCopyController({
      collect,
      writeClipboard: async (text) => {
        clipboard.push(text);
      },
      onChange: (state) => states.push(state),
      ...overrides,
    });
    return { controller, states, clipboard, collect };
  };

  it("copies, shows Copied and auto-resets to Idle after 3 s", async () => {
    const { controller, states, clipboard } = setup();
    await controller.copy();
    expect(states.map((state) => state.status)).toEqual(["pending", "copied"]);
    expect(clipboard).toEqual([MARKDOWN]);
    vi.advanceTimersByTime(DIAGNOSTICS_COPIED_RESET_MS - 1);
    expect(controller.getState().status).toBe("copied");
    vi.advanceTimersByTime(1);
    expect(controller.getState().status).toBe("idle");
  });

  it("locks against a double click while collecting", async () => {
    const pending = deferred<{ markdown: string }>();
    const collect = vi.fn(() => pending.promise);
    const { controller, clipboard } = setup({ collect });
    const first = controller.copy();
    const second = controller.copy();
    const toggle = controller.toggleExpanded();
    pending.resolve({ markdown: MARKDOWN });
    await Promise.all([first, second, toggle]);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(clipboard).toEqual([MARKDOWN]);
  });

  it("restarts the reset timer on a repeated click and clears it on dispose", async () => {
    const { controller, states } = setup();
    await controller.copy();
    vi.advanceTimersByTime(2_000);
    await controller.copy();
    vi.advanceTimersByTime(2_000);
    expect(controller.getState().status).toBe("copied");
    controller.dispose();
    const countAfterDispose = states.length;
    vi.advanceTimersByTime(DIAGNOSTICS_COPIED_RESET_MS);
    expect(states).toHaveLength(countAfterDispose);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("moves to Error when the clipboard refuses, then retries and dismisses", async () => {
    let refuse = true;
    const { controller, clipboard } = setup({
      writeClipboard: async (text) => {
        if (refuse) throw new Error("NotAllowedError");
        clipboard.push(text);
      },
    });
    await controller.copy();
    expect(controller.getState()).toMatchObject({
      status: "error",
      errorMessage: DIAGNOSTICS_COPY_ERROR,
    });
    refuse = false;
    await controller.retry();
    expect(controller.getState()).toMatchObject({ status: "copied", errorMessage: null });
    expect(clipboard).toEqual([MARKDOWN]);

    refuse = true;
    await controller.copy();
    controller.dismissError();
    expect(controller.getState()).toMatchObject({ status: "idle", errorMessage: null });
  });

  it("moves to Error when the RPC fails", async () => {
    const { controller, clipboard } = setup({
      collect: async () => {
        throw new Error("rpc_error");
      },
    });
    await controller.copy();
    expect(controller.getState()).toMatchObject({
      status: "error",
      errorMessage: DIAGNOSTICS_COLLECT_ERROR,
    });
    expect(clipboard).toEqual([]);
  });

  it("expands a preview that matches the clipboard text exactly", async () => {
    const markdowns = [MARKDOWN, `${MARKDOWN}\nnext`];
    const { controller, clipboard } = setup({
      collect: async () => ({ markdown: markdowns.shift() ?? MARKDOWN }),
    });
    await controller.toggleExpanded();
    expect(controller.getState()).toMatchObject({ expanded: true, markdown: MARKDOWN });
    await controller.copy();
    expect(controller.getState().markdown).toBe(clipboard[0]);
    await controller.toggleExpanded();
    expect(controller.getState().expanded).toBe(false);
  });
});
