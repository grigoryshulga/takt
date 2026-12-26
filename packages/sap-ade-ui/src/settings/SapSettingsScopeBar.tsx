import { cn } from "../core/ui/cn";
import { SapSelect } from "../core/ui/SapSelect";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  type SapScopeEnvironmentOption,
  type SapScopeProjectOption,
} from "./sapSyncModel";

export interface SapSettingsScopeBarProps {
  readonly projects: readonly SapScopeProjectOption[];
  readonly selectedProjectId: string;
  readonly onSelectProject: (projectId: string) => void;
  readonly environments: readonly SapScopeEnvironmentOption[];
  readonly selectedEnvironmentId: string;
  readonly onSelectEnvironment: (environmentId: string) => void;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SapSettingsScopeBar({
  projects,
  selectedProjectId,
  onSelectProject,
  environments,
  selectedEnvironmentId,
  onSelectEnvironment,
  disabled = false,
  className,
}: SapSettingsScopeBarProps) {
  const selProj = projects.find((p) => p.id === selectedProjectId) ?? null;
  const selEnv = environments.find((e) => e.environmentId === selectedEnvironmentId) ?? null;
  const projOpts = [
    { value: SAP_SCOPE_ALL_PROJECTS, label: "Все проекты" },
    ...projects.map((p) => ({ value: p.id, label: p.label })),
  ];
  const envOpts = [
    { value: SAP_SCOPE_ALL_ENVIRONMENTS, label: "Все окружения" },
    ...environments.map((e) => ({
      value: e.environmentId,
      label: `${e.label}${e.isLocal ? " (текущее)" : ""}${e.online === false ? " · офлайн" : ""}`,
    })),
  ];

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-1.5 px-1 text-muted-foreground text-sm",
        className,
      )}
      data-sap-scope-mode={
        selectedEnvironmentId !== SAP_SCOPE_ALL_ENVIRONMENTS && selEnv
          ? "single-environment"
          : "all-environments"
      }
      data-slot="sap-settings-scope-bar"
    >
      <span className="shrink-0">Применять настройки для</span>
      <div className="min-w-0 max-w-60" data-slot="sap-scope-project">
        <SapSelect
          ariaLabel="Область проектов"
          disabled={disabled}
          onValueChange={onSelectProject}
          options={projOpts}
          size="compact"
          value={selProj ? selProj.id : SAP_SCOPE_ALL_PROJECTS}
        />
      </div>
      <span className="shrink-0">на</span>
      <div className="min-w-0 max-w-60" data-slot="sap-scope-environment">
        <SapSelect
          ariaLabel="Область окружений"
          disabled={disabled}
          onValueChange={onSelectEnvironment}
          options={envOpts}
          size="compact"
          value={selEnv ? selEnv.environmentId : SAP_SCOPE_ALL_ENVIRONMENTS}
        />
      </div>
    </div>
  );
}
