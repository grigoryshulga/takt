import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  Code2Icon,
  CornerDownRightIcon,
  Table2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { formatEnvLabel, normalizeSapEnvironmentTone, type SapEnvironment } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import {
  ColumnResizeHandle,
  ColumnVisibilityPopover,
  SapKeyGlyph,
  useResizableColumns,
  type ColumnVisibilityItem,
} from "../table/ColumnsPopover";
import {
  parseLocalDdicXml,
  type LocalDdicKind,
  type ParsedLocalDdicDoma,
  type ParsedLocalDdicDtel,
  type ParsedLocalDdicTabl,
} from "./ddicXmlParser";

export interface LocalDdicCardProps {
  readonly xml: string;
  readonly filePath?: string | undefined;
  readonly packageName?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
  readonly nav?:
    | Pick<
        SapLaneNavigation,
        | "openObjectDefinition"
        | "openTable"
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

const TAB_CLASS_LABELS: Readonly<Record<string, string>> = {
  TRANSP: "Прозрачная таблица",
  INTTAB: "Структура",
  APPEND: "Append-структура",
  POOL: "Пул-таблица",
  CLUSTER: "Кластерная таблица",
  VIEW: "Ракурс",
};

function formatFieldLength(length: number | undefined, decimals: number | undefined): string {
  if (length === undefined) return "-";
  if (decimals !== undefined && decimals > 0) return `${length},${decimals}`;
  return String(length);
}

function formatTypeSpec(
  dataType: string | undefined,
  length: number | undefined,
  decimals: number | undefined,
): string {
  if (!dataType) return "-";
  if (length === undefined) return dataType;
  if (decimals !== undefined && decimals > 0) return `${dataType}(${length},${decimals})`;
  return `${dataType}(${length})`;
}

function findRelatedFile(
  relatedFiles: Readonly<Record<string, string>> | undefined,
  kind: LocalDdicKind,
  name: string,
): { readonly filePath: string; readonly content: string } | null {
  if (!relatedFiles) return null;
  const upperName = name.trim().toUpperCase();
  const lowerName = upperName.toLowerCase().replaceAll("/", "#");
  const expectedSuffix = `.${kind.toLowerCase()}.xml`;

  const directKeys = [
    `${lowerName}${expectedSuffix}`,
    `${kind}:${upperName}`,
    upperName,
    lowerName,
  ];
  for (const key of directKeys) {
    const found = relatedFiles[key];
    if (found !== undefined) {
      return {
        filePath: key.endsWith(".xml") ? key : `${lowerName}${expectedSuffix}`,
        content: found,
      };
    }
  }

  for (const [key, content] of Object.entries(relatedFiles)) {
    const normalizedKey = key.replaceAll("\\", "/").toLowerCase();
    const base = normalizedKey.slice(normalizedKey.lastIndexOf("/") + 1);
    if (base === `${lowerName}${expectedSuffix}`) {
      return { filePath: key, content };
    }
  }
  return null;
}

type LocalTablColumnId =
  | "fieldName"
  | "key"
  | "rollName"
  | "domainName"
  | "dataType"
  | "length"
  | "decimals"
  | "description";

const LOCAL_TABL_COLUMN_ITEMS: readonly ColumnVisibilityItem[] = [
  { id: "fieldName", label: "Поле", locked: true },
  { id: "key", label: "Ключ" },
  { id: "rollName", label: "Элемент данных" },
  { id: "domainName", label: "Домен" },
  { id: "dataType", label: "Тип" },
  { id: "length", label: "Длина" },
  { id: "decimals", label: "Дес." },
  { id: "description", label: "Описание" },
];

const DEFAULT_LOCAL_TABL_COLUMNS: readonly LocalTablColumnId[] = [
  "fieldName",
  "key",
  "rollName",
  "dataType",
  "length",
  "description",
];

const DEFAULT_LOCAL_TABL_WIDTHS: Readonly<Record<LocalTablColumnId, number>> = {
  fieldName: 140,
  key: 52,
  rollName: 152,
  domainName: 144,
  dataType: 64,
  length: 68,
  decimals: 56,
  description: 200,
};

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
  const [visibleColumns, setVisibleColumns] = useState<readonly LocalTablColumnId[]>(
    DEFAULT_LOCAL_TABL_COLUMNS,
  );
  const [nestedTarget, setNestedTarget] = useState<{
    readonly kind: LocalDdicKind;
    readonly name: string;
    readonly filePath: string;
    readonly content: string;
  } | null>(null);

