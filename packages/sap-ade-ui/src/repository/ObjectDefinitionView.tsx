import { ArrowLeftIcon, ArrowUpRightIcon, Table2Icon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  objectTypeCode,
  objectTypeName,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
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
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { DdicDefinitionView } from "./DdicDefinitionView";
import { LocalDdicCard } from "./LocalDdicCard";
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

export interface LocalDdicXmlPreviewConfig {
  readonly content: string;
  readonly filePath?: string | undefined;
  readonly packageName?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
}

export interface ObjectDefinitionViewProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly target: { readonly type: string; readonly name: string };
  readonly profile?: TargetProfile | undefined;
  readonly profileId?: string | null | undefined;
  readonly onClose: () => void;
  readonly nav?:
    | Pick<
        SapLaneNavigation,
        | "openObjectDefinition"
        | "openTable"
        | "openInspector"
        | "openLocalFile"
        | "navigateHistoryBack"
        | "navigateHistoryForward"
        | "canNavigateBack"
        | "canNavigateForward"
        | "backHistoryLabel"
        | "forwardHistoryLabel"
      >
    | undefined;
  readonly onNavigateObject?:
    | ((target: { readonly type: string; readonly name: string }) => void)
    | undefined;
  readonly onOpenTable?: ((tableName: string) => void) | undefined;
  readonly localXml?: LocalDdicXmlPreviewConfig | undefined;
  readonly initialDetails?: SapObjectDetails | undefined;
}

const BUILTIN_DDIC_TYPES = new Set([
  "CHAR",
  "NUMC",
  "DEC",
  "INT1",
  "INT2",
  "INT4",
  "INT8",
  "FLTP",
  "DATS",
  "TIMS",
  "CLNT",
  "CUKY",
  "CURR",
  "QUAN",
  "UNIT",
  "LANG",
  "RAW",
  "LRAW",
  "LCHR",
  "STRING",
  "RAWSTRING",
  "SSTRING",
  "ACCP",
  "PREC",
  "DF16_DEC",
  "DF34_DEC",
  "DF16_RAW",
  "DF34_RAW",
  "DF16_SCL",
  "DF34_SCL",
  "DECFLOAT16",
  "DECFLOAT34",
  "VARC",
  "TIMN",
  "DATN",
  "UTCLONG",
  "KEY",
  "PK",
  "NOT",
  "NULL",
  "TYPE",
  "TABLE",
  "STANDARD",
  "SORTED",
  "HASHED",
  "STRUCTURE",
  "INTTAB",
  "APPEND",
  "TRANSP",
  "POOL",
  "CLUSTER",
]);

const MAX_TRANSPARENT_TABLE_NAME_LENGTH = 16;

const STRUCTURE_RETRY_ERROR_PATTERN =
  /invalid ddic object name for this type|invalid_target|invalid_ddic_kind|not a transparent table|is a structure|inttab|http_404|\b404\b|not found/i;

export function resolveObjectDetailsRequestType(objectType: string, objectName: string): string {
  const code = objectTypeCode(objectType);
  if (code === "STRU" || code === "INTTAB") return "STRUCTURE";
  if (code === "TABL" && objectName.trim().length > MAX_TRANSPARENT_TABLE_NAME_LENGTH) {
    return "STRUCTURE";
  }
  return code;
}

export function shouldRetryTableAsStructure(requestType: string, cause: unknown): boolean {
  if (requestType !== "TABL") return false;
  if (cause instanceof SapRpcError) {
    if (
      cause.httpStatus === 404 ||
      /^(?:INVALID_TARGET|INVALID_DDIC_KIND|HTTP_404|NOT_FOUND)$/i.test(cause.code)
    ) {
      return true;
    }
  }
  const code =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : "";
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return STRUCTURE_RETRY_ERROR_PATTERN.test(`${code} ${message}`);
}

