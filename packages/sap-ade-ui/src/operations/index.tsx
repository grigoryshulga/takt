import { WorkflowIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { SapOperationsPaneProps } from "../core/laneContracts";

export function SapOperationsPane(props: SapOperationsPaneProps) {
  return (
    <SapEmptyState
      icon={WorkflowIcon}
      title="Операции SAP"
      description={`Каталог операций, планы и журнал сверки · раздел ${props.initialTab ?? "catalog"}`}
    />
  );
}

export { SapOperationsPane as SapOperationsLane };
