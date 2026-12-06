import { SettingsIcon } from "lucide-react";
import type { SapSettingsPageProps } from "../core/laneContracts";
import { SapAlert } from "../core/ui/SapAlert";
import { SapCard } from "../core/ui/SapCard";
import { SapEmptyState } from "../core/ui/SapEmptyState";

export function SapSettingsPage(props: SapSettingsPageProps) {
  const environment = props.connection.environmentId;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto scrollbar-gutter-both bg-background p-4 text-foreground">
      <header className="flex min-w-0 flex-col gap-1">
        <h1 className="font-semibold text-lg">Настройки SAP</h1>
        <p className="text-muted-foreground text-xs">
          Среда {environment} · профили, реквизиты и шлюз SAP
        </p>
      </header>
      <SapAlert title="Раздел в разработке" tone="info">
        Формы профилей и проверка подключения появятся в следующей волне.
      </SapAlert>
      <SapCard padding="sm">
        <SapEmptyState
          compact
          description="Профили SAP, реквизиты и путь к адаптеру будут доступны здесь."
          icon={SettingsIcon}
          title="Профили SAP"
        />
      </SapCard>
    </div>
  );
}
