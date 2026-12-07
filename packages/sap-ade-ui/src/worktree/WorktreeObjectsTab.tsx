import { ChevronDownIcon, ChevronRightIcon, FolderIcon, RefreshCwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { objectTypeCode } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapPackageNode } from "../core/sapRpcTypes";
import { ObjectFooterCard, type FooterObject } from "./ObjectFooterCard";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  asDiffPayload,
  objectChangeGlyph,
  objectKeyOf,
  packageObjects,
  toWhereUsedResult,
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

interface TreeRowProps {
  readonly node: SapPackageNode;
  readonly path: string;
  readonly packageName?: string | undefined;
  readonly ancestor: string;
  readonly expanded: ReadonlySet<string>;
  readonly selectedKey: string;
  readonly filter: string;
  readonly transport: string | null | undefined;
  readonly changes: WorktreeData["objectChanges"];
  readonly busy: boolean;
  onToggle(path: string): void;
  onSelect(object: FooterObject, key: string): void;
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
  filter,
  transport,
  changes,
  busy,
  onToggle,
  onSelect,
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
          className="flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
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
      <div className="min-h-7 px-2 py-1 font-mono text-muted-foreground text-xs">
        {node.name}
        {node.description ? ` · ${node.description}` : ""}
      </div>
    );
  }
  const key = objectKeyOf(node.type, node.name);
  const change = changes[key];
  const glyph = objectChangeGlyph(change);
  const selected = selectedKey === key;
  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={`flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors ${
        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
      }`}
      disabled={busy}
      onClick={() =>
        onSelect({ name: node.name, type: node.type, ...(packageName ? { packageName } : {}) }, key)
      }
      type="button"
    >
      <SapObjectIcon type={node.type} />
      <span className="min-w-0 flex-1 truncate font-mono text-xs">{node.name}</span>
      {node.description ? (
        <span className="hidden max-w-40 truncate text-2xs text-muted-foreground sm:block">
          {node.description}
        </span>
      ) : null}
      <span className="font-mono text-2xs text-muted-foreground">{code}</span>
      {glyph ? (
        <span
          aria-label={glyph.label}
          className={`shrink-0 font-mono text-2xs font-medium ${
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
    </button>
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
  const action = useWorktreeAction(workspaceId);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selectedKey, setSelectedKey] = useState("");
  const [selected, setSelected] = useState<FooterObject | null>(null);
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
    setSelected(object);
    setCheckoutTransport(transportFor(object));
    setCheckoutWarnings([]);
    action.clear();
  };

  const comparable = (object: FooterObject): boolean =>
    sourceTypes.has(objectTypeCode(object.type));

  const checkout = (transport: string) =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      const result = await client.request(
        "sap.checkoutClass",
        {
          workspaceId,
          type: selected.type,
          name: selected.name,
          ...(transport ? { transport } : {}),
        },
        { signal },
      );
      if (!isCurrent()) return;
      setCheckoutWarnings(result.warnings);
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

  const compare = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      const snapshot = await client.request(
        "sap.openDiff",
        {
          workspaceId,
          type: selected.type,
          name: selected.name,
          ...(checkoutTransport ? { transport: checkoutTransport } : {}),
        },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const openLocalDiff = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      const snapshot = await client.request(
        "sap.local.objectDiff",
        { workspaceId, type: selected.type, name: selected.name },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const openSource = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      const result = await client.request(
        "sap.openLocal",
        { workspaceId, type: selected.type, name: selected.name },
        { signal },
      );
      if (!isCurrent()) return;
      if (!result.opened || !result.path) return "Локальный исходник не найден.";
      nav.openLocalFile(result.path);
      return "Исходник открыт.";
    });

  const openTable = (mode: "data" | "struct") =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      if (mode === "struct") {
        const opened = await client.request(
          "sap.view.openTable",
          { workspaceId, table: selected.name, mode: "struct" },
          { signal },
        );
        if (!isCurrent()) return;
        if (opened.document && "tableName" in opened.document) {
          nav.openTable(opened.document);
          return "Структура SAP открыта.";
        }
        const details = await client.request(
          "sap.objectDetails",
          { workspaceId, type: "STRU", name: selected.name },
          { signal },
        );
        if (!isCurrent()) return;
        nav.openTable({
          tableName: selected.name,
          kind: "structure",
          definition: { fields: details.fields ?? [] },
        });
        return "Структура SAP открыта.";
      }
      const document = await client.request(
        "sap.table.data",
        { workspaceId, table: selected.name, maxRows: 500 },
        { signal },
      );
      if (!isCurrent()) return;
      nav.openTable(document);
      return "Данные SAP открыты.";
    });

  const openInspector = (kind: "class" | "where" | "unit" | "fm") =>
    action.run(async ({ isCurrent, signal }) => {
      if (!selected) return "Объект не выбран.";
      const viewKind = kind === "where" ? "whereUsed" : kind;
      const opened = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          document: { viewKind, objectType: selected.type, objectName: selected.name },
        },
        { signal },
      );
      if (!isCurrent()) return;
      const document = opened.document;
      if (document && "objectName" in document) {
        nav.openInspector(document);
        return "Представление SAP открыто.";
      }
      if (kind === "class") {
        const overview = await client.request(
          "sap.classOverview",
          { workspaceId, type: selected.type, name: selected.name },
          { signal },
        );
        if (!isCurrent()) return;
        nav.openInspector({
          viewKind: "class",
          objectType: selected.type,
          objectName: selected.name,
          overview,
        });
        return "Обзор класса открыт.";
      }
      if (kind === "where") {
        const result = await client.request(
          "sap.whereUsed",
          { workspaceId, type: selected.type, name: selected.name },
          { signal },
        );
        if (!isCurrent()) return;
        nav.openInspector({
          viewKind: "whereUsed",
          objectType: selected.type,
          objectName: selected.name,
          whereUsed: toWhereUsedResult(result),
        });
        return "Где используется открыто.";
      }
      if (kind === "unit") {
        const unit = await client.request(
          "sap.unit.run",
          { workspaceId, type: selected.type, name: selected.name },
          { signal },
        );
        if (!isCurrent()) return;
        nav.openInspector({
          viewKind: "unit",
          objectType: selected.type,
          objectName: selected.name,
          unit,
        });
        return "ABAP Unit открыт.";
      }
      const diagnostics = await client.request(
        "sap.view.fmDiagnostics",
        { workspaceId, functionName: selected.name },
        { signal },
      );
      if (!isCurrent()) return;
      if (diagnostics.document && "objectName" in diagnostics.document) {
        nav.openInspector(diagnostics.document);
        return "Диагностика SE37 открыта.";
      }
      return "Диагностика SE37 недоступна.";
    });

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
      node={node}
      onSelect={(object, key) => select({ ...object, comparable: comparable(object) }, key)}
      onToggle={toggle}
      packageName={parentPackage}
      path={path}
      renderChild={renderChild}
      selectedKey={selectedKey}
      transport={transport}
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
      node={node}
      onSelect={(object, key) => select({ ...object, comparable: comparable(object) }, key)}
      onToggle={toggle}
      path={node.name}
      renderChild={renderChild}
      selectedKey={selectedKey}
      transport={data.packageTransport[node.name] ?? node.transport}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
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
            {packages ? `${objects.length} объектов · ${visibleCount} в фильтре` : "Пакеты SAP"}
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
            <SapSkeleton className="h-10" label="Загружаем пакеты SAP" />
          ) : packages.length === 0 ? (
            <SapEmptyState
              action={
                <SapButton onClick={() => void data.refreshPackages()} size="sm" variant="outline">
                  Обновить
                </SapButton>
              }
              description="Привяжите запрос или выгрузите объект, чтобы увидеть дерево пакетов."
              icon={FolderIcon}
              title="В worktree пока нет объектов SAP"
            />
          ) : (
            <div className="flex flex-col gap-0.5">{packages.map(renderRoot)}</div>
          )}
        </div>
      </div>

      {selected ? (
        <ObjectFooterCard
          baseline={workspace.baselines?.[selectedKey]}
          busy={action.busy}
          change={data.objectChanges[selectedKey]}
          checkoutWarnings={checkoutWarnings}
          object={selected}
          onCheckout={(transport) => void checkout(transport)}
          onCompare={() => void compare()}
          onDefinition={() =>
            nav.openObjectDefinition({ name: selected.name, type: selected.type })
          }
          onHistory={() => nav.openHistory({ name: selected.name, type: selected.type })}
          onInspector={(kind) => void openInspector(kind)}
          onLocalChanges={() => nav.openWorktreeTab("local", selectedKey)}
          onOpenLocalDiff={() => void openLocalDiff()}
          onOpenSource={() => void openSource()}
          onSelectTransport={setCheckoutTransport}
          onTable={(mode) => void openTable(mode)}
          selectedTransport={checkoutTransport || transportFor(selected)}
          transports={workspace.transports}
        />
      ) : null}
    </div>
  );
}
