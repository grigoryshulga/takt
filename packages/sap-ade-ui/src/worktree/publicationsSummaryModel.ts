import { objectTypeCode, type Workspace } from "../core/models";
import type {
  SapLocalFileChange,
  SapLocalListResult,
  SapObjectChangeEntry,
  SapPublicationHistoryEntry,
  SapPublicationsHistoryResult,
  SapPublishedObjectDiffStats,
  SapPublishedObjectState,
  SapPublishedObjectSummary,
  SapPublishedTransportSummary,
} from "../core/sapRpcTypes";
import { isPartialWriteEntry } from "./partialWriteModel";
import { canonicalObjectKey, inferSapObjectFromPath } from "./unifiedObjectsModel";
import { parseObjectKey } from "./worktreeHelpers";

interface LocalObjectInfo {
  readonly objectType: string;
  readonly objectName: string;
  readonly localPath: string | null;
  readonly hasUncommitted: boolean;
  readonly hasAnyChange: boolean;
  readonly diffStats: SapPublishedObjectDiffStats | null;
}

interface ChronologicalPublishEvent {
  readonly timestamp: string;
  readonly parsedTime: number;
  readonly order: number;
  readonly operation: string;
  readonly entryId: string;
  readonly batchStep: number | null;
  readonly transport: string | null;
  readonly task: string | null;
  readonly blocks: readonly string[];
  readonly methods: readonly string[];
  readonly diffAvailable: boolean;
  readonly diffStats: SapPublishedObjectDiffStats | null;
}

function parseRef(raw: string): { readonly type: string; readonly name: string } | null {
  const parsed = parseObjectKey(raw);
  if (!parsed) return null;
  const type = objectTypeCode(parsed.type);
  const name = parsed.name.trim().toUpperCase();
  if (!type || !name) return null;
  return { type, name };
}

function preferLocalPath(current: string | null, candidate: string): string {
  if (!current) return candidate;
  const currentIsAbap = current.toLowerCase().endsWith(".abap");
  const candidateIsAbap = candidate.toLowerCase().endsWith(".abap");
  if (!currentIsAbap && candidateIsAbap) return candidate;
  return current;
}

function collectLocalObjects(
  objectChanges: Readonly<Record<string, SapObjectChangeEntry>> | undefined,
  localList: SapLocalListResult | null | undefined,
): Map<string, LocalObjectInfo> {
  const map = new Map<
    string,
    {
      objectType: string;
      objectName: string;
      localPath: string | null;
      hasUncommitted: boolean;
      hasAnyChange: boolean;
      added: number;
      deleted: number;
      fileCount: number;
      hasStats: boolean;
    }
  >();

  const ensure = (type: string, name: string) => {
    const code = objectTypeCode(type);
    const upperName = name.trim().toUpperCase();
    const key = canonicalObjectKey(code, upperName);
    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        objectType: code,
        objectName: upperName,
        localPath: null,
        hasUncommitted: false,
        hasAnyChange: false,
        added: 0,
        deleted: 0,
        fileCount: 0,
        hasStats: false,
      };
      map.set(key, bucket);
    }
    return bucket;
  };

  if (objectChanges) {
    for (const [rawKey, change] of Object.entries(objectChanges)) {
      const ref = parseRef(rawKey);
      if (!ref) continue;
      const bucket = ensure(ref.type, ref.name);
      bucket.hasAnyChange = true;
      if (change.state === "uncommitted") {
        bucket.hasUncommitted = true;
      }
    }
  }

  const seenPaths = new Set<string>();
  const allFiles: SapLocalFileChange[] = [
    ...(localList?.files ?? []),
    ...(localList?.other?.files ?? []),
    ...(localList?.committed?.files ?? []),
    ...(localList?.selectable ?? []),
  ];

  for (const file of allFiles) {
    if (!file?.path || seenPaths.has(file.path)) continue;
    seenPaths.add(file.path);
    const ref = (file.object ? parseRef(file.object) : null) ?? inferSapObjectFromPath(file.path);
    if (!ref) continue;
    const bucket = ensure(ref.type, ref.name);
    bucket.localPath = preferLocalPath(bucket.localPath, file.path);
    bucket.hasAnyChange = true;
    const isWorking =
      file.unstaged || file.staged || file.publication === "edited" || file.side === "working";
    if (isWorking) {
      bucket.hasUncommitted = true;
    }
    if (file.added !== null || file.deleted !== null) {
      bucket.added += file.added ?? 0;
      bucket.deleted += file.deleted ?? 0;
      bucket.fileCount += 1;
      bucket.hasStats = true;
    }
  }

  const out = new Map<string, LocalObjectInfo>();
  for (const [key, bucket] of map.entries()) {
    out.set(key, {
      objectType: bucket.objectType,
      objectName: bucket.objectName,
      localPath: bucket.localPath,
      hasUncommitted: bucket.hasUncommitted,
      hasAnyChange: bucket.hasAnyChange,
      diffStats:
        bucket.hasStats && (bucket.added > 0 || bucket.deleted > 0)
          ? { added: bucket.added, deleted: bucket.deleted, fileCount: bucket.fileCount }
          : null,
    });
  }
  return out;
}

