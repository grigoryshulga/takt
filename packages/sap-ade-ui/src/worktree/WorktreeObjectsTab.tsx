import {
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  FileDiffIcon,
  FolderIcon,
  GitCompareIcon,
  HistoryIcon,
  LayersIcon,
  PlayIcon,
  RefreshCwIcon,
  TableIcon,
  WaypointsIcon,
  WrenchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { objectTypeCode, relativeTimeRu } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapObjectActionMenu,
  type SapObjectActionGroup,
  type SapObjectActionMetadataItem,
} from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapPackageNode } from "../core/sapRpcTypes";
import type { FooterObject } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  isClassObject,
  isCustomerFunction,
  isDefinitionObject,
  isTableObject,
  isUnitObject,
  objectChangeGlyph,
  objectKeyOf,
  packageObjects,
  type PackageObject,
} from "./worktreeHelpers";

export interface WorktreeObjectsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
}

const sourceTypes = new Set([
  "CLAS",
  "INTF",
  "PROG",
  "INCL",
  "FUNC",
  "TABL",
  "VIEW",
  "STRU",
  "DDLS",
]);

const checkoutTypes = new Set(["CLAS", "INTF", "PROG", "INCL", "FUNC"]);

interface TreeRowProps {
  readonly node: SapPackageNode;
  readonly path: string;
  readonly packageName?: string | undefined;
  readonly ancestor: string;
  readonly expanded: ReadonlySet<string>;
  readonly selectedKey: string;
  readonly menuKey: string;
  readonly filter: string;
  readonly transport: string | null | undefined;
  readonly workspace: Workspace;
  readonly changes: WorktreeData["objectChanges"];
  readonly busy: boolean;
  readonly selectedTransport: string;
  onSelectTransport(number: string): void;
  onToggle(path: string): void;
  onSelect(object: FooterObject, key: string): void;
  onMenuOpenChange(key: string, open: boolean): void;
  onDefaultOpen(object: FooterObject): void;
  onOpenSource(object: FooterObject): void;
  onCompare(object: FooterObject): void;
  onLocalDiff(object: FooterObject): void;
  onHistory(object: FooterObject): void;
  onCheckout(object: FooterObject, transport: string): void;
  onLocalChanges(key: string): void;
  onInspector(object: FooterObject, kind: "class" | "where" | "unit" | "fm"): void;
  onTable(object: FooterObject, mode: "data" | "struct"): void;
  onDefinition(object: FooterObject): void;
  renderChild(
    node: SapPackageNode,
    path: string,
    transport: string | null | undefined,
    packageName: string | undefined,
    ancestor: string,
  ): ReactNode;
}

function nodeMatches(node: SapPackageNode, query: string): boolean {
  if (!query) return true;
  const text = `${node.type} ${node.name} ${node.description ?? ""}`.toLocaleUpperCase();
  return text.includes(query);
}

function subtreeMatches(node: SapPackageNode, query: string, ancestor: string): boolean {
  if (!query) return true;
  if (ancestor.includes(query) || nodeMatches(node, query)) return true;
  return (node.children ?? []).some((child) =>
    subtreeMatches(child, query, `${ancestor} ${node.name}`.trim()),
  );
}

