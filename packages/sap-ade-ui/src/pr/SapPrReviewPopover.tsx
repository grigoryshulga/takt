import { CheckCircle2Icon, MessageSquareTextIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import type { SapPrReviewVerdict } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useSapHost } from "../host/SapHostContext";

export interface SapPrReviewPopoverProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly hasOwnerThread: boolean;
  readonly disabled?: boolean | undefined;
  readonly trigger?: ReactElement | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly onSubmitReview: (input: {
    readonly verdict: SapPrReviewVerdict;
    readonly body?: string | undefined;
  }) =>
    | Promise<{ readonly deliveredToAgent?: boolean | undefined } | void>
    | { readonly deliveredToAgent?: boolean | undefined }
    | void;
  readonly onReviewSubmitted?: ((verdict: SapPrReviewVerdict) => void) | undefined;
  readonly className?: string | undefined;
}

const VERDICT_OPTIONS: readonly {
  readonly value: SapPrReviewVerdict;
  readonly label: string;
}[] = [
  { value: "approve", label: "Одобрить" },
  { value: "comment", label: "Комментарий" },
  { value: "request-changes", label: "Требует правок" },
];

export function formatSapPrReviewToastCopy(input: {
  readonly verdict: SapPrReviewVerdict;
  readonly hasOwnerThread: boolean;
}): {
  readonly title: string;
  readonly description?: string | undefined;
} {
  if (input.verdict === "approve") {
    return {
      title: "Ревью одобрено",
      ...(input.hasOwnerThread ? { description: "Решение передано агенту в тред" } : {}),
    };
  }
  if (input.verdict === "request-changes") {
    return {
      title: "Запрошены изменения",
      description: input.hasOwnerThread
        ? "Замечания переданы агенту в тред"
        : "Комментарий добавлен в PR",
    };
  }
  return {
    title: input.hasOwnerThread ? "Ревью отправлено" : "Ревью сохранено в PR",
    description: input.hasOwnerThread
      ? "Комментарий передан агенту в тред"
      : "Комментарий добавлен в PR",
  };
}

/**
 * Native review popover inside `SapPrWorkspace` (`#238`).
 * Follows Zero Human Proxying: dispatches straight to the linked agent with a single passive hint
 * and zero "Send to agent" checkbox.
 */
export function SapPrReviewPopover({
  open: controlledOpen,
  onOpenChange,
  hasOwnerThread,
  disabled = false,
  trigger,
  align = "end",
  side = "bottom",
  onSubmitReview,
  onReviewSubmitted,
  className,
}: SapPrReviewPopoverProps) {
  const host = useSapHost();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [verdict, setVerdict] = useState<SapPrReviewVerdict>("approve");
  const [body, setBody] = useState("");

  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  const submitAction = useAsyncAction(async () => {
    if (disabled) return;
    const trimmed = body.trim();
    if (verdict !== "approve" && !trimmed) return;
    const result = await onSubmitReview({
      verdict,
      ...(trimmed ? { body: trimmed } : {}),
    });
    const deliveredToAgent =
      result && typeof result === "object" && result.deliveredToAgent !== undefined
        ? result.deliveredToAgent
        : hasOwnerThread;
    const toastCopy = formatSapPrReviewToastCopy({ verdict, hasOwnerThread: deliveredToAgent });
    host.toast.add({
      type: "success",
      title: toastCopy.title,
      ...(toastCopy.description ? { description: toastCopy.description } : {}),
    });
    onReviewSubmitted?.(verdict);
    setBody("");
    setOpen(false);
  });

  const canSubmit = verdict === "approve" || body.trim().length > 0;

  const triggerElement = trigger ?? (
    <SapButton
      className={cn("shrink-0", className)}
      data-slot="sap-pr-review-trigger"
      disabled={disabled}
      size="xs"
      variant="outline"
    >
      <MessageSquareTextIcon aria-hidden className="size-3.5" />
      <span>Ревью</span>
    </SapButton>
  );

  const formContent = (
    <div className="flex min-w-0 flex-col gap-2.5 p-1" data-slot="sap-pr-review-form">
      <div className="flex items-center gap-1.5 font-medium text-foreground text-xs">
        <CheckCircle2Icon aria-hidden className="size-3.5 text-muted-foreground" />
        <span>Отправить ревью</span>
      </div>

      <host.controls.ToggleGroup
        aria-label="Вердикт ревью"
        className="w-full"
        data-slot="sap-pr-review-verdict-group"
        items={VERDICT_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        onValueChange={(next) => {
          if (next === "approve" || next === "comment" || next === "request-changes") {
            setVerdict(next);
          }
        }}
        size="xs"
        value={verdict}
        variant="segmented"
      />

      <host.controls.Textarea
        aria-label="Комментарий к ревью"
        data-slot="sap-pr-review-body"
        onChange={(event) => setBody(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            (event.metaKey || event.ctrlKey) &&
            event.key === "Enter" &&
            canSubmit &&
            !disabled &&
            !submitAction.pending
          ) {
            event.preventDefault();
            void submitAction.run();
          }
        }}
        placeholder={
          verdict === "approve"
            ? "Необязательный комментарий к одобрению…"
            : "Опишите замечания или необходимые правки…"
        }
        rows={3}
        size="sm"
        value={body}
      />

      <p className="text-2xs text-muted-foreground leading-snug" data-slot="sap-pr-review-hint">
        {hasOwnerThread
          ? "Событие ревью будет передано агенту напрямую."
          : "Ревью сохранится в PR. Связанного треда агента нет."}
      </p>

      <div className="flex items-center justify-end gap-1.5">
        <SapButton
          disabled={submitAction.pending}
          onClick={() => setOpen(false)}
          size="xs"
          variant="ghost"
        >
          Отмена
        </SapButton>
        <SapButton
          actionStatus={submitAction.status}
          data-slot="sap-pr-review-submit"
          disabled={!canSubmit || disabled}
          onClick={() => void submitAction.run()}
          pending={submitAction.pending}
          pendingLabel="Отправка…"
          size="xs"
          variant={verdict === "request-changes" ? "destructive" : "default"}
        >
          {verdict === "approve"
            ? "Одобрить"
            : verdict === "request-changes"
              ? "Запросить правки"
              : "Отправить"}
        </SapButton>
      </div>
    </div>
  );

  const HostPopover = host.controls.Popover;
  if (HostPopover) {
    return (
      <HostPopover
        align={align}
        data-slot="sap-pr-review-popover"
        onOpenChange={setOpen}
        open={open}
        side={side}
        trigger={triggerElement}
        width="md"
      >
        {formContent}
      </HostPopover>
    );
  }

  return (
    <div className="relative inline-flex" data-slot="sap-pr-review-popover-fallback">
      <span className="inline-flex" onClick={() => setOpen(!open)}>
        {triggerElement}
      </span>
      {open ? (
        <div
          className="absolute right-0 top-full z-50 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border/60 bg-popover p-2 text-popover-foreground shadow-lg"
          data-slot="sap-pr-review-popover"
          role="dialog"
        >
          {formContent}
        </div>
      ) : null}
    </div>
  );
}