  const parsed = useMemo(() => parseLocalDdicXml(xml, filePath), [xml, filePath]);

  const navigateDdic = (type: LocalDdicKind, name: string) => {
    const clean = name.trim().toUpperCase();
    if (!clean) return;
    const localRelated = findRelatedFile(relatedFiles, type, clean);
    if (localRelated) {
      setNestedTarget({
        kind: type,
        name: clean,
        filePath: localRelated.filePath,
        content: localRelated.content,
      });
      return;
    }
    if (onNavigateObject) {
      onNavigateObject({ type, name: clean });
      return;
    }
    nav?.openObjectDefinition({ type, name: clean });
  };

  if (!parsed.ok) {
    return (
      <SapAlert size="compact" title="Не удалось разобрать локальный DDIC XML" tone="danger">
        {parsed.error}
      </SapAlert>
    );
  }

  const obj = parsed.data;
  const objectName =
    obj.kind === "TABL" ? obj.tabName : obj.kind === "DTEL" ? obj.rollName : obj.domainName;
  const canOpenSe16 = obj.kind === "TABL" && obj.tabClass !== "INTTAB" && obj.tabClass !== "APPEND";
  const envTone = env ? normalizeSapEnvironmentTone(env) : undefined;
  const envStyle = envTone ? ENV_PILL_STYLES[envTone] : undefined;
  const showHistoryControls = Boolean(nav?.navigateHistoryBack && nav?.navigateHistoryForward);

  const handleOpenSe16 = () => {
    if (onOpenSe16) {
      onOpenSe16(objectName);
      return;
    }
    nav?.openTable({ tableName: objectName });
  };

  const handleXmlAction = () => {
    if (onOpenXmlFile && filePath) {
      onOpenXmlFile(filePath);
      return;
    }
    setShowXml((prev) => !prev);
  };