function TreeRow({
  node,
  path,
  packageName,
  ancestor,
  expanded,
  selectedKey,
  menuKey,
  filter,
  transport,
  workspace,
  changes,
  busy,
  selectedTransport,
  onSelectTransport,
  onToggle,
  onSelect,
  onMenuOpenChange,
  onDefaultOpen,
  onOpenSource,
  onCompare,
  onLocalDiff,
  onHistory,
  onCheckout,
  onLocalChanges,
  onInspector,
  onTable,
  onDefinition,
  renderChild,
}: TreeRowProps) {
  const children = node.children ?? [];
  const isBranch = children.length > 0;
  const open = expanded.has(path);
  const query = filter.trim().toLocaleUpperCase();
  if (!isBranch && !nodeMatches(node, query) && !ancestor.includes(query)) return null;
  if (isBranch) {
    if (!subtreeMatches(node, query, ancestor)) return null;
    return (
      <div className="flex flex-col">
        <button
          aria-expanded={open}
          className="flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/60"
          onClick={() => onToggle(path)}
          type="button"
        >
          {open ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-medium font-mono text-xs">{node.name}</span>
          {node.description ? (
            <span className="hidden max-w-40 truncate text-2xs text-muted-foreground sm:block">
              {node.description}
            </span>
          ) : null}
          {transport ? (
            <SapBadge className="font-mono" size="sm" variant="outline">
              {transport}
            </SapBadge>
          ) : null}
          <span className="text-2xs text-muted-foreground tabular-nums">{children.length}</span>
        </button>
        {open ? (
          <div className="ml-3 flex flex-col border-border/50 border-l pl-1.5">
            {children.map((child) =>
              renderChild(
                child,
                `${path}/${child.name}`,
                transport ?? child.transport,
                node.name,
                `${ancestor} ${node.name}`.trim(),
              ),
            )}
          </div>
        ) : null}
      </div>
    );
  }

  const code = objectTypeCode(node.type);
  if (code === "DEVC" || code === "") {
    return (
      <div className="min-h-8 px-2.5 py-1.5 font-mono text-muted-foreground text-xs">
        {node.name}
        {node.description ? ` · ${node.description}` : ""}
      </div>
    );
  }

  const key = objectKeyOf(node.type, node.name);
  const comparable = sourceTypes.has(code);
  const object: FooterObject = {
    name: node.name,
    type: node.type,
    comparable,
    ...(packageName ? { packageName } : {}),
  };
  const change = changes[key];
  const glyph = objectChangeGlyph(change);
  const baseline = workspace.baselines?.[key];
  const selected = selectedKey === key;
  const menuOpen = menuKey === key;
  const deleted = change?.kind === "deleted";
  const effectiveTransport =
    selectedTransport && workspace.transports.includes(selectedTransport)
      ? selectedTransport
      : baseline?.transport && workspace.transports.includes(baseline.transport)
        ? baseline.transport
        : (workspace.transports[0] ?? "");
  const canCheckout =
    comparable &&
    checkoutTypes.has(code) &&
    workspace.transports.length > 0 &&
    Boolean(effectiveTransport);

  const codeGroupItems = [
    ...(comparable
      ? [
          {
            id: "source",
            label: "Открыть исходник",
            icon: Code2Icon,
            disabled: busy || deleted,
            onSelect: () => onOpenSource(object),
          },
          {
            id: "compare",
            label: "Сравнить с SAP",
            icon: GitCompareIcon,
            disabled: busy,
            onSelect: () => onCompare(object),
          },
        ]
      : []),
    ...(change
      ? [
          {
            id: "local-diff",
            label: "Локальный diff",
            icon: FileDiffIcon,
            disabled: busy,
            onSelect: () => onLocalDiff(object),
          },
        ]
      : []),
    ...(comparable
      ? [
          {
            id: "history",
            label: "История версий",
            icon: HistoryIcon,
            disabled: busy,
            onSelect: () => onHistory(object),
          },
        ]
      : []),
    ...(canCheckout
      ? [
          {
            id: "checkout",
            label: "Выгрузить в worktree",
            icon: DownloadIcon,
            disabled: busy,
            onSelect: () => onCheckout(object, effectiveTransport),
          },
        ]
      : []),
    ...(change || baseline
      ? [
          {
            id: "local-changes",
            label: "Локальные правки",
            icon: FileCodeIcon,
            disabled: busy,
            onSelect: () => onLocalChanges(key),
          },
        ]
      : []),
  ];

  const inspectorGroupItems = [
    ...(isClassObject(code)
      ? [
          {
            id: "class",
            label: "Обзор класса",
            icon: LayersIcon,
            disabled: busy,
            onSelect: () => onInspector(object, "class"),
          },
        ]
      : []),
    {
      id: "where",
      label: "Где используется",
      icon: WaypointsIcon,
      disabled: busy,
      onSelect: () => onInspector(object, "where"),
    },
    ...(isUnitObject(code)
      ? [
          {
            id: "unit",
            label: "ABAP Unit",
            icon: PlayIcon,
            disabled: busy,
            onSelect: () => onInspector(object, "unit"),
          },
        ]
      : []),
    ...(isCustomerFunction(code, node.name)
      ? [
          {
            id: "fm",
            label: "Черновик SE37",
            icon: WrenchIcon,
            disabled: busy,
            onSelect: () => onInspector(object, "fm"),
          },
        ]
      : []),
    ...(isTableObject(code)
      ? [
          {
            id: "table",
            label: code === "STRU" || code === "STRUCTURE" ? "Структура таблицы" : "Данные таблицы",
            icon: TableIcon,
            disabled: busy,
            onSelect: () =>
              onTable(object, code === "STRU" || code === "STRUCTURE" ? "struct" : "data"),
          },
        ]
      : []),
    ...(isDefinitionObject(code)
      ? [
          {
            id: "definition",
            label: "Определение",
            icon: FileCodeIcon,
            disabled: busy,
            onSelect: () => onDefinition(object),
          },
        ]
      : []),
  ];

  const groups: readonly SapObjectActionGroup[] = [
    { id: "code", label: "Код и сравнение", items: codeGroupItems },
    { id: "inspector", label: "Инспектор и DDIC", items: inspectorGroupItems },
  ];

  const metadata: SapObjectActionMetadataItem[] = [
    ...(packageName ? [{ label: "Пакет", value: packageName, mono: true }] : []),
    ...(workspace.transports.length
      ? [
          {
            label: workspace.transports.length === 1 ? "Запрос" : "Запросы",
            value: workspace.transports.join(" · "),
            mono: true,
          },
        ]
      : []),
    ...(baseline?.sha
      ? [
          {
            label: "Git-база",
            value:
              typeof baseline.recordedAt === "number"
                ? `${baseline.sha.slice(0, 7)} · ${relativeTimeRu(baseline.recordedAt)}`
                : baseline.sha.slice(0, 7),
            mono: true,
          },
        ]
      : []),
  ];

  const footerSlot =
    canCheckout && workspace.transports.length > 1 ? (
      <div className="flex flex-col gap-1">
        <span className="font-medium text-3xs text-muted-foreground uppercase tracking-wide">
          Запрос для выгрузки
        </span>
        <SapSelect
          ariaLabel="Запрос для выгрузки"
          disabled={busy}
          onValueChange={onSelectTransport}
          options={workspace.transports.map((number) => ({ value: number, label: number }))}
          value={effectiveTransport}
        />
      </div>
    ) : undefined;

  const isTable = isTableObject(code);
  const showQuickOpen = isTable || comparable;

  return (
    <div
      aria-current={selected ? "true" : undefined}
      className={`group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/55"
      }`}
      data-slot="worktree-object-row"
      onClick={() => onSelect(object, key)}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(object, key);
        onMenuOpenChange(key, true);
      }}
      onDoubleClick={() => {
        if (busy) return;
        onSelect(object, key);
        onDefaultOpen(object);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onSelect(object, key);
          if (!busy) onDefaultOpen(object);
        }
      }}
      role="button"
      tabIndex={0}
    >
      <SapObjectIcon
        className={node.description ? "mt-0.5 size-4 self-start" : "size-4"}
        type={node.type}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs leading-snug">
            {node.name}
          </span>
          {glyph ? (
            <span
              aria-label={glyph.label}
              className={`shrink-0 font-mono font-medium text-2xs ${
                glyph.tone === "danger"
                  ? "text-error-foreground"
                  : glyph.tone === "warning"
                    ? "text-warning-foreground"
                    : "text-success-foreground"
              }`}
            >
              {glyph.glyph}
            </span>
          ) : null}
        </span>
        {node.description ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs leading-snug">
            {node.description}
          </span>
        ) : null}
      </span>
      <div
        className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
          selected || menuOpen
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
        }`}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {showQuickOpen ? (
          <SapIconButton
            className="size-6"
            disabled={busy || (!isTable && deleted)}
            icon={isTable ? TableIcon : Code2Icon}
            label={
              isTable
                ? code === "STRU" || code === "STRUCTURE"
                  ? "Структура таблицы"
                  : "Данные таблицы"
                : "Открыть исходник"
            }
            onClick={() => {
              onSelect(object, key);
              if (isTable) {
                onTable(object, code === "STRU" || code === "STRUCTURE" ? "struct" : "data");
              } else {
                onOpenSource(object);
              }
            }}
            size="icon-sm"
          />
        ) : null}
        {comparable && !isTable ? (
          <SapIconButton
            className="size-6"
            disabled={busy}
            icon={HistoryIcon}
            label="История версий"
            onClick={() => {
              onSelect(object, key);
              onHistory(object);
            }}
            size="icon-sm"
          />
        ) : null}
        <SapObjectActionMenu
          disabled={busy}
          footerSlot={footerSlot}
          groups={groups}
          metadata={metadata}
          objectType={code}
          onOpenChange={(nextOpen) => onMenuOpenChange(key, nextOpen)}
          open={menuOpen}
          subtitle={node.description}
          title={node.name}
        />
      </div>
    </div>
  );
}

export function WorktreeObjectsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeObjectsTabProps) {
  const action = useWorktreeAction(workspaceId, nav.notify);
  const launchers = createObjectLaunchers({ client, nav, workspaceId });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selectedKey, setSelectedKey] = useState("");
  const [menuKey, setMenuKey] = useState("");
  const [checkoutTransport, setCheckoutTransport] = useState("");
  const [checkoutWarnings, setCheckoutWarnings] = useState<readonly string[]>([]);

  const transportFor = (object: FooterObject): string => {
    const baseline = workspace.baselines?.[objectKeyOf(object.type, object.name)];
    if (baseline?.transport && workspace.transports.includes(baseline.transport)) {
      return baseline.transport;
    }
    return workspace.transports[0] ?? "";
  };

  const select = (object: FooterObject, key: string) => {
    setSelectedKey(key);
    setCheckoutTransport(transportFor(object));
    setCheckoutWarnings([]);
    action.clear();
  };

  const checkout = (object: FooterObject, transport: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.checkoutClass",
        {
          workspaceId,
          number: transport,
          object: {
            type: object.type,
            name: object.name,
            ...(object.comparable !== undefined ? { comparable: object.comparable } : {}),
          },
          openDiff: true,
        },
        { signal },
      );
      if (!isCurrent()) return;
      setCheckoutWarnings(Array.isArray(result.warnings) ? result.warnings : []);
      if (result.status === "blocked") {
        return result.diffOpenError
          ? `${result.message} Не удалось открыть diff. ${result.diffOpenError}`
          : result.message;
      }
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshPackages();
      await data.refreshObjectChanges();
      if (!isCurrent()) return;
      return result.created
        ? "Объект выгружен. Git-база зафиксирована."
        : "Объект совпадает с SAP. Git-база зафиксирована.";
    });

  const compare = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) =>
      launchers.compare(
        object,
        checkoutTransport || transportFor(object) || undefined,
        signal,
        isCurrent,
      ),
    );

  const openLocalDiff = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) => launchers.localDiff(object, signal, isCurrent));

  const openSource = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) => launchers.source(object, signal, isCurrent));

  const openDefault = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) => launchers.defaultOpen(object, signal, isCurrent));

  const openTable = (object: FooterObject, mode: "data" | "struct") =>
    action.run(({ isCurrent, signal }) => launchers.table(object, mode, signal, isCurrent));

  const openInspector = (object: FooterObject, kind: "class" | "where" | "unit" | "fm") =>
    action.run(({ isCurrent, signal }) => launchers.inspector(object, kind, signal, isCurrent));

  const packages = data.packages;
  const query = filter.trim().toLocaleUpperCase();
  const objects: PackageObject[] = packages ? packageObjects(packages) : [];
  const visibleCount = objects.filter(
    (object) =>
      !query ||
      `${object.type} ${object.name} ${object.packageName ?? ""}`
        .toLocaleUpperCase()
        .includes(query),
  ).length;

  const toggle = (target: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });

  const handleMenuOpenChange = (key: string, nextOpen: boolean) => {
    setMenuKey(nextOpen ? key : "");
  };

  const renderChild = (
    node: SapPackageNode,
    path: string,
    transport: string | null | undefined,
    parentPackage: string | undefined,
    ancestor: string,
  ): ReactNode => (
    <TreeRow
      ancestor={ancestor}
      busy={action.busy}
      changes={data.objectChanges}
      expanded={expanded}
      filter={filter}
      key={path}
      menuKey={menuKey}
      node={node}
      onCheckout={(object, tr) => void checkout(object, tr)}
      onCompare={(object) => void compare(object)}
      onDefaultOpen={(object) => void openDefault(object)}
      onDefinition={(object) => nav.openObjectDefinition({ name: object.name, type: object.type })}
      onHistory={(object) => nav.openHistory({ name: object.name, type: object.type })}
      onInspector={(object, kind) => void openInspector(object, kind)}
      onLocalChanges={(key) => nav.openWorktreeTab("local", key)}
      onLocalDiff={(object) => void openLocalDiff(object)}
      onMenuOpenChange={handleMenuOpenChange}
      onOpenSource={(object) => void openSource(object)}
      onSelect={select}
      onSelectTransport={setCheckoutTransport}
      onTable={(object, mode) => void openTable(object, mode)}
      onToggle={toggle}
      packageName={parentPackage}
      path={path}
      renderChild={renderChild}
      selectedKey={selectedKey}
      selectedTransport={checkoutTransport}
      transport={transport}
      workspace={workspace}
    />
  );

  const renderRoot = (node: SapPackageNode): ReactNode => (
    <TreeRow
      ancestor=""
      busy={action.busy}
      changes={data.objectChanges}
      expanded={expanded}
      filter={filter}
      key={node.name}
      menuKey={menuKey}
      node={node}
      onCheckout={(object, tr) => void checkout(object, tr)}
      onCompare={(object) => void compare(object)}
      onDefaultOpen={(object) => void openDefault(object)}
      onDefinition={(object) => nav.openObjectDefinition({ name: object.name, type: object.type })}
      onHistory={(object) => nav.openHistory({ name: object.name, type: object.type })}
      onInspector={(object, kind) => void openInspector(object, kind)}
      onLocalChanges={(key) => nav.openWorktreeTab("local", key)}
      onLocalDiff={(object) => void openLocalDiff(object)}
      onMenuOpenChange={handleMenuOpenChange}
      onOpenSource={(object) => void openSource(object)}
      onSelect={select}
      onSelectTransport={setCheckoutTransport}
      onTable={(object, mode) => void openTable(object, mode)}
      onToggle={toggle}
      path={node.name}
      renderChild={renderChild}
      selectedKey={selectedKey}
      selectedTransport={checkoutTransport}
      transport={data.packageTransport[node.name] ?? node.transport}
      workspace={workspace}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
        {action.error ? (
          <SapAlert title="Операция не выполнена" tone="danger">
            {action.error}
          </SapAlert>
        ) : null}
        {action.uncertain ? (
          <SapAlert title="Требуется сверка" tone="danger">
            {action.uncertain}
          </SapAlert>
        ) : null}
        {action.notice ? <SapAlert tone="success">{action.notice}</SapAlert> : null}
        {checkoutWarnings.length ? (
          <SapAlert title="Доступность в SAP" tone="warning">
            {checkoutWarnings.join(" ")}
          </SapAlert>
        ) : null}
        {data.packagesError ? (
          <SapAlert title="Не удалось обновить объекты SAP" tone="warning">
            {data.packagesError}
          </SapAlert>
        ) : null}
        {data.packagesIncomplete ? (
          <SapAlert tone="warning">Не удалось проверить пакеты части объектов.</SapAlert>
        ) : null}
        {data.hierarchyIncomplete ? (
          <SapAlert tone="warning">SAP не вернул полную иерархию пакетов.</SapAlert>
        ) : null}
        {data.packageFailures.length ? (
          <SapAlert title="Не удалось обновить часть запросов" tone="warning">
            {data.packageFailures.join(" ")}
          </SapAlert>
        ) : null}

        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-2xs text-muted-foreground tabular-nums">
            {packages
              ? query
                ? `Найдено ${visibleCount} из ${objects.length}`
                : `Объектов: ${objects.length}`
              : ""}
          </span>
          <SapIconButton
            disabled={action.busy}
            icon={RefreshCwIcon}
            label="Обновить объекты SAP"
            onClick={() => {
              void data.refreshPackages();
              void data.refreshObjectChanges();
            }}
            size="icon-sm"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          {packages === null ? (
            (data.packagesLoading ?? !data.packagesError) ? (
              <SapSkeleton className="h-10" label="Загружаем пакеты SAP" />
            ) : (
              <SapEmptyState
                action={
                  <SapButton
                    onClick={() => {
                      void data.refreshPackages();
                      void data.refreshObjectChanges();
                    }}
                    size="sm"
                    variant="outline"
                  >
                    Повторить
                  </SapButton>
                }
                compact
                title={
                  data.packagesError
                    ? "Не удалось загрузить объекты SAP"
                    : "Объекты SAP ещё не загружены"
                }
              />
            )
          ) : packages.length === 0 ? (
            <SapEmptyState
              action={
                <SapButton onClick={() => void data.refreshPackages()} size="sm" variant="outline">
                  Обновить
                </SapButton>
              }
              compact
              title="Объектов нет"
            />
          ) : (
            <div className="flex flex-col gap-0.5">{packages.map(renderRoot)}</div>
          )}
        </div>
      </div>
    </div>
  );
}
