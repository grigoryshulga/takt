import { structureFields, typedField, type TableSnapshot } from "../core/models";

export interface TableStructureGridProps {
  readonly snapshot: TableSnapshot;
  readonly filter: string;
}

export function TableStructureGrid({ snapshot, filter }: TableStructureGridProps) {
  const fields = structureFields(snapshot, filter);
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-card text-left text-muted-foreground text-2xs">
          <tr>
            <th className="px-1.5 py-1 font-medium">Поле</th>
            <th className="px-1.5 py-1 font-medium">Тип</th>
            <th className="px-1.5 py-1 font-medium">Домен</th>
            <th className="px-1.5 py-1 font-medium">Описание</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr className="border-border/64 border-t" key={field.fieldname}>
              <td className="whitespace-nowrap px-1.5 py-1 font-mono">
                {field.keyflag === "X" ? (
                  <span aria-label="Ключевое поле" className="mr-1 text-warning-foreground">
                    ★
                  </span>
                ) : null}
                {field.fieldname}
              </td>
              <td className="whitespace-nowrap px-1.5 py-1 font-mono text-muted-foreground">
                {typedField(field)}
              </td>
              <td className="px-1.5 py-1 font-mono text-muted-foreground">
                {field.domname || "-"}
              </td>
              <td className="px-1.5 py-1">{field.description || "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {fields.length === 0 ? (
        <p className="px-2 py-3 text-muted-foreground text-xs">
          {snapshot.definition ? "Полей нет." : "Структура ещё не загружена."}
        </p>
      ) : null}
    </div>
  );
}
