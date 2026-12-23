// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { Popover } from "@base-ui/react/popover";
import {
  ArrowRightIcon,
  BracesIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  CopyIcon,
  FilterIcon,
  GitBranchIcon,
  MessageSquareShareIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatSapObjectUri } from "../core/chatBridge";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { useAbaplintClient } from "../abaplint/abaplintClient";
import {
  buildSeometarelWhere,
  canOpenMethodSource,
  classMemberFlags,
  defaultOverviewTab,
  filterMembers,
  formatSapLandscapeError,
  memberDeclaration,
  memberExposureShort,
  membersInDeclarationOrder,
  objectTypeCode,
  overviewInterfaces,
  overviewRelations,
  parseMethodParameters,
  parseSeometarelRows,
  sortMembers,
  type ClassMember,
  type ClassMemberModifier,
  type ClassMemberSort,
  type ClassOverview,
  type ClassOverviewTabId,
  type ClassRelation,
  type InspectorViewDocument,
  type ParsedMethodParameter,
  type SapEnvironment,
} from "../core/models";
import { MethodActionBar } from "../core/ui/MethodActionBar";
import { ObjectTabsRow, type ObjectTabsRowItem } from "../core/ui/ObjectTabsRow";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { ClassMemberTable } from "./ClassMemberTable";
import { MethodSourcePreview } from "./MethodSourcePreview";
import {
  createMethodSourceController,
  type MethodSourceController,
  type MethodSourceState,
} from "./methodSourceLoader";
import type { InspectorOpenSourceTarget } from "./SapInspectorPane";

const exposureOptions = [
  { value: "all", label: "Все области" },
  { value: "PUBLIC", label: "PUBLIC" },
  { value: "PROTECTED", label: "PROTECTED" },
  { value: "PRIVATE", label: "PRIVATE" },
];

const methodModifierOptions = [
  { value: "all", label: "Все модиф." },
  { value: "own", label: "Собственные" },
  { value: "redefined", label: "Переопределённые" },
  { value: "static", label: "Статические" },
  { value: "interface", label: "Интерфейсные" },
];

const attributeFilterOptions = [
  { value: "all", label: "Все" },
  { value: "static", label: "Статические" },
  { value: "const", label: "Константы" },
  { value: "readonly", label: "READ-ONLY" },
  { value: "interface", label: "Интерфейсные" },
];

const tableStaticFilterOptions = [
  { value: "all", label: "Все" },
  { value: "static", label: "Статические" },
  { value: "interface", label: "Интерфейсные" },
];

const sortOptions = [
  { value: "default", label: "По умолчанию" },
  { value: "name-asc", label: "Имя A→Z" },
  { value: "name-desc", label: "Имя Z→A" },
  { value: "exposure", label: "Область" },
];

const kindShortLabels: Readonly<Record<string, string>> = {
  METHOD: "M",
  ATTRIBUTE: "A",
  TYPE: "T",
  EVENT: "E",
  ALIAS: "AL",
};

const PARAM_DIRECTION_SHORT: Readonly<Record<string, string>> = {
  IMPORTING: "IMP",
  EXPORTING: "EXP",
  CHANGING: "CHG",
  RETURNING: "RET",
  RAISING: "EXC",
  EXCEPTIONS: "EXC",
  EXCEPTION: "EXC",
};

function paramDirectionTone(direction: string | null | undefined) {
  const upper = String(direction ?? "").toUpperCase();
  if (upper === "IMPORTING") return "info" as const;
  if (upper === "EXPORTING" || upper === "RETURNING") return "success" as const;
  if (upper === "CHANGING") return "warning" as const;
  if (upper === "RAISING" || upper === "EXCEPTIONS" || upper === "EXCEPTION") {
    return "error" as const;
  }
  return "outline" as const;
}

function cleanParamType(typeSpec: string): string {
  return typeSpec.replace(/^(?:TYPE|LIKE)\s+(?:REF\s+TO\s+)?/i, "").trim();
}

interface UsedObjectRef {
  readonly kind: "TABL" | "INTF" | "CLAS" | "TYPE";
  readonly name: string;
}

function extractUsedObjects(
  parameters: readonly ParsedMethodParameter[],
  code: string,
  memberInterfaceName?: string | undefined,
): readonly UsedObjectRef[] {
  const refs = new Map<string, UsedObjectRef>();
  const add = (kind: UsedObjectRef["kind"], rawName: string) => {
    const name = rawName.trim().toUpperCase();
    if (!name || name.length < 3 || refs.has(name)) return;
    refs.set(name, { kind, name });
  };

  if (memberInterfaceName) {
    add("INTF", memberInterfaceName);
  }

  for (const param of parameters) {
    const raw = cleanParamType(param.typeSpec);
    if (!raw) {
      if (param.direction === "RAISING" && /^(?:ZCX_|CX_)/i.test(param.name)) {
        add("CLAS", param.name);
      }
      continue;
    }
    const base = raw.split(/[-\s]/)[0] ?? "";
    if (/^(?:ZCX_|CX_)/i.test(base)) add("CLAS", base);
    else if (/^(?:ZCL_|CL_)/i.test(base)) add("CLAS", base);
    else if (/^(?:ZIF_|IF_)/i.test(base)) add("INTF", base);
    else if (/^[ZY][A-Z0-9_]{2,}$/i.test(base)) add("TYPE", base);
  }

  if (code) {
    for (const match of code.matchAll(/\bFROM\s+([zy][a-z0-9_]{2,})\b/gi)) {
      if (match[1]) add("TABL", match[1]);
    }
    for (const match of code.matchAll(/\bRAISE\s+EXCEPTION\s+TYPE\s+([a-z0-9_]{3,})\b/gi)) {
      if (match[1]) add("CLAS", match[1]);
    }
  }

  return Array.from(refs.values()).slice(0, 12);
}

export type OverviewPaneTabId = ClassOverviewTabId;

export interface ClassOverviewPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav?: SapLaneNavigation | undefined;
  readonly viewKey?: string | undefined;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly onNavigateObject: (type: "CLAS" | "INTF", name: string) => void;
  readonly onOpenSource: (target?: InspectorOpenSourceTarget) => void;
  readonly onOpenUnit?: (() => void) | undefined;
  readonly onOverviewLoaded?: ((overview: ClassOverview) => void) | undefined;
  readonly onSendToChat?: ((text: string) => void) | undefined;
  readonly openingSource?: boolean | undefined;
  readonly initialTab?: OverviewPaneTabId | undefined;
}

