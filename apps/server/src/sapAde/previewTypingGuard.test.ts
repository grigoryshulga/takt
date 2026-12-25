import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";
import {
  createPreviewTypingGuard,
  refocusPreviewTypingTarget,
  type PreviewTypingFieldHandle,
  type PreviewTypingFocusCandidate,
  type PreviewTypingGuardJsHandle,
  type PreviewTypingGuardPageHandle,
} from "./previewTypingGuard.ts";

interface FakeFocusNode extends PreviewTypingFocusCandidate {
  disabled: boolean;
  readOnly: boolean;
  isConnected: boolean;
  focusCalls: Array<{ readonly preventScroll?: boolean } | undefined>;
}

function makeFakeDom() {
  const root: { activeElement: FakeFocusNode | null } = { activeElement: null };

  const createNode = (options?: {
    readonly tagName?: string;
    readonly isContentEditable?: boolean;
    readonly parentElement?: FakeFocusNode | null;
    readonly disabled?: boolean;
    readonly readOnly?: boolean;
    readonly isConnected?: boolean;
    readonly rejectFocus?: boolean;
    readonly onFocus?: (node: FakeFocusNode) => void;
    readonly omitFocus?: boolean;
  }): FakeFocusNode => {
    const target = new EventTarget() as FakeFocusNode;
    const focusCalls: Array<{ readonly preventScroll?: boolean } | undefined> = [];
    Object.defineProperties(target, {
      tagName: { value: options?.tagName ?? "INPUT", enumerable: true },
      isContentEditable: { value: options?.isContentEditable ?? false, enumerable: true },
      parentElement: { value: options?.parentElement ?? null, enumerable: true },
      disabled: { value: options?.disabled ?? false, writable: true, enumerable: true },
      readOnly: { value: options?.readOnly ?? false, writable: true, enumerable: true },
      isConnected: { value: options?.isConnected ?? true, writable: true, enumerable: true },
      focusCalls: { value: focusCalls, enumerable: true },
      getRootNode: { value: () => root, enumerable: true },
      focus: options?.omitFocus
        ? { value: undefined, enumerable: true }
        : {
            value: (focusOptions?: { readonly preventScroll?: boolean }) => {
              focusCalls.push(focusOptions);
              if (!options?.rejectFocus) {
                root.activeElement = target;
              }
              options?.onFocus?.(target);
            },
            enumerable: true,
          },
    });
    return target;
  };

  return { root, createNode };
}

interface FakeGuardState {
  ready: boolean;
  blocked: boolean;
  lost: PromiseWithResolvers<void>;
  stopCalls: number;
  disposeCalls: number;
}

function makeFakeFieldHarness(
  target: FakeFocusNode | null,
  guardStates: ReadonlyArray<FakeGuardState>,
) {
  let guardIndex = 0;
  const timeouts: Array<number> = [];

  const field: PreviewTypingFieldHandle<FakeFocusNode | null> = {
    evaluate: async <R>(pageFunction: (node: FakeFocusNode | null) => R): Promise<R> =>
      pageFunction(target),
    evaluateHandle: async <R, Arg>(
      pageFunction: (node: FakeFocusNode | null, arg: Arg) => R,
      arg: Arg,
    ): Promise<PreviewTypingGuardJsHandle<R>> => {
      if (typeof arg === "number") timeouts.push(arg);
      const state = guardStates[guardIndex++];
      if (!state) {
        throw new Error(`Unexpected guard creation #${guardIndex}`);
      }
      const value = pageFunction(target, arg) as R;
      return {
        evaluate: async <Result>(fn: (v: R) => Result): Promise<Result> => fn(value),
        dispose: async () => {
          state.disposeCalls += 1;
        },
        [Symbol.asyncDispose]: async () => {
          state.disposeCalls += 1;
        },
      };
    },
  };

  const guardTyping = (
    _node: FakeFocusNode | null,
    _timeout: number,
  ): PreviewTypingGuardPageHandle => {
    const state = guardStates[guardIndex - 1]!;
    return {
      lost: state.lost.promise,
      ready: () => state.ready,
      stop: () => {
        state.stopCalls += 1;
        state.lost.resolve();
        return state.blocked;
      },
    };
  };

  return { field, guardTyping, timeouts };
}

function makeGuardState(options?: {
  readonly ready?: boolean;
  readonly blocked?: boolean;
}): FakeGuardState {
  return {
    ready: options?.ready ?? true,
    blocked: options?.blocked ?? false,
    lost: Promise.withResolvers<void>(),
    stopCalls: 0,
    disposeCalls: 0,
  };
}

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const passthroughPageAnswer = async <A>(answer: Promise<A>, _timeout: number) => answer;

