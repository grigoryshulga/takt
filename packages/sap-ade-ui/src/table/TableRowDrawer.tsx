import { FilterIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { abapRowValue, cellText, returnedFields, type TableSnapshot } from "../core/models";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { copyToClipboard } from "../core/ui/fileActions";

export function formatAbapWhereCondition(fieldname: string, rawValue: unknown): string {
  const field = fieldname.trim().toUpperCase();
  const text = rawValue === null || rawValue === undefined ? "" : String(rawValue);
  const escaped = text.replace(/'/g, "''");
  return `${field} = '${escaped}'`;
}

export interface TableRowDrawerProps {
  readonly snapshot: TableSnapshot;
  readonly row: Readonly<Record<string, unknown>>;
  readonly onClose: () => void;
  readonly onFilterWhere?: ((whereClause: string) => void) | undefined;
}

export function TableRowDrawer({ snapshot, row, onClose, onFilterWhere }: TableRowDrawerProps) {
  const [copied, setCopied] = useState<{
    readonly row: Readonly<Record<string, unknown>>;
    readonly kind: "abap" | "tsv";
  } | null>(null);
  const fields = returnedFields(snapshot);
  const copiedKind = copied?.row === row ? copied.kind : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the row drawer from a global Escape key listener while it is mounted
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const copyAbap = async () => {
    const ok = await copyToClipboard(abapRowValue(fields, row));
    setCopied(ok ? { row, kind: "abap" } : null);
  };

  const copyTsv = async () => {
    const ok = await copyToClipboard(
      fields.map((field) => String(row[field.fieldname] ?? "")).join("\t"),
    );
    setCopied(ok ? { row, kind: "tsv" } : null);
  };

  return (
    <aside
      className="flex max-h-[45%] min-h-0 min-w-0 shrink-0 flex-col gap-2 border-border/60 border-t bg-card/90 px-3.5 py-2.5 surface-glass"
      data-slot="sap-table-row-drawer"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex h-5 shrink-0 items-center rounded-sm bg-accent px-1.5 font-medium font-mono text-3xs text-accent-foreground leading-none">
          Строка
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-3xs text-muted-foreground tabular-nums">
          {fields.length > 0 ? `${fields.length} полей` : ""}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <SapButton onClick={() => void copyAbap()} size="xs" variant="ghost">
            {copiedKind === "abap" ? "ABAP скопирован" : "ABAP VALUE"}
          </SapButton>
          <SapButton onClick={() => void copyTsv()} size="xs" variant="outline">
            {copiedKind === "tsv" ? "Строка скопирована" : "Копировать TSV"}
          </SapButton>
          <SapIconButton icon={XIcon} label="Закрыть строку" onClick={onClose} size="icon-sm" />
        </div>
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
          {fields.map((field) => {
            const rawValue = row[field.fieldname];
            const clause = formatAbapWhereCondition(field.fieldname, rawValue);
            return (
              <div className="group contents" key={field.fieldname}>
                <dt className="min-w-0 truncate font-mono text-muted-foreground text-2xs">
                  {field.fieldname}
                </dt>
                <dd className="min-w-0 break-words font-mono text-2xs tabular-nums">
                  {cellText(rawValue) || "-"}
                </dd>
                <div className="flex shrink-0 items-center">
                  {onFilterWhere ? (
                    <SapIconButton
                      className="size-5 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                      icon={FilterIcon}
                      label={`Фильтр WHERE: ${clause}`}
                      onClick={() => onFilterWhere(clause)}
                      size="icon-sm"
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </dl>
      </div>
    </aside>
  );
}
