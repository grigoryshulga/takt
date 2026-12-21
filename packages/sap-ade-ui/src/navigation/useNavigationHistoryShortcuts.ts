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

    const handleKeyDown = (event: KeyboardEvent) => {
      const direction = resolveNavigationHistoryKeyEvent(event);
      if (direction === "back" && canBack) {
        event.preventDefault();
        onBack();
      } else if (direction === "forward" && canForward) {
        event.preventDefault();
        onForward();
      }
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (isEditableShortcutTarget(event.target)) return;
      if (event.button === 3 && canBack) {
        event.preventDefault();
        onBack();
      } else if (event.button === 4 && canForward) {
        event.preventDefault();
        onForward();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [canBack, canForward, enabled, onBack, onForward]);
}
