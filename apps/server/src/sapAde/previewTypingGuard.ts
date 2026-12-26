export type PreviewTypingFocusCandidate = EventTarget & {
  readonly tagName: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly isContentEditable?: boolean;
  readonly parentElement?: PreviewTypingFocusCandidate | null;
  readonly isConnected?: boolean;
  readonly focus?: (options?: { readonly preventScroll?: boolean }) => void;
  getRootNode(): { readonly activeElement?: PreviewTypingFocusCandidate | null };
};
export interface PreviewTypingGuardPageHandle {
  readonly lost: Promise<void>;
  readonly ready: () => boolean;
  readonly stop: () => boolean;
}
export interface PreviewTypingGuardJsHandle<T> extends AsyncDisposable {
  evaluate<R>(pageFunction: (value: T) => R): Promise<R>;
  dispose(): Promise<void>;
}
export interface PreviewTypingFieldHandle<TTarget extends PreviewTypingFocusCandidate | null> {
  evaluate<R>(pageFunction: (target: TTarget) => R): Promise<R>;
  evaluateHandle<R, Arg>(
    pageFunction: (target: TTarget, arg: Arg) => R,
    arg: Arg,
  ): Promise<PreviewTypingGuardJsHandle<R>>;
}
export interface CreatePreviewTypingGuardOptions<
  TTarget extends PreviewTypingFocusCandidate | null,
> {
  readonly field: PreviewTypingFieldHandle<TTarget>;
  readonly guardTyping: (target: TTarget, timeout: number) => PreviewTypingGuardPageHandle;
  readonly pageAnswer: <A>(answer: Promise<A>, timeout: number) => Promise<A>;
  readonly remaining: () => number;
  readonly allowRefocus: boolean;
  readonly timeout?: number;
}
export interface PreviewTypingGuardSession extends AsyncDisposable {
  readonly isInterrupted: () => boolean;
  readonly ensureReady: () => Promise<boolean>;
  readonly stop: () => Promise<boolean>;
}

// Serialized into the page's main world via Playwright evaluate, so it must not reference module scope.
export const refocusPreviewTypingTarget = (target: PreviewTypingFocusCandidate | null): boolean => {
  let field = target;
  if (field?.isContentEditable && field.tagName !== "INPUT" && field.tagName !== "TEXTAREA") {
    while (field.parentElement?.isContentEditable) field = field.parentElement;
  }
  if (
    !field ||
    field.isConnected === false ||
    field.disabled ||
    field.readOnly ||
    typeof field.focus !== "function"
  )
    return false;
  field.focus({ preventScroll: true });
  return field.getRootNode().activeElement === field && !field.disabled && !field.readOnly;
};

export const createPreviewTypingGuard = async <TTarget extends PreviewTypingFocusCandidate | null>(
  opts: CreatePreviewTypingGuardOptions<TTarget>,
): Promise<PreviewTypingGuardSession> => {
  const { field, guardTyping, pageAnswer, remaining, allowRefocus } = opts;
  const initTimeout = opts.timeout ?? remaining();
  let cur: PreviewTypingGuardJsHandle<PreviewTypingGuardPageHandle> | null = await pageAnswer(
    field.evaluateHandle(guardTyping, initTimeout),
    initTimeout,
  );
  let gen = 0,
    interrupted = false,
    refocused = false,
    blocked = false,
    stopped = false;

  const watchLost = (h: PreviewTypingGuardJsHandle<PreviewTypingGuardPageHandle>) => {
    const g = ++gen;
    interrupted = false;
    const onLost = () => {
      if (g === gen) interrupted = true;
    };
    void h.evaluate((x) => x.lost).then(onLost, onLost);
  };
  const disposeCur = async () => {
    const h = cur;
    cur = null;
    await h?.dispose().catch(() => undefined);
  };
  watchLost(cur);

  return {
    isInterrupted: () => interrupted,
    ensureReady: async () => {
      if (stopped || !cur) return false;
      let ready = await pageAnswer(
        cur.evaluate((g) => g.ready()),
        remaining(),
      );
      if (!ready && allowRefocus && !refocused) {
        refocused = true;
        gen += 1;
        interrupted = false;
        const wasBlocked = await pageAnswer(
          cur.evaluate((g) => g.stop()),
          remaining(),
        );
        await disposeCur();
        if (wasBlocked) {
          blocked = stopped = true;
          return false;
        }
        if (!(await pageAnswer(field.evaluate(refocusPreviewTypingTarget), remaining()))) {
          stopped = true;
          return false;
        }
        const t = remaining();
        cur = await pageAnswer(field.evaluateHandle(guardTyping, t), t);
        watchLost(cur);
        ready = await pageAnswer(
          cur.evaluate((g) => g.ready()),
          remaining(),
        );
      }
      return ready;
    },
    stop: async () => {
      if (stopped || !cur) return blocked;
      stopped = true;
      gen += 1;
      blocked = blocked || (await cur.evaluate((g) => g.stop()));
      return blocked;
    },
    [Symbol.asyncDispose]: disposeCur,
  };
};
