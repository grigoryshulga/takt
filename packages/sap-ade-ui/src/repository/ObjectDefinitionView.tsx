import {
  ArrowLeftIcon,
  Code2Icon,
  ExternalLinkIcon,
  FileCodeIcon,
  RefreshCwIcon,
  Table2Icon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  normalizeDdicDefinition,
  objectTypeCode,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapDdicComponent,
  SapDdicDefinition,
  SapDdicFixedValue,
  SapDdicLinkTarget,
  SapObjectDetails,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";
import {
  ColumnVisibilityPopover,
  SapKeyGlyph,
  type ColumnVisibilityItem,
} from "../table/ColumnsPopover";
import { SapDataGrid, type SapDataGridColumn } from "../table/TableGrids";
import * as dm from "./ddicDefinitionModel";
import { parseLocalDdicXml, type ParsedLocalDdicDoma } from "./ddicXmlParser";
import { MAX_TRANSPARENT_TABLE_NAME_LENGTH, pageOffset } from "./repositoryModel";

type Opt<T> = T | undefined;
type DdicNav = Pick<
  SapLaneNavigation,
  | "openTable"
  | "openObjectDefinition"
  | "openInspector"
  | "canNavigateBack"
  | "canNavigateForward"
  | "backHistoryLabel"
  | "forwardHistoryLabel"
  | "navigateHistoryBack"
  | "navigateHistoryForward"
>;
type FieldColId = "name" | "key" | "rollname" | "datatype" | "length" | "description";
interface UnifiedField {
  readonly name: string;
  readonly isKey: boolean;
  readonly rollName?: Opt<string>;
  readonly typeText: string;
  readonly lengthText: string;
  readonly description?: Opt<string>;
  readonly isInclude?: Opt<boolean>;
  readonly link?: Opt<SapDdicLinkTarget>;
}

const PAGE_SZ = 30;
const LANG_OPTS = [
  { value: "", label: "Язык профиля" },
  { value: "RU", label: "RU" },
  { value: "EN", label: "EN" },
];
const BUILTIN = new Set(
  "ACCP CHAR CLNT CUKY CURR D16D D16N D16R D34D D34N D34R DATN DATS DEC DF16_DEC DF16_RAW DF34_DEC DF34_RAW FLTP INT1 INT2 INT4 INT8 LANG LCHR LRAW NUMC PREC QUAN RAW RSTR SSTR STRG STRING TIMN TIMS UNIT UTCL VARC XSTRING".split(
    " ",
  ),
);
const RETRY_RE =
  /invalid ddic object name for this type|invalid_target|invalid_ddic_kind|not a transparent table|is a structure|inttab|http_404|\b404\b|not found/i;
const FIELD_COLS: readonly ColumnVisibilityItem[] = [
  { id: "name", label: "Поле", locked: true },
  { id: "key", label: "Ключ" },
  { id: "rollname", label: "Элемент данных" },
  { id: "datatype", label: "Тип" },
  { id: "length", label: "Длина" },
  { id: "description", label: "Описание" },
];
const DEF_COLS: readonly FieldColId[] = [
  "name",
  "key",
  "rollname",
  "datatype",
  "length",
  "description",
];
const FIELD_W: Readonly<Record<FieldColId, number>> = {
  name: 148,
  key: 48,
  rollname: 152,
  datatype: 88,
  length: 64,
  description: 220,
};
const S = {
  root: "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground",
  hdr: cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2 overflow-hidden"),
  kv: "grid grid-cols-[minmax(110px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-card/50 p-3 text-xs",
  box: "divide-y divide-border/50 rounded-lg border border-border/60 bg-card/50 text-xs",
  link: "inline-flex cursor-pointer items-center gap-1 font-mono text-[var(--sap-obj-tabl)] hover:underline",
  chip: "inline-flex cursor-pointer items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground hover:bg-accent/60",
};

export function definitionPageWindow(offset: number, total: number) {
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SZ));
  const page = Math.min(Math.floor(offset / PAGE_SZ), pageCount - 1);
  return { page, safeOffset: pageOffset(page, PAGE_SZ), pageCount };
}
export function resolveObjectDetailsRequestType(objectType: string, objectName: string): string {
  const c = objectTypeCode(objectType);
  return c === "STRU" ||
    c === "INTTAB" ||
    (c === "TABL" && objectName.trim().length > MAX_TRANSPARENT_TABLE_NAME_LENGTH)
    ? "STRUCTURE"
    : c;
}
export function shouldRetryTableAsStructure(requestType: string, cause: unknown): boolean {
  if (requestType !== "TABL") return false;
  if (
    cause instanceof SapRpcError &&
    (cause.httpStatus === 404 ||
      /^(?:INVALID_TARGET|INVALID_DDIC_KIND|HTTP_404|NOT_FOUND)$/i.test(cause.code))
  )
    return true;
  const code =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : "";
  return RETRY_RE.test(`${code} ${cause instanceof Error ? cause.message : String(cause ?? "")}`);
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
  readonly language?: Opt<string>;
  readonly profileId?: Opt<string | null>;
  readonly signal?: Opt<AbortSignal>;
}): Promise<FetchObjectDetailsResult> {
  const init = resolveObjectDetailsRequestType(input.objectType, input.objectName);
  const call = (type: string) =>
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
    return { details: await call(init), resolvedAsStructure: init === "STRUCTURE" };
  } catch (cause) {
    if (input.signal?.aborted || !shouldRetryTableAsStructure(init, cause)) throw cause;
    const d = await call("STRUCTURE");
    return { details: d.type ? d : { ...d, type: "STRUCTURE" }, resolvedAsStructure: true };
  }
}

