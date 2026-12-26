import { useEffect } from "react";
import { isEditableShortcutTarget, resolveNavigationHistoryKeyEvent } from "./navigationHistory";

export interface UseNavigationHistoryShortcutsOptions {
  readonly enabled: boolean;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
}

export function useNavigationHistoryShortcuts({
  enabled,
  canBack,
  canForward,
  onBack,
  onForward,
}: UseNavigationHistoryShortcutsOptions): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers global Alt+ArrowLeft/Alt+ArrowRight and Mouse4/Mouse5 navigation shortcuts while the SAP surface is active
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      const dir = resolveNavigationHistoryKeyEvent(e);
      if (dir === "back" && canBack) {
        e.preventDefault();
        onBack();
      } else if (dir === "forward" && canForward) {
        e.preventDefault();
        onForward();
      }
    };
    const onMouse = (e: MouseEvent) => {
      if (isEditableShortcutTarget(e.target)) return;
      if (e.button === 3 && canBack) {
        e.preventDefault();
        onBack();
      } else if (e.button === 4 && canForward) {
        e.preventDefault();
        onForward();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [canBack, canForward, enabled, onBack, onForward]);
}
