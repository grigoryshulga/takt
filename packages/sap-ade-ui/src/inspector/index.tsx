import { SearchCodeIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { SapInspectorPaneProps } from "../core/laneContracts";

export function SapInspectorPane(props: SapInspectorPaneProps) {
  return (
    <SapEmptyState
      icon={SearchCodeIcon}
      title="Инспектор SAP"
      description={
        props.document?.objectName
          ? `Объект ${props.document.objectType ?? ""} ${props.document.objectName}`
          : "Обзор класса, где используется и ABAP Unit появятся здесь."
      }
    />
  );
}

export { SapInspectorPane as SapInspectorView };