  const toggleColumn = (id: string, checked: boolean) => {
    const colId = id as LocalTablColumnId;
    if (colId === "fieldName") return;
    setVisibleColumns((prev) =>
      checked
        ? prev.includes(colId)
          ? prev
          : [...prev, colId]
        : prev.filter((item) => item !== colId),
    );
  };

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
          {showHistoryControls ? (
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
              {TAB_CLASS_LABELS[obj.tabClass] ?? obj.tabClass}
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
              onClick={handleOpenSe16}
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
            onClick={handleXmlAction}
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
              onChange={(event) => setFieldFilter(event.currentTarget.value)}
              placeholder="Поиск по полям…"
              size="compact"
              value={fieldFilter}
              wrapperClassName="min-w-28 max-w-52 flex-1"
            />
            <ColumnVisibilityPopover
              items={LOCAL_TABL_COLUMN_ITEMS}
              onOpenChange={setColumnsOpen}
              onToggle={toggleColumn}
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

          {nestedTarget ? (
            <div className={obj.kind === "TABL" ? "p-3 pt-2" : undefined}>
              <NestedLocalDdicPreview
                content={nestedTarget.content}
                filePath={nestedTarget.filePath}
                onClose={() => setNestedTarget(null)}
                onNavigateDdic={navigateDdic}
                relatedFiles={relatedFiles}
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function LocalTablBody({
  tabl,
  filter = "",
  visibleColumns = DEFAULT_LOCAL_TABL_COLUMNS,
  onNavigateDdic,
}: {
  readonly tabl: ParsedLocalDdicTabl;
  readonly filter?: string | undefined;
  readonly visibleColumns?: readonly LocalTablColumnId[] | undefined;
  readonly onNavigateDdic: (type: LocalDdicKind, name: string) => void;
}) {
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const { widths, getWidth, startResize } = useResizableColumns(DEFAULT_LOCAL_TABL_WIDTHS);
  const normalizedFilter = filter.trim().toLocaleLowerCase();
  const fields = useMemo(() => {
    if (!normalizedFilter) return tabl.fields;
    return tabl.fields.filter((field) =>
      `${field.fieldName} ${field.rollName ?? ""} ${field.domainName ?? ""} ${field.dataType ?? ""} ${field.description ?? ""}`
        .toLocaleLowerCase()
        .includes(normalizedFilter),
    );
  }, [tabl.fields, normalizedFilter]);

  const activeSet = new Set(visibleColumns);
  const columns = LOCAL_TABL_COLUMN_ITEMS.filter(
    (item) => item.locked || activeSet.has(item.id as LocalTablColumnId),
  );
  const minTableWidth = columns.reduce((sum, column) => sum + getWidth(column.id), 0);

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table
        className="w-full table-fixed caption-bottom border-collapse text-2xs"
        style={minTableWidth > 0 ? { minWidth: `${minTableWidth}px` } : undefined}
      >
        <colgroup>
          {columns.map((column, index) => {
            const isLast = index === columns.length - 1;
            const explicitWidth = widths[column.id];
            const width = isLast && explicitWidth === undefined ? undefined : getWidth(column.id);
            return <col key={column.id} style={width ? { width: `${width}px` } : undefined} />;
          })}
        </colgroup>
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/55 text-left text-3xs text-muted-foreground backdrop-blur-xs">
          <tr className="h-7">
            {columns.map((column) => (
              <th
                className={cn(
                  "relative h-7 whitespace-nowrap px-2.5 align-middle font-medium",
                  column.id === "key"
                    ? "text-center"
                    : column.id === "length" || column.id === "decimals"
                      ? "text-right"
                      : undefined,
                )}
                key={column.id}
              >
                <span className="block truncate">{column.label}</span>
                <ColumnResizeHandle
                  columnLabel={column.label}
                  onPointerDown={(event) =>
                    startResize(column.id, event, column.id === "key" ? 44 : 56)
                  }
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => {
            const rowKey = `${field.fieldName}:${field.precField ?? ""}:${field.rollName ?? ""}`;
            const active = selectedRowKey === rowKey;
            return (
              <tr
                className={cn(
                  "h-8 cursor-pointer border-border/50 border-b transition-colors last:border-b-0",
                  active ? "bg-accent/65 text-foreground" : "hover:bg-muted/40",
                )}
                data-state={active ? "selected" : undefined}
                key={rowKey}
                onClick={() => setSelectedRowKey((current) => (current === rowKey ? null : rowKey))}
              >
                {columns.map((column) => {
                  const id = column.id as LocalTablColumnId;
                  switch (id) {
                    case "fieldName":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-medium font-mono text-foreground"
                          key={id}
                        >
                          {field.fieldName}
                        </td>
                      );
                    case "key":
                      return (
                        <td
                          className="h-8 whitespace-nowrap px-2 py-0 text-center align-middle"
                          data-key-field={field.isKey ? "true" : undefined}
                          key={id}
                        >
                          {field.isKey ? <SapKeyGlyph className="mx-auto" /> : null}
                        </td>
                      );
                    case "rollName":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono"
                          key={id}
                        >
                          {field.isInclude && field.precField ? (
                            <button
                              aria-label={`TABL ${field.precField}`}
                              className="inline-flex h-6 max-w-full items-center gap-1 truncate rounded px-1 font-mono text-2xs text-info-foreground underline-offset-2 transition-colors hover:bg-info/10 hover:underline"
                              data-ddic-link={`TABL:${field.precField}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateDdic("TABL", field.precField!);
                              }}
                              type="button"
                            >
                              <span className="truncate">{field.precField}</span>
                              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                            </button>
                          ) : field.rollName ? (
                            <button
                              aria-label={`DTEL ${field.rollName}${field.dataType ? ` · ${formatTypeSpec(field.dataType, field.length, field.decimals)}` : ""}`}
                              className="inline-flex h-6 max-w-full items-center truncate rounded px-1 font-mono text-2xs text-[var(--sap-obj-tabl)] underline-offset-2 transition-colors hover:bg-muted/70 hover:underline"
                              data-ddic-link={`DTEL:${field.rollName}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateDdic("DTEL", field.rollName!);
                              }}
                              type="button"
                            >
                              <span className="truncate">{field.rollName}</span>
                            </button>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                      );
                    case "domainName":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono text-[var(--sap-obj-intf)]"
                          key={id}
                        >
                          {field.domainName ?? "-"}
                        </td>
                      );
                    case "dataType":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle font-mono text-muted-foreground"
                          key={id}
                        >
                          {field.dataType ?? "-"}
                        </td>
                      );
                    case "length":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 text-right align-middle font-mono text-muted-foreground tabular-nums"
                          key={id}
                        >
                          {visibleColumns.includes("decimals")
                            ? (field.length ?? "-")
                            : formatFieldLength(field.length, field.decimals)}
                        </td>
                      );
                    case "decimals":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 text-right align-middle font-mono text-muted-foreground tabular-nums"
                          key={id}
                        >
                          {field.decimals ?? 0}
                        </td>
                      );
                    case "description":
                      return (
                        <td
                          className="h-8 truncate whitespace-nowrap px-2.5 py-0 align-middle text-muted-foreground"
                          key={id}
                        >
                          {field.description ?? "-"}
                        </td>
                      );
                  }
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

function LocalDtelBody({
  dtel,
  relatedFiles,
  onNavigateDdic,
}: {
  readonly dtel: ParsedLocalDdicDtel;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
  readonly onNavigateDdic: (type: LocalDdicKind, name: string) => void;
}) {
  const relatedDomain = useMemo(() => {
    if (!dtel.domainName || !relatedFiles) return null;
    const found = findRelatedFile(relatedFiles, "DOMA", dtel.domainName);
    if (!found) return null;
    const parsed = parseLocalDdicXml(found.content, found.filePath);
    return parsed.ok && parsed.data.kind === "DOMA" ? parsed.data : null;
  }, [dtel.domainName, relatedFiles]);

  const typeSpec = formatTypeSpec(
    dtel.dataType ?? relatedDomain?.dataType,
    dtel.length ?? relatedDomain?.length,
    dtel.decimals ?? relatedDomain?.decimals,
  );
  const primaryLabel =
    dtel.labels.medium ?? dtel.labels.long ?? dtel.labels.short ?? dtel.labels.heading;

  return (
    <div className="flex flex-col gap-2">
      {dtel.description ? <p className="text-foreground text-xs">{dtel.description}</p> : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        {dtel.domainName ? (
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Домен</span>
            <button
              aria-label={`DOMA ${dtel.domainName}`}
              className="inline-flex items-center gap-1 rounded border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-info-foreground text-2xs transition-colors hover:bg-info/16"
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

      {dtel.labels.heading || dtel.labels.short || dtel.labels.medium || dtel.labels.long ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-border/60 bg-muted/25 px-2.5 py-2 text-2xs">
          {dtel.labels.short ? (
            <>
              <dt className="text-muted-foreground">Краткая</dt>
              <dd className="text-foreground">{dtel.labels.short}</dd>
            </>
          ) : null}
          {dtel.labels.medium ? (
            <>
              <dt className="text-muted-foreground">Средняя</dt>
              <dd className="text-foreground">{dtel.labels.medium}</dd>
            </>
          ) : null}
          {dtel.labels.long ? (
            <>
              <dt className="text-muted-foreground">Длинная</dt>
              <dd className="text-foreground">{dtel.labels.long}</dd>
            </>
          ) : null}
          {dtel.labels.heading ? (
            <>
              <dt className="text-muted-foreground">Заголовок</dt>
              <dd className="text-foreground">{dtel.labels.heading}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {relatedDomain && relatedDomain.fixedValues.length > 0 ? (
        <FixedValuesRow values={relatedDomain.fixedValues} />
      ) : null}
    </div>
  );
}

function LocalDomaBody({
  doma,
  onNavigateDdic,
}: {
  readonly doma: ParsedLocalDdicDoma;
  readonly onNavigateDdic: (type: LocalDdicKind, name: string) => void;
}) {
  const typeSpec = formatTypeSpec(doma.dataType, doma.length, doma.decimals);
  const flags: string[] = [];
  if (doma.lowercase) flags.push("Нижний регистр");
  if (doma.signFlag) flags.push("Со знаком");
  if (doma.conversionExit) flags.push(`Конверсия ${doma.conversionExit}`);

  return (
    <div className="flex flex-col gap-2">
      {doma.description ? <p className="text-foreground text-xs">{doma.description}</p> : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        <span className="font-mono text-foreground">{typeSpec}</span>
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
              className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-foreground text-2xs transition-colors hover:bg-muted"
              data-ddic-link={`TABL:${doma.valueTable}`}
              onClick={() => onNavigateDdic("TABL", doma.valueTable!)}
              type="button"
            >
              <span>{doma.valueTable}</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </button>
          </div>
        ) : null}
        {flags.map((flag) => (
          <SapBadge key={flag} size="sm" variant="secondary">
            {flag}
          </SapBadge>
        ))}
      </div>

      {doma.fixedValues.length > 0 ? <FixedValuesRow values={doma.fixedValues} /> : null}
    </div>
  );
}

function FixedValuesRow({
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
      {values.map((val) => (
        <span
          className="inline-flex items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-2xs"
          key={`${val.low}:${val.high ?? ""}:${val.description ?? ""}`}
        >
          <span className="font-mono font-semibold text-foreground">
            {val.high ? `${val.low}..${val.high}` : val.low}
          </span>
          {val.description ? (
            <span className="text-muted-foreground">{val.description}</span>
          ) : null}
        </span>
      ))}
    </div>
  );
}

function NestedLocalDdicPreview({
  content,
  filePath,
  relatedFiles,
  onNavigateDdic,
  onClose,
}: {
  readonly content: string;
  readonly filePath: string;
  readonly relatedFiles?: Readonly<Record<string, string>> | undefined;
  readonly onNavigateDdic: (type: LocalDdicKind, name: string) => void;
  readonly onClose: () => void;
}) {
  const parsed = useMemo(() => parseLocalDdicXml(content, filePath), [content, filePath]);
  if (!parsed.ok) return null;
  const obj = parsed.data;
  const name =
    obj.kind === "TABL" ? obj.tabName : obj.kind === "DTEL" ? obj.rollName : obj.domainName;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-2.5"
      data-slot="local-ddic-nested-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <SapBadge className="font-mono" size="sm" variant="outline">
            {obj.kind}
          </SapBadge>
          <span className="font-mono font-semibold text-foreground text-xs">{name}</span>
          <span className="truncate font-mono text-3xs text-muted-foreground">{filePath}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <SapBadge size="sm" variant="secondary">
            Локальный worktree
          </SapBadge>
          <SapButton onClick={onClose} size="xs" variant="ghost">
            Скрыть
          </SapButton>
        </div>
      </div>

      {obj.kind === "DTEL" ? (
        <LocalDtelBody dtel={obj} onNavigateDdic={onNavigateDdic} relatedFiles={relatedFiles} />
      ) : obj.kind === "DOMA" ? (
        <LocalDomaBody doma={obj} onNavigateDdic={onNavigateDdic} />
      ) : (
        <LocalTablBody onNavigateDdic={onNavigateDdic} tabl={obj} />
      )}
    </div>
  );
}
