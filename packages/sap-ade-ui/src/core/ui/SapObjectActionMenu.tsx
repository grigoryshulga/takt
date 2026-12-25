import { Popover } from "@base-ui/react/popover";
import {
  FolderInputIcon,
  MoreHorizontalIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { objectTypeCode } from "../models";
import { SapBadge } from "./SapBadge";
import { SapObjectIcon } from "./SapObjectIcon";
import { cn } from "./cn";

const ATC_MENU_OBJECT_TYPES: ReadonlySet<string> = new Set([
  "CLAS",
  "PROG",
  "FUGR",
  "INTF",
  "DEVC",
]);

export function supportsAtcObjectAction(objectType: string | undefined): boolean {
  if (!objectType) return false;
  return ATC_MENU_OBJECT_TYPES.has(objectTypeCode(objectType));
}

const UNSUPPORTED_CHANGE_PACKAGE_OBJECT_TYPES: ReadonlySet<string> = new Set([
  "DEVC",
  "FUNC",
  "FUNCTION",
  "FILE",
  "TRKORR",
]);

export function supportsChangePackageObjectAction(objectType: string | undefined): boolean {
  if (!objectType) return false;
  const raw = objectType.trim().toUpperCase();
  if (!raw || UNSUPPORTED_CHANGE_PACKAGE_OBJECT_TYPES.has(raw)) return false;
  const code = objectTypeCode(raw).trim().toUpperCase();
  if (!code || UNSUPPORTED_CHANGE_PACKAGE_OBJECT_TYPES.has(code)) return false;
  return true;
}

export interface SapObjectActionItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly icon?: LucideIcon | undefined;
  readonly disabled?: boolean | undefined;
  readonly tone?: "default" | "danger" | undefined;
  readonly badge?: string | undefined;
  readonly onSelect: () => void;
}

export interface SapObjectActionGroup {
  readonly id: string;
  readonly label?: string | undefined;
  readonly items: readonly SapObjectActionItem[];
}

export interface SapObjectActionMetadataItem {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean | undefined;
}

export interface SapObjectActionMenuProps {
  readonly title: string;
  readonly objectType?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly groups: readonly SapObjectActionGroup[];
  readonly metadata?: readonly SapObjectActionMetadataItem[] | undefined;
  readonly footerSlot?: ReactNode | undefined;
  readonly hint?: string | undefined;
  readonly triggerLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onRunAtc?: (() => void) | undefined;
  readonly onChangePackage?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function resolveSapObjectActionGroups(params: {
  readonly groups: readonly SapObjectActionGroup[];
  readonly objectType?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onRunAtc?: (() => void) | undefined;
  readonly onChangePackage?: (() => void) | undefined;
}): readonly SapObjectActionGroup[] {
  const { groups, objectType, disabled = false, onRunAtc, onChangePackage } = params;
  const hasExistingAtcItem = groups.some((group) =>
    group.items.some((item) => item.id === "atc-check" || item.id === "atc"),
  );
  const canShowAtcItem =
    Boolean(onRunAtc) && !hasExistingAtcItem && supportsAtcObjectAction(objectType);
  const groupsWithAtc: readonly SapObjectActionGroup[] = canShowAtcItem
    ? (() => {
        const atcItem: SapObjectActionItem = {
          id: "atc-check",
          label: "Проверить ATC",
          icon: ShieldCheckIcon,
          disabled,
          onSelect: () => onRunAtc?.(),
        };
        const inspectorIndex = groups.findIndex((group) => group.id === "inspector");
        if (inspectorIndex >= 0) {
          return groups.map((group, idx) =>
            idx === inspectorIndex ? { ...group, items: [...group.items, atcItem] } : group,
          );
        }
        return [...groups, { id: "quality", label: "Проверки", items: [atcItem] }];
      })()
    : groups;

  const hasExistingChangePackageItem = groupsWithAtc.some((group) =>
    group.items.some((item) => item.id === "change-package"),
  );
  const canShowChangePackageItem =
    Boolean(onChangePackage) &&
    !hasExistingChangePackageItem &&
    supportsChangePackageObjectAction(objectType);
  return canShowChangePackageItem
    ? (() => {
        const changePackageItem: SapObjectActionItem = {
          id: "change-package",
          label: "Сменить пакет",
          icon: FolderInputIcon,
          disabled,
          onSelect: () => onChangePackage?.(),
        };
        const packageIndex = groupsWithAtc.findIndex((group) => group.id === "package");
        if (packageIndex >= 0) {
          return groupsWithAtc.map((group, idx) =>
            idx === packageIndex ? { ...group, items: [...group.items, changePackageItem] } : group,
          );
        }
        return [...groupsWithAtc, { id: "package", label: "Пакет", items: [changePackageItem] }];
      })()
    : groupsWithAtc;
}

export function SapObjectActionMenu({
  title,
  objectType,
  subtitle,
  groups,
  metadata,
  footerSlot,
  hint,
  triggerLabel,
  disabled = false,
  open,
  onOpenChange,
  onRunAtc,
  onChangePackage,
  className,
}: SapObjectActionMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : uncontrolledOpen;

  const setOpen = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const effectiveGroups = resolveSapObjectActionGroups({
    groups,
    objectType,
    disabled,
    onRunAtc,
    onChangePackage,
  });

  const visibleGroups = effectiveGroups.filter((group) => group.items.length > 0);
  const visibleMetadata = metadata?.filter((entry) => entry.value.trim().length > 0) ?? [];

  return (
    <Popover.Root onOpenChange={setOpen} open={isOpen}>
      <Popover.Trigger
        aria-label={triggerLabel ?? `Действия для ${title}`}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-popup-open:bg-accent data-popup-open:text-foreground",
          className,
        )}
        data-slot="sap-object-action-menu-trigger"
        disabled={disabled}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        type="button"
      >
        <MoreHorizontalIcon aria-hidden className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className="dropdown-glass min-w-64 w-max max-w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-lg text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none transition-[transform,opacity] duration-120 data-ending-style:scale-97 data-starting-style:scale-97 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="sap-object-action-menu"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <div className="px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {objectType ? <SapObjectIcon type={objectType} /> : null}
                <span className="min-w-0 flex-1 truncate font-medium font-mono text-foreground text-xs">
                  {title}
                </span>
                {objectType ? (
                  <SapBadge size="sm" variant="outline">
                    {objectType}
                  </SapBadge>
                ) : null}
              </div>
              {subtitle ? (
                <p className="mt-0.5 truncate text-2xs text-muted-foreground">{subtitle}</p>
              ) : null}
            </div>

