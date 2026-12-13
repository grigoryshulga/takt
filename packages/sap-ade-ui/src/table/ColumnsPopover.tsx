import type { TableField } from "../core/models";
import { SapButton } from "../core/ui/SapButton";

export interface ColumnsPopoverProps {
  readonly fields: readonly TableField[];
  readonly columns: readonly string[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggle: (name: string, checked: boolean) => void;
}

export function ColumnsPopover({
  fields,
  columns,
  open,
  onOpenChange,
  onToggle,
}: ColumnsPopoverProps) {
  const chosen = new Set(columns);
  return (
    <div className="relative">
      <SapButton
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        size="xs"
        variant="outline"
      >
        {`Столбцы (${columns.length})`}
      </SapButton>
      {open ? (
        <div className="dropdown-glass absolute right-0 z-30 mt-1 max-h-72 w-56 overflow-y-auto scrollbar-gutter-both rounded-lg p-1.5 shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]">
          <div className="flex min-w-0 flex-col gap-0.5">
            {fields.map((field) => {
              const name = field.fieldname;
              const checked = chosen.has(name);
              const disableUncheck = checked && columns.length <= 1;
              return (
                <label
                  className="flex min-h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent/60"
                  key={name}
                >
                  <input
                    checked={checked}
                    className="size-3.5 shrink-0 rounded-[.25rem] border border-input accent-primary"
                    disabled={disableUncheck}
                    onChange={(event) => onToggle(name, event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs">{name}</span>
                  {field.keyflag === "X" ? (
                    <span aria-label="Ключевое поле" className="shrink-0 text-warning-foreground">
                      ★
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
          {fields.length === 0 ? (
            <p className="px-1.5 py-1 text-muted-foreground text-2xs">Полей нет.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
