import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  LaptopIcon,
  LayersIcon,
  ServerIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../core/ui/cn";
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

interface ScopeMenuOption {
  readonly value: string;
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly online?: boolean | undefined;
  readonly isLocal?: boolean | undefined;
}

function MachineKindIcon({
  kind,
  isLocal,
  className = "size-3.5 shrink-0 text-muted-foreground",
}: {
  readonly kind?: SapMachineKind | undefined;
  readonly isLocal?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  if (kind === "local" || (kind === undefined && isLocal === true)) {
    return <LaptopIcon aria-hidden className={className} />;
  }
  return <ServerIcon aria-hidden className={className} />;
}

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
  readonly options: readonly ScopeMenuOption[];
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses scope menu on outside click or Escape key while open
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative inline-flex min-w-0 max-w-64" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${ariaLabel}: ${label}`}
        className={cn(
          "inline-flex h-7 max-w-full min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-[var(--control-radius)] border border-input bg-popover px-2.5 font-medium text-foreground text-xs shadow-xs/5 outline-none transition-colors hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32 dark:hover:bg-input/64",
        )}
        data-slot={slotName}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        {icon}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon
          aria-hidden
          className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
          strokeWidth={1.75}
        />
      </button>

      {open ? (
        <div
          aria-label={ariaLabel}
          className="dropdown-glass absolute top-full left-0 z-[130] mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border/60 p-1 shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
          data-slot={`${slotName}-popup`}
          role="listbox"
        >
          <div className="max-h-64 overflow-y-auto">
            {options.map((option, index) => {
              const selected = option.value === value;
              const isAllDivider =
                index === 0 &&
                (option.value === SAP_SCOPE_ALL_PROJECTS ||
                  option.value === SAP_SCOPE_ALL_ENVIRONMENTS) &&
                options.length > 1;
              return (
                <div key={option.value}>
                  <button
                    aria-selected={selected}
                    className={cn(
                      "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected && "bg-foreground/[0.06] font-medium text-foreground",
                    )}
                    data-scope-option={option.value}
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                    role="option"
                    type="button"
                  >
                    {option.icon}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{option.label}</span>
                        {option.isLocal ? (
                          <span className="shrink-0 text-3xs text-muted-foreground">(текущее)</span>
                        ) : null}
                      </span>
                      {option.secondary ? (
                        <span className="truncate font-mono text-3xs text-muted-foreground">
                          {option.secondary}
                        </span>
                      ) : null}
                    </span>
                    {option.online === false ? (
                      <span className="shrink-0 text-3xs text-muted-foreground">офлайн</span>
                    ) : null}
                    {selected ? (
                      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                    ) : null}
                  </button>
                  {isAllDivider ? <div aria-hidden className="my-1 h-px bg-border/60" /> : null}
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
  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const selectedEnvironment =
    environments.find((env) => env.environmentId === selectedEnvironmentId) ?? null;

  const projectOptions: readonly ScopeMenuOption[] = [
    {
      value: SAP_SCOPE_ALL_PROJECTS,
      label: "Все проекты",
      icon: <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    },
    ...projects.map((project) => ({
      value: project.id,
      label: project.label,
      secondary: project.secondary,
      icon: <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    })),
  ];

  const environmentOptions: readonly ScopeMenuOption[] = [
    {
      value: SAP_SCOPE_ALL_ENVIRONMENTS,
      label: "Все окружения",
      icon: <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    },
    ...environments.map((env) => ({
      value: env.environmentId,
      label: env.label,
      secondary: env.secondary,
      online: env.online,
      isLocal: env.isLocal,
      icon: <MachineKindIcon isLocal={env.isLocal} kind={env.kind} />,
    })),
  ];

  const isSingleEnvironment =
    selectedEnvironmentId !== SAP_SCOPE_ALL_ENVIRONMENTS && selectedEnvironment !== null;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 px-1 text-muted-foreground text-sm",
        className,
      )}
      data-sap-scope-mode={isSingleEnvironment ? "single-environment" : "all-environments"}
      data-slot="sap-settings-scope-bar"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0">Применять настройки для</span>
        <ScopeDropdown
          ariaLabel="Область проектов"
          disabled={disabled}
          icon={
            selectedProject ? (
              <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : null
          }
          label={selectedProject ? selectedProject.label : "Все проекты"}
          onChange={onSelectProject}
          options={projectOptions}
          slotName="sap-scope-project"
          value={selectedProject ? selectedProject.id : SAP_SCOPE_ALL_PROJECTS}
        />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0">на</span>
        <ScopeDropdown
          ariaLabel="Область окружений"
          disabled={disabled}
          icon={
            selectedEnvironment ? (
              <MachineKindIcon
                isLocal={selectedEnvironment.isLocal}
                kind={selectedEnvironment.kind}
              />
            ) : (
              <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )
          }
          label={selectedEnvironment ? selectedEnvironment.label : "Все окружения"}
          onChange={onSelectEnvironment}
          options={environmentOptions}
          slotName="sap-scope-environment"
          value={
            selectedEnvironment ? selectedEnvironment.environmentId : SAP_SCOPE_ALL_ENVIRONMENTS
          }
        />
      </span>
    </div>
  );
}
