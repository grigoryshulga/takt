import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

export interface SapCollapsibleProps {
  readonly title: ReactNode;
  readonly badge?: ReactNode | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapCollapsible({
  title,
  badge,
  defaultOpen = false,
  className,
  children,
}: SapCollapsibleProps) {
  return (
    <CollapsiblePrimitive.Root
      className={cn("min-w-0", className)}
      data-slot="sap-collapsible"
      defaultOpen={defaultOpen}
    >
      <CollapsiblePrimitive.Trigger className="group flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-medium text-foreground text-xs outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90"
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel className="overflow-hidden group-data-panel-open:mt-1.5 data-ending-style:h-0 data-starting-style:h-0">
        {children}
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  );
}