const ddicId = (raw: string) => {
  const m = /\b(\/[A-Z0-9_]+\/[A-Z0-9_]+|[A-Z][A-Z0-9_]{1,29})\b/.exec(raw.toUpperCase())?.[1];
  return m && !BUILTIN.has(m) ? m : null;
};
export function detectAttributeDdicTarget(label: string, value: string): SapDdicLinkTarget | null {
  const name = ddicId(value);
  if (!name) return null;
  const l = label.trim().toLowerCase();
  if (/домен|domain/.test(l)) return { type: "DOMA", name };
  if (/элемент\s*данных|data\s*element|rollname/.test(l)) return { type: "DTEL", name };
  if (/таблица\s*значений|value\s*table|таблица|структура|row\s*type|тип\s*строки|include/.test(l))
    return { type: "TABL", name };
  return /табличн.*тип|table\s*type/.test(l) ? { type: "TTYP", name } : null;
}
export function detectEntryDdicTarget(entry: {
  readonly name: string;
  readonly detail?: Opt<string>;
  readonly description?: Opt<string>;
}): SapDdicLinkTarget | null {
  const d = entry.detail?.trim() ?? "";
  if (!d) return null;
  if (/^\.(?:INCLUDE|APPEND)$/i.test(entry.name.trim())) {
    const id = ddicId(d);
    return id ? { type: "TABL", name: id } : null;
  }
  const first = d.split(/[·|,]/)[0]?.trim() ?? "";
  if (/\(/.test(first)) return null;
  const id = ddicId(first);
  return id ? { type: "DTEL", name: id } : null;
}

const DdicLink = ({
  target,
  onOpen,
  chip,
}: {
  target: SapDdicLinkTarget;
  onOpen?: Opt<(t: SapDdicLinkTarget) => void>;
  chip?: boolean;
}) => {
  const code = objectTypeCode(target.type),
    name = target.name.trim().toUpperCase();
  return (
    <button
      className={chip ? S.chip : S.link}
      data-ddic-link={`${code}:${name}`}
      onClick={() => onOpen?.({ type: code, name })}
      type="button"
    >
      <span className="truncate">{chip ? dm.formatDdicLinkChipText(target) : name}</span>
      {chip && <ExternalLinkIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />}
    </button>
  );
};

function DdicBody({
  description,
  pills,
  kvRows,
  fields,
  fixedValues,
  filter,
  visCols,
  onOpenTarget,
  extra,
}: {
  description?: Opt<string>;
  pills?: readonly string[];
  kvRows: readonly (readonly [string, ReactNode])[];
  fields: readonly UnifiedField[];
  fixedValues: readonly SapDdicFixedValue[];
  filter: string;
  visCols: readonly FieldColId[];
  onOpenTarget?: Opt<(t: SapDdicLinkTarget) => void>;
  extra?: ReactNode;
}) {
  const q = filter.trim().toLowerCase();
  const rows = useMemo(
    () =>
      q
        ? fields.filter((f) =>
            `${f.name} ${f.rollName ?? ""} ${f.typeText} ${f.description ?? ""}`
              .toLowerCase()
              .includes(q),
          )
        : fields,
    [fields, q],
  );
  const cols = useMemo<readonly SapDataGridColumn<UnifiedField>[]>(
    () =>
      FIELD_COLS.filter((i) => i.locked || visCols.includes(i.id as FieldColId)).map((c) => {
        const id = c.id as FieldColId;
        return {
          id,
          label: c.label,
          width: FIELD_W[id],
          minWidth: id === "key" ? 44 : 56,
          align: id === "key" ? "center" : id === "length" ? "right" : "left",
          mono: id !== "description" && id !== "key",
          dataCellAttrs:
            id === "key" ? (f) => ({ "data-key-field": f.isKey ? "true" : undefined }) : undefined,
          renderCell: (f) =>
            id === "name" ? (
              <span
                className={cn(
                  "font-mono",
                  f.isInclude ? "italic text-muted-foreground" : "font-medium",
                )}
              >
                {f.name}
              </span>
            ) : id === "key" ? (
              f.isKey ? (
                <SapKeyGlyph className="mx-auto" />
              ) : null
            ) : id === "rollname" ? (
              f.link ? (
                <DdicLink onOpen={onOpenTarget} target={f.link} />
              ) : (
                f.rollName || "-"
              )
            ) : id === "datatype" ? (
              f.typeText || "-"
            ) : id === "length" ? (
              f.lengthText || "-"
            ) : (
              f.description || "-"
            ),
        };
      }),
    [onOpenTarget, visCols],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
      {pills && pills.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {pills.map((p) => (
            <SapBadge key={p} size="sm" variant="outline">
              {p}
            </SapBadge>
          ))}
        </div>
      )}
      {kvRows.length > 0 && (
        <dl className={S.kv}>
          {kvRows.map(([k, v]) => (
            <div className="contents" key={k}>
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words font-mono">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {fields.length > 0 && (
        <SapDataGrid
          columns={cols}
          defaultWidth={120}
          emptyMessage={!rows.length ? "Полей нет." : null}
          rowKey={(f, i) => `${f.name}:${i}`}
          rows={rows}
        />
      )}
      {fixedValues.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-2xs font-medium text-muted-foreground">
            Фиксированные значения ({fixedValues.length})
          </div>
          <div className={S.box}>
            {fixedValues.map((fv) => (
              <div
                className="flex items-center gap-3 px-3 py-1.5"
                key={`${fv.low}:${fv.high ?? ""}`}
              >
                <span className="w-24 shrink-0 font-mono font-medium">
                  {dm.formatDdicFixedValueRange(fv)}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {fv.description || "-"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {extra}
    </div>
  );
}

export interface DdicDefinitionViewProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string };
  readonly resolvedType: string;
  readonly isStructure: boolean;
  readonly details: SapObjectDetails | null;
  readonly pending: boolean;
  readonly error: string;
  readonly profile?: Opt<TargetProfile>;
  readonly language?: Opt<string>;
  readonly onLanguageChange?: Opt<(lang: string) => void>;
  readonly onReload: () => void;
  readonly onClose: () => void;
  readonly onOpenTable?: Opt<(tableName: string) => void>;
  readonly onNavigateObject?: Opt<
    (target: { readonly type: string; readonly name: string }) => void
  >;
  readonly nav?: Opt<DdicNav>;
}

export function DdicDefinitionView(p: DdicDefinitionViewProps) {
  const { target, resolvedType, isStructure, details, pending, error, nav } = p;
  const [filter, setFilter] = useState(""),
    [colsOpen, setColsOpen] = useState(false),
    [visCols, setVisCols] = useState<readonly FieldColId[]>(DEF_COLS);
  const ddic = useMemo<SapDdicDefinition | undefined>(
    () => (details?.ddic ? normalizeDdicDefinition(details.ddic) : undefined),
    [details?.ddic],
  );
  const openTarget = (t: SapDdicLinkTarget) =>
    p.onNavigateObject ? p.onNavigateObject(t) : nav?.openObjectDefinition(t);
  const showSe16 =
    dm.isTransparentTable(ddic, resolvedType, isStructure) &&
    Boolean(p.onOpenTable || nav?.openTable);
  const showHist = Boolean(nav?.navigateHistoryBack && nav?.navigateHistoryForward);
  const fields: UnifiedField[] = useMemo(
    () =>
      (ddic?.components ?? []).map((f: SapDdicComponent) => ({
        name: f.name,
        isKey: f.isKey,
        rollName: f.dataElement,
        typeText: dm.formatDdicTechnicalType(f.dataType, f.length, f.decimals) || f.dataType || "",
        lengthText: f.length ? String(f.length) : "-",
        description: f.description,
        isInclude: f.isInclude || f.name.startsWith("."),
        link: f.typeTarget ?? (f.dataElement ? { type: "DTEL", name: f.dataElement } : undefined),
      })),
    [ddic?.components],
  );

  const tt = ddic?.tableType,
    de = ddic?.dataElement,
    dom = ddic?.domain;
  const kvRows: [string, ReactNode][] = [
    ...(details?.packageName ? [["Пакет", details.packageName] as [string, ReactNode]] : []),
    ...(ddic?.tabClass
      ? [["Категория", dm.formatDdicTabClass(ddic.tabClass)] as [string, ReactNode]]
      : []),
    ...(ddic?.deliveryClass ? [["Класс поставки", ddic.deliveryClass] as [string, ReactNode]] : []),
    ...(tt
      ? [
          ["Режим доступа", dm.formatDdicAccessMode(tt.accessMode)] as [string, ReactNode],
          [
            "Тип строки",
            tt.rowTarget ? (
              <DdicLink chip onOpen={openTarget} target={tt.rowTarget} />
            ) : tt.rowType ? (
              <DdicLink chip onOpen={openTarget} target={{ type: "TABL", name: tt.rowType }} />
            ) : (
              "-"
            ),
          ] as [string, ReactNode],
          ["Определение ключа", dm.formatDdicKeyDef(tt.keyDef)] as [string, ReactNode],
          ["Вид ключа", dm.formatDdicKeyKind(tt.keyKind)] as [string, ReactNode],
        ]
      : []),
    ...(de
      ? [
          ...(de.domainName
            ? [
                [
                  "Домен",
                  <DdicLink
                    chip
                    key="de-dom"
                    onOpen={openTarget}
                    target={{ type: "DOMA", name: de.domainName }}
                  />,
                ] as [string, ReactNode],
              ]
            : []),
          [
            "Технический тип",
            dm.formatDdicTechnicalType(de.dataType, de.length, de.decimals) || "-",
          ] as [string, ReactNode],
          ...(de.labels?.map((l): [string, ReactNode] => [
            `Метка (${dm.formatDdicLabelKind(l.kind)})`,
            l.text,
          ]) ?? []),
        ]
      : []),
    ...(dom
      ? [
          [
            "Технический тип",
            dm.formatDdicTechnicalType(dom.dataType, dom.length, dom.decimals) || "-",
          ] as [string, ReactNode],
          ...(dom.valueTable
            ? [
                [
                  "Таблица значений",
                  <DdicLink
                    chip
                    key="dom-vt"
                    onOpen={openTarget}
                    target={{ type: "TABL", name: dom.valueTable }}
                  />,
                ] as [string, ReactNode],
              ]
            : []),
          ...(dom.conversionExit
            ? [["Conversion exit", dom.conversionExit] as [string, ReactNode]]
            : []),
        ]
      : []),
    ...(details && !ddic
      ? (details.attributes ?? []).map((a): [string, ReactNode] => {
          const l = detectAttributeDdicTarget(a.label, a.value);
          return [a.label, l ? <DdicLink chip onOpen={openTarget} target={l} /> : a.value];
        })
      : []),
  ];

  return (
    <div
      className={S.root}
      data-ddic-kind={ddic?.kind ?? resolvedType}
      data-slot="ddic-definition-view"
    >
      <div className={S.hdr} data-surface-subheader>
        <div className="flex min-w-0 items-center gap-1.5">
          {showHist ? (
            <SapNavigationHistoryControls
              backLabel={nav?.backHistoryLabel}
              canBack={Boolean(nav?.canNavigateBack)}
              canForward={Boolean(nav?.canNavigateForward)}
              forwardLabel={nav?.forwardHistoryLabel}
              onBack={() => nav?.navigateHistoryBack?.()}
              onForward={() => nav?.navigateHistoryForward?.()}
            />
          ) : (
            <SapButton onClick={p.onClose} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              Назад
            </SapButton>
          )}
          <SapObjectIcon type={resolvedType} />
          <span className="truncate font-mono font-semibold text-xs">{target.name}</span>
          <SapBadge size="sm" variant="outline">
            {dm.formatDdicKindLabel(ddic?.kind ?? resolvedType)}
          </SapBadge>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {fields.length > 0 && (
            <SapSearchInput
              aria-label="Поиск по полям"
              className="h-6 text-xs"
              onChange={(e) => setFilter(e.currentTarget.value)}
              placeholder="Поиск…"
              size="compact"
              value={filter}
              wrapperClassName="w-32"
            />
          )}
          {fields.length > 0 && (
            <ColumnVisibilityPopover
              items={FIELD_COLS}
              onOpenChange={setColsOpen}
              onToggle={(id, chk) =>
                id !== "name" &&
                setVisCols((prev) =>
                  chk ? [...prev, id as FieldColId] : prev.filter((x) => x !== id),
                )
              }
              open={colsOpen}
              visibleIds={visCols}
            />
          )}
          {p.onLanguageChange && (
            <SapSelect
              ariaLabel="Язык описаний"
              className="w-24"
              onValueChange={p.onLanguageChange}
              options={LANG_OPTS}
              size="compact"
              value={p.language ?? ""}
            />
          )}
          {showSe16 && (
            <SapButton
              data-slot="object-definition-se16-button"
              onClick={() =>
                p.onOpenTable
                  ? p.onOpenTable(target.name)
                  : nav?.openTable({ tableName: target.name })
              }
              size="xs"
              variant="outline"
            >
              <Table2Icon aria-hidden className="size-3.5" />
              SE16
            </SapButton>
          )}
          <SapButton disabled={pending} onClick={p.onReload} size="xs" variant="ghost">
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>
      {error && (
        <div className="p-3">
          <SapAlert size="compact" title="Не удалось загрузить объект" tone="danger">
            {error}
          </SapAlert>
        </div>
      )}
      {pending && !details ? (
        <div className="p-3">
          <SapInspectorTabSkeleton count={4} />
        </div>
      ) : (
        <DdicBody
          description={details?.description}
          fields={fields}
          filter={filter}
          fixedValues={dom?.fixedValues ?? []}
          kvRows={kvRows}
          onOpenTarget={openTarget}
          visCols={visCols}
          extra={
            !ddic &&
            (details?.sections ?? []).map((sec) => (
              <div className="space-y-1.5" key={sec.title}>
                <div className="text-2xs font-medium text-muted-foreground">
                  {sec.title} ({sec.entries.length})
                </div>
                <div className={S.box}>
                  {sec.entries.map((e) => {
                    const l = detectEntryDdicTarget(e);
                    return (
                      <div
                        className="flex items-center justify-between gap-2 px-3 py-1.5"
                        key={`${e.name}:${e.detail}`}
                      >
                        <span className="font-mono font-medium">{e.name}</span>
                        <span className="truncate font-mono text-2xs text-muted-foreground">
                          {l ? <DdicLink onOpen={openTarget} target={l} /> : e.detail}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          }
        />
      )}
    </div>
  );
}

export interface LocalDdicCardProps {
  readonly xml: string;
  readonly filePath: string;
  readonly packageName?: Opt<string>;
  readonly env?: Opt<SapEnvironment>;
  readonly relatedFiles?: Opt<Readonly<Record<string, string>>>;
  readonly onOpenTable?: Opt<(tableName: string) => void>;
  readonly onNavigateObject?: Opt<(target: SapDdicLinkTarget) => void>;
  readonly className?: Opt<string>;
}

export function LocalDdicCard({
  xml,
  filePath,
  packageName,
  env = "DEV",
  relatedFiles,
  onOpenTable,
  onNavigateObject,
  className,
}: LocalDdicCardProps) {
  const [tab, setTab] = useState<"card" | "xml">("card"),
    [filter, setFilter] = useState(""),
    [colsOpen, setColsOpen] = useState(false),
    [visCols, setVisCols] = useState<readonly FieldColId[]>(DEF_COLS);
  const parsed = useMemo(() => parseLocalDdicXml(xml, filePath), [filePath, xml]);
  if (!parsed.ok)
    return (
      <div className={cn("p-3", className)}>
        <SapAlert size="compact" title="Ошибка разбора DDIC XML" tone="danger">
          {parsed.error}
        </SapAlert>
      </div>
    );

  const d = parsed.data,
    name = d.kind === "TABL" ? d.tabName : d.kind === "DTEL" ? d.rollName : d.domainName,
    isTransp = d.kind === "TABL" && d.isTransparentTable;
  const relDoma: ParsedLocalDdicDoma | null =
    d.kind === "DTEL" && d.domainName && relatedFiles
      ? Object.entries(relatedFiles).reduce<ParsedLocalDdicDoma | null>((acc, [k, v]) => {
          if (acc || !k.toLowerCase().endsWith(`${d.domainName!.toLowerCase()}.doma.xml`))
            return acc;
          const r = parseLocalDdicXml(v, k);
          return r.ok && r.data.kind === "DOMA" ? r.data : null;
        }, null)
      : null;
  const fields: UnifiedField[] =
    d.kind === "TABL"
      ? d.fields.map((f) => ({
          name: f.fieldName,
          isKey: f.isKey,
          rollName: f.rollName,
          typeText:
            dm.formatDdicTechnicalType(f.dataType, f.length, f.decimals) || f.dataType || "",
          lengthText: f.length !== undefined ? String(f.length) : "-",
          description: f.description,
          isInclude: f.isInclude,
          link:
            f.isInclude && f.precField
              ? { type: "TABL", name: f.precField }
              : f.rollName
                ? { type: "DTEL", name: f.rollName }
                : undefined,
        }))
      : [];
  const kvRows: [string, ReactNode][] =
    d.kind === "DTEL"
      ? [
          ...(d.domainName
            ? [
                [
                  "Домен",
                  <DdicLink
                    chip
                    key="loc-de-dom"
                    onOpen={onNavigateObject}
                    target={{ type: "DOMA", name: d.domainName }}
                  />,
                ] as [string, ReactNode],
              ]
            : []),
          ["Тип", dm.formatDdicTechnicalType(d.dataType, d.length, d.decimals) || "-"],
          ...(d.labels.short ? [["Краткая", d.labels.short] as [string, ReactNode]] : []),
          ...(d.labels.medium ? [["Средняя", d.labels.medium] as [string, ReactNode]] : []),
          ...(d.labels.long ? [["Длинная", d.labels.long] as [string, ReactNode]] : []),
          ...(d.labels.heading ? [["Заголовок", d.labels.heading] as [string, ReactNode]] : []),
        ]
      : d.kind === "DOMA"
        ? [
            ["Тип", dm.formatDdicTechnicalType(d.dataType, d.length, d.decimals) || "-"],
            ...(d.valueTable
              ? [
                  [
                    "Таблица значений",
                    <DdicLink
                      chip
                      key="loc-dom-vt"
                      onOpen={onNavigateObject}
                      target={{ type: "TABL", name: d.valueTable }}
                    />,
                  ] as [string, ReactNode],
                ]
              : []),
            ...(d.conversionExit
              ? [["Conversion exit", d.conversionExit] as [string, ReactNode]]
              : []),
          ]
        : [];
  const pills =
    d.kind === "TABL"
      ? [
          dm.formatDdicTabClass(d.tabClass) || (isTransp ? "Прозрачная таблица" : "Структура"),
          d.deliveryClass ? `Класс поставки ${d.deliveryClass}` : "",
          packageName ? `Пакет ${packageName}` : "",
        ].filter(Boolean)
      : [];

  return (
    <div className={cn(S.root, className)} data-ddic-kind={d.kind} data-slot="local-ddic-card">
      <div className={S.hdr} data-surface-subheader>
        <div className="flex min-w-0 items-center gap-1.5">
          <SapObjectIcon type={d.kind === "TABL" && !isTransp ? "STRU" : d.kind} />
          <span className="truncate font-mono font-semibold text-xs">{name}</span>
          <SapBadge size="sm" variant="secondary">
            Локальный worktree
          </SapBadge>
          <SapContourBadge env={env} size="sm" />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isTransp && (
            <SapButton
              data-slot="local-ddic-se16-button"
              onClick={() => onOpenTable?.(d.tabName)}
              size="xs"
              variant="outline"
            >
              <Table2Icon aria-hidden className="size-3.5" />
              SE16
            </SapButton>
          )}
          <SapButton
            data-slot="local-ddic-xml-toggle"
            onClick={() => setTab((t) => (t === "card" ? "xml" : "card"))}
            size="xs"
            variant="ghost"
          >
            {tab === "card" ? (
              <Code2Icon aria-hidden className="size-3.5" />
            ) : (
              <FileCodeIcon aria-hidden className="size-3.5" />
            )}
            <span>{tab === "card" ? "XML" : "Карточка"}</span>
          </SapButton>
        </div>
      </div>
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b px-3 py-1.5"
        data-slot="local-ddic-tabs-row"
      >
        <SapTabs
          ariaLabel="Режим DDIC"
          items={[
            { id: "card", label: "Карточка" },
            { id: "xml", label: "XML" },
          ]}
          onValueChange={(v) => setTab(v as "card" | "xml")}
          size="sm"
          value={tab}
        />
        {tab === "card" && d.kind === "TABL" && (
          <div className="ml-auto flex items-center gap-1.5">
            <SapSearchInput
              aria-label="Поиск по полям"
              className="h-6 text-xs"
              onChange={(e) => setFilter(e.currentTarget.value)}
              placeholder="Поиск по полям…"
              size="compact"
              value={filter}
              wrapperClassName="w-40"
            />
            <ColumnVisibilityPopover
              items={FIELD_COLS}
              onOpenChange={setColsOpen}
              onToggle={(id, chk) =>
                id !== "name" &&
                setVisCols((prev) =>
                  chk ? [...prev, id as FieldColId] : prev.filter((x) => x !== id),
                )
              }
              open={colsOpen}
              visibleIds={visCols}
            />
          </div>
        )}
      </div>
      {tab === "xml" ? (
        <pre className="m-0 min-h-0 flex-1 overflow-auto p-3.5 font-mono text-2xs leading-relaxed text-foreground">
          {xml}
        </pre>
      ) : (
        <DdicBody
          description={d.description}
          fields={fields}
          filter={filter}
          fixedValues={d.kind === "DOMA" ? d.fixedValues : (relDoma?.fixedValues ?? [])}
          kvRows={kvRows}
          onOpenTarget={onNavigateObject}
          pills={pills}
          visCols={visCols}
        />
      )}
    </div>
  );
}

export interface LocalDdicXmlPreviewConfig {
  readonly content: string;
  readonly filePath: string;
  readonly packageName?: Opt<string>;
  readonly env?: Opt<SapEnvironment>;
  readonly relatedFiles?: Opt<Readonly<Record<string, string>>>;
}
export interface ObjectDefinitionViewProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly target: { readonly type: string; readonly name: string };
  readonly profile?: Opt<TargetProfile>;
  readonly profileId?: Opt<string | null>;
  readonly nav?: Opt<DdicNav>;
  readonly onClose: () => void;
  readonly onOpenTable?: Opt<(tableName: string) => void>;
  readonly onNavigateObject?: Opt<
    (target: { readonly type: string; readonly name: string }) => void
  >;
  readonly localXml?: Opt<LocalDdicXmlPreviewConfig>;
  readonly initialDetails?: Opt<SapObjectDetails | null>;
}

export function ObjectDefinitionView(props: ObjectDefinitionViewProps) {
  if (props.localXml) {
    return (
      <LocalDdicCard
        env={props.localXml.env}
        filePath={props.localXml.filePath}
        onNavigateObject={(t) =>
          props.onNavigateObject ? props.onNavigateObject(t) : props.nav?.openObjectDefinition(t)
        }
        onOpenTable={(n) =>
          props.onOpenTable ? props.onOpenTable(n) : props.nav?.openTable({ tableName: n })
        }
        packageName={props.localXml.packageName}
        relatedFiles={props.localXml.relatedFiles}
        xml={props.localXml.content}
      />
    );
  }
  return (
    <RemoteObjectDefinition
      {...props}
      key={`${props.workspaceId}:${props.target.type}:${props.target.name}:${props.profileId ?? ""}`}
    />
  );
}

function RemoteObjectDefinition(props: ObjectDefinitionViewProps) {
  const { workspaceId, client, target, profileId } = props;
  const [language, setLanguage] = useState(""),
    [nonce, setNonce] = useState(0);
  const [st, setSt] = useState<{
    details: SapObjectDetails | null;
    isStructure: boolean;
    pending: boolean;
    error: string;
  }>({
    details: props.initialDetails ?? null,
    isStructure: resolveObjectDetailsRequestType(target.type, target.name) === "STRUCTURE",
    pending: !props.initialDetails,
    error: "",
  });
  const delayed = useDelayedLoading(st.pending),
    ctrlRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP object definition with structure fallback
  useEffect(() => {
    if (props.initialDetails && nonce === 0 && !language) return;
    ctrlRef.current?.abort();
    const ctrl = (ctrlRef.current = new AbortController());
    let active = true;
    void Promise.resolve().then(() => active && setSt((s) => ({ ...s, pending: true, error: "" })));
    void fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId,
      objectType: target.type,
      objectName: target.name,
      language: language || undefined,
      profileId,
      signal: ctrl.signal,
    })
      .then(
        (res) =>
          !ctrl.signal.aborted &&
          setSt({
            details: res.details,
            isStructure: res.resolvedAsStructure,
            pending: false,
            error: "",
          }),
      )
      .catch(
        (cause: unknown) =>
          !ctrl.signal.aborted &&
          setSt((s) => ({
            ...s,
            pending: false,
            error:
              cause instanceof Error && cause.message
                ? cause.message
                : "Не удалось загрузить объект SAP.",
          })),
      );
    return () => {
      active = false;
      ctrl.abort();
    };
  }, [
    client,
    language,
    nonce,
    profileId,
    props.initialDetails,
    target.name,
    target.type,
    workspaceId,
  ]);
  if (!st.details && !st.pending && !st.error)
    return <SapEmptyState compact title="Объект не найден" />;
  return (
    <DdicDefinitionView
      details={st.details}
      error={st.error}
      isStructure={st.isStructure}
      language={language}
      nav={props.nav}
      onClose={props.onClose}
      onLanguageChange={setLanguage}
      onNavigateObject={props.onNavigateObject}
      onOpenTable={props.onOpenTable}
      onReload={() => setNonce((n) => n + 1)}
      pending={delayed && !st.details}
      profile={props.profile}
      resolvedType={
        st.details?.type ? objectTypeCode(st.details.type) : objectTypeCode(target.type)
      }
      target={target}
      workspaceId={workspaceId}
    />
  );
}
