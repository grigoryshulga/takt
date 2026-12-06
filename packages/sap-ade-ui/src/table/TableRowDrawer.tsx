import { BracesIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { abapRowValue, cellText, returnedFields, type TableSnapshot } from "../core/models";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { copyToClipboard } from "../core/ui/fileActions";

export interface TableRowDrawerProps {
  readonly snapshot: TableSnapshot;
  readonly row: Readonly<Record<string, unknown>>;
  readonly onClose: () => void;
}

export function TableRowDrawer({ snapshot, row, onClose }: TableRowDrawerProps) {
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
    <aside className="flex min-h-0 w-[46%] min-w-0 shrink-0 flex-col gap-1.5 border-border/64 border-l pl-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="font-medium text-xs">Строка</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">
          {fields.length > 0 ? `${fields.length} полей` : ""}
        </span>
        <SapIconButton icon={XIcon} label="Закрыть строку" onClick={onClose} size="icon-sm" />
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
          {fields.map((field) => (
            <div className="contents" key={field.fieldname}>
              <dt className="min-w-0 truncate font-mono text-muted-foreground text-2xs">
                {field.fieldname}
              </dt>
              <dd className="min-w-0 break-words font-mono text-2xs">
                {cellText(row[field.fieldname])}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1">
        <SapButton onClick={() => void copyAbap()} size="xs" variant="ghost">
          <BracesIcon aria-hidden />
          {copiedKind === "abap" ? "ABAP скопирован" : "ABAP VALUE"}
        </SapButton>
        <SapButton onClick={() => void copyTsv()} size="xs" variant="outline">
          {copiedKind === "tsv" ? "Строка скопирована" : "Копировать TSV"}
        </SapButton>
      </div>
    </aside>
  );
}
