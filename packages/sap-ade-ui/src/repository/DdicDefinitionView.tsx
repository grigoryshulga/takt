// oxlint-disable effecttsgo/global-timers -- browser renderer copy-feedback timer outside the Effect runtime.
import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  CornerDownRightIcon,
  SearchCodeIcon,
  Table2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeSapObjectDetails, objectTypeCode, type TargetProfile } from "../core/models";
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
import { SapSearchInput } from "../core/ui/SapInput";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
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
import { pageOffset } from "./repositoryModel";

const COMPONENT_FILTER_THRESHOLD = 12;
const COMPONENT_PAGE_SIZE = 50;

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
  readonly detectAttributeTarget?:
    | ((label: string, value: string) => SapDdicLinkTarget | null)
    | undefined;
  readonly detectEntryTarget?:
    | ((entry: SapObjectDetailsEntry) => SapDdicLinkTarget | null)
    | undefined;
}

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

function DdicDefinitionSkeleton() {
  return (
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
        <SapSkeleton className="h-4 w-5/6" />
      </div>
      <SapSkeleton className="h-3.5 w-36" />
      <div className="flex flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card p-2.5">
        <SapSkeleton className="h-4 w-full" />
        <SapSkeleton className="h-4 w-full" />
        <SapSkeleton className="h-4 w-10/12" />
      </div>
    </div>
  );
}