export function formatClassChatReference(
  objectType: string,
  objectName: string,
  memberName?: string | undefined,
): string {
  const code = objectTypeCode(objectType);
  const uri = formatSapObjectUri(code, objectName);
  const cleanMember = memberName?.trim();
  if (cleanMember) {
    return `[${objectName}=>${cleanMember}](${uri})`;
  }
  return `[${code} ${objectName}](${uri})`;
}

export async function loadSeometarelRelations(
  client: SapApiClient,
  workspaceId: string,
  objectType: string,
  objectName: string,
  signal: AbortSignal,
  profileId?: string | undefined,
): Promise<ClassRelation[]> {
  if (!objectName.trim()) return [];
  const result = await client.request(
    "sap.table.data",
    {
      workspaceId,
      name: "SEOMETAREL",
      fields: ["CLSNAME"],
      where: buildSeometarelWhere(objectType, objectName),
      maxRows: 200,
      ...(profileId ? { profileId } : {}),
    },
    {
      signal,
      timeoutMs: 15_000,
      caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
    },
  );
  return parseSeometarelRows(result?.data?.rows, objectName);
}

export type OverviewKeyAction =
  | { readonly type: "focus-search" }
  | { readonly type: "select-index"; readonly index: number }
  | { readonly type: "open-selected" }
  | { readonly type: "clear-search" }
  | null;

export function resolveDescriptionsBadge(
  changedCount: number,
  data:
    | {
        readonly components?: readonly unknown[] | undefined;
        readonly parameters?: readonly unknown[] | undefined;
      }
    | null
    | undefined,
): number | undefined {
  if (changedCount > 0) return changedCount;
  if (!data) return undefined;
  return (data.components?.length ?? 0) + (data.parameters?.length ?? 0);
}

export function resolveOverviewKeyAction(input: {
  readonly key: string;
  readonly ctrlKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly targetTag?: string | undefined;
  readonly targetEditable?: boolean | undefined;
  readonly isSearchTarget?: boolean | undefined;
  readonly query?: string | undefined;
  readonly itemCount: number;
  readonly currentIndex: number;
}): OverviewKeyAction {
  if (input.ctrlKey || input.metaKey || input.altKey) return null;
  const tag = String(input.targetTag ?? "").toUpperCase();
  const isTextField =
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || input.targetEditable === true;

  if (input.key === "/" && !isTextField) {
    return { type: "focus-search" };
  }
  if (input.key === "Escape" && input.isSearchTarget && (input.query ?? "").length > 0) {
    return { type: "clear-search" };
  }
  if ((input.key === "ArrowDown" || input.key === "ArrowUp") && tag !== "SELECT") {
    if (input.itemCount <= 0) return null;
    const base = input.currentIndex < 0 ? 0 : input.currentIndex;
    const delta = input.key === "ArrowDown" ? 1 : -1;
    const next = Math.max(0, Math.min(input.itemCount - 1, base + delta));
    return { type: "select-index", index: next };
  }
  if (input.key === "Enter" && tag !== "BUTTON" && tag !== "SELECT" && tag !== "A") {
    if (input.itemCount <= 0 || input.currentIndex < 0) return null;
    return { type: "open-selected" };
  }
  return null;
}

function errorText(cause: unknown, targetEnv?: SapEnvironment | undefined): string {
  return formatSapLandscapeError(cause, targetEnv, "Не удалось прочитать класс SAP.");
}

function exposureVariant(exposure: string | null | undefined) {
  const upper = String(exposure ?? "").toUpperCase();
  if (upper === "PUBLIC") return "success" as const;
  if (upper === "PROTECTED") return "warning" as const;
  if (upper === "PRIVATE") return "secondary" as const;
  return "outline" as const;
}

function filterTableSpecial(items: readonly ClassMember[], special: string): ClassMember[] {
  if (special === "all") return [...items];
  return items.filter((member) => {
    const flags = classMemberFlags(member);
    if (special === "static") return flags.isStatic;
    if (special === "const") return flags.isConstant;
    if (special === "readonly") return flags.isReadOnly;
    if (special === "interface") return flags.isInterface;
    return true;
  });
}

async function loadOverview(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  objectName: string,
  profileId: string | undefined,
  targetEnv: SapEnvironment | undefined,
  signal: AbortSignal,
): Promise<ClassOverview | null> {
  const options = {
    signal,
    timeoutMs: 60_000,
    caller: { surface: "editor" as const, contributionId: "sap-inspect" as const, workspaceId },
  };
  const nonDevEnv = targetEnv && targetEnv !== "DEV" ? targetEnv : undefined;
  if (viewId && !profileId && !nonDevEnv) {
    return client.request("sap.view.classOverview", { viewId, name: objectName }, options);
  }
  return client.request(
    "sap.classOverview",
    {
      workspaceId,
      name: objectName,
      ...(profileId ? { profileId } : {}),
      ...(nonDevEnv ? { targetEnv: nonDevEnv } : {}),
    },
    options,
  );
}

interface MemberBadgesProps {
  readonly member: ClassMember;
}

function MemberBadges({ member }: MemberBadgesProps) {
  const flags = classMemberFlags(member);
  const expShort = memberExposureShort(member.exposure);
  return (
    <span className="flex shrink-0 items-center gap-1" data-slot="class-member-badges">
      {expShort ? (
        <SapBadge className="font-mono" size="sm" variant={exposureVariant(member.exposure)}>
          {expShort}
        </SapBadge>
      ) : null}
      {flags.isStatic ? (
        <SapBadge className="font-mono" size="sm" variant="info">
          STAT
        </SapBadge>
      ) : null}
      {flags.isRedefined ? (
        <SapBadge className="font-mono" size="sm" variant="warning">
          REDEF
        </SapBadge>
      ) : null}
      {flags.isInterface ? (
        <SapBadge className="font-mono" size="sm" variant="outline">
          INTF
        </SapBadge>
      ) : null}
    </span>
  );
}

interface MethodSignaturePanelBodyProps {
  readonly member: ClassMember;
  readonly overview: ClassOverview;
  readonly parameters: readonly ParsedMethodParameter[];
  readonly usedObjects: readonly UsedObjectRef[];
  readonly copiedSignature: boolean;
  readonly onCopySignature: () => void;
  readonly onNavigateObject: (type: "CLAS" | "INTF", name: string) => void;
  readonly compact?: boolean | undefined;
}

