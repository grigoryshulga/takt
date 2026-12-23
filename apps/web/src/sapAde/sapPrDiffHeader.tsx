/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { parseSapDiffObjectLabel } from "@sap-ade/ui";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { TooltipPath } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

const SAP_PR_PROVIDER = "sap-ade";

export function isSapPrProvider(provider: string | null | undefined): boolean {
  return provider === SAP_PR_PROVIDER;
}

// Hides Pierre's raw path/rename nodes when rendering SapPrDiffObjectTitle in the prefix slot.
export const SAP_PR_DIFF_HEADER_CSS = `
[data-diffs-header] [data-title],
[data-diffs-header] [data-prev-name],
[data-diffs-header] [data-rename-icon],
[data-diffs-header] [data-change-icon] {
  display: none !important;
}
[data-diffs-header] [data-header-content] {
  flex: 1 1 auto !important;
  min-width: 0 !important;
}
[data-diffs-header] slot[name="header-prefix"] {
  display: flex !important;
  flex: 1 1 auto !important;
  min-width: 0 !important;
  align-items: center !important;
}
[data-diffs-header] slot[name="header-prefix"]::slotted(*) {
  display: flex !important;
  flex: 1 1 auto !important;
  min-width: 0 !important;
  align-items: center !important;
}
[data-diffs-header] [data-metadata] {
  flex-shrink: 0 !important;
}
`;

export function sapPrHiddenTestToggleLabel(hideTestFiles: boolean, testFileCount: number): string {
  return hideTestFiles
    ? `Показать тест-классы (${testFileCount})`
    : `Скрыть тест-классы (${testFileCount})`;
}

export function sapPrHiddenTestsEmptyLabel(hiddenTestFileCount: number): string {
  return `Скрыто тест-классов: ${hiddenTestFileCount}`;
}

export function SapPrDiffObjectTitle({
  path,
  previousPath,
  className,
}: {
  readonly path: string;
  readonly previousPath?: string | null | undefined;
  readonly className?: string | undefined;
}) {
  const parsed = parseSapDiffObjectLabel(path, previousPath);

  if (parsed.kind === "sap-object") {
    return (
      <T3SapHostProvider reuseIfPresent>
        <SharedTooltipTrigger
          render={
            <span
              className={cn("flex min-w-0 items-center gap-1.5", className)}
              data-sap-diff-object-type={parsed.objectType}
              data-sap-diff-part={parsed.part ?? undefined}
              data-sap-diff-tooltip={parsed.tooltip}
              data-slot="sap-pr-diff-object-title"
            />
          }
          label={<TooltipPath>{parsed.tooltip}</TooltipPath>}
          side="bottom"
        >
          <span
            className="inline-flex h-4.5 shrink-0 items-center rounded-sm bg-muted px-1 font-mono text-3xs font-medium tracking-tight text-muted-foreground"
            data-slot="sap-pr-diff-type-badge"
          >
            {parsed.objectType}
          </span>
          <span
            className="min-w-0 truncate font-mono text-xs font-medium text-foreground"
            data-slot="sap-pr-diff-object-name"
          >
            {parsed.isRename && parsed.previousName && parsed.previousName !== parsed.name
              ? `${parsed.previousName} → ${parsed.name}`
              : parsed.name}
          </span>
          {parsed.part ? (
            <span
              className="inline-flex h-4.5 shrink-0 items-center rounded-sm border border-border/60 bg-background/60 px-1 font-mono text-3xs text-muted-foreground"
              data-slot="sap-pr-diff-part-badge"
            >
              {parsed.part}
            </span>
          ) : null}
        </SharedTooltipTrigger>
      </T3SapHostProvider>
    );
  }

  return (
    <T3SapHostProvider reuseIfPresent>
      <SharedTooltipTrigger
        render={
          <span
            className={cn("flex min-w-0 items-center gap-1.5", className)}
            data-sap-diff-tooltip={parsed.tooltip}
            data-slot="sap-pr-diff-file-title"
          />
        }
        label={<TooltipPath>{parsed.tooltip}</TooltipPath>}
        side="bottom"
      >
        <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
          {parsed.isRename && parsed.previousPath
            ? `${parsed.previousPath} → ${parsed.path}`
            : parsed.path}
        </span>
      </SharedTooltipTrigger>
    </T3SapHostProvider>
  );
}

export function SapPrDiffHeaderPrefix({
  children,
  path,
  previousPath,
}: {
  readonly children: ReactNode;
  readonly path: string;
  readonly previousPath?: string | null | undefined;
}) {
  return (
    <T3SapHostProvider reuseIfPresent>
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        {children}
        <SapPrDiffObjectTitle path={path} previousPath={previousPath} />
      </div>
    </T3SapHostProvider>
  );
}

export function SapPrHiddenTestsEmptyState({
  count,
  onShow,
}: {
  readonly count: number;
  readonly onShow: () => void;
}) {
  return (
    <T3SapHostProvider reuseIfPresent>
      <div
        className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs text-muted-foreground"
        data-slot="sap-pr-hidden-tests-empty"
      >
        <span className="tabular-nums">{sapPrHiddenTestsEmptyLabel(count)}</span>
        <Button size="xs" type="button" variant="ghost" onClick={onShow}>
          Показать
        </Button>
      </div>
    </T3SapHostProvider>
  );
}
