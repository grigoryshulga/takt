import { useOptionalSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

export interface SapMarkdownProps {
  readonly text: string;
  readonly className?: string | undefined;
  readonly lineBreaks?: boolean | undefined;
  readonly "data-slot"?: string | undefined;
}

/**
 * Renders Markdown through the host adapter's upstream Markdown renderer (`ADR-D2-03`, `ADR-D2-04`)
 * with a safe plain-text fallback when mounted outside a host providing `controls.Markdown`.
 */
export function SapMarkdown({
  text,
  className,
  lineBreaks = true,
  "data-slot": dataSlot = "sap-markdown",
}: SapMarkdownProps) {
  const host = useOptionalSapHost();
  const HostMarkdown = host?.controls.Markdown;
  if (HostMarkdown) {
    return (
      <HostMarkdown
        className={className}
        data-slot={dataSlot}
        lineBreaks={lineBreaks}
        text={text}
      />
    );
  }
  return (
    <p
      className={cn(
        "min-w-0 whitespace-pre-wrap break-words text-xs text-foreground leading-relaxed",
        className,
      )}
      data-slot={dataSlot}
    >
      {text}
    </p>
  );
}
