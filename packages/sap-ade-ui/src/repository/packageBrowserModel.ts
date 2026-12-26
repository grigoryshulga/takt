import { objectTypeCode } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { entryFromObject, isPackageObject, type RepoEntry } from "./repositoryModel";

export interface PackageCrumb {
  readonly name: string;
  readonly description: string;
}

export interface PackageChildrenResult {
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
}

export interface PackageBrowserState {
  readonly path: readonly PackageCrumb[];
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
  readonly pending: boolean;
  readonly error: string | null;
}

export const emptyPackageBrowserState: PackageBrowserState = {
  path: [],
  entries: [],
  limitReached: false,
  pending: false,
  error: null,
};

export function sortPackageEntries(entries: readonly RepoEntry[]): readonly RepoEntry[] {
  return [...entries].sort((a, b) => {
    const aPkg = isPackageObject(a);
    const bPkg = isPackageObject(b);
    if (aPkg !== bPkg) return aPkg ? -1 : 1;
    return (!aPkg ? a.type.localeCompare(b.type, "en") : 0) || a.name.localeCompare(b.name, "en");
  });
}

export function partitionPackageEntries(entries: readonly RepoEntry[], filterQuery = "") {
  const needle = filterQuery.trim().toLocaleLowerCase();
  const filtered = needle
    ? entries.filter((e) =>
        `${e.name} ${e.type} ${e.description}`.toLocaleLowerCase().includes(needle),
      )
    : entries;
  const subpackages = filtered.filter(isPackageObject);
  const objects = filtered.filter((e) => !isPackageObject(e));
  return { subpackages, objects, all: [...subpackages, ...objects] };
}

export function pushPackageCrumb(
  path: readonly PackageCrumb[],
  entry: { readonly name: string; readonly description?: string | undefined },
): readonly PackageCrumb[] {
  const name = entry.name.trim();
  if (!name) return path;
  const idx = path.findIndex((c) => c.name.toUpperCase() === name.toUpperCase());
  if (idx >= 0) return idx === path.length - 1 ? path : path.slice(0, idx + 1);
  return [...path, { name, description: entry.description?.trim() ?? "" }];
}

export const popPackageCrumb = (path: readonly PackageCrumb[]) =>
  path.length <= 1 ? [] : path.slice(0, -1);

export const navigatePackageBreadcrumb = (path: readonly PackageCrumb[], index: number) =>
  index < 0 ? [] : path.slice(0, Math.min(path.length, index + 1));

export async function loadPackageChildren(
  client: SapApiClient,
  workspaceId: string,
  packageName: string,
  signal: AbortSignal,
): Promise<PackageChildrenResult> {
  const data = await client.request(
    "sap.repository.children",
    { workspaceId, parent: { type: "DEVC", name: packageName } },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  const raw = Array.isArray(data?.entries) ? data.entries : [];
  const entries = raw
    .map(entryFromObject)
    .filter((e) => e.name)
    .map((e) => (objectTypeCode(e.type) !== "DEVC" && !e.packageName ? { ...e, packageName } : e));
  return { entries: sortPackageEntries(entries), limitReached: data?.limitReached === true };
}
