import { ArrowLeftIcon, InfoIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { objectTypeCode, objectTypeName } from "../core/models";
import type { SapObjectDetails, SapObjectDetailsEntry } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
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

function matchesEntry(entry: SapObjectDetailsEntry, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return `${entry.name} ${entry.detail} ${entry.description}`.toLocaleLowerCase().includes(needle);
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

interface FlatSectionRow {
  readonly sectionTitle: string;
  readonly entry: SapObjectDetailsEntry;
  readonly index: number;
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
          object: { type: objectType, name: objectName },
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

  const attributes = Array.isArray(details?.attributes) ? details.attributes : [];
  const sections = Array.isArray(details?.sections) ? details.sections : [];
  const allRows: FlatSectionRow[] = sections.flatMap((section) =>
    (Array.isArray(section.entries) ? section.entries : []).map(
      (entry: SapObjectDetailsEntry, index: number) => ({
        sectionTitle: section.title,
        entry,
        index,
      }),
    ),
  );
  const filteredRows = allRows.filter((row) => matchesEntry(row.entry, filter));
  const total = filteredRows.length;
  const { page, safeOffset, pageCount } = definitionPageWindow(offset, total);
  const visibleRows = filteredRows.slice(safeOffset, safeOffset + definitionPageSize);
  const typeName = objectTypeName(details?.type ?? objectType) ?? "Объект SAP";
  const draftValid = /^[A-Z0-9]$/.test(languageDraft);

  const submitLanguage = () => {
    if (!draftValid) return;
    setLanguageMode("custom");
    setOffset(0);
    onLanguageChange(languageDraft);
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

        {attributes.length > 0 ? (
          <SapKeyValue
            dense
            items={attributes.map((item) => ({ label: item.label, value: item.value }))}
          />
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

        {details && allRows.length > 0 ? (
          <SapSearchInput
            aria-label={isMessageClass ? "Поиск по сообщениям" : "Поиск по полям и значениям"}
            className="h-7 rounded-md text-xs sm:h-7"
            onChange={(event) => {
              setFilter(event.currentTarget.value);
              setOffset(0);
            }}
            placeholder={isMessageClass ? "Поиск по сообщениям" : "Поиск по полям и значениям"}
            value={filter}
          />
        ) : null}

        {!isMessageClass && allRows.length > 0 ? (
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
          {allRows.length === 0 ? (
            attributes.length > 0 ? null : (
              <SapEmptyState
                compact
                description={
                  details
                    ? isMessageClass
                      ? "На выбранном языке сообщений нет."
                      : "В определении нет полей или значений."
                    : "Определение объекта ещё не загружено."
                }
                icon={InfoIcon}
                title={isMessageClass ? "Сообщений нет" : "Данных нет"}
              />
            )
          ) : visibleRows.length === 0 ? (
            <SapEmptyState
              compact
              description="Фильтр не нашёл записей в определении объекта."
              title="Совпадений нет"
            />
          ) : isMessageClass ? (
            <div className="flex min-w-0 flex-col gap-1">
              {visibleRows.map((row) => (
                <div
                  className="flex min-w-0 items-baseline gap-2"
                  key={`${row.sectionTitle}:${row.entry.name}:${row.index}`}
                >
                  <span className="shrink-0 font-mono font-semibold text-xs">{row.entry.name}</span>
                  <span className="min-w-0 text-xs">
                    {row.entry.description || row.entry.detail}
                  </span>
                </div>
              ))}
            </div>
          ) : layout === "table" ? (
            <table className="w-full caption-bottom border-collapse text-xs">
              <thead className="sticky top-0 border-border/60 border-b bg-background/95 text-left text-muted-foreground text-2xs backdrop-blur-xs">
                <tr>
                  <th className="h-8 px-2 font-medium">Имя</th>
                  <th className="h-8 px-2 font-medium">Тип / детали</th>
                  <th className="h-8 px-2 font-medium">Описание</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr
                    className="border-border/50 border-b transition-colors last:border-b-0 hover:bg-muted/50"
                    key={`${row.sectionTitle}:${row.entry.name}:${row.index}`}
                  >
                    <td className="px-2 py-1.5 font-mono">{row.entry.name || "-"}</td>
                    <td className="px-2 py-1.5 font-mono text-muted-foreground">
                      {row.entry.detail || "-"}
                    </td>
                    <td className="px-2 py-1.5">{row.entry.description || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="flex min-w-0 flex-col gap-1.5">
              {visibleRows.map((row) => (
                <div
                  className="min-w-0 rounded-xl border border-border/60 bg-card/40 p-2"
                  key={`${row.sectionTitle}:${row.entry.name}:${row.index}`}
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="font-mono font-semibold text-xs">{row.entry.name}</span>
                    {row.entry.detail ? (
                      <span className="font-mono text-muted-foreground text-2xs">
                        {row.entry.detail}
                      </span>
                    ) : null}
                  </div>
                  {row.entry.description ? (
                    <p className="mt-0.5 text-muted-foreground text-2xs">{row.entry.description}</p>
                  ) : null}
                </div>
              ))}
            </div>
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
