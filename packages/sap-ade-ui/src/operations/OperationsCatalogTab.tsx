import { PlayIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  buildArgumentInput,
  isReadTool,
  operationName,
  paginateCode,
  splitOperationPayload,
  type Draft,
  type JsonValue,
  type Tool,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapField, SapSearchInput } from "../core/ui/SapInput";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTabs } from "../core/ui/SapTabs";
import { cn } from "../core/ui/cn";
import { SchemaArgumentForm } from "./SchemaArgumentForm";
import { operationErrorMessage as errorMessage } from "./errorText";

export type ToolGroup = "read" | "write";

export function filterOperations(
  tools: readonly Tool[],
  group: ToolGroup,
  query: string,
  selectedName = "",
): readonly Tool[] {
  const term = query.trim().toLocaleLowerCase();
  return tools.filter(
    (tool) =>
      isReadTool(tool) === (group === "read") &&
      (tool.name === selectedName ||
        !term ||
        `${operationName(tool.name)} ${tool.name}`.toLocaleLowerCase().includes(term)),
  );
}

function CodeBlock({
  code,
  className,
}: {
  readonly code: string;
  readonly className?: string | undefined;
}) {
  return (
    <pre
      className={cn(
        "max-h-72 min-w-0 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5 tabular-nums",
        className,
      )}
    >
      {code}
    </pre>
  );
}

function OperationResult({ name, data }: { readonly name: string; readonly data: JsonValue }) {
  const [page, setPage] = useState(0);
  const { diff, removedColumns, summary } = splitOperationPayload(data);
  const chunks = paginateCode(diff);
  const active = Math.min(page, Math.max(0, chunks.length - 1));
  const summaryJson = JSON.stringify(summary, null, 2);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {removedColumns.length > 0 ? (
        <SapAlert title="Будут удалены столбцы DDIC" tone="danger">
          При активации данные в этих столбцах могут быть потеряны.
          <CodeBlock className="mt-1.5" code={removedColumns.join("\n")} />
        </SapAlert>
      ) : null}
      {diff ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="font-medium text-foreground text-xs">Diff SAP · {name}</span>
          <CodeBlock code={chunks[active] ?? ""} />
          {chunks.length > 1 ? (
            <SapPagination onPageChange={setPage} page={active} pageCount={chunks.length} />
          ) : null}
        </div>
      ) : null}
      <SapCollapsible title="JSON">
        <CodeBlock code={summaryJson} />
      </SapCollapsible>
    </div>
  );
}

const emptyDraft: Draft = { fromFile: false, name: "", path: "", values: {} };

export interface OperationsCatalogTabProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly tools: readonly Tool[] | null;
  readonly onPrepared: () => void;
}

export function OperationsCatalogTab({
  client,
  workspaceId,
  tools,
  onPrepared,
}: OperationsCatalogTabProps) {
  const [group, setGroup] = useState<ToolGroup>("read");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ name: string; data: JsonValue } | null>(null);
  const mountedRef = useRef(true);
  const actionAbort = useRef<AbortController | null>(null);
  const catalog = tools ?? [];
  const available = useMemo(
    () => filterOperations(catalog, group, query, draft.name),
    [catalog, draft.name, group, query],
  );
  const selected = catalog.find((tool) => tool.name === draft.name);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight catalog operation when the tab unmounts
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbort.current?.abort();
    };
  }, []);

  const execute = (tool: Tool) => {
    if (busy) return;
    actionAbort.current?.abort();
    const controller = new AbortController();
    actionAbort.current = controller;
    setBusy(true);
    setError("");
    setResult(null);
    void (async () => {
      try {
        const input = { workspaceId, name: tool.name, ...buildArgumentInput(tool, draft) };
        if (isReadTool(tool)) {
          const data = await client.request("sap.operations.read", input, {
            signal: controller.signal,
            timeoutMs: 120_000,
          });
          if (!mountedRef.current || controller.signal.aborted) return;
          setResult({ data, name: operationName(tool.name) });
        } else {
          await client.request("sap.operations.prepare", input, {
            signal: controller.signal,
            timeoutMs: 120_000,
          });
          if (!mountedRef.current || controller.signal.aborted) return;
          onPrepared();
        }
      } catch (failure) {
        if (mountedRef.current && !controller.signal.aborted) {
          setError(errorMessage(failure, "Не удалось выполнить операцию SAP."));
        }
      } finally {
        if (actionAbort.current === controller) actionAbort.current = null;
        if (mountedRef.current) setBusy(false);
      }
    })();
  };

  if (tools === null) {
    return <SapEmptyState compact description="Загружаем каталог операций." title="Каталог SAP" />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5">
      <div className="flex min-w-0 items-center">
        <SapTabs
          ariaLabel="Группа операций"
          className="rounded-lg bg-input/40"
          items={[
            { id: "read", label: "Чтение и проверка" },
            { id: "write", label: "Изменения с подтверждением" },
          ]}
          onValueChange={(id) => {
            setGroup(id as ToolGroup);
            setDraft(emptyDraft);
            setResult(null);
            setError("");
          }}
          size="sm"
          value={group}
        />
      </div>

      <SapSearchInput
        aria-label="Поиск операции"
        className="h-7 rounded-md text-xs sm:h-7"
        onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder="Поиск по названию или ID"
        value={query}
      />

      <SapField hint={`${available.length} из ${catalog.length} операций`} label="Операция SAP">
        <SapSelect
          ariaLabel="Операция SAP"
          className="[&_select]:h-7 [&_select]:rounded-md [&_select]:text-xs"
          disabled={busy}
          onValueChange={(name) => {
            setDraft({ ...emptyDraft, name });
            setResult(null);
            setError("");
          }}
          options={available.map((tool) => ({
            label: `${operationName(tool.name)} · ${tool.name}`,
            value: tool.name,
          }))}
          placeholder={available.length ? "Выберите операцию" : "Совпадений нет"}
          value={draft.name}
        />
      </SapField>

      {selected ? (
        <div className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border/60 bg-card/40 p-3">
          <div className="flex min-w-0 items-center gap-1.5 border-border/50 border-b pb-2">
            <SapBadge size="sm" variant={isReadTool(selected) ? "outline" : "warning"}>
              {isReadTool(selected) ? "Чтение и проверка" : "Изменение с подтверждением"}
            </SapBadge>
            <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
              {selected.name}
            </span>
          </div>
          <SchemaArgumentForm
            disabled={busy}
            draft={draft}
            onChange={(next) => {
              setDraft(next);
              setError("");
            }}
            tool={selected}
          />
          <SapCollapsible title="Документация операции">
            <div className="flex min-w-0 flex-col gap-2">
              <p className="text-muted-foreground text-xs">{selected.description}</p>
              <CodeBlock code={JSON.stringify(selected.inputSchema, null, 2)} />
            </div>
          </SapCollapsible>
          <div className="flex justify-end border-border/50 border-t pt-2">
            <SapButton
              disabled={busy}
              loading={busy}
              onClick={() => execute(selected)}
              size="sm"
              variant={isReadTool(selected) ? "outline" : "default"}
            >
              <PlayIcon aria-hidden />
              {isReadTool(selected) ? "Выполнить" : "Подготовить план"}
            </SapButton>
          </div>
        </div>
      ) : (
        <SapEmptyState
          compact
          description="Выберите операцию из каталога или измените фильтр."
          title="Операция не выбрана"
        />
      )}

      {error ? (
        <SapAlert title="Операция не выполнена" tone="danger">
          {error}
        </SapAlert>
      ) : null}

      {result ? <OperationResult data={result.data} name={result.name} /> : null}
    </div>
  );
}
