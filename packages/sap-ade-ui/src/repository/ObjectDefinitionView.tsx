import { ArrowLeftIcon, InfoIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { objectTypeCode, objectTypeName, typedField, type TableField } from "../core/models";
import type { SapMessageEntry, SapObjectDetails } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { pageOffset } from "./repositoryModel";

const definitionPageSize = 30;

export function definitionPageWindow(
  offset: number,
  total: number,
): { readonly page: number; readonly safeOffset: number; readonly pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(total / definitionPageSize));
  const page = Math.min(Math.floor(offset / definitionPageSize), pageCount - 1);
  return { page, safeOffset: pageOffset(page, definitionPageSize), pageCount };
}

const languageOptions = [
  { value: "R", label: "Русский (R)" },
  { value: "E", label: "Английский (E)" },
  { value: "custom", label: "Другой код SAP" },
];

export interface ObjectDefinitionViewProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly target: { readonly type: string; readonly name: string };
  readonly onClose: () => void;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось прочитать определение объекта SAP.";
}

function matchesField(field: TableField, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return `${field.fieldname} ${field.datatype ?? ""} ${field.domname ?? ""} ${field.description ?? ""}`
    .toLocaleLowerCase()
    .includes(needle);
}

function matchesMessage(message: SapMessageEntry, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return `${message.number} ${message.text}`.toLocaleLowerCase().includes(needle);
}

function rowColumns(rows: readonly Readonly<Record<string, unknown>>[]): string[] {
  const names = new Set<string>();
  for (const row of rows) {
    for (const name of Object.keys(row)) names.add(name);
  }
  return [...names];
}

function matchesRowValues(row: Readonly<Record<string, unknown>>, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return Object.values(row).some((value) =>
    String(value ?? "")
      .toLocaleLowerCase()
      .includes(needle),
  );
}

export function ObjectDefinitionView(props: ObjectDefinitionViewProps) {
  const [language, setLanguage] = useState("R");
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(props.target.type);
  return (
    <DefinitionBody
      client={props.client}
      key={`${props.workspaceId}:${objectType}:${props.target.name}:${nonce}`}
      language={language}
      onClose={props.onClose}
      onLanguageChange={setLanguage}
      onReload={() => setNonce((value) => value + 1)}
      target={props.target}
      workspaceId={props.workspaceId}
    />
  );
}

interface DefinitionBodyProps extends ObjectDefinitionViewProps {
  readonly language: string;
  readonly onLanguageChange: (language: string) => void;
  readonly onReload: () => void;
}

