import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export const OVERFLOW_TOLERANCE_PX = 1;

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function hasClampedOverflow(scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - clientHeight > OVERFLOW_TOLERANCE_PX;
}

export function measureClampedOverflow(
  el: HTMLElement | null,
  options: {
    readonly expanded: boolean;
    readonly clampClassName: string;
  },
): boolean | null {
  if (!el || el.clientWidth <= 0) return null;
  if (!options.expanded) {
    return hasClampedOverflow(el.scrollHeight, el.clientHeight);
  }

  const parent = el.parentElement;
  if (!parent) return null;
  const rectWidth = el.getBoundingClientRect().width;
  if (rectWidth <= 0) return null;

  const rawClone = el.cloneNode(true);
  if (typeof HTMLElement !== "undefined" && !(rawClone instanceof HTMLElement)) {
    return null;
  }
  const clone = rawClone as HTMLElement;
  clone.removeAttribute("id");
  clone.setAttribute("aria-hidden", "true");
  const clampClasses = options.clampClassName.split(/\s+/).filter(Boolean);
  if (clampClasses.length > 0) {
    clone.classList.add(...clampClasses);
  }
  clone.style.position = "fixed";
  clone.style.top = "0";
  clone.style.left = "0";
  clone.style.visibility = "hidden";
  clone.style.pointerEvents = "none";
  clone.style.margin = "0";
  clone.style.boxSizing = "border-box";
  clone.style.width = `${rectWidth}px`;
  clone.style.maxWidth = "none";
  clone.style.minWidth = "0";
  clone.style.height = "auto";
  clone.style.minHeight = "0";
  clone.style.maxHeight = "none";

  try {
    parent.appendChild(clone);
    return hasClampedOverflow(clone.scrollHeight, clone.clientHeight);
  } finally {
    clone.remove();
  }
}

interface ClampedOverflowStateRefs {
  expanded: boolean;
  clampClassName: string;
  onOverflowCleared: (() => void) | undefined;
  lastWidth: number | null;
}

function syncClampedOverflow(
  el: HTMLElement | null,
  stateRef: { current: ClampedOverflowStateRefs },
  setIsOverflowing: (updater: (prev: boolean) => boolean) => void,
) {
  const { expanded, clampClassName, onOverflowCleared } = stateRef.current;
  const next = measureClampedOverflow(el, { expanded, clampClassName });
  if (next === null) {
    stateRef.current.lastWidth = null;
    return;
  }
  stateRef.current.lastWidth = el ? el.getBoundingClientRect().width : null;
  setIsOverflowing((prev) => (prev === next ? prev : next));
  if (!next && expanded) {
    onOverflowCleared?.();
  }
}

export function useClampedOverflow<T extends HTMLElement>(options: {
  readonly text: string;
  readonly expanded: boolean;
  readonly clampClassName: string;
  readonly onOverflowCleared?: (() => void) | undefined;
}): {
  readonly ref: RefObject<T | null>;
  readonly isOverflowing: boolean;
} {
  const { text, expanded, clampClassName, onOverflowCleared } = options;
  const ref = useRef<T | null>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const stateRef = useRef<ClampedOverflowStateRefs>({
    expanded,
    clampClassName,
    onOverflowCleared,
    lastWidth: null,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest overflow-cleared callback ref without recreating DOM observers
  useEffect(() => {
    stateRef.current.onOverflowCleared = onOverflowCleared;
  }, [onOverflowCleared]);

  useIsomorphicLayoutEffect(() => {
    stateRef.current.expanded = expanded;
    stateRef.current.clampClassName = clampClassName;
    syncClampedOverflow(ref.current, stateRef, setIsOverflowing);
  }, [text, expanded, clampClassName]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defers ResizeObserver width re-measurements to the next animation frame to avoid ResizeObserver loops
  useEffect(() => {
    const el = ref.current;
    const win = el?.ownerDocument.defaultView;
    const ResizeObserverCtor =
      win?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (!el || !ResizeObserverCtor) return;

    let cancelled = false;
    let rafId: number | null = null;
    const scheduleRaf = (cb: () => void) => {
      if (win && typeof win.requestAnimationFrame === "function") {
        return win.requestAnimationFrame(cb);
      }
      if (typeof requestAnimationFrame === "function") {
        return requestAnimationFrame(cb);
      }
      cb();
      return null;
    };
    const cancelRaf = (id: number) => {
      if (win && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(id);
      } else if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(id);
      }
    };

    const runMeasure = () => {
      rafId = null;
      if (cancelled) return;
      syncClampedOverflow(el, stateRef, setIsOverflowing);
    };

    const observer = new ResizeObserverCtor((entries) => {
      const entry = entries[0];
      const contentWidth = entry?.contentRect.width ?? el.getBoundingClientRect().width;
      const boxWidth = contentWidth > 0 ? el.getBoundingClientRect().width : 0;
      if (contentWidth <= 0 || boxWidth <= 0) {
        if (rafId !== null) {
          cancelRaf(rafId);
          rafId = null;
        }
        stateRef.current.lastWidth = null;
        return;
      }
      if (
        stateRef.current.lastWidth !== null &&
        Math.abs(boxWidth - stateRef.current.lastWidth) < 0.5
      ) {
        return;
      }
      if (rafId !== null) {
        cancelRaf(rafId);
      }
      rafId = scheduleRaf(runMeasure);
    });

    observer.observe(el);
    return () => {
      cancelled = true;
      if (rafId !== null) {
        cancelRaf(rafId);
      }
      observer.disconnect();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-measures clamped element once web fonts finish loading so glyph metrics match layout
  useEffect(() => {
    const fonts = ref.current?.ownerDocument.fonts;
    if (!fonts || typeof fonts.ready?.then !== "function") {
      return;
    }
    let cancelled = false;
    void fonts.ready.then(() => {
      if (cancelled) return;
      syncClampedOverflow(ref.current, stateRef, setIsOverflowing);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { ref, isOverflowing };
}