export interface FetchObjectDetailsResult {
  readonly details: SapObjectDetails;
  readonly resolvedAsStructure: boolean;
}

export async function fetchObjectDetailsWithStructureFallback(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly language?: string | undefined;
  readonly profileId?: string | null | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<FetchObjectDetailsResult> {
  const initialType = resolveObjectDetailsRequestType(input.objectType, input.objectName);
  const callDetails = (type: string) =>
    input.client.request(
      "sap.objectDetails",
      {
        workspaceId: input.workspaceId,
        object: { type, name: input.objectName },
        ...(input.language !== undefined ? { language: input.language } : {}),
        ...(input.profileId ? { profileId: input.profileId } : {}),
      },
      {
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 60_000,
        caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
      },
    );

  try {
    const details = await callDetails(initialType);
    return {
      details,
      resolvedAsStructure: initialType === "STRUCTURE",
    };
  } catch (cause) {
    if (input.signal?.aborted || !shouldRetryTableAsStructure(initialType, cause)) {
      throw cause;
    }
    const details = await callDetails("STRUCTURE");
    return {
      details: details.type ? details : { ...details, type: "STRUCTURE" },
      resolvedAsStructure: true,
    };
  }
}

function extractDdicIdentifier(raw: string): string | null {
  const match = /\b(\/[A-Z0-9_]+\/[A-Z0-9_]+|[A-Z][A-Z0-9_]{1,29})\b/.exec(raw.toUpperCase());
  const candidate = match?.[1];
  if (!candidate || BUILTIN_DDIC_TYPES.has(candidate)) return null;
  return candidate;
}

export function detectAttributeDdicTarget(
  label: string,
  value: string,
): { readonly type: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP"; readonly name: string } | null {
  const normLabel = label.trim().toLowerCase();
  const cleanValue = value.trim();
  if (!cleanValue || cleanValue === "-") return null;

  let targetType: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP" | null = null;
  if (normLabel.includes("домен") || normLabel.includes("domain") || normLabel === "domname") {
    targetType = "DOMA";
  } else if (
    normLabel.includes("элемент данных") ||
    normLabel.includes("data element") ||
    normLabel === "rollname"
  ) {
    targetType = "DTEL";
  } else if (
    normLabel.includes("таблица значен") ||
    normLabel.includes("value table") ||
    normLabel.includes("check table") ||
    normLabel.includes("таблица провер") ||
    normLabel === "entitytab" ||
    normLabel === "checktable" ||
    normLabel.includes("тип строки") ||
    normLabel.includes("row type") ||
    normLabel.includes("line type")
  ) {
    targetType = "TABL";
  } else if (
    (normLabel.includes("структур") || normLabel.includes("structure")) &&
    !normLabel.includes("категор") &&
    !normLabel.includes("category") &&
    !normLabel.includes("класс") &&
    !normLabel.includes("tabclass")
  ) {
    targetType = "STRU";
  } else if (normLabel.includes("тип таблиц") || normLabel.includes("table type")) {
    targetType = "TTYP";
  }

  if (!targetType) return null;
  const name = extractDdicIdentifier(cleanValue);
  return name ? { type: targetType, name } : null;
}

export function detectEntryDdicTarget(
  entry: SapObjectDetailsEntry,
): { readonly type: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP"; readonly name: string } | null {
  const upperName = entry.name.trim().toUpperCase();
  const detail = entry.detail.trim();
  if (!detail) return null;

  if (upperName === ".INCLUDE" || upperName === ".APPEND") {
    const structName = extractDdicIdentifier(detail);
    return structName ? { type: "TABL", name: structName } : null;
  }

  const explicit =
    /\b(DOMA|DTEL|TABL|STRU|STRUCTURE|TTYP)\s*[: ]\s*(\/[A-Z0-9_]+\/[A-Z0-9_]+|[A-Z][A-Z0-9_]{1,29})\b/i.exec(
      detail,
    );
  if (explicit?.[1] && explicit[2]) {
    const rawType = explicit[1].toUpperCase();
    return {
      type: (rawType === "STRUCTURE" ? "STRU" : rawType) as
        | "DOMA"
        | "DTEL"
        | "TABL"
        | "STRU"
        | "TTYP",
      name: explicit[2].toUpperCase(),
    };
  }

  const candidate = extractDdicIdentifier(detail);
  if (!candidate) return null;
  return { type: "DTEL", name: candidate };
}

function isStructureOrAppendTable(
  attributes: readonly { readonly label: string; readonly value: string }[],
): boolean {
  for (const attr of attributes) {
    const label = attr.label.toLowerCase();
    const val = attr.value.toUpperCase();
    if (
      label.includes("категор") ||
      label.includes("класс") ||
      label.includes("tabclass") ||
      label.includes("category") ||
      label.includes("тип")
    ) {
      if (
        val.includes("INTTAB") ||
        val.includes("APPEND") ||
        val.includes("СТРУКТУР") ||
        val.includes("STRUCTURE")
      ) {
        return true;
      }
    }
  }
  return false;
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
  const [drillStack, setDrillStack] = useState<
    readonly { readonly type: string; readonly name: string }[]
  >([]);

  if (props.localXml) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className={cn(SAP_SURFACE_SUBHEADER_CLASS, "gap-1.5")} data-surface-subheader>
          <SapButton onClick={props.onClose} size="xs" variant="ghost">
            <ArrowLeftIcon aria-hidden />
            Назад
          </SapButton>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2.5">
          <LocalDdicCard
            className="min-h-0 flex-1"
            env={props.localXml.env}
            filePath={props.localXml.filePath}
            nav={props.nav}
            onNavigateObject={props.onNavigateObject}
            onOpenSe16={
              props.onOpenTable ??
              (props.nav?.openTable
                ? (tableName) =>
                    props.nav?.openTable({
                      tableName,
                      ...(props.profileId ? { profileId: props.profileId } : {}),
                    })
                : undefined)
            }
            packageName={props.localXml.packageName}
            relatedFiles={props.localXml.relatedFiles}
            xml={props.localXml.content}
          />
        </div>
      </div>
    );
  }

  const activeTarget = drillStack.length > 0 ? drillStack[drillStack.length - 1]! : props.target;
  const objectType = objectTypeCode(activeTarget.type);

  const handleNavigate = (next: { readonly type: string; readonly name: string }) => {
    if (props.onNavigateObject) {
      props.onNavigateObject(next);
      return;
    }
    if (props.nav?.openObjectDefinition) {
      props.nav.openObjectDefinition(next);
      return;
    }
    setDrillStack((prev) => [...prev, next]);
  };

  const handleClose = () => {
    if (drillStack.length > 0) {
      setDrillStack((prev) => prev.slice(0, -1));
      return;
    }
    props.onClose();
  };

  return (
    <DefinitionBody
      client={props.client}
      initialDetails={props.initialDetails}
      key={`${props.workspaceId}:${objectType}:${activeTarget.name}:${props.profileId ?? ""}:${language}:${nonce}`}
      language={language}
      nav={props.nav}
      onClose={handleClose}
      onLanguageChange={setLanguage}
      onNavigateObject={handleNavigate}
      onOpenTable={props.onOpenTable}
      onReload={() => setNonce((value) => value + 1)}
      profile={props.profile}
      profileId={props.profileId}
      target={activeTarget}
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
  profile,
  profileId,
  onClose,
  nav,
  onNavigateObject,
  onOpenTable,
  initialDetails,
  language,
  onLanguageChange,
  onReload,
}: DefinitionBodyProps) {
  const objectType = objectTypeCode(target.type);
  const objectName = target.name;
  const initialRequestType = resolveObjectDetailsRequestType(objectType, objectName);
  const isMessageClass = objectType === "MSAG";
  const requestedLanguage = isMessageClass ? language : undefined;
  const validLanguage = requestedLanguage === undefined || /^[A-Z0-9]$/.test(requestedLanguage);
  const [details, setDetails] = useState<SapObjectDetails | null>(initialDetails ?? null);
  const [resolvedAsStructure, setResolvedAsStructure] = useState(
    initialRequestType === "STRUCTURE" ||
      objectTypeCode(initialDetails?.type ?? "") === "STRU" ||
      (initialDetails?.type ?? "").trim().toUpperCase() === "INTTAB",
  );
  const [pending, setPending] = useState(initialDetails === undefined && validLanguage);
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
    if (!validLanguage || initialDetails !== undefined) return;
    const controller = new AbortController();
    void fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId,
      objectType,
      objectName,
      language: requestedLanguage,
      profileId,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setDetails(result.details);
        setResolvedAsStructure(result.resolvedAsStructure);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause));
        setPending(false);
      });
    return () => controller.abort();
  }, [
    client,
    initialDetails,
    workspaceId,
    objectType,
    objectName,
    profileId,
    requestedLanguage,
    validLanguage,
  ]);

  const rawAttributes = Array.isArray(details?.attributes) ? details.attributes : [];
  const hasPackageAttr = rawAttributes.some((item) => {
    const label = item.label.trim().toLowerCase();
    return label === "пакет" || label === "package" || label === "devclass";
  });
  const attributes =
    details?.packageName?.trim() && !hasPackageAttr
      ? [{ label: "Пакет", value: details.packageName.trim() }, ...rawAttributes]
      : rawAttributes;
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
  const draftValid = /^[A-Z0-9]$/.test(languageDraft);
  const rawResolvedType = details?.type ?? (resolvedAsStructure ? "STRU" : objectType);
  const resolvedType = objectTypeCode(rawResolvedType);
  const isStructureObject =
    resolvedAsStructure ||
    initialRequestType === "STRUCTURE" ||
    resolvedType === "STRU" ||
    resolvedType === "INTTAB" ||
    rawResolvedType.trim().toUpperCase() === "STRUCTURE" ||
    rawResolvedType.trim().toUpperCase() === "INTTAB" ||
    isStructureOrAppendTable(attributes);
  const displayType = isStructureObject && resolvedType === "TABL" ? "STRU" : rawResolvedType;
  const typeName = objectTypeName(displayType) ?? "Объект SAP";
  const canOpenSe16 =
    resolvedType === "TABL" && !isStructureObject && Boolean(onOpenTable || nav?.openTable);

  const handleOpenSe16 = () => {
    if (onOpenTable) {
      onOpenTable(objectName);
      return;
    }
    nav?.openTable({
      tableName: objectName,
      ...(profileId ? { profileId } : {}),
    });
  };

  const renderDdicLink = (
    linkTarget: { readonly type: string; readonly name: string },
    text: string,
  ): ReactNode => (
    <button
      aria-label={`${linkTarget.type} ${linkTarget.name}`}
      className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[var(--sap-obj-tabl)] underline-offset-2 transition-colors hover:bg-muted/70 hover:underline"
      data-ddic-link={`${linkTarget.type}:${linkTarget.name}`}
      onClick={() => onNavigateObject?.(linkTarget)}
      type="button"
    >
      <span>{text}</span>
      <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 opacity-75" />
    </button>
  );

  const submitLanguage = () => {
    if (!draftValid) return;
    setLanguageMode("custom");
    setOffset(0);
    onLanguageChange(languageDraft);
  };

  if (!isMessageClass) {
    return (
      <DdicDefinitionView
        details={details}
        detectAttributeTarget={detectAttributeDdicTarget}
        detectEntryTarget={detectEntryDdicTarget}
        error={error}
        isStructure={isStructureObject}
        nav={nav}
        onClose={onClose}
        onNavigateObject={onNavigateObject}
        onOpenTable={onOpenTable}
        onReload={onReload}
        pending={pending}
        profile={profile}
        profileId={profileId}
        resolvedType={resolvedType}
        target={target}
        workspaceId={workspaceId}
      />
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "gap-1.5 overflow-hidden")}
        data-surface-subheader
      >
        <SapButton onClick={onClose} size="xs" variant="ghost">
          <ArrowLeftIcon aria-hidden />
          Назад
        </SapButton>
        <SapObjectIcon type={displayType} />
        <SapBadge className="font-mono" size="sm" variant="outline">
          {objectTypeCode(displayType)}
        </SapBadge>
        <span className="min-w-0 truncate font-mono font-semibold text-xs">{objectName}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">{typeName}</span>
        {canOpenSe16 ? (
          <SapButton
            className="shrink-0"
            data-slot="object-definition-se16-button"
            onClick={handleOpenSe16}
            size="xs"
            variant="outline"
          >
            <Table2Icon aria-hidden />
            SE16
          </SapButton>
        ) : null}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
        {details?.description ? (
          <p className="text-muted-foreground text-xs">{details.description}</p>
        ) : null}

        {attributes.length > 0 ? (
          <SapKeyValue
            dense
            items={attributes.map((item) => {
              const linkTarget = detectAttributeDdicTarget(item.label, item.value);
              return {
                label: item.label,
                value: linkTarget ? renderDdicLink(linkTarget, item.value) : item.value,
              };
            })}
          />
        ) : null}

        {isMessageClass ? (
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <SapSelect
              ariaLabel="Язык сообщений"
              className="w-44"
              disabled={pending}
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
                  disabled={!draftValid || pending}
                  onClick={submitLanguage}
                  pending={pending}
                  pendingLabel="Загружаем…"
                  size="sm"
                  variant="outline"
                >
                  Загрузить сообщения
                </SapButton>
              </>
            ) : null}
          </div>
        ) : null}

        {pending ? <SapInspectorTabSkeleton label="Читаем определение из SAP" /> : null}

        {error ? (
          <SapAlert
            action={
              <SapButton
                disabled={pending}
                onClick={onReload}
                pending={pending}
                pendingLabel="Повторяем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            size="compact"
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
            attributes.length > 0 || pending ? null : (
              <SapEmptyState compact title={isMessageClass ? "Сообщений нет" : "Данных нет"} />
            )
          ) : visibleRows.length === 0 ? (
            <SapEmptyState compact title="Нет совпадений" />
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
                {visibleRows.map((row) => {
                  const linkTarget = detectEntryDdicTarget(row.entry);
                  return (
                    <tr
                      className="border-border/50 border-b transition-colors last:border-b-0 hover:bg-muted/50"
                      key={`${row.sectionTitle}:${row.entry.name}:${row.index}`}
                    >
                      <td className="px-2 py-1.5 font-mono">{row.entry.name || "-"}</td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">
                        {linkTarget
                          ? renderDdicLink(linkTarget, row.entry.detail)
                          : row.entry.detail || "-"}
                      </td>
                      <td className="px-2 py-1.5">{row.entry.description || "-"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="flex min-w-0 flex-col gap-1.5">
              {visibleRows.map((row) => {
                const linkTarget = detectEntryDdicTarget(row.entry);
                return (
                  <div
                    className="min-w-0 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2"
                    key={`${row.sectionTitle}:${row.entry.name}:${row.index}`}
                  >
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="font-mono font-semibold text-xs">{row.entry.name}</span>
                      {row.entry.detail ? (
                        <span className="font-mono text-muted-foreground text-2xs">
                          {linkTarget
                            ? renderDdicLink(linkTarget, row.entry.detail)
                            : row.entry.detail}
                        </span>
                      ) : null}
                    </div>
                    {row.entry.description ? (
                      <p className="mt-0.5 text-muted-foreground text-2xs">
                        {row.entry.description}
                      </p>
                    ) : null}
                  </div>
                );
              })}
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