function DefinitionBody({
  workspaceId,
  client,
  target,
  onClose,
  language,
  onLanguageChange,
  onReload,
}: DefinitionBodyProps) {
  const objectType = objectTypeCode(target.type);
  const objectName = target.name;
  const isMessageClass = objectType === "MSAG";
  const requestedLanguage = isMessageClass ? language : undefined;
  const validLanguage = requestedLanguage === undefined || /^[A-Z0-9]$/.test(requestedLanguage);
  const [details, setDetails] = useState<SapObjectDetails | null>(null);
  const [pending, setPending] = useState(validLanguage);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [layout, setLayout] = useState<"table" | "kv">("table");
  const [offset, setOffset] = useState(0);
  const [languageMode, setLanguageMode] = useState(
    language === "R" || language === "E" ? language : "custom",
  );
  const [languageDraft, setLanguageDraft] = useState(
    language === "R" || language === "E" ? "" : language,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP dictionary definition for the inspected object from the RPC service
  useEffect(() => {
    if (!validLanguage) return;
    const controller = new AbortController();
    void client
      .request(
        "sap.objectDetails",
        {
          workspaceId,
          type: objectType,
          name: objectName,
          ...(requestedLanguage !== undefined ? { language: requestedLanguage } : {}),
        },
        {
          signal: controller.signal,
          timeoutMs: 60_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      )
      .then((data) => {
        if (controller.signal.aborted) return;
        setDetails(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause));
        setPending(false);
      });
    return () => controller.abort();
  }, [client, workspaceId, objectType, objectName, requestedLanguage, validLanguage]);

  const fields = details?.fields ?? [];
  const messages = details?.messages ?? [];
  const rows = details?.rows ?? [];
  const columns = rowColumns(rows);
  const filteredFields = fields.filter((field) => matchesField(field, filter));
  const filteredMessages = messages.filter((message) => matchesMessage(message, filter));
  const filteredRows = rows.filter((row) => matchesRowValues(row, filter));
  const total = isMessageClass
    ? filteredMessages.length
    : fields.length > 0
      ? filteredFields.length
      : filteredRows.length;
  const { page, safeOffset, pageCount } = definitionPageWindow(offset, total);
  const visibleFields = filteredFields.slice(safeOffset, safeOffset + definitionPageSize);
  const visibleMessages = filteredMessages.slice(safeOffset, safeOffset + definitionPageSize);
  const visibleRows = filteredRows.slice(safeOffset, safeOffset + definitionPageSize);
  const typeName = objectTypeName(details?.type ?? objectType) ?? "Объект SAP";
  const draftValid = /^[A-Z0-9]$/.test(languageDraft);
  const hasFields = !isMessageClass && fields.length > 0;
  const hasRows = !isMessageClass && fields.length === 0 && rows.length > 0;
  const hasRaw =
    !isMessageClass && fields.length === 0 && rows.length === 0 && details?.raw != null;

  const submitLanguage = () => {
    if (!draftValid) return;
    setLanguageMode("custom");
    setOffset(0);
    onLanguageChange(languageDraft);
  };

  const rowKeys = new Map<string, number>();
  const nextRowKey = (row: Readonly<Record<string, unknown>>): string => {
    const base = columns.map((column) => String(row[column] ?? "")).join("|");
    const occurrence = rowKeys.get(base) ?? 0;
    rowKeys.set(base, occurrence + 1);
    return `${base}:${occurrence}`;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 min-w-0 items-center gap-1.5 border-border/60 border-b bg-background px-2.5 py-1.5">
        <SapButton onClick={onClose} size="xs" variant="ghost">
          <ArrowLeftIcon aria-hidden />
          Назад
        </SapButton>
        <SapObjectIcon type={details?.type ?? objectType} />
        <SapBadge className="font-mono" size="sm" variant="outline">
          {details?.type ?? objectType}
        </SapBadge>
        <span className="min-w-0 truncate font-mono font-semibold text-xs">{objectName}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">{typeName}</span>
        <SapButton
          aria-label="Закрыть определение"
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <XIcon aria-hidden />
        </SapButton>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
        {details?.description ? (
          <p className="text-muted-foreground text-xs">{details.description}</p>
        ) : null}

        {isMessageClass ? (
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <SapSelect
              ariaLabel="Язык сообщений"
              className="w-44"
              onValueChange={(value) => {
                if (value === "custom") {
                  setLanguageMode("custom");
                  return;
                }
                setLanguageMode(value);
                setOffset(0);
                onLanguageChange(value);
              }}
              options={languageOptions}
              value={languageMode}
            />
            {languageMode === "custom" ? (
              <>
                <SapInput
                  aria-label="Код языка SAP"
                  className="w-20"
                  maxLength={1}
                  onChange={(event) => setLanguageDraft(event.currentTarget.value.toUpperCase())}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    submitLanguage();
                  }}
                  placeholder="E"
                  value={languageDraft}
                />
                <SapButton
                  disabled={!draftValid}
                  onClick={submitLanguage}
                  size="sm"
                  variant="outline"
                >
                  Загрузить сообщения
                </SapButton>
              </>
            ) : null}
          </div>
        ) : null}

        {pending ? <SapSkeleton className="h-3 w-44" label="Читаем определение из SAP" /> : null}

        {error ? (
          <SapAlert
            action={
              <SapButton onClick={onReload} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            title="Не удалось прочитать объект"
            tone="danger"
          >
            {error}
          </SapAlert>
        ) : null}

        {details &&
        (isMessageClass ? messages.length > 0 : fields.length > 0 || rows.length > 0) ? (
          <SapSearchInput
            aria-label={
              isMessageClass
                ? "Поиск по сообщениям"
                : hasRows
                  ? "Поиск по значениям"
                  : "Поиск по полям"
            }
            className="h-7 rounded-md text-xs sm:h-7"
            onChange={(event) => {
              setFilter(event.currentTarget.value);
              setOffset(0);
            }}
            placeholder={
              isMessageClass
                ? "Поиск по сообщениям"
                : hasRows
                  ? "Поиск по значениям"
                  : "Поиск по полям"
            }
            value={filter}
          />
        ) : null}

        {hasFields || hasRows ? (
          <div className="flex min-w-0 items-center justify-end gap-1">
            <SapButton
              onClick={() => setLayout(layout === "table" ? "kv" : "table")}
              size="xs"
              variant="ghost"
            >
              {layout === "table" ? "Ключ-значение" : "Таблица"}
            </SapButton>
          </div>
        ) : null}

        <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
          {isMessageClass ? (
            visibleMessages.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1">
                {visibleMessages.map((message) => (
                  <div className="flex min-w-0 items-baseline gap-2" key={message.number}>
                    <span className="shrink-0 font-mono font-semibold text-xs">
                      {message.number}
                    </span>
                    <span className="min-w-0 text-xs">{message.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <SapEmptyState
                compact
                description={
                  details
                    ? "На выбранном языке сообщений нет."
                    : "Определение класса сообщений ещё не загружено."
                }
                icon={InfoIcon}
                title="Сообщений нет"
              />
            )
          ) : hasFields ? (
            visibleFields.length === 0 ? (
              <SapEmptyState
                compact
                description="Фильтр не нашёл полей в определении объекта."
                title="Полей нет"
              />
            ) : layout === "table" ? (
              <table className="w-full caption-bottom border-collapse text-xs">
                <thead className="sticky top-0 border-border/60 border-b bg-background/95 text-left text-muted-foreground text-2xs backdrop-blur-xs">
                  <tr>
                    <th className="h-8 px-2 font-medium">Поле</th>
                    <th className="h-8 px-2 font-medium">Тип</th>
                    <th className="h-8 px-2 font-medium">Домен</th>
                    <th className="h-8 px-2 font-medium">Описание</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleFields.map((field) => (
                    <tr
                      className="border-border/50 border-b transition-colors last:border-b-0 hover:bg-muted/50"
                      key={field.fieldname}
                    >
                      <td className="px-2 py-1.5 font-mono">
                        {field.keyflag === "X" ? (
                          <span aria-label="Ключевое поле" className="mr-1 text-warning-foreground">
                            ★
                          </span>
                        ) : null}
                        {field.fieldname}
                      </td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">
                        {typedField(field)}
                      </td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">
                        {field.domname || "-"}
                      </td>
                      <td className="px-2 py-1.5">{field.description || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="flex min-w-0 flex-col gap-1.5">
                {visibleFields.map((field) => (
                  <div
                    className="min-w-0 rounded-xl border border-border/60 bg-card/40 p-2"
                    key={field.fieldname}
                  >
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="font-mono font-semibold text-xs">{field.fieldname}</span>
                      <span className="font-mono text-muted-foreground text-2xs">
                        {typedField(field)}
                      </span>
                      {field.keyflag === "X" ? (
                        <span className="text-warning-foreground text-2xs">★ ключ</span>
                      ) : null}
                    </div>
                    {field.description ? (
                      <p className="mt-0.5 text-muted-foreground text-2xs">{field.description}</p>
                    ) : null}
                    {field.domname ? (
                      <p className="mt-0.5 font-mono text-muted-foreground text-2xs">
                        {`Домен ${field.domname}`}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            )
          ) : hasRows ? (
            visibleRows.length === 0 ? (
              <SapEmptyState
                compact
                description="Фильтр не нашёл значений в определении объекта."
                title="Значений нет"
              />
            ) : layout === "table" ? (
              <table className="w-full caption-bottom border-collapse text-xs">
                <thead className="sticky top-0 border-border/60 border-b bg-background/95 text-left text-muted-foreground text-2xs backdrop-blur-xs">
                  <tr>
                    {columns.map((column) => (
                      <th className="h-8 px-2 font-medium" key={column}>
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr
                      className="border-border/50 border-b transition-colors last:border-b-0 hover:bg-muted/50"
                      key={nextRowKey(row)}
                    >
                      {columns.map((column) => (
                        <td className="px-2 py-1.5 font-mono tabular-nums" key={column}>
                          {String(row[column] ?? "") || "-"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="flex min-w-0 flex-col gap-1.5">
                {visibleRows.map((row) => (
                  <div
                    className="min-w-0 rounded-xl border border-border/60 bg-card/40 p-2"
                    key={nextRowKey(row)}
                  >
                    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                      {columns.map((column) => (
                        <div className="contents" key={column}>
                          <dt className="min-w-0 pr-2 font-mono text-muted-foreground text-2xs">
                            {column}
                          </dt>
                          <dd className="min-w-0 break-words font-mono text-2xs">
                            {String(row[column] ?? "") || "-"}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            )
          ) : hasRaw ? (
            <pre className="min-w-0 overflow-x-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs">
              {JSON.stringify(details?.raw, null, 2)}
            </pre>
          ) : (
            <SapEmptyState
              compact
              description={
                details
                  ? "В определении нет полей, значений или необработанных данных."
                  : "Определение объекта ещё не загружено."
              }
              icon={InfoIcon}
              title="Данных нет"
            />
          )}
        </div>

        {total > definitionPageSize ? (
          <SapPagination
            onPageChange={(next) => setOffset(pageOffset(next, definitionPageSize))}
            page={page}
            pageCount={pageCount}
            pageSize={definitionPageSize}
            total={total}
          />
        ) : null}
      </div>
    </div>
  );
}
