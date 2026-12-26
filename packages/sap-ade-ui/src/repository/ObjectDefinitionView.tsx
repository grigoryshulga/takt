// oxlint-disable effecttsgo/global-timers -- browser renderer copy-feedback timer outside the Effect runtime.
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  CornerDownRightIcon,
  SearchCodeIcon,
  Table2Icon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  formatEnvLabel,
  normalizeSapEnvironmentTone,
  normalizeSapObjectDetails,
  objectTypeCode,
  objectTypeName,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapDdicComponent,
  SapDdicDataElementInfo,
  SapDdicDefinition,
  SapDdicDomainInfo,
  SapDdicLinkTarget,
  SapDdicTableTypeInfo,
  SapObjectDetails,
  SapObjectDetailsEntry,
} from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton, SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import {
  ColumnResizeHandle,
  ColumnVisibilityPopover,
  SapKeyGlyph,
  useResizableColumns,
  type ColumnVisibilityItem,
} from "../table/ColumnsPopover";
import {
  formatCountRu,
  formatDdicAccessMode,
  formatDdicFixedValueRange,
  formatDdicKeyDef,
  formatDdicKeyKind,
  formatDdicKindLabel,
  formatDdicLabelKind,
  formatDdicLinkChipText,
  formatDdicTabClass,
  formatDdicTechnicalType,
  isTransparentTable,
} from "./ddicDefinitionModel";
import {
  parseLocalDdicXml,
  type LocalDdicKind,
  type ParsedLocalDdicDoma,
  type ParsedLocalDdicDtel,
  type ParsedLocalDdicTabl,
} from "./ddicXmlParser";
import { MAX_TRANSPARENT_TABLE_NAME_LENGTH, pageOffset } from "./repositoryModel";

type DdicNav = Pick<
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
>;

const COMPONENT_FILTER_THRESHOLD = 12;
const COMPONENT_PAGE_SIZE = 50;
const DEFINITION_PAGE_SIZE = 30;
const LANGUAGE_OPTIONS = [
  { value: "R", label: "Русский (R)" },
  { value: "E", label: "Английский (E)" },
  { value: "custom", label: "Другой код SAP" },
];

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

const STRUCTURE_RETRY_ERROR_PATTERN =
  /invalid ddic object name for this type|invalid_target|invalid_ddic_kind|not a transparent table|is a structure|inttab|http_404|\b404\b|not found/i;

export function definitionPageWindow(offset: number, total: number) {
  const pageCount = Math.max(1, Math.ceil(total / DEFINITION_PAGE_SIZE));
  const page = Math.min(Math.floor(offset / DEFINITION_PAGE_SIZE), pageCount - 1);
  return { page, safeOffset: pageOffset(page, DEFINITION_PAGE_SIZE), pageCount };
}

export function resolveObjectDetailsRequestType(objectType: string, objectName: string): string {
  const code = objectTypeCode(objectType);
  if (code === "STRU" || code === "INTTAB") return "STRUCTURE";
  if (code === "TABL" && objectName.trim().length > MAX_TRANSPARENT_TABLE_NAME_LENGTH)
    return "STRUCTURE";
  return code;
}

export function shouldRetryTableAsStructure(requestType: string, cause: unknown): boolean {
  if (requestType !== "TABL") return false;
  if (
    cause instanceof SapRpcError &&
    (cause.httpStatus === 404 ||
      /^(?:INVALID_TARGET|INVALID_DDIC_KIND|HTTP_404|NOT_FOUND)$/i.test(cause.code))
  ) {
    return true;
  }
  const code =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : "";
  return STRUCTURE_RETRY_ERROR_PATTERN.test(
    `${code} ${cause instanceof Error ? cause.message : String(cause ?? "")}`,
  );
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
    return {
      details: await callDetails(initialType),
      resolvedAsStructure: initialType === "STRUCTURE",
    };
  } catch (cause) {
    if (input.signal?.aborted || !shouldRetryTableAsStructure(initialType, cause)) throw cause;
    const details = await callDetails("STRUCTURE");
    return {
      details: details.type ? details : { ...details, type: "STRUCTURE" },
      resolvedAsStructure: true,
    };
  }
}

function extractDdicIdentifier(raw: string): string | null {
  const candidate = /\b(\/[A-Z0-9_]+\/[A-Z0-9_]+|[A-Z][A-Z0-9_]{1,29})\b/.exec(
    raw.toUpperCase(),
  )?.[1];
  return candidate && !BUILTIN_DDIC_TYPES.has(candidate) ? candidate : null;
}

export function detectAttributeDdicTarget(
  label: string,
  value: string,
): { readonly type: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP"; readonly name: string } | null {
  const l = label.trim().toLowerCase();
  const v = value.trim();
  if (!v || v === "-") return null;
  let targetType: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP" | null = null;
  if (l.includes("домен") || l.includes("domain") || l === "domname") targetType = "DOMA";
  else if (l.includes("элемент данных") || l.includes("data element") || l === "rollname")
    targetType = "DTEL";
  else if (
    /таблица значен|value table|check table|таблица провер|тип строки|row type|line type/.test(l) ||
    l === "entitytab" ||
    l === "checktable"
  )
    targetType = "TABL";
  else if (
    (l.includes("структур") || l.includes("structure")) &&
    !/категор|category|класс|tabclass/.test(l)
  )
    targetType = "STRU";
  else if (l.includes("тип таблиц") || l.includes("table type")) targetType = "TTYP";
  const name = targetType ? extractDdicIdentifier(v) : null;
  return targetType && name ? { type: targetType, name } : null;
}

