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
  if (field == null || field.isConnected === false) return false;
  if (field.disabled || field.readOnly || typeof field.focus !== "function") return false;
  field.focus({ preventScroll: true });
  return field.getRootNode().activeElement === field && !field.disabled && !field.readOnly;
};

/**
 * Wraps the upstream Playwright typing guard with one-shot auto-refocus recovery
 * when clearing a field (`clear: true`) momentarily blurs the target.
 */
export const createPreviewTypingGuard = async <TTarget extends PreviewTypingFocusCandidate | null>(
  options: CreatePreviewTypingGuardOptions<TTarget>,
): Promise<PreviewTypingGuardSession> => {
  const { field, guardTyping, pageAnswer, remaining, allowRefocus } = options;
  const initialTimeout = options.timeout ?? remaining();

  let currentGuard: PreviewTypingGuardJsHandle<PreviewTypingGuardPageHandle> | null =
    await pageAnswer(field.evaluateHandle(guardTyping, initialTimeout), initialTimeout);
  let lostGeneration = 0;
  let interrupted = false;
  let refocused = false;
  let blocked = false;
  let stopped = false;

  const watchLost = (guardHandle: PreviewTypingGuardJsHandle<PreviewTypingGuardPageHandle>) => {
    const generation = ++lostGeneration;
    interrupted = false;
    const onLost = () => {
      if (generation === lostGeneration) interrupted = true;
    };
    void guardHandle.evaluate((g) => g.lost).then(onLost, onLost);
  };

  watchLost(currentGuard);

  const disposeCurrentGuard = async () => {
    const handle = currentGuard;
    currentGuard = null;
    if (handle !== null) {
      await handle.dispose().catch(() => undefined);
    }
  };

  const ensureReady = async (): Promise<boolean> => {
    if (stopped || currentGuard === null) return false;
    let ready = await pageAnswer(
      currentGuard.evaluate((g) => g.ready()),
      remaining(),
    );
    if (!ready && allowRefocus && !refocused) {
      refocused = true;
      lostGeneration += 1;
      interrupted = false;
      const previousGuard = currentGuard;
      const wasBlocked = await pageAnswer(
        previousGuard.evaluate((g) => g.stop()),
        remaining(),
      );
      await disposeCurrentGuard();
      if (wasBlocked) {
        blocked = true;
        stopped = true;
        return false;
      }
      const focusedAgain = await pageAnswer(
        field.evaluate(refocusPreviewTypingTarget),
        remaining(),
      );
      if (!focusedAgain) {
        stopped = true;
        return false;
      }
      const guardTimeout = remaining();
      const nextGuard = await pageAnswer(
        field.evaluateHandle(guardTyping, guardTimeout),
        guardTimeout,
      );
      currentGuard = nextGuard;
      watchLost(nextGuard);
      ready = await pageAnswer(
        nextGuard.evaluate((g) => g.ready()),
        remaining(),
      );
    }
    return ready;
  };

  const stop = async (): Promise<boolean> => {
    if (stopped || currentGuard === null) return blocked;
    stopped = true;
    lostGeneration += 1;
    const wasBlocked = await currentGuard.evaluate((g) => g.stop());
    blocked = blocked || wasBlocked;
    return blocked;
  };

  return {
    isInterrupted: () => interrupted,
    ensureReady,
    stop,
    [Symbol.asyncDispose]: async () => {
      await disposeCurrentGuard();
    },
  };
};
