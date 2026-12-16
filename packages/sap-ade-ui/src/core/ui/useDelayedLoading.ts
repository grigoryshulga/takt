// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Skeleton anti-flicker delay timers run in the browser renderer.
import { useEffect, useRef, useState } from "react";

export interface UseDelayedLoadingOptions {
  /** Minimum loading duration before a skeleton appears (default `150ms`). */
  readonly delayMs?: number | undefined;
  /** Minimum time the skeleton stays visible once shown (default `300ms`). */
  readonly minVisibleMs?: number | undefined;
}

/**
 * Anti-flicker loading gate: suppresses skeletons for fast responses (`< delayMs`), and once
 * visible holds them for at least `minVisibleMs` so transitions feel calm and steady.
 */
export function useDelayedLoading(
  loading: boolean,
  options: UseDelayedLoadingOptions = {},
): boolean {
  const delayMs = Math.max(0, options.delayMs ?? 150);
  const minVisibleMs = Math.max(0, options.minVisibleMs ?? 300);
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes delayed skeleton visibility with wall-clock anti-flicker timers
  useEffect(() => {
    if (loading) {
      if (visible) return;
      const timer = setTimeout(() => {
        shownAtRef.current = Date.now();
        setVisible(true);
      }, delayMs);
      return () => clearTimeout(timer);
    }

    if (!visible) {
      shownAtRef.current = null;
      return;
    }

    const shownAt = shownAtRef.current;
    const elapsed = shownAt === null ? minVisibleMs : Date.now() - shownAt;
    const remaining = Math.max(0, minVisibleMs - elapsed);
    const timer = setTimeout(() => {
      shownAtRef.current = null;
      setVisible(false);
    }, remaining);
    return () => clearTimeout(timer);
  }, [loading, visible, delayMs, minVisibleMs]);

  return visible;
}