export function detectEntryDdicTarget(
  entry: SapObjectDetailsEntry,
): { readonly type: "DOMA" | "DTEL" | "TABL" | "STRU" | "TTYP"; readonly name: string } | null {
  const upper = entry.name.trim().toUpperCase();
  const detail = entry.detail.trim();
  if (!detail) return null;
  if (upper === ".INCLUDE" || upper === ".APPEND") {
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
  return candidate ? { type: "DTEL", name: candidate } : null;
}

const isStructureAttr = (attrs: readonly { readonly label: string; readonly value: string }[]) =>
  attrs.some(
    (a) =>
      /категор|класс|tabclass|category|тип/i.test(a.label) &&
      /INTTAB|APPEND|СТРУКТУР|STRUCTURE/i.test(a.value),
  );

interface KeyValueRowItem {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
}

function SectionHeading({
  title,
  count,
}: {
  readonly title: string;
  readonly count?: string | number | undefined;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <h3 className="truncate font-medium text-foreground text-xs">{title}</h3>
      {count !== undefined ? (
        <span className="inline-flex shrink-0 items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground leading-none">
          {count}
        </span>
      ) : null}
    </div>
  );
}

function KeyValueCard({ items }: { readonly items: readonly KeyValueRowItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
      <dl className="divide-y divide-border/50">
        {items.map((item) => (
          <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5" key={item.key}>
            <dt className="w-[122px] shrink-0 text-2xs text-muted-foreground leading-snug">
              {item.label}
            </dt>
            <dd className="min-w-0 flex-1 text-foreground text-xs leading-snug">{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function DdicLinkChip({
  target,
  onNavigate,
}: {
  readonly target: SapDdicLinkTarget;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const code = objectTypeCode(target.type);
  const name = target.name.trim().toUpperCase();
  const label = formatDdicLinkChipText({ type: code, name });
  return (
    <button
      aria-label={label}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-[var(--radius-md)] border border-[var(--info)]/45 bg-info/10 px-2 py-0.5 font-mono text-2xs text-[var(--info-foreground)] transition-colors hover:border-[var(--info)]/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-ddic-link={`${code}:${name}`}
      onClick={() => onNavigate({ type: code, name })}
      type="button"
    >
      <span className="truncate">{label}</span>
      <span aria-hidden className="shrink-0">
        →
      </span>
    </button>
  );
}

function DdicInlineLink({
  target,
  text,
  onNavigate,
}: {
  readonly target: SapDdicLinkTarget;
  readonly text: string;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const code = objectTypeCode(target.type);
  const name = target.name.trim().toUpperCase();
  return (
    <button
      aria-label={`${code} ${name}`}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm px-0.5 font-mono text-2xs text-[var(--sap-obj-tabl)] underline-offset-2 transition-colors hover:bg-muted/60 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-ddic-link={`${code}:${name}`}
      onClick={() => onNavigate({ type: code, name })}
      type="button"
    >
      <span className="truncate">{text}</span>
      <span aria-hidden className="shrink-0">
        →
      </span>
    </button>
  );
}

export interface DdicDefinitionViewProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string };
  readonly details: SapObjectDetails | null;
  readonly resolvedType: string;
  readonly isStructure: boolean;
  readonly profile?: TargetProfile | undefined;
  readonly profileId?: string | null | undefined;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onReload: () => void;
  readonly onClose: () => void;
  readonly nav?: DdicNav | undefined;
  readonly onNavigateObject?:
    | ((target: { readonly type: string; readonly name: string }) => void)
    | undefined;
  readonly onOpenTable?: ((tableName: string) => void) | undefined;
  readonly detectAttributeTarget?:
    | ((label: string, value: string) => SapDdicLinkTarget | null)
    | undefined;
  readonly detectEntryTarget?:
    | ((entry: SapObjectDetailsEntry) => SapDdicLinkTarget | null)
    | undefined;
}

function TableTypeSection({
  tableType,
  onNavigate,
}: {
  readonly tableType: SapDdicTableTypeInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const rowTech = formatDdicTechnicalType(tableType.dataType, tableType.length, tableType.decimals);
  const items: KeyValueRowItem[] = [];
  if (tableType.accessMode)
    items.push({
      key: "accessMode",
      label: "Вид таблицы",
      value: formatDdicAccessMode(tableType.accessMode),
    });
  if (tableType.rowTarget)
    items.push({
      key: "rowType",
      label: "Тип строки",
      value: <DdicLinkChip onNavigate={onNavigate} target={tableType.rowTarget} />,
    });
  else if (tableType.rowType || rowTech)
    items.push({
      key: "rowType",
      label: "Тип строки",
      value: <span className="font-mono text-2xs">{tableType.rowType || rowTech}</span>,
    });
  if (tableType.keyDef)
    items.push({ key: "keyDef", label: "Вид ключа", value: formatDdicKeyDef(tableType.keyDef) });
  if (tableType.keyKind)
    items.push({
      key: "keyKind",
      label: "Уникальность",
      value: (
        <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
          {formatDdicKeyKind(tableType.keyKind)}
        </span>
      ),
    });
  if (tableType.keyFields.length > 0)
    items.push({
      key: "keyFields",
      label: "Ключевые поля",
      value: (
        <span className="break-words font-mono text-2xs">
          {tableType.keyFields.map((f) => f.fieldName).join(", ")}
        </span>
      ),
    });

  return (
    <>
      {items.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Свойства табличного типа" />
          <KeyValueCard items={items} />
        </section>
      ) : null}
      {tableType.keyFields.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading
            count={formatCountRu(tableType.keyFields.length, "поле", "поля", "полей")}
            title="Ключевые поля строки"
          />
          <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
            <table className="w-full table-fixed border-collapse text-2xs">
              <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
                <tr>
                  <th className="w-[34%] px-2.5 py-1.5 font-medium">Поле</th>
                  <th className="px-2 py-1.5 font-medium">Элемент данных</th>
                  <th className="w-[24%] px-2.5 py-1.5 text-right font-medium">Тип</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {tableType.keyFields.map((f) => (
                  <tr key={f.fieldName}>
                    <td className="truncate px-2.5 py-1.5 font-mono text-foreground">
                      {f.fieldName}
                    </td>
                    <td className="truncate px-2 py-1.5">
                      {f.dataElement ? (
                        <DdicInlineLink
                          onNavigate={onNavigate}
                          target={{ type: "DTEL", name: f.dataElement }}
                          text={f.dataElement}
                        />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                    <td className="truncate px-2.5 py-1.5 text-right font-mono text-muted-foreground">
                      {formatDdicTechnicalType(f.dataType, f.length, f.decimals) || "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

function ComponentsSection({
  kind,
  components,
  onNavigate,
}: {
  readonly kind: "TABL" | "STRU";
  readonly components: readonly SapDdicComponent[];
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const needle = filter.trim().toLocaleLowerCase();
  const filtered = needle
    ? components.filter((c) =>
        `${c.name} ${c.dataElement ?? ""} ${c.dataType ?? ""} ${c.description ?? ""}`
          .toLocaleLowerCase()
          .includes(needle),
      )
    : components;
  const pageCount = Math.max(1, Math.ceil(filtered.length / COMPONENT_PAGE_SIZE));
  const currentPage = Math.min(Math.floor(offset / COMPONENT_PAGE_SIZE), pageCount - 1);
  const visible = filtered.slice(
    pageOffset(currentPage, COMPONENT_PAGE_SIZE),
    pageOffset(currentPage, COMPONENT_PAGE_SIZE) + COMPONENT_PAGE_SIZE,
  );
  const showKeyCol = kind === "TABL" || components.some((c) => c.isKey);

  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <SectionHeading
        count={components.length}
        title={kind === "TABL" ? "Компоненты таблицы" : "Компоненты структуры"}
      />
      {components.length > COMPONENT_FILTER_THRESHOLD ? (
        <SapSearchInput
          aria-label="Фильтр компонентов"
          className="h-7 rounded-md text-xs sm:h-7"
          onChange={(e) => {
            setFilter(e.currentTarget.value);
            setOffset(0);
          }}
          placeholder="Фильтр полей и типов…"
          value={filter}
        />
      ) : null}
      {components.length === 0 || visible.length === 0 ? (
        <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-4 text-center text-muted-foreground text-xs">
          {components.length === 0 ? "Компоненты не определены" : "Нет совпадений по фильтру"}
        </div>
      ) : (
        <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
          <table className="w-full table-fixed border-collapse text-2xs">
            <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
              <tr>
                {showKeyCol ? <th className="w-[42px] px-2 py-1.5 font-medium">Ключ</th> : null}
                <th className="px-2 py-1.5 font-medium">Поле и описание</th>
                <th className="w-[34%] px-2 py-1.5 font-medium">Элемент данных</th>
                <th className="w-[22%] px-2 py-1.5 text-right font-medium">Тип</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {visible.map((c) => {
                const target =
                  c.typeTarget ??
                  (c.dataElement ? { type: "DTEL" as const, name: c.dataElement } : null);
                const linkLabel = c.dataElement || c.typeTarget?.name || "";
                return (
                  <tr
                    className={c.isInclude ? "bg-muted/25" : undefined}
                    key={`${c.name}:${c.dataElement ?? ""}:${c.dataType ?? ""}`}
                  >
                    {showKeyCol ? (
                      <td className="px-2 py-1.5 align-top">
                        {c.isKey ? (
                          <span className="inline-flex items-center rounded-sm bg-[var(--sap-env-test-surface)] px-1 py-0.5 font-mono font-semibold text-3xs text-[var(--sap-env-test-fg)] leading-none">
                            PK
                          </span>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                    ) : null}
                    <td className="min-w-0 px-2 py-1.5 align-top">
                      <div className="flex min-w-0 items-center gap-1">
                        {c.isInclude ? (
                          <CornerDownRightIcon
                            aria-hidden
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                        ) : null}
                        <span className="truncate font-mono font-medium text-foreground">
                          {c.name}
                        </span>
                      </div>
                      {c.description ? (
                        <div className="mt-0.5 truncate text-3xs text-muted-foreground">
                          {c.description}
                        </div>
                      ) : null}
                    </td>
                    <td className="min-w-0 truncate px-2 py-1.5 align-top">
                      {target && linkLabel ? (
                        <DdicInlineLink onNavigate={onNavigate} target={target} text={linkLabel} />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                    <td className="truncate px-2 py-1.5 text-right align-top font-mono text-muted-foreground">
                      {formatDdicTechnicalType(c.dataType, c.length, c.decimals) || "-"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > COMPONENT_PAGE_SIZE ? (
        <SapPagination
          onPageChange={(p) => setOffset(pageOffset(p, COMPONENT_PAGE_SIZE))}
          page={currentPage}
          pageCount={pageCount}
          pageSize={COMPONENT_PAGE_SIZE}
          total={filtered.length}
        />
      ) : null}
    </section>
  );
}

function DataElementSection({
  dataElement: d,
  onNavigate,
}: {
  readonly dataElement: SapDdicDataElementInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const items: KeyValueRowItem[] = [];
  if (d.domainName)
    items.push({
      key: "domain",
      label: "Домен",
      value: <DdicLinkChip onNavigate={onNavigate} target={{ type: "DOMA", name: d.domainName }} />,
    });
  if (d.dataType)
    items.push({
      key: "dataType",
      label: "Тип данных",
      value: <span className="font-mono text-2xs">{d.dataType}</span>,
    });
  if (d.length !== undefined)
    items.push({
      key: "length",
      label: "Длина",
      value: <span className="font-mono text-2xs">{d.length}</span>,
    });
  if (d.decimals !== undefined)
    items.push({
      key: "decimals",
      label: "Десятичные знаки",
      value: <span className="font-mono text-2xs">{d.decimals}</span>,
    });
  if (d.outputLength !== undefined)
    items.push({
      key: "outputLength",
      label: "Длина вывода",
      value: <span className="font-mono text-2xs">{d.outputLength}</span>,
    });
  if (d.searchHelp)
    items.push({
      key: "searchHelp",
      label: "Средство поиска",
      value: <span className="font-mono text-2xs">{d.searchHelp}</span>,
    });
  if (d.memoryId)
    items.push({
      key: "memoryId",
      label: "Параметр памяти",
      value: <span className="font-mono text-2xs">{d.memoryId}</span>,
    });

  return (
    <>
      {items.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Технические характеристики" />
          <KeyValueCard items={items} />
        </section>
      ) : null}
      {d.labels.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading count={d.labels.length} title="Подписи полей" />
          <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
            <table className="w-full table-fixed border-collapse text-2xs">
              <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
                <tr>
                  <th className="w-[30%] px-2.5 py-1.5 font-medium">Вид подписи</th>
                  <th className="w-[18%] px-2 py-1.5 font-medium">Длина</th>
                  <th className="px-2.5 py-1.5 font-medium">Текст подписи</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {d.labels.map((l) => (
                  <tr key={`${l.kind}:${l.text}`}>
                    <td className="truncate px-2.5 py-1.5 text-muted-foreground">
                      {formatDdicLabelKind(l.kind)}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-muted-foreground">
                      {l.length ?? "-"}
                    </td>
                    <td className="break-words px-2.5 py-1.5 text-foreground">{l.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

function DomainSection({
  domain: d,
  onNavigate,
}: {
  readonly domain: SapDdicDomainInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const techType = formatDdicTechnicalType(d.dataType, d.length, d.decimals);
  const items: KeyValueRowItem[] = [];
  if (d.dataType)
    items.push({
      key: "dataType",
      label: "Тип данных",
      value: <span className="font-mono text-2xs">{d.dataType}</span>,
    });
  if (d.length !== undefined)
    items.push({
      key: "length",
      label: "Длина",
      value: <span className="font-mono text-2xs">{d.length}</span>,
    });
  if (d.decimals !== undefined && d.decimals > 0)
    items.push({
      key: "decimals",
      label: "Десятичные знаки",
      value: <span className="font-mono text-2xs">{d.decimals}</span>,
    });
  if (d.outputLength !== undefined)
    items.push({
      key: "outputLength",
      label: "Длина вывода",
      value: <span className="font-mono text-2xs">{d.outputLength}</span>,
    });
  items.push({
    key: "caseSign",
    label: "Регистр / Знак",
    value: (
      <div className="flex flex-wrap gap-1">
        <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
          {d.lowercase ? "Нижний регистр" : "Верхний регистр"}
        </span>
        {d.signFlag ? (
          <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
            Со знаком
          </span>
        ) : null}
      </div>
    ),
  });
  if (d.conversionExit)
    items.push({
      key: "conversionExit",
      label: "Процедура преобр.",
      value: <span className="font-mono text-2xs">{d.conversionExit}</span>,
    });
  if (d.valueTable)
    items.push({
      key: "valueTable",
      label: "Таблица значений",
      value: <DdicLinkChip onNavigate={onNavigate} target={{ type: "TABL", name: d.valueTable }} />,
    });

  return (
    <>
      <section className="flex min-w-0 flex-col gap-1.5">
        <SectionHeading title="Технические характеристики" />
        <KeyValueCard items={items} />
      </section>
      <section className="flex min-w-0 flex-col gap-1.5">
        <SectionHeading count={d.fixedValues.length} title="Фиксированные значения" />
        {d.fixedValues.length === 0 ? (
          <div
            className="flex flex-col items-center gap-1 rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-4 text-center"
            data-slot="ddic-domain-empty-fixed-values"
          >
            <p className="font-medium text-foreground text-xs">Фиксированные значения не заданы</p>
            <p className="text-2xs text-muted-foreground">
              {techType
                ? `Домен допускает любые значения в пределах типа ${techType}`
                : "Домен допускает любые значения в пределах указанного типа"}
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
            <table className="w-full table-fixed border-collapse text-2xs">
              <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
                <tr>
                  <th className="w-[32%] px-2.5 py-1.5 font-medium">Значение</th>
                  <th className="px-2.5 py-1.5 font-medium">Описание</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {d.fixedValues.map((item) => (
                  <tr key={`${item.low}:${item.high ?? ""}:${item.description ?? ""}`}>
                    <td className="truncate px-2.5 py-1.5 font-mono text-foreground">
                      {formatDdicFixedValueRange(item)}
                    </td>
                    <td className="break-words px-2.5 py-1.5 text-foreground">
                      {item.description || "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function LegacyFallbackBody({
  details,
  detectAttributeTarget,
  detectEntryTarget,
  onNavigate,
}: {
  readonly details: SapObjectDetails;
  readonly detectAttributeTarget?:
    | ((label: string, value: string) => SapDdicLinkTarget | null)
    | undefined;
  readonly detectEntryTarget?:
    | ((entry: SapObjectDetailsEntry) => SapDdicLinkTarget | null)
    | undefined;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const attrItems: KeyValueRowItem[] = details.attributes
    .filter((a) => a.label || a.value)
    .map((a, i) => {
      const target = detectAttributeTarget?.(a.label, a.value) ?? null;
      return {
        key: `${a.label}:${i}`,
        label: a.label || "Свойство",
        value: target ? (
          <DdicLinkChip onNavigate={onNavigate} target={target} />
        ) : (
          <span className="break-words">{a.value || "-"}</span>
        ),
      };
    });

  return (
    <>
      {attrItems.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Свойства объекта" />
          <KeyValueCard items={attrItems} />
        </section>
      ) : null}
      {details.sections.map((section) => (
        <section className="flex min-w-0 flex-col gap-1.5" key={section.title}>
          <SectionHeading
            count={section.total > 0 ? section.total : section.entries.length}
            title={section.title || "Состав"}
          />
          {section.entries.length > 0 ? (
            <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
              <table className="w-full table-fixed border-collapse text-2xs">
                <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
                  <tr>
                    <th className="w-[30%] px-2.5 py-1.5 font-medium">Имя</th>
                    <th className="w-[35%] px-2 py-1.5 font-medium">Тип / детали</th>
                    <th className="px-2.5 py-1.5 font-medium">Описание</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {section.entries.map((entry) => {
                    const target = detectEntryTarget?.(entry) ?? null;
                    return (
                      <tr key={`${entry.name}:${entry.detail}`}>
                        <td className="truncate px-2.5 py-1.5 font-mono text-foreground">
                          {entry.name || "-"}
                        </td>
                        <td className="truncate px-2 py-1.5 font-mono text-muted-foreground">
                          {target ? (
                            <DdicInlineLink
                              onNavigate={onNavigate}
                              target={target}
                              text={entry.detail || target.name}
                            />
                          ) : (
                            entry.detail || "-"
                          )}
                        </td>
                        <td className="break-words px-2.5 py-1.5 text-foreground">
                          {entry.description || "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ))}
    </>
  );
}

function buildMetadataPills(
  details: SapObjectDetails | null,
  ddic: SapDdicDefinition | undefined,
  badgeType: string,
) {
  const pills: Array<{ readonly key: string; readonly text: string; readonly mono?: boolean }> = [];
  const kindLabel =
    ddic?.tabClass && (ddic.kind === "TABL" || ddic.kind === "STRU")
      ? formatDdicTabClass(ddic.tabClass) || formatDdicKindLabel(ddic.kind)
      : formatDdicKindLabel(ddic?.kind ?? badgeType);
  if (kindLabel) pills.push({ key: "kind", text: kindLabel });
  if (ddic?.deliveryClass)
    pills.push({ key: "delivery", text: `Класс доставки ${ddic.deliveryClass}` });
  if (details?.packageName?.trim())
    pills.push({ key: "pkg", text: `Пакет ${details.packageName.trim()}`, mono: true });
  if (ddic?.active !== undefined)
    pills.push({ key: "active", text: ddic.active ? "Активен" : "Неактивен" });
  if (ddic && (ddic.kind === "TABL" || ddic.kind === "STRU") && ddic.components) {
    pills.push({
      key: "fields",
      text: formatCountRu(ddic.components.length, "поле", "поля", "полей"),
    });
    const keys = ddic.components.filter((c) => c.isKey).length;
    if (keys > 0) pills.push({ key: "keys", text: formatCountRu(keys, "ключ", "ключа", "ключей") });
  }
  const techInfo =
    ddic?.kind === "DTEL" ? ddic.dataElement : ddic?.kind === "DOMA" ? ddic.domain : undefined;
  const tech = techInfo
    ? formatDdicTechnicalType(techInfo.dataType, techInfo.length, techInfo.decimals)
    : "";
  if (tech) pills.push({ key: "tech", text: tech, mono: true });
  return pills;
}

export function DdicDefinitionView({
  workspaceId,
  target,
  details: rawDetails,
  resolvedType,
  isStructure,
  profile,
  profileId,
  pending,
  error,
  onReload,
  onClose,
  nav,
  onNavigateObject,
  onOpenTable,
  detectAttributeTarget,
  detectEntryTarget,
}: DdicDefinitionViewProps) {
  const details = rawDetails ? normalizeSapObjectDetails(rawDetails) : null;
  const ddic = details?.ddic;
  const objectName = (details?.name || target.name).trim().toUpperCase();
  const badgeType =
    ddic?.kind ?? (isStructure && resolvedType === "TABL" ? "STRU" : objectTypeCode(resolvedType));
  const workspaceProfile = useSapStore(
    (s) => selectWorkspaceSlice(s, workspaceId)?.workspace?.profile,
  );
  const effectiveProfile =
    profile ?? (!profileId || profileId === workspaceProfile?.id ? workspaceProfile : undefined);
  const canOpenSe16 =
    !error &&
    isTransparentTable(ddic, resolvedType, isStructure) &&
    Boolean(onOpenTable || nav?.openTable);
  const canOpenWhereUsed = Boolean(nav?.openInspector);
  const showHistory = Boolean(nav?.navigateHistoryBack && nav?.navigateHistoryForward);

  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears copy feedback timer on unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleNavigate = (next: SapDdicLinkTarget) => {
    if (onNavigateObject) onNavigateObject(next);
    else
      nav?.openObjectDefinition({
        type: next.type,
        name: next.name,
        ...(profileId ? { profileId } : {}),
      });
  };
  const handleOpenSe16 = () => {
    if (onOpenTable) onOpenTable(objectName);
    else nav?.openTable({ tableName: objectName, ...(profileId ? { profileId } : {}) });
  };
  const handleOpenWhereUsed = () =>
    nav?.openInspector({
      viewKind: "whereUsed",
      objectType: badgeType,
      objectName,
      ...(profileId ? { profileId } : {}),
    });
  const handleCopy = () =>
    void copyToClipboard(objectName).then((ok) => {
      if (!ok || unmountedRef.current) return;
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (!unmountedRef.current) setCopied(false);
      }, 1800);
    });

  const pills = buildMetadataPills(details, ddic, badgeType);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-ddic-kind={badgeType}
      data-slot="ddic-definition-view"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "@container/ddic-header h-10 shrink-0 justify-between gap-1.5 overflow-hidden",
        )}
        data-surface-subheader
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {showHistory ? (
            <SapNavigationHistoryControls
              backLabel={nav?.backHistoryLabel}
              canBack={Boolean(nav?.canNavigateBack)}
              canForward={Boolean(nav?.canNavigateForward)}
              forwardLabel={nav?.forwardHistoryLabel}
              onBack={() => nav?.navigateHistoryBack?.()}
              onForward={() => nav?.navigateHistoryForward?.()}
            />
          ) : (
            <SapButton className="shrink-0 px-1.5" onClick={onClose} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              Назад
            </SapButton>
          )}
          <span aria-hidden className="h-3.5 w-px shrink-0 bg-border/70" />
          <SapBadge className="shrink-0 font-mono" size="sm" variant="outline">
            {badgeType}
          </SapBadge>
          <span className="min-w-0 flex-1 truncate font-mono font-semibold text-foreground text-xs">
            {objectName}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {effectiveProfile ? <SapTargetBadge profile={effectiveProfile} /> : null}
          {canOpenSe16 ? (
            <SapButton
              className="shrink-0"
              data-slot="object-definition-se16-button"
              onClick={handleOpenSe16}
              size="xs"
              variant="outline"
            >
              <Table2Icon aria-hidden className="size-3" />
              SE16
            </SapButton>
          ) : null}
          {canOpenWhereUsed ? (
            canOpenSe16 ? (
              <SapTooltip label="Где используется">
                <SapButton
                  aria-label="Где используется"
                  className="shrink-0 px-1.5 @min-[520px]/ddic-header:px-2"
                  data-slot="object-definition-where-used-button"
                  onClick={handleOpenWhereUsed}
                  size="xs"
                  variant="ghost"
                >
                  <SearchCodeIcon aria-hidden className="size-3.5" />
                  <span className="hidden @min-[520px]/ddic-header:inline">Где используется</span>
                </SapButton>
              </SapTooltip>
            ) : (
              <SapButton
                aria-label="Где используется"
                className="shrink-0 px-1.5 @min-[520px]/ddic-header:px-2"
                data-slot="object-definition-where-used-button"
                onClick={handleOpenWhereUsed}
                size="xs"
                variant="ghost"
              >
                <span className="@min-[520px]/ddic-header:hidden">Где исп.</span>
                <span className="hidden @min-[520px]/ddic-header:inline">Где используется</span>
              </SapButton>
            )
          ) : null}
          <SapButton
            aria-label={copied ? "Скопировано" : "Копировать имя объекта"}
            className="hidden shrink-0 @min-[560px]/ddic-header:inline-flex"
            data-slot="object-definition-copy-button"
            onClick={handleCopy}
            size="xs"
            variant="ghost"
          >
            {copied ? (
              <CheckIcon aria-hidden className="size-3" />
            ) : (
              <CopyIcon aria-hidden className="size-3" />
            )}
            {copied ? "Скопировано" : "Копировать"}
          </SapButton>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden p-3">
        {pending && !details ? (
          <div
            aria-busy="true"
            aria-label="Загрузка определения DDIC"
            className="flex min-w-0 flex-col gap-3"
            data-slot="ddic-definition-skeleton"
            role="status"
          >
            <div className="flex flex-col gap-1.5">
              <SapSkeleton className="h-4 w-3/4" />
              <div className="flex flex-wrap gap-1.5">
                <SapSkeleton className="h-5 w-24" />
                <SapSkeleton className="h-5 w-28" />
                <SapSkeleton className="h-5 w-16" />
              </div>
            </div>
            <SapSkeleton className="h-3.5 w-40" />
            <div className="flex flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card p-2.5">
              <SapSkeleton className="h-4 w-full" />
              <SapSkeleton className="h-4 w-11/12" />
              <SapSkeleton className="h-4 w-4/5" />
            </div>
          </div>
        ) : error ? (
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
            title="Не удалось загрузить определение DDIC"
            tone="danger"
          >
            {error}
          </SapAlert>
        ) : (
          <>
            {details?.description || pills.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                {details?.description ? (
                  <p className="break-words font-medium text-foreground text-sm leading-snug">
                    {details.description}
                  </p>
                ) : null}
                {pills.length > 0 ? (
                  <div className="flex min-w-0 flex-wrap gap-1.5">
                    {pills.map((p) => (
                      <span
                        className={cn(
                          "inline-flex max-w-full items-center truncate rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground",
                          p.mono ? "font-mono" : undefined,
                        )}
                        key={p.key}
                      >
                        {p.text}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {ddic ? (
              <>
                {ddic.kind === "TTYP" && ddic.tableType ? (
                  <TableTypeSection onNavigate={handleNavigate} tableType={ddic.tableType} />
                ) : null}
                {ddic.kind === "TABL" || ddic.kind === "STRU" ? (
                  <ComponentsSection
                    components={ddic.components ?? []}
                    key={`${ddic.kind}:${objectName}`}
                    kind={ddic.kind}
                    onNavigate={handleNavigate}
                  />
                ) : null}
                {ddic.kind === "DTEL" && ddic.dataElement ? (
                  <DataElementSection dataElement={ddic.dataElement} onNavigate={handleNavigate} />
                ) : null}
                {ddic.kind === "DOMA" && ddic.domain ? (
                  <DomainSection domain={ddic.domain} onNavigate={handleNavigate} />
                ) : null}
              </>
            ) : details ? (
              <LegacyFallbackBody
                detectAttributeTarget={detectAttributeTarget}
                detectEntryTarget={detectEntryTarget}
                details={details}
                onNavigate={handleNavigate}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export interface LocalDdicCardProps {
  readonly xml: string;
  readonly filePath?: string | undefined;
  readonly packageName?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
  readonly nav?: Omit<DdicNav, "openInspector"> | undefined;
  readonly onNavigateObject?:
    | ((target: { readonly type: string; readonly name: string }) => void)
    | undefined;
  readonly onOpenSe16?: ((tableName: string) => void) | undefined;
  readonly onOpenXmlFile?: ((filePath: string) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

const ENV_PILL_STYLES = {
  dev: {
    pill: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
    dot: "bg-[var(--sap-env-dev)]",
  },
  test: {
    pill: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
    dot: "bg-[var(--sap-env-test)]",
  },
  prd: {
    pill: "border-[var(--sap-env-prd)]/60 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
    dot: "bg-[var(--sap-env-prd)]",
  },
} as const;

type LocalTablColId =
  | "fieldName"
  | "key"
  | "rollName"
  | "domainName"
  | "dataType"
  | "length"
  | "decimals"
  | "description";
const LOCAL_TABL_COLS: readonly ColumnVisibilityItem[] = [
  { id: "fieldName", label: "Поле", locked: true },
  { id: "key", label: "Ключ" },
  { id: "rollName", label: "Элемент данных" },
  { id: "domainName", label: "Домен" },
  { id: "dataType", label: "Тип" },
  { id: "length", label: "Длина" },
  { id: "decimals", label: "Дес." },
  { id: "description", label: "Описание" },
];
const DEFAULT_LOCAL_COLS: readonly LocalTablColId[] = [
  "fieldName",
  "key",
  "rollName",
  "dataType",
  "length",
  "description",
];
const DEFAULT_LOCAL_WIDTHS: Readonly<Record<LocalTablColId, number>> = {
  fieldName: 140,
  key: 52,
  rollName: 152,
  domainName: 144,
  dataType: 64,
  length: 68,
  decimals: 56,
  description: 200,
};

function findRelatedFile(
  relatedFiles: Readonly<Record<string, string>> | undefined,
  kind: LocalDdicKind,
  name: string,
) {
  if (!relatedFiles) return null;
  const upper = name.trim().toUpperCase();
  const lower = upper.toLowerCase().replaceAll("/", "#");
  const suffix = `.${kind.toLowerCase()}.xml`;
  for (const key of [`${lower}${suffix}`, `${kind}:${upper}`, upper, lower]) {
    if (relatedFiles[key] !== undefined)
      return {
        filePath: key.endsWith(".xml") ? key : `${lower}${suffix}`,
        content: relatedFiles[key],
      };
  }
  for (const [key, content] of Object.entries(relatedFiles)) {
    if (key.replaceAll("\\", "/").toLowerCase().split("/").at(-1) === `${lower}${suffix}`)
      return { filePath: key, content };
  }
  return null;
}

function LocalTablBody({
  tabl,
  filter = "",
  visibleColumns = DEFAULT_LOCAL_COLS,
  onNavigateDdic,
}: {
  readonly tabl: ParsedLocalDdicTabl;
  readonly filter?: string | undefined;
  readonly visibleColumns?: readonly LocalTablColId[] | undefined;
  readonly onNavigateDdic: (type: LocalDdicKind, name: string) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const { widths, getWidth, startResize } = useResizableColumns(DEFAULT_LOCAL_WIDTHS);
  const needle = filter.trim().toLocaleLowerCase();
  const fields = useMemo(
    () =>
      needle
        ? tabl.fields.filter((f) =>
            `${f.fieldName} ${f.rollName ?? ""} ${f.domainName ?? ""} ${f.dataType ?? ""} ${f.description ?? ""}`
              .toLocaleLowerCase()
              .includes(needle),
          )
        : tabl.fields,
    [tabl.fields, needle],
  );
  const activeSet = new Set(visibleColumns);
  const columns = LOCAL_TABL_COLS.filter((c) => c.locked || activeSet.has(c.id as LocalTablColId));
  const minW = columns.reduce((s, c) => s + getWidth(c.id), 0);

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table
        className="w-full table-fixed caption-bottom border-collapse text-2xs"
        style={minW > 0 ? { minWidth: `${minW}px` } : undefined}
      >
        <colgroup>
          {columns.map((c, i) => {
            const w =
              i === columns.length - 1 && widths[c.id] === undefined ? undefined : getWidth(c.id);
            return <col key={c.id} style={w ? { width: `${w}px` } : undefined} />;
          })}
        </colgroup>
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/55 text-left text-3xs text-muted-foreground backdrop-blur-xs">
          <tr className="h-7">
            {columns.map((c) => (
              <th
                className={cn(
                  "relative h-7 whitespace-nowrap px-2.5 align-middle font-medium",
                  c.id === "key"
                    ? "text-center"
                    : c.id === "length" || c.id === "decimals"
                      ? "text-right"
                      : undefined,
                )}
                key={c.id}
              >
                <span className="block truncate">{c.label}</span>
                <ColumnResizeHandle
                  columnLabel={c.label}
                  onPointerDown={(e) => startResize(c.id, e, c.id === "key" ? 44 : 56)}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((f, idx) => {
            const rowKey = `${f.fieldName}:${f.precField ?? ""}:${f.rollName ?? ""}:${idx}`;
            const active = selectedKey === rowKey;
            return (
              <tr
                className={cn(
                  "h-8 cursor-pointer border-border/50 border-b transition-colors last:border-b-0",
                  active ? "bg-accent/65 text-foreground" : "hover:bg-muted/40",
                )}
                data-state={active ? "selected" : undefined}
                key={rowKey}
                onClick={() => setSelectedKey((p) => (p === rowKey ? null : rowKey))}
              >
                {columns.map((c) => {
                  const id = c.id as LocalTablColId;
                  if (id === "fieldName")
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-medium font-mono text-foreground"
                        key={id}
                      >
                        {f.fieldName}
                      </td>
                    );
                  if (id === "key")
                    return (
                      <td
                        className="h-8 whitespace-nowrap px-2 py-0 text-center align-middle"
                        data-key-field={f.isKey ? "true" : undefined}
                        key={id}
                      >
                        {f.isKey ? <SapKeyGlyph className="mx-auto" /> : null}
                      </td>
                    );
                  if (id === "rollName") {
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono"
                        key={id}
                      >
                        {f.isInclude && f.precField ? (
                          <button
                            aria-label={`TABL ${f.precField}`}
                            className="inline-flex h-6 max-w-full items-center gap-1 truncate rounded px-1 font-mono text-2xs text-info-foreground underline-offset-2 transition-colors hover:bg-info/10 hover:underline"
                            data-ddic-link={`TABL:${f.precField}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateDdic("TABL", f.precField!);
                            }}
                            type="button"
                          >
                            <span className="truncate">{f.precField}</span>
                            <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                          </button>
                        ) : f.rollName ? (
                          <button
                            aria-label={`DTEL ${f.rollName}${f.dataType ? ` · ${formatDdicTechnicalType(f.dataType, f.length, f.decimals)}` : ""}`}
                            className="inline-flex h-6 max-w-full items-center truncate rounded px-1 font-mono text-2xs text-[var(--sap-obj-tabl)] underline-offset-2 transition-colors hover:bg-muted/70 hover:underline"
                            data-ddic-link={`DTEL:${f.rollName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateDdic("DTEL", f.rollName!);
                            }}
                            type="button"
                          >
                            <span className="truncate">{f.rollName}</span>
                          </button>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                    );
                  }
                  if (id === "domainName")
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono text-[var(--sap-obj-intf)]"
                        key={id}
                      >
                        {f.domainName ?? "-"}
                      </td>
                    );
                  if (id === "dataType")
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono text-muted-foreground"
                        key={id}
                      >
                        {f.dataType ?? "-"}
                      </td>
                    );
                  if (id === "length")
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 text-right align-middle font-mono text-muted-foreground tabular-nums"
                        key={id}
                      >
                        {visibleColumns.includes("decimals")
                          ? (f.length ?? "-")
                          : f.length === undefined
                            ? "-"
                            : f.decimals && f.decimals > 0
                              ? `${f.length},${f.decimals}`
                              : String(f.length)}
                      </td>
                    );
                  if (id === "decimals")
                    return (
                      <td
                        className="h-8 truncate whitespace-nowrap px-2.5 py-0 text-right align-middle font-mono text-muted-foreground tabular-nums"
                        key={id}
                      >
                        {f.decimals ?? 0}
                      </td>
                    );
                  return (
                    <td
                      className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle text-muted-foreground"
                      key={id}
                    >
                      {f.description ?? "-"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {fields.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground text-xs">Совпадений нет.</p>
      ) : null}
    </div>
  );
}

function LocalFixedValues({
  values,
}: {
  readonly values: readonly {
    readonly low: string;
    readonly high?: string | undefined;
    readonly description?: string | undefined;
  }[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-slot="local-ddic-fixed-values">
      <span className="text-2xs text-muted-foreground">Фиксированные значения</span>
      {values.map((v) => (
        <span
          className="inline-flex items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-2xs"
          key={`${v.low}:${v.high ?? ""}:${v.description ?? ""}`}
        >
          <span className="font-mono font-semibold text-foreground">
            {v.high ? `${v.low}..${v.high}` : v.low}
          </span>
          {v.description ? <span className="text-muted-foreground">{v.description}</span> : null}
        </span>
      ))}
    </div>
  );
}

function LocalDtelBody({
  dtel,
  relatedFiles,
  onNavigateDdic,
}: {
  readonly dtel: ParsedLocalDdicDtel;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
  readonly onNavigateDdic: (t: LocalDdicKind, n: string) => void;
}) {
  const relatedDomain = useMemo(() => {
    const found = dtel.domainName ? findRelatedFile(relatedFiles, "DOMA", dtel.domainName) : null;
    if (!found) return null;
    const p = parseLocalDdicXml(found.content, found.filePath);
    return p.ok && p.data.kind === "DOMA" ? p.data : null;
  }, [dtel.domainName, relatedFiles]);
  const typeSpec =
    formatDdicTechnicalType(
      dtel.dataType ?? relatedDomain?.dataType,
      dtel.length ?? relatedDomain?.length,
      dtel.decimals ?? relatedDomain?.decimals,
    ) || "-";
  const primaryLabel =
    dtel.labels.medium ?? dtel.labels.long ?? dtel.labels.short ?? dtel.labels.heading;
  const labelRows = [
    ["Краткая", dtel.labels.short],
    ["Средняя", dtel.labels.medium],
    ["Длинная", dtel.labels.long],
    ["Заголовок", dtel.labels.heading],
  ].filter((r): r is [string, string] => Boolean(r[1]));

  return (
    <div className="flex flex-col gap-2">
      {dtel.description ? <p className="text-foreground text-xs">{dtel.description}</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        {dtel.domainName ? (
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Домен</span>
            <button
              aria-label={`DOMA ${dtel.domainName}`}
              className="inline-flex items-center gap-1 rounded border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-2xs text-info-foreground transition-colors hover:bg-info/16"
              data-ddic-link={`DOMA:${dtel.domainName}`}
              onClick={() => onNavigateDdic("DOMA", dtel.domainName!)}
              type="button"
            >
              <span>DOMA {dtel.domainName}</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </button>
          </div>
        ) : null}
        <span className="font-mono text-foreground">{typeSpec}</span>
        {primaryLabel ? <span className="text-muted-foreground">Метка: {primaryLabel}</span> : null}
        {dtel.searchHelp ? (
          <span className="font-mono text-2xs text-muted-foreground">
            Search Help: {dtel.searchHelp}
          </span>
        ) : null}
      </div>
      {labelRows.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-border/60 bg-muted/25 px-2.5 py-2 text-2xs">
          {labelRows.map(([k, v]) => (
            <div className="contents" key={k}>
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {relatedDomain && relatedDomain.fixedValues.length > 0 ? (
        <LocalFixedValues values={relatedDomain.fixedValues} />
      ) : null}
    </div>
  );
}

function LocalDomaBody({
  doma,
  onNavigateDdic,
}: {
  readonly doma: ParsedLocalDdicDoma;
  readonly onNavigateDdic: (t: LocalDdicKind, n: string) => void;
}) {
  const flags = [
    doma.lowercase && "Нижний регистр",
    doma.signFlag && "Со знаком",
    doma.conversionExit && `Конверсия ${doma.conversionExit}`,
  ].filter(Boolean) as string[];
  return (
    <div className="flex flex-col gap-2">
      {doma.description ? <p className="text-foreground text-xs">{doma.description}</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        <span className="font-mono text-foreground">
          {formatDdicTechnicalType(doma.dataType, doma.length, doma.decimals) || "-"}
        </span>
        {doma.outputLength !== undefined ? (
          <span className="font-mono text-2xs text-muted-foreground">
            Вывод: {doma.outputLength}
          </span>
        ) : null}
        {doma.valueTable ? (
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Таблица значений</span>
            <button
              aria-label={`TABL ${doma.valueTable}`}
              className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground transition-colors hover:bg-muted"
              data-ddic-link={`TABL:${doma.valueTable}`}
              onClick={() => onNavigateDdic("TABL", doma.valueTable!)}
              type="button"
            >
              <span>{doma.valueTable}</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </button>
          </div>
        ) : null}
        {flags.map((f) => (
          <SapBadge key={f} size="sm" variant="secondary">
            {f}
          </SapBadge>
        ))}
      </div>
      {doma.fixedValues.length > 0 ? <LocalFixedValues values={doma.fixedValues} /> : null}
    </div>
  );
}

export function LocalDdicCard({
  xml,
  filePath,
  packageName,
  env,
  relatedFiles,
  nav,
  onNavigateObject,
  onOpenSe16,
  onOpenXmlFile,
  onClose,
  className,
}: LocalDdicCardProps) {
  const [showXml, setShowXml] = useState(false);
  const [fieldFilter, setFieldFilter] = useState("");
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] =
    useState<readonly LocalTablColId[]>(DEFAULT_LOCAL_COLS);
  const [nested, setNested] = useState<{
    readonly filePath: string;
    readonly content: string;
  } | null>(null);
  const parsed = useMemo(() => parseLocalDdicXml(xml, filePath), [xml, filePath]);
  const nestedParsed = useMemo(
    () => (nested ? parseLocalDdicXml(nested.content, nested.filePath) : null),
    [nested],
  );

  const navigateDdic = (type: LocalDdicKind, name: string) => {
    const clean = name.trim().toUpperCase();
    if (!clean) return;
    const localRelated = findRelatedFile(relatedFiles, type, clean);
    if (localRelated) {
      setNested(localRelated);
      return;
    }
    if (onNavigateObject) onNavigateObject({ type, name: clean });
    else nav?.openObjectDefinition({ type, name: clean });
  };

  if (!parsed.ok)
    return (
      <SapAlert size="compact" title="Не удалось разобрать локальный DDIC XML" tone="danger">
        {parsed.error}
      </SapAlert>
    );

  const obj = parsed.data;
  const objectName =
    obj.kind === "TABL" ? obj.tabName : obj.kind === "DTEL" ? obj.rollName : obj.domainName;
  const canOpenSe16 = obj.kind === "TABL" && obj.tabClass !== "INTTAB" && obj.tabClass !== "APPEND";
  const envTone = env ? normalizeSapEnvironmentTone(env) : undefined;
  const envStyle = envTone ? ENV_PILL_STYLES[envTone] : undefined;
  const showHistory = Boolean(nav?.navigateHistoryBack && nav?.navigateHistoryForward);

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground",
        className,
      )}
      data-ddic-kind={obj.kind}
      data-slot="local-ddic-card"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "h-10 min-h-10 shrink-0 justify-between gap-2 overflow-hidden px-2.5",
        )}
        data-surface-subheader
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {showHistory ? (
            <>
              <SapNavigationHistoryControls
                backLabel={nav?.backHistoryLabel}
                canBack={Boolean(nav?.canNavigateBack)}
                canForward={Boolean(nav?.canNavigateForward)}
                forwardLabel={nav?.forwardHistoryLabel}
                onBack={() => nav?.navigateHistoryBack?.()}
                onForward={() => nav?.navigateHistoryForward?.()}
              />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : onClose ? (
            <>
              <SapButton className="shrink-0 px-1.5" onClick={onClose} size="xs" variant="ghost">
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                Назад
              </SapButton>
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : null}
          <SapObjectIcon type={obj.kind} />
          <span className="shrink-0 font-mono font-semibold text-foreground text-xs">
            {objectName}
          </span>
          {obj.description ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
              {obj.description}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {packageName ? (
            <SapBadge className="hidden font-mono sm:inline-flex" size="sm" variant="outline">
              {packageName}
            </SapBadge>
          ) : null}
          {obj.kind === "TABL" && obj.tabClass ? (
            <SapBadge className="hidden md:inline-flex" size="sm" variant="secondary">
              {formatDdicTabClass(obj.tabClass) || obj.tabClass}
            </SapBadge>
          ) : null}
          <SapBadge className="sr-only sm:not-sr-only" size="sm" variant="secondary">
            Локальный worktree
          </SapBadge>
          {env && envStyle ? (
            <span
              className={cn(
                "inline-flex h-4.5 shrink-0 items-center gap-1.5 rounded-sm border px-1.5 font-medium text-3xs leading-none tracking-tight",
                envStyle.pill,
              )}
              data-sap-env={envTone}
              data-slot="local-ddic-env"
            >
              <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", envStyle.dot)} />
              <span>{formatEnvLabel(env)}</span>
            </span>
          ) : null}
          {canOpenSe16 ? (
            <SapButton
              data-slot="local-ddic-se16-button"
              onClick={() =>
                onOpenSe16 ? onOpenSe16(objectName) : nav?.openTable({ tableName: objectName })
              }
              size="xs"
              variant="outline"
            >
              <Table2Icon aria-hidden />
              SE16
            </SapButton>
          ) : null}
          <SapButton
            aria-pressed={showXml}
            data-slot="local-ddic-xml-toggle"
            onClick={() =>
              onOpenXmlFile && filePath ? onOpenXmlFile(filePath) : setShowXml((p) => !p)
            }
            size="xs"
            variant={showXml ? "secondary" : "outline"}
          >
            <Code2Icon aria-hidden />
            XML
          </SapButton>
        </div>
      </div>

      {!showXml && obj.kind === "TABL" ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b px-2.5 py-1"
          data-slot="local-ddic-tabs-row"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="inline-flex h-6 items-center gap-1.5 border-b-2 border-foreground/80 px-1 font-medium text-foreground text-xs"
              data-slot="local-ddic-fields-tab"
            >
              <span>Поля</span>
              <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                {obj.fieldCount}
              </span>
            </span>
            {obj.deliveryClass ? (
              <span className="hidden text-3xs text-muted-foreground md:inline">
                Класс поставки {obj.deliveryClass}
              </span>
            ) : null}
            {packageName ? (
              <span className="hidden text-3xs text-muted-foreground lg:inline">
                Пакет {packageName}
              </span>
            ) : null}
          </div>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5">
            <SapSearchInput
              aria-label="Поиск по полям"
              className="h-6 rounded-md text-xs"
              onChange={(e) => setFieldFilter(e.currentTarget.value)}
              placeholder="Поиск по полям…"
              size="compact"
              value={fieldFilter}
              wrapperClassName="min-w-28 max-w-52 flex-1"
            />
            <ColumnVisibilityPopover
              items={LOCAL_TABL_COLS}
              onOpenChange={setColumnsOpen}
              onToggle={(id, checked) => {
                const col = id as LocalTablColId;
                if (col !== "fieldName")
                  setVisibleColumns((p) =>
                    checked ? (p.includes(col) ? p : [...p, col]) : p.filter((x) => x !== col),
                  );
              }}
              open={columnsOpen}
              title="Колонки таблицы"
              triggerAriaLabel={`Колонки (${visibleColumns.length})`}
              triggerLabel="Колонки"
              visibleIds={visibleColumns}
            />
          </div>
        </div>
      ) : null}

      {showXml ? (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <pre
            className="overflow-auto rounded-md border border-border/60 bg-code p-2.5 font-mono text-2xs text-foreground"
            data-slot="local-ddic-xml-source"
          >
            {xml}
          </pre>
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-auto",
            obj.kind === "TABL" ? "p-0" : "gap-2.5 p-3",
          )}
        >
          {obj.kind === "TABL" ? (
            <LocalTablBody
              filter={fieldFilter}
              onNavigateDdic={navigateDdic}
              tabl={obj}
              visibleColumns={visibleColumns}
            />
          ) : obj.kind === "DTEL" ? (
            <LocalDtelBody dtel={obj} onNavigateDdic={navigateDdic} relatedFiles={relatedFiles} />
          ) : (
            <LocalDomaBody doma={obj} onNavigateDdic={navigateDdic} />
          )}
          {nested && nestedParsed?.ok ? (
            <div className={obj.kind === "TABL" ? "p-3 pt-2" : undefined}>
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-2.5"
                data-slot="local-ddic-nested-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <CornerDownRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <SapBadge className="font-mono" size="sm" variant="outline">
                      {nestedParsed.data.kind}
                    </SapBadge>
                    <span className="font-mono font-semibold text-foreground text-xs">
                      {nestedParsed.data.kind === "TABL"
                        ? nestedParsed.data.tabName
                        : nestedParsed.data.kind === "DTEL"
                          ? nestedParsed.data.rollName
                          : nestedParsed.data.domainName}
                    </span>
                    <span className="truncate font-mono text-3xs text-muted-foreground">
                      {nested.filePath}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <SapBadge size="sm" variant="secondary">
                      Локальный worktree
                    </SapBadge>
                    <SapButton onClick={() => setNested(null)} size="xs" variant="ghost">
                      Скрыть
                    </SapButton>
                  </div>
                </div>
                {nestedParsed.data.kind === "DTEL" ? (
                  <LocalDtelBody
                    dtel={nestedParsed.data}
                    onNavigateDdic={navigateDdic}
                    relatedFiles={relatedFiles}
                  />
                ) : nestedParsed.data.kind === "DOMA" ? (
                  <LocalDomaBody doma={nestedParsed.data} onNavigateDdic={navigateDdic} />
                ) : (
                  <LocalTablBody onNavigateDdic={navigateDdic} tabl={nestedParsed.data} />
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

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
  readonly nav?: DdicNav | undefined;
  readonly onNavigateObject?:
    | ((target: { readonly type: string; readonly name: string }) => void)
    | undefined;
  readonly onOpenTable?: ((tableName: string) => void) | undefined;
  readonly localXml?: LocalDdicXmlPreviewConfig | undefined;
  readonly initialDetails?: SapObjectDetails | undefined;
}

export function ObjectDefinitionView(props: ObjectDefinitionViewProps) {
  const [language, setLanguage] = useState("R");
  const [nonce, setNonce] = useState(0);
  const [drillStack, setDrillStack] = useState<
    readonly { readonly type: string; readonly name: string }[]
  >([]);

  if (props.localXml) {
    return (
      <LocalDdicCard
        className="min-h-0 flex-1 rounded-none border-0"
        env={props.localXml.env}
        filePath={props.localXml.filePath}
        nav={props.nav}
        onClose={props.onClose}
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
    );
  }

  const activeTarget = drillStack.at(-1) ?? props.target;
  const objectType = objectTypeCode(activeTarget.type);

  return (
    <ObjectDefinitionBody
      {...props}
      key={`${props.workspaceId}:${objectType}:${activeTarget.name}:${props.profileId ?? ""}:${language}:${nonce}`}
      language={language}
      onClose={() =>
        drillStack.length > 0 ? setDrillStack((p) => p.slice(0, -1)) : props.onClose()
      }
      onLanguageChange={setLanguage}
      onNavigateObject={(next) => {
        if (props.onNavigateObject) props.onNavigateObject(next);
        else if (props.nav?.openObjectDefinition) props.nav.openObjectDefinition(next);
        else setDrillStack((p) => [...p, next]);
      }}
      onReload={() => setNonce((v) => v + 1)}
      target={activeTarget}
    />
  );
}

function ObjectDefinitionBody({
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
}: ObjectDefinitionViewProps & {
  readonly language: string;
  readonly onLanguageChange: (l: string) => void;
  readonly onReload: () => void;
}) {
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
  const [offset, setOffset] = useState(0);
  const [languageMode, setLanguageMode] = useState(
    language === "R" || language === "E" ? language : "custom",
  );
  const [languageDraft, setLanguageDraft] = useState(
    language === "R" || language === "E" ? "" : language,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP object definition from RPC
  useEffect(() => {
    if (!validLanguage || initialDetails !== undefined) return;
    const c = new AbortController();
    void fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId,
      objectType,
      objectName,
      language: requestedLanguage,
      profileId,
      signal: c.signal,
    })
      .then((res) => {
        if (!c.signal.aborted) {
          setDetails(res.details);
          setResolvedAsStructure(res.resolvedAsStructure);
          setError(null);
          setPending(false);
        }
      })
      .catch((cause: unknown) => {
        if (!c.signal.aborted) {
          setError(
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось прочитать определение объекта SAP.",
          );
          setPending(false);
        }
      });
    return () => c.abort();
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

  const rawAttrs = Array.isArray(details?.attributes) ? details.attributes : [];
  const attributes =
    details?.packageName?.trim() &&
    !rawAttrs.some((a) => /^(пакет|package|devclass)$/i.test(a.label.trim()))
      ? [{ label: "Пакет", value: details.packageName.trim() }, ...rawAttrs]
      : rawAttrs;
  const rawResolvedType = details?.type ?? (resolvedAsStructure ? "STRU" : objectType);
  const resolvedType = objectTypeCode(rawResolvedType);
  const isStructureObj =
    resolvedAsStructure ||
    initialRequestType === "STRUCTURE" ||
    resolvedType === "STRU" ||
    resolvedType === "INTTAB" ||
    /^(STRUCTURE|INTTAB)$/i.test(rawResolvedType.trim()) ||
    isStructureAttr(attributes);

  if (!isMessageClass) {
    return (
      <DdicDefinitionView
        details={details}
        detectAttributeTarget={detectAttributeDdicTarget}
        detectEntryTarget={detectEntryDdicTarget}
        error={error}
        isStructure={isStructureObj}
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

  const allRows = (Array.isArray(details?.sections) ? details.sections : []).flatMap((s) =>
    (Array.isArray(s.entries) ? s.entries : []).map(
      (
        entry: { readonly name: string; readonly detail: string; readonly description: string },
        index: number,
      ) => ({
        sectionTitle: s.title,
        entry,
        index,
      }),
    ),
  );
  const needle = filter.trim().toLocaleLowerCase();
  const filteredRows = needle
    ? allRows.filter((r) =>
        `${r.entry.name} ${r.entry.detail} ${r.entry.description}`
          .toLocaleLowerCase()
          .includes(needle),
      )
    : allRows;
  const { page, safeOffset, pageCount } = definitionPageWindow(offset, filteredRows.length);
  const visibleRows = filteredRows.slice(safeOffset, safeOffset + DEFINITION_PAGE_SIZE);
  const draftValid = /^[A-Z0-9]$/.test(languageDraft);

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
        <SapObjectIcon type={rawResolvedType} />
        <SapBadge className="font-mono" size="sm" variant="outline">
          {resolvedType}
        </SapBadge>
        <span className="min-w-0 truncate font-mono font-semibold text-xs">{objectName}</span>
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
          {objectTypeName(rawResolvedType) ?? "Объект SAP"}
        </span>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
        {details?.description ? (
          <p className="text-muted-foreground text-xs">{details.description}</p>
        ) : null}
        {attributes.length > 0 ? (
          <SapKeyValue dense items={attributes.map((a) => ({ label: a.label, value: a.value }))} />
        ) : null}
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <SapSelect
            ariaLabel="Язык сообщений"
            className="w-44"
            disabled={pending}
            onValueChange={(v) => {
              if (v === "custom") {
                setLanguageMode("custom");
                return;
              }
              setLanguageMode(v);
              setOffset(0);
              onLanguageChange(v);
            }}
            options={LANGUAGE_OPTIONS}
            value={languageMode}
          />
          {languageMode === "custom" ? (
            <>
              <SapInput
                aria-label="Код языка SAP"
                className="w-20"
                maxLength={1}
                onChange={(e) => setLanguageDraft(e.currentTarget.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && draftValid) {
                    e.preventDefault();
                    setOffset(0);
                    onLanguageChange(languageDraft);
                  }
                }}
                placeholder="E"
                value={languageDraft}
              />
              <SapButton
                disabled={!draftValid || pending}
                onClick={() => {
                  if (draftValid) {
                    setOffset(0);
                    onLanguageChange(languageDraft);
                  }
                }}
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
            aria-label="Поиск по сообщениям"
            className="h-7 rounded-md text-xs sm:h-7"
            onChange={(e) => {
              setFilter(e.currentTarget.value);
              setOffset(0);
            }}
            placeholder="Поиск по сообщениям"
            value={filter}
          />
        ) : null}
        <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
          {allRows.length === 0 ? (
            attributes.length > 0 || pending ? null : (
              <SapEmptyState compact title="Сообщений нет" />
            )
          ) : visibleRows.length === 0 ? (
            <SapEmptyState compact title="Нет совпадений" />
          ) : (
            <div className="flex min-w-0 flex-col gap-1">
              {visibleRows.map((r) => (
                <div
                  className="flex min-w-0 items-baseline gap-2"
                  key={`${r.sectionTitle}:${r.entry.name}:${r.index}`}
                >
                  <span className="shrink-0 font-mono font-semibold text-xs">{r.entry.name}</span>
                  <span className="min-w-0 text-xs">{r.entry.description || r.entry.detail}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {filteredRows.length > DEFINITION_PAGE_SIZE ? (
          <SapPagination
            onPageChange={(p) => setOffset(pageOffset(p, DEFINITION_PAGE_SIZE))}
            page={page}
            pageCount={pageCount}
            pageSize={DEFINITION_PAGE_SIZE}
            total={filteredRows.length}
          />
        ) : null}
      </div>
    </div>
  );
}
