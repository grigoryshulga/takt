// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { CheckIcon, CopyIcon, FileCode2Icon } from "lucide-react";
import { useState } from "react";
import {
  classMemberFlags,
  memberDeclaration,
  memberExposureShort,
  memberTypeSummary,
  type ClassMember,
  type ClassOverview,
} from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { InlineDescriptionCell, type ClassDescriptionsController } from "./ClassDescriptionsEditor";

export interface ClassMemberTableProps {
  readonly overview: ClassOverview;
  readonly kind: "ATTRIBUTE" | "TYPE" | "EVENT" | "ALIAS";
  readonly items: readonly ClassMember[];
  readonly totalCount: number;
  readonly selectedName: string;
  readonly onSelect: (name: string) => void;
  readonly onNavigateInterface?: ((interfaceName: string) => void) | undefined;
  readonly descriptions?: ClassDescriptionsController | undefined;
}

function exposureBadgeVariant(exposure: string | null | undefined) {
  const upper = String(exposure ?? "").toUpperCase();
  if (upper === "PUBLIC") return "success" as const;
  if (upper === "PROTECTED") return "warning" as const;
  if (upper === "PRIVATE") return "secondary" as const;
  return "outline" as const;
}

export function ClassMemberTable({
  overview,
  kind,
  items,
  totalCount,
  selectedName,
  onSelect,
  onNavigateInterface,
  descriptions,
}: ClassMemberTableProps) {
  const [copiedKey, setCopiedKey] = useState("");

  const handleCopy = (key: string, text: string) => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? "" : current));
      }, 1500);
    });
  };

  if (items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-border/50 bg-card/20 p-6 text-muted-foreground text-xs">
        {totalCount > 0 ? "Совпадений по фильтру нет." : "Записей в этой секции нет."}
      </div>
    );
  }

  const declarationColumnLabel = kind === "ALIAS" ? "Цель / Target" : "Тип / Декларация";

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border border-border/60 bg-card/30">
      <table
        className="w-full caption-bottom border-collapse text-2xs"
        data-slot="class-member-table"
      >
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left text-muted-foreground backdrop-blur-xs">
          <tr>
            <th className="h-7 px-2.5 font-medium">Имя</th>
            <th className="h-7 w-16 px-2 font-medium">Область</th>
            <th className="h-7 w-32 px-2 font-medium">Модификаторы</th>
            <th className="h-7 px-2.5 font-medium">{declarationColumnLabel}</th>
            <th className="h-7 px-2.5 font-medium">Описание</th>
            <th className="h-7 w-16 px-2 text-right font-medium">
              <span className="sr-only">Копировать</span>
            </th>
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {items.map((member) => {
            const flags = classMemberFlags(member);
            const exposureShort = memberExposureShort(member.exposure);
            const typeSummary = memberTypeSummary(member);
            const fullDeclaration = memberDeclaration(overview, member);
            const rowKey = `${member.kind ?? kind}:${member.exposure ?? ""}:${member.name}`;
            const active = selectedName === member.name;
            const nameCopyKey = `name:${rowKey}`;
            const declCopyKey = `decl:${rowKey}`;

            return (
              <tr
                className={cn(
                  "group border-border/45 border-b transition-colors",
                  active ? "bg-accent text-foreground" : "hover:bg-muted/45",
                )}
                data-selected={active || undefined}
                key={rowKey}
                onClick={() => onSelect(member.name)}
              >
                <td className="max-w-52 px-2.5 py-1.5 align-top font-mono font-medium text-foreground">
                  <div className="truncate">{member.name}</div>
                </td>
                <td className="px-2 py-1.5 align-top">
                  {exposureShort ? (
                    <SapBadge size="sm" variant={exposureBadgeVariant(member.exposure)}>
                      {exposureShort}
                    </SapBadge>
                  ) : (
                    <span className="text-muted-foreground">-</span>
                  )}
                </td>
                <td className="px-2 py-1.5 align-top">
                  <div className="flex flex-wrap items-center gap-1">
                    {flags.isStatic ? (
                      <SapBadge size="sm" variant="info">
                        STATIC
                      </SapBadge>
                    ) : null}
                    {flags.isReadOnly ? (
                      <SapBadge size="sm" variant="outline">
                        READ-ONLY
                      </SapBadge>
                    ) : null}
                    {flags.isConstant ? (
                      <SapBadge size="sm" variant="warning">
                        CONST
                      </SapBadge>
                    ) : null}
                    {flags.isInterface && flags.interfaceName ? (
                      onNavigateInterface ? (
                        <SapTooltip label={`Открыть интерфейс ${flags.interfaceName}`}>
                          <button
                            className="cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={(event) => {
                              event.stopPropagation();
                              onNavigateInterface(flags.interfaceName!);
                            }}
                            type="button"
                          >
                            <SapBadge size="sm" variant="outline">
                              INTF
                            </SapBadge>
                          </button>
                        </SapTooltip>
                      ) : (
                        <SapBadge size="sm" variant="outline">
                          INTF
                        </SapBadge>
                      )
                    ) : null}
                    {!flags.isStatic &&
                    !flags.isReadOnly &&
                    !flags.isConstant &&
                    !flags.isInterface ? (
                      <span className="text-muted-foreground/60">-</span>
                    ) : null}
                  </div>
                </td>
                <td className="max-w-72 px-2.5 py-1.5 align-top font-mono text-[var(--sap-obj-intf)]">
                  <SapTooltip label={fullDeclaration}>
                    <div className="truncate">{typeSummary}</div>
                  </SapTooltip>
                </td>
                <td className="max-w-64 px-2.5 py-1.5 align-top text-foreground/90">
                  {descriptions && kind !== "ALIAS" && descriptions.state.data !== null ? (
                    <InlineDescriptionCell
                      ariaLabel={`Описание ${kind} ${member.name}`}
                      dirty={descriptions.isComponentDirty(kind, member.name)}
                      editable={descriptions.canEditComponent(kind, member.name)}
                      onChange={(value) =>
                        descriptions.setComponentDescription(kind, member.name, value)
                      }
                      readOnlyReason={
                        descriptions.canEditComponent(kind, member.name)
                          ? null
                          : descriptions.getComponentReadOnlyReason(kind, member.name)
                      }
                      value={descriptions.getComponentValue(
                        kind,
                        member.name,
                        member.description ?? undefined,
                      )}
                    />
                  ) : (
                    <div className="truncate">
                      {member.description?.trim() || (
                        <span className="text-muted-foreground/60">-</span>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1 align-top text-right">
                  <div className="inline-flex items-center justify-end gap-0.5">
                    <SapTooltip label="Копировать имя">
                      <button
                        aria-label={`Копировать имя ${member.name}`}
                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCopy(nameCopyKey, member.name);
                        }}
                        type="button"
                      >
                        {copiedKey === nameCopyKey ? (
                          <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                        ) : (
                          <CopyIcon aria-hidden className="size-3" />
                        )}
                      </button>
                    </SapTooltip>
                    <SapTooltip label="Копировать декларацию">
                      <button
                        aria-label={`Копировать декларацию ${member.name}`}
                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCopy(declCopyKey, fullDeclaration);
                        }}
                        type="button"
                      >
                        {copiedKey === declCopyKey ? (
                          <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                        ) : (
                          <FileCode2Icon aria-hidden className="size-3" />
                        )}
                      </button>
                    </SapTooltip>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
