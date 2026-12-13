import { structureFields, typedField, type TableSnapshot } from "../core/models";

export interface TableStructureGridProps {
  readonly snapshot: TableSnapshot;
  readonly filter: string;
}

export function TableStructureGrid({ snapshot, filter }: TableStructureGridProps) {
  const fields = structureFields(snapshot, filter);
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table className="w-full caption-bottom border-collapse text-2xs">
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left font-medium text-3xs text-muted-foreground backdrop-blur-xs">
          <tr>
            <th className="h-7 px-2.5 align-middle font-medium">Поле</th>
            <th className="h-7 px-2.5 align-middle font-medium">Тип</th>
            <th className="h-7 px-2.5 align-middle font-medium">Домен</th>
            <th className="h-7 px-2.5 align-middle font-medium">Описание</th>
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {fields.map((field) => (
            <tr
              className="border-border/45 border-b transition-colors hover:bg-muted/45"
              key={field.fieldname}
            >
              <td
                className={`whitespace-nowrap px-2.5 py-1.5 align-middle font-mono font-medium ${
                  field.keyflag === "X" ? "text-brand-accent" : "text-foreground"
                }`}
              >
                {field.fieldname}
                {field.keyflag === "X" ? (
                  <span aria-label="Ключевое поле" className="ml-1 text-brand-accent">
                    *
                  </span>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-2.5 py-1.5 align-middle font-mono text-[var(--sap-obj-intf)] tabular-nums">
                {typedField(field)}
              </td>
              <td className="px-2.5 py-1.5 align-middle font-mono text-muted-foreground">
                {field.domname || "-"}
              </td>
              <td className="px-2.5 py-1.5 align-middle text-muted-foreground">
                {field.description || "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {fields.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground text-xs">
          {snapshot.definition ? "Полей нет." : "Структура ещё не загружена."}
        </p>
      ) : null}
    </div>
  );
}