function collectPublishEventsByObject(
  entries: readonly SapPublicationHistoryEntry[],
): Map<string, ChronologicalPublishEvent[]> {
  const byObject = new Map<string, ChronologicalPublishEvent[]>();
  let order = 0;

  const push = (
    objectType: string | null | undefined,
    objectName: string | null | undefined,
    event: Omit<ChronologicalPublishEvent, "order">,
  ) => {
    if (!objectType || !objectName) return;
    const key = canonicalObjectKey(objectType, objectName);
    if (!key) return;
    const list = byObject.get(key) ?? [];
    list.push({ ...event, order: order++ });
    byObject.set(key, list);
  };

  for (const entry of entries) {
    if (entry.status !== "published") continue;
    const parsedTime = Date.parse(entry.timestamp);
    const safeTime = Number.isFinite(parsedTime) ? parsedTime : 0;
    const steps = Array.isArray(entry.steps) ? entry.steps : [];

    if (steps.length > 0) {
      for (const step of steps) {
        if (step.status !== "published") continue;
        push(step.objectType, step.objectName, {
          timestamp: entry.timestamp,
          parsedTime: safeTime,
          operation: step.operation || entry.operation,
          entryId: entry.diffPlanId || entry.id,
          batchStep: step.index,
          transport: step.transport ?? entry.transport,
          task: step.task ?? entry.task,
          blocks: Array.isArray(step.blocks) ? step.blocks : [],
          methods: step.method ? [step.method] : [],
          diffAvailable: entry.diffAvailable || Boolean(entry.diffPlanId),
          diffStats: step.diffStats
            ? { added: step.diffStats.added, deleted: step.diffStats.deleted }
            : null,
        });
      }
    } else {
      push(entry.objectType, entry.objectName, {
        timestamp: entry.timestamp,
        parsedTime: safeTime,
        operation: entry.operation,
        entryId: entry.diffPlanId || entry.id,
        batchStep: null,
        transport: entry.transport,
        task: entry.task,
        blocks: Array.isArray(entry.blocks) ? entry.blocks : [],
        methods: entry.method ? [entry.method] : [],
        diffAvailable: entry.diffAvailable || Boolean(entry.diffPlanId),
        diffStats: entry.diffStats
          ? {
              added: entry.diffStats.added,
              deleted: entry.diffStats.deleted,
              fileCount: entry.diffStats.fileCount,
            }
          : null,
      });
    }
  }

  for (const list of byObject.values()) {
    list.sort((left, right) => {
      if (left.parsedTime !== right.parsedTime) return left.parsedTime - right.parsedTime;
      return right.order - left.order;
    });
  }

  return byObject;
}

function synthesizeStatesForObject(
  events: readonly ChronologicalPublishEvent[],
  hasLocalChanges: boolean,
  localDiffStats: SapPublishedObjectDiffStats | null,
): readonly SapPublishedObjectState[] {
  const states: SapPublishedObjectState[] = [
    {
      id: "baseline",
      kind: "baseline",
      stepNumber: 0,
      label: "Исходная версия",
      diffAvailable: false,
    },
  ];

  events.forEach((ev, index) => {
    const stepNumber = index + 1;
    states.push({
      id: `rev:${stepNumber}`,
      kind: "publication",
      stepNumber,
      label: `Публикация #${stepNumber}`,
      isCurrent: !hasLocalChanges && stepNumber === events.length,
      operation: ev.operation,
      entryId: ev.entryId,
      batchStep: ev.batchStep,
      timestamp: ev.timestamp,
      transport: ev.transport,
      task: ev.task,
      ...(ev.blocks.length > 0 ? { blocks: ev.blocks } : {}),
      ...(ev.methods.length > 0 ? { methods: ev.methods } : {}),
      diffAvailable: ev.diffAvailable,
      diffStats: ev.diffStats,
    });
  });

  if (hasLocalChanges) {
    states.push({
      id: "current",
      kind: "current",
      stepNumber: events.length + 1,
      label: "Текущие правки",
      isCurrent: true,
      diffAvailable: true,
      diffStats: localDiffStats,
    });
  }

  return states;
}