            {visibleMetadata.length > 0 ? (
              <dl className="grid grid-cols-2 gap-x-2 gap-y-1 border-border/50 border-t bg-muted/25 px-3 py-2">
                {visibleMetadata.map((item) => (
                  <div className="min-w-0" key={`${item.label}:${item.value}`}>
                    <dt className="truncate text-3xs text-muted-foreground">{item.label}</dt>
                    <dd
                      className={cn(
                        "truncate text-2xs text-foreground",
                        item.mono ? "font-mono" : undefined,
                      )}
                    >
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}

            {visibleGroups.map((group) => (
              <div className="border-border/50 border-t p-1" key={group.id}>
                {group.label ? (
                  <div className="flex items-center gap-2 px-2.5 py-1 font-medium text-muted-foreground text-xs">
                    <span className="shrink-0">{group.label}</span>
                    <span aria-hidden className="h-px flex-1 bg-border/50" />
                  </div>
                ) : null}
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        className={cn(
                          "flex min-h-7.5 w-full cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                          item.description ? "items-start" : "items-center",
                          item.tone === "danger"
                            ? "text-destructive-foreground hover:bg-destructive/10"
                            : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                        disabled={item.disabled}
                        key={item.id}
                        onClick={() => {
                          setOpen(false);
                          item.onSelect();
                        }}
                        // oxlint-disable-next-line t3code/no-native-title-tooltip -- exposes full action description on hover for disabled/compact menu items
                        title={item.description}
                        type="button"
                      >
                        {Icon ? (
                          <Icon
                            aria-hidden
                            className={cn(
                              "size-3.5 shrink-0",
                              item.description ? "mt-0.5" : undefined,
                              item.tone === "danger"
                                ? "text-destructive-foreground"
                                : "text-muted-foreground",
                            )}
                          />
                        ) : null}
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="min-w-0 truncate whitespace-nowrap">{item.label}</span>
                          {item.description ? (
                            <span className="whitespace-normal text-3xs text-muted-foreground leading-snug">
                              {item.description}
                            </span>
                          ) : null}
                        </span>
                        {item.badge ? (
                          <SapBadge size="sm" variant="secondary">
                            {item.badge}
                          </SapBadge>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            {footerSlot ? (
              <div className="border-border/50 border-t bg-muted/20 px-2.5 py-2">{footerSlot}</div>
            ) : null}

            {hint ? (
              <div
                className="whitespace-normal border-border/50 border-t px-2.5 py-2 text-2xs text-muted-foreground leading-snug"
                data-slot="sap-object-action-menu-hint"
              >
                {hint}
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
