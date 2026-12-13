// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  ArrowRightIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  FilterIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  MessageSquareShareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatSapObjectUri } from "../core/chatBridge";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { useAbaplintClient } from "../abaplint/abaplintClient";
import {
  buildSeometarelWhere,
  canOpenMethodSource,
  classMemberFlags,
  classPoolParts,
  defaultOverviewTab,
  filterMembers,
  formatSapLandscapeError,
  memberDeclaration,
  memberExposureShort,
  membersInDeclarationOrder,
  objectTypeCode,
  overviewInterfaces,
  overviewMetadata,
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
  type MethodParameterDirection,
  type SapEnvironment,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs, type SapTabItem } from "../core/ui/SapTabs";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { CrossEnvCompareButton, CrossEnvDiffModal } from "../diff/CrossEnvDiffPane";
import { normalizeAbapUnitResult } from "./AbapUnitPane";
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
  { value: "all", label: "Все модификаторы" },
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
  { value: "exposure", label: "Область видимости" },
];

const kindShortLabels: Readonly<Record<string, string>> = {
  METHOD: "M",
  ATTRIBUTE: "A",
  TYPE: "T",
  EVENT: "E",
  ALIAS: "AL",
};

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
  readonly onOpenUnit: () => void;
  readonly onSendToChat?: ((text: string) => void) | undefined;
  readonly initialTab?: ClassOverviewTabId | undefined;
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

