import { describe, expect, it } from "vite-plus/test";

import {
  createPreviewTypingGuard,
  refocusPreviewTypingTarget,
  type PreviewTypingFieldHandle,
  type PreviewTypingFocusCandidate,
  type PreviewTypingGuardPageHandle,
} from "./previewTypingGuard.ts";

function makeTarget(over: Partial<PreviewTypingFocusCandidate> = {}): PreviewTypingFocusCandidate {
  const root: { activeElement: PreviewTypingFocusCandidate | null } = { activeElement: null };
  const target: PreviewTypingFocusCandidate = {
    ...(new EventTarget() as PreviewTypingFocusCandidate),
    tagName: "INPUT",
    isConnected: true,
    focus: () => {
      root.activeElement = target;
    },
    getRootNode: () => root,
    ...over,
  };
  return target;
}

describe("previewTypingGuard", () => {
  it("refocuses connected editable targets and rejects disabled/readOnly/disconnected targets", () => {
    expect(refocusPreviewTypingTarget(makeTarget())).toBe(true);
    expect(refocusPreviewTypingTarget(makeTarget({ disabled: true }))).toBe(false);
    expect(refocusPreviewTypingTarget(makeTarget({ readOnly: true }))).toBe(false);
    expect(refocusPreviewTypingTarget(makeTarget({ isConnected: false }))).toBe(false);
    expect(refocusPreviewTypingTarget(null)).toBe(false);
  });

  it("recovers once via auto-refocus when guard loses readiness, and stops if blocked", async () => {
    let calls = 0;
    let disposed = 0;
    const target = makeTarget();
    const field: PreviewTypingFieldHandle<PreviewTypingFocusCandidate | null> = {
      evaluate: async (fn) => fn(target),
      evaluateHandle: async (fn, arg) => {
        const handle = fn(target, arg);
        return {
          evaluate: async (f) => f(handle),
          dispose: async () => {
            disposed += 1;
          },
          [Symbol.asyncDispose]: async () => {
            disposed += 1;
          },
        };
      },
    };
    const guardTyping = (): PreviewTypingGuardPageHandle => {
      const idx = ++calls;
      return {
        lost: idx === 1 ? Promise.resolve() : new Promise(() => undefined),
        ready: () => idx > 1,
        stop: () => false,
      };
    };

    const session = await createPreviewTypingGuard({
      field,
      guardTyping,
      pageAnswer: (p) => p,
      remaining: () => 5_000,
      allowRefocus: true,
    });
    expect(await session.ensureReady()).toBe(true);
    expect(calls).toBe(2);
    expect(await session.stop()).toBe(false);
    await session[Symbol.asyncDispose]();
    expect(disposed).toBe(2);
  });
});
