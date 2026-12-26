import {
  objectTypeCode,
  type Collision,
  type DiffSnapshotPayload,
  type Plan,
  type TargetProfile,
  type WhereUsedResult,
} from "../core/models";
import { SapRpcError } from "../core/sapApiClient";
import type {
  SapObjectChangeEntry,
  SapPackageGroup,
  SapPackageNode,
  SapTransportObject,
  SapWhereUsedResult,
  SapWorkspacePackagesResult,
} from "../core/sapRpcTypes";

export const objectKeyOf = (type: string, name: string): string => `${type}:${name}`;

export function parseObjectKey(
  key: string | null | undefined,
): { readonly type: string; readonly name: string } | null {
  if (!key) return null;
  const idx = key.indexOf(":");
  if (idx <= 0 || idx === key.length - 1) return null;
  return { type: key.slice(0, idx), name: key.slice(idx + 1) };
}

export function errorText(error: unknown, fallback = "Операция не выполнена."): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

export function localFileName(path: string): string {
  const parts = path.replaceAll("\\", "/").split("/");
  return parts[parts.length - 1] ?? path;
}

export function isUncertainFailure(error: unknown): boolean {
  if (!(error instanceof SapRpcError)) return false;
  return error.code === "uncertain" || error.code === "timeout" || error.httpStatus === 504;
}

export function formatUncertainFailureMessage(error: unknown): string {
  return errorText(error, "Итог операции неизвестен. Проверьте состояние в SAP и CTS.");
}

export function collisionEntries(
  collisions: readonly Collision[],
  type: string,
  name: string,
): Collision[] {
  const code = objectTypeCode(type);
  const upper = name.toUpperCase();
  return collisions.filter(
    (c) => objectTypeCode(c.objectType) === code && c.objectName.toUpperCase() === upper,
  );
}

export function payloadFromRawText(
  rawText: string,
  title: string,
  target?: { readonly type: string; readonly name: string },
): DiffSnapshotPayload {
  return { version: 1, title, ...(target ? { target } : {}), files: [], warnings: [], rawText };
}

export interface ChangeGlyph {
  readonly code: "M" | "A" | "D";
  readonly label: string;
}

export function objectChangeGlyph(change: SapObjectChangeEntry | undefined): ChangeGlyph | null {
  if (!change) return null;
  if (change.kind === "added") return { code: "A", label: "Добавлен" };
  if (change.kind === "deleted") return { code: "D", label: "Удалён" };
  return { code: "M", label: "Изменён" };
}

export interface PackageObject {
  readonly name: string;
  readonly type: string;
  readonly packageName?: string | undefined;
  readonly transport?: string | undefined;
}

export interface PackageLike {
  readonly name: string;
  readonly type: string;
  readonly children?: readonly PackageLike[] | undefined;
}

export function buildPackageTreeFromWorkspacePackages(
  result: SapWorkspacePackagesResult,
  objectsByGroup: ReadonlyMap<string, readonly SapTransportObject[]>,
  childGroupsByParent?: ReadonlyMap<string, readonly SapPackageGroup[]>,
): SapPackageNode[] {
  const buildNodes = (
    groups: readonly SapPackageGroup[],
    ancestors: ReadonlySet<string>,
  ): SapPackageNode[] =>
    groups.map((group) => {
      const groupKey = group.name ?? "";
      const label = group.name ?? "Без пакета";
      const items = objectsByGroup.get(groupKey) ?? [];
      const objectChildren: SapPackageNode[] = items.map((item) => ({
        name: item.name,
        type: item.type,
        ...(item.packageName ? { packageName: item.packageName } : {}),
        ...(item.comparable !== undefined ? { comparable: item.comparable } : {}),
      }));
      const nested =
        groupKey && !ancestors.has(groupKey) ? (childGroupsByParent?.get(groupKey) ?? []) : [];
      const nextAncestors = new Set(ancestors);
      if (groupKey) nextAncestors.add(groupKey);
      return {
        name: label,
        type: "DEVC",
        children: [...buildNodes(nested, nextAncestors), ...objectChildren],
      };
    });
  return buildNodes(result.groups ?? [], new Set());
}

export function packageObjects(
  nodes: readonly PackageLike[],
  parentPackage?: string,
): PackageObject[] {
  const out: PackageObject[] = [];
  for (const n of nodes) {
    if (n.type.toUpperCase() === "DEVC") {
      if (n.children?.length) out.push(...packageObjects(n.children, n.name));
    } else {
      out.push({
        name: n.name,
        type: n.type,
        ...(parentPackage ? { packageName: parentPackage } : {}),
      });
    }
  }
  return out;
}

export function collectPackageNames(nodes: readonly PackageLike[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.type.toUpperCase() === "DEVC") {
      out.push(n.name);
      if (n.children?.length) out.push(...collectPackageNames(n.children));
    }
  }
  return out;
}

export const transportStatusLabel = (status: "D" | "R"): string =>
  status === "R" ? "Освобождён" : "Изменяемый";

export function isPrdProfile(profile: TargetProfile): boolean {
  const label = `${profile.label ?? ""} ${profile.system ?? ""}`.toUpperCase();
  return /\bPRD\b|\bPROD\b/.test(label);
}

const tableTypes = new Set(["TABL", "TABLE", "VIEW", "DDLS", "CDS"]);
const classTypes = new Set(["CLAS", "CLASS", "INTF", "INTERFACE"]);
const unitTypes = new Set(["CLAS", "CLASS", "PROG", "REPORT", "FUGR", "FUNC"]);
const defTypes = new Set(["TABL", "TABLE", "VIEW", "DTEL", "DOMA", "TTYP", "SHLP", "DDLS", "CDS"]);

export const isTableObject = (type: string): boolean => tableTypes.has(type.toUpperCase());
export const isClassObject = (type: string): boolean => classTypes.has(type.toUpperCase());
export const isUnitObject = (type: string): boolean => unitTypes.has(type.toUpperCase());
export const isDefinitionObject = (type: string): boolean => defTypes.has(type.toUpperCase());

export function toWhereUsedResult(result: SapWhereUsedResult): WhereUsedResult {
  return {
    hits: (result.hits ?? []).map((h) => ({
      objectType: h.objectType ?? null,
      objectName: h.objectName ?? null,
      include: h.include ?? null,
      evidenceStatus: h.evidenceStatus ?? null,
      sourceReadError: h.sourceReadError ?? null,
      sourceLineCount: h.sourceLineCount ?? null,
      snippets: (h.snippets ?? []).map((s) => ({
        snippet: s.snippet ?? null,
        snippetStartLine: s.snippetStartLine ?? null,
        lineNumber: s.lineNumber ?? null,
      })),
    })),
  };
}

export function collectPendingBatchTransportNumbers(plans: readonly Plan[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const p of plans) {
    if (p.kind !== "batch") continue;
    const state = (p.state ?? "").toLowerCase();
    if (
      state !== "pending" &&
      state !== "prepared" &&
      state !== "submitting" &&
      state !== "partial_stopped"
    )
      continue;
    if (p.createdTransport?.trim()) set.add(p.createdTransport.trim().toUpperCase());
  }
  return set;
}
