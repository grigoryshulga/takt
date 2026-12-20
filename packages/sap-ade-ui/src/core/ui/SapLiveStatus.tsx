import { useEffect, useRef, useState } from "react";
import { cn } from "./cn";

export interface SapLiveStatusProps {
  readonly message: string;
  readonly className?: string | undefined;
}

export function SapLiveStatus({ message, className }: SapLiveStatusProps) {
  const [announcement, setAnnouncement] = useState("");
  const previousMessage = useRef(message);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps an initially empty aria-live region in step with async ATC status updates
  useEffect(() => {
    if (previousMessage.current === message) return;
    previousMessage.current = message;
    setAnnouncement(message);
  }, [message]);

  return (
    <span
      aria-atomic="true"
      aria-live="polite"
      className={cn("sr-only", className)}
      data-slot="sap-live-status"
      role="status"
    >
      {announcement}
    </span>
  );
}
