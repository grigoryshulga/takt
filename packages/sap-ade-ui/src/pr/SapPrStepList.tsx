import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import type { SapPrStepView } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import {
  findDiffFilePathForStep,
  formatStepDetailItem,
  formatStepDetailsInlineSummary,
  formatStepObjectTypeLabel,
  formatStepOperationLabel,
  formatStepTargetLabel,
  getStepActionMeta,
} from "./sapPrStepModel";

export interface SapPrStepListProps {
  readonly steps: readonly SapPrStepView[];
  readonly diffPaths?: readonly string[] | undefined;
  readonly onOpenCode?:
    | ((target: { readonly path: string; readonly objectName?: string | undefined }) => void)
    | undefined;
  readonly compact?: boolean | undefined;
  readonly tableOnWide?: boolean | undefined;
  readonly className?: string | undefined;
}

const ACTION_TONE_CLS = {
  add: "text-[var(--color-diff-addition-foreground)]",
  modify: "text-foreground",
  delete: "text-error-foreground",
  activate: "text-success-foreground",
  neutral: "text-muted-foreground",
} as const;

const DETAIL_TONE_CLS = {
  add: "text-[var(--color-diff-addition-foreground)]",
  modify: "text-foreground",
  remove: "text-error-foreground",
  neutral: "text-muted-foreground",
} as const;

export function SapPrStepList({
  steps,
  diffPaths = [],
  onOpenCode,
  compact = false,
  tableOnWide = false,
  className,
}: SapPrStepListProps) {
  const [expandedKeys, setExpandedKeys] = useState<Readonly<Record<string, boolean>>>({});

  if (!steps.length) return null;

  const toggle = (key: string) => setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <div className={cn("min-w-0", className)} data-slot="sap-pr-step-list">
      {tableOnWide && (
        <div
          className="hidden min-w-0 grid-cols-[44px_minmax(150px,1.2fr)_88px_minmax(160px,1.4fr)_minmax(160px,1.6fr)] items-center gap-3 border-border/60 border-b bg-muted/20 px-3 py-1.5 font-medium text-2xs text-muted-foreground @[760px]/pr-workspace:grid"
          data-slot="sap-pr-step-table-header"
        >
          <span>№</span>
          <span>Операция</span>
          <span>Тип</span>
          <span>Объект</span>
          <span>Детали</span>
        </div>
      )}
      <ol className="divide-y divide-border/50" role="list">
        {steps.map((step, idx) => {
          const rowKey = `${step.index}:${step.operation}:${step.objectName ?? ""}:${idx}`;
          const meta = getStepActionMeta(step.action);
          const opLabel = formatStepOperationLabel(step);
          const targetLabel = formatStepTargetLabel(step);
          const typeLabel = formatStepObjectTypeLabel(step);
          const details = step.details ?? [];
          const diffPath = findDiffFilePathForStep(step, diffPaths);
          const hasExpandable =
            !compact && (details.length > 0 || Boolean(diffPath) || Boolean(step.commitOid));
          const isExpanded = hasExpandable && Boolean(expandedKeys[rowKey]);
          const inlineDetails = formatStepDetailsInlineSummary(details);

          if (compact) {
            return (
              <li
                className="flex min-w-0 items-baseline gap-2 py-1 text-xs"
                data-object-name={step.objectName}
                data-object-type={typeLabel}
                data-slot="sap-pr-step-row"
                data-step-action={step.action}
                data-step-index={step.index}
                key={rowKey}
              >
                <span
                  aria-hidden
                  className={cn(
                    "w-3 shrink-0 text-center font-mono font-semibold",
                    ACTION_TONE_CLS[meta.tone],
                  )}
                >
                  {meta.glyph}
                </span>
                <span
                  className={cn(
                    "shrink-0",
                    step.action === "delete" ? "text-error-foreground" : "text-foreground",
                  )}
                >
                  {opLabel}
                </span>
                <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                  {targetLabel}
                </span>
              </li>
            );
          }

          return (
            <li
              className="min-w-0 transition-colors hover:bg-accent/35"
              data-object-name={step.objectName}
              data-object-type={typeLabel}
              data-slot="sap-pr-step-row"
              data-step-action={step.action}
              data-step-index={step.index}
              key={rowKey}
            >
              <button
                aria-expanded={hasExpandable ? isExpanded : undefined}
                className={cn(
                  "flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  hasExpandable ? "cursor-pointer" : "cursor-default",
                  tableOnWide &&
                    "@[760px]/pr-workspace:grid @[760px]/pr-workspace:grid-cols-[44px_minmax(150px,1.2fr)_88px_minmax(160px,1.4fr)_minmax(160px,1.6fr)] @[760px]/pr-workspace:items-center @[760px]/pr-workspace:gap-3",
                )}
                data-slot="sap-pr-step-toggle"
                onClick={hasExpandable ? () => toggle(rowKey) : undefined}
                type="button"
              >
                <span className="flex min-w-0 items-center gap-2 @[760px]/pr-workspace:contents">
                  <span className="w-5 shrink-0 font-mono text-2xs text-muted-foreground tabular-nums @[760px]/pr-workspace:w-auto">
                    {step.index}
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    {hasExpandable ? (
                      isExpanded ? (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      )
                    ) : null}
                    <span
                      aria-hidden
                      className={cn("shrink-0 font-mono font-semibold", ACTION_TONE_CLS[meta.tone])}
                    >
                      {meta.glyph}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 truncate font-medium",
                        step.action === "delete" ? "text-error-foreground" : "text-foreground",
                      )}
                    >
                      {opLabel}
                    </span>
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 pl-7 font-mono text-2xs text-muted-foreground @[760px]/pr-workspace:contents">
                  <span className="shrink-0 @[760px]/pr-workspace:truncate">
                    {typeLabel || "-"}
                  </span>
                  <span className="min-w-0 truncate text-foreground/85 @[760px]/pr-workspace:text-foreground">
                    {targetLabel}
                  </span>
                </span>
                {tableOnWide && (
                  <span className="hidden truncate font-mono text-2xs text-muted-foreground @[760px]/pr-workspace:inline">
                    {inlineDetails || step.packageName || ""}
                  </span>
                )}
              </button>

              {isExpanded && (
                <div
                  className="flex min-w-0 flex-col gap-2 border-border/40 border-t bg-muted/20 px-3 py-2 pl-10 text-2xs"
                  data-slot="sap-pr-step-details"
                >
                  {details.length > 0 && (
                    <ul className="flex flex-col gap-0.5 font-mono" role="list">
                      {details.map((d) => {
                        const fmt = formatStepDetailItem(d);
                        return (
                          <li
                            className={cn("min-w-0 break-words", DETAIL_TONE_CLS[fmt.tone])}
                            key={`${d.kind}:${d.action ?? ""}:${d.name}`}
                          >
                            {fmt.label}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {step.commitOid && (
                      <span className="font-mono text-muted-foreground tabular-nums">
                        {`Коммит ${step.commitOid.slice(0, 7)}`}
                      </span>
                    )}
                    {step.packageName && (
                      <span className="font-mono text-muted-foreground">
                        {`Пакет ${step.packageName}`}
                      </span>
                    )}
                    {diffPath && onOpenCode && (
                      <SapButton
                        data-slot="sap-pr-step-open-code"
                        onClick={() => onOpenCode({ path: diffPath, objectName: step.objectName })}
                        size="micro"
                        variant="outline"
                      >
                        Перейти к коду
                      </SapButton>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