function directionVariant(direction: MethodParameterDirection | null) {
  if (direction === "IMPORTING") return "info" as const;
  if (direction === "EXPORTING") return "success" as const;
  if (direction === "CHANGING") return "warning" as const;
  if (direction === "RETURNING") return "default" as const;
  if (direction === "RAISING" || direction === "EXCEPTIONS") return "error" as const;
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
  onSendToChat,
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
      onRetry={() => setNonce((value) => value + 1)}
      onSendToChat={onSendToChat}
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
  onOpenUnit,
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

  const [userTab, setUserTab] = useState<ClassOverviewTabId | null>(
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
  const [copiedSignature, setCopiedSignature] = useState(false);
  const [methodSource, setMethodSource] = useState<MethodSourceState>({ status: "idle" });
  const [crossEnvTarget, setCrossEnvTarget] = useState<SapEnvironment | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const methodSourceControllerRef = useRef<MethodSourceController | null>(null);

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

  const activeTab: ClassOverviewTabId =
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

  if (pending) {
    return <SapSkeleton className="h-3 w-48" label="Читаем структуру класса SAP" />;
  }

  if (error) {
    return (
      <SapAlert
        action={
          <SapButton onClick={onRetry} size="xs" variant="outline">
            Повторить
          </SapButton>
        }
        title="Не удалось прочитать класс"
        tone="danger"
      >
        {error}
      </SapAlert>
    );
  }

  if (!overview) {
    return <SapEmptyState compact title="Структура недоступна" />;
  }

  const meta = overviewMetadata(overview);
  const superClass = typeof overview.superClass === "string" ? overview.superClass.trim() : "";
  const interfaces = overviewInterfaces(overview);
  const relationsLabel = isInterface ? "Реализации" : "Наследники";

  const tabItems: readonly SapTabItem[] = [
    { id: "methods", label: "Методы", badge: methodMembers.length },
    { id: "attributes", label: "Атрибуты", badge: attributeMembers.length },
    { id: "types", label: "Типы", badge: typeMembers.length },
    { id: "events", label: "События", badge: eventMembers.length },
    { id: "aliases", label: "Псевдонимы", badge: aliasMembers.length },
    { id: "relations", label: relationsLabel, badge: relations.length },
    { id: "all", label: "Все", badge: orderedAll.length },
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

  const parsedParameters = selectedMember ? parseMethodParameters(overview, selectedMember) : [];
  const hasParameterDetails = parsedParameters.some(
    (param) => param.direction !== null || Boolean(param.typeSpec),
  );
  const displayedMethodSource: MethodSourceState = !selectedMethodName
    ? { status: "idle" }
    : methodSource.status !== "idle" &&
        methodSource.methodName.toUpperCase() === selectedMethodName.toUpperCase()
      ? methodSource
      : isInterface
        ? { status: "empty", methodName: selectedMethodName, reason: "interface" }
        : { status: "loading", methodName: selectedMethodName };

  const handleToggleInterfaceFilter = (ifaceName: string) => {
    const next = interfaceFilter.toUpperCase() === ifaceName.toUpperCase() ? "" : ifaceName;
    setInterfaceFilter(next);
    setSelectedName("");
    if (next && activeTab === "relations") {
      setUserTab(methodMembers.length > 0 ? "methods" : "all");
    }
  };

  const handleCopySignature = (text: string) => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedSignature(true);
      setTimeout(() => setCopiedSignature(false), 1500);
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

  const showMetadataRow = Boolean(
    meta.description ||
    meta.packageName ||
    meta.author ||
    meta.isFinal ||
    meta.isAbstract ||
    meta.isInactive ||
    meta.exposure,
  );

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

  const preloadedUnitSummary = document.unit
    ? normalizeAbapUnitResult(document.unit, { objectType, objectName }).summary
    : null;

  return (
    <div
      className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 outline-none"
      data-slot="class-overview-hub"
      onKeyDown={handleKeyDown}
      ref={containerRef}
      tabIndex={-1}
    >
      <div className="flex shrink-0 flex-col gap-1.5 border-border/50 border-b pb-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs">
            {showMetadataRow ? (
              <>
                {meta.description ? (
                  <SapTooltip label={meta.description}>
                    <span className="max-w-md truncate font-medium text-foreground text-xs">
                      {meta.description}
                    </span>
                  </SapTooltip>
                ) : null}
                {meta.packageName ? (
                  <SapBadge size="sm" variant="outline">
                    {meta.packageName}
                  </SapBadge>
                ) : null}
                {meta.author ? (
                  <SapTooltip label={`Автор: ${meta.author}`}>
                    <span className="text-muted-foreground">{meta.author}</span>
                  </SapTooltip>
                ) : null}
                {meta.isFinal ? (
                  <SapBadge size="sm" variant="secondary">
                    FINAL
                  </SapBadge>
                ) : null}
                {meta.isAbstract ? (
                  <SapBadge size="sm" variant="info">
                    ABSTRACT
                  </SapBadge>
                ) : null}
                {meta.isInactive ? (
                  <SapBadge size="sm" variant="warning">
                    INACTIVE
                  </SapBadge>
                ) : null}
                {meta.exposure ? (
                  <SapBadge size="sm" variant="outline">
                    {meta.exposure}
                  </SapBadge>
                ) : null}
              </>
            ) : (
              <span className="font-mono text-muted-foreground text-2xs">
                {objectType} {objectName}
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1">
            <SapButton onClick={() => onOpenSource()} size="xs" variant="outline">
              <Code2Icon aria-hidden />
              Весь код
            </SapButton>
            {!isInterface
              ? classPoolParts.map((part) => (
                  <SapTooltip key={part.id} label={part.description}>
                    <SapButton
                      className="font-mono text-2xs"
                      onClick={() => onOpenSource({ part: part.id })}
                      size="xs"
                      variant="ghost"
                    >
                      {part.label}
                    </SapButton>
                  </SapTooltip>
                ))
              : null}
            {!isInterface ? (
              <SapButton
                data-slot="class-overview-unit-button"
                onClick={onOpenUnit}
                size="xs"
                variant="outline"
              >
                <FlaskConicalIcon aria-hidden />
                <span>Unit-тесты</span>
                {preloadedUnitSummary && preloadedUnitSummary.total > 0 ? (
                  <span
                    className={cn(
                      "rounded-sm px-1 py-0.5 font-mono text-3xs leading-none tabular-nums",
                      preloadedUnitSummary.failed > 0
                        ? "bg-error-surface text-error-foreground"
                        : "bg-success/10 text-success-foreground",
                    )}
                    data-slot="class-overview-unit-count"
                  >
                    {`${preloadedUnitSummary.passed}/${preloadedUnitSummary.total}`}
                  </span>
                ) : null}
              </SapButton>
            ) : null}
            <CrossEnvCompareButton onSelectTargetEnv={setCrossEnvTarget} sourceEnv={targetEnv} />
            {onSendToChat ? (
              <SapTooltip label="Вставить ссылку на объект в чат">
                <SapButton
                  onClick={() => onSendToChat(formatClassChatReference(objectType, objectName))}
                  size="xs"
                  variant="ghost"
                >
                  <MessageSquareShareIcon aria-hidden />
                  В чат
                </SapButton>
              </SapTooltip>
            ) : null}
          </div>
        </div>

        {showHierarchyRow ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
            {superClass ? (
              <div className="flex min-w-0 items-center gap-1">
                <span className="shrink-0 text-muted-foreground">Суперкласс:</span>
                <button
                  className="max-w-52 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onNavigateObject("CLAS", superClass)}
                  type="button"
                >
                  {superClass}
                </button>
              </div>
            ) : null}

            {relations.length > 0 || relationsLoading ? (
              <div className="flex min-w-0 items-center gap-1">
                <GitBranchIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                <button
                  className="cursor-pointer text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setUserTab("relations")}
                  type="button"
                >
                  {relationsLabel} ({relations.length})
                </button>
                {relationsLoading ? (
                  <span className="text-muted-foreground/70">…</span>
                ) : (
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {relations.slice(0, 3).map((rel) => (
                      <SapTooltip key={rel.name} label={rel.description ?? ""}>
                        <button
                          className="max-w-44 cursor-pointer truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-primary outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onNavigateObject("CLAS", rel.name)}
                          type="button"
                        >
                          {rel.name}
                        </button>
                      </SapTooltip>
                    ))}
                    {relations.length > 3 ? (
                      <button
                        className="cursor-pointer rounded px-1 py-0.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setUserTab("relations")}
                        type="button"
                      >
                        +{relations.length - 3}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}

            {interfaces.length > 0 ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <span className="shrink-0 text-muted-foreground">
                  Интерфейсы ({interfaces.length}):
                </span>
                {interfaces.map((iface) => {
                  const isFiltered = interfaceFilter.toUpperCase() === iface.name.toUpperCase();
                  return (
                    <span
                      className={cn(
                        "inline-flex max-w-full items-center gap-0.5 rounded border px-1.5 py-0.5 transition-colors",
                        isFiltered
                          ? "border-primary/50 bg-primary/10 text-foreground"
                          : "border-border/50 bg-muted/40",
                      )}
                      key={iface.name}
                    >
                      <SapTooltip label={iface.description ?? ""}>
                        <button
                          className="max-w-44 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onNavigateObject("INTF", iface.name)}
                          type="button"
                        >
                          {iface.name}
                        </button>
                      </SapTooltip>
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
                              ? "bg-primary/20 text-primary"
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
                {interfaceFilter ? (
                  <button
                    aria-label="Сбросить фильтр по интерфейсу"
                    className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-primary outline-none transition-colors hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring"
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
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <SapTabs
          ariaLabel="Секции обзора класса"
          items={tabItems}
          onValueChange={(id) => {
            setUserTab(id as ClassOverviewTabId);
            setSelectedName("");
            setTableSpecialFilter("all");
          }}
          size="sm"
          value={activeTab}
        />
        <span className="hidden text-muted-foreground/70 text-3xs sm:inline">
          <kbd className="rounded border border-border/60 bg-muted/50 px-1 font-mono">/</kbd> поиск
          · <kbd className="rounded border border-border/60 bg-muted/50 px-1 font-mono">↑↓</kbd>{" "}
          выбор
          {isMasterDetailTab || activeTab === "relations" ? (
            <>
              {" "}
              ·{" "}
              <kbd className="rounded border border-border/60 bg-muted/50 px-1 font-mono">
                Enter
              </kbd>{" "}
              открыть
            </>
          ) : null}
        </span>
      </div>

      {isMasterDetailTab ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 @[680px]:flex-row @[680px]:gap-3.5">
          <div className="flex h-[44%] min-h-[180px] max-h-[260px] w-full shrink-0 flex-col gap-2 rounded-lg border border-border/50 bg-sidebar/55 p-2.5 @[680px]:h-auto @[680px]:min-h-0 @[680px]:max-h-none @[680px]:w-[34%] @[680px]:min-w-[260px] @[680px]:max-w-[420px]">
            <SapSearchInput
              aria-label="Поиск участников класса"
              className="h-7 rounded-md text-xs"
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setSelectedName("");
              }}
              placeholder="Поиск (/) по имени, описанию, параметрам…"
              size="compact"
              value={query}
              {...{ "data-overview-search": "true" }}
            />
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
                  { id: "PROTECTED", label: "PRO", count: exposureCounts.PROTECTED, tone: "pro" },
                  { id: "PRIVATE", label: "PRI", count: exposureCounts.PRIVATE, tone: "pri" },
                ] as const
              ).map((pill) => {
                const active = exposure === pill.id;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border px-1.5 font-medium font-mono text-3xs leading-none tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      pill.tone === "all" &&
                        (active
                          ? "border-border bg-popover text-foreground shadow-xs/5"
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
            <div className="grid min-w-0 grid-cols-2 gap-1.5">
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

            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
              <div
                aria-label="Участники класса"
                className="flex min-w-0 flex-col gap-0.5"
                role="listbox"
              >
                {filteredMembers.map((member) => {
                  const key = `${member.kind ?? ""}:${member.exposure ?? ""}:${member.name}`;
                  const active = selectedMember?.name === member.name;
                  const openable = canOpenMethodSource(objectType, member);
                  const flags = classMemberFlags(member);
                  const expShort = memberExposureShort(member.exposure);
                  return (
                    <div
                      aria-selected={active}
                      className={cn(
                        "group flex min-h-7.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 transition-colors",
                        active
                          ? "bg-sidebar-row-selected font-medium text-foreground"
                          : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
                      )}
                      data-selected={active || undefined}
                      key={key}
                      onClick={() => setSelectedName(member.name)}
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
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs">{member.name}</div>
                        {member.description ? (
                          <div className="truncate text-3xs text-muted-foreground">
                            {member.description}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        {expShort ? (
                          <SapBadge size="sm" variant={exposureVariant(member.exposure)}>
                            {expShort}
                          </SapBadge>
                        ) : null}
                        {flags.isStatic ? (
                          <SapBadge size="sm" variant="info">
                            STAT
                          </SapBadge>
                        ) : null}
                        {flags.isRedefined ? (
                          <SapBadge size="sm" variant="warning">
                            REDEF
                          </SapBadge>
                        ) : null}
                        {flags.isInterface ? (
                          <SapBadge size="sm" variant="outline">
                            INTF
                          </SapBadge>
                        ) : null}
                        {openable ? (
                          <SapTooltip label={`Открыть код метода ${member.name}`}>
                            <button
                              aria-label={`Открыть код метода ${member.name}`}
                              className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded border border-border/60 bg-background/70 px-1.5 text-3xs text-foreground opacity-80 outline-none transition-opacity hover:bg-background hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={(event) => {
                                event.stopPropagation();
                                onOpenSource(member.name);
                              }}
                              type="button"
                            >
                              Код
                            </button>
                          </SapTooltip>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              {filteredMembers.length === 0 ? (
                <p className="px-2.5 py-3 text-muted-foreground text-xs">
                  {activeSectionSource.length > 0 ? "Совпадений нет." : "Участников нет."}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both pr-0.5">
            {selectedMember ? (
              <>
                <div className="flex min-w-0 shrink-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="min-w-0 truncate font-mono font-semibold text-xs">
                        {selectedMember.name}
                      </span>
                      {memberExposureShort(selectedMember.exposure) ? (
                        <SapBadge size="sm" variant={exposureVariant(selectedMember.exposure)}>
                          {memberExposureShort(selectedMember.exposure)}
                        </SapBadge>
                      ) : null}
                      {selectedFlags?.isStatic ? (
                        <SapBadge size="sm" variant="info">
                          STAT
                        </SapBadge>
                      ) : null}
                      {selectedFlags?.isRedefined ? (
                        <SapBadge size="sm" variant="warning">
                          REDEF
                        </SapBadge>
                      ) : null}
                      {selectedFlags?.isAbstract ? (
                        <SapBadge size="sm" variant="info">
                          ABS
                        </SapBadge>
                      ) : null}
                      {selectedFlags?.isFinal ? (
                        <SapBadge size="sm" variant="secondary">
                          FINAL
                        </SapBadge>
                      ) : null}
                      {selectedFlags?.isInterface ? (
                        <SapBadge size="sm" variant="outline">
                          INTF
                        </SapBadge>
                      ) : null}
                    </div>
                    {selectedMember.description ? (
                      <p className="mt-0.5 text-muted-foreground text-2xs">
                        {selectedMember.description}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {canOpenMethodSource(objectType, selectedMember) ? (
                      <SapButton
                        onClick={() => onOpenSource(selectedMember.name)}
                        size="xs"
                        variant="outline"
                      >
                        <Code2Icon aria-hidden />
                        Код метода
                      </SapButton>
                    ) : null}
                    <SapTooltip label="Копировать сигнатуру">
                      <SapButton
                        onClick={() =>
                          handleCopySignature(memberDeclaration(overview, selectedMember))
                        }
                        size="xs"
                        variant="ghost"
                      >
                        {copiedSignature ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                      </SapButton>
                    </SapTooltip>
                    {onSendToChat ? (
                      <SapButton
                        onClick={() =>
                          onSendToChat(
                            formatClassChatReference(objectType, objectName, selectedMember.name),
                          )
                        }
                        size="xs"
                        variant="ghost"
                      >
                        <MessageSquareShareIcon aria-hidden />
                        В чат
                      </SapButton>
                    ) : null}
                  </div>
                </div>

                <pre className="max-h-28 min-w-0 shrink-0 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-relaxed tabular-nums">
                  {memberDeclaration(overview, selectedMember)}
                </pre>

                {parsedParameters.length > 0 ? (
                  <div className="max-h-48 shrink-0 overflow-y-auto rounded-[var(--control-radius)] border border-border/60 bg-card/70">
                    <table
                      className="w-full caption-bottom border-collapse text-2xs"
                      data-slot="method-parameters-table"
                    >
                      <thead className="border-border/60 border-b bg-muted/50 text-left text-3xs text-muted-foreground">
                        <tr>
                          {hasParameterDetails ? (
                            <th className="h-7 w-24 px-2.5 font-medium">Направление</th>
                          ) : null}
                          <th className="h-7 px-2.5 font-medium">Параметр</th>
                          {hasParameterDetails ? (
                            <th className="h-7 px-2.5 font-medium">Тип</th>
                          ) : null}
                          <th className="h-7 px-2.5 font-medium">Описание</th>
                        </tr>
                      </thead>
                      <tbody className="[&_tr:last-child]:border-0">
                        {parsedParameters.map((parameter) => (
                          <tr
                            className="border-border/45 border-b"
                            key={`${parameter.direction ?? ""}:${parameter.name}:${parameter.description}`}
                          >
                            {hasParameterDetails ? (
                              <td className="px-2.5 py-1.5 align-top">
                                {parameter.direction ? (
                                  <SapBadge
                                    className="font-mono"
                                    size="sm"
                                    variant={directionVariant(parameter.direction)}
                                  >
                                    {parameter.direction}
                                  </SapBadge>
                                ) : (
                                  <span className="text-muted-foreground/60">-</span>
                                )}
                              </td>
                            ) : null}
                            <td className="px-2.5 py-1.5 align-top font-mono">
                              <span className="font-medium text-foreground">{parameter.name}</span>
                              {parameter.passByValue ? (
                                <span className="ml-1 text-3xs text-muted-foreground">VAL</span>
                              ) : null}
                              {parameter.optional ? (
                                <span className="ml-1 text-3xs text-muted-foreground">OPT</span>
                              ) : null}
                            </td>
                            {hasParameterDetails ? (
                              <td className="px-2.5 py-1.5 align-top font-mono text-[var(--sap-obj-intf)]">
                                {parameter.typeSpec || "-"}
                              </td>
                            ) : null}
                            <td className="px-2.5 py-1.5 align-top text-muted-foreground">
                              {parameter.description || (
                                <span className="text-muted-foreground/60">-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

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
                ) : null}

                {selectedFlags?.interfaceName ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2 text-2xs">
                    <span className="text-muted-foreground">Интерфейс:</span>
                    <button
                      className="cursor-pointer font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onNavigateObject("INTF", selectedFlags.interfaceName!)}
                      type="button"
                    >
                      {selectedFlags.interfaceName}
                    </button>
                    <button
                      className="cursor-pointer rounded bg-muted/60 px-1.5 py-0.5 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => handleToggleInterfaceFilter(selectedFlags.interfaceName!)}
                      type="button"
                    >
                      {interfaceFilter.toUpperCase() === selectedFlags.interfaceName.toUpperCase()
                        ? "Сбросить фильтр"
                        : "Только этот интерфейс"}
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground text-xs">Выберите участника класса.</p>
            )}
          </div>
        </div>
      ) : isTableTab ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <div className="min-w-44 flex-1">
              <SapSearchInput
                aria-label="Поиск в таблице участников"
                className="h-7 rounded-md text-xs"
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setSelectedName("");
                }}
                placeholder="Поиск (/) по имени, типу, декларации, описанию…"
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
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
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
                  isInterface ? "Поиск реализующих классов (/)…" : "Поиск классов-наследников (/)…"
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
                        "flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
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
                      <span className="min-w-0 shrink-0 font-mono font-medium text-primary text-xs">
                        {item.name}
                      </span>
                      {item.packageName ? (
                        <SapBadge size="sm" variant="outline">
                          {item.packageName}
                        </SapBadge>
                      ) : null}
                      {item.description ? (
                        <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">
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
            ) : (
              <div className="p-6 text-center text-muted-foreground text-xs">
                {relationsLoading
                  ? "Ищем связи в SEOMETAREL…"
                  : relations.length > 0
                    ? "Совпадений по поиску нет."
                    : isInterface
                      ? "Реализующих классов не найдено."
                      : "Классов-наследников не найдено."}
              </div>
            )}
          </div>
        </div>
      )}

      <CrossEnvDiffModal
        client={client}
        initialSourceEnv={targetEnv}
        initialTargetEnv={crossEnvTarget ?? (targetEnv === "DEV" ? "TEST" : "DEV")}
        nav={nav}
        objectName={objectName}
        objectType={objectType}
        onOpenChange={(open) => {
          if (!open) setCrossEnvTarget(null);
        }}
        open={crossEnvTarget !== null}
        profileId={document.profileId}
        workspaceId={workspaceId}
      />
    </div>
  );
}
