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
  return [...entries].sort((left, right) => {
    const leftIsPackage = isPackageObject(left);
    const rightIsPackage = isPackageObject(right);
    if (leftIsPackage !== rightIsPackage) {
      return leftIsPackage ? -1 : 1;
    }
    if (!leftIsPackage) {
      const byType = left.type.localeCompare(right.type, "en");
      if (byType !== 0) return byType;
    }
    return left.name.localeCompare(right.name, "en");
  });
}

export function partitionPackageEntries(
  entries: readonly RepoEntry[],
  filterQuery = "",
): {
  readonly subpackages: readonly RepoEntry[];
  readonly objects: readonly RepoEntry[];
  readonly all: readonly RepoEntry[];
} {
  const needle = filterQuery.trim().toLocaleLowerCase();
  const filtered = needle
    ? entries.filter((entry) =>
        `${entry.name} ${entry.type} ${entry.description}`.toLocaleLowerCase().includes(needle),
      )
    : entries;
  const subpackages: RepoEntry[] = [];
  const objects: RepoEntry[] = [];
  for (const entry of filtered) {
    if (isPackageObject(entry)) {
      subpackages.push(entry);
    } else {
      objects.push(entry);
    }
  }
  return {
    subpackages,
    objects,
    all: [...subpackages, ...objects],
  };
}

export function pushPackageCrumb(
  path: readonly PackageCrumb[],
  entry: { readonly name: string; readonly description?: string | undefined },
): readonly PackageCrumb[] {
  const name = entry.name.trim();
  if (!name) return path;
  const upper = name.toUpperCase();
  const existingIndex = path.findIndex((crumb) => crumb.name.toUpperCase() === upper);
  if (existingIndex >= 0) {
    return existingIndex === path.length - 1 ? path : path.slice(0, existingIndex + 1);
  }
  return [...path, { name, description: entry.description?.trim() ?? "" }];
}

export function popPackageCrumb(path: readonly PackageCrumb[]): readonly PackageCrumb[] {
  if (path.length <= 1) return [];
  return path.slice(0, -1);
}

export function navigatePackageBreadcrumb(
  path: readonly PackageCrumb[],
  index: number,
): readonly PackageCrumb[] {
  if (index < 0) return [];
  return path.slice(0, Math.min(path.length, index + 1));
}

export async function loadPackageChildren(
  client: SapApiClient,
  workspaceId: string,
  packageName: string,
  signal: AbortSignal,
): Promise<PackageChildrenResult> {
  const data = await client.request(
    "sap.repository.children",
    {
      workspaceId,
      parent: { type: "DEVC", name: packageName },
    },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  const raw = Array.isArray(data?.entries) ? data.entries : [];
  const normalized: RepoEntry[] = [];
  for (const node of raw) {
    const entry = entryFromObject(node);
    if (!entry.name) continue;
    const isSubpackage = objectTypeCode(entry.type) === "DEVC";
    normalized.push(!isSubpackage && !entry.packageName ? { ...entry, packageName } : entry);
  }
  return {
    entries: sortPackageEntries(normalized),
    limitReached: data?.limitReached === true,
  };
}
