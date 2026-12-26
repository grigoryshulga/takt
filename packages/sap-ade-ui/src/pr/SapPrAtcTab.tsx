import { useEffect } from "react";
import { AtcChecksPane } from "../atc/AtcChecksPane";
import type { SapAtcFinding, SapAtcVariant } from "../core/sapRpcTypes";
import { SapSelect } from "../core/ui/SapSelect";
import type { SapPrAtcSnapshot } from "./sapPrDataModel";
import { formatSapPrTime } from "./sapPrFormatting";
import type { SapPrTargetObject } from "./useSapPrChecks";

export interface SapPrAtcTabProps {
  readonly workspaceId: string;
  readonly isMerged: boolean;
  readonly effectiveAtc: SapPrAtcSnapshot;
  readonly loading: boolean;
  readonly error: string | null;
  readonly variants: readonly SapAtcVariant[];
  readonly variantsLoading: boolean;
  readonly selectedVariant: string;
  readonly onSelectedVariantChange: (variant: string) => void;
  readonly onEnsureVariantsLoaded: () => Promise<void> | void;
  readonly targetObjects: readonly SapPrTargetObject[];
  readonly selectedTarget: SapPrTargetObject;
  readonly onSelectTargetKey: (key: string) => void;
  readonly onRunAtc: (variant?: string) => Promise<void> | void;
  readonly onOpenFinding: (finding: SapAtcFinding) => void;
  readonly onFixFindings: (findings: readonly SapAtcFinding[]) => Promise<void> | void;
  readonly className?: string | undefined;
}

export function SapPrAtcTab(p: SapPrAtcTabProps) {
  const { effectiveAtc, onEnsureVariantsLoaded } = p;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazy-loads ATC variants once when the ATC tab is opened
  useEffect(() => {
    void onEnsureVariantsLoaded();
  }, [onEnsureVariantsLoaded]);

  const shownVariant = effectiveAtc.variant.trim();
  const resultVariantHint =
    shownVariant &&
    p.selectedVariant.trim() &&
    shownVariant.toUpperCase() !== p.selectedVariant.trim().toUpperCase()
      ? `Показан результат ${shownVariant}`
      : null;

  const targetMetaLabel =
    effectiveAtc.scopeKind === "transport" && effectiveAtc.targetLabel
      ? `Транспорт ${effectiveAtc.targetLabel}`
      : effectiveAtc.targetLabel;
  const targetMetaTime = formatSapPrTime(effectiveAtc.checkedAt) || undefined;

  const targetSelector =
    !p.isMerged && p.targetObjects.length > 1 ? (
      <div className="min-w-0 max-w-[160px] shrink" data-slot="sap-pr-atc-target-select">
        <SapSelect
          ariaLabel="Объект для проверки ATC"
          className="w-full font-mono"
          disabled={p.loading}
          onValueChange={p.onSelectTargetKey}
          options={p.targetObjects.map((o) => ({
            value: `${o.objectType}:${o.objectName}`,
            label: o.objectName,
          }))}
          size="compact"
          value={`${p.selectedTarget.objectType}:${p.selectedTarget.objectName}`}
        />
      </div>
    ) : undefined;

  return (
    <AtcChecksPane
      className={p.className}
      controlled
      controlledError={p.error ?? effectiveAtc.error ?? null}
      controlledLoading={p.loading || effectiveAtc.status === "running"}
      controlledResult={effectiveAtc.result}
      controlledSelectedVariant={p.selectedVariant}
      controlledVariants={p.variants}
      controlledVariantsLoading={p.variantsLoading}
      dataSlot="sap-pr-atc-tab"
      defaultGroupBy="object"
      hideZeroPriorities
      objectName={p.selectedTarget.objectName}
      objectType={p.selectedTarget.objectType}
      onFixFindings={p.onFixFindings}
      onOpenFinding={p.onOpenFinding}
      onRunCheck={p.onRunAtc}
      onSelectedVariantChange={p.onSelectedVariantChange}
      resultVariantHint={resultVariantHint}
      runButtonSlot="sap-pr-atc-run"
      scopeKind={effectiveAtc.scopeKind}
      splitInspector
      targetMetaLabel={targetMetaLabel}
      targetMetaTime={targetMetaTime}
      targetSelector={targetSelector}
      trkorr={effectiveAtc.scopeKind === "transport" ? effectiveAtc.targetLabel : undefined}
      variantSelectSlot="sap-pr-atc-variant"
      workspaceId={p.workspaceId}
    />
  );
}
