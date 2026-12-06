import {
  fieldKind,
  fieldName,
  type Draft,
  type JsonValue,
  type Schema,
  type Tool,
} from "../core/models";
import { SapField, SapInput, SapTextarea } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";

export interface SchemaArgumentFormProps {
  readonly tool: Tool;
  readonly draft: Draft;
  readonly disabled: boolean;
  readonly onChange: (draft: Draft) => void;
}

const compactSelectClass = "[&_select]:h-7 [&_select]:rounded-md [&_select]:text-xs";
const compactInputClass = "h-7 rounded-md text-xs sm:h-7";

function defaultValueLabel(value: JsonValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function ArgumentField({
  disabled,
  name,
  required,
  schema,
  value,
  onChange,
}: {
  readonly disabled: boolean;
  readonly name: string;
  readonly required: boolean;
  readonly schema: Schema;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const kind = fieldKind(schema);
  const label = fieldName(name);
  const fallback = defaultValueLabel(schema.default);
  if (kind === "enum" || kind === "boolean") {
    const options =
      kind === "enum"
        ? (schema.enum ?? []).map((item) => ({ label: String(item), value: String(item) }))
        : [
            { label: "Да", value: "true" },
            { label: "Нет", value: "false" },
          ];
    return (
      <SapField hint={schema.description} label={label}>
        <SapSelect
          ariaLabel={label}
          className={compactSelectClass}
          disabled={disabled}
          onValueChange={onChange}
          options={[{ label: required ? "Выберите значение" : "Не задано", value: "" }, ...options]}
          value={value}
        />
      </SapField>
    );
  }
  if (kind === "json" || name === "source") {
    return (
      <SapField hint={schema.description ?? `${name} · JSON`} label={label}>
        <SapTextarea
          aria-label={label}
          className="rounded-md bg-code font-mono text-xs"
          disabled={disabled}
          mono
          onChange={(event) => onChange(event.currentTarget.value)}
          placeholder={
            schema.type === "array" ? "[…]" : schema.type === "object" ? "{…}" : undefined
          }
          rows={5}
          value={value}
        />
      </SapField>
    );
  }
  return (
    <SapField hint={schema.description} label={label}>
      <SapInput
        aria-label={label}
        className={compactInputClass}
        disabled={disabled}
        maxLength={schema.maxLength}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={fallback === undefined ? undefined : `По умолчанию: ${fallback}`}
        value={value}
      />
    </SapField>
  );
}

export function SchemaArgumentForm({ tool, draft, disabled, onChange }: SchemaArgumentFormProps) {
  const properties = tool.inputSchema.properties ?? {};
  const required = tool.inputSchema.required ?? [];
  const order = [...new Set([...required, ...Object.keys(properties)])];
  const fromFile = draft.fromFile;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SapField label="Источник аргументов">
        <SapSelect
          ariaLabel="Источник аргументов"
          className={compactSelectClass}
          disabled={disabled}
          onValueChange={(value) => onChange({ ...draft, fromFile: value === "file" })}
          options={[
            { label: "Форма", value: "form" },
            { label: "JSON-файл в worktree", value: "file" },
          ]}
          value={fromFile ? "file" : "form"}
        />
      </SapField>
      {fromFile ? (
        <SapField hint="Путь относительно корня worktree." label="Путь к JSON-файлу">
          <SapInput
            aria-label="Путь к JSON-файлу"
            className={`${compactInputClass} font-mono`}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, path: event.currentTarget.value })}
            placeholder="sap/operation.json"
            value={draft.path}
          />
        </SapField>
      ) : (
        order.map((name) => {
          const schema = properties[name];
          if (!schema) return null;
          return (
            <ArgumentField
              disabled={disabled}
              key={name}
              name={name}
              onChange={(value) =>
                onChange({ ...draft, values: { ...draft.values, [name]: value } })
              }
              required={required.includes(name)}
              schema={schema}
              value={draft.values[name] ?? ""}
            />
          );
        })
      )}
    </div>
  );
}