describe("refocusPreviewTypingTarget", () => {
  it("focuses an enabled connected input with preventScroll", () => {
    const { root, createNode } = makeFakeDom();
    const input = createNode();

    expect(refocusPreviewTypingTarget(input)).toBe(true);
    expect(root.activeElement).toBe(input);
    expect(input.focusCalls).toEqual([{ preventScroll: true }]);
  });

  it("walks up to the contenteditable editing host but leaves inputs inside editable hosts alone", () => {
    const { root, createNode } = makeFakeDom();
    const host = createNode({ tagName: "DIV", isContentEditable: true });
    const paragraph = createNode({
      tagName: "P",
      isContentEditable: true,
      parentElement: host,
    });
    const nestedInput = createNode({
      tagName: "INPUT",
      isContentEditable: true,
      parentElement: host,
    });

    expect(refocusPreviewTypingTarget(paragraph)).toBe(true);
    expect(root.activeElement).toBe(host);
    expect(host.focusCalls).toEqual([{ preventScroll: true }]);

    expect(refocusPreviewTypingTarget(nestedInput)).toBe(true);
    expect(root.activeElement).toBe(nestedInput);
    expect(nestedInput.focusCalls).toEqual([{ preventScroll: true }]);
  });

  it("rejects null, disconnected, disabled, readOnly, unfocusable, or post-focus-disabled targets", () => {
    const { createNode } = makeFakeDom();

    expect(refocusPreviewTypingTarget(null)).toBe(false);
    expect(refocusPreviewTypingTarget(createNode({ isConnected: false }))).toBe(false);
    expect(refocusPreviewTypingTarget(createNode({ disabled: true }))).toBe(false);
    expect(refocusPreviewTypingTarget(createNode({ readOnly: true }))).toBe(false);
    expect(refocusPreviewTypingTarget(createNode({ omitFocus: true }))).toBe(false);
    expect(refocusPreviewTypingTarget(createNode({ rejectFocus: true }))).toBe(false);
    expect(
      refocusPreviewTypingTarget(
        createNode({
          onFocus: (node) => {
            node.disabled = true;
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("createPreviewTypingGuard", () => {
  it("keeps the initial guard when ready and disposes it on exit", async () => {
    const { root, createNode } = makeFakeDom();
    const input = createNode();
    root.activeElement = input;
    const first = makeGuardState({ ready: true });
    const { field, guardTyping, timeouts } = makeFakeFieldHarness(input, [first]);

    {
      await using guard = await createPreviewTypingGuard({
        field,
        guardTyping,
        pageAnswer: passthroughPageAnswer,
        remaining: () => 500,
        allowRefocus: true,
        timeout: 420,
      });

      expect(timeouts).toEqual([420]);
      expect(await guard.ensureReady()).toBe(true);
      expect(guard.isInterrupted()).toBe(false);
      expect(await guard.stop()).toBe(false);
      expect(await guard.stop()).toBe(false);
      expect(first.stopCalls).toBe(1);
    }

    expect(first.disposeCalls).toBe(1);
  });

  it("never refocuses when allowRefocus is false", async () => {
    const { createNode } = makeFakeDom();
    const input = createNode();
    const first = makeGuardState({ ready: false });
    const { field, guardTyping } = makeFakeFieldHarness(input, [first]);

    await using guard = await createPreviewTypingGuard({
      field,
      guardTyping,
      pageAnswer: passthroughPageAnswer,
      remaining: () => 500,
      allowRefocus: false,
    });

    expect(await guard.ensureReady()).toBe(false);
    expect(input.focusCalls).toEqual([]);
    expect(first.stopCalls).toBe(0);
  });

  it("refocuses once on clear, ignores stale lost notifications from the replaced guard, and rejects a second focus loss", async () => {
    const { root, createNode } = makeFakeDom();
    const input = createNode();
    const first = makeGuardState({ ready: false });
    const second = makeGuardState({ ready: true });
    const { field, guardTyping } = makeFakeFieldHarness(input, [first, second]);

    {
      await using guard = await createPreviewTypingGuard({
        field,
        guardTyping,
        pageAnswer: passthroughPageAnswer,
        remaining: () => 500,
        allowRefocus: true,
      });

      first.lost.resolve();
      await flushMicrotasks();
      expect(guard.isInterrupted()).toBe(true);

      expect(await guard.ensureReady()).toBe(true);
      await flushMicrotasks();
      expect(root.activeElement).toBe(input);
      expect(first.stopCalls).toBe(1);
      expect(first.disposeCalls).toBe(1);
      expect(guard.isInterrupted()).toBe(false);

      second.ready = false;
      second.lost.resolve();
      await flushMicrotasks();
      expect(guard.isInterrupted()).toBe(true);
      expect(await guard.ensureReady()).toBe(false);
      expect(input.focusCalls).toHaveLength(1);
    }

    expect(second.disposeCalls).toBe(1);
  });

  it("refuses to refocus if the previous guard already blocked a redirected key", async () => {
    const { createNode } = makeFakeDom();
    const input = createNode();
    const first = makeGuardState({ ready: false, blocked: true });
    const { field, guardTyping } = makeFakeFieldHarness(input, [first]);

    await using guard = await createPreviewTypingGuard({
      field,
      guardTyping,
      pageAnswer: passthroughPageAnswer,
      remaining: () => 500,
      allowRefocus: true,
    });

    expect(await guard.ensureReady()).toBe(false);
    expect(input.focusCalls).toEqual([]);
    expect(first.stopCalls).toBe(1);
    expect(first.disposeCalls).toBe(1);
    expect(await guard.stop()).toBe(true);
  });

  it("stops cleanly without creating a second guard when refocusing fails", async () => {
    const { createNode } = makeFakeDom();
    const input = createNode({ disabled: true });
    const first = makeGuardState({ ready: false });
    const { field, guardTyping } = makeFakeFieldHarness(input, [first]);

    await using guard = await createPreviewTypingGuard({
      field,
      guardTyping,
      pageAnswer: passthroughPageAnswer,
      remaining: () => 500,
      allowRefocus: true,
    });

    expect(await guard.ensureReady()).toBe(false);
    expect(first.stopCalls).toBe(1);
    expect(first.disposeCalls).toBe(1);
    expect(await guard.stop()).toBe(false);
  });
});

describe("previewTypingGuard Playwright integration", () => {
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page;

  beforeAll(async () => {
    try {
      browser = await chromium.launch({ headless: true });
    } catch (error) {
      if (error instanceof Error && /Executable doesn't exist/i.test(error.message)) {
        browser = null;
        return;
      }
      throw error;
    }
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async (ctx) => {
    if (browser === null) {
      ctx.skip();
      return;
    }
    context = await browser.newContext();
    page = await context.newPage();
  });
  afterEach(async () => {
    await context?.close();
    context = null;
  });

  it("recovers focus once when clearing a field causes a transient blur", async () => {
    await page.setContent(`
      <label for=a>Title</label>
      <input id=a value="old">
      <input id=b value="keep">
      <script>
        let blurredOnce = false;
        a.addEventListener("input", () => {
          if (!blurredOnce && a.value === "") {
            blurredOnce = true;
            b.focus();
          }
        });
      </script>
    `);

    await ServerBrowserPage.type(page, { locator: "text=Title", clear: true, text: "draft" });
    expect(await page.locator("#a").inputValue()).toBe("draft");
    expect(await page.locator("#b").inputValue()).toBe("keep");
  });

  it("stops typing and blocks redirection if focus is lost again after the single clear refocus", async () => {
    await page.setContent(
      `<label for=a>Title</label><input id=a value=old oninput="b.focus()"><input id=b value=keep onkeydown="this.value+=event.key">`,
    );

    await expect(
      ServerBrowserPage.type(page, { locator: "text=Title", clear: true, text: "draft" }),
    ).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
      message: expect.stringMatching(/Sent [1-5] of 5/),
    });
    expect(await page.locator("#a").inputValue()).toBe("d");
    expect(await page.locator("#b").inputValue()).toBe("keep");
  });

  it("never refocuses when clear is false and focus leaves the field", async () => {
    await page.setContent(
      `<input id=a onkeydown="b.focus()"><input id=b value=keep onkeydown="this.value+=event.key">`,
    );

    await expect(ServerBrowserPage.type(page, { locator: "#a", text: "x" })).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
    expect(await page.locator("#b").inputValue()).toBe("keep");
  });

  it("recovers focus on a contenteditable host when clearing a child paragraph blurs once", async () => {
    await page.setContent(`
      <div id=editor contenteditable><p id=p>old</p><p>keep</p></div>
      <input id=other value="safe">
      <script>
        let blurredOnce = false;
        editor.addEventListener("input", () => {
          if (!blurredOnce) {
            blurredOnce = true;
            other.focus();
          }
        });
      </script>
    `);

    await ServerBrowserPage.type(page, { locator: "#p", clear: true, text: "new" });
    expect(await page.locator("p").allTextContents()).toEqual(["new", "keep"]);
    expect(await page.locator("#other").inputValue()).toBe("safe");
  });

  it("rejects without leaking keys when clearing disables or removes the field", async () => {
    await page.setContent(
      `<input id=a value=old oninput="this.disabled=true;b.focus()"><input id=b value=keep>`,
    );

    await expect(
      ServerBrowserPage.type(page, { locator: "#a", clear: true, text: "draft" }),
    ).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
      message: expect.stringContaining("0 of 5"),
    });
    expect(await page.locator("#b").inputValue()).toBe("keep");
  });
});
