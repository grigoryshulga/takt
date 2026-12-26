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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { formatSapObjectUri } from "../core/chatBridge";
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
  type ClassMember,
  type ClassOverview,
  type ClassOverviewTabId,
  type ClassRelation,
  type InspectorViewDocument,
  type SapEnvironment,
} from "../core/models";
import { MethodActionBar } from "../core/ui/MethodActionBar";
import { ObjectTabsRow, type ObjectTabsRowItem } from "../core/ui/ObjectTabsRow";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { ClassMemberTable } from "./ClassMemberTable";
import {
  createMethodSourceController,
  type MethodSourceController,
  type MethodSourceState,
} from "./methodSourceLoader";
import { MethodSourcePreview } from "./MethodSourcePreview";
import type { InspectorOpenSourceTarget } from "./SapInspectorPane";

const DIR_SHORT: Record<string, string> = {
  IMPORTING: "IN",
  EXPORTING: "OUT",
  CHANGING: "CHG",
  RETURNING: "RET",
  EXCEPTIONS: "EXC",
  RAISING: "EXC",
};
const EXP_VAR: Record<string, "success" | "warning" | "outline"> = {
  PUBLIC: "success",
  PROTECTED: "warning",
};
const DIR_VAR: Record<string, "info" | "success" | "warning" | "error" | "outline"> = {
  IMPORTING: "info",
  EXPORTING: "success",
  RETURNING: "success",
  CHANGING: "warning",
  EXCEPTIONS: "error",
  RAISING: "error",
};
const TAB_KIND = {
  attributes: "ATTRIBUTE",
  types: "TYPE",
  events: "EVENT",
  aliases: "ALIAS",
} as const;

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
  memberName?: string,
): string {
  const code = objectTypeCode(objectType);
  const uri = formatSapObjectUri(code, objectName);
  return memberName?.trim()
    ? `[${objectName}=>${memberName.trim()}](${uri})`
    : `[${code} ${objectName}](${uri})`;
}

