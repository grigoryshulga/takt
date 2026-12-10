import { objectTypeCode } from "../core/models";
import type { Baseline, Workspace } from "../core/models";
import type {
  SapLocalFileChange,
  SapLocalListResult,
  SapObjectChangeEntry,
  SapPackageNode,
} from "../core/sapRpcTypes";
import { localFileName, parseObjectKey } from "./worktreeHelpers";

export const LOCAL_UNBOUND_PACKAGE_ID = "__sap_ade_local_new__";
export const LOCAL_UNBOUND_PACKAGE_LABEL = "Новые / Без пакета";
export const NON_SAP_OBJECT_TYPE = "FILE";

export type UnifiedChangeKind = "added" | "modified" | "deleted";
export type UnifiedSyncStatus = "local" | "in_dev" | "dev_and_local";

export interface UnifiedDiffStats {
  readonly added: number;
  readonly deleted: number;
}

export interface UnifiedFileItem {
  readonly change: SapLocalFileChange;
  readonly bucket: "working" | "other" | "committed";
  readonly changeKind: UnifiedChangeKind | null;
  readonly syncStatus: UnifiedSyncStatus;
  readonly diffStats: UnifiedDiffStats | null;
  readonly transport: string | null;
  readonly uploadable: boolean;
}

export interface UnifiedObjectItem {
  readonly key: string;
  readonly rawKey: string;
  readonly type: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName: string;
  readonly inDev: boolean;
  readonly transport: string | null;
  readonly hasLocalChanges: boolean;
  readonly changeKind: UnifiedChangeKind | null;
  readonly syncStatus: UnifiedSyncStatus;
  readonly diffStats: UnifiedDiffStats | null;
  readonly files: readonly UnifiedFileItem[];
  readonly objectChange?: SapObjectChangeEntry | undefined;
  readonly isNonSapFile?: boolean | undefined;
}

export interface UnifiedPackageGroup {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly transport: string | null;
  readonly isSyntheticLocal: boolean;
  readonly objects: readonly UnifiedObjectItem[];
  readonly changedCount: number;
  readonly incomplete?: boolean | undefined;
}

export interface ChangeKindMeta {
  readonly label: string;
  readonly tone: "success" | "warning" | "error";
}

export interface SyncStatusMeta {
  readonly label: string;
  readonly tone: "info" | "success" | "warning";
}

export function changeKindMeta(kind: UnifiedChangeKind): ChangeKindMeta {
  switch (kind) {
    case "added":
      return { label: "Новый", tone: "success" };
    case "deleted":
      return { label: "Удалён", tone: "error" };
    case "modified":
      return { label: "Изменён", tone: "warning" };
  }
}

export function syncStatusMeta(status: UnifiedSyncStatus): SyncStatusMeta {
  switch (status) {
    case "in_dev":
      return { label: "В DEV", tone: "success" };
    case "dev_and_local":
      return { label: "В DEV + локально", tone: "warning" };
    case "local":
      return { label: "Локально", tone: "info" };
  }
}

export function canonicalObjectKey(type: string, name: string): string {
  const code = objectTypeCode(type);
  const normalizedName = name.trim().toUpperCase();
  return code ? `${code}:${normalizedName}` : normalizedName;
}

function decodeAbapFileName(raw: string): string {
  return raw.replaceAll("#", "/").toUpperCase();
}