function MethodSignaturePanelBody({
  member,
  overview,
  parameters,
  usedObjects,
  copiedSignature,
  onCopySignature,
  onNavigateObject,
  compact = false,
}: MethodSignaturePanelBodyProps) {
  const declaration = memberDeclaration(overview, member);

  return (
    <div
      className={cn("flex min-h-0 flex-col gap-3", compact ? "p-2.5" : "p-3")}
      data-slot="method-signature-panel"
    >
      {parameters.length > 0 ? (
        <div className="flex flex-col gap-2" data-slot="method-signature-param-list">
          {parameters.map((param) => {
            const shortDir = param.direction ? PARAM_DIRECTION_SHORT[param.direction] : null;
            const typeLabel = cleanParamType(param.typeSpec);
            const cleanDesc = param.description?.trim() || "";
            return (
              <div
                className="flex min-w-0 flex-col gap-0.5"
                data-slot="method-signature-param"
                key={`${param.direction ?? "ANY"}:${param.name}`}
              >
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {shortDir ? (
                      <SapBadge
                        className="shrink-0 font-mono"
                        size="sm"
                        variant={paramDirectionTone(param.direction)}
                      >
                        {shortDir}
                      </SapBadge>
                    ) : null}
                    <span className="truncate font-medium font-mono text-foreground text-xs">
                      {param.name}
                    </span>
                    {param.optional ? (
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">OPT</span>
                    ) : null}
                  </div>
                  {typeLabel ? (
                    <span className="min-w-0 max-w-[48%] truncate font-mono text-2xs text-[var(--sap-obj-intf)]">
                      {typeLabel}
                    </span>
                  ) : null}
                </div>
                {cleanDesc ? (
                  <p
                    className="pl-0.5 text-2xs text-muted-foreground leading-snug"
                    data-slot="method-signature-param-description"
                  >
                    {cleanDesc}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-2xs text-muted-foreground">Параметров нет.</p>
      )}

      {usedObjects.length > 0 ? (
        <div
          className="flex flex-col gap-1.5 border-border/50 border-t pt-2.5"
          data-slot="method-used-objects"
        >
          <span className="font-medium text-2xs text-muted-foreground">Используемые объекты</span>
          <div className="flex flex-col gap-1">
            {usedObjects.map((ref) => {
              const clickable = ref.kind === "CLAS" || ref.kind === "INTF";
              return (
                <div className="flex min-w-0 items-center gap-2 text-2xs" key={ref.name}>
                  <span className="w-9 shrink-0 font-mono text-3xs text-muted-foreground">
                    {ref.kind}
                  </span>
                  {clickable ? (
                    <button
                      className="min-w-0 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() =>
                        onNavigateObject(ref.kind === "INTF" ? "INTF" : "CLAS", ref.name)
                      }
                      type="button"
                    >
                      {ref.name}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate font-mono text-foreground">{ref.name}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5 border-border/50 border-t pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-2xs text-muted-foreground">Декларация</span>
          <SapIconButton
            icon={copiedSignature ? CheckIcon : CopyIcon}
            label="Копировать сигнатуру"
            onClick={onCopySignature}
            size="icon-micro"
          />
        </div>
        <pre className="max-h-28 overflow-auto rounded-md border border-border/50 bg-code p-2 font-mono text-3xs leading-relaxed text-foreground">
          {declaration}
        </pre>
      </div>
    </div>
  );
}

export function ClassOverviewPane({
  workspaceId,
  client,
  nav,
  viewKey,
  document,
  reloadToken,
  targetEnv = "DEV",
  onNavigateObject,
  onOpenSource,
  onOpenUnit,
  onOverviewLoaded,
  onSendToChat,
  openingSource = false,
  initialTab,
}: ClassOverviewPaneProps) {
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <ClassOverviewBody
      client={client}
      document={document}
      initialTab={initialTab}
      key={`${workspaceId}:${objectType}:${objectName}:${targetEnv}:${reloadToken}:${nonce}`}
      nav={nav}
      onNavigateObject={onNavigateObject}
      onOpenSource={onOpenSource}
      onOpenUnit={onOpenUnit}
      onOverviewLoaded={onOverviewLoaded}
      onRetry={() => setNonce((value) => value + 1)}
      onSendToChat={onSendToChat}
      openingSource={openingSource}
      skipInitialFetch={
        document.overview !== undefined && targetEnv === "DEV" && reloadToken === 0 && nonce === 0
      }
      targetEnv={targetEnv}
      viewKey={viewKey}
      workspaceId={workspaceId}
    />
  );
}

interface ClassOverviewBodyProps extends Omit<ClassOverviewPaneProps, "reloadToken"> {
  readonly onRetry: () => void;
  readonly skipInitialFetch: boolean;
}

function ClassOverviewBody({
  workspaceId,
  client,
  nav,
  viewKey,
  document,
  targetEnv = "DEV",
  onNavigateObject,
  onOpenSource,
  onOverviewLoaded,
  onSendToChat,
  onRetry,
  skipInitialFetch,
  initialTab,
}: ClassOverviewBodyProps) {
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const isInterface = objectType === "INTF";
  const abaplintClient = useAbaplintClient();

  const [overview, setOverview] = useState<ClassOverview | null>(document.overview ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [fallbackRelations, setFallbackRelations] = useState<readonly ClassRelation[] | null>(null);

  const [userTab, setUserTab] = useState<OverviewPaneTabId | null>(
    document.initialMethod ? "methods" : (initialTab ?? null),
  );
  const [query, setQuery] = useState("");
  const [relationQuery, setRelationQuery] = useState("");
  const [exposure, setExposure] = useState("all");
  const [modifier, setModifier] = useState<ClassMemberModifier>("all");
  const [tableSpecialFilter, setTableSpecialFilter] = useState("all");
  const [sortBy, setSortBy] = useState<ClassMemberSort>("default");
  const [interfaceFilter, setInterfaceFilter] = useState("");
  const [selectedName, setSelectedName] = useState(document.initialMethod ?? "");
  const [selectedRelationName, setSelectedRelationName] = useState("");
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [comboboxOpen, setComboboxOpen] = useState(false);
  const [signaturePopoverOpen, setSignaturePopoverOpen] = useState(false);
  const [copiedSignature, setCopiedSignature] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [inlineHierarchy, setInlineHierarchy] = useState(false);
  const [methodSource, setMethodSource] = useState<MethodSourceState>({ status: "idle" });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const methodSourceControllerRef = useRef<MethodSourceController | null>(null);

  const attachContainerRef = useCallback((node: HTMLDivElement | null) => {
    if (resizeRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = null;
    }
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;
    containerRef.current = node;
    if (!node || typeof ResizeObserver === "undefined") return;
    const applyWidth = (width: number) => {
      const next = width >= 920;
      setInlineHierarchy((prev) => (prev === next ? prev : next));
    };
    const initialWidth = node.getBoundingClientRect().width;
    if (initialWidth > 0) applyWidth(initialWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = entry.contentRect.width;
      if (width <= 0) return;
      if (resizeRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(resizeRafRef.current);
      }
      if (typeof requestAnimationFrame === "function") {
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = null;
          applyWidth(width);
        });
      } else {
        applyWidth(width);
      }
    });
    observer.observe(node);
    resizeObserverRef.current = observer;
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP class structure for the inspected class from the RPC service
  useEffect(() => {
    if (skipInitialFetch) return;
    const controller = new AbortController();
    void loadOverview(
      client,
      workspaceId,
      document.viewId,
      objectName,
      document.profileId,
      targetEnv,
      controller.signal,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setOverview(data);
        if (data) onOverviewLoaded?.(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause, targetEnv));
        setPending(false);
      });
    return () => controller.abort();
  }, [
    client,
    workspaceId,
    document.viewId,
    document.profileId,
    objectName,
    onOverviewLoaded,
    skipInitialFetch,
    targetEnv,
  ]);

  const directRelations = overviewRelations(overview, objectType);
  const shouldFetchSeometarel = Boolean(overview && objectName && !directRelations.provided);
  const relationsLoading = shouldFetchSeometarel && fallbackRelations === null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- non-blocking SEOMETAREL fallback for subclasses/implementations when backend overview omits them
  useEffect(() => {
    if (!shouldFetchSeometarel) return;
    const controller = new AbortController();
    void loadSeometarelRelations(
      client,
      workspaceId,
      objectType,
      objectName,
      controller.signal,
      document.profileId,
    )
      .then((rows) => {
        if (controller.signal.aborted) return;
        setFallbackRelations(rows);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFallbackRelations([]);
      });
    return () => controller.abort();
  }, [client, workspaceId, objectType, objectName, document.profileId, shouldFetchSeometarel]);

  const relations = directRelations.provided ? directRelations.items : (fallbackRelations ?? []);
  const orderedAll = overview ? membersInDeclarationOrder(overview) : [];
  const methodMembers = orderedAll.filter((member) => member.kind === "METHOD");
  const attributeMembers = orderedAll.filter((member) => member.kind === "ATTRIBUTE");
  const typeMembers = orderedAll.filter((member) => member.kind === "TYPE");
  const eventMembers = orderedAll.filter((member) => member.kind === "EVENT");
  const aliasMembers = orderedAll.filter((member) => member.kind === "ALIAS");

  const activeTab: OverviewPaneTabId =
    userTab ??
    defaultOverviewTab({
      methods: methodMembers.length,
      attributes: attributeMembers.length,
      types: typeMembers.length,
      events: eventMembers.length,
      aliases: aliasMembers.length,
      relations: relations.length,
    });

  const isMasterDetailTab = activeTab === "methods" || activeTab === "all";
  const isTableTab =
    activeTab === "attributes" ||
    activeTab === "types" ||
    activeTab === "events" ||
    activeTab === "aliases";

  const activeSectionSource =
    activeTab === "methods"
      ? methodMembers
      : activeTab === "attributes"
        ? attributeMembers
        : activeTab === "types"
          ? typeMembers
          : activeTab === "events"
            ? eventMembers
            : activeTab === "aliases"
              ? aliasMembers
              : orderedAll;

  const filteredMembers = isMasterDetailTab
    ? sortMembers(
        filterMembers(activeSectionSource, {
          query,
          exposure,
          modifier,
          interfaceFilter,
          overview: overview ?? undefined,
        }),
        sortBy,
      )
    : isTableTab
      ? sortMembers(
          filterTableSpecial(
            filterMembers(activeSectionSource, {
              query,
              exposure,
              interfaceFilter,
              overview: overview ?? undefined,
            }),
            tableSpecialFilter,
          ),
          sortBy,
        )
      : [];

  const normalizedSelectedName = selectedName.trim().toUpperCase();
  const selectedMemberIndex = normalizedSelectedName
    ? filteredMembers.findIndex((member) => member.name.toUpperCase() === normalizedSelectedName)
    : -1;
  const effectiveMemberIndex =
    filteredMembers.length === 0 ? -1 : selectedMemberIndex >= 0 ? selectedMemberIndex : 0;
  const selectedMember: ClassMember | undefined =
    effectiveMemberIndex >= 0 ? filteredMembers[effectiveMemberIndex] : undefined;
  const selectedFlags = selectedMember ? classMemberFlags(selectedMember) : null;
  const isSelectedMethod = Boolean(
    overview && isMasterDetailTab && selectedMember?.kind === "METHOD",
  );
  const selectedMethodName = isSelectedMethod && selectedMember ? selectedMember.name : "";
  const selectedMethodIsAbstract = Boolean(selectedFlags?.isAbstract);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages class-scoped ABAP method source cache, debounce, and abort lifecycle
  useEffect(() => {
    const controller = createMethodSourceController({
      client,
      workspaceId,
      objectName,
      onStateChange: setMethodSource,
    });
    methodSourceControllerRef.current = controller;
    return () => {
      controller.dispose();
      if (methodSourceControllerRef.current === controller) {
        methodSourceControllerRef.current = null;
      }
    };
  }, [client, workspaceId, objectName]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads or reads cached implementation source when the selected method changes
  useEffect(() => {
    const controller = methodSourceControllerRef.current;
    if (!controller) return;
    if (!selectedMethodName) {
      controller.select(null);
      return;
    }
    controller.select({
      methodName: selectedMethodName,
      isInterface,
      isAbstract: selectedMethodIsAbstract,
    });
  }, [selectedMethodName, isInterface, selectedMethodIsAbstract]);

  const parsedParameters = useMemo(
    () => (overview && selectedMember ? parseMethodParameters(overview, selectedMember) : []),
    [overview, selectedMember],
  );

  const displayedMethodSource: MethodSourceState = !selectedMethodName
    ? { status: "idle" }
    : methodSource.status !== "idle" &&
        methodSource.methodName.toUpperCase() === selectedMethodName.toUpperCase()
      ? methodSource
      : isInterface
        ? { status: "empty", methodName: selectedMethodName, reason: "interface" }
        : { status: "loading", methodName: selectedMethodName };

  const readyCode = displayedMethodSource.status === "ready" ? displayedMethodSource.code : "";
  const usedObjects = useMemo(
    () =>
      extractUsedObjects(parsedParameters, readyCode, selectedFlags?.interfaceName ?? undefined),
    [parsedParameters, readyCode, selectedFlags?.interfaceName],
  );

  if (pending) {
    return (
      <div className="flex-1 p-3" data-slot="class-overview-loading">
        <SapInspectorTabSkeleton label={`Загрузка структуры класса из ${targetEnv}...`} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-3">
        <SapAlert
          action={
            <SapButton onClick={onRetry} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          size="compact"
          title="Не удалось прочитать класс"
          tone="danger"
        >
          {error}
        </SapAlert>
      </div>
    );
  }

  if (!overview) {
    return <SapEmptyState compact title="Структура недоступна" />;
  }

  const superClass = typeof overview.superClass === "string" ? overview.superClass.trim() : "";
  const interfaces = overviewInterfaces(overview);
  const relationsLabel = isInterface ? "Реализации" : "Наследники";

  const tabItems: readonly ObjectTabsRowItem[] = [
    { id: "methods", label: "Методы", count: methodMembers.length },
    { id: "attributes", label: "Атрибуты", count: attributeMembers.length },
    { id: "types", label: "Типы", count: typeMembers.length },
    { id: "events", label: "События", count: eventMembers.length },
    { id: "aliases", label: "Псевдонимы", count: aliasMembers.length },
    { id: "relations", label: relationsLabel, count: relations.length },
    { id: "all", label: "Все", count: orderedAll.length },
  ];

  const relationNeedle = relationQuery.trim().toLocaleLowerCase();
  const filteredRelations = relationNeedle
    ? relations.filter((item) =>
        `${item.name} ${item.description ?? ""} ${item.packageName ?? ""}`
          .toLocaleLowerCase()
          .includes(relationNeedle),
      )
    : relations;

  const selectedRelationIndex = filteredRelations.findIndex(
    (item) => item.name === selectedRelationName,
  );
  const effectiveRelationIndex =
    filteredRelations.length === 0 ? -1 : selectedRelationIndex >= 0 ? selectedRelationIndex : 0;
  const selectedRelation: ClassRelation | undefined =
    effectiveRelationIndex >= 0 ? filteredRelations[effectiveRelationIndex] : undefined;

  const handleToggleInterfaceFilter = (ifaceName: string) => {
    const next = interfaceFilter.toUpperCase() === ifaceName.toUpperCase() ? "" : ifaceName;
    setInterfaceFilter(next);
    setSelectedName("");
    if (next && activeTab === "relations") {
      setUserTab(methodMembers.length > 0 ? "methods" : "all");
    }
  };

  const handleCopySignature = () => {
    if (!selectedMember) return;
    void copyToClipboard(memberDeclaration(overview, selectedMember)).then((ok) => {
      if (!ok) return;
      setCopiedSignature(true);
      setTimeout(() => setCopiedSignature(false), 1500);
    });
  };

  const handleCopyCode = () => {
    if (!readyCode) return;
    void copyToClipboard(readyCode).then((ok) => {
      if (!ok) return;
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const isSearchTarget =
      target !== null && target.tagName === "INPUT" && target.dataset.overviewSearch === "true";
    const itemCount = activeTab === "relations" ? filteredRelations.length : filteredMembers.length;
    const currentIndex = activeTab === "relations" ? effectiveRelationIndex : effectiveMemberIndex;
    const currentQuery = activeTab === "relations" ? relationQuery : query;

    const action = resolveOverviewKeyAction({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      targetTag: target?.tagName,
      targetEditable: target?.isContentEditable,
      isSearchTarget,
      query: currentQuery,
      itemCount,
      currentIndex,
    });

    if (!action) return;

    if (action.type === "focus-search") {
      event.preventDefault();
      const input = containerRef.current?.querySelector<HTMLInputElement>(
        'input[data-overview-search="true"]',
      );
      input?.focus();
      input?.select();
      return;
    }
    if (action.type === "clear-search") {
      event.preventDefault();
      if (activeTab === "relations") {
        setRelationQuery("");
      } else {
        setQuery("");
      }
      return;
    }
    if (action.type === "select-index") {
      event.preventDefault();
      if (activeTab === "relations") {
        const nextItem = filteredRelations[action.index];
        if (nextItem) setSelectedRelationName(nextItem.name);
      } else {
        const nextMember = filteredMembers[action.index];
        if (nextMember) setSelectedName(nextMember.name);
      }
      if (typeof globalThis.requestAnimationFrame === "function") {
        globalThis.requestAnimationFrame(() => {
          containerRef.current
            ?.querySelector<HTMLElement>('[data-selected="true"]')
            ?.scrollIntoView?.({ block: "nearest" });
        });
      }
      return;
    }
    if (action.type === "open-selected") {
      if (activeTab === "relations" && selectedRelation) {
        event.preventDefault();
        onNavigateObject("CLAS", selectedRelation.name);
        return;
      }
      if (isMasterDetailTab && selectedMember && canOpenMethodSource(objectType, selectedMember)) {
        event.preventDefault();
        onOpenSource(selectedMember.name);
      }
    }
  };

  const showHierarchyRow = Boolean(
    superClass || interfaces.length > 0 || relations.length > 0 || relationsLoading,
  );

  const exposureCounts = {
    all: activeSectionSource.length,
    PUBLIC: activeSectionSource.filter((m) => String(m.exposure ?? "").toUpperCase() === "PUBLIC")
      .length,
    PROTECTED: activeSectionSource.filter(
      (m) => String(m.exposure ?? "").toUpperCase() === "PROTECTED",
    ).length,
    PRIVATE: activeSectionSource.filter((m) => String(m.exposure ?? "").toUpperCase() === "PRIVATE")
      .length,
  };

  const renderHierarchyLinks = () => (
    <div className="flex min-w-0 items-center gap-x-3 gap-y-1 text-2xs">
      {superClass ? (
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-muted-foreground">Суперкласс:</span>
          <button
            className="max-w-44 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onNavigateObject("CLAS", superClass)}
            type="button"
          >
            {superClass}
          </button>
        </span>
      ) : null}

      {interfaces.length > 0 ? (
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-muted-foreground">Интерфейсы:</span>
          {interfaces.slice(0, 1).map((iface) => {
            const isFiltered = interfaceFilter.toUpperCase() === iface.name.toUpperCase();
            return (
              <span className="inline-flex min-w-0 items-center gap-0.5" key={iface.name}>
                <button
                  className={cn(
                    "max-w-44 cursor-pointer truncate font-mono underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                    isFiltered ? "font-medium text-foreground" : "text-primary",
                  )}
                  onClick={() => onNavigateObject("INTF", iface.name)}
                  type="button"
                >
                  {iface.name}
                </button>
                <SapTooltip
                  label={
                    isFiltered
                      ? "Сбросить фильтр по интерфейсу"
                      : `Только участники интерфейса ${iface.name}`
                  }
                >
                  <button
                    aria-label={`Только участники интерфейса ${iface.name}`}
                    aria-pressed={isFiltered}
                    className={cn(
                      "inline-flex size-4 cursor-pointer items-center justify-center rounded outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      isFiltered
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                    onClick={() => handleToggleInterfaceFilter(iface.name)}
                    type="button"
                  >
                    <FilterIcon aria-hidden className="size-2.5" />
                  </button>
                </SapTooltip>
              </span>
            );
          })}
          {interfaces.length > 1 ? (
            <span className="shrink-0 font-mono text-3xs text-muted-foreground">
              +{interfaces.length - 1}
            </span>
          ) : null}
          {interfaceFilter ? (
            <button
              aria-label="Сбросить фильтр по интерфейсу"
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 text-primary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => {
                setInterfaceFilter("");
                setSelectedName("");
              }}
              type="button"
            >
              <XIcon aria-hidden className="size-2.5" />
              Сбросить
            </button>
          ) : null}
        </span>
      ) : null}

      {relations.length > 0 || relationsLoading ? (
        <button
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setUserTab("relations")}
          type="button"
        >
          <GitBranchIcon aria-hidden className="size-3 shrink-0" />
          <span>{relationsLabel}</span>
          <span className="font-mono text-3xs tabular-nums">
            {relationsLoading ? "…" : relations.length}
          </span>
        </button>
      ) : null}
    </div>
  );

  const renderMethodListControls = (inPopover = false) => (
    <div className={cn("flex shrink-0 flex-col gap-1.5", inPopover ? "p-2 pb-1.5" : "p-2 pb-1.5")}>
      <div className="flex min-w-0 items-center gap-1">
        <SapSearchInput
          aria-label="Поиск участников класса"
          className="h-7 min-w-0 flex-1 rounded-md text-xs"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setSelectedName("");
          }}
          placeholder="Поиск методов…"
          size="compact"
          value={query}
          {...{ "data-overview-search": "true" }}
        />
        {!inPopover ? (
          <SapIconButton
            data-slot="class-collapse-methods"
            icon={ChevronsLeftIcon}
            label="Свернуть список методов"
            onClick={() => setLeftSidebarOpen(false)}
            size="icon-xs"
          />
        ) : null}
      </div>

      <div
        aria-label="Фильтр области видимости"
        className="flex flex-wrap items-center gap-1"
        data-slot="class-visibility-filters"
        role="group"
      >
        {(
          [
            { id: "all", label: "Все", count: exposureCounts.all, tone: "all" },
            { id: "PUBLIC", label: "PUB", count: exposureCounts.PUBLIC, tone: "pub" },
            { id: "PRIVATE", label: "PRI", count: exposureCounts.PRIVATE, tone: "pri" },
            { id: "PROTECTED", label: "PRO", count: exposureCounts.PROTECTED, tone: "pro" },
          ] as const
        ).map((pill) => {
          const active = exposure === pill.id;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border px-1.5 font-medium font-mono text-3xs leading-none tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                pill.tone === "all" &&
                  (active
                    ? "border-border bg-popover text-foreground"
                    : "border-transparent bg-muted/60 text-muted-foreground hover:text-foreground"),
                pill.tone === "pub" &&
                  (active
                    ? "border-success/60 bg-success/16 text-success-foreground"
                    : "border-transparent bg-success/10 text-success-foreground/85 hover:bg-success/16"),
                pill.tone === "pro" &&
                  (active
                    ? "border-warning/60 bg-warning-surface text-warning-foreground"
                    : "border-transparent bg-warning-surface/75 text-warning-foreground/85 hover:bg-warning-surface"),
                pill.tone === "pri" &&
                  (active
                    ? "border-border bg-muted text-foreground"
                    : "border-transparent bg-muted/70 text-muted-foreground hover:text-foreground"),
              )}
              data-visibility={pill.id}
              key={pill.id}
              onClick={() => {
                setExposure(pill.id);
                setSelectedName("");
              }}
              type="button"
            >
              <span>{pill.label}</span>
              <span className="opacity-80">{pill.count}</span>
            </button>
          );
        })}
      </div>

      {!inPopover ? (
        <div className="grid min-w-0 grid-cols-2 gap-1">
          <SapSelect
            ariaLabel="Модификатор"
            onValueChange={(value) => {
              setModifier(value as ClassMemberModifier);
              setSelectedName("");
            }}
            options={methodModifierOptions}
            size="compact"
            value={modifier}
          />
          <SapSelect
            ariaLabel="Сортировка"
            onValueChange={(value) => setSortBy(value as ClassMemberSort)}
            options={sortOptions}
            size="compact"
            value={sortBy}
          />
        </div>
      ) : null}
    </div>
  );

  const renderMemberRows = (onPicked?: () => void) => (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
      <div aria-label="Участники класса" className="flex min-w-0 flex-col gap-0.5" role="listbox">
        {filteredMembers.map((member) => {
          const key = `${member.kind ?? ""}:${member.exposure ?? ""}:${member.name}`;
          const active = selectedMember?.name === member.name;
          const openable = canOpenMethodSource(objectType, member);
          return (
            <div
              aria-selected={active}
              className={cn(
                "flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 transition-colors",
                active
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
              data-selected={active || undefined}
              key={key}
              onClick={() => {
                setSelectedName(member.name);
                onPicked?.();
              }}
              onDoubleClick={() => {
                if (openable) onOpenSource(member.name);
              }}
              role="option"
            >
              {activeTab === "all" && member.kind ? (
                <span className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded bg-muted font-mono text-3xs text-muted-foreground">
                  {kindShortLabels[member.kind] ?? member.kind[0]}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{member.name}</span>
              <MemberBadges member={member} />
            </div>
          );
        })}
      </div>
      {filteredMembers.length === 0 ? (
        <div
          className="px-2.5 py-6 text-center text-muted-foreground text-xs"
          data-slot="class-members-empty"
        >
          {activeSectionSource.length > 0 ? (
            <>
              <div className="font-medium text-foreground">Совпадений нет.</div>
              <p className="mt-0.5 text-2xs">
                Сбросьте фильтр поиска или выберите другую область видимости.
              </p>
            </>
          ) : (
            "Участников нет."
          )}
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      className="@container relative flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      data-slot="class-overview-hub"
      onKeyDown={handleKeyDown}
      ref={attachContainerRef}
      tabIndex={-1}
    >
      <ObjectTabsRow
        ariaLabel="Секции обзора класса"
        items={tabItems}
        onValueChange={(id) => {
          setUserTab(id as OverviewPaneTabId);
          setSelectedName("");
          setTableSpecialFilter("all");
        }}
        trailing={showHierarchyRow && inlineHierarchy ? renderHierarchyLinks() : undefined}
        value={activeTab}
      />

      {showHierarchyRow && !inlineHierarchy ? (
        <div
          className="flex shrink-0 items-center overflow-x-auto border-border/50 border-b bg-background px-3 py-1.5 [scrollbar-width:none]"
          data-slot="class-hierarchy-row"
        >
          {renderHierarchyLinks()}
        </div>
      ) : null}

      {isMasterDetailTab ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @[640px]:flex-row">
          {/* Narrow (<640px): single-line method selector combobox */}
          <div className="shrink-0 border-border/60 border-b bg-background px-3 py-1.5 @[640px]:hidden">
            <Popover.Root onOpenChange={setComboboxOpen} open={comboboxOpen}>
              <Popover.Trigger
                aria-label="Выбрать метод"
                className="flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-2.5 text-left outline-none transition-colors hover:bg-muted/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                data-slot="class-method-combobox"
                type="button"
              >
                <span className="min-w-0 flex-1 truncate font-medium font-mono text-foreground text-xs">
                  {selectedMember?.name ?? "Выберите метод"}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {selectedMember ? <MemberBadges member={selectedMember} /> : null}
                  <ChevronDownIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </span>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner align="start" className="z-50" side="bottom" sideOffset={4}>
                  <Popover.Popup
                    aria-label="Выбор метода"
                    className="dropdown-glass flex max-h-[60vh] w-[min(340px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border border-border/70 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
                    data-slot="class-method-combobox-popover"
                  >
                    {renderMethodListControls(true)}
                    {renderMemberRows(() => setComboboxOpen(false))}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </div>

          {/* Split & Fullscreen (>=640px): collapsible left sidebar */}
          {leftSidebarOpen ? (
            <aside
              className="hidden min-h-0 w-[260px] shrink-0 flex-col border-border/60 border-r bg-sidebar/35 @[640px]:flex @[920px]:w-[280px]"
              data-slot="class-methods-sidebar"
            >
              {renderMethodListControls(false)}
              {renderMemberRows()}
            </aside>
          ) : null}

          {/* Center code column */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selectedMember ? (
              <>
                <MethodActionBar
                  description={selectedMember.description}
                  leadingSlot={
                    !leftSidebarOpen ? (
                      <SapIconButton
                        className="hidden @[640px]:inline-flex"
                        data-slot="class-expand-methods"
                        icon={ChevronsRightIcon}
                        label="Показать список методов"
                        onClick={() => setLeftSidebarOpen(true)}
                        size="icon-xs"
                      />
                    ) : null
                  }
                  trailingSlot={
                    !rightSidebarOpen ? (
                      <SapIconButton
                        className="hidden @[1120px]:inline-flex"
                        data-slot="class-expand-signature"
                        icon={ChevronsLeftIcon}
                        label="Показать сигнатуру и параметры"
                        onClick={() => setRightSidebarOpen(true)}
                        size="icon-xs"
                      />
                    ) : null
                  }
                >
                  <Popover.Root onOpenChange={setSignaturePopoverOpen} open={signaturePopoverOpen}>
                    <Popover.Trigger
                      aria-label="Сигнатура и параметры"
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-transparent px-1.5 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground",
                        rightSidebarOpen && "@[1120px]:hidden",
                      )}
                      data-slot="method-signature-popover-trigger"
                      type="button"
                    >
                      <BracesIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="hidden @[560px]:inline">Сигнатура</span>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
                        <Popover.Popup
                          aria-label={`Сигнатура и параметры: ${selectedMember.name}`}
                          className="dropdown-glass max-h-[70vh] w-[min(400px,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-border/70 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
                          data-slot="method-signature-popover"
                        >
                          <div className="flex items-center justify-between gap-2 border-border/50 border-b px-3 py-2">
                            <span className="min-w-0 truncate font-medium font-mono text-xs">
                              {selectedMember.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {memberExposureShort(selectedMember.exposure) ? (
                                <SapBadge
                                  size="sm"
                                  variant={exposureVariant(selectedMember.exposure)}
                                >
                                  {memberExposureShort(selectedMember.exposure)}
                                </SapBadge>
                              ) : null}
                              <SapIconButton
                                icon={XIcon}
                                label="Закрыть сигнатуру"
                                onClick={() => setSignaturePopoverOpen(false)}
                                size="icon-micro"
                              />
                            </div>
                          </div>
                          <MethodSignaturePanelBody
                            compact
                            copiedSignature={copiedSignature}
                            member={selectedMember}
                            onCopySignature={handleCopySignature}
                            onNavigateObject={onNavigateObject}
                            overview={overview}
                            parameters={parsedParameters}
                            usedObjects={usedObjects}
                          />
                        </Popover.Popup>
                      </Popover.Positioner>
                    </Popover.Portal>
                  </Popover.Root>

                  {selectedMethodName ? (
                    <SapIconButton
                      disabled={!readyCode}
                      icon={copiedCode ? CheckIcon : CopyIcon}
                      label="Копировать исходный код метода"
                      onClick={handleCopyCode}
                      size="icon-xs"
                    />
                  ) : (
                    <SapIconButton
                      icon={copiedSignature ? CheckIcon : CopyIcon}
                      label="Копировать сигнатуру"
                      onClick={handleCopySignature}
                      size="icon-xs"
                    />
                  )}

                  {onSendToChat ? (
                    <SapTooltip label="Вставить ссылку на метод в чат">
                      <SapButton
                        aria-label="Вставить ссылку на метод в чат"
                        onClick={() =>
                          onSendToChat(
                            formatClassChatReference(objectType, objectName, selectedMember.name),
                          )
                        }
                        size="xs"
                        variant="ghost-muted"
                      >
                        <MessageSquareShareIcon aria-hidden />
                        <span className="hidden @[1120px]:inline">В чат</span>
                      </SapButton>
                    </SapTooltip>
                  ) : null}
                </MethodActionBar>

                {selectedMethodName ? (
                  <MethodSourcePreview
                    abaplintClient={abaplintClient}
                    client={client}
                    highlightLine={
                      document.initialMethod &&
                      selectedMethodName.toUpperCase() ===
                        document.initialMethod.trim().toUpperCase()
                        ? document.highlightLine
                        : undefined
                    }
                    key={`${objectName}:${selectedMethodName}`}
                    methodName={selectedMethodName}
                    nav={nav}
                    objectName={objectName}
                    objectType={objectType}
                    onRetry={() => {
                      methodSourceControllerRef.current?.retry({
                        methodName: selectedMethodName,
                        isInterface,
                        isAbstract: selectedMethodIsAbstract,
                      });
                    }}
                    profileId={document.profileId}
                    state={displayedMethodSource}
                    superClass={superClass || undefined}
                    targetEnv={targetEnv}
                    viewKey={viewKey}
                    workspaceId={workspaceId}
                  />
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    <pre className="overflow-auto rounded-md border border-border/60 bg-code p-3 font-mono text-2xs leading-relaxed">
                      {memberDeclaration(overview, selectedMember)}
                    </pre>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-4 text-muted-foreground text-xs">
                Выберите участника класса.
              </div>
            )}
          </div>

          {/* Fullscreen (>=1120px): collapsible right signature & parameters sidebar */}
          {rightSidebarOpen && selectedMember ? (
            <aside
              className="hidden min-h-0 w-[280px] shrink-0 flex-col overflow-y-auto border-border/60 border-l bg-sidebar/25 @[1120px]:flex"
              data-slot="class-signature-sidebar"
            >
              <div className="flex h-8 min-h-8 shrink-0 items-center justify-between gap-2 border-border/60 border-b px-3">
                <span className="truncate font-medium text-2xs text-foreground">
                  Сигнатура и параметры
                </span>
                <SapIconButton
                  data-slot="class-collapse-signature"
                  icon={ChevronsRightIcon}
                  label="Свернуть сигнатуру и параметры"
                  onClick={() => setRightSidebarOpen(false)}
                  size="icon-micro"
                />
              </div>
              <MethodSignaturePanelBody
                copiedSignature={copiedSignature}
                member={selectedMember}
                onCopySignature={handleCopySignature}
                onNavigateObject={onNavigateObject}
                overview={overview}
                parameters={parsedParameters}
                usedObjects={usedObjects}
              />
            </aside>
          ) : null}
        </div>
      ) : isTableTab ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 px-3 py-2.5">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <div className="min-w-44 flex-1">
              <SapSearchInput
                aria-label="Поиск в таблице участников"
                className="h-7 rounded-md text-xs"
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setSelectedName("");
                }}
                placeholder="Поиск по имени, типу, декларации, описанию…"
                size="compact"
                value={query}
                {...{ "data-overview-search": "true" }}
              />
            </div>
            <div className="w-32">
              <SapSelect
                ariaLabel="Область видимости"
                onValueChange={(value) => setExposure(value)}
                options={exposureOptions}
                size="compact"
                value={exposure}
              />
            </div>
            <div className="w-36">
              <SapSelect
                ariaLabel="Модификатор таблицы"
                onValueChange={(value) => setTableSpecialFilter(value)}
                options={
                  activeTab === "attributes" ? attributeFilterOptions : tableStaticFilterOptions
                }
                size="compact"
                value={tableSpecialFilter}
              />
            </div>
            <div className="w-40">
              <SapSelect
                ariaLabel="Сортировка"
                onValueChange={(value) => setSortBy(value as ClassMemberSort)}
                options={sortOptions}
                size="compact"
                value={sortBy}
              />
            </div>
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {filteredMembers.length}/{activeSectionSource.length}
            </span>
          </div>

          <ClassMemberTable
            items={filteredMembers}
            kind={
              activeTab === "attributes"
                ? "ATTRIBUTE"
                : activeTab === "types"
                  ? "TYPE"
                  : activeTab === "events"
                    ? "EVENT"
                    : "ALIAS"
            }
            onNavigateInterface={(iface) => onNavigateObject("INTF", iface)}
            onSelect={(name) => setSelectedName(name)}
            overview={overview}
            selectedName={selectedMember?.name ?? ""}
            totalCount={activeSectionSource.length}
          />
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 px-3 py-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <div className="min-w-44 flex-1">
              <SapSearchInput
                aria-label={`Поиск: ${relationsLabel}`}
                className="h-7 rounded-md text-xs"
                onChange={(event) => {
                  setRelationQuery(event.currentTarget.value);
                  setSelectedRelationName("");
                }}
                placeholder={
                  isInterface ? "Поиск реализующих классов…" : "Поиск классов-наследников…"
                }
                size="compact"
                value={relationQuery}
                {...{ "data-overview-search": "true" }}
              />
            </div>
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {relationsLoading
                ? "Загрузка SEOMETAREL…"
                : `${filteredRelations.length}/${relations.length}`}
            </span>
          </div>

          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-lg border border-border/60 bg-card/30">
            {filteredRelations.length > 0 ? (
              <div className="divide-y divide-border/40">
                {filteredRelations.map((item) => {
                  const active = selectedRelation?.name === item.name;
                  return (
                    <button
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                      )}
                      data-selected={active || undefined}
                      key={item.name}
                      onClick={() => {
                        setSelectedRelationName(item.name);
                        onNavigateObject("CLAS", item.name);
                      }}
                      type="button"
                    >
                      <span className="min-w-0 shrink-0 font-medium font-mono text-primary text-xs">
                        {item.name}
                      </span>
                      {item.packageName ? (
                        <SapBadge size="sm" variant="outline">
                          {item.packageName}
                        </SapBadge>
                      ) : null}
                      {item.description ? (
                        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                          {item.description}
                        </span>
                      ) : (
                        <span className="flex-1" />
                      )}
                      <ArrowRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    </button>
                  );
                })}
              </div>
            ) : relationsLoading ? (
              <SapInspectorTabSkeleton count={3} label="Ищем связи в SEOMETAREL…" />
            ) : (
              <div className="p-6 text-center text-muted-foreground text-xs">
                {relations.length > 0
                  ? "Совпадений по поиску нет."
                  : isInterface
                    ? "Реализующих классов не найдено."
                    : "Классов-наследников не найдено."}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
