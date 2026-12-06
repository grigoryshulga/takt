import { GitCompareArrowsIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { SapDiffPaneProps } from "../core/laneContracts";

export function SapDiffPane(props: SapDiffPaneProps) {
  return (
    <SapEmptyState
      icon={GitCompareArrowsIcon}
      title="Diff SAP"
      description={
        props.payload
          ? `Снимок сравнения ${props.payload.target?.type ?? ""} ${props.payload.target?.name ?? ""} готов к проверке.`
          : "Откройте сравнение из дерева объектов, операций или подтверждений."
      }
    />
  );
}

export { SapDiffPane as SapDiffView };