function TableTypeSection({
  tableType,
  onNavigate,
}: {
  readonly tableType: SapDdicTableTypeInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const rowTech = formatDdicTechnicalType(tableType.dataType, tableType.length, tableType.decimals);
  const propItems: KeyValueRowItem[] = [];
  if (tableType.accessMode) {
    propItems.push({
      key: "accessMode",
      label: "Вид таблицы",
      value: formatDdicAccessMode(tableType.accessMode),
    });
  }
  if (tableType.rowTarget) {
    propItems.push({
      key: "rowType",
      label: "Тип строки",
      value: <DdicLinkChip onNavigate={onNavigate} target={tableType.rowTarget} />,
    });
  } else if (tableType.rowType || rowTech) {
    propItems.push({
      key: "rowType",
      label: "Тип строки",
      value: <span className="font-mono text-2xs">{tableType.rowType || rowTech}</span>,
    });
  }
  if (tableType.keyDef) {
    propItems.push({
      key: "keyDef",
      label: "Вид ключа",
      value: formatDdicKeyDef(tableType.keyDef),
    });
  }
  if (tableType.keyKind) {
    propItems.push({
      key: "keyKind",
      label: "Уникальность",
      value: (
        <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
          {formatDdicKeyKind(tableType.keyKind)}
        </span>
      ),
    });
  }
  if (tableType.keyFields.length > 0) {
    propItems.push({
      key: "keyFields",
      label: "Ключевые поля",
      value: (
        <span className="break-words font-mono text-2xs">
          {tableType.keyFields.map((field) => field.fieldName).join(", ")}
        </span>
      ),
    });
  }

  return (
    <>
      {propItems.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Свойства табличного типа" />
          <KeyValueCard items={propItems} />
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
                {tableType.keyFields.map((field) => {
                  const tech = formatDdicTechnicalType(
                    field.dataType,
                    field.length,
                    field.decimals,
                  );
                  return (
                    <tr key={field.fieldName}>
                      <td className="truncate px-2.5 py-1.5 font-mono text-foreground">
                        {field.fieldName}
                      </td>
                      <td className="truncate px-2 py-1.5">
                        {field.dataElement ? (
                          <DdicInlineLink
                            onNavigate={onNavigate}
                            target={{ type: "DTEL", name: field.dataElement }}
                            text={field.dataElement}
                          />
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="truncate px-2.5 py-1.5 text-right font-mono text-muted-foreground">
                        {tech || "-"}
                      </td>
                    </tr>
                  );
                })}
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

  const normalizedFilter = filter.trim().toLocaleLowerCase();
  const filtered = normalizedFilter
    ? components.filter((item) =>
        `${item.name} ${item.dataElement ?? ""} ${item.dataType ?? ""} ${item.description ?? ""}`
          .toLocaleLowerCase()
          .includes(normalizedFilter),
      )
    : components;

  const pageCount = Math.max(1, Math.ceil(filtered.length / COMPONENT_PAGE_SIZE));
  const currentPage = Math.min(Math.floor(offset / COMPONENT_PAGE_SIZE), pageCount - 1);
  const safeOffset = pageOffset(currentPage, COMPONENT_PAGE_SIZE);
  const visible = filtered.slice(safeOffset, safeOffset + COMPONENT_PAGE_SIZE);

  const componentRows = (() => {
    const counts = new Map<string, number>();
    return visible.map((comp) => {
      const baseKey = `${comp.name}:${comp.dataElement ?? ""}:${comp.typeTarget?.name ?? ""}:${comp.isInclude ? "inc" : "fld"}`;
      const seq = (counts.get(baseKey) ?? 0) + 1;
      counts.set(baseKey, seq);
      return { comp, rowKey: seq === 1 ? baseKey : `${baseKey}#${seq}` };
    });
  })();

  const showKeyColumn = kind === "TABL" || components.some((item) => item.isKey);
  const sectionTitle = kind === "TABL" ? "Компоненты таблицы" : "Компоненты структуры";

  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <SectionHeading count={components.length} title={sectionTitle} />
      {components.length > COMPONENT_FILTER_THRESHOLD ? (
        <SapSearchInput
          aria-label="Фильтр компонентов"
          className="h-7 rounded-md text-xs sm:h-7"
          onChange={(event) => {
            setFilter(event.currentTarget.value);
            setOffset(0);
          }}
          placeholder="Фильтр полей и типов…"
          value={filter}
        />
      ) : null}

      {components.length === 0 ? (
        <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-4 text-center text-muted-foreground text-xs">
          Компоненты не определены
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-4 text-center text-muted-foreground text-xs">
          Нет совпадений по фильтру
        </div>
      ) : (
        <div className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card">
          <table className="w-full table-fixed border-collapse text-2xs">
            <thead className="border-border/50 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
              <tr>
                {showKeyColumn ? <th className="w-[42px] px-2 py-1.5 font-medium">Ключ</th> : null}
                <th className="px-2 py-1.5 font-medium">Поле и описание</th>
                <th className="w-[34%] px-2 py-1.5 font-medium">Элемент данных</th>
                <th className="w-[22%] px-2 py-1.5 text-right font-medium">Тип</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {componentRows.map(({ comp, rowKey }) => {
                const tech = formatDdicTechnicalType(comp.dataType, comp.length, comp.decimals);
                const resolvedLinkTarget: SapDdicLinkTarget | null = comp.typeTarget
                  ? comp.typeTarget
                  : comp.dataElement
                    ? { type: "DTEL", name: comp.dataElement }
                    : null;
                const linkLabel = comp.dataElement || comp.typeTarget?.name || "";

                return (
                  <tr className={comp.isInclude ? "bg-muted/25" : undefined} key={rowKey}>
                    {showKeyColumn ? (
                      <td className="px-2 py-1.5 align-top">
                        {comp.isKey ? (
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
                        {comp.isInclude ? (
                          <CornerDownRightIcon
                            aria-hidden
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                        ) : null}
                        <span className="truncate font-mono font-medium text-foreground">
                          {comp.name}
                        </span>
                      </div>
                      {comp.description ? (
                        <div className="mt-0.5 truncate text-3xs text-muted-foreground">
                          {comp.description}
                        </div>
                      ) : null}
                    </td>
                    <td className="min-w-0 truncate px-2 py-1.5 align-top">
                      {resolvedLinkTarget && linkLabel ? (
                        <DdicInlineLink
                          onNavigate={onNavigate}
                          target={resolvedLinkTarget}
                          text={linkLabel}
                        />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                    <td className="truncate px-2 py-1.5 text-right align-top font-mono text-muted-foreground">
                      {tech || "-"}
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
          onPageChange={(nextPage) => setOffset(pageOffset(nextPage, COMPONENT_PAGE_SIZE))}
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
  dataElement,
  onNavigate,
}: {
  readonly dataElement: SapDdicDataElementInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const techItems: KeyValueRowItem[] = [];
  if (dataElement.domainName) {
    techItems.push({
      key: "domain",
      label: "Домен",
      value: (
        <DdicLinkChip
          onNavigate={onNavigate}
          target={{ type: "DOMA", name: dataElement.domainName }}
        />
      ),
    });
  }
  if (dataElement.dataType) {
    techItems.push({
      key: "dataType",
      label: "Тип данных",
      value: <span className="font-mono text-2xs">{dataElement.dataType}</span>,
    });
  }
  if (dataElement.length !== undefined) {
    techItems.push({
      key: "length",
      label: "Длина",
      value: <span className="font-mono text-2xs">{dataElement.length}</span>,
    });
  }
  if (dataElement.decimals !== undefined) {
    techItems.push({
      key: "decimals",
      label: "Десятичные знаки",
      value: <span className="font-mono text-2xs">{dataElement.decimals}</span>,
    });
  }
  if (dataElement.outputLength !== undefined) {
    techItems.push({
      key: "outputLength",
      label: "Длина вывода",
      value: <span className="font-mono text-2xs">{dataElement.outputLength}</span>,
    });
  }
  if (dataElement.searchHelp) {
    techItems.push({
      key: "searchHelp",
      label: "Средство поиска",
      value: <span className="font-mono text-2xs">{dataElement.searchHelp}</span>,
    });
  }
  if (dataElement.memoryId) {
    techItems.push({
      key: "memoryId",
      label: "Параметр памяти",
      value: <span className="font-mono text-2xs">{dataElement.memoryId}</span>,
    });
  }

  return (
    <>
      {techItems.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Технические характеристики" />
          <KeyValueCard items={techItems} />
        </section>
      ) : null}

      {dataElement.labels.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading count={dataElement.labels.length} title="Подписи полей" />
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
                {dataElement.labels.map((label) => (
                  <tr key={`${label.kind}:${label.length ?? ""}:${label.text}`}>
                    <td className="truncate px-2.5 py-1.5 text-muted-foreground">
                      {formatDdicLabelKind(label.kind)}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-muted-foreground">
                      {label.length !== undefined ? label.length : "-"}
                    </td>
                    <td className="break-words px-2.5 py-1.5 text-foreground">{label.text}</td>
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
  domain,
  onNavigate,
}: {
  readonly domain: SapDdicDomainInfo;
  readonly onNavigate: (next: SapDdicLinkTarget) => void;
}) {
  const techType = formatDdicTechnicalType(domain.dataType, domain.length, domain.decimals);
  const techItems: KeyValueRowItem[] = [];
  if (domain.dataType) {
    techItems.push({
      key: "dataType",
      label: "Тип данных",
      value: <span className="font-mono text-2xs">{domain.dataType}</span>,
    });
  }
  if (domain.length !== undefined) {
    techItems.push({
      key: "length",
      label: "Длина",
      value: <span className="font-mono text-2xs">{domain.length}</span>,
    });
  }
  if (domain.decimals !== undefined && domain.decimals > 0) {
    techItems.push({
      key: "decimals",
      label: "Десятичные знаки",
      value: <span className="font-mono text-2xs">{domain.decimals}</span>,
    });
  }
  if (domain.outputLength !== undefined) {
    techItems.push({
      key: "outputLength",
      label: "Длина вывода",
      value: <span className="font-mono text-2xs">{domain.outputLength}</span>,
    });
  }
  techItems.push({
    key: "caseSign",
    label: "Регистр / Знак",
    value: (
      <div className="flex flex-wrap gap-1">
        <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
          {domain.lowercase ? "Нижний регистр" : "Верхний регистр"}
        </span>
        {domain.signFlag ? (
          <span className="inline-flex items-center rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground">
            Со знаком
          </span>
        ) : null}
      </div>
    ),
  });
  if (domain.conversionExit) {
    techItems.push({
      key: "conversionExit",
      label: "Процедура преобр.",
      value: <span className="font-mono text-2xs">{domain.conversionExit}</span>,
    });
  }
  if (domain.valueTable) {
    techItems.push({
      key: "valueTable",
      label: "Таблица значений",
      value: (
        <DdicLinkChip onNavigate={onNavigate} target={{ type: "TABL", name: domain.valueTable }} />
      ),
    });
  }

  return (
    <>
      {techItems.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Технические характеристики" />
          <KeyValueCard items={techItems} />
        </section>
      ) : null}

      <section className="flex min-w-0 flex-col gap-1.5">
        <SectionHeading count={domain.fixedValues.length} title="Фиксированные значения" />
        {domain.fixedValues.length === 0 ? (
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
                {domain.fixedValues.map((item) => (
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
  const attrItems: KeyValueRowItem[] = (() => {
    const counts = new Map<string, number>();
    return details.attributes
      .filter((item) => item.label || item.value)
      .map((item) => {
        const baseKey = `${item.label}:${item.value}`;
        const seq = (counts.get(baseKey) ?? 0) + 1;
        counts.set(baseKey, seq);
        const linkTarget = detectAttributeTarget?.(item.label, item.value) ?? null;
        return {
          key: seq === 1 ? baseKey : `${baseKey}#${seq}`,
          label: item.label || "Свойство",
          value: linkTarget ? (
            <DdicLinkChip onNavigate={onNavigate} target={linkTarget} />
          ) : (
            <span className="break-words">{item.value || "-"}</span>
          ),
        };
      });
  })();

  const keyedSections = (() => {
    const secCounts = new Map<string, number>();
    return details.sections.map((section) => {
      const baseSecKey = `${section.title}:${section.total}`;
      const secSeq = (secCounts.get(baseSecKey) ?? 0) + 1;
      secCounts.set(baseSecKey, secSeq);
      const entryCounts = new Map<string, number>();
      const entries = section.entries.map((entry) => {
        const baseEntryKey = `${entry.name}:${entry.detail}:${entry.description}`;
        const entrySeq = (entryCounts.get(baseEntryKey) ?? 0) + 1;
        entryCounts.set(baseEntryKey, entrySeq);
        return {
          entry,
          rowKey: entrySeq === 1 ? baseEntryKey : `${baseEntryKey}#${entrySeq}`,
        };
      });
      return {
        section,
        sectionKey: secSeq === 1 ? baseSecKey : `${baseSecKey}#${secSeq}`,
        entries,
      };
    });
  })();

  return (
    <>
      {attrItems.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <SectionHeading title="Свойства объекта" />
          <KeyValueCard items={attrItems} />
        </section>
      ) : null}

      {keyedSections.map(({ section, sectionKey, entries }) => (
        <section className="flex min-w-0 flex-col gap-1.5" key={sectionKey}>
          <SectionHeading
            count={section.total > 0 ? section.total : section.entries.length}
            title={section.title || "Состав"}
          />
          {entries.length > 0 ? (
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
                  {entries.map(({ entry, rowKey }) => {
                    const linkTarget = detectEntryTarget?.(entry) ?? null;
                    return (
                      <tr key={rowKey}>
                        <td className="truncate px-2.5 py-1.5 font-mono text-foreground">
                          {entry.name || "-"}
                        </td>
                        <td className="truncate px-2 py-1.5 font-mono text-muted-foreground">
                          {linkTarget ? (
                            <DdicInlineLink
                              onNavigate={onNavigate}
                              target={linkTarget}
                              text={entry.detail || linkTarget.name}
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
): readonly { readonly key: string; readonly text: string; readonly mono?: boolean | undefined }[] {
  const pills: Array<{ readonly key: string; readonly text: string; readonly mono?: boolean }> = [];
  const kindLabel =
    ddic?.tabClass && (ddic.kind === "TABL" || ddic.kind === "STRU")
      ? formatDdicTabClass(ddic.tabClass) || formatDdicKindLabel(ddic.kind)
      : formatDdicKindLabel(ddic?.kind ?? badgeType);
  if (kindLabel) {
    pills.push({ key: "kind", text: kindLabel });
  }
  if (ddic?.deliveryClass) {
    pills.push({ key: "deliveryClass", text: `Класс доставки ${ddic.deliveryClass}` });
  }
  if (details?.packageName?.trim()) {
    pills.push({ key: "package", text: `Пакет ${details.packageName.trim()}`, mono: true });
  }
  if (ddic?.active !== undefined) {
    pills.push({ key: "active", text: ddic.active ? "Активен" : "Неактивен" });
  }
  if (ddic && (ddic.kind === "TABL" || ddic.kind === "STRU") && ddic.components) {
    const fieldCount = ddic.components.length;
    const keyCount = ddic.components.filter((c) => c.isKey).length;
    pills.push({
      key: "fields",
      text: formatCountRu(fieldCount, "поле", "поля", "полей"),
    });
    if (keyCount > 0) {
      pills.push({
        key: "keys",
        text: formatCountRu(keyCount, "ключ", "ключа", "ключей"),
      });
    }
  }
  if (ddic?.kind === "DTEL" && ddic.dataElement) {
    const tech = formatDdicTechnicalType(
      ddic.dataElement.dataType,
      ddic.dataElement.length,
      ddic.dataElement.decimals,
    );
    if (tech) pills.push({ key: "tech", text: tech, mono: true });
  }
  if (ddic?.kind === "DOMA" && ddic.domain) {
    const tech = formatDdicTechnicalType(
      ddic.domain.dataType,
      ddic.domain.length,
      ddic.domain.decimals,
    );
    if (tech) pills.push({ key: "tech", text: tech, mono: true });
  }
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
    (state) => selectWorkspaceSlice(state, workspaceId)?.workspace?.profile,
  );
  const effectiveProfile =
    profile ?? (!profileId || profileId === workspaceProfile?.id ? workspaceProfile : undefined);

  const canOpenSe16 =
    !error &&
    isTransparentTable(ddic, resolvedType, isStructure) &&
    Boolean(onOpenTable || nav?.openTable);
  const canOpenWhereUsed = Boolean(nav?.openInspector);
  const showHistoryControls = Boolean(nav?.navigateHistoryBack && nav?.navigateHistoryForward);

  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copy feedback timer when unmounting
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (copiedTimer.current !== null) {
        clearTimeout(copiedTimer.current);
      }
    };
  }, []);

  const handleCopyName = () => {
    void copyToClipboard(objectName).then((ok) => {
      if (!ok || unmountedRef.current) return;
      setCopied(true);
      if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => {
        if (!unmountedRef.current) setCopied(false);
      }, 1800);
    });
  };

  const handleNavigate = (next: SapDdicLinkTarget) => {
    if (onNavigateObject) {
      onNavigateObject(next);
      return;
    }
    nav?.openObjectDefinition({
      type: next.type,
      name: next.name,
      ...(profileId ? { profileId } : {}),
    });
  };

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

  const handleOpenWhereUsed = () => {
    nav?.openInspector({
      viewKind: "whereUsed",
      objectType: badgeType,
      objectName,
      ...(profileId ? { profileId } : {}),
    });
  };

  const metadataPills = buildMetadataPills(details, ddic, badgeType);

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
          {showHistoryControls ? (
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
          <span
            className="min-w-0 flex-1 truncate font-mono font-semibold text-foreground text-xs"
            // oxlint-disable-next-line t3code/no-native-title-tooltip -- exposes full truncated SAP object name on hover
            title={objectName}
          >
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
            onClick={handleCopyName}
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
          <DdicDefinitionSkeleton />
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
            {details?.description || metadataPills.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                {details?.description ? (
                  <p className="break-words font-medium text-foreground text-sm leading-snug">
                    {details.description}
                  </p>
                ) : null}
                {metadataPills.length > 0 ? (
                  <div className="flex min-w-0 flex-wrap gap-1.5">
                    {metadataPills.map((pill) => (
                      <span
                        className={cn(
                          "inline-flex max-w-full items-center truncate rounded-sm border border-border/50 bg-muted/65 px-1.5 py-0.5 text-3xs text-muted-foreground",
                          pill.mono ? "font-mono" : undefined,
                        )}
                        key={pill.key}
                      >
                        {pill.text}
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
