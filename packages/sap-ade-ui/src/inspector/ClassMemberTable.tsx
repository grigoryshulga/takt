import { CheckIcon, CopyIcon } from "lucide-react";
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
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";

export interface ClassMemberTableProps {
  readonly overview: ClassOverview;
  readonly kind: "ATTRIBUTE" | "TYPE" | "EVENT" | "ALIAS";
  readonly items: readonly ClassMember[];
  readonly totalCount: number;
  readonly selectedName: string;
  readonly onSelect: (name: string) => void;
  readonly onNavigateInterface?: ((interfaceName: string) => void) | undefined;
}

const exposureVariant = (e: string | null | undefined) => {
  const u = String(e ?? "").toUpperCase();
  return u === "PUBLIC"
    ? ("success" as const)
    : u === "PROTECTED"
      ? ("warning" as const)
      : ("secondary" as const);
};

export function ClassMemberTable({
  overview,
  kind,
  items,
  totalCount,
  selectedName,
  onSelect,
  onNavigateInterface,
}: ClassMemberTableProps) {
  const [copiedKey, setCopiedKey] = useState("");
  if (items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-border/50 bg-card/20 p-6 text-muted-foreground text-xs">
        {totalCount > 0 ? "Совпадений по фильтру нет." : "Записей в этой секции нет."}
      </div>
    );
  }
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border border-border/60 bg-card/30">
      <table
        className="w-full caption-bottom border-collapse text-2xs"
        data-slot="class-member-table"
      >
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left text-muted-foreground">
          <tr>
            <th className="h-7 px-2.5 font-medium">Имя</th>
            <th className="h-7 w-16 px-2 font-medium">Область</th>
            <th className="h-7 px-2.5 font-medium">
              {kind === "ALIAS" ? "Цель" : "Тип / Декларация"}
            </th>
            <th className="h-7 px-2.5 font-medium">Описание</th>
            <th className="h-7 w-10 px-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40">
          {items.map((m) => {
            const flags = classMemberFlags(m);
            const exp = memberExposureShort(m.exposure);
            const key = `${m.kind ?? ""}:${m.name}`;
            const active = selectedName.toUpperCase() === m.name.toUpperCase();
            return (
              <tr
                className={cn(
                  "cursor-pointer transition-colors",
                  active ? "bg-accent" : "hover:bg-accent/40",
                )}
                key={key}
                onClick={() => onSelect(m.name)}
              >
                <td className="px-2.5 py-1.5 font-mono font-medium">
                  {flags.interfaceName && onNavigateInterface ? (
                    <button
                      className="cursor-pointer text-primary hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNavigateInterface(flags.interfaceName!);
                      }}
                      type="button"
                    >
                      {m.name}
                    </button>
                  ) : (
                    m.name
                  )}
                </td>
                <td className="px-2 py-1.5">
                  {exp ? (
                    <SapBadge size="sm" variant={exposureVariant(m.exposure)}>
                      {exp}
                    </SapBadge>
                  ) : null}
                </td>
                <td className="max-w-64 truncate px-2.5 py-1.5 font-mono text-muted-foreground">
                  {memberTypeSummary(m) || memberDeclaration(overview, m)}
                </td>
                <td className="max-w-56 truncate px-2.5 py-1.5 text-muted-foreground">
                  {m.description || "-"}
                </td>
                <td className="px-2 py-1.5 text-right">
                  <button
                    aria-label="Копировать объявление"
                    className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      void copyToClipboard(memberDeclaration(overview, m)).then((ok) => {
                        if (!ok) return;
                        setCopiedKey(key);
                        window.setTimeout(() => setCopiedKey((c) => (c === key ? "" : c)), 1500);
                      });
                    }}
                    type="button"
                  >
                    {copiedKey === key ? (
                      <CheckIcon aria-hidden className="size-3" />
                    ) : (
                      <CopyIcon aria-hidden className="size-3" />
                    )}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
