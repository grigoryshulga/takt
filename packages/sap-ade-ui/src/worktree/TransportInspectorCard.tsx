import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  DownloadIcon,
  GitCompareIcon,
  Link2Icon,
  LockIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UnlinkIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { objectTypeCode, type TransportStatus } from "../core/models";
import type {
  SapObjectChangeEntry,
  SapTransportDetails,
  SapTransportImportHistoryResult,
  SapTransportObject,
  SapTransportStmsStage,
  SapTransportTask,
  SapTransportsInspectObject,
  SapTransportsInspectResult,
  SapTransportsInspectTask,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { TransportStmsRouteBadges } from "./TransportStmsBadge";
import { isTableObject, objectKeyOf } from "./worktreeHelpers";

const DDIC_TAG_TYPES = new Set(["STRU", "DTEL", "DOMA", "TTYP", "VIEW", "ENQU", "SHLP"]);
const DEFAULT_OBJECT_PAGE_SIZE = 30;

export interface TransportInspectorTaskView {
  readonly trkorr: string;
  readonly owner: string;
  readonly released: boolean;
  readonly statusLabel: string;
  readonly description: string;
  readonly isOwn: boolean;
  readonly objectCount: number;
  readonly objects: readonly TransportInspectorObjectView[];
}

export interface TransportInspectorObjectView {
  readonly pgmid: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly lockFlag: boolean;
  readonly sapUri: string;
  readonly taskTrkorr: string;
  readonly description: string;
  readonly navigable: boolean;
  readonly packageName?: string | null | undefined;
  readonly comparable?: boolean | undefined;
}

export interface TransportInspectorObjectDiffStats {
  readonly added: number;
  readonly deleted: number;
}

export interface TransportInspectorCardProps {
  readonly trkorr: string;
  readonly description?: string | undefined;
  readonly status?: TransportStatus | string | undefined;
  readonly owner?: string | undefined;
  readonly isOwn?: boolean | undefined;
  readonly bound?: boolean | undefined;
  readonly expanded: boolean;
  readonly loading?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly objectCountHint?: number | undefined;
  readonly inspectData?: SapTransportsInspectResult | null | undefined;
  readonly fallbackDetails?: SapTransportDetails | null | undefined;
  readonly fallbackTasks?: readonly SapTransportTask[] | undefined;
  readonly route?: readonly SapTransportStmsStage[] | null | undefined;
  readonly importHistory?: SapTransportImportHistoryResult | null | undefined;
  readonly objectChanges?: Readonly<Record<string, SapObjectChangeEntry>> | undefined;
  readonly diffStatsByObject?:
    | Readonly<Record<string, TransportInspectorObjectDiffStats>>
    | undefined;
  readonly missingOwnTask?: boolean | undefined;
  readonly missingOwnTaskMessage?: string | undefined;
  readonly incomplete?: boolean | undefined;
  readonly pageSize?: number | undefined;
  readonly className?: string | undefined;
  readonly onToggleExpand: () => void;
  readonly onRunAtc?: (() => void) | undefined;
  readonly onCompareTest?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onBind?: (() => void) | undefined;
  readonly onExport?: (() => void) | undefined;
  readonly onUnbind?: (() => void) | undefined;
  readonly onOpenDetail?: (() => void) | undefined;
  readonly onOpenObject: (obj: TransportInspectorObjectView) => void;
  readonly renderObjectActions?: ((obj: TransportInspectorObjectView) => ReactNode) | undefined;
}

function isReleased(status: string | undefined): boolean {
  const upper = (status ?? "").trim().toUpperCase();
  return upper === "R" || upper === "RELEASED" || upper === "O";
}

function isBlankInspectorObjectType(raw: string | undefined): boolean {
  const trimmed = (raw ?? "").trim();
  return trimmed.length === 0 || trimmed === "-";
}

function inspectorObjectRichness(obj: TransportInspectorObjectView): number {
  let score = 0;
  if (!isBlankInspectorObjectType(obj.objectType)) score += 8;
  if (obj.taskTrkorr.length > 0) score += 4;
  if (obj.navigable) score += 2;
  if (obj.sapUri.length > 0) score += 1;
  if (obj.description.length > 0) score += 1;
  if (obj.lockFlag) score += 1;
  return score;
}

function mergeInspectorObjects(
  primary: TransportInspectorObjectView,
  secondary: TransportInspectorObjectView,
): TransportInspectorObjectView {
  return {
    pgmid: primary.pgmid || secondary.pgmid || "R3TR",
    objectType: !isBlankInspectorObjectType(primary.objectType)
      ? primary.objectType
      : !isBlankInspectorObjectType(secondary.objectType)
        ? secondary.objectType
        : "-",
    objectName: primary.objectName || secondary.objectName,
    lockFlag: primary.lockFlag || secondary.lockFlag,
    sapUri: primary.sapUri || secondary.sapUri,
    taskTrkorr: primary.taskTrkorr || secondary.taskTrkorr,
    description: primary.description || secondary.description,
    navigable: primary.navigable || secondary.navigable,
    ...(primary.packageName !== undefined || secondary.packageName !== undefined
      ? { packageName: primary.packageName ?? secondary.packageName }
      : {}),
    ...(primary.comparable !== undefined || secondary.comparable !== undefined
      ? { comparable: primary.comparable ?? secondary.comparable }
      : {}),
  };
}

function deduplicateInspectorObjects(
  objects: readonly TransportInspectorObjectView[],
): readonly TransportInspectorObjectView[] {
  if (objects.length <= 1) return objects;

  const typedNames = new Set<string>();
  for (const obj of objects) {
    const nameKey = obj.objectName.trim().toUpperCase();
    if (nameKey && !isBlankInspectorObjectType(obj.objectType)) {
      typedNames.add(nameKey);
    }
  }

  const typelessFallbackByName = new Map<string, TransportInspectorObjectView>();
  const deduped = new Map<string, TransportInspectorObjectView>();

  for (const obj of objects) {
    const nameKey = obj.objectName.trim().toUpperCase();
    const blankType = isBlankInspectorObjectType(obj.objectType);
    if (blankType && nameKey && typedNames.has(nameKey)) {
      const prev = typelessFallbackByName.get(nameKey);
      typelessFallbackByName.set(nameKey, prev ? mergeInspectorObjects(prev, obj) : obj);
      continue;
    }
    const typeKey = blankType ? "-" : objectTypeCode(obj.objectType);
    const key = `${typeKey}\0${nameKey}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, obj);
      continue;
    }
    deduped.set(
      key,
      inspectorObjectRichness(obj) > inspectorObjectRichness(existing)
        ? mergeInspectorObjects(obj, existing)
        : mergeInspectorObjects(existing, obj),
    );
  }

  return [...deduped.values()].map((obj) => {
    const nameKey = obj.objectName.trim().toUpperCase();
    const fallback = typelessFallbackByName.get(nameKey);
    return fallback ? mergeInspectorObjects(obj, fallback) : obj;
  });
}

function normalizeInspectObject(raw: SapTransportsInspectObject): TransportInspectorObjectView {
  const rawType = (raw.objectType ?? "").trim();
  const objectType = isBlankInspectorObjectType(rawType) ? "-" : objectTypeCode(rawType);
  return {
    pgmid: (raw.pgmid || "R3TR").trim().toUpperCase(),
    objectType,
    objectName: raw.objectName.trim().toUpperCase(),
    lockFlag: Boolean(raw.lockFlag),
    sapUri: (raw.sapUri ?? "").trim(),
    taskTrkorr: (raw.taskTrkorr ?? "").trim().toUpperCase(),
    description: (raw.description ?? "").trim(),
    navigable: Boolean(raw.navigable),
  };
}

function normalizeFallbackObject(raw: SapTransportObject): TransportInspectorObjectView {
  const rawType = (raw.type ?? "").trim();
  const objectType = isBlankInspectorObjectType(rawType) ? "-" : objectTypeCode(rawType);
  return {
    pgmid: "R3TR",
    objectType,
    objectName: raw.name.trim().toUpperCase(),
    lockFlag: false,
    sapUri: "",
    taskTrkorr: (raw.task ?? "").trim().toUpperCase(),
    description: "",
    navigable: true,
    packageName: raw.packageName,
    comparable: raw.comparable,
  };
}

export function buildInspectorTaskViews(input: {
  readonly inspectData?: SapTransportsInspectResult | null | undefined;
  readonly fallbackTasks?: readonly SapTransportTask[] | undefined;
  readonly objects: readonly TransportInspectorObjectView[];
  readonly currentUser?: string | undefined;
}): readonly TransportInspectorTaskView[] {
  const viewer = (input.inspectData?.viewer || input.currentUser || "").trim().toUpperCase();
  if (
    input.inspectData &&
    Array.isArray(input.inspectData.tasks) &&
    input.inspectData.tasks.length > 0
  ) {
    return input.inspectData.tasks.map((task: SapTransportsInspectTask) => {
      const taskObjects = Array.isArray(task.objects)
        ? deduplicateInspectorObjects(task.objects.map(normalizeInspectObject))
        : input.objects.filter((obj) => obj.taskTrkorr === task.trkorr.trim().toUpperCase());
      const released = isReleased(task.statusCode || task.status);
      const owner = task.owner.trim().toUpperCase();
      return {
        trkorr: task.trkorr.trim().toUpperCase(),
        owner,
        released,
        statusLabel: released ? "Деблокирована" : "Открыта",
        description: task.description.trim(),
        isOwn:
          typeof task.isOwn === "boolean"
            ? task.isOwn
            : Boolean(owner && viewer && owner === viewer),
        objectCount: typeof task.objectCount === "number" ? task.objectCount : taskObjects.length,
        objects: taskObjects,
      };
    });
  }

  const fallback = input.fallbackTasks ?? [];
  return fallback.map((task) => {
    const trkorr = task.number.trim().toUpperCase();
    const taskObjects = input.objects.filter((obj) => obj.taskTrkorr === trkorr);
    const released = isReleased(task.status);
    const owner = task.owner.trim().toUpperCase();
    return {
      trkorr,
      owner,
      released,
      statusLabel: released ? "Деблокирована" : "Открыта",
      description: (task.text ?? "").trim(),
      isOwn: Boolean(owner && viewer && owner === viewer),
      objectCount: taskObjects.length,
      objects: taskObjects,
    };
  });
}

function objectRightLabel(code: string): "SE16" | "DDIC" | null {
  if (code === "TABL") return "SE16";
  if (DDIC_TAG_TYPES.has(code)) return "DDIC";
  return null;
}

function objectTypeBadgeClasses(code: string): string {
  switch (code) {
    case "CLAS":
      return "border-info/30 bg-info/8 text-info-foreground dark:bg-info/16";
    case "INTF":
    case "TABL":
    case "STRU":
    case "VIEW":
    case "DDLS":
    case "DTEL":
    case "DOMA":
    case "TTYP":
      return "border-success/30 bg-success/8 text-success-foreground dark:bg-success/16";
    case "FUGR":
    case "FUNC":
      return "border-warning/30 bg-warning/8 text-warning-foreground dark:bg-warning/16";
    case "MSAG":
      return "border-error/30 bg-error/8 text-error-foreground dark:bg-error/16";
    default:
      return "border-border/60 bg-muted/70 text-foreground";
  }
}

export function TransportInspectorCard({
  trkorr,
  description,
  status,
  owner,
  isOwn = true,
  bound = true,
  expanded,
  loading = false,
  busy = false,
  objectCountHint,
  inspectData,
  fallbackDetails,
  fallbackTasks,
  route,
  importHistory,
  objectChanges,
  diffStatsByObject,
  missingOwnTask = false,
  missingOwnTaskMessage,
  incomplete = false,
  pageSize = DEFAULT_OBJECT_PAGE_SIZE,
  className,
  onToggleExpand,
  onRunAtc,
  onCompareTest,
  onRefresh,
  onBind,
  onExport,
  onUnbind,
  onOpenDetail,
  onOpenObject,
  renderObjectActions,
}: TransportInspectorCardProps) {
  const [selectedTaskTrkorr, setSelectedTaskTrkorr] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);

  const normalizedTrkorr = trkorr.trim().toUpperCase();
  const effectiveStatus =
    inspectData?.statusCode || inspectData?.status || status || fallbackDetails?.status || "D";
  const released = isReleased(effectiveStatus);
  const statusText = released ? "Деблокирован" : "Открыт";
  const effectiveDescription = (
    inspectData?.description ||
    description ||
    fallbackDetails?.text ||
    ""
  ).trim();
  const effectiveOwner = (inspectData?.owner || owner || "").trim().toUpperCase();
  const effectiveIsOwn = inspectData ? inspectData.isOwn : isOwn;
  const effectiveRoute = inspectData?.route?.length ? inspectData.route : route;
  const transportPostAtc = inspectData?.postAtc ?? fallbackDetails?.postAtc;
  const postAtcBlockedP1 = Math.max(
    0,
    transportPostAtc?.violatingSummary?.p1 ?? transportPostAtc?.summary?.p1 ?? 0,
  );
  const postAtcBlockedLabel =
    transportPostAtc?.status === "action_required"
      ? postAtcBlockedP1 > 0
        ? `Требует исправления ATC · ${postAtcBlockedP1} P1`
        : "Требует исправления ATC"
      : null;

  const allObjects: readonly TransportInspectorObjectView[] = deduplicateInspectorObjects(
    inspectData && Array.isArray(inspectData.objects) && inspectData.objects.length > 0
      ? inspectData.objects.map(normalizeInspectObject)
      : (fallbackDetails?.objects ?? []).map(normalizeFallbackObject),
  );

  const tasks = buildInspectorTaskViews({
    inspectData,
    fallbackTasks: fallbackTasks ?? fallbackDetails?.tasks,
    objects: allObjects,
    currentUser: fallbackDetails?.currentUser,
  });

  const activeTask = selectedTaskTrkorr
    ? (tasks.find((task) => task.trkorr === selectedTaskTrkorr) ?? null)
    : null;

  const filteredObjects: readonly TransportInspectorObjectView[] = activeTask
    ? activeTask.objects.length > 0
      ? activeTask.objects
      : allObjects.filter((obj) => obj.taskTrkorr === activeTask.trkorr)
    : allObjects;

  const totalObjectsCount =
    inspectData?.objectCount ??
    fallbackDetails?.total ??
    (allObjects.length > 0 ? allObjects.length : (objectCountHint ?? 0));

  const safePageSize = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(filteredObjects.length / safePageSize));
  const clampedPage = Math.min(pageIndex, pageCount - 1);
  const pageObjects = filteredObjects.slice(
    clampedPage * safePageSize,
    (clampedPage + 1) * safePageSize,
  );

  const subtitleParts = [
    effectiveDescription,
    !expanded && totalObjectsCount > 0 ? `${totalObjectsCount} об.` : "",
    expanded && effectiveOwner && effectiveIsOwn ? effectiveOwner : "",
  ].filter(Boolean);

  if (!expanded) {
    return (
      <div
        className={cn(
          "min-w-0 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40 transition-colors hover:bg-card/70",
          className,
        )}
        data-cts-own={effectiveIsOwn ? "true" : "false"}
        data-cts-trkorr={normalizedTrkorr}
        data-slot={bound ? "bound-transport-card" : "unbound-transport-card"}
      >
        <div className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <button
              aria-expanded={false}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onToggleExpand}
              type="button"
            >
              <span
                className={cn(
                  "shrink-0 font-mono font-semibold text-xs",
                  released ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {normalizedTrkorr}
              </span>
              {!effectiveIsOwn ? (
                <span className="truncate text-2xs text-muted-foreground">
                  {effectiveOwner ? `Чужой · ${effectiveOwner}` : "Чужой"}
                </span>
              ) : (
                <span
                  className={cn(
                    "shrink-0 font-medium text-2xs",
                    released ? "text-muted-foreground" : "text-warning-foreground",
                  )}
                >
                  {statusText}
                </span>
              )}
              {missingOwnTask ? (
                <SapBadge size="sm" variant="warning">
                  Нет вашей задачи
                </SapBadge>
              ) : null}
              {postAtcBlockedLabel ? (
                <SapBadge data-slot="sap-cts-post-atc-badge" size="sm" variant="error">
                  {postAtcBlockedLabel}
                </SapBadge>
              ) : null}
            </button>

            <TransportStmsRouteBadges
              importHistory={importHistory}
              route={effectiveRoute}
              status={effectiveStatus}
            />
          </div>

          <div className="flex min-w-0 items-center justify-between gap-2">
            <button
              className="min-w-0 flex-1 cursor-pointer truncate text-left text-2xs text-muted-foreground outline-none hover:text-foreground"
              onClick={onToggleExpand}
              type="button"
            >
              {subtitleParts.join(" · ") || "Без описания"}
            </button>

            <div className="flex shrink-0 items-center gap-1">
              {onOpenDetail ? (
                <button
                  aria-label={`Открыть CTS-запрос ${normalizedTrkorr}`}
                  className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md px-1.5 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  data-slot="sap-cts-open-detail"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDetail();
                  }}
                  type="button"
                >
                  <span>Открыть</span>
                  <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                </button>
              ) : null}
              {onRunAtc ? (
                <button
                  aria-label={`Проверить ATC для ${normalizedTrkorr}`}
                  className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-md px-1.5 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  data-slot="sap-cts-collapsed-atc"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRunAtc();
                  }}
                  type="button"
                >
                  <ShieldCheckIcon aria-hidden className="size-3 shrink-0" />
                  <span>ATC</span>
                </button>
              ) : null}
              <button
                aria-label={`Раскрыть ${normalizedTrkorr}`}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={onToggleExpand}
                type="button"
              >
                <ChevronDownIcon aria-hidden className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40 text-card-foreground",
        className,
      )}
      data-cts-own={effectiveIsOwn ? "true" : "false"}
      data-cts-trkorr={normalizedTrkorr}
      data-slot={bound ? "bound-transport-card" : "unbound-transport-card"}
    >
      <div className="flex flex-col gap-2.5 p-3">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <button
            aria-expanded={true}
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onToggleExpand}
            type="button"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="shrink-0 font-mono font-semibold text-foreground text-sm leading-tight">
                {normalizedTrkorr}
              </span>
              <span
                className={cn(
                  "shrink-0 font-medium text-xs leading-tight",
                  released ? "text-muted-foreground" : "text-warning-foreground",
                )}
              >
                {statusText}
              </span>
              {!effectiveIsOwn ? (
                <SapBadge size="sm" variant="outline">
                  {effectiveOwner ? `Чужой · ${effectiveOwner}` : "Чужой"}
                </SapBadge>
              ) : null}
              {!bound && effectiveIsOwn ? (
                <SapBadge size="sm" variant="outline">
                  Не привязан
                </SapBadge>
              ) : null}
              {missingOwnTask ? (
                <SapBadge data-slot="sap-missing-own-task-badge" size="sm" variant="warning">
                  Нет вашей задачи
                </SapBadge>
              ) : null}
              {postAtcBlockedLabel ? (
                <SapBadge data-slot="sap-cts-post-atc-badge" size="sm" variant="error">
                  {postAtcBlockedLabel}
                </SapBadge>
              ) : null}
            </div>
            {subtitleParts.length > 0 ? (
              <span className="min-w-0 truncate text-2xs text-muted-foreground">
                {subtitleParts.join(" · ")}
              </span>
            ) : null}
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <TransportStmsRouteBadges
              importHistory={importHistory}
              route={effectiveRoute}
              status={effectiveStatus}
            />
            {onOpenDetail ? (
              <SapIconButton
                data-slot="sap-cts-open-detail"
                icon={ArrowUpRightIcon}
                label={`Открыть CTS-запрос ${normalizedTrkorr}`}
                onClick={onOpenDetail}
                size="icon-xs"
              />
            ) : null}
            {onRefresh ? (
              <SapIconButton
                disabled={busy || loading}
                icon={RefreshCwIcon}
                label={`Обновить состав ${normalizedTrkorr}`}
                onClick={onRefresh}
                size="icon-xs"
              />
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" data-slot="sap-cts-actions">
          {onRunAtc ? (
            <SapButton
              data-slot="sap-cts-check-atc"
              disabled={busy}
              onClick={onRunAtc}
              size="xs"
              variant="outline"
            >
              <ShieldCheckIcon aria-hidden className="size-3.5" />
              <span>Проверить ATC</span>
            </SapButton>
          ) : null}
          {onCompareTest ? (
            <SapButton
              data-slot="sap-cts-compare-test"
              disabled={busy}
              onClick={onCompareTest}
              size="xs"
              variant="ghost"
            >
              <GitCompareIcon aria-hidden className="size-3.5" />
              <span>Сравнить с TEST</span>
            </SapButton>
          ) : null}
          {!bound ? (
            <div className="ml-auto flex items-center gap-1.5">
              {!effectiveIsOwn ? (
                <span className="text-3xs text-muted-foreground" data-slot="sap-cts-readonly-hint">
                  Только просмотр
                </span>
              ) : null}
              {onBind ? (
                <SapButton
                  disabled={busy}
                  onClick={onBind}
                  size="xs"
                  variant={effectiveIsOwn ? "default" : "outline"}
                >
                  <Link2Icon aria-hidden className="size-3" />
                  <span>Привязать</span>
                </SapButton>
              ) : null}
            </div>
          ) : null}
        </div>

        {missingOwnTask && missingOwnTaskMessage ? (
          <div data-slot="sap-missing-own-task-alert">
            <SapAlert tone="warning">{missingOwnTaskMessage}</SapAlert>
          </div>
        ) : null}

        {loading ? (
          <SapSkeleton className="h-16 w-full" label={`Читаем состав ${normalizedTrkorr}`} />
        ) : (
          <>
            {tasks.length > 0 ? (
              <div
                className="flex flex-col gap-1.5 border-border/50 border-t pt-2.5"
                data-slot="sap-transport-tasks"
              >
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span className="font-medium text-foreground/90 tabular-nums">
                    {`Задачи · ${tasks.length}`}
                  </span>
                  <span className="text-3xs">Клик фильтрует объекты</span>
                </div>

                <div className="flex flex-col gap-0.5">
                  {tasks.map((task) => {
                    const active = selectedTaskTrkorr === task.trkorr;
                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          "flex min-h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                        )}
                        data-slot="sap-transport-task-row"
                        data-task-trkorr={task.trkorr}
                        key={task.trkorr}
                        onClick={() => {
                          setSelectedTaskTrkorr((current) =>
                            current === task.trkorr ? null : task.trkorr,
                          );
                          setPageIndex(0);
                        }}
                        type="button"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              task.released ? "bg-success" : "bg-warning",
                            )}
                          />
                          <span className="shrink-0 font-mono font-medium text-foreground">
                            {task.trkorr}
                          </span>
                          {task.owner ? (
                            <span className="truncate font-mono text-muted-foreground">
                              {task.owner}
                            </span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 items-center gap-2 tabular-nums">
                          <span
                            className={cn(
                              "font-medium",
                              task.released ? "text-success-foreground" : "text-warning-foreground",
                            )}
                          >
                            {task.statusLabel}
                          </span>
                          <span className="text-muted-foreground">{`${task.objectCount} об.`}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div
              className="flex flex-col gap-1.5 border-border/50 border-t pt-2.5"
              data-slot="sap-transport-objects-section"
            >
              <div className="flex items-center justify-between gap-2 text-2xs">
                <span className="font-medium text-foreground/90 tabular-nums">
                  {`Объекты запроса · ${filteredObjects.length}`}
                </span>
                {tasks.length > 0 ? (
                  <button
                    className={cn(
                      "cursor-pointer font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      selectedTaskTrkorr
                        ? "text-foreground underline-offset-2 hover:underline"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    data-slot="sap-cts-all-tasks-reset"
                    onClick={() => {
                      setSelectedTaskTrkorr(null);
                      setPageIndex(0);
                    }}
                    type="button"
                  >
                    Все задачи
                  </button>
                ) : null}
              </div>

              {pageObjects.length > 0 ? (
                <div className="flex flex-col divide-y divide-border/35 rounded-lg border border-border/50 bg-background/60">
                  {pageObjects.map((obj) => {
                    const code = objectTypeCode(obj.objectType);
                    const objKey = objectKeyOf(code, obj.objectName);
                    const stats =
                      diffStatsByObject?.[objKey] ??
                      diffStatsByObject?.[`${code} ${obj.objectName}`] ??
                      diffStatsByObject?.[obj.objectName];
                    const localChange = objectChanges?.[objKey];
                    const rightTag = objectRightLabel(code);
                    const isTable = isTableObject(code);
                    const canNavigate = obj.navigable || isTable || Boolean(obj.objectName);

                    return (
                      <div
                        className="group flex min-w-0 items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-accent/45"
                        data-object-name={obj.objectName}
                        data-object-type={code}
                        data-slot="transport-object-row"
                        key={`${obj.taskTrkorr}:${obj.pgmid}:${code}:${obj.objectName}:${obj.sapUri ?? ""}`}
                      >
                        <button
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          disabled={busy || !canNavigate}
                          onClick={() => onOpenObject(obj)}
                          type="button"
                        >
                          <span
                            className={cn(
                              "inline-flex h-5 min-w-10 shrink-0 items-center justify-center rounded-sm border px-1.5 font-mono font-semibold text-3xs leading-none",
                              objectTypeBadgeClasses(code),
                            )}
                            data-slot="sap-cts-object-type-badge"
                          >
                            <span className="sap-cap-trim">{code}</span>
                          </span>
                          <span className="min-w-0 flex-1 truncate font-mono font-medium text-foreground text-xs">
                            {obj.objectName}
                          </span>
                          {obj.lockFlag ? (
                            <SapTooltip label="Заблокирован в запросе CTS">
                              <span
                                className="inline-flex shrink-0 text-warning-foreground"
                                data-slot="sap-cts-object-lock"
                              >
                                <LockIcon aria-hidden className="size-3" />
                              </span>
                            </SapTooltip>
                          ) : null}
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {stats && (stats.added > 0 || stats.deleted > 0) ? (
                            <span className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums">
                              <span className="text-success-foreground">{`+${stats.added}`}</span>
                              <span className="text-error-foreground">{`-${stats.deleted}`}</span>
                            </span>
                          ) : localChange ? (
                            <SapBadge
                              size="sm"
                              variant={localChange.kind === "deleted" ? "error" : "warning"}
                            >
                              {localChange.kind === "added"
                                ? "Новый"
                                : localChange.kind === "deleted"
                                  ? "Удалён"
                                  : "Изменён"}
                            </SapBadge>
                          ) : null}

                          {rightTag ? (
                            <button
                              className="cursor-pointer font-mono text-2xs text-muted-foreground outline-none transition-colors hover:text-foreground"
                              disabled={busy}
                              onClick={() => onOpenObject(obj)}
                              type="button"
                            >
                              {rightTag}
                            </button>
                          ) : (
                            <button
                              aria-label={`Открыть ${obj.objectName}`}
                              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground"
                              disabled={busy}
                              onClick={() => onOpenObject(obj)}
                              type="button"
                            >
                              <ArrowUpRightIcon aria-hidden className="size-3.5" />
                            </button>
                          )}

                          {renderObjectActions ? renderObjectActions(obj) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-2xs text-muted-foreground">
                  {selectedTaskTrkorr
                    ? `В задаче ${selectedTaskTrkorr} нет объектов.`
                    : "В запросе нет объектов."}
                </p>
              )}

              {filteredObjects.length > safePageSize ? (
                <SapPagination
                  onPageChange={setPageIndex}
                  page={clampedPage}
                  pageCount={pageCount}
                  total={filteredObjects.length}
                />
              ) : null}

              {inspectData?.objectsTruncated || incomplete ? (
                <SapAlert tone="warning">
                  SAP вернул неполный список объектов запроса (показана часть записей).
                </SapAlert>
              ) : null}
            </div>

            {bound && (onExport || onUnbind) ? (
              <div className="flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
                {onExport ? (
                  <SapButton disabled={busy} onClick={onExport} size="xs" variant="outline">
                    <DownloadIcon aria-hidden />
                    Выгрузить исходники
                  </SapButton>
                ) : null}
                {onUnbind ? (
                  <SapButton
                    disabled={busy}
                    onClick={onUnbind}
                    size="xs"
                    variant="destructive-outline"
                  >
                    <UnlinkIcon aria-hidden />
                    Отвязать запрос…
                  </SapButton>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
