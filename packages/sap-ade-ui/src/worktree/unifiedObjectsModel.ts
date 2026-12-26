import { objectTypeCode } from "../core/models";
import type { Baseline, Workspace } from "../core/models";
import type { SapObjectChangeEntry, SapPackageNode } from "../core/sapRpcTypes";
import { localFileName, parseObjectKey } from "./worktreeHelpers";

export type UnifiedChangeKind = "added" | "modified" | "deleted";
export type UnifiedSyncStatus = "local" | "in_dev" | "dev_and_local";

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
  readonly objectChange?: SapObjectChangeEntry | undefined;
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

const CHANGE_META = {
  added: { label: "Новый", tone: "success" },
  deleted: { label: "Удалён", tone: "error" },
  modified: { label: "Изменён", tone: "warning" },
} as const;
export const changeKindMeta = (kind: UnifiedChangeKind) => CHANGE_META[kind];

const canonicalKey = (type: string, name: string): string => {
  const code = objectTypeCode(type);
  const n = name.trim().toUpperCase();
  return code ? `${code}:${n}` : n;
};
const normTr = (v?: string | null): string | null => {
  const t = v?.trim();
  return !t || t === "-" || t === "$TMP" ? null : t;
};

const FILE_PATTERNS: readonly [RegExp, string | null][] = [
  [
    /^([a-z0-9_#]+)\.clas(?:\.(?:locals_def|locals_imp|testclasses|macros))?\.(?:abap|xml)$/,
    "CLAS",
  ],
  [/^([a-z0-9_#]+)\.intf\.(?:abap|xml)$/, "INTF"],
  [/^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$/, "FUNC"],
  [/^([a-z0-9_#]+)\.fugr(?:\.[^.]+)?\.(?:abap|xml)$/, "FUGR"],
  [/^([a-z0-9_#]+)\.prog\.(?:abap|xml)$/, "PROG"],
  [/^([a-z0-9_#]+)\.ddls\.(?:asddls|xml)$/, "DDLS"],
  [
    /^([a-z0-9_#]+)\.(tabl|enqu|dtel|doma|ttyp|shlp|msag|view|stru|devc|tran|para|enho|sxci|sfpf|sfpi|ssfo|suso|xslt|wapa|smim|tobj)\.xml$/,
    null,
  ],
];

export function inferSapObjectFromPath(path: string) {
  const file = localFileName(path).toLowerCase();
  for (const [re, fixed] of FILE_PATTERNS) {
    const m = re.exec(file);
    const type = m?.[1] ? (fixed ?? m[2]?.toUpperCase()) : undefined;
    if (m?.[1] && type) return { type, name: m[1].replaceAll("#", "/").toUpperCase() };
  }
  return null;
}

export function buildUnifiedObjectTree(input: {
  readonly packages: readonly SapPackageNode[] | null;
  readonly packageTransport?: Readonly<Record<string, string | null>> | undefined;
  readonly objectChanges: Readonly<Record<string, SapObjectChangeEntry>>;
  readonly baselines?: Workspace["baselines"] | undefined;
}): UnifiedPackageGroup[] {
  type PkgAcc = {
    id: string;
    name: string;
    description?: string;
    transport: string | null;
    incomplete?: boolean;
    objects: {
      type: string;
      code: string;
      name: string;
      description?: string;
      transport: string | null;
    }[];
  };
  const pkgMap = new Map<string, PkgAcc>();
  const collect = (
    nodes: readonly SapPackageNode[],
    inhPkg: string | undefined,
    inhTr: string | null,
  ) => {
    for (const node of nodes) {
      const kids = node.children ?? [];
      const code = objectTypeCode(node.type);
      const tr = normTr(node.transport) ?? inhTr;
      if (kids.length || code === "DEVC") {
        const pkg = node.name || "Без пакета";
        const onlySubs =
          kids.length > 0 &&
          kids.every((c) => (c.children?.length ?? 0) > 0 || objectTypeCode(c.type) === "DEVC");
        if (!onlySubs && !pkgMap.has(pkg))
          pkgMap.set(pkg, {
            id: pkg,
            name: pkg,
            ...(node.description ? { description: node.description } : {}),
            transport: tr,
            ...(node.incomplete !== undefined ? { incomplete: node.incomplete } : {}),
            objects: [],
          });
        if (kids.length) collect(kids, pkg, tr);
      } else if (code) {
        const pkg = inhPkg ?? "Без пакета";
        const b =
          pkgMap.get(pkg) ??
          pkgMap.set(pkg, { id: pkg, name: pkg, transport: tr, objects: [] }).get(pkg)!;
        b.objects.push({
          type: node.type,
          code,
          name: node.name,
          ...(node.description ? { description: node.description } : {}),
          transport: tr,
        });
      }
    }
  };
  for (const r of input.packages ?? [])
    collect([r], undefined, normTr(input.packageTransport?.[r.name] ?? r.transport));

  const keyFor = (raw: string) => {
    const p = parseObjectKey(raw);
    return p ? canonicalKey(p.type, p.name) : raw.toUpperCase();
  };
  const changes = new Map<string, SapObjectChangeEntry>();
  for (const [raw, e] of Object.entries(input.objectChanges)) {
    const k = keyFor(raw);
    if (!changes.has(k) || (changes.get(k)!.state !== "uncommitted" && e.state === "uncommitted"))
      changes.set(k, e);
  }
  const baselines = new Map<string, Baseline>();
  for (const [raw, b] of Object.entries(input.baselines ?? {})) {
    const k = keyFor(raw);
    if (!baselines.has(k)) baselines.set(k, b);
  }
  const knownDev = new Set(
    [...pkgMap.values()].flatMap((p) => p.objects.map((o) => canonicalKey(o.code, o.name))),
  );

  const makeItem = (
    key: string,
    rawKey: string,
    type: string,
    code: string,
    name: string,
    packageName: string,
    fromPkg: boolean,
    nodeTr: string | null,
    description?: string,
  ): UnifiedObjectItem => {
    const objectChange = changes.get(key);
    const bTr = normTr(baselines.get(key)?.transport);
    const inDev = fromPkg || Boolean(bTr) || objectChange?.state === "committed";
    const hasLocalChanges = objectChange?.state === "uncommitted";
    return {
      key,
      rawKey,
      type,
      code,
      name,
      ...(description ? { description } : {}),
      packageName,
      inDev,
      transport: nodeTr ?? bTr,
      hasLocalChanges,
      changeKind: hasLocalChanges ? (objectChange?.kind ?? "modified") : null,
      syncStatus: inDev && hasLocalChanges ? "dev_and_local" : inDev ? "in_dev" : "local",
      ...(objectChange ? { objectChange } : {}),
    };
  };
  const sortObjs = (objs: UnifiedObjectItem[]) =>
    objs.sort(
      (a, b) =>
        Number(b.hasLocalChanges) - Number(a.hasLocalChanges) || a.name.localeCompare(b.name),
    );

  const groups: UnifiedPackageGroup[] = [];
  const seenSynth = new Set<string>();
  const synth: UnifiedObjectItem[] = [];
  for (const [rawKey, entry] of Object.entries(input.objectChanges)) {
    if (entry.state !== "uncommitted") continue;
    const p = parseObjectKey(rawKey);
    if (!p) continue;
    const [code, name] = [objectTypeCode(p.type), p.name.trim().toUpperCase()];
    const k = canonicalKey(code, name);
    if (!knownDev.has(k) && !seenSynth.has(k)) {
      seenSynth.add(k);
      synth.push(makeItem(k, rawKey, code, code, name, "Новые / Без пакета", false, null));
    }
  }
  if (synth.length)
    groups.push({
      id: "__sap_ade_local_new__",
      name: "Новые / Без пакета",
      transport: null,
      isSyntheticLocal: true,
      objects: sortObjs(synth),
      changedCount: synth.filter((i) => i.hasLocalChanges).length,
    });

  for (const pkg of pkgMap.values()) {
    const seen = new Set<string>();
    const items = pkg.objects.flatMap((o) => {
      const k = canonicalKey(o.code, o.name);
      if (seen.has(k)) return [];
      seen.add(k);
      return [
        makeItem(
          k,
          `${o.type}:${o.name}`,
          o.type,
          o.code,
          o.name,
          pkg.name,
          true,
          o.transport,
          o.description,
        ),
      ];
    });
    groups.push({
      id: pkg.id,
      name: pkg.name,
      ...(pkg.description ? { description: pkg.description } : {}),
      transport: pkg.transport,
      isSyntheticLocal: false,
      objects: sortObjs(items),
      changedCount: items.filter((i) => i.hasLocalChanges).length,
      ...(pkg.incomplete !== undefined ? { incomplete: pkg.incomplete } : {}),
    });
  }
  return groups.sort(
    (a, b) =>
      Number(b.changedCount > 0) - Number(a.changedCount > 0) ||
      Number(b.isSyntheticLocal) - Number(a.isSyntheticLocal) ||
      a.name.localeCompare(b.name),
  );
}

export function filterUnifiedObjectTree(
  groups: readonly UnifiedPackageGroup[],
  opts: { readonly query: string; readonly onlyChanged: boolean },
): UnifiedPackageGroup[] {
  const q = opts.query.trim().toLocaleUpperCase();
  return groups.flatMap((g) => {
    const pkgHit =
      Boolean(q) &&
      `${g.name} ${g.description ?? ""} ${g.transport ?? ""}`.toLocaleUpperCase().includes(q);
    const objects = g.objects.filter(
      (i) =>
        (!opts.onlyChanged || i.hasLocalChanges) &&
        (!q ||
          pkgHit ||
          `${i.type} ${i.code} ${i.name} ${i.key} ${i.description ?? ""} ${g.name} ${i.transport ?? ""}`
            .toLocaleUpperCase()
            .includes(q)),
    );
    return objects.length
      ? [{ ...g, objects, changedCount: objects.filter((i) => i.hasLocalChanges).length }]
      : [];
  });
}

export const countUnifiedObjects = (groups: readonly UnifiedPackageGroup[]) => ({
  totalObjects: groups.reduce((s, g) => s + g.objects.length, 0),
  changedObjects: groups.reduce((s, g) => s + g.changedCount, 0),
});

export interface ObjectsTreeExpansionState {
  readonly expandedPackages: ReadonlySet<string>;
  readonly collapsedPackages: ReadonlySet<string>;
}
export const createEmptyObjectsTreeExpansion = (): ObjectsTreeExpansionState => ({
  expandedPackages: new Set(),
  collapsedPackages: new Set(),
});
export const isPackageGroupOpen = (
  group: UnifiedPackageGroup,
  state: ObjectsTreeExpansionState,
  opts: { readonly query: string; readonly onlyChanged: boolean },
): boolean =>
  opts.query.length > 0 || opts.onlyChanged || group.changedCount > 0 || group.isSyntheticLocal
    ? !state.collapsedPackages.has(group.id)
    : state.expandedPackages.has(group.id);
export function togglePackageGroupExpansion(
  state: ObjectsTreeExpansionState,
  group: UnifiedPackageGroup,
  opts: { readonly query: string; readonly onlyChanged: boolean },
): ObjectsTreeExpansionState {
  const expandedPackages = new Set(state.expandedPackages);
  const collapsedPackages = new Set(state.collapsedPackages);
  if (isPackageGroupOpen(group, state, opts)) {
    expandedPackages.delete(group.id);
    collapsedPackages.add(group.id);
  } else {
    collapsedPackages.delete(group.id);
    expandedPackages.add(group.id);
  }
  return { expandedPackages, collapsedPackages };
}