const renderBadges = (m: ClassMember) => {
  const exp = memberExposureShort(m.exposure);
  const f = classMemberFlags(m);
  const tags: [string, "success" | "warning" | "outline" | "info"][] = [
    ...(exp
      ? [
          [exp, EXP_VAR[String(m.exposure ?? "").toUpperCase()] ?? "outline"] as [
            string,
            "success" | "warning" | "outline",
          ],
        ]
      : []),
    ...(f.isStatic ? [["STATIC", "outline"] as [string, "outline"]] : []),
    ...(f.isRedefined ? [["REDEF", "info"] as [string, "info"]] : []),
    ...(f.isAbstract ? [["ABS", "warning"] as [string, "warning"]] : []),
  ];
  return (
    <span className="flex shrink-0 items-center gap-1" data-slot="class-member-badges">
      {tags.map(([lbl, v]) => (
        <SapBadge key={lbl} size="sm" variant={v}>
          {lbl}
        </SapBadge>
      ))}
    </span>
  );
};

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
  onOverviewLoaded,
  onSendToChat,
  initialTab,
}: ClassOverviewPaneProps) {
  const [retryCount, setRetryCount] = useState(0);
  const skipInitialFetch = Boolean(
    document.overview && reloadToken === 0 && retryCount === 0 && targetEnv === "DEV",
  );
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const isInterface = objectType === "INTF";
  const [overview, setOverview] = useState<ClassOverview | null>(document.overview ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [fallbackRel, setFallbackRel] = useState<readonly ClassRelation[] | null>(null);
  const [userTab, setUserTab] = useState<OverviewPaneTabId | null>(
    document.initialMethod ? "methods" : (initialTab ?? null),
  );
  const [query, setQuery] = useState("");
  const [exposure, setExposure] = useState("all");
  const [ifaceFilter, setIfaceFilter] = useState("");
  const [selectedName, setSelectedName] = useState(document.initialMethod ?? "");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [comboOpen, setComboOpen] = useState(false);
  const [sigOpen, setSigOpen] = useState(false);
  const [copied, setCopied] = useState<"" | "sig" | "code">("");
  const [inlineHier, setInlineHier] = useState(false);
  const [methodSource, setMethodSource] = useState<MethodSourceState>({ status: "idle" });
  const obsRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef<number | null>(null);
  const methodCtrlRef = useRef<MethodSourceController | null>(null);

  const attachRef = useCallback((node: HTMLDivElement | null) => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    obsRef.current?.disconnect();
    obsRef.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    const apply = (w: number) => setInlineHier((p) => (p === w >= 920 ? p : w >= 920));
    const initW = node.getBoundingClientRect().width;
    if (initW > 0) apply(initW);
    const obs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w <= 0) return;
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(rafRef.current);
      rafRef.current =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(() => {
              rafRef.current = null;
              apply(w);
            })
          : (apply(w), null);
    });
    obs.observe(node);
    obsRef.current = obs;
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP class overview
  useEffect(() => {
    if (skipInitialFetch && reloadToken === 0 && retryCount === 0) return;
    const ctrl = new AbortController();
    const nonDev = targetEnv !== "DEV" ? targetEnv : undefined;
    void (async () => {
      setPending(true);
      setError(null);
      try {
        const data =
          document.viewId && !document.profileId && !nonDev
            ? await client.request(
                "sap.view.classOverview",
                { viewId: document.viewId, name: objectName },
                { signal: ctrl.signal, timeoutMs: 45_000 },
              )
            : await client.request(
                "sap.classOverview",
                {
                  workspaceId,
                  name: objectName,
                  ...(document.profileId ? { profileId: document.profileId } : {}),
                  ...(nonDev ? { targetEnv: nonDev } : {}),
                },
                { signal: ctrl.signal, timeoutMs: 45_000 },
              );
        if (!ctrl.signal.aborted) {
          setOverview(data);
          if (data) onOverviewLoaded?.(data);
          setPending(false);
        }
      } catch (c) {
        if (!ctrl.signal.aborted) {
          setError(formatSapLandscapeError(c, targetEnv, "Не удалось загрузить структуру класса."));
          setPending(false);
        }
      }
    })();
    return () => ctrl.abort();
  }, [
    client,
    document.profileId,
    document.viewId,
    objectName,
    onOverviewLoaded,
    reloadToken,
    retryCount,
    skipInitialFetch,
    targetEnv,
    workspaceId,
  ]);

  const directRel = overviewRelations(overview, objectType);
  const needRel = Boolean(overview && objectName && !directRel.provided);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SEOMETAREL relations when omitted
  useEffect(() => {
    if (!needRel) return;
    const ctrl = new AbortController();
    void client
      .request(
        "sap.table.data",
        {
          workspaceId,
          name: "SEOMETAREL",
          fields: ["CLSNAME"],
          where: buildSeometarelWhere(objectType, objectName),
          maxRows: 200,
          ...(document.profileId ? { profileId: document.profileId } : {}),
        },
        { signal: ctrl.signal, timeoutMs: 15_000 },
      )
      .then(
        (res) =>
          !ctrl.signal.aborted && setFallbackRel(parseSeometarelRows(res?.data?.rows, objectName)),
      )
      .catch(() => !ctrl.signal.aborted && setFallbackRel([]));
    return () => ctrl.abort();
  }, [client, document.profileId, needRel, objectName, objectType, workspaceId]);

  const relations = directRel.provided ? directRel.items : (fallbackRel ?? []);
  const all = overview ? membersInDeclarationOrder(overview) : [];
  const byKind = {
    methods: all.filter((m) => m.kind === "METHOD"),
    attributes: all.filter((m) => m.kind === "ATTRIBUTE"),
    types: all.filter((m) => m.kind === "TYPE"),
    events: all.filter((m) => m.kind === "EVENT"),
    aliases: all.filter((m) => m.kind === "ALIAS"),
  };
  const activeTab: OverviewPaneTabId =
    userTab ??
    defaultOverviewTab({
      methods: byKind.methods.length,
      attributes: byKind.attributes.length,
      types: byKind.types.length,
      events: byKind.events.length,
      aliases: byKind.aliases.length,
      relations: relations.length,
    });
  const isMaster = activeTab === "methods" || activeTab === "all";
  const source = activeTab in byKind ? byKind[activeTab as keyof typeof byKind] : all;
  const filtered = filterMembers(source, {
    query,
    exposure,
    modifier: "all",
    interfaceFilter: ifaceFilter,
    overview: overview ?? undefined,
  });
  const selected =
    filtered.find(
      (m) => selectedName.trim() && m.name.toUpperCase() === selectedName.trim().toUpperCase(),
    ) ?? filtered[0];
  const selFlags = selected ? classMemberFlags(selected) : null;
  const selMethod = overview && isMaster && selected?.kind === "METHOD" ? selected.name : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages method source loader lifecycle
  useEffect(() => {
    const ctrl = createMethodSourceController({
      client,
      workspaceId,
      objectName,
      onStateChange: setMethodSource,
    });
    methodCtrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      if (methodCtrlRef.current === ctrl) methodCtrlRef.current = null;
    };
  }, [client, objectName, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches selected method implementation
  useEffect(() => {
    if (!methodCtrlRef.current) return;
    if (!selMethod) return methodCtrlRef.current.select(null);
    methodCtrlRef.current.select({
      methodName: selMethod,
      isInterface,
      isAbstract: Boolean(selFlags?.isAbstract),
    });
  }, [isInterface, selFlags?.isAbstract, selMethod]);

  const parsedParams = useMemo(
    () => (overview && selected ? parseMethodParameters(overview, selected) : []),
    [overview, selected],
  );
  const displayedSource: MethodSourceState = !selMethod
    ? { status: "idle" }
    : methodSource.status !== "idle" &&
        methodSource.methodName.toUpperCase() === selMethod.toUpperCase()
      ? methodSource
      : isInterface
        ? { status: "empty", methodName: selMethod, reason: "interface" }
        : { status: "loading", methodName: selMethod };
  const readyCode = displayedSource.status === "ready" ? displayedSource.code : "";

  if (pending)
    return (
      <div className="flex-1 p-3" data-slot="class-overview-loading">
        <SapInspectorTabSkeleton count={4} label="Загрузка структуры класса" />
      </div>
    );
  if (error)
    return (
      <div className="p-3">
        <SapAlert
          action={
            <SapButton onClick={() => setRetryCount((n) => n + 1)} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          size="compact"
          title="Ошибка загрузки класса"
          tone="danger"
        >
          {error}
        </SapAlert>
      </div>
    );
  if (!overview) return null;

  const superClass = (overview.superClass ?? "").trim();
  const interfaces = overviewInterfaces(overview);
  const relLabel = isInterface ? "Реализующие" : "Наследники";
  const tabItems: ObjectTabsRowItem[] = [
    { id: "methods", label: "Методы", count: byKind.methods.length },
    ...(
      [
        ["attributes", "Атрибуты"],
        ["types", "Типы"],
        ["events", "События"],
        ["aliases", "Псевдонимы"],
      ] as const
    )
      .filter(([id]) => byKind[id].length > 0)
      .map(([id, label]) => ({ id, label, count: byKind[id].length })),
    { id: "all", label: "Все", count: all.length },
    ...(relations.length || (needRel && fallbackRel === null)
      ? [{ id: "relations", label: relLabel, count: relations.length }]
      : []),
  ];
  const copyText = (text: string, kind: "sig" | "code") =>
    text &&
    void copyToClipboard(text).then(() => {
      setCopied(kind);
      window.setTimeout(() => setCopied(""), 1500);
    });
  const copySig = () => selected && copyText(memberDeclaration(overview, selected), "sig");

  const renderSig = () =>
    selected ? (
      <div className="flex min-w-0 flex-col gap-2.5 p-3" data-slot="method-signature-panel">
        {parsedParams.length > 0 ? (
          <div className="flex flex-col gap-1.5" data-slot="method-signature-param-list">
            {parsedParams.map((p) => (
              <div
                className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5"
                data-slot="method-signature-param"
                key={`${p.direction}:${p.name}`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <SapBadge
                    size="sm"
                    variant={DIR_VAR[String(p.direction ?? "").toUpperCase()] ?? "outline"}
                  >
                    {DIR_SHORT[(p.direction ?? "").toUpperCase()] ?? p.direction ?? ""}
                  </SapBadge>
                  <span className="min-w-0 flex-1 truncate font-mono font-medium text-xs">
                    {p.name}
                  </span>
                  {p.optional ? (
                    <span className="shrink-0 font-mono text-3xs text-muted-foreground">opt</span>
                  ) : null}
                </div>
                {p.typeSpec ? (
                  <div className="truncate font-mono text-3xs text-muted-foreground">
                    {p.typeSpec.replace(/^(?:TYPE|LIKE)\s+/i, "")}
                  </div>
                ) : null}
                {p.description?.trim() ? (
                  <div
                    className="text-2xs text-muted-foreground leading-snug"
                    data-slot="method-signature-param-description"
                  >
                    {p.description.trim()}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <pre className="overflow-auto rounded-md border border-border/50 bg-code p-2 font-mono text-3xs">
            {memberDeclaration(overview, selected)}
          </pre>
        )}
        <div className="flex justify-end">
          <SapButton onClick={copySig} size="xs" variant="outline">
            {copied === "sig" ? (
              <CheckIcon aria-hidden className="size-3" />
            ) : (
              <CopyIcon aria-hidden className="size-3" />
            )}
            {copied === "sig" ? "Скопировано" : "Копировать сигнатуру"}
          </SapButton>
        </div>
      </div>
    ) : null;

  const renderHier = () => (
    <div className="flex min-w-0 items-center gap-x-3 gap-y-1 text-2xs">
      {superClass ? (
        <button
          className="max-w-52 cursor-pointer truncate font-mono text-primary hover:underline"
          onClick={() => onNavigateObject("CLAS", superClass)}
          type="button"
        >{`Суперкласс: ${superClass}`}</button>
      ) : null}
      {interfaces[0] ? (
        <span className="flex min-w-0 items-center gap-1">
          <button
            className="max-w-52 cursor-pointer truncate font-mono text-primary hover:underline"
            onClick={() => onNavigateObject("INTF", interfaces[0]!.name)}
            type="button"
          >{`Интерфейсы: ${interfaces[0]!.name}`}</button>
          <button
            aria-label={`Только участники интерфейса ${interfaces[0]!.name}`}
            className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
            onClick={() => setIfaceFilter((p) => (p ? "" : interfaces[0]!.name))}
            type="button"
          >
            <FilterIcon aria-hidden className="size-2.5" />
          </button>
          {interfaces.length > 1 ? (
            <span className="font-mono text-3xs text-muted-foreground">{`+${interfaces.length - 1}`}</span>
          ) : null}
        </span>
      ) : null}
      {relations.length > 0 ? (
        <button
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground"
          onClick={() => setUserTab("relations")}
          type="button"
        >
          <GitBranchIcon aria-hidden className="size-3" />
          {`${relLabel} ${relations.length}`}
        </button>
      ) : null}
    </div>
  );

  const renderList = (onPick?: () => void) => (
    <>
      <div className="flex shrink-0 flex-col gap-1.5 p-2 pb-1.5">
        <div className="flex min-w-0 items-center gap-1">
          <SapSearchInput
            aria-label="Поиск участников класса"
            className="h-7 min-w-0 flex-1 rounded-md text-xs"
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setSelectedName("");
            }}
            placeholder="Поиск методов…"
            size="compact"
            value={query}
          />
          {!onPick ? (
            <SapIconButton
              data-slot="class-collapse-methods"
              icon={ChevronsLeftIcon}
              label="Свернуть список методов"
              onClick={() => setLeftOpen(false)}
              size="icon-xs"
            />
          ) : null}
        </div>
        <div
          className="flex flex-wrap items-center gap-1"
          data-slot="class-visibility-filters"
          role="group"
        >
          {(["all", "PUBLIC", "PRIVATE", "PROTECTED"] as const).map((id) => (
            <button
              aria-pressed={exposure === id}
              className={cn(
                "inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border px-1.5 font-mono text-3xs tabular-nums",
                exposure === id
                  ? "border-border bg-popover text-foreground"
                  : "border-transparent bg-muted/60 text-muted-foreground",
              )}
              data-visibility={id}
              key={id}
              onClick={() => {
                setExposure(id);
                setSelectedName("");
              }}
              type="button"
            >
              {id === "all"
                ? `Все ${source.length}`
                : `${id.slice(0, 3)} ${source.filter((m) => String(m.exposure ?? "").toUpperCase() === id).length}`}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
        <div aria-label="Участники класса" className="flex min-w-0 flex-col gap-0.5" role="listbox">
          {filtered.map((m) => {
            const active = selected?.name === m.name;
            return (
              <div
                aria-selected={active}
                className={cn(
                  "flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1",
                  active
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                data-selected={active || undefined}
                key={`${m.kind ?? ""}:${m.exposure ?? ""}:${m.name}`}
                onClick={() => {
                  setSelectedName(m.name);
                  onPick?.();
                }}
                onDoubleClick={() => canOpenMethodSource(objectType, m) && onOpenSource(m.name)}
                role="option"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{m.name}</span>
                {renderBadges(m)}
              </div>
            );
          })}
        </div>
        {filtered.length === 0 ? (
          <div
            className="px-2.5 py-6 text-center text-muted-foreground text-xs"
            data-slot="class-members-empty"
          >
            Совпадений нет.
          </div>
        ) : null}
      </div>
    </>
  );

  return (
    <div
      className="@container relative flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      data-slot="class-overview-hub"
      ref={attachRef}
      tabIndex={-1}
    >
      <ObjectTabsRow
        ariaLabel="Секции обзора класса"
        items={tabItems}
        onValueChange={(id) => {
          setUserTab(id as OverviewPaneTabId);
          setSelectedName("");
        }}
        trailing={
          (superClass || interfaces.length || relations.length) && inlineHier
            ? renderHier()
            : undefined
        }
        value={activeTab}
      />
      {(superClass || interfaces.length || relations.length) && !inlineHier ? (
        <div
          className="flex shrink-0 items-center overflow-x-auto border-border/50 border-b bg-background px-3 py-1.5"
          data-slot="class-hierarchy-row"
        >
          {renderHier()}
        </div>
      ) : null}

      {isMaster ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @[640px]:flex-row">
          <div className="shrink-0 border-border/60 border-b bg-background px-3 py-1.5 @[640px]:hidden">
            <Popover.Root onOpenChange={setComboOpen} open={comboOpen}>
              <Popover.Trigger
                aria-label="Выбрать метод"
                className="flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-2.5 text-left"
                data-slot="class-method-combobox"
                type="button"
              >
                <span className="min-w-0 flex-1 truncate font-medium font-mono text-xs">
                  {selected?.name ?? "Выберите метод"}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {selected ? renderBadges(selected) : null}
                  <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                </span>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner align="start" className="z-50" side="bottom" sideOffset={4}>
                  <Popover.Popup
                    aria-label="Выбор метода"
                    className="dropdown-glass flex max-h-[60vh] w-[min(340px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border border-border/70 shadow-lg"
                    data-slot="class-method-combobox-popover"
                  >
                    {renderList(() => setComboOpen(false))}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </div>
          {leftOpen ? (
            <aside
              className="hidden min-h-0 w-[260px] shrink-0 flex-col border-border/60 border-r bg-sidebar/35 @[640px]:flex @[920px]:w-[280px]"
              data-slot="class-methods-sidebar"
            >
              {renderList()}
            </aside>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected ? (
              <>
                <MethodActionBar
                  description={selected.description}
                  leadingSlot={
                    !leftOpen ? (
                      <SapIconButton
                        className="hidden @[640px]:inline-flex"
                        data-slot="class-expand-methods"
                        icon={ChevronsRightIcon}
                        label="Показать список методов"
                        onClick={() => setLeftOpen(true)}
                        size="icon-xs"
                      />
                    ) : null
                  }
                  trailingSlot={
                    !rightOpen ? (
                      <SapIconButton
                        className="hidden @[1120px]:inline-flex"
                        data-slot="class-expand-signature"
                        icon={ChevronsLeftIcon}
                        label="Показать сигнатуру и параметры"
                        onClick={() => setRightOpen(true)}
                        size="icon-xs"
                      />
                    ) : null
                  }
                >
                  <Popover.Root onOpenChange={setSigOpen} open={sigOpen}>
                    <Popover.Trigger
                      aria-label="Сигнатура и параметры"
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-medium text-2xs text-muted-foreground hover:bg-accent hover:text-foreground",
                        rightOpen && "@[1120px]:hidden",
                      )}
                      data-slot="method-signature-popover-trigger"
                      type="button"
                    >
                      <BracesIcon aria-hidden className="size-3.5" />
                      <span className="hidden @[560px]:inline">Сигнатура</span>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
                        <Popover.Popup
                          aria-label={`Сигнатура и параметры: ${selected.name}`}
                          className="dropdown-glass max-h-[70vh] w-[min(400px,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-border/70 shadow-lg"
                          data-slot="method-signature-popover"
                        >
                          <div className="flex items-center justify-between gap-2 border-border/50 border-b px-3 py-2">
                            <span className="min-w-0 truncate font-medium font-mono text-xs">
                              {selected.name}
                            </span>
                            <SapIconButton
                              icon={XIcon}
                              label="Закрыть сигнатуру"
                              onClick={() => setSigOpen(false)}
                              size="icon-micro"
                            />
                          </div>
                          {renderSig()}
                        </Popover.Popup>
                      </Popover.Positioner>
                    </Popover.Portal>
                  </Popover.Root>
                  <SapIconButton
                    disabled={Boolean(selMethod && !readyCode)}
                    icon={copied === (selMethod ? "code" : "sig") ? CheckIcon : CopyIcon}
                    label="Копировать"
                    onClick={() => (selMethod ? copyText(readyCode, "code") : copySig())}
                    size="icon-xs"
                  />
                  {onSendToChat ? (
                    <SapButton
                      aria-label="Вставить ссылку на метод в чат"
                      onClick={() =>
                        onSendToChat(
                          formatClassChatReference(objectType, objectName, selected.name),
                        )
                      }
                      size="xs"
                      variant="ghost-muted"
                    >
                      <MessageSquareShareIcon aria-hidden />
                      <span className="hidden @[1120px]:inline">В чат</span>
                    </SapButton>
                  ) : null}
                </MethodActionBar>
                {selMethod ? (
                  <MethodSourcePreview
                    client={client}
                    highlightLine={
                      document.initialMethod &&
                      selMethod.toUpperCase() === document.initialMethod.trim().toUpperCase()
                        ? document.highlightLine
                        : undefined
                    }
                    key={`${objectName}:${selMethod}`}
                    methodName={selMethod}
                    nav={nav}
                    objectName={objectName}
                    objectType={objectType}
                    onRetry={() =>
                      methodCtrlRef.current?.retry({
                        methodName: selMethod,
                        isInterface,
                        isAbstract: Boolean(selFlags?.isAbstract),
                      })
                    }
                    profileId={document.profileId}
                    state={displayedSource}
                    superClass={superClass || undefined}
                    targetEnv={targetEnv}
                    viewKey={viewKey}
                    workspaceId={workspaceId}
                  />
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    <pre className="overflow-auto rounded-md border border-border/60 bg-code p-3 font-mono text-2xs">
                      {memberDeclaration(overview, selected)}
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
          {rightOpen && selected ? (
            <aside
              className="hidden min-h-0 w-[280px] shrink-0 flex-col overflow-y-auto border-border/60 border-l bg-sidebar/25 @[1120px]:flex"
              data-slot="class-signature-sidebar"
            >
              <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-border/60 border-b px-3">
                <span className="truncate font-medium text-2xs">Сигнатура и параметры</span>
                <SapIconButton
                  data-slot="class-collapse-signature"
                  icon={ChevronsRightIcon}
                  label="Свернуть сигнатуру"
                  onClick={() => setRightOpen(false)}
                  size="icon-micro"
                />
              </div>
              {renderSig()}
            </aside>
          ) : null}
        </div>
      ) : activeTab in TAB_KIND ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 px-3 py-2.5">
          <SapSearchInput
            aria-label="Поиск в таблице участников"
            className="h-7 rounded-md text-xs"
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setSelectedName("");
            }}
            placeholder="Поиск…"
            size="compact"
            value={query}
          />
          <ClassMemberTable
            items={filtered}
            kind={TAB_KIND[activeTab as keyof typeof TAB_KIND]}
            onNavigateInterface={(iface) => onNavigateObject("INTF", iface)}
            onSelect={setSelectedName}
            overview={overview}
            selectedName={selected?.name ?? ""}
            totalCount={source.length}
          />
        </div>
      ) : (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
          <div className="divide-y divide-border/40 rounded-lg border border-border/60 bg-card/30">
            {relations.map((item) => (
              <button
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/50"
                key={item.name}
                onClick={() => onNavigateObject("CLAS", item.name)}
                type="button"
              >
                <span className="font-medium font-mono text-primary text-xs">{item.name}</span>
                {item.packageName ? (
                  <SapBadge size="sm" variant="outline">
                    {item.packageName}
                  </SapBadge>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                  {item.description ?? ""}
                </span>
                <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            ))}
            {relations.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-xs">
                {needRel && fallbackRel === null ? "Загрузка…" : "Связей не найдено."}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
