import { GitBranchIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { SapWorktreePaneProps } from "../core/laneContracts";

export function SapWorktreePane(props: SapWorktreePaneProps) {
  return (
    <SapEmptyState
      icon={GitBranchIcon}
      title="Worktree SAP"
      description={
        props.workspace
          ? `Маршрут ${props.workspace.profile.system}/${props.workspace.profile.client} · вкладка ${props.activeTab}`
          : "Привяжите рабочий каталог к профилю SAP, чтобы увидеть объекты, запросы и изменения."
      }
    />
  );
}

export { SapWorktreePane as SapWorktreeLane };