const classFilePattern =
  /^([a-z0-9_#]+)\.clas(?:\.(?:locals_def|locals_imp|testclasses|macros))?\.abap$/;
const classXmlPattern = /^([a-z0-9_#]+)\.clas\.xml$/;
const intfFilePattern = /^([a-z0-9_#]+)\.intf\.(?:abap|xml)$/;
const funcFilePattern = /^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$/;
const fugrFilePattern = /^([a-z0-9_#]+)\.fugr(?:\.[^.]+)?\.(?:abap|xml)$/;
const progFilePattern = /^([a-z0-9_#]+)\.prog\.(?:abap|xml)$/;
const ddlsFilePattern = /^([a-z0-9_#]+)\.ddls\.(?:asddls|xml)$/;
const ddicXmlPattern =
  /^([a-z0-9_#]+)\.(tabl|enqu|dtel|doma|ttyp|shlp|msag|view|stru|devc|tran|para|enho|sxci|sfpf|sfpi|ssfo|suso|xslt|wapa|smim|tobj)\.xml$/;

export function inferSapObjectFromPath(
  path: string,
): { readonly type: string; readonly name: string } | null {
  const file = localFileName(path).toLowerCase();
  const classMatch = classFilePattern.exec(file) ?? classXmlPattern.exec(file);
  if (classMatch?.[1]) return { type: "CLAS", name: decodeAbapFileName(classMatch[1]) };

  const intfMatch = intfFilePattern.exec(file);
  if (intfMatch?.[1]) return { type: "INTF", name: decodeAbapFileName(intfMatch[1]) };

  const funcMatch = funcFilePattern.exec(file);
  if (funcMatch?.[1]) return { type: "FUNC", name: decodeAbapFileName(funcMatch[1]) };

  const fugrMatch = fugrFilePattern.exec(file);
  if (fugrMatch?.[1]) return { type: "FUGR", name: decodeAbapFileName(fugrMatch[1]) };

  const progMatch = progFilePattern.exec(file);
  if (progMatch?.[1]) return { type: "PROG", name: decodeAbapFileName(progMatch[1]) };

  const ddlsMatch = ddlsFilePattern.exec(file);
  if (ddlsMatch?.[1]) return { type: "DDLS", name: decodeAbapFileName(ddlsMatch[1]) };

  const ddicMatch = ddicXmlPattern.exec(file);
  if (ddicMatch?.[1] && ddicMatch[2]) {
    return { type: ddicMatch[2].toUpperCase(), name: decodeAbapFileName(ddicMatch[1]) };
  }

  return null;
}

function normalizeTransport(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "-" || trimmed === "$TMP") return null;
  return trimmed;
}

interface RawPackageObject {
  readonly type: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly transport: string | null;
  readonly packageName: string;
}

interface RawPackageAccumulator {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly transport: string | null;
  readonly incomplete?: boolean | undefined;
  readonly objects: RawPackageObject[];
}

function collectPackageLeaves(
  nodes: readonly SapPackageNode[],
  inheritedPackage: string | undefined,
  inheritedTransport: string | null,
  acc: Map<string, RawPackageAccumulator>,
): void {
  for (const node of nodes) {
    const children = node.children ?? [];
    const code = objectTypeCode(node.type);
    const nodeTransport = normalizeTransport(node.transport) ?? inheritedTransport;

    if (children.length > 0 || code === "DEVC") {
      const pkgName = node.name || "Без пакета";
      const hasOnlySubPackages =
        children.length > 0 &&
        children.every(
          (child) => (child.children?.length ?? 0) > 0 || objectTypeCode(child.type) === "DEVC",
        );
      if (!hasOnlySubPackages && !acc.has(pkgName)) {
        acc.set(pkgName, {
          id: pkgName,
          name: pkgName,
          ...(node.description ? { description: node.description } : {}),
          transport: nodeTransport,
          ...(node.incomplete !== undefined ? { incomplete: node.incomplete } : {}),
          objects: [],
        });
      }
      if (children.length > 0) {
        collectPackageLeaves(children, pkgName, nodeTransport, acc);
      }
      continue;
    }

    if (!code) continue;
    const pkgName = inheritedPackage ?? "Без пакета";
    let bucket = acc.get(pkgName);
    if (!bucket) {
      bucket = {
        id: pkgName,
        name: pkgName,
        transport: nodeTransport,
        objects: [],
      };
      acc.set(pkgName, bucket);
    }
    bucket.objects.push({
      type: node.type,
      code,
      name: node.name,
      ...(node.description ? { description: node.description } : {}),
      transport: nodeTransport,
      packageName: pkgName,
    });
  }
}

interface TaggedLocalFile {
  readonly change: SapLocalFileChange;
  readonly bucket: "working" | "other" | "committed";
}

function collectTaggedLocalFiles(
  localList: SapLocalListResult | null | undefined,
): TaggedLocalFile[] {
  if (!localList) return [];
  const seen = new Set<string>();
  const result: TaggedLocalFile[] = [];
  const push = (
    items: readonly SapLocalFileChange[] | undefined,
    bucket: TaggedLocalFile["bucket"],
  ) => {
    if (!Array.isArray(items)) return;
    for (const change of items) {
      if (!change?.path || seen.has(change.path)) continue;
      seen.add(change.path);
      result.push({ change, bucket });
    }
  };
  push(localList.files, "working");
  push(localList.other?.files, "other");
  push(localList.committed?.files, "committed");
  return result;
}

function toUnifiedFileItem(
  tagged: TaggedLocalFile,
  parentInDev: boolean,
  parentTransport: string | null,
): UnifiedFileItem {
  const { change, bucket } = tagged;
  const isCommittedFile = bucket === "committed" || change.publication === "published";
  const isActiveLocal = !isCommittedFile && change.status !== "unchanged";

  let changeKind: UnifiedChangeKind | null = null;
  if (isActiveLocal) {
    if (change.status === "added") changeKind = "added";
    else if (change.status === "deleted") changeKind = "deleted";
    else changeKind = "modified";
  }

  const hasNumericStats = change.added !== null || change.deleted !== null;
  const added = change.added ?? 0;
  const deleted = change.deleted ?? 0;
  const diffStats: UnifiedDiffStats | null =
    hasNumericStats && (isActiveLocal || added > 0 || deleted > 0) ? { added, deleted } : null;

  const baseTransport = normalizeTransport(change.baseTransport);
  const fileInDev =
    isCommittedFile ||
    change.publication === "edited" ||
    Boolean(baseTransport) ||
    (parentInDev && change.status !== "added");

  const syncStatus: UnifiedSyncStatus = isCommittedFile
    ? "in_dev"
    : fileInDev
      ? "dev_and_local"
      : "local";

  const transport = baseTransport ?? (fileInDev ? parentTransport : null);
  const uploadable = bucket === "working" && change.canPrepare;

  return {
    change,
    bucket,
    changeKind,
    syncStatus,
    diffStats,
    transport,
    uploadable,
  };
}

function sumDiffStats(files: readonly UnifiedFileItem[]): UnifiedDiffStats | null {
  let added = 0;
  let deleted = 0;
  let hasAny = false;
  for (const file of files) {
    if (file.changeKind === null || file.diffStats === null) continue;
    added += file.diffStats.added;
    deleted += file.diffStats.deleted;
    hasAny = true;
  }
  return hasAny ? { added, deleted } : null;
}

function resolveObjectChangeKind(
  inDev: boolean,
  hasLocalChanges: boolean,
  files: readonly UnifiedFileItem[],
  objectChange: SapObjectChangeEntry | undefined,
): UnifiedChangeKind | null {
  if (!hasLocalChanges) return null;
  const activeKinds = files
    .map((file) => file.changeKind)
    .filter((kind): kind is UnifiedChangeKind => kind !== null);
  if (activeKinds.length > 0) {
    if (!inDev && activeKinds.every((kind) => kind === "added")) return "added";
    if (activeKinds.every((kind) => kind === "deleted")) return "deleted";
    if (activeKinds.length === 1) return activeKinds[0] ?? "modified";
    return "modified";
  }
  if (objectChange) return objectChange.kind;
  return "modified";
}

export interface BuildUnifiedTreeInput {
  readonly packages: readonly SapPackageNode[] | null;
  readonly packageTransport?: Readonly<Record<string, string | null>> | undefined;
  readonly objectChanges: Readonly<Record<string, SapObjectChangeEntry>>;
  readonly localList?: SapLocalListResult | null | undefined;
  readonly baselines?: Workspace["baselines"] | undefined;
}

export function buildUnifiedObjectTree(input: BuildUnifiedTreeInput): UnifiedPackageGroup[] {
  const pkgMap = new Map<string, RawPackageAccumulator>();
  if (input.packages) {
    for (const root of input.packages) {
      const transport = normalizeTransport(input.packageTransport?.[root.name] ?? root.transport);
      collectPackageLeaves([root], undefined, transport, pkgMap);
    }
  }

  const objectChangesByKey = new Map<string, SapObjectChangeEntry>();
  for (const [rawKey, entry] of Object.entries(input.objectChanges)) {
    const parsed = parseObjectKey(rawKey);
    const key = parsed ? canonicalObjectKey(parsed.type, parsed.name) : rawKey.toUpperCase();
    const prev = objectChangesByKey.get(key);
    if (!prev || (prev.state !== "uncommitted" && entry.state === "uncommitted")) {
      objectChangesByKey.set(key, entry);
    }
  }

  const baselinesByKey = new Map<string, Baseline>();
  for (const [rawKey, baseline] of Object.entries(input.baselines ?? {})) {
    const parsed = parseObjectKey(rawKey);
    const key = parsed ? canonicalObjectKey(parsed.type, parsed.name) : rawKey.toUpperCase();
    if (!baselinesByKey.has(key)) baselinesByKey.set(key, baseline);
  }

  const knownDevKeys = new Map<string, RawPackageObject>();
  for (const pkg of pkgMap.values()) {
    for (const obj of pkg.objects) {
      const key = canonicalObjectKey(obj.code, obj.name);
      if (!knownDevKeys.has(key)) knownDevKeys.set(key, obj);
    }
  }

  const filesByKey = new Map<string, TaggedLocalFile[]>();
  const syntheticObjects = new Map<
    string,
    {
      readonly key: string;
      readonly rawKey: string;
      readonly type: string;
      readonly code: string;
      readonly name: string;
      readonly isNonSapFile: boolean;
    }
  >();

  const attachFile = (
    key: string,
    tagged: TaggedLocalFile,
    fallbackMeta: {
      readonly rawKey: string;
      readonly type: string;
      readonly code: string;
      readonly name: string;
      readonly isNonSapFile: boolean;
    },
  ) => {
    const bucket = filesByKey.get(key);
    if (bucket) bucket.push(tagged);
    else filesByKey.set(key, [tagged]);
    if (!knownDevKeys.has(key) && !syntheticObjects.has(key)) {
      syntheticObjects.set(key, { key, ...fallbackMeta });
    }
  };

  for (const tagged of collectTaggedLocalFiles(input.localList)) {
    const parsed = parseObjectKey(tagged.change.object);
    if (parsed) {
      const code = objectTypeCode(parsed.type);
      const name = parsed.name.trim().toUpperCase();
      let key = canonicalObjectKey(code, name);
      if (code === "PROG" && !knownDevKeys.has(key) && knownDevKeys.has(`INCL:${name}`)) {
        key = `INCL:${name}`;
      }
      attachFile(key, tagged, {
        rawKey: tagged.change.object ?? `${code}:${name}`,
        type: code,
        code,
        name,
        isNonSapFile: false,
      });
      continue;
    }

    const inferred = inferSapObjectFromPath(tagged.change.path);
    if (inferred) {
      const code = objectTypeCode(inferred.type);
      let key = canonicalObjectKey(code, inferred.name);
      let resolvedCode = code;
      if (code === "PROG" && !knownDevKeys.has(key) && knownDevKeys.has(`INCL:${inferred.name}`)) {
        key = `INCL:${inferred.name}`;
        resolvedCode = "INCL";
      }
      attachFile(key, tagged, {
        rawKey: `${resolvedCode}:${inferred.name}`,
        type: resolvedCode,
        code: resolvedCode,
        name: inferred.name,
        isNonSapFile: false,
      });
      continue;
    }

    const fileKey = `${NON_SAP_OBJECT_TYPE}:${tagged.change.path}`;
    attachFile(fileKey, tagged, {
      rawKey: fileKey,
      type: NON_SAP_OBJECT_TYPE,
      code: NON_SAP_OBJECT_TYPE,
      name: localFileName(tagged.change.path),
      isNonSapFile: true,
    });
  }

  // Also include uncommitted objectChanges that aren't yet in SAP packages or localList.
  for (const [rawKey, entry] of Object.entries(input.objectChanges)) {
    if (entry.state !== "uncommitted") continue;
    const parsed = parseObjectKey(rawKey);
    if (!parsed) continue;
    const code = objectTypeCode(parsed.type);
    const name = parsed.name.trim().toUpperCase();
    const key = canonicalObjectKey(code, name);
    if (!knownDevKeys.has(key) && !syntheticObjects.has(key)) {
      syntheticObjects.set(key, {
        key,
        rawKey,
        type: code,
        code,
        name,
        isNonSapFile: false,
      });
    }
  }

  const buildObjectItem = (params: {
    readonly key: string;
    readonly rawKey: string;
    readonly type: string;
    readonly code: string;
    readonly name: string;
    readonly description?: string | undefined;
    readonly packageName: string;
    readonly fromPackageTree: boolean;
    readonly nodeTransport: string | null;
    readonly isNonSapFile: boolean;
  }): UnifiedObjectItem => {
    const objectChange = objectChangesByKey.get(params.key);
    const baseline = baselinesByKey.get(params.key);
    const taggedFiles = filesByKey.get(params.key) ?? [];
    const baselineTransport = normalizeTransport(baseline?.transport);
    const fileTransport =
      taggedFiles
        .map((entry) => normalizeTransport(entry.change.baseTransport))
        .find((value): value is string => value !== null) ?? null;
    const transport = params.nodeTransport ?? baselineTransport ?? fileTransport;

    const preliminaryInDev =
      params.fromPackageTree ||
      Boolean(baselineTransport) ||
      Boolean(fileTransport) ||
      objectChange?.state === "committed" ||
      taggedFiles.some(
        (entry) =>
          entry.bucket === "committed" ||
          entry.change.publication === "published" ||
          entry.change.publication === "edited",
      );

    const files = taggedFiles.map((tagged) =>
      toUnifiedFileItem(tagged, preliminaryInDev, transport),
    );
    const inDev =
      preliminaryInDev ||
      files.some((file) => file.syncStatus === "in_dev" || file.syncStatus === "dev_and_local");
    const hasLocalChanges =
      files.some((file) => file.syncStatus === "local" || file.syncStatus === "dev_and_local") ||
      objectChange?.state === "uncommitted";

    const syncStatus: UnifiedSyncStatus =
      inDev && hasLocalChanges ? "dev_and_local" : inDev ? "in_dev" : "local";
    const changeKind = resolveObjectChangeKind(inDev, hasLocalChanges, files, objectChange);
    const diffStats = sumDiffStats(files);

    return {
      key: params.key,
      rawKey: params.rawKey,
      type: params.type,
      code: params.code,
      name: params.name,
      ...(params.description ? { description: params.description } : {}),
      packageName: params.packageName,
      inDev,
      transport,
      hasLocalChanges,
      changeKind,
      syncStatus,
      diffStats,
      files,
      ...(objectChange ? { objectChange } : {}),
      ...(params.isNonSapFile ? { isNonSapFile: true } : {}),
    };
  };

  const sortObjects = (objects: readonly UnifiedObjectItem[]): UnifiedObjectItem[] =>
    [...objects].sort((left, right) => {
      if (left.hasLocalChanges !== right.hasLocalChanges) {
        return left.hasLocalChanges ? -1 : 1;
      }
      if (Boolean(left.isNonSapFile) !== Boolean(right.isNonSapFile)) {
        return left.isNonSapFile ? 1 : -1;
      }
      return left.name.localeCompare(right.name);
    });

  const groups: UnifiedPackageGroup[] = [];

  if (syntheticObjects.size > 0) {
    const items = sortObjects(
      [...syntheticObjects.values()].map((entry) =>
        buildObjectItem({
          key: entry.key,
          rawKey: entry.rawKey,
          type: entry.type,
          code: entry.code,
          name: entry.name,
          packageName: LOCAL_UNBOUND_PACKAGE_LABEL,
          fromPackageTree: false,
          nodeTransport: null,
          isNonSapFile: entry.isNonSapFile,
        }),
      ),
    );
    groups.push({
      id: LOCAL_UNBOUND_PACKAGE_ID,
      name: LOCAL_UNBOUND_PACKAGE_LABEL,
      transport: null,
      isSyntheticLocal: true,
      objects: items,
      changedCount: items.filter((item) => item.hasLocalChanges).length,
    });
  }

  for (const pkg of pkgMap.values()) {
    const seenInPkg = new Set<string>();
    const items: UnifiedObjectItem[] = [];
    for (const obj of pkg.objects) {
      const key = canonicalObjectKey(obj.code, obj.name);
      if (seenInPkg.has(key)) continue;
      seenInPkg.add(key);
      items.push(
        buildObjectItem({
          key,
          rawKey: `${obj.type}:${obj.name}`,
          type: obj.type,
          code: obj.code,
          name: obj.name,
          description: obj.description,
          packageName: pkg.name,
          fromPackageTree: true,
          nodeTransport: obj.transport,
          isNonSapFile: false,
        }),
      );
    }
    const sorted = sortObjects(items);
    groups.push({
      id: pkg.id,
      name: pkg.name,
      ...(pkg.description ? { description: pkg.description } : {}),
      transport: pkg.transport,
      isSyntheticLocal: false,
      objects: sorted,
      changedCount: sorted.filter((item) => item.hasLocalChanges).length,
      ...(pkg.incomplete !== undefined ? { incomplete: pkg.incomplete } : {}),
    });
  }

  return groups.sort((left, right) => {
    const leftActive = left.changedCount > 0;
    const rightActive = right.changedCount > 0;
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    if (left.isSyntheticLocal !== right.isSyntheticLocal) {
      return left.isSyntheticLocal ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
}

function objectMatchesQuery(
  item: UnifiedObjectItem,
  packageName: string,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  const hay = [
    item.type,
    item.code,
    item.name,
    item.key,
    item.rawKey,
    item.description ?? "",
    packageName,
    item.transport ?? "",
    ...item.files.map((file) => file.change.path),
  ]
    .join(" ")
    .toLocaleUpperCase();
  return hay.includes(normalizedQuery);
}

export function filterUnifiedObjectTree(
  groups: readonly UnifiedPackageGroup[],
  opts: {
    readonly query: string;
    readonly onlyChanged: boolean;
  },
): UnifiedPackageGroup[] {
  const normalizedQuery = opts.query.trim().toLocaleUpperCase();
  const result: UnifiedPackageGroup[] = [];
  for (const group of groups) {
    const packageMatches =
      Boolean(normalizedQuery) &&
      `${group.name} ${group.description ?? ""} ${group.transport ?? ""}`
        .toLocaleUpperCase()
        .includes(normalizedQuery);

    const visibleObjects = group.objects.filter((item) => {
      if (opts.onlyChanged && !item.hasLocalChanges) return false;
      if (!normalizedQuery || packageMatches) return true;
      return objectMatchesQuery(item, group.name, normalizedQuery);
    });

    if (visibleObjects.length > 0) {
      result.push({
        ...group,
        objects: visibleObjects,
        changedCount: visibleObjects.filter((item) => item.hasLocalChanges).length,
      });
    }
  }
  return result;
}

export function countUnifiedObjects(groups: readonly UnifiedPackageGroup[]): {
  readonly totalObjects: number;
  readonly changedObjects: number;
  readonly preparableFiles: readonly SapLocalFileChange[];
} {
  let totalObjects = 0;
  let changedObjects = 0;
  const preparableFiles: SapLocalFileChange[] = [];
  const seenPaths = new Set<string>();
  for (const group of groups) {
    totalObjects += group.objects.length;
    for (const item of group.objects) {
      if (item.hasLocalChanges) changedObjects += 1;
      for (const file of item.files) {
        if (file.uploadable && !seenPaths.has(file.change.path)) {
          seenPaths.add(file.change.path);
          preparableFiles.push(file.change);
        }
      }
    }
  }
  return { totalObjects, changedObjects, preparableFiles };
}

export interface ObjectsTreeExpansionState {
  readonly expandedPackages: ReadonlySet<string>;
  readonly collapsedPackages: ReadonlySet<string>;
  readonly expandedObjects: ReadonlySet<string>;
  readonly collapsedObjects: ReadonlySet<string>;
}

export function createEmptyObjectsTreeExpansion(): ObjectsTreeExpansionState {
  return {
    expandedPackages: new Set(),
    collapsedPackages: new Set(),
    expandedObjects: new Set(),
    collapsedObjects: new Set(),
  };
}

export function isPackageGroupOpen(
  group: UnifiedPackageGroup,
  state: ObjectsTreeExpansionState,
  opts: { readonly query: string; readonly onlyChanged: boolean },
): boolean {
  if (opts.query.length > 0 || opts.onlyChanged) {
    return !state.collapsedPackages.has(group.id);
  }
  if (group.changedCount > 0 || group.isSyntheticLocal) {
    return !state.collapsedPackages.has(group.id);
  }
  return state.expandedPackages.has(group.id);
}

export function isObjectFilesExpanded(
  item: UnifiedObjectItem,
  state: ObjectsTreeExpansionState,
  opts: { readonly onlyChanged: boolean },
): boolean {
  if (opts.onlyChanged && item.files.length > 0) {
    return !state.collapsedObjects.has(item.key);
  }
  return state.expandedObjects.has(item.key);
}

export function togglePackageGroupExpansion(
  state: ObjectsTreeExpansionState,
  group: UnifiedPackageGroup,
  opts: { readonly query: string; readonly onlyChanged: boolean },
): ObjectsTreeExpansionState {
  const currentlyOpen = isPackageGroupOpen(group, state, opts);
  const expandedPackages = new Set(state.expandedPackages);
  const collapsedPackages = new Set(state.collapsedPackages);
  if (currentlyOpen) {
    expandedPackages.delete(group.id);
    collapsedPackages.add(group.id);
  } else {
    collapsedPackages.delete(group.id);
    expandedPackages.add(group.id);
  }
  return {
    ...state,
    expandedPackages,
    collapsedPackages,
  };
}

export function toggleObjectFilesExpansion(
  state: ObjectsTreeExpansionState,
  key: string,
  item: UnifiedObjectItem | undefined,
  opts: { readonly onlyChanged: boolean },
): ObjectsTreeExpansionState {
  const currentlyOpen = item
    ? isObjectFilesExpanded(item, state, opts)
    : state.expandedObjects.has(key);
  const expandedObjects = new Set(state.expandedObjects);
  const collapsedObjects = new Set(state.collapsedObjects);
  if (currentlyOpen) {
    expandedObjects.delete(key);
    collapsedObjects.add(key);
  } else {
    collapsedObjects.delete(key);
    expandedObjects.add(key);
  }
  return {
    ...state,
    expandedObjects,
    collapsedObjects,
  };
}

export function collapseAllObjectsTree(
  groups: readonly UnifiedPackageGroup[],
): ObjectsTreeExpansionState {
  const collapsedPackages = new Set<string>();
  const collapsedObjects = new Set<string>();
  for (const group of groups) {
    collapsedPackages.add(group.id);
    for (const item of group.objects) {
      if (item.files.length > 0) {
        collapsedObjects.add(item.key);
      }
    }
  }
  return {
    expandedPackages: new Set(),
    collapsedPackages,
    expandedObjects: new Set(),
    collapsedObjects,
  };
}

export function expandAllObjectsTree(
  state: ObjectsTreeExpansionState,
  visibleGroups: readonly UnifiedPackageGroup[],
): ObjectsTreeExpansionState {
  const expandedPackages = new Set(state.expandedPackages);
  const collapsedPackages = new Set(state.collapsedPackages);
  const expandedObjects = new Set(state.expandedObjects);
  const collapsedObjects = new Set(state.collapsedObjects);
  for (const group of visibleGroups) {
    expandedPackages.add(group.id);
    collapsedPackages.delete(group.id);
    for (const item of group.objects) {
      if (item.files.length > 0) {
        expandedObjects.add(item.key);
        collapsedObjects.delete(item.key);
      }
    }
  }
  return {
    expandedPackages,
    collapsedPackages,
    expandedObjects,
    collapsedObjects,
  };
}