export function buildSummaryObjects(input: {
  readonly history: SapPublicationsHistoryResult | null;
  readonly objectChanges?: Readonly<Record<string, SapObjectChangeEntry>> | undefined;
  readonly localList?: SapLocalListResult | null | undefined;
}): readonly SapPublishedObjectSummary[] {
  const localMap = collectLocalObjects(input.objectChanges, input.localList);
  const eventsByObject = collectPublishEventsByObject(input.history?.entries ?? []);
  const seenKeys = new Set<string>();
  const result: SapPublishedObjectSummary[] = [];

  for (const obj of input.history?.summary.objects ?? []) {
    const key = canonicalObjectKey(obj.objectType, obj.objectName);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);

    const localInfo = localMap.get(key);
    const hasLocalChanges = obj.hasLocalChanges ?? Boolean(localInfo?.hasUncommitted);
    const localPath = obj.localPath ?? localInfo?.localPath ?? null;
    const diffStats = obj.diffStats ?? localInfo?.diffStats ?? null;

    let states: readonly SapPublishedObjectState[];
    if (Array.isArray(obj.states) && obj.states.length > 0) {
      const hasCurrentNode = obj.states.some((state) => state.kind === "current");
      if (obj.hasLocalChanges === undefined && hasLocalChanges && !hasCurrentNode) {
        const lastStep = obj.states[obj.states.length - 1]?.stepNumber ?? 0;
        states = [
          ...obj.states.map((state) => (state.isCurrent ? { ...state, isCurrent: false } : state)),
          {
            id: "current",
            kind: "current",
            stepNumber: lastStep + 1,
            label: "Текущие правки",
            isCurrent: true,
            diffAvailable: true,
            diffStats: localInfo?.diffStats ?? null,
          },
        ];
      } else {
        states = obj.states;
      }
    } else {
      const events = eventsByObject.get(key) ?? [];
      states =
        events.length > 0 || hasLocalChanges
          ? synthesizeStatesForObject(events, hasLocalChanges, localInfo?.diffStats ?? null)
          : [];
    }

    const cumulativeDiffAvailable =
      obj.cumulativeDiffAvailable ??
      (hasLocalChanges || states.some((state) => state.kind !== "baseline" && state.diffAvailable));

    result.push({
      ...obj,
      localPath,
      hasLocalChanges,
      diffStats,
      cumulativeDiffAvailable,
      states,
    });
  }

  for (const [key, localInfo] of localMap.entries()) {
    if (seenKeys.has(key) || !localInfo.hasAnyChange) continue;
    seenKeys.add(key);
    const states = synthesizeStatesForObject([], true, localInfo.diffStats);
    result.push({
      objectType: localInfo.objectType,
      objectName: localInfo.objectName,
      label: `${localInfo.objectType} ${localInfo.objectName}`,
      lastOperation: "",
      actionLabel: "Локальные правки",
      sourceState: null,
      activationIssues: false,
      methods: [],
      blocks: [],
      transport: null,
      task: null,
      localPath: localInfo.localPath,
      updatedAt: "",
      publishCount: 0,
      hasLocalChanges: true,
      diffStats: localInfo.diffStats,
      cumulativeDiffAvailable: true,
      states,
    });
  }

  return result;
}

export function buildSummaryTransports(input: {
  readonly history: SapPublicationsHistoryResult | null;
  readonly workspace?: Workspace | null | undefined;
}): readonly SapPublishedTransportSummary[] {
  const byCode = new Map<string, SapPublishedTransportSummary>();
  for (const tr of input.history?.summary.transports ?? []) {
    const code = tr.transport.trim().toUpperCase();
    if (!code) continue;
    byCode.set(code, tr);
  }
  for (const rawTransport of input.workspace?.transports ?? []) {
    const code = rawTransport.trim().toUpperCase();
    if (!code || code === "$TMP" || byCode.has(code)) continue;
    byCode.set(code, {
      transport: code,
      tasks: [],
      objectCount: 0,
    });
  }
  return [...byCode.values()];
}

export function countConfirmedEntries(history: SapPublicationsHistoryResult | null): number {
  if (!history) return 0;
  return history.entries.filter(
    (entry) =>
      entry.status === "published" ||
      isPartialWriteEntry(entry) ||
      entry.status === "cancelled" ||
      entry.status === "error",
  ).length;
}

export function buildSummaryMarkdown(input: {
  readonly history: SapPublicationsHistoryResult | null;
  readonly workspace?: Workspace | null | undefined;
  readonly objects: readonly SapPublishedObjectSummary[];
  readonly transports: readonly SapPublishedTransportSummary[];
}): string {
  if (input.history?.summary.markdown?.trim()) {
    return input.history.summary.markdown;
  }
  if (input.objects.length === 0) return "";
  const system = input.history?.system || input.workspace?.profile.system || "SAP";
  const client = input.history?.client || input.workspace?.profile.client || "";
  const route = client ? `${system}/${client}` : system;
  const publishedCount = input.history?.summary.publishedCount ?? 0;
  const lines: string[] = [
    `## Сводка изменений SAP (${route})`,
    `- Объектов: ${input.objects.length}, публикаций: ${publishedCount}`,
  ];
  if (input.transports.length > 0) {
    lines.push(
      `- Запросы CTS: ${input.transports
        .map((tr) =>
          tr.tasks.length > 0 ? `${tr.transport} (${tr.tasks.join(", ")})` : tr.transport,
        )
        .join(", ")}`,
    );
  }
  lines.push("", "### Изменённые объекты");
  for (const obj of input.objects) {
    const status = obj.hasLocalChanges
      ? obj.publishCount > 0
        ? `опубликовано ×${obj.publishCount} + локальные правки`
        : "локальные правки"
      : obj.actionLabel || `опубликовано ×${obj.publishCount}`;
    lines.push(`- \`${obj.objectType} ${obj.objectName}\` - ${status}`);
  }
  return lines.join("\n");
}
