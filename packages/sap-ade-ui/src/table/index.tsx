import { TableIcon } from "lucide-react";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import type { SapTablePaneProps } from "../core/laneContracts";

export function SapTablePane(props: SapTablePaneProps) {
  return (
    <SapEmptyState
      icon={TableIcon}
      title="Таблица SAP"
      description={
        props.document?.tableName
          ? `Таблица ${props.document.tableName} готова к просмотру.`
          : "Данные SE16 и структура таблицы появятся здесь."
      }
    />
  );
}

export { SapTablePane as SapTableView };
