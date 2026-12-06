import { FolderTreeIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { ObjectHistoryModalProps, SapRepositoryPaneProps } from "../core/laneContracts";

export function SapRepositoryPane(props: SapRepositoryPaneProps) {
  return (
    <SapEmptyState
      icon={FolderTreeIcon}
      title="Репозиторий SAP"
      description={
        props.initialQuery
          ? `Поиск: ${props.initialQuery}`
          : "Пакеты, объекты и поиск по исходному коду появятся здесь."
      }
    />
  );
}

export function ObjectHistoryModal(_props: ObjectHistoryModalProps) {
  return null;
}

export { SapRepositoryPane as SapRepositoryLane };
