import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  LaptopIcon,
  LayersIcon,
  ServerIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { useOutsideDismiss } from "./SettingsLayout";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  type SapMachineKind,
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

interface ScopeOption {
  readonly value: string;
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly online?: boolean | undefined;
  readonly isLocal?: boolean | undefined;
}

const MachineIcon = ({
  kind,
  isLocal,
}: {
  kind?: SapMachineKind | undefined;
  isLocal?: boolean | undefined;
}) =>
  kind === "local" || (kind === undefined && isLocal === true) ? (
    <LaptopIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  ) : (
    <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  );

function ScopeDropdown({
  ariaLabel,
  slotName,
  icon,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly slotName: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
  readonly options: readonly ScopeOption[];
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useOutsideDismiss(open, () => setOpen(false));

  return (
    <div className="relative inline-flex min-w-0 max-w-64" ref={rootRef}>
      <SapButton
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${ariaLabel}: ${label}`}
        className="max-w-full min-w-0 justify-between"
        data-slot={slotName}
        disabled={disabled}
        onClick={() => setOpen((c) => !c)}
        size="sm"
        variant="outline"
      >
        {icon}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon
          aria-hidden
          className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
          strokeWidth={1.75}
        />
      </SapButton>
      {open ? (
        <div
          aria-label={ariaLabel}
          className="dropdown-glass absolute top-full left-0 z-[130] mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border/60 p-1 shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
          data-slot={`${slotName}-popup`}
          role="listbox"
        >
          <div className="max-h-64 overflow-y-auto">
            {options.map((opt, idx) => {
              const selected = opt.value === value;
              const divider =
                idx === 0 &&
                (opt.value === SAP_SCOPE_ALL_PROJECTS ||
                  opt.value === SAP_SCOPE_ALL_ENVIRONMENTS) &&
                options.length > 1;
              return (
                <div key={opt.value}>
                  <button
                    aria-selected={selected}
                    className={cn(
                      "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected && "bg-foreground/[0.06] font-medium text-foreground",
                    )}
                    data-scope-option={opt.value}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    role="option"
                    type="button"
                  >
                    {opt.icon}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{opt.label}</span>
                        {opt.isLocal ? (
                          <span className="shrink-0 text-3xs text-muted-foreground">(текущее)</span>
                        ) : null}
                      </span>
                      {opt.secondary ? (
                        <span className="truncate font-mono text-3xs text-muted-foreground">
                          {opt.secondary}
                        </span>
                      ) : null}
                    </span>
                    {opt.online === false ? (
                      <span className="shrink-0 text-3xs text-muted-foreground">офлайн</span>
                    ) : null}
                    {selected ? (
                      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                    ) : null}
                  </button>
                  {divider ? <div aria-hidden className="my-1 h-px bg-border/60" /> : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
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
  const folder = <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  const projOpts: readonly ScopeOption[] = [
    { value: SAP_SCOPE_ALL_PROJECTS, label: "Все проекты", icon: folder },
    ...projects.map((p) => ({ value: p.id, label: p.label, secondary: p.secondary, icon: folder })),
  ];
  const envOpts: readonly ScopeOption[] = [
    {
      value: SAP_SCOPE_ALL_ENVIRONMENTS,
      label: "Все окружения",
      icon: <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    },
    ...environments.map((e) => ({
      value: e.environmentId,
      label: e.label,
      secondary: e.secondary,
      online: e.online,
      isLocal: e.isLocal,
      icon: <MachineIcon isLocal={e.isLocal} kind={e.kind} />,
    })),
  ];

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 px-1 text-muted-foreground text-sm",
        className,
      )}
      data-sap-scope-mode={
        selectedEnvironmentId !== SAP_SCOPE_ALL_ENVIRONMENTS && selEnv
          ? "single-environment"
          : "all-environments"
      }
      data-slot="sap-settings-scope-bar"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0">Применять настройки для</span>
        <ScopeDropdown
          ariaLabel="Область проектов"
          disabled={disabled}
          icon={selProj ? folder : null}
          label={selProj ? selProj.label : "Все проекты"}
          onChange={onSelectProject}
          options={projOpts}
          slotName="sap-scope-project"
          value={selProj ? selProj.id : SAP_SCOPE_ALL_PROJECTS}
        />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0">на</span>
        <ScopeDropdown
          ariaLabel="Область окружений"
          disabled={disabled}
          icon={
            selEnv ? (
              <MachineIcon isLocal={selEnv.isLocal} kind={selEnv.kind} />
            ) : (
              <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )
          }
          label={selEnv ? selEnv.label : "Все окружения"}
          onChange={onSelectEnvironment}
          options={envOpts}
          slotName="sap-scope-environment"
          value={selEnv ? selEnv.environmentId : SAP_SCOPE_ALL_ENVIRONMENTS}
        />
      </span>
    </div>
  );
}
